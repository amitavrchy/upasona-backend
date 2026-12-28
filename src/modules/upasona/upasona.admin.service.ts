import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { regions } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { parseCsv } from '../../common/content/csv.js';
import { addDays, dateRange, daysBetween, isoDate, localDate } from '../../common/time/dates.js';
import { SettingsService } from '../settings/settings.service.js';
import type { SunTimesSetting } from '../settings/settings.registry.js';
import { SLOTS, upasonaSchedules, upasonaSessions, type UpasonaSlot } from './upasona.schema.js';
import { DEFAULT_WINDOW_MINUTES, UpasonaService, type Region, type SunInfo } from './upasona.service.js';
import { hhmm } from './upasona.schemas.js';

export interface ScheduleIssue {
  date: string;
  slot?: UpasonaSlot;
  level: 'error' | 'warning';
  code: 'missing_slot' | 'order' | 'overlap' | 'no_session' | 'session_unpublished' | 'coverage';
  message: string;
}

const toMinutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

const csvRow = z.object({
  region: z.string().trim().min(1),
  date: isoDate,
  slot: z.enum(['morning', 'evening']),
  time: hhmm,
  session: z.string().trim().optional(),
  window_minutes: z.coerce.number().int().min(10).max(360).optional(),
});

/** Checks one region's timetable rows: gaps, order, overlap and session problems. */
export function validateRows(
  rows: { date: string; slot: UpasonaSlot; time: string; windowMinutes: number; sessionId: string | null }[],
  dates: string[],
  sessions: Map<string, string>,
  hasDefault: Record<UpasonaSlot, boolean>,
): ScheduleIssue[] {
  const issues: ScheduleIssue[] = [];
  const byDate = new Map<string, Partial<Record<UpasonaSlot, (typeof rows)[number]>>>();
  for (const r of rows) byDate.set(r.date, { ...byDate.get(r.date), [r.slot]: r });
  for (const date of dates) {
    const day = byDate.get(date) ?? {};
    for (const slot of SLOTS) {
      const r = day[slot];
      if (!r) {
        issues.push({ date, slot, level: 'error', code: 'missing_slot', message: `No ${slot} time` });
        continue;
      }
      if (r.sessionId) {
        const status = sessions.get(r.sessionId);
        if (status !== 'published') issues.push({ date, slot, level: 'warning', code: 'session_unpublished', message: `Session is ${status ?? 'missing'}; the default session will be used` });
      } else if (!hasDefault[slot]) {
        issues.push({ date, slot, level: 'error', code: 'no_session', message: 'No session and no published default for this slot' });
      }
    }
    if (day.morning && day.evening) {
      const m = toMinutes(day.morning.time);
      const e = toMinutes(day.evening.time);
      if (m >= e) issues.push({ date, level: 'error', code: 'order', message: 'Morning must be before evening' });
      else if (m + day.morning.windowMinutes > e) issues.push({ date, level: 'warning', code: 'overlap', message: 'Morning window runs into the evening session' });
    }
  }
  return issues;
}

