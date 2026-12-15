import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, gte, lte, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { UserKeysService } from '../../common/crypto/user-keys.service.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import { addDays, dateRange, daysBetween, localDate } from '../../common/time/dates.js';
import { computeStreaks } from '../../common/time/streaks.js';
import { newerThanStored } from '../sync/lww.js';
import { MediaService } from '../media/media.service.js';
import { PranayamService } from '../pranayam/pranayam.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  ASHTANGA_LIMBS,
  LIMB_PRACTICE,
  ashtangaDays,
  ashtangaItems,
  ashtangaLimbs,
  ashtangaPrompts,
  journalEntries,
  type AshtangaLimb,
} from './ashtanga.schema.js';
import { SyncService } from '../sync/sync.service.js';

type DayRow = typeof ashtangaDays.$inferSelect;
export interface DayInput {
  id?: string;
  yama?: string[];
  niyama?: string[];
  asanaMinutes?: number;
  pratyaharaSeconds?: number;
  dharanaSeconds?: number;
  dhyanaSeconds?: number;
  samadhiReflected?: boolean;
  clientUpdatedAt?: Date;
}
export interface JournalInput {
  id?: string;
  date?: string;
  limb?: AshtangaLimb | null;
  promptId?: string | null;
  title?: string | null;
  body: string;
  mood?: string | null;
  clientUpdatedAt?: Date;
}
type Targets = { asanaMinutes: number; pranayamaMinutes: number; pratyaharaMinutes: number; dharanaMinutes: number; dhyanaMinutes: number };

/**
 * Radar scores 0…1 per limb over a period: checklists by share of items kept, timed limbs
 * against the daily targets, Samadhi by days reflected.
 */
export function radarScores(
  days: Pick<DayRow, 'yama' | 'niyama' | 'asanaMinutes' | 'pratyaharaSeconds' | 'dharanaSeconds' | 'dhyanaSeconds' | 'samadhiReflected'>[],
  pranayamaSeconds: number,
  periodDays: number,
  itemCounts: { yama: number; niyama: number },
  targets: Targets,
) {
  const sum = (f: (d: (typeof days)[number]) => number) => days.reduce((n, d) => n + f(d), 0);
  const ratio = (value: number, goal: number) => (goal > 0 ? Math.min(1, value / goal) : 0);
  const values: Record<AshtangaLimb, { value: number; target: number; unit: string }> = {
    yama: { value: sum((d) => d.yama.length), target: itemCounts.yama * periodDays, unit: 'items' },
    niyama: { value: sum((d) => d.niyama.length), target: itemCounts.niyama * periodDays, unit: 'items' },
    asana: { value: sum((d) => d.asanaMinutes), target: targets.asanaMinutes * periodDays, unit: 'minutes' },
    pranayama: { value: Math.round(pranayamaSeconds / 60), target: targets.pranayamaMinutes * periodDays, unit: 'minutes' },
    pratyahara: { value: Math.round(sum((d) => d.pratyaharaSeconds) / 60), target: targets.pratyaharaMinutes * periodDays, unit: 'minutes' },
    dharana: { value: Math.round(sum((d) => d.dharanaSeconds) / 60), target: targets.dharanaMinutes * periodDays, unit: 'minutes' },
    dhyana: { value: Math.round(sum((d) => d.dhyanaSeconds) / 60), target: targets.dhyanaMinutes * periodDays, unit: 'minutes' },
    samadhi: { value: sum((d) => (d.samadhiReflected ? 1 : 0)), target: periodDays, unit: 'days' },
  };
  return ASHTANGA_LIMBS.map((limb) => ({ limb, ...values[limb], score: Number(ratio(values[limb].value, values[limb].target).toFixed(3)) }));
}

const practisedOn = (d: Omit<DayRow, 'id' | 'userId' | 'clientUpdatedAt' | 'updatedAt'>, limb: AshtangaLimb): boolean => {
  switch (limb) {
    case 'yama':
      return d.yama.length > 0;
    case 'niyama':
      return d.niyama.length > 0;
    case 'asana':
      return d.asanaMinutes > 0;
    case 'pratyahara':
      return d.pratyaharaSeconds > 0;
    case 'dharana':
      return d.dharanaSeconds > 0;
    case 'dhyana':
      return d.dhyanaSeconds > 0;
    case 'samadhi':
      return d.samadhiReflected;
    default:
      return false;
  }
};

