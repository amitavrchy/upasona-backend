import { BadRequestException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { regions, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { parseCsv } from '../../common/content/csv.js';
import { optionalLocalizedText, type LocalizedText } from '../../common/localized.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays, dateRange, daysBetween, isoDate, localDate, zonedInstant } from '../../common/time/dates.js';
import { NAKSHATRAS, PAKSHA, SPECIAL_DAYS, SPECIAL_DAY_NAMES, tithiName } from '../../common/vedic/names.js';
import { MediaService } from '../media/media.service.js';
import { computeDay, type Location, type PanjikaComputed, type Span } from './panjika.astro.js';
import { festivalDates, festivals, festivalSubscriptions, panjikaDays, panjikaUserSettings } from './panjika.schema.js';
import { ref } from '../../db/ref.js';

type Region = typeof regions.$inferSelect;
type DayRow = typeof panjikaDays.$inferSelect;
type Settings = typeof panjikaUserSettings.$inferSelect;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RANGE = 62;
/** Days within which a regional festival date replaces the global date. */
const OVERRIDE_WINDOW = 45;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const toDate = (s: string | null) => (s ? new Date(s) : null);

export interface FestivalOnDay {
  id: string;
  slug: string;
  name: LocalizedText;
  description: LocalizedText | null;
  kind: string;
  tradition: string;
  imageUrl: string | null;
  date: string;
  endDate: string | null;
  note: LocalizedText | null;
  license: string;
  attribution: string | null;
}

function rowFromComputed(regionId: string, c: PanjikaComputed) {
  return {
    regionId,
    date: c.date,
    sunrise: toDate(c.sunrise),
    sunset: toDate(c.sunset),
    moonrise: toDate(c.moonrise),
    moonset: toDate(c.moonset),
    tithi: c.tithi,
    tithiEndsAt: toDate(c.tithiEndsAt),
    tithis: c.tithis,
    nakshatra: c.nakshatra,
    nakshatraEndsAt: toDate(c.nakshatraEndsAt),
    nakshatras: c.nakshatras,
    rahuKaalStart: toDate(c.rahuKaalStart),
    rahuKaalEnd: toDate(c.rahuKaalEnd),
    special: c.special,
  };
}

const span = (names: (n: number) => LocalizedText) => (s: Span) => ({ number: s.number, name: names(s.number), endsAt: s.endsAt });
const nakshatraName = (n: number) => NAKSHATRAS[n - 1];

/** Public shape of a day: numbers plus their names in every language. */
export function presentDay(d: Omit<DayRow, 'createdAt' | 'updatedAt' | 'updatedBy' | 'regionId'> & { regionId?: string }, fest: FestivalOnDay[] = []) {
  const paksha = d.tithi <= 15 ? 'shukla' : 'krishna';
  return {
    date: d.date,
    regionId: d.regionId ?? null,
    source: d.source,
    sunrise: iso(d.sunrise),
    sunset: iso(d.sunset),
    moonrise: iso(d.moonrise),
    moonset: iso(d.moonset),
    tithi: { number: d.tithi, name: tithiName(d.tithi), paksha, pakshaName: PAKSHA[paksha], endsAt: iso(d.tithiEndsAt) },
    tithis: d.tithis.map(span(tithiName)),
    nakshatra: { number: d.nakshatra, name: nakshatraName(d.nakshatra), endsAt: iso(d.nakshatraEndsAt) },
    nakshatras: d.nakshatras.map(span(nakshatraName)),
    rahuKaal: d.rahuKaalStart && d.rahuKaalEnd ? { start: iso(d.rahuKaalStart), end: iso(d.rahuKaalEnd) } : null,
    special: d.special.map((key) => ({ key, name: SPECIAL_DAY_NAMES[key] })),
    note: d.note ?? null,
    festivals: fest,
  };
}
export type PanjikaDay = ReturnType<typeof presentDay>;

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const specialList = z.array(z.enum(SPECIAL_DAYS));

/** Admin correction of one day. Times are ISO instants (API) or HH:MM local (CSV). */
export const overrideSchema = z.object({
  tithi: z.number().int().min(1).max(30).optional(),
  tithiEndsAt: z.coerce.date().nullable().optional(),
  nakshatra: z.number().int().min(1).max(27).optional(),
  nakshatraEndsAt: z.coerce.date().nullable().optional(),
  sunrise: z.coerce.date().nullable().optional(),
  sunset: z.coerce.date().nullable().optional(),
  rahuKaalStart: z.coerce.date().nullable().optional(),
  rahuKaalEnd: z.coerce.date().nullable().optional(),
  special: specialList.optional(),
  note: optionalLocalizedText.nullable().optional(),
});
export type Override = z.infer<typeof overrideSchema>;

const dayCsvRow = z.object({
  region: z.string().min(1),
  date: isoDate,
  tithi: z.coerce.number().int().min(1).max(30).optional(),
  nakshatra: z.coerce.number().int().min(1).max(27).optional(),
  sunrise: hm.optional(),
  sunset: hm.optional(),
  rahu_kaal_start: hm.optional(),
  rahu_kaal_end: hm.optional(),
  special: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(/[|,\s]+/).filter(Boolean) : undefined))
    .pipe(specialList.optional()),
  note: optionalLocalizedText.optional(),
});

