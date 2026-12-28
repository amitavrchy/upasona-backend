import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { regions, sources, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { addDays, dateRange, daysBetween, localDate } from '../../common/time/dates.js';
import { computeStreaks } from '../../common/time/streaks.js';
import { newerThanStored } from '../sync/lww.js';
import { panjikaDays } from '../panjika/panjika.schema.js';
import { sunTimes } from '../panjika/panjika.astro.js';
import { MediaService } from '../media/media.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  DEFAULT_SLOT_PREFS,
  SLOTS,
  upasonaBenefitCards,
  upasonaLogs,
  upasonaNudgeTemplates,
  upasonaSchedules,
  upasonaSessions,
  upasonaUserSettings,
  type NudgeKind,
  type SlotPrefs,
  type UpasonaSlot,
  upasonaAlarmTones,
} from './upasona.schema.js';
import { SyncService } from '../sync/sync.service.js';

export type Region = typeof regions.$inferSelect;
export type DayStatus = 'green' | 'yellow' | 'red' | 'skipped' | 'pending' | 'none';
export interface ScheduleEntry {
  time: string;
  startsAt: string;
  windowMinutes: number;
  sessionId: string | null;
  note: unknown;
  /** What the time was worked out from; null for a time typed in the schedule. */
  sun: SunInfo | null;
}
/** The sunrise or sunset a session is set by, and the minutes from it (negative = before). */
export interface SunInfo {
  event: 'sunrise' | 'sunset';
  at: string;
  offsetMinutes: number;
}
export type SunSlot = { time: string; startsAtEpoch: number; sun: SunInfo };
/** Minutes a session stays open when the schedule has no entry for the day. */
export const DEFAULT_WINDOW_MINUTES = 60;
export type UserSettings = Omit<typeof upasonaUserSettings.$inferSelect, 'updatedAt'> & { updatedAt: Date | null };

const toMinutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/**
 * When the alarm rings: the scheduled time plus the user's offset, moved into the user's
 * window if one is set (to the nearest edge).
 */
/** `.mp3`, `.wav`…: the apps keep the downloaded tone under this name (iOS picks the codec by it). */
const extension = (key: string) => /\.[a-z0-9]{2,5}$/i.exec(key)?.[0].toLowerCase() ?? '.mp3';

/** A session's start from the sun: the whole minute of the sunrise or sunset, moved by the offset. */
export function sunSlot(event: SunInfo['event'], at: Date, offsetMinutes: number, timezone: string): SunSlot {
  const minute = Math.floor(at.getTime() / 60_000) * 60;
  const startsAtEpoch = minute + offsetMinutes * 60;
  return {
    time: new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(startsAtEpoch * 1000)),
    startsAtEpoch,
    sun: { event, at: new Date(minute * 1000).toISOString(), offsetMinutes },
  };
}

export function alarmAt(entry: { time: string; startsAt: string }, prefs: Pick<SlotPrefs, 'offsetMinutes' | 'window'>): Date {
  const base = toMinutes(entry.time);
  let m = base + prefs.offsetMinutes;
  if (prefs.window) {
    const start = toMinutes(prefs.window.start);
    const end = toMinutes(prefs.window.end);
    if (start <= end) m = Math.min(Math.max(m, start), end);
  }
  return new Date(Date.parse(entry.startsAt) + (m - base) * 60_000);
}

/**
 * Calendar colour for a day: green = every required session done, yellow = some,
 * red = none (past day), skipped = the user skipped all required sessions.
 */
export function dayStatus(completed: number, skipped: number, required: number, isToday: boolean): DayStatus {
  const need = required - skipped;
  if (need <= 0) return completed > 0 ? 'green' : 'skipped';
  if (completed >= need) return 'green';
  if (completed > 0) return 'yellow';
  return isToday ? 'pending' : 'red';
}

const sessionPublic = {
  id: upasonaSessions.id,
  slug: upasonaSessions.slug,
  slot: upasonaSessions.slot,
  title: upasonaSessions.title,
  lyrics: upasonaSessions.lyrics,
  transliteration: upasonaSessions.transliteration,
  meaning: upasonaSessions.meaning,
  audioKey: upasonaSessions.audioKey,
  durationSeconds: upasonaSessions.durationSeconds,
  license: upasonaSessions.license,
  attribution: upasonaSessions.attribution,
  sourceName: sources.name,
  sourceUrl: sources.url,
};

