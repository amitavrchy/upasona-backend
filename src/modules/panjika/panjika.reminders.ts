import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { I18nService } from '@nestjs/i18n';
import { and, asc, eq, gt, ne, or } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { pickText, resolveLocale, type LocalizedText } from '../../common/localized.js';
import { RemindersService } from '../../common/queue/reminders.service.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays, localDate, zonedInstant } from '../../common/time/dates.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { panjikaUserSettings } from './panjika.schema.js';
import { PanjikaService, type PanjikaDay } from './panjika.service.js';

type Data = { userId: string; date: string; fireAt: string };
type Settings = typeof panjikaUserSettings.$inferSelect;

/** What a user's settings select from one panjika day. */
export function eventsFor(day: PanjikaDay | undefined, s: Pick<Settings, 'festivals' | 'ekadashi' | 'purnima' | 'amavasya'>, subscribed: Set<string>): LocalizedText[] {
  if (!day) return [];
  const out: LocalizedText[] = [];
  for (const sp of day.special) if (s[sp.key]) out.push(sp.name);
  for (const f of day.festivals) {
    if (f.date !== day.date) continue; // a multi-day festival reminds once, before its first day
    if (s.festivals === 'all' || (s.festivals === 'subscribed' && subscribed.has(f.id))) out.push(f.name);
  }
  return out;
}

/** Festival and Ekadashi/Purnima/Amavasya reminders at the user's chosen time, N days ahead. */
@Injectable()
export class PanjikaReminders implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly panjika: PanjikaService,
    private readonly reminders: RemindersService,
    private readonly scheduler: SchedulerService,
    private readonly notifications: NotificationsService,
    private readonly i18n: I18nService,
  ) {}

  onModuleInit() {
    this.reminders.register<Data>('panjika.reminder', (d) => this.fire(d));
    this.scheduler.register({ name: 'panjika.plan-reminders', pattern: '17 */4 * * *', handler: () => this.planAll() });
  }

  private async load(userId: string) {
    const [row] = await this.db
      .select({ s: panjikaUserSettings, timezone: users.timezone, regionId: users.regionId, locale: users.locale })
      .from(panjikaUserSettings)
      .innerJoin(users, eq(users.id, panjikaUserSettings.userId))
      .where(eq(panjikaUserSettings.userId, userId));
    return row;
  }

  private async events(userId: string, s: Settings, regionId: string | null, date: string) {
    const region = await this.panjika.region(regionId);
    const day = await this.panjika.day(region, addDays(date, s.daysBefore));
    const subscribed = s.festivals === 'subscribed' ? await this.panjika.subscribedIds(userId) : new Set<string>();
    return eventsFor(day, s, subscribed);
  }

  private async planFor(userId: string, s: Settings, timezone: string, regionId: string | null) {
    let queued = 0;
    const today = localDate(timezone);
    for (const date of [today, addDays(today, 1)]) {
      const fireAt = zonedInstant(date, s.reminderTime.slice(0, 5), timezone);
      if (fireAt.getTime() - Date.now() > 30 * 3600_000) continue;
      if (!(await this.events(userId, s, regionId, date)).length) continue;
      if (await this.reminders.schedule('panjika.reminder', `${userId}-${date}`, fireAt, { userId, date })) queued++;
    }
    return queued;
  }

  async planAll() {
    let lastId: string | null = null;
    let queued = 0;
    const anyOn = or(ne(panjikaUserSettings.festivals, 'none'), eq(panjikaUserSettings.ekadashi, true), eq(panjikaUserSettings.purnima, true), eq(panjikaUserSettings.amavasya, true));
    for (;;) {
      const page: { s: Settings; timezone: string; regionId: string | null }[] = await this.db
        .select({ s: panjikaUserSettings, timezone: users.timezone, regionId: users.regionId })
        .from(panjikaUserSettings)
        .innerJoin(users, eq(users.id, panjikaUserSettings.userId))
        .where(and(anyOn, lastId ? gt(panjikaUserSettings.userId, lastId) : undefined))
        .orderBy(asc(panjikaUserSettings.userId))
        .limit(500);
      if (!page.length) break;
      lastId = page[page.length - 1].s.userId;
      for (const u of page) queued += await this.planFor(u.s.userId, u.s, u.timezone, u.regionId);
    }
    return queued;
  }

  async planUser(userId: string) {
    const row = await this.load(userId);
    return row ? this.planFor(userId, row.s, row.timezone, row.regionId) : 0;
  }

  async fire(d: Data) {
    const row = await this.load(d.userId);
    if (!row) return 'no-settings';
    const expected = zonedInstant(d.date, row.s.reminderTime.slice(0, 5), row.timezone).getTime();
    if (Math.abs(expected - Date.parse(d.fireAt)) > 60_000) return 'stale';
    const events = await this.events(d.userId, row.s, row.regionId, d.date);
    if (!events.length) return 'none';
    const locale = resolveLocale(row.locale);
    const n = row.s.daysBefore;
    const when = n === 0 ? this.i18n.translate('panjika.today', { locale }) : n === 1 ? this.i18n.translate('panjika.tomorrow', { locale }) : this.i18n.translate('panjika.inDays', { locale, args: { days: n } });
    return this.notifications.sendToUser(d.userId, {
      category: 'festival',
      title: this.i18n.translate('panjika.reminderTitle', { locale, args: { when, events: events.map((e) => pickText(e, locale)).join(', ') } }),
      body: this.i18n.translate('panjika.reminderBody', { locale }),
      data: { type: 'panjika', date: addDays(d.date, n) },
    });
  }
}