const festivalDateRow = z
  .object({
    festival: z.string().min(1),
    region: z.string().optional(),
    date: isoDate,
    end_date: isoDate.optional(),
    note: optionalLocalizedText.optional(),
  })
  .refine((r) => !r.end_date || r.end_date >= r.date, { message: 'end_date is before date', path: ['end_date'] });

export interface ImportReport {
  dryRun: boolean;
  total: number;
  valid: number;
  imported: number;
  errors: { row: number; field?: string; message: string }[];
}

@Injectable()
export class PanjikaService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit() {
    // Keep the next 90 days computed for every active region.
    this.scheduler.register({ name: 'panjika.precompute', pattern: '23 1 * * *', handler: () => this.precompute(90) });
  }

  // ---------- regions ----------

  async region(ref?: string | null, userId?: string | null): Promise<Region> {
    let key = ref ?? null;
    if (!key && userId) {
      const [u] = await this.db.select({ regionId: users.regionId }).from(users).where(eq(users.id, userId));
      key = u?.regionId ?? null;
    }
    if (key) {
      const [r] = await this.db
        .select()
        .from(regions)
        .where(UUID.test(key) ? eq(regions.id, key) : eq(sql`lower(${regions.code})`, key.toLowerCase()));
      if (!r) throw new NotFoundException('Region not found');
      return r;
    }
    const [def] = await this.cache.wrap(publicCacheKey('regions', 'default'), 300, () =>
      this.db.select().from(regions).where(eq(regions.active, true)).orderBy(desc(regions.isDefault), asc(regions.code)).limit(1),
    );
    if (!def) throw new NotFoundException('No region configured');
    return def;
  }

  today(region: Region) {
    return localDate(region.timezone);
  }

  // ---------- computing and reading days ----------

  /** Compute and store any missing days of a range. Verified rows are never touched. */
  async ensureRange(region: Region, from: string, to: string) {
    const have = await this.db
      .select({ date: panjikaDays.date })
      .from(panjikaDays)
      .where(and(eq(panjikaDays.regionId, region.id), gte(panjikaDays.date, from), lte(panjikaDays.date, to)));
    const known = new Set(have.map((r) => r.date));
    const missing = dateRange(from, to).filter((d) => !known.has(d));
    if (!missing.length) return 0;
    const rows = missing.map((d) => rowFromComputed(region.id, computeDay(d, region)));
    await this.db.insert(panjikaDays).values(rows).onConflictDoNothing();
    return rows.length;
  }

  private checkRange(from: string, to: string) {
    if (to < from) throw new BadRequestException('"to" is before "from"');
    if (daysBetween(from, to) + 1 > MAX_RANGE) throw new BadRequestException(`At most ${MAX_RANGE} days per request`);
  }

  async range(region: Region, from: string, to: string): Promise<PanjikaDay[]> {
    this.checkRange(from, to);
    return this.cache.wrap(publicCacheKey('panjika', region.id, from, to), 3600, async () => {
      await this.ensureRange(region, from, to);
      const [rows, fest] = await Promise.all([
        this.db
          .select()
          .from(panjikaDays)
          .where(and(eq(panjikaDays.regionId, region.id), gte(panjikaDays.date, from), lte(panjikaDays.date, to)))
          .orderBy(asc(panjikaDays.date)),
        this.festivalsBetween(region.id, from, to),
      ]);
      return rows.map((r) => presentDay(r, this.festivalsOn(fest, r.date)));
    });
  }

  async day(region: Region, date: string) {
    const [d] = await this.range(region, date, date);
    return d;
  }

  /** A custom location (lat/lng/time zone): computed live, with festivals that apply everywhere. */
  async at(loc: Location, from: string, to: string): Promise<PanjikaDay[]> {
    this.checkRange(from, to);
    const key = publicCacheKey('panjika', 'loc', loc.latitude.toFixed(2), loc.longitude.toFixed(2), loc.timezone, from, to);
    return this.cache.wrap(key, 3600, async () => {
      const fest = await this.festivalsBetween(null, from, to);
      return dateRange(from, to).map((date) => {
        const c = computeDay(date, loc);
        return presentDay({ ...rowFromComputed('', c), regionId: undefined, source: 'computed', note: null }, this.festivalsOn(fest, date));
      });
    });
  }

  /** Published festival dates overlapping a range, for a region (null = global dates only). */
  async festivalsBetween(regionId: string | null, from: string, to: string): Promise<FestivalOnDay[]> {
    const rows = await this.db
      .select({
        id: festivals.id,
        slug: festivals.slug,
        name: festivals.name,
        description: festivals.description,
        kind: festivals.kind,
        tradition: festivals.tradition,
        imageKey: festivals.imageKey,
        license: festivals.license,
        attribution: festivals.attribution,
        regionId: festivalDates.regionId,
        date: festivalDates.date,
        endDate: festivalDates.endDate,
        note: festivalDates.note,
      })
      .from(festivalDates)
      .innerJoin(festivals, eq(festivals.id, festivalDates.festivalId))
      .where(
        and(
          eq(festivals.status, 'published'),
          regionId ? or(isNull(festivalDates.regionId), eq(festivalDates.regionId, regionId)) : isNull(festivalDates.regionId),
          // Look around the range so a regional date just outside it still overrides the global one.
          lte(festivalDates.date, addDays(to, OVERRIDE_WINDOW)),
          gte(sql`coalesce(${festivalDates.endDate}, ${festivalDates.date})`, addDays(from, -OVERRIDE_WINDOW)),
        ),
      )
      .orderBy(asc(festivalDates.date));
    // A region-specific date replaces the global date of the same festival (same season).
    const regional = rows.filter((r) => r.regionId);
    const kept = rows.filter(
      (r) =>
        (r.regionId || !regional.some((x) => x.id === r.id && Math.abs(daysBetween(x.date, r.date)) <= OVERRIDE_WINDOW)) &&
        r.date <= to &&
        (r.endDate ?? r.date) >= from,
    );
    return Promise.all(
      kept.map(async ({ imageKey, regionId: _r, ...r }) => ({ ...r, imageUrl: await this.media.url(imageKey) })),
    );
  }

  festivalsOn(all: FestivalOnDay[], date: string) {
    return all.filter((f) => f.date <= date && (f.endDate ?? f.date) >= date);
  }

  /** Festivals and special days from a date, as a flat event list. */
  async upcoming(region: Region, from: string, days: number) {
    const to = addDays(from, days - 1);
    const out: { date: string; type: 'festival' | 'special'; key: string; name: LocalizedText; festival?: FestivalOnDay }[] = [];
    for (let start = from; start <= to; start = addDays(start, MAX_RANGE)) {
      const end = addDays(start, MAX_RANGE - 1) < to ? addDays(start, MAX_RANGE - 1) : to;
      for (const d of await this.range(region, start, end)) {
        for (const s of d.special) out.push({ date: d.date, type: 'special', key: s.key, name: s.name });
        // A multi-day festival is listed once, on its first day in range.
        for (const f of d.festivals) if (f.date === d.date || d.date === from) out.push({ date: d.date, type: 'festival', key: f.slug, name: f.name, festival: f });
      }
    }
    return out;
  }

  async festivalList(region: Region, from: string) {
    const rows = await this.db
      .select({
        id: festivals.id,
        slug: festivals.slug,
        name: festivals.name,
        description: festivals.description,
        kind: festivals.kind,
        tradition: festivals.tradition,
        imageKey: festivals.imageKey,
        license: festivals.license,
        attribution: festivals.attribution,
        nextDate: sql<string | null>`(
          select min(fd.date) from festival_dates fd
          where fd.festival_id = ${ref(festivals.id)} and coalesce(fd.end_date, fd.date) >= ${from}
            and (fd.region_id is null or fd.region_id = ${region.id}))`.as('next_date'),
      })
      .from(festivals)
      .where(eq(festivals.status, 'published'))
      .orderBy(sql`next_date asc nulls last`, asc(festivals.slug));
    return this.media.withUrls(rows);
  }

  // ---------- user settings and subscriptions ----------

  async settings(userId: string): Promise<Settings> {
    const [row] = await this.db.select().from(panjikaUserSettings).where(eq(panjikaUserSettings.userId, userId));
    if (row) return row;
    const [created] = await this.db.insert(panjikaUserSettings).values({ userId }).onConflictDoNothing().returning();
    return created ?? (await this.db.select().from(panjikaUserSettings).where(eq(panjikaUserSettings.userId, userId)))[0];
  }

  async saveSettings(userId: string, patch: Partial<Pick<Settings, 'festivals' | 'ekadashi' | 'purnima' | 'amavasya' | 'daysBefore' | 'reminderTime'>>) {
    await this.settings(userId);
    const [row] = await this.db
      .update(panjikaUserSettings)
      .set({ ...patch, clientUpdatedAt: new Date() })
      .where(eq(panjikaUserSettings.userId, userId))
      .returning();
    return row;
  }

  async subscribe(userId: string, festivalId: string) {
    const [f] = await this.db.select({ id: festivals.id }).from(festivals).where(and(eq(festivals.id, festivalId), eq(festivals.status, 'published')));
    if (!f) throw new NotFoundException('Festival not found');
    await this.db.insert(festivalSubscriptions).values({ userId, festivalId }).onConflictDoNothing();
    return { subscribed: true };
  }

  async unsubscribe(userId: string, festivalId: string) {
    await this.db.delete(festivalSubscriptions).where(and(eq(festivalSubscriptions.userId, userId), eq(festivalSubscriptions.festivalId, festivalId)));
  }

  async subscriptions(userId: string) {
    return this.db
      .select({ id: festivals.id, slug: festivals.slug, name: festivals.name, subscribedAt: festivalSubscriptions.createdAt })
      .from(festivalSubscriptions)
      .innerJoin(festivals, eq(festivals.id, festivalSubscriptions.festivalId))
      .where(eq(festivalSubscriptions.userId, userId))
      .orderBy(asc(festivals.slug));
  }

  async subscribedIds(userId: string) {
    const rows = await this.db.select({ id: festivalSubscriptions.festivalId }).from(festivalSubscriptions).where(eq(festivalSubscriptions.userId, userId));
    return new Set(rows.map((r) => r.id));
  }

  async exportData(userId: string) {
    const [settings] = await this.db.select().from(panjikaUserSettings).where(eq(panjikaUserSettings.userId, userId));
    return { settings: settings ?? null, subscriptions: await this.subscriptions(userId) };
  }

  // ---------- admin ----------

  async adminDays(region: Region, from: string, to: string) {
    this.checkRange(from, to);
    await this.ensureRange(region, from, to);
    const rows = await this.db
      .select()
      .from(panjikaDays)
      .where(and(eq(panjikaDays.regionId, region.id), gte(panjikaDays.date, from), lte(panjikaDays.date, to)))
      .orderBy(asc(panjikaDays.date));
    const fest = await this.festivalsBetween(region.id, from, to);
    return rows.map((r) => ({ ...presentDay(r, this.festivalsOn(fest, r.date)), updatedBy: r.updatedBy, updatedAt: r.updatedAt }));
  }

  /** Correct a day; it becomes `verified` and recomputation leaves it alone. */
  async override(region: Region, date: string, patch: Override, actorId: string | null) {
    await this.ensureRange(region, date, date);
    const set: Partial<typeof panjikaDays.$inferInsert> = { ...patch, source: 'verified', updatedBy: actorId };
    // Keep the per-span lists consistent with a corrected number.
    if (patch.tithi !== undefined) set.tithis = [{ number: patch.tithi, endsAt: iso(patch.tithiEndsAt) }];
    if (patch.nakshatra !== undefined) set.nakshatras = [{ number: patch.nakshatra, endsAt: iso(patch.nakshatraEndsAt) }];
    const [row] = await this.db
      .update(panjikaDays)
      .set(set)
      .where(and(eq(panjikaDays.regionId, region.id), eq(panjikaDays.date, date)))
      .returning();
    await this.cache.delPrefix('pub:panjika:');
    return presentDay(row);
  }

  /** Drop an admin correction and go back to the computed values. */
  async revert(region: Region, date: string) {
    await this.db
      .insert(panjikaDays)
      .values(rowFromComputed(region.id, computeDay(date, region)))
      .onConflictDoUpdate({
        target: [panjikaDays.regionId, panjikaDays.date],
        set: { ...rowFromComputed(region.id, computeDay(date, region)), source: 'computed', note: null, updatedBy: null },
      });
    await this.cache.delPrefix('pub:panjika:');
    return this.day(region, date);
  }

  /** Recompute computed days (e.g. after a region's coordinates change). Verified days stay. */
  async recompute(region: Region, from: string, days: number) {
    const dates = dateRange(from, addDays(from, days - 1));
    let updated = 0;
    for (const date of dates) {
      const row = rowFromComputed(region.id, computeDay(date, region));
      const res = await this.db
        .insert(panjikaDays)
        .values(row)
        .onConflictDoUpdate({ target: [panjikaDays.regionId, panjikaDays.date], set: row, setWhere: eq(panjikaDays.source, 'computed') })
        .returning({ date: panjikaDays.date });
      updated += res.length;
    }
    await this.cache.delPrefix('pub:panjika:');
    return { updated, skippedVerified: dates.length - updated };
  }

  async precompute(days: number) {
    const active = await this.db.select().from(regions).where(eq(regions.active, true));
    let computed = 0;
    for (const r of active) {
      const from = localDate(r.timezone);
      computed += await this.ensureRange(r, from, addDays(from, days - 1));
    }
    return computed;
  }

  private rowsFrom(input: { csv?: string; rows?: Record<string, unknown>[] }) {
    if (input.rows) return input.rows;
    if (!input.csv) throw new BadRequestException('Send "csv" or "rows"');
    try {
      return parseCsv(input.csv).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), typeof v === 'number' ? String(v) : v])));
    } catch (error) {
      throw new BadRequestException(`CSV could not be read: ${(error as Error).message}`);
    }
  }

  private async regionsByRef() {
    const all = await this.db.select().from(regions);
    const map = new Map<string, Region>();
    for (const r of all) {
      map.set(r.code.toLowerCase(), r);
      map.set(r.id, r);
    }
    return map;
  }

  /** Bulk day corrections from CSV (times as local HH:MM) or JSON rows. Blank cells keep the computed value. */
  async importDays(input: { csv?: string; rows?: Record<string, unknown>[]; dryRun: boolean }, actorId: string | null): Promise<ImportReport> {
    const raw = this.rowsFrom(input);
    if (raw.length > 5000) throw new BadRequestException('At most 5,000 rows per import');
    const byRef = await this.regionsByRef();
    const errors: ImportReport['errors'] = [];
    const valid: { region: Region; date: string; patch: Override }[] = [];
    const seen = new Set<string>();
    raw.forEach((r, idx) => {
      const rowNo = idx + 2;
      const res = dayCsvRow.safeParse(r);
      if (!res.success) return res.error.issues.forEach((i) => errors.push({ row: rowNo, field: i.path.join('.'), message: i.message }));
      const d = res.data;
      const region = byRef.get(d.region.toLowerCase());
      if (!region) return errors.push({ row: rowNo, field: 'region', message: `Unknown region "${d.region}"` });
      const key = `${region.id}|${d.date}`;
      if (seen.has(key)) return errors.push({ row: rowNo, message: 'Duplicate region/date in this file' });
      seen.add(key);
      const at = (t?: string) => (t ? zonedInstant(d.date, t, region.timezone) : undefined);
      const patch: Override = { tithi: d.tithi, nakshatra: d.nakshatra, sunrise: at(d.sunrise), sunset: at(d.sunset), rahuKaalStart: at(d.rahu_kaal_start), rahuKaalEnd: at(d.rahu_kaal_end), special: d.special, note: d.note };
      if (patch.rahuKaalStart && patch.rahuKaalEnd && patch.rahuKaalEnd <= patch.rahuKaalStart) return errors.push({ row: rowNo, field: 'rahu_kaal_end', message: 'Rahu kaal ends before it starts' });
      if (patch.sunrise && patch.sunset && patch.sunset <= patch.sunrise) return errors.push({ row: rowNo, field: 'sunset', message: 'Sunset is before sunrise' });
      valid.push({ region, date: d.date, patch: Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Override });
    });
    const report: ImportReport = { dryRun: input.dryRun, total: raw.length, valid: valid.length, imported: 0, errors };
    if (input.dryRun || errors.length) return report;
    for (const v of valid) {
      await this.override(v.region, v.date, v.patch, actorId);
      report.imported++;
    }
    return report;
  }

  /** Bulk festival dates: festival slug, region code (blank = everywhere), date, end_date, note.*. Upserts. */
  async importFestivalDates(input: { csv?: string; rows?: Record<string, unknown>[]; dryRun: boolean }): Promise<ImportReport> {
    const raw = this.rowsFrom(input);
    if (raw.length > 5000) throw new BadRequestException('At most 5,000 rows per import');
    const byRef = await this.regionsByRef();
    const slugs = [...new Set(raw.map((r) => (typeof r.festival === 'string' ? r.festival : '')).filter(Boolean))];
    const found = slugs.length ? await this.db.select({ id: festivals.id, slug: festivals.slug }).from(festivals).where(inArray(festivals.slug, slugs)) : [];
    const bySlug = new Map(found.map((f) => [f.slug, f.id]));
    const errors: ImportReport['errors'] = [];
    const valid: (typeof festivalDates.$inferInsert)[] = [];
    raw.forEach((r, idx) => {
      const rowNo = idx + 2;
      const res = festivalDateRow.safeParse(r);
      if (!res.success) return res.error.issues.forEach((i) => errors.push({ row: rowNo, field: i.path.join('.'), message: i.message }));
      const d = res.data;
      const festivalId = bySlug.get(d.festival);
      if (!festivalId) return errors.push({ row: rowNo, field: 'festival', message: `Unknown festival "${d.festival}"` });
      let regionId: string | null = null;
      if (d.region) {
        const region = byRef.get(d.region.toLowerCase());
        if (!region) return errors.push({ row: rowNo, field: 'region', message: `Unknown region "${d.region}"` });
        regionId = region.id;
      }
      valid.push({ festivalId, regionId, date: d.date, endDate: d.end_date ?? null, note: d.note ?? null });
    });
    const report: ImportReport = { dryRun: input.dryRun, total: raw.length, valid: valid.length, imported: 0, errors };
    if (input.dryRun || errors.length || !valid.length) return report;
    const rows = await this.db
      .insert(festivalDates)
      .values(valid)
      .onConflictDoUpdate({
        target: [festivalDates.festivalId, festivalDates.regionId, festivalDates.date],
        set: { endDate: sql`excluded.end_date`, note: sql`excluded.note`, updatedAt: new Date() },
      })
      .returning({ id: festivalDates.id });
    report.imported = rows.length;
    await this.cache.delPrefix('pub:panjika:');
    return report;
  }
}

