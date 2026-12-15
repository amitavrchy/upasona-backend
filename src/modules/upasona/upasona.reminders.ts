import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { I18nService } from '@nestjs/i18n';
import { and, asc, eq, gt, gte, inArray, lte, or, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { regions, users, type NotificationCategory } from '../../db/core.schema.js';
import { pickText, resolveLocale } from '../../common/localized.js';
import { RemindersService } from '../../common/queue/reminders.service.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays, localDate } from '../../common/time/dates.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { DEFAULT_SLOT_PREFS, weekdayOf, upasonaLogs, upasonaUserSettings, type SlotPrefs, type UpasonaSlot } from './upasona.schema.js';
import { alarmAt, UpasonaService, type Region } from './upasona.service.js';

type Kind = 'pre' | 'alarm' | 'missed';
type ReminderData = { userId: string; date: string; slot: UpasonaSlot; fireAt: string };
interface PlanInput {
  userId: string;
  settings: { morning: SlotPrefs; evening: SlotPrefs; missedNudge: boolean };
  schedule: { date: string; slot: UpasonaSlot; time: string; windowMinutes: number; startsAtEpoch: number }[];
  done: Set<string>;
  preMinutes: number;
  nudgeDelayMinutes: number;
}

const HORIZON_MS = 30 * 3600_000;
const CATEGORY: Record<Kind, NotificationCategory> = { pre: 'upasona_pre_reminder', alarm: 'upasona', missed: 'missed_nudge' };

/** Fire times for one user: pre-reminder, backup alarm push and the missed-session nudge. */
export function planReminders(input: PlanInput, now = Date.now()): { kind: Kind; date: string; slot: UpasonaSlot; fireAt: Date }[] {
  const out: { kind: Kind; date: string; slot: UpasonaSlot; fireAt: Date }[] = [];
  for (const s of input.schedule) {
    const prefs = input.settings[s.slot];
    if (!prefs.enabled || input.done.has(`${s.date}|${s.slot}`)) continue;
    if (prefs.days && !prefs.days.includes(weekdayOf(s.date))) continue;
    const entry = { time: s.time, startsAt: new Date(s.startsAtEpoch * 1000).toISOString() };
    const alarm = alarmAt(entry, prefs).getTime();
    const candidates: [Kind, number][] = [['alarm', alarm]];
    if (prefs.preReminder) candidates.push(['pre', alarm - (prefs.preReminderMinutes ?? input.preMinutes) * 60_000]);
    if (input.settings.missedNudge) candidates.push(['missed', (s.startsAtEpoch + s.windowMinutes * 60 + input.nudgeDelayMinutes * 60) * 1000]);
    for (const [kind, t] of candidates) {
      if (t > now - 60_000 && t < now + HORIZON_MS) out.push({ kind, date: s.date, slot: s.slot, fireAt: new Date(t) });
    }
  }
  return out;
}

/**
 * Server-side backups for the apps' offline alarms. The apps ring local alarms from the
 * cached schedule; these pushes cover a device whose alarms were cleared, plus the
 * pre-reminder and the gentle nudge after a missed session.
 */
@Injectable()
export class UpasonaReminders implements OnModuleInit {
  private readonly logger = new Logger(UpasonaReminders.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly reminders: RemindersService,
    private readonly scheduler: SchedulerService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly i18n: I18nService,
    private readonly upasona: UpasonaService,
  ) {}

  onModuleInit() {
    for (const kind of ['pre', 'alarm', 'missed'] as const) {
      this.reminders.register<ReminderData>(`upasona.${kind}`, (d) => this.fire(kind, d));
    }
    this.scheduler.register({ name: 'upasona.plan', pattern: '7 */4 * * *', handler: () => this.planAll() });
  }

  private async knobs() {
    const [preMinutes, nudgeDelayMinutes] = await Promise.all([
      this.settings.get('upasona.preReminderMinutes'),
      this.settings.get('upasona.missedNudgeDelayMinutes'),
    ]);
    return { preMinutes, nudgeDelayMinutes };
  }

  private async enqueue(userId: string, items: ReturnType<typeof planReminders>) {
    let queued = 0;
    for (const it of items) {
      if (await this.reminders.schedule(`upasona.${it.kind}`, `${userId}-${it.date}-${it.slot}`, it.fireAt, { userId, date: it.date, slot: it.slot })) queued++;
    }
    return queued;
  }

  /** Plan the next 30 hours for one user (after a settings change or sign-in). */
  async planUser(userId: string) {
    const region = await this.upasona.regionFor(userId);
    const today = localDate(region.timezone);
    const [schedule, settings, logs, knobs] = await Promise.all([
      this.upasona.scheduleRows(region.id, today, addDays(today, 1), region.timezone),
      this.upasona.getSettings(userId),
      this.db
        .select({ date: upasonaLogs.date, slot: upasonaLogs.slot })
        .from(upasonaLogs)
        .where(and(eq(upasonaLogs.userId, userId), gte(upasonaLogs.date, today), lte(upasonaLogs.date, addDays(today, 1)))),
      this.knobs(),
    ]);
    return this.enqueue(userId, planReminders({ userId, settings, schedule, done: new Set(logs.map((l) => `${l.date}|${l.slot}`)), ...knobs }));
  }

  /** Every few hours: plan the next 30 hours for active users, region by region, in pages. */
  async planAll() {
    const knobs = await this.knobs();
    const fallback = await this.upasona.regionFor(null);
    const active = await this.db.select().from(regions).where(eq(regions.active, true));
    let queued = 0;
    for (const region of active) queued += await this.planRegion(region, region.id === fallback.id, knobs);
    this.logger.log(`Planned ${queued} upasona reminders`);
    return queued;
  }

  private async planRegion(region: Region, isFallback: boolean, knobs: { preMinutes: number; nudgeDelayMinutes: number }) {
    const today = localDate(region.timezone);
    const tomorrow = addDays(today, 1);
    const schedule = await this.upasona.scheduleRows(region.id, today, tomorrow, region.timezone);
    if (!schedule.length) return 0;
    const inRegion = isFallback ? or(eq(users.regionId, region.id), isNull(users.regionId)) : eq(users.regionId, region.id);
    let queued = 0;
    let lastId: string | null = null;
    for (;;) {
      const page: { id: string; morning: SlotPrefs | null; evening: SlotPrefs | null; missedNudge: boolean | null }[] = await this.db
        .select({ id: users.id, morning: upasonaUserSettings.morning, evening: upasonaUserSettings.evening, missedNudge: upasonaUserSettings.missedNudge })
        .from(users)
        .leftJoin(upasonaUserSettings, eq(upasonaUserSettings.userId, users.id))
        .where(
          and(
            inRegion,
            eq(users.disabled, false),
            eq(users.role, 'user'),
            gt(users.lastActiveAt, sql`now() - interval '30 days'`),
            lastId ? gt(users.id, lastId) : undefined,
          ),
        )
        .orderBy(asc(users.id))
        .limit(500);
      if (!page.length) break;
      lastId = page[page.length - 1].id;
      const logs = await this.db
        .select({ userId: upasonaLogs.userId, date: upasonaLogs.date, slot: upasonaLogs.slot })
        .from(upasonaLogs)
        .where(and(inArray(upasonaLogs.userId, page.map((p) => p.id)), gte(upasonaLogs.date, today), lte(upasonaLogs.date, tomorrow)));
      const done = new Map<string, Set<string>>();
      for (const l of logs) (done.get(l.userId) ?? done.set(l.userId, new Set()).get(l.userId)!).add(`${l.date}|${l.slot}`);
      for (const u of page) {
        const settings = {
          morning: { ...DEFAULT_SLOT_PREFS, ...u.morning },
          evening: { ...DEFAULT_SLOT_PREFS, ...u.evening },
          missedNudge: u.missedNudge ?? true,
        };
        queued += await this.enqueue(u.id, planReminders({ userId: u.id, settings, schedule, done: done.get(u.id) ?? new Set(), ...knobs }));
      }
    }
    return queued;
  }

  /** Re-check everything at send time: a completed, skipped, disabled or moved session sends nothing. */
  async fire(kind: Kind, d: ReminderData): Promise<string> {
    const region = await this.upasona.regionFor(d.userId).catch(() => null);
    if (!region) return 'no_region';
    const [sched] = await this.upasona.scheduleRows(region.id, d.date, d.date, region.timezone, d.slot);
    if (!sched) return 'no_schedule';
    const settings = await this.upasona.getSettings(d.userId);
    const prefs = settings[d.slot];
    if (!prefs.enabled) return 'disabled';
    if (kind === 'pre' && !prefs.preReminder) return 'pre_off';
    if (kind === 'missed' && !settings.missedNudge) return 'nudge_off';
    const [log] = await this.db
      .select({ id: upasonaLogs.id })
      .from(upasonaLogs)
      .where(and(eq(upasonaLogs.userId, d.userId), eq(upasonaLogs.date, d.date), eq(upasonaLogs.slot, d.slot)));
    if (log) return 'done';

    const knobs = await this.knobs();
    const expected = planReminders(
      { userId: d.userId, settings, schedule: [{ ...sched, date: d.date, slot: d.slot }], done: new Set(), ...knobs },
      Date.parse(d.fireAt),
    ).find((p) => p.kind === kind);
    if (!expected || Math.abs(expected.fireAt.getTime() - Date.parse(d.fireAt)) > 60_000) return 'stale';

    const [u] = await this.db.select({ locale: users.locale }).from(users).where(eq(users.id, d.userId));
    const locale = resolveLocale(u?.locale);
    const template = await this.upasona.nudge(kind === 'pre' ? 'pre_reminder' : kind === 'alarm' ? 'reminder' : 'missed', d.slot);
    const fallbackTitle = kind === 'pre' ? 'upasona.preReminderTitle' : kind === 'alarm' ? `upasona.${d.slot}Title` : 'upasona.missedTitle';
    const fallbackBody = kind === 'pre' ? 'upasona.preReminderBody' : kind === 'alarm' ? 'upasona.body' : 'upasona.missedBody';
    const args = { minutes: knobs.preMinutes };
    const card = kind === 'missed' ? await this.upasona.benefitCard(d.userId) : null;

    return this.notifications.sendToUser(d.userId, {
      category: CATEGORY[kind],
      title: template ? pickText(template.title, locale) : this.i18n.translate(fallbackTitle, { locale, args }),
      body: template ? pickText(template.body, locale) : this.i18n.translate(fallbackBody, { locale, args }),
      urgent: kind === 'alarm',
      sound: kind === 'alarm' ? prefs.sound : undefined,
      channel: kind === 'alarm' ? 'upasona_alarm' : CATEGORY[kind],
      data: {
        type: 'upasona',
        kind,
        slot: d.slot,
        date: d.date,
        // The app drops a backup push when its own local alarm already rang.
        backup: kind === 'alarm' ? '1' : '0',
        ...(card ? { benefitCardId: card.id } : {}),
      },
    });
  }
}