@Injectable()
export class UpasonaAdminService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly settings: SettingsService,
    private readonly upasona: UpasonaService,
  ) {}

  private invalidate() {
    return this.cache.delPrefix('pub:upasona:');
  }

  private async region(id: string) {
    const [r] = await this.db.select().from(regions).where(eq(regions.id, id));
    if (!r) throw new BadRequestException('Unknown region');
    return r;
  }

  private rows(regionId: string, from: string, to: string) {
    return this.db
      .select({
        id: upasonaSchedules.id,
        date: upasonaSchedules.date,
        slot: upasonaSchedules.slot,
        time: upasonaSchedules.time,
        windowMinutes: upasonaSchedules.windowMinutes,
        sessionId: upasonaSchedules.sessionId,
        note: upasonaSchedules.note,
        sessionTitle: upasonaSessions.title,
        sessionStatus: upasonaSessions.status,
      })
      .from(upasonaSchedules)
      .leftJoin(upasonaSessions, eq(upasonaSessions.id, upasonaSchedules.sessionId))
      .where(and(eq(upasonaSchedules.regionId, regionId), gte(upasonaSchedules.date, from), lte(upasonaSchedules.date, to)))
      .orderBy(asc(upasonaSchedules.date), asc(upasonaSchedules.slot));
  }

  /** Schedule entries with the times people get: by the sun when that is on (then every day has both). */
  private async effectiveRows(region: Region, from: string, to: string) {
    const [typed, sun] = await Promise.all([this.rows(region.id, from, to), this.upasona.sunSlots(region, from, to)]);
    const byKey = new Map(typed.map((r) => [`${r.date}|${r.slot}`, r]));
    const none = { id: null, windowMinutes: DEFAULT_WINDOW_MINUTES, sessionId: null, note: null, sessionTitle: null, sessionStatus: null };
    const rows = sun
      ? dateRange(from, to).flatMap((date) =>
          SLOTS.flatMap((slot) => {
            const row = byKey.get(`${date}|${slot}`);
            const at = sun.get(`${date}|${slot}`);
            if (at) return [{ ...none, ...row, date, slot, time: at.time, sun: at.sun as SunInfo | null }];
            return row ? [{ ...row, sun: null as SunInfo | null }] : [];
          }),
        )
      : typed.map((r) => ({ ...r, sun: null as SunInfo | null }));
    return { rows, bySun: sun !== null };
  }

  sunTimes() {
    return this.settings.get('upasona.sunTimes');
  }

  async setSunTimes(value: SunTimesSetting, actorId: string) {
    const saved = await this.settings.set('upasona.sunTimes', value, actorId);
    await this.invalidate();
    return saved.value as SunTimesSetting;
  }

  private async sessionContext() {
    const all = await this.db.select({ id: upasonaSessions.id, slug: upasonaSessions.slug, slot: upasonaSessions.slot, status: upasonaSessions.status }).from(upasonaSessions);
    const published = all.filter((s) => s.status === 'published');
    return {
      statuses: new Map(all.map((s) => [s.id, s.status as string])),
      bySlug: new Map(all.map((s) => [s.slug, s])),
      hasDefault: { morning: published.some((s) => s.slot !== 'evening'), evening: published.some((s) => s.slot !== 'morning') } as Record<UpasonaSlot, boolean>,
    };
  }

  /** Calendar preview: the timetable per day with session titles and the issues found. */
  async calendar(regionId: string, from: string, days: number) {
    const region = await this.region(regionId);
    const to = addDays(from, days - 1);
    const [{ rows, bySun }, ctx] = await Promise.all([this.effectiveRows(region, from, to), this.sessionContext()]);
    const issues = validateRows(
      rows.map((r) => ({ ...r, time: r.time.slice(0, 5) })),
      dateRange(from, to),
      ctx.statuses,
      ctx.hasDefault,
    );
    const days_ = dateRange(from, to).map((date) => ({
      date,
      morning: rows.find((r) => r.date === date && r.slot === 'morning') ?? null,
      evening: rows.find((r) => r.date === date && r.slot === 'evening') ?? null,
      issues: issues.filter((i) => i.date === date),
    }));
    return { region: { id: region.id, code: region.code, timezone: region.timezone }, from, to, bySun, days: days_ };
  }

  /**
   * Validation report for one or all active regions: every day for the next N days must
   * have both sessions in order with a usable session; coverage under 30 days warns.
   */
  async validate(opts: { regionId?: string; from?: string; days: number }) {
    const list = opts.regionId ? [await this.region(opts.regionId)] : await this.db.select().from(regions).where(eq(regions.active, true));
    const ctx = await this.sessionContext();
    const report = [];
    for (const region of list) {
      const from = opts.from ?? localDate(region.timezone);
      const to = addDays(from, opts.days - 1);
      const { rows, bySun } = await this.effectiveRows(region, from, to);
      const issues = validateRows(
        rows.map((r) => ({ ...r, time: r.time.slice(0, 5) })),
        dateRange(from, to),
        ctx.statuses,
        ctx.hasDefault,
      );
      const [{ last }] = await this.db
        .select({ last: sql<string | null>`max(${upasonaSchedules.date})::text` })
        .from(upasonaSchedules)
        .where(eq(upasonaSchedules.regionId, region.id));
      const coverageDays = last ? Math.max(0, daysBetween(localDate(region.timezone), last) + 1) : 0;
      // By the sun there is a time for every day, however far the typed schedule reaches.
      if (!bySun && coverageDays < 30) {
        issues.push({ date: last ?? from, level: 'warning', code: 'coverage', message: `Schedule covers only ${coverageDays} days ahead (30 needed for offline alarms)` });
      }
      report.push({
        region: { id: region.id, code: region.code },
        from,
        to,
        coverageDays,
        bySun,
        errors: issues.filter((i) => i.level === 'error').length,
        warnings: issues.filter((i) => i.level === 'warning').length,
        issues,
      });
    }
    return { ok: report.every((r) => r.errors === 0), regions: report };
  }

  /** Repeat a block of days forward (and/or to other regions), optionally overwriting. */
  async copyForward(
    input: { regionId: string; sourceFrom: string; sourceTo: string; targetFrom: string; until?: string; overwrite: boolean; toRegionIds?: string[] },
    actorId: string,
  ) {
    await this.region(input.regionId);
    const source = await this.rows(input.regionId, input.sourceFrom, input.sourceTo);
    if (!source.length) throw new BadRequestException('The source block is empty');
    const blockDays = daysBetween(input.sourceFrom, input.sourceTo) + 1;
    const until = input.until ?? addDays(input.targetFrom, blockDays - 1);
    const targetDays = daysBetween(input.targetFrom, until) + 1;
    if (targetDays < 1 || targetDays > 366) throw new BadRequestException('The target range must be 1–366 days');

    const targets = input.toRegionIds?.length ? input.toRegionIds : [input.regionId];
    if (input.toRegionIds?.length) {
      const found = await this.db.select({ id: regions.id }).from(regions).where(inArray(regions.id, input.toRegionIds));
      if (found.length !== new Set(input.toRegionIds).size) throw new BadRequestException('Unknown target region');
    }
    const values = targets.flatMap((regionId) =>
      dateRange(input.targetFrom, until).flatMap((date, i) => {
        const srcDate = addDays(input.sourceFrom, i % blockDays);
        return source
          .filter((s) => s.date === srcDate)
          .map((s) => ({ regionId, date, slot: s.slot, time: s.time, windowMinutes: s.windowMinutes, sessionId: s.sessionId, note: s.note, createdBy: actorId, updatedBy: actorId }));
      }),
    );
    let created = 0;
    let updated = 0;
    for (let i = 0; i < values.length; i += 500) {
      const chunk = values.slice(i, i + 500);
      const base = this.db.insert(upasonaSchedules).values(chunk);
      const result = await (input.overwrite
        ? base.onConflictDoUpdate({
            target: [upasonaSchedules.regionId, upasonaSchedules.date, upasonaSchedules.slot],
            set: {
              time: sql`excluded.time`,
              windowMinutes: sql`excluded.window_minutes`,
              sessionId: sql`excluded.session_id`,
              note: sql`excluded.note`,
              updatedBy: actorId,
              updatedAt: new Date(),
            },
          })
        : base.onConflictDoNothing()
      ).returning({ inserted: sql<boolean>`(xmax = 0)` });
      created += result.filter((r) => r.inserted).length;
      updated += result.filter((r) => !r.inserted).length;
    }
    await this.invalidate();
    return { created, updated, skipped: values.length - created - updated, regions: targets.length, days: targetDays };
  }

  /**
   * CSV bulk upload: region,date,slot,time,session,window_minutes. Every row is validated
   * first; nothing is written unless the whole file is valid (dryRun returns the report only).
   */
  async importCsv(input: { csv: string; dryRun: boolean; overwrite: boolean }, actorId: string) {
    let parsed: Record<string, unknown>[];
    try {
      parsed = parseCsv(input.csv).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), typeof v === 'number' ? String(v) : v])));
    } catch (error) {
      throw new BadRequestException(`CSV could not be read: ${(error as Error).message}`);
    }
    if (parsed.length > 20_000) throw new BadRequestException('At most 20,000 rows per file');
    const regionRows = await this.db.select({ id: regions.id, code: regions.code }).from(regions);
    const regionByCode = new Map(regionRows.map((r) => [r.code.toLowerCase(), r.id]));
    const ctx = await this.sessionContext();
    const errors: { row: number; field?: string; message: string }[] = [];
    const warnings: { row: number; message: string }[] = [];
    const seen = new Set<string>();
    const valid: (typeof upasonaSchedules.$inferInsert)[] = [];

    parsed.forEach((raw, idx) => {
      const rowNo = idx + 2; // header is row 1
      const res = csvRow.safeParse(raw);
      if (!res.success) {
        for (const issue of res.error.issues) errors.push({ row: rowNo, field: issue.path.join('.'), message: issue.message });
        return;
      }
      const r = res.data;
      const regionId = regionByCode.get(r.region.toLowerCase());
      if (!regionId) return errors.push({ row: rowNo, field: 'region', message: `Unknown region "${r.region}"` });
      const key = `${regionId}|${r.date}|${r.slot}`;
      if (seen.has(key)) return errors.push({ row: rowNo, message: 'Duplicate region/date/slot in this file' });
      seen.add(key);
      let sessionId: string | null = null;
      if (r.session) {
        const s = ctx.bySlug.get(r.session);
        if (!s) return errors.push({ row: rowNo, field: 'session', message: `Unknown session "${r.session}"` });
        if (s.status !== 'published') warnings.push({ row: rowNo, message: `Session "${r.session}" is ${s.status}` });
        sessionId = s.id;
      }
      valid.push({ regionId, date: r.date, slot: r.slot, time: r.time, sessionId, windowMinutes: r.window_minutes ?? 60, createdBy: actorId, updatedBy: actorId });
    });

    // Morning must come before evening when both are in the file.
    const pairs = new Map<string, Partial<Record<UpasonaSlot, string>>>();
    for (const v of valid) pairs.set(`${v.regionId}|${v.date}`, { ...pairs.get(`${v.regionId}|${v.date}`), [v.slot]: v.time });
    for (const [key, p] of pairs) {
      if (p.morning && p.evening && toMinutes(p.morning) >= toMinutes(p.evening)) {
        errors.push({ row: 0, message: `${key.split('|')[1]}: morning must be before evening` });
      }
    }

    const report = { total: parsed.length, valid: valid.length, errors, warnings, preview: valid.slice(0, 20) };
    if (input.dryRun || errors.length) return { ...report, applied: 0 };
    let applied = 0;
    for (let i = 0; i < valid.length; i += 500) {
      const base = this.db.insert(upasonaSchedules).values(valid.slice(i, i + 500));
      const rows = await (input.overwrite
        ? base.onConflictDoUpdate({
            target: [upasonaSchedules.regionId, upasonaSchedules.date, upasonaSchedules.slot],
            set: { time: sql`excluded.time`, windowMinutes: sql`excluded.window_minutes`, sessionId: sql`excluded.session_id`, updatedBy: actorId, updatedAt: new Date() },
          })
        : base.onConflictDoNothing()
      ).returning({ id: upasonaSchedules.id });
      applied += rows.length;
    }
    await this.invalidate();
    return { ...report, applied };
  }

  /**
   * Completion analytics: daily completions and rate, slot split, late/auto share,
   * current-streak distribution and week-over-week drop-off.
   */
  async analytics(opts: { from?: string; to?: string; regionId?: string }) {
    const to = opts.to ?? new Date().toISOString().slice(0, 10);
    const from = opts.from ?? addDays(to, -29);
    if (daysBetween(from, to) > 366 || from > to) throw new BadRequestException('Range must be 1–366 days');
    const regionFilter = opts.regionId ? sql`and u.region_id = ${opts.regionId}` : sql``;

    const daily = await this.db.execute<{ date: string; morning: number; evening: number; users: number; eligible: number }>(sql`
      with d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as date)
      select d.date::text as date,
        (select count(*) from upasona_logs l join users u on u.id = l.user_id where l.date = d.date and l.status = 'completed' and l.slot = 'morning' ${regionFilter})::int as morning,
        (select count(*) from upasona_logs l join users u on u.id = l.user_id where l.date = d.date and l.status = 'completed' and l.slot = 'evening' ${regionFilter})::int as evening,
        (select count(distinct l.user_id) from upasona_logs l join users u on u.id = l.user_id where l.date = d.date and l.status = 'completed' ${regionFilter})::int as users,
        (select count(*) from users u where u.role = 'user' and u.created_at::date <= d.date ${regionFilter})::int as eligible
      from d order by d.date`);

    const [totals] = (
      await this.db.execute<{ completed: number; late: number; auto: number; skipped: number; minutes: number }>(sql`
      select count(*) filter (where l.status = 'completed')::int as completed,
        count(*) filter (where l.late)::int as late,
        count(*) filter (where l.auto)::int as auto,
        count(*) filter (where l.status = 'skipped')::int as skipped,
        coalesce(sum(l.duration_seconds) / 60, 0)::int as minutes
      from upasona_logs l join users u on u.id = l.user_id
      where l.date between ${from}::date and ${to}::date ${regionFilter}`)
    ).rows;

    const streaks = await this.db.execute<{ bucket: string; users: number }>(sql`
      with d as (
        select distinct l.user_id, l.date from upasona_logs l join users u on u.id = l.user_id
        where l.status = 'completed' and l.date > ${to}::date - 400 and l.date <= ${to}::date ${regionFilter}),
      g as (select user_id, date, date - (row_number() over (partition by user_id order by date))::int as grp from d),
      runs as (select user_id, count(*)::int as len, max(date) as last from g group by user_id, grp),
      cur as (select user_id, coalesce(max(len) filter (where last >= ${to}::date - 1), 0) as cur from runs group by user_id)
      select case when cur = 0 then '0' when cur < 3 then '1-2' when cur < 7 then '3-6' when cur < 30 then '7-29' else '30+' end as bucket,
        count(*)::int as users
      from cur group by 1`);

    const [dropOff] = (
      await this.db.execute<{ previous: number; retained: number }>(sql`
      with prev as (select distinct l.user_id from upasona_logs l join users u on u.id = l.user_id
          where l.status = 'completed' and l.date between ${to}::date - 13 and ${to}::date - 7 ${regionFilter}),
        recent as (select distinct l.user_id from upasona_logs l where l.status = 'completed' and l.date between ${to}::date - 6 and ${to}::date)
      select (select count(*) from prev)::int as previous,
        (select count(*) from prev where user_id in (select user_id from recent))::int as retained`)
    ).rows;

    const byRegion = await this.db.execute<{ region: string; completed: number; users: number }>(sql`
      select coalesce(r.code, 'none') as region, count(*)::int as completed, count(distinct l.user_id)::int as users
      from upasona_logs l join users u on u.id = l.user_id left join regions r on r.id = u.region_id
      where l.status = 'completed' and l.date between ${from}::date and ${to}::date ${regionFilter}
      group by 1 order by 2 desc`);

    const order = ['0', '1-2', '3-6', '7-29', '30+'];
    return {
      from,
      to,
      daily: daily.rows.map((d) => ({ ...d, completionRate: d.eligible ? Math.min(1, (d.morning + d.evening) / (2 * d.eligible)) : 0 })),
      totals: { ...totals, lateShare: totals.completed ? totals.late / totals.completed : 0, autoShare: totals.completed ? totals.auto / totals.completed : 0 },
      bySlot: {
        morning: daily.rows.reduce((n, d) => n + d.morning, 0),
        evening: daily.rows.reduce((n, d) => n + d.evening, 0),
      },
      streakDistribution: order.map((bucket) => ({ bucket, users: streaks.rows.find((s) => s.bucket === bucket)?.users ?? 0 })),
      dropOff: { ...dropOff, dropped: dropOff.previous - dropOff.retained, rate: dropOff.previous ? 1 - dropOff.retained / dropOff.previous : 0 },
      byRegion: byRegion.rows,
    };
  }

  /** Used by the CSV template download. */
  csvTemplate() {
    return 'region,date,slot,time,session,window_minutes\nbd,2027-01-01,morning,05:45,morning-gayatri,60\nbd,2027-01-01,evening,17:30,evening-shanti,60\n';
  }
}
