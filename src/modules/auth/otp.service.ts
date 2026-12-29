import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Mailer } from '@nestjs/mail';
import { I18nService } from '@nestjs/i18n';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { otpCodes } from '../../db/core.schema.js';
import type { Locale } from '../../common/localized.js';
import { otpEmail } from './otp.email.js';
import { SmsSender } from './sms/sms.sender.js';

export type OtpChannel = 'email' | 'sms';

const hash = (code: string, destination: string) =>
  createHash('sha256').update(`${destination}:${code}`).digest('hex');

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly sms: SmsSender,
    private readonly mailer: Mailer,
    private readonly i18n: I18nService,
  ) {}

  /** Production with the console sender would only log codes: refuse instead of pretending to send. */
  smsAvailable(): boolean {
    return (
      this.config.get('NODE_ENV') !== 'production' ||
      this.config.get('SMS_PROVIDER') !== 'console' ||
      this.config.get('ALLOW_CONSOLE_SMS_IN_PROD') === true
    );
  }

  async request(channel: OtpChannel, destination: string, locale: Locale) {
    if (channel === 'sms' && !this.smsAvailable()) {
      throw new ServiceUnavailableException(this.i18n.translate('errors.smsUnavailable', { locale }));
    }
    // At most 5 codes per destination per 15 minutes.
    const [{ recent }] = await this.db
      .select({ recent: sql<number>`count(*)::int` })
      .from(otpCodes)
      .where(and(eq(otpCodes.destination, destination), gt(otpCodes.createdAt, sql`now() - interval '15 minutes'`)));
    if (recent >= 5) {
      throw new HttpException(this.i18n.translate('errors.tooManyOtp', { locale }), HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const ttl = this.config.get('OTP_TTL_SECONDS');
    await this.db.insert(otpCodes).values({
      channel,
      destination,
      codeHash: hash(code, destination),
      expiresAt: new Date(Date.now() + ttl * 1000),
    });

    const brand = currentBrand(this.config);
    const args = { app: brand.app, code, minutes: Math.ceil(ttl / 60) };
    if (channel === 'sms') {
      await this.sms.send(destination, this.i18n.translate('otp.sms', { locale, args }));
    } else {
      await this.mailer.send({
        to: destination,
        ...otpEmail({
          brand,
          lang: locale,
          code,
          subject: this.i18n.translate('otp.emailSubject', { locale, args }),
          heading: this.i18n.translate('otp.emailHeading', { locale }),
          intro: this.i18n.translate('otp.emailIntro', { locale }),
          expiry: this.i18n.translate('otp.emailExpiry', { locale, args }),
          ignore: this.i18n.translate('otp.emailIgnore', { locale }),
        }),
      });
    }
    return { expiresIn: ttl };
  }

  /** Consumes the latest valid code for the destination. Throws 400 when wrong or expired. */
  async verify(destination: string, code: string, locale: Locale): Promise<void> {
    const devCode = this.config.get('OTP_DEV_CODE', { infer: true });
    if (devCode && this.config.get('NODE_ENV') !== 'production' && code === devCode) return;

    const invalid = () => new BadRequestException(this.i18n.translate('errors.invalidOtp', { locale }));
    const [row] = await this.db
      .select()
      .from(otpCodes)
      .where(and(eq(otpCodes.destination, destination), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, new Date())))
      .orderBy(desc(otpCodes.createdAt))
      .limit(1);
    if (!row || row.attempts >= this.config.get('OTP_MAX_ATTEMPTS')) throw invalid();

    const expected = Buffer.from(row.codeHash, 'hex');
    const actual = Buffer.from(hash(code, destination), 'hex');
    if (!timingSafeEqual(expected, actual)) {
      await this.db.update(otpCodes).set({ attempts: sql`${otpCodes.attempts} + 1` }).where(eq(otpCodes.id, row.id));
      throw invalid();
    }
    // Consume once: a concurrent verify of the same code loses.
    const consumed = await this.db
      .update(otpCodes)
      .set({ consumedAt: new Date() })
      .where(and(eq(otpCodes.id, row.id), isNull(otpCodes.consumedAt)))
      .returning({ id: otpCodes.id });
    if (!consumed.length) throw invalid();
  }
}
