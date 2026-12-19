import { Injectable, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { I18nService } from '@nestjs/i18n';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import {
  devices,
  notificationLog,
  notificationPrefs,
  users,
  type NotificationCategory,
} from '../../db/core.schema.js';
import { pickText, type LocalizedText } from '../../common/localized.js';
import { FcmSender, type PushMessage } from './fcm.sender.js';
import { inRange, localHm } from './quiet-hours.js';

/** Categories the user explicitly scheduled: they ignore quiet hours, windows and the daily cap. */
const USER_SCHEDULED: NotificationCategory[] = ['upasona', 'upasona_pre_reminder', 'daily_mantra', 'night_mantra', 'study_reminder', 'festival'];

export interface SendOptions extends Omit<PushMessage, 'title' | 'body'> {
  category: NotificationCategory;
  title: string;
  body: string;
  campaignId?: string;
  variant?: string;
  /** Skip quiet-hour checks (only for user-scheduled alarms). */
  force?: boolean;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly fcm: FcmSender,
    private readonly i18n: I18nService,
  ) {}

  /** Send a message written from i18n keys in the user's own language. */
  async notifyUser(
    userId: string,
    opts: Omit<SendOptions, 'title' | 'body'> & { titleKey: string; bodyKey: string; args?: Record<string, string | number | Partial<LocalizedText> | null> },
  ) {
    const [u] = await this.db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
    const locale = u?.locale ?? 'bn';
    // Localized values (names, titles) are picked in the recipient's language.
    const args = Object.fromEntries(Object.entries(opts.args ?? {}).map(([k, v]) => [k, v !== null && typeof v === 'object' ? pickText(v, locale) : (v ?? '')]));
    const t = (key: string) => this.i18n.translate(key, { locale, args });
    const { titleKey, bodyKey, args: _args, ...rest } = opts;
    return this.sendToUser(userId, { ...rest, title: t(titleKey), body: t(bodyKey) });
  }

  async prefs(userId: string) {
    const [row] = await this.db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
    if (row) return row;
    const [created] = await this.db.insert(notificationPrefs).values({ userId }).onConflictDoNothing().returning();
    return created ?? (await this.db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId)))[0];
  }

  /**
   * Why a message would not be delivered now, or null when it may be.
   * Enforces push on/off, per-category opt-out, quiet hours, delivery windows and the daily cap.
   */
  async blockReason(userId: string, category: NotificationCategory, at = new Date(), force = false): Promise<string | null> {
    const p = await this.prefs(userId);
    if (!p.pushEnabled) return 'push_disabled';
    if (p.categories[category] === false) return 'category_disabled';
    if (force || USER_SCHEDULED.includes(category)) return null;

    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    const hm = localHm(at, u?.timezone ?? 'Asia/Dhaka');
    if (p.quietHoursStart && p.quietHoursEnd && inRange(hm, p.quietHoursStart, p.quietHoursEnd)) return 'quiet_hours';
    if (p.windows.length && !p.windows.some((w) => inRange(hm, w.start, w.end))) return 'outside_window';

    const [{ today }] = await this.db
      .select({ today: sql<number>`count(*)::int` })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.userId, userId),
          eq(notificationLog.status, 'sent'),
          gt(notificationLog.createdAt, sql`now() - interval '24 hours'`),
          sql`${notificationLog.category} not in ('upasona','upasona_pre_reminder','daily_mantra','night_mantra','study_reminder','festival')`,
        ),
      );
    if (today >= p.maxPerDay) return 'daily_cap';
    return null;
  }

  async sendToUser(userId: string, opts: SendOptions): Promise<'sent' | 'skipped' | 'failed' | 'logged'> {
    const reason = await this.blockReason(userId, opts.category, new Date(), opts.force);
    if (reason) {
      await this.log(userId, opts, 'skipped', reason);
      return 'skipped';
    }
    const tokens = (await this.db.select({ t: devices.fcmToken }).from(devices).where(eq(devices.userId, userId))).map((d) => d.t);
    if (!tokens.length) {
      await this.log(userId, opts, 'skipped', 'no_devices');
      return 'skipped';
    }
    const [logRow] = await this.log(userId, opts, this.fcm.configured ? 'sent' : 'logged');
    const res = await this.fcm.send(tokens, {
      title: opts.title,
      body: opts.body,
      channel: opts.channel ?? opts.category,
      urgent: opts.urgent,
      sound: opts.sound,
      data: { ...opts.data, category: opts.category, notificationId: logRow.id },
    });
    await this.pruneTokens(res.invalidTokens);
    if (res.sent === 0 && res.failed > 0) {
      await this.db.update(notificationLog).set({ status: 'failed', reason: 'all_devices_failed' }).where(eq(notificationLog.id, logRow.id));
      return 'failed';
    }
    return this.fcm.configured ? 'sent' : 'logged';
  }

  async pruneTokens(tokens: string[]) {
    if (tokens.length) await this.db.delete(devices).where(inArray(devices.fcmToken, tokens));
  }

  async markOpened(userId: string, id: string) {
    await this.db
      .update(notificationLog)
      .set({ openedAt: new Date() })
      .where(and(eq(notificationLog.id, id), eq(notificationLog.userId, userId)));
  }

  private log(userId: string, opts: SendOptions, status: 'sent' | 'failed' | 'skipped' | 'logged', reason?: string) {
    return this.db
      .insert(notificationLog)
      .values({
        userId,
        campaignId: opts.campaignId ?? null,
        category: opts.category,
        variant: opts.variant ?? null,
        title: opts.title,
        body: opts.body,
        status,
        reason: reason ?? null,
      })
      .returning({ id: notificationLog.id });
  }
}