@Injectable()
export class UpasonaService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly settings: SettingsService,
    private readonly sync: SyncService,
  ) {}

  // ---------- regions & schedule ----------

  /** The explicit region, else the user's region, else the default region. */
  async regionFor(userId?: string | null, regionId?: string | null): Promise<Region> {
    let id = regionId ?? null;
    if (!id && userId) {
      const [u] = await this.db.select({ regionId: users.regionId }).from(users).where(eq(users.id, userId));
      id = u?.regionId ?? null;
    }
    if (id) {
      const [r] = await this.db.select().from(regions).where(eq(regions.id, id));
      if (!r) throw new NotFoundException('Region not found');
      return r;
    }
    const [def] = await this.cache.wrap(publicCacheKey('regions', 'default'), 300, () =>
      this.db.select().from(regions).where(eq(regions.active, true)).orderBy(desc(regions.isDefault), asc(regions.code)).limit(1),
    );
    if (!def) throw new NotFoundException('No region configured');
    return def;
  }

  /**
   * The session times worked out from each day's sunrise and sunset in the region, by
   * `date|slot`; null when the organisation types the times itself. A sunrise corrected in the
   * panjika counts here too, so the two never disagree.
   */
  async sunSlots(region: Region, from: string, to: string): Promise<Map<string, SunSlot> | null> {
    const cfg = await this.settings.get('upasona.sunTimes');
    if (!cfg.enabled) return null;
    const verified = await this.db
      .select({ date: panjikaDays.date, sunrise: panjikaDays.sunrise, sunset: panjikaDays.sunset })
      .from(panjikaDays)
      .where(and(eq(panjikaDays.regionId, region.id), eq(panjikaDays.source, 'verified'), gte(panjikaDays.date, from), lte(panjikaDays.date, to)));
    const byDate = new Map(verified.map((v) => [v.date, v]));
    const out = new Map<string, SunSlot>();
    for (const date of dateRange(from, to)) {
      const computed = sunTimes(date, region);
      const sunrise = byDate.get(date)?.sunrise ?? computed.sunrise;
      const sunset = byDate.get(date)?.sunset ?? computed.sunset;
      if (sunrise) out.set(`${date}|morning`, sunSlot('sunrise', sunrise, cfg.morningOffsetMinutes, region.timezone));
      if (sunset) out.set(`${date}|evening`, sunSlot('sunset', sunset, cfg.eveningOffsetMinutes, region.timezone));
    }
    return out;
  }

  /**
   * The timetable with each start as a UTC instant. Times come from the sun when that is on
   * (the schedule entry, if any, still gives the session, window and note), else as typed.
   */
  async scheduleRows(region: Region, from: string, to: string, slot?: UpasonaSlot) {
    const [typed, sun] = await Promise.all([this.typedRows(region.id, from, to, region.timezone, slot), this.sunSlots(region, from, to)]);
    if (!sun) return typed.map((r) => ({ ...r, sun: null as SunInfo | null }));
    return dateRange(from, to).flatMap((date) =>
      (slot ? [slot] : SLOTS).flatMap((s) => {
        const row = typed.find((r) => r.date === date && r.slot === s);
        const at = sun.get(`${date}|${s}`);
        if (!at) return row ? [{ ...row, sun: null as SunInfo | null }] : [];
        return [{ date, slot: s, windowMinutes: row?.windowMinutes ?? DEFAULT_WINDOW_MINUTES, sessionId: row?.sessionId ?? null, note: row?.note ?? null, ...at }];
      }),
    );
  }

  /** Schedule entries as typed by the staff. */
  private typedRows(regionId: string, from: string, to: string, timezone: string, slot?: UpasonaSlot) {
    return this.db
      .select({
        date: upasonaSchedules.date,
        slot: upasonaSchedules.slot,
        time: upasonaSchedules.time,
        windowMinutes: upasonaSchedules.windowMinutes,
        sessionId: upasonaSchedules.sessionId,
        note: upasonaSchedules.note,
        startsAtEpoch: sql<number>`extract(epoch from ((${upasonaSchedules.date} + ${upasonaSchedules.time}) at time zone ${timezone}))`.mapWith(Number),
      })
      .from(upasonaSchedules)
      .where(
        and(
          eq(upasonaSchedules.regionId, regionId),
          gte(upasonaSchedules.date, from),
          lte(upasonaSchedules.date, to),
          slot ? eq(upasonaSchedules.slot, slot) : undefined,
        ),
      )
      .orderBy(asc(upasonaSchedules.date), asc(upasonaSchedules.slot));
  }

  /** Published sessions used when a schedule row names none: the first per slot. */
  private async defaultSessions(): Promise<Partial<Record<UpasonaSlot, string>>> {
    return this.cache.wrap(publicCacheKey('upasona', 'default-sessions'), 300, async () => {
      const rows = await this.db
        .select({ id: upasonaSessions.id, slot: upasonaSessions.slot })
        .from(upasonaSessions)
        .where(eq(upasonaSessions.status, 'published'))
        .orderBy(asc(upasonaSessions.slug));
      const out: Partial<Record<UpasonaSlot, string>> = {};
      for (const slot of SLOTS) out[slot] = (rows.find((r) => r.slot === slot) ?? rows.find((r) => r.slot === null))?.id;
      return out;
    });
  }

  private async sessionsById(ids: string[]) {
    if (!ids.length) return {};
    const rows = await this.db
      .select(sessionPublic)
      .from(upasonaSessions)
      .leftJoin(sources, eq(sources.id, upasonaSessions.sourceId))
      .where(and(inArray(upasonaSessions.id, ids), eq(upasonaSessions.status, 'published')));
    const withUrls = await this.media.withUrls(rows);
    return Object.fromEntries(withUrls.map((r) => [r.id, r]));
  }

  async session(id: string) {
    const [row] = await this.sessionsById([id]).then((m) => Object.values(m));
    if (!row) throw new NotFoundException();
    return row;
  }

  /**
   * The timetable the apps cache to set offline alarms: N days (default the scheduleSyncDays
   * setting, 35) with every referenced session's lyrics in all languages and its audio URL.
   */
  async schedule(opts: { userId?: string; regionId?: string; from?: string; days?: number }) {
    const region = await this.regionFor(opts.userId, opts.regionId);
    const from = opts.from ?? localDate(region.timezone);
    const days = opts.days ?? (await this.settings.get('upasona.scheduleSyncDays'));
    const to = addDays(from, days - 1);
    const sun = await this.settings.get('upasona.sunTimes');
    const times = sun.enabled ? `sun_${sun.morningOffsetMinutes}_${sun.eveningOffsetMinutes}` : 'typed';
    return this.cache.wrap(publicCacheKey('upasona', 'schedule', region.id, from, days, times), 300, async () => {
      const rows = await this.scheduleRows(region, from, to);
      const defaults = await this.defaultSessions();
      const wanted = new Set<string>();
      for (const r of rows) {
        const sid = r.sessionId ?? defaults[r.slot];
        if (sid) wanted.add(sid);
      }
      const sessions = await this.sessionsById([...wanted]);
      const byDate = new Map<string, { date: string } & Partial<Record<UpasonaSlot, ScheduleEntry>>>();
      for (const r of rows) {
        const day = byDate.get(r.date) ?? { date: r.date };
        const sid = r.sessionId && sessions[r.sessionId] ? r.sessionId : (defaults[r.slot] ?? null);
        day[r.slot] = {
          time: r.time.slice(0, 5),
          startsAt: new Date(r.startsAtEpoch * 1000).toISOString(),
          windowMinutes: r.windowMinutes,
          sessionId: sid && sessions[sid] ? sid : null,
          note: r.note,
          sun: r.sun,
        };
        byDate.set(r.date, day);
      }
      const missingDates = dateRange(from, to).filter((d) => !byDate.get(d)?.morning || !byDate.get(d)?.evening);
      return {
        region: { id: region.id, code: region.code, name: region.name, timezone: region.timezone },
        from,
        to,
        days: [...byDate.values()],
        sessions,
        missingDates,
        generatedAt: new Date().toISOString(),
      };
    });
  }

  // ---------- user settings ----------

  async getSettings(userId: string): Promise<UserSettings> {
    const [row] = await this.db.select().from(upasonaUserSettings).where(eq(upasonaUserSettings.userId, userId));
    if (row) return { ...row, morning: { ...DEFAULT_SLOT_PREFS, ...row.morning }, evening: { ...DEFAULT_SLOT_PREFS, ...row.evening } };
    return {
      userId,
      morning: DEFAULT_SLOT_PREFS,
      evening: DEFAULT_SLOT_PREFS,
      snoozeMinutes: 5,
      missedNudge: true,
      clientUpdatedAt: new Date(0),
      updatedAt: null,
    };
  }

  /** Merge a partial update; an older clientUpdatedAt than the stored one is ignored (LWW). */
  async updateSettings(
    userId: string,
    patch: { morning?: Partial<SlotPrefs>; evening?: Partial<SlotPrefs>; snoozeMinutes?: number; missedNudge?: boolean; clientUpdatedAt?: Date },
  ): Promise<{ settings: UserSettings; applied: boolean }> {
    const cur = await this.getSettings(userId);
    const values = {
      userId,
      morning: { ...cur.morning, ...patch.morning },
      evening: { ...cur.evening, ...patch.evening },
      snoozeMinutes: patch.snoozeMinutes ?? cur.snoozeMinutes,
      missedNudge: patch.missedNudge ?? cur.missedNudge,
      clientUpdatedAt: patch.clientUpdatedAt ?? new Date(),
    };
    for (const slot of SLOTS) {
      const w = values[slot].window;
      if (w && toMinutes(w.start) >= toMinutes(w.end)) throw new BadRequestException(`${slot} window must start before it ends`);
    }
    const rows = await this.db
      .insert(upasonaUserSettings)
      .values(values)
      .onConflictDoUpdate({
        target: upasonaUserSettings.userId,
        set: { morning: values.morning, evening: values.evening, snoozeMinutes: values.snoozeMinutes, missedNudge: values.missedNudge, clientUpdatedAt: values.clientUpdatedAt },
        where: newerThanStored(upasonaUserSettings.clientUpdatedAt),
      })
      .returning({ userId: upasonaUserSettings.userId });
    return { settings: await this.getSettings(userId), applied: rows.length > 0 };
  }

  // ---------- logs ----------

  /** Record a completion or a skip for a date and slot. Offline replays use last-write-wins. */
  async log(
    userId: string,
    input: {
      id?: string;
      date: string;
      slot: UpasonaSlot;
      status?: 'completed' | 'skipped';
      sessionId?: string | null;
      completedAt?: Date;
      durationSeconds?: number;
      auto?: boolean;
      clientUpdatedAt?: Date;
    },
    region?: Region,
  ) {
    const r = region ?? (await this.regionFor(userId));
    if (input.date > addDays(localDate(r.timezone), 1)) throw new BadRequestException('Date is in the future');
    const status = input.status ?? 'completed';
    const completedAt = status === 'completed' ? (input.completedAt ?? new Date()) : null;
    const [sched] = await this.scheduleRows(r, input.date, input.date, input.slot);
    const late = !!(completedAt && sched && completedAt.getTime() > (sched.startsAtEpoch + sched.windowMinutes * 60) * 1000);
    const values = {
      id: input.id ?? randomUUID(),
      userId,
      date: input.date,
      slot: input.slot,
      status,
      sessionId: input.sessionId ?? sched?.sessionId ?? null,
      completedAt,
      durationSeconds: input.durationSeconds ?? 0,
      auto: input.auto ?? false,
      late,
      clientUpdatedAt: input.clientUpdatedAt ?? new Date(),
    };
    const { id: _id, userId: _u, date: _d, slot: _s, ...set } = values;
    const [row] = await this.db
      .insert(upasonaLogs)
      .values(values)
      .onConflictDoUpdate({ target: [upasonaLogs.userId, upasonaLogs.date, upasonaLogs.slot], set, where: newerThanStored(upasonaLogs.clientUpdatedAt) })
      .returning();
    if (row) return { row, applied: true };
    const [stored] = await this.db
      .select()
      .from(upasonaLogs)
      .where(and(eq(upasonaLogs.userId, userId), eq(upasonaLogs.date, input.date), eq(upasonaLogs.slot, input.slot)));
    return { row: stored, applied: false };
  }

  async deleteLog(userId: string, id: string) {
    const rows = await this.db
      .delete(upasonaLogs)
      .where(and(eq(upasonaLogs.id, id), eq(upasonaLogs.userId, userId)))
      .returning({ id: upasonaLogs.id });
    if (!rows.length) throw new NotFoundException();
    await this.sync.tombstone(userId, 'upasona_logs', id);
  }

  /** Skip today's (or a given day's) session(s) so no alarm, push or nudge fires for it. */
  async skip(userId: string, opts: { date?: string; slot?: UpasonaSlot }) {
    const region = await this.regionFor(userId);
    const date = opts.date ?? localDate(region.timezone);
    const slots = opts.slot ? [opts.slot] : SLOTS;
    const existing = await this.db
      .select({ slot: upasonaLogs.slot, status: upasonaLogs.status })
      .from(upasonaLogs)
      .where(and(eq(upasonaLogs.userId, userId), eq(upasonaLogs.date, date)));
    const out = [];
    for (const slot of slots) {
      if (existing.some((e) => e.slot === slot && e.status === 'completed')) continue;
      out.push((await this.log(userId, { date, slot, status: 'skipped' }, region)).row);
    }
    return out;
  }

  // ---------- today, history, stats ----------

  async today(userId: string) {
    const region = await this.regionFor(userId);
    const date = localDate(region.timezone);
    const [sched, settings, logs] = await Promise.all([
      this.schedule({ regionId: region.id, from: date, days: 1 }),
      this.getSettings(userId),
      this.db.select().from(upasonaLogs).where(and(eq(upasonaLogs.userId, userId), eq(upasonaLogs.date, date))),
    ]);
    const now = Date.now();
    const day = sched.days[0];
    const slots = SLOTS.map((slot) => {
      const entry = day?.[slot] ?? null;
      const log = logs.find((l) => l.slot === slot) ?? null;
      const prefs = settings[slot];
      let state: 'completed' | 'skipped' | 'unscheduled' | 'disabled' | 'upcoming' | 'open' | 'missed';
      if (log?.status === 'completed') state = 'completed';
      else if (log?.status === 'skipped') state = 'skipped';
      else if (!entry) state = 'unscheduled';
      else if (!prefs.enabled) state = 'disabled';
      else {
        const start = Date.parse(entry.startsAt);
        state = now < start ? 'upcoming' : now <= start + entry.windowMinutes * 60_000 ? 'open' : 'missed';
      }
      return {
        slot,
        state,
        schedule: entry,
        alarmAt: entry ? alarmAt(entry, prefs).toISOString() : null,
        session: entry?.sessionId ? sched.sessions[entry.sessionId] : null,
        log,
      };
    });
    const missed = slots.find((s) => s.state === 'missed');
    return {
      date,
      region: sched.region,
      slots,
      benefitCard: missed ? await this.benefitCard(userId) : null,
      nudge: missed ? await this.nudge('missed', missed.slot) : null,
    };
  }

  private async requiredSlots(userId: string) {
    const s = await this.getSettings(userId);
    return SLOTS.filter((slot) => s[slot].enabled).length || SLOTS.length;
  }

  /**
   * Colour per day for the history calendar. "Required" uses the user's current per-slot
   * enable settings; days before the account existed are 'none'.
   */
  async history(userId: string, opts: { from?: string; to?: string }) {
    const region = await this.regionFor(userId);
    const today = localDate(region.timezone);
    const to = opts.to && opts.to < today ? opts.to : today;
    const from = opts.from ?? addDays(to, -41);
    if (from > to) throw new BadRequestException('from must not be after to');
    if (daysBetween(from, to) > 400) throw new BadRequestException('At most 400 days');
    const [[u], required, logs] = await Promise.all([
      this.db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)),
      this.requiredSlots(userId),
      this.db
        .select({ date: upasonaLogs.date, slot: upasonaLogs.slot, status: upasonaLogs.status, durationSeconds: upasonaLogs.durationSeconds })
        .from(upasonaLogs)
        .where(and(eq(upasonaLogs.userId, userId), gte(upasonaLogs.date, from), lte(upasonaLogs.date, to))),
    ]);
    const joined = localDate(region.timezone, u?.createdAt ?? new Date());
    const byDate = new Map<string, { completed: UpasonaSlot[]; skipped: UpasonaSlot[]; seconds: number }>();
    for (const l of logs) {
      const d = byDate.get(l.date) ?? { completed: [], skipped: [], seconds: 0 };
      (l.status === 'completed' ? d.completed : d.skipped).push(l.slot);
      d.seconds += l.durationSeconds;
      byDate.set(l.date, d);
    }
    const days = dateRange(from, to).map((date) => {
      const d = byDate.get(date) ?? { completed: [], skipped: [], seconds: 0 };
      const status: DayStatus =
        date < joined && !d.completed.length ? 'none' : dayStatus(d.completed.length, d.skipped.length, required, date === today);
      return { date, status, completed: d.completed, skipped: d.skipped, minutes: Math.round(d.seconds / 60) };
    });
    return { from, to, required, days };
  }

  async stats(userId: string) {
    const region = await this.regionFor(userId);
    const today = localDate(region.timezone);
    const required = await this.requiredSlots(userId);
    const rows = await this.db
      .select({
        date: upasonaLogs.date,
        completed: sql<number>`count(*) filter (where ${upasonaLogs.status} = 'completed')`.mapWith(Number),
        seconds: sql<number>`coalesce(sum(${upasonaLogs.durationSeconds}), 0)`.mapWith(Number),
      })
      .from(upasonaLogs)
      .where(eq(upasonaLogs.userId, userId))
      .groupBy(upasonaLogs.date);
    const practiced = rows.filter((r) => r.completed > 0).map((r) => r.date);
    const full = rows.filter((r) => r.completed >= required).map((r) => r.date);
    const streak = computeStreaks(practiced, today);
    const year = Number(today.slice(0, 4));
    const summary = await this.summary(userId, year);
    return {
      currentStreak: streak.current,
      longestStreak: streak.longest,
      fullDayStreak: computeStreaks(full, today),
      daysPracticed: practiced.length,
      totalSessions: rows.reduce((n, r) => n + r.completed, 0),
      totalMinutes: Math.round(rows.reduce((n, r) => n + r.seconds, 0) / 60),
      thisMonth: summary.months[Number(today.slice(5, 7)) - 1],
      thisYear: summary.total,
    };
  }

  /** Month-by-month counts of green/yellow/red days and the completion rate for a year. */
  async summary(userId: string, year?: number) {
    const region = await this.regionFor(userId);
    const today = localDate(region.timezone);
    const y = year ?? Number(today.slice(0, 4));
    const from = `${y}-01-01`;
    const to = `${y}-12-31`;
    if (from > today) return { year: y, months: [], total: emptySummary() };
    const { days, required } = await this.history(userId, { from, to });
    const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, ...emptySummary() }));
    const total = emptySummary();
    for (const d of days) {
      for (const bucket of [months[Number(d.date.slice(5, 7)) - 1], total]) {
        if (d.status === 'none') continue;
        if (d.status === 'green' || d.status === 'yellow' || d.status === 'red' || d.status === 'skipped') bucket[d.status]++;
        bucket.completedSessions += d.completed.length;
        bucket.minutes += d.minutes;
        if (d.status !== 'pending') bucket.requiredSessions += Math.max(0, required - d.skipped.length);
      }
    }
    for (const b of [...months, total]) b.completionRate = b.requiredSessions ? Math.min(1, b.completedSessions / b.requiredSessions) : 0;
    return { year: y, months, total };
  }

  // ---------- benefit cards & nudges ----------

  async benefitCards() {
    return this.cache.wrap(publicCacheKey('upasona', 'benefit-cards'), 300, async () => {
      const rows = await this.db
        .select({
          id: upasonaBenefitCards.id,
          title: upasonaBenefitCards.title,
          quote: upasonaBenefitCards.quote,
          body: upasonaBenefitCards.body,
          reference: upasonaBenefitCards.reference,
          imageKey: upasonaBenefitCards.imageKey,
          weight: upasonaBenefitCards.weight,
          license: upasonaBenefitCards.license,
          attribution: upasonaBenefitCards.attribution,
          sourceName: sources.name,
          sourceUrl: sources.url,
        })
        .from(upasonaBenefitCards)
        .leftJoin(sources, eq(sources.id, upasonaBenefitCards.sourceId))
        .where(eq(upasonaBenefitCards.status, 'published'))
        .orderBy(asc(upasonaBenefitCards.id));
      return this.media.withUrls(rows);
    });
  }

  /** Published alarm tones people can pick (the app downloads the file once). */
  async alarmTones() {
    return this.cache.wrap(publicCacheKey('upasona', 'alarm-tones'), 300, async () => {
      const rows = await this.db
        .select({ id: upasonaAlarmTones.id, name: upasonaAlarmTones.name, audioKey: upasonaAlarmTones.audioKey, durationSeconds: upasonaAlarmTones.durationSeconds })
        .from(upasonaAlarmTones)
        .where(eq(upasonaAlarmTones.status, 'published'))
        .orderBy(asc(upasonaAlarmTones.sortOrder), asc(upasonaAlarmTones.id));
      return (await this.media.withUrls(rows)).map(({ audioKey, ...t }) => ({ ...t, sound: `tone:${t.id}`, fileName: `${t.id}${extension(audioKey)}` }));
    });
  }

  /** The card for today: rotates daily, offset per user, weighted. */
  async benefitCard(userId: string, at = new Date()) {
    const cards = await this.benefitCards();
    if (!cards.length) return null;
    const pool = cards.flatMap((c) => Array.from({ length: c.weight }, () => c));
    const dayIndex = Math.floor(at.getTime() / 86_400_000);
    const userOffset = Number.parseInt(userId.replaceAll('-', '').slice(0, 8), 16);
    return pool[(dayIndex + userOffset) % pool.length];
  }

  async nudge(kind: NudgeKind, slot?: UpasonaSlot) {
    const rows = await this.cache.wrap(publicCacheKey('upasona', 'nudges', kind), 300, () =>
      this.db
        .select({ id: upasonaNudgeTemplates.id, slot: upasonaNudgeTemplates.slot, title: upasonaNudgeTemplates.title, body: upasonaNudgeTemplates.body })
        .from(upasonaNudgeTemplates)
        .where(and(eq(upasonaNudgeTemplates.status, 'published'), eq(upasonaNudgeTemplates.kind, kind))),
    );
    const fitting = rows.filter((r) => !r.slot || !slot || r.slot === slot);
    return fitting.length ? fitting[Math.floor(Math.random() * fitting.length)] : null;
  }

  // ---------- sync & privacy ----------

  pullLogs(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(upasonaLogs)
      .where(and(eq(upasonaLogs.userId, userId), since ? gt(upasonaLogs.updatedAt, since) : undefined));
  }

  async pullSettings(userId: string, since: Date | null) {
    const [row] = await this.db
      .select()
      .from(upasonaUserSettings)
      .where(and(eq(upasonaUserSettings.userId, userId), since ? gt(upasonaUserSettings.updatedAt, since) : undefined));
    return row ? [{ id: userId, ...row }] : [];
  }

  async exportData(userId: string) {
    const [settings, logs] = await Promise.all([
      this.db.select().from(upasonaUserSettings).where(eq(upasonaUserSettings.userId, userId)),
      this.db.select().from(upasonaLogs).where(eq(upasonaLogs.userId, userId)).orderBy(asc(upasonaLogs.date)),
    ]);
    return { settings: settings[0] ?? null, logs };
  }

  /** Users whose region is this one, or who have none and this is the default region. */
  regionUsersWhere(region: Region) {
    return region.isDefault ? or(eq(users.regionId, region.id), isNull(users.regionId)) : eq(users.regionId, region.id);
  }
}

function emptySummary() {
  return { green: 0, yellow: 0, red: 0, skipped: 0, completedSessions: 0, requiredSessions: 0, minutes: 0, completionRate: 0 };
}
