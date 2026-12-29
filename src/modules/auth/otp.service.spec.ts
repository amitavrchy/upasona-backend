import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { I18nService } from '@nestjs/i18n';
import type { Mailer } from '@nestjs/mail';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { OtpService } from './otp.service.js';
import type { SmsSender } from './sms/sms.sender.js';

function setup(env: Partial<Env>) {
  const values: Partial<Env> = { NODE_ENV: 'development', SMS_PROVIDER: 'console', ALLOW_CONSOLE_SMS_IN_PROD: false, OTP_TTL_SECONDS: 300, APP_NAME: 'App', ORG_NAME: 'Org', ...env };
  const config = { get: (key: keyof Env) => values[key] } as unknown as ConfigService<Env, true>;
  // The rate-limit count, then the insert of the code.
  const insert = vi.fn(() => ({ values: async () => undefined }));
  const db = { select: () => ({ from: () => ({ where: async () => [{ recent: 0 }] }) }), insert } as unknown as Database;
  const sendSms = vi.fn(async () => undefined);
  const sms = { send: sendSms } as unknown as SmsSender;
  const i18n = { translate: (key: string) => (key === 'errors.smsUnavailable' ? 'SMS login is currently unavailable. Please sign in with email.' : key) } as unknown as I18nService;
  const sendMail = vi.fn(async () => undefined);
  const mailer = { send: sendMail } as unknown as Mailer;
  return { otp: new OtpService(db, config, sms, mailer, i18n), sendSms, insert, sendMail };
}

describe('OtpService SMS guard', () => {
  it('rejects SMS OTP in production with the console sender, without storing or sending a code', async () => {
    const { otp, sendSms, insert } = setup({ NODE_ENV: 'production', SMS_PROVIDER: 'console' });
    const req = otp.request('sms', '+8801700000000', 'en');
    await expect(req).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(req).rejects.toMatchObject({ status: 503, message: 'SMS login is currently unavailable. Please sign in with email.' });
    expect(sendSms).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('still sends email OTP in production', async () => {
    const { otp, sendMail } = setup({ NODE_ENV: 'production', SMS_PROVIDER: 'console' });
    await expect(otp.request('email', 'a@test.local', 'en')).resolves.toEqual({ expiresIn: 300 });
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it.each([
    { NODE_ENV: 'production', SMS_PROVIDER: 'http' },
    { NODE_ENV: 'production', SMS_PROVIDER: 'console', ALLOW_CONSOLE_SMS_IN_PROD: true },
    { NODE_ENV: 'development', SMS_PROVIDER: 'console' },
    { NODE_ENV: 'test', SMS_PROVIDER: 'console' },
  ] as Partial<Env>[])('sends SMS OTP with %o', async (env) => {
    const { otp, sendSms } = setup(env);
    await expect(otp.request('sms', '+8801700000000', 'en')).resolves.toEqual({ expiresIn: 300 });
    expect(sendSms).toHaveBeenCalledOnce();
  });
});