export type PracticeDayStatus = 'green' | 'yellow' | 'red' | 'pending' | 'none';

/** Calendar colour for a day from how many limbs were practised. */
export function practiceDayStatus(limbs: number, full: number, opts: { isToday: boolean; beforeJoining: boolean }): PracticeDayStatus {
  if (limbs >= full) return 'green';
  if (limbs > 0) return 'yellow';
  if (opts.beforeJoining) return 'none';
  return opts.isToday ? 'pending' : 'red';
}

/** Limbs practised on a stored day, plus Pranayama from pranayam sessions. */
export const limbsPractised = (d: Parameters<typeof practisedOn>[0] | undefined, pranayamSeconds: number) =>
  ASHTANGA_LIMBS.filter((l) => (l === 'pranayama' ? pranayamSeconds > 0 : !!d && practisedOn(d, l)));

@Injectable()
export class AshtangaService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly settings: SettingsService,
    private readonly keys: UserKeysService,
    private readonly pranayam: PranayamService,
    private readonly sync: SyncService,
  ) {}

  // ---------- content ----------

  /** The eight limbs with explanations, Yama/Niyama items and reflection prompts. */
  async limbs() {
    return this.cache.wrap(publicCacheKey('ashtanga', 'limbs'), 300, async () => {
      const [limbs, items, prompts] = await Promise.all([
        this.db
          .select({
            id: ashtangaLimbs.id,
            limb: ashtangaLimbs.limb,
            name: ashtangaLimbs.name,
            sanskrit: ashtangaLimbs.sanskrit,
            summary: ashtangaLimbs.summary,
            description: ashtangaLimbs.description,
            imageKey: ashtangaLimbs.imageKey,
            license: ashtangaLimbs.license,
            attribution: ashtangaLimbs.attribution,
            sourceName: sources.name,
            sourceUrl: sources.url,
          })
          .from(ashtangaLimbs)
          .leftJoin(sources, eq(sources.id, ashtangaLimbs.sourceId))
          .where(eq(ashtangaLimbs.status, 'published'))
          .orderBy(asc(ashtangaLimbs.sortOrder)),
        this.db
          .select({ id: ashtangaItems.id, limb: ashtangaItems.limb, key: ashtangaItems.key, name: ashtangaItems.name, description: ashtangaItems.description })
          .from(ashtangaItems)
          .where(eq(ashtangaItems.status, 'published'))
          .orderBy(asc(ashtangaItems.sortOrder)),
        this.db
          .select({ id: ashtangaPrompts.id, limb: ashtangaPrompts.limb, text: ashtangaPrompts.text })
          .from(ashtangaPrompts)
          .where(eq(ashtangaPrompts.status, 'published')),
      ]);
      const withUrls = await this.media.withUrls(limbs);
      return {
        targets: await this.settings.get('ashtanga.dailyTargets'),
        limbs: ASHTANGA_LIMBS.map((limb) => ({
          limb,
          practice: LIMB_PRACTICE[limb],
          ...withUrls.find((l) => l.limb === limb),
          items: items.filter((i) => i.limb === limb),
          prompts: prompts.filter((p) => p.limb === limb),
        })),
      };
    });
  }

  /** Today's reflection prompt for a limb (rotates daily). */
  async promptOfDay(limb: AshtangaLimb = 'samadhi', at = new Date()) {
    const { limbs } = await this.limbs();
    const prompts = limbs.find((l) => l.limb === limb)?.prompts ?? [];
    if (!prompts.length) return null;
    return prompts[Math.floor(at.getTime() / 86_400_000) % prompts.length];
  }

  // ---------- days ----------

  private async userToday(userId: string) {
    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    return localDate(u?.timezone ?? 'Asia/Dhaka');
  }

  private emptyDay(date: string) {
    return { date, yama: [] as string[], niyama: [] as string[], asanaMinutes: 0, pratyaharaSeconds: 0, dharanaSeconds: 0, dhyanaSeconds: 0, samadhiReflected: false };
  }

  /** One day, with Pranayama minutes filled in from the user's pranayam sessions. */
  async day(userId: string, date?: string) {
    const d = date ?? (await this.userToday(userId));
    const [row] = await this.db.select().from(ashtangaDays).where(and(eq(ashtangaDays.userId, userId), eq(ashtangaDays.date, d)));
    const pranayamSeconds = (await this.pranayam.secondsByDate(userId, d, d)).get(d) ?? 0;
    return { ...(row ?? { id: null, ...this.emptyDay(d), clientUpdatedAt: null, updatedAt: null }), pranayamaMinutes: Math.round(pranayamSeconds / 60) };
  }

  /** Save a day (merged over what is stored). Older client writes lose (LWW). */
  async saveDay(userId: string, date: string, input: DayInput) {
    if (date > addDays(await this.userToday(userId), 1)) throw new BadRequestException('Date is in the future');
    const [current] = await this.db.select().from(ashtangaDays).where(and(eq(ashtangaDays.userId, userId), eq(ashtangaDays.date, date)));
    const base = current ?? { id: input.id ?? randomUUID(), ...this.emptyDay(date) };
    const values = {
      id: base.id,
      userId,
      date,
      yama: input.yama ?? base.yama,
      niyama: input.niyama ?? base.niyama,
      asanaMinutes: input.asanaMinutes ?? base.asanaMinutes,
      pratyaharaSeconds: input.pratyaharaSeconds ?? base.pratyaharaSeconds,
      dharanaSeconds: input.dharanaSeconds ?? base.dharanaSeconds,
      dhyanaSeconds: input.dhyanaSeconds ?? base.dhyanaSeconds,
      samadhiReflected: input.samadhiReflected ?? base.samadhiReflected,
      clientUpdatedAt: input.clientUpdatedAt ?? new Date(),
    };
    const { id: _id, userId: _u, date: _d, ...set } = values;
    const [row] = await this.db
      .insert(ashtangaDays)
      .values(values)
      .onConflictDoUpdate({ target: [ashtangaDays.userId, ashtangaDays.date], set, where: newerThanStored(ashtangaDays.clientUpdatedAt) })
      .returning();
    return { row: row ?? current, applied: !!row };
  }

  /** Add a finished timer to the day atomically (online use; offline clients sync whole days). */
  async addTimer(userId: string, limb: 'asana' | 'pratyahara' | 'dharana' | 'dhyana', seconds: number, date?: string) {
    const d = date ?? (await this.userToday(userId));
    const column = { asana: 'asanaMinutes', pratyahara: 'pratyaharaSeconds', dharana: 'dharanaSeconds', dhyana: 'dhyanaSeconds' } as const;
    const amount = limb === 'asana' ? Math.max(1, Math.round(seconds / 60)) : seconds;
    const key = column[limb];
    await this.db
      .insert(ashtangaDays)
      .values({ id: randomUUID(), userId, date: d, [key]: amount, clientUpdatedAt: new Date() })
      .onConflictDoUpdate({
        target: [ashtangaDays.userId, ashtangaDays.date],
        set: { [key]: sql`${ashtangaDays[key]} + ${amount}`, clientUpdatedAt: new Date() },
      });
    return this.day(userId, d);
  }

  // ---------- radar & counters ----------

  async radar(userId: string, period: 'week' | 'month', date?: string) {
    const end = date ?? (await this.userToday(userId));
    const span = period === 'week' ? 7 : 30;
    const [{ limbs }, targets] = await Promise.all([this.limbs(), this.settings.get('ashtanga.dailyTargets')]);
    const itemCounts = {
      yama: limbs.find((l) => l.limb === 'yama')?.items.length || 5,
      niyama: limbs.find((l) => l.limb === 'niyama')?.items.length || 5,
    };
    const window = async (to: string) => {
      const from = addDays(to, -(span - 1));
      const [days, pranayam] = await Promise.all([
        this.db.select().from(ashtangaDays).where(and(eq(ashtangaDays.userId, userId), gte(ashtangaDays.date, from), lte(ashtangaDays.date, to))),
        this.pranayam.secondsByDate(userId, from, to),
      ]);
      const pranayamSeconds = [...pranayam.values()].reduce((a, b) => a + b, 0);
      return { from, to, scores: radarScores(days, pranayamSeconds, span, itemCounts, targets) };
    };
    const [current, previous] = await Promise.all([window(end), window(addDays(end, -span))]);
    return { period, ...current, previous };
  }

  /** Per day from `from` to `to` (default: the last 20 weeks): which limbs were practised and the colour. */
  async history(userId: string, opts: { from?: string; to?: string }) {
    const today = await this.userToday(userId);
    const to = opts.to && opts.to < today ? opts.to : today;
    const from = opts.from ?? addDays(to, -139);
    if (from > to) throw new BadRequestException('from must not be after to');
    if (daysBetween(from, to) > 400) throw new BadRequestException('At most 400 days');
    const [[u], full, rows, pranayam] = await Promise.all([
      this.db.select({ createdAt: users.createdAt, timezone: users.timezone }).from(users).where(eq(users.id, userId)),
      this.settings.get('ashtanga.fullDayLimbs'),
      this.db.select().from(ashtangaDays).where(and(eq(ashtangaDays.userId, userId), gte(ashtangaDays.date, from), lte(ashtangaDays.date, to))),
      this.pranayam.secondsByDate(userId, from, to),
    ]);
    const joined = localDate(u?.timezone ?? 'Asia/Dhaka', u?.createdAt ?? new Date());
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const days = dateRange(from, to).map((date) => {
      const limbs = limbsPractised(byDate.get(date), pranayam.get(date) ?? 0);
      return { date, limbs, count: limbs.length, status: practiceDayStatus(limbs.length, full, { isToday: date === today, beforeJoining: date < joined }) };
    });
    return { from, to, fullDayLimbs: full, days };
  }

  /** Today's per-limb values and cumulative practice days/minutes and streak per limb. */
  async counters(userId: string) {
    const today = await this.userToday(userId);
    const [days, pranayamTotal, pranayamDays] = await Promise.all([
      this.db.select().from(ashtangaDays).where(eq(ashtangaDays.userId, userId)),
      this.pranayam.totalSeconds(userId),
      this.pranayam.secondsByDate(userId, '2000-01-01', today),
    ]);
    const todayRow = days.find((d) => d.date === today);
    const todayView = await this.day(userId, today);
    const perLimb = ASHTANGA_LIMBS.map((limb) => {
      if (limb === 'pranayama') {
        return {
          limb,
          today: todayView.pranayamaMinutes,
          daysPractised: pranayamTotal.days,
          totalMinutes: Math.round(pranayamTotal.seconds / 60),
          streak: computeStreaks(pranayamDays.keys(), today).current,
        };
      }
      const practisedDays = days.filter((d) => practisedOn(d, limb)).map((d) => d.date);
      const minutes =
        limb === 'asana'
          ? days.reduce((n, d) => n + d.asanaMinutes, 0)
          : limb === 'pratyahara' || limb === 'dharana' || limb === 'dhyana'
            ? Math.round(days.reduce((n, d) => n + d[`${limb}Seconds`], 0) / 60)
            : null;
      const todayValue = todayRow
        ? limb === 'yama' || limb === 'niyama'
          ? todayRow[limb].length
          : limb === 'asana'
            ? todayRow.asanaMinutes
            : limb === 'samadhi'
              ? Number(todayRow.samadhiReflected)
              : Math.round(todayRow[`${limb}Seconds`] / 60)
        : 0;
      return { limb, today: todayValue, daysPractised: practisedDays.length, totalMinutes: minutes, streak: computeStreaks(practisedDays, today).current };
    });
    const anyLimb = new Set([...days.filter((d) => ASHTANGA_LIMBS.some((l) => l !== 'pranayama' && practisedOn(d, l))).map((d) => d.date), ...pranayamDays.keys()]);
    return { today, overallStreak: computeStreaks(anyLimb, today), limbs: perLimb };
  }

  // ---------- journal ----------

  private async decryptEntry(userId: string, row: typeof journalEntries.$inferSelect) {
    const { titleEncrypted, bodyEncrypted, ...rest } = row;
    return {
      ...rest,
      title: titleEncrypted ? await this.keys.decryptFor(userId, titleEncrypted) : null,
      body: await this.keys.decryptFor(userId, bodyEncrypted),
    };
  }

  async journal(userId: string, opts: { limit: number; cursor?: string; limb?: AshtangaLimb }) {
    const cursor = decodeCursor(opts.cursor);
    const rows = await this.db
      .select()
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.userId, userId),
          opts.limb ? eq(journalEntries.limb, opts.limb) : undefined,
          cursor ? sql`(${journalEntries.createdAt}, ${journalEntries.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(journalEntries.createdAt), desc(journalEntries.id))
      .limit(opts.limit + 1);
    const items = await Promise.all(rows.slice(0, opts.limit).map((r) => this.decryptEntry(userId, r)));
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > opts.limit && last ? encodeCursor([last.createdAt, last.id]) : null };
  }

  /** Create or update an entry (encrypted). A Samadhi entry marks the day as reflected. */
  async saveEntry(userId: string, input: JournalInput, existingId?: string) {
    const date = input.date ?? (await this.userToday(userId));
    const id = existingId ?? input.id ?? randomUUID();
    if (existingId) {
      const [own] = await this.db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.id, existingId), eq(journalEntries.userId, userId)));
      if (!own) throw new NotFoundException();
    }
    const values = {
      id,
      userId,
      date,
      limb: input.limb ?? null,
      promptId: input.promptId ?? null,
      titleEncrypted: input.title ? await this.keys.encryptFor(userId, input.title) : null,
      bodyEncrypted: await this.keys.encryptFor(userId, input.body),
      mood: input.mood ?? null,
      clientUpdatedAt: input.clientUpdatedAt ?? new Date(),
    };
    const { id: _id, userId: _u, ...set } = values;
    const [row] = await this.db
      .insert(journalEntries)
      .values(values)
      .onConflictDoUpdate({ target: journalEntries.id, set, where: and(newerThanStored(journalEntries.clientUpdatedAt), eq(journalEntries.userId, userId)) })
      .returning();
    if (row && values.limb === 'samadhi') await this.saveDay(userId, date, { samadhiReflected: true });
    if (row) return { row: await this.decryptEntry(userId, row), applied: true };
    const [stored] = await this.db.select().from(journalEntries).where(and(eq(journalEntries.id, id), eq(journalEntries.userId, userId)));
    if (!stored) throw new BadRequestException('Id belongs to another record');
    return { row: await this.decryptEntry(userId, stored), applied: false };
  }

  async deleteEntry(userId: string, id: string) {
    const rows = await this.db.delete(journalEntries).where(and(eq(journalEntries.id, id), eq(journalEntries.userId, userId))).returning({ id: journalEntries.id });
    if (!rows.length) throw new NotFoundException();
    await this.sync.tombstone(userId, 'ashtanga_journal', id);
  }

  // ---------- sync & privacy ----------

  pullDays(userId: string, since: Date | null) {
    return this.db.select().from(ashtangaDays).where(and(eq(ashtangaDays.userId, userId), since ? gt(ashtangaDays.updatedAt, since) : undefined));
  }

  async pullJournal(userId: string, since: Date | null) {
    const rows = await this.db.select().from(journalEntries).where(and(eq(journalEntries.userId, userId), since ? gt(journalEntries.updatedAt, since) : undefined));
    return Promise.all(rows.map((r) => this.decryptEntry(userId, r)));
  }

  async exportData(userId: string) {
    const [days, entries] = await Promise.all([
      this.db.select().from(ashtangaDays).where(eq(ashtangaDays.userId, userId)).orderBy(asc(ashtangaDays.date)),
      this.db.select().from(journalEntries).where(eq(journalEntries.userId, userId)).orderBy(asc(journalEntries.createdAt)),
    ]);
    return { days, journal: await Promise.all(entries.map((e) => this.decryptEntry(userId, e))) };
  }
}
