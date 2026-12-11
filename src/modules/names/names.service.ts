import { randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, arrayContains, asc, desc, eq, gt, ilike, inArray, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources } from '../../db/core.schema.js';
import type { Env } from '../../config/env.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import { pickText, type Locale } from '../../common/localized.js';
import { NAKSHATRAS, RASHIS } from '../../common/vedic/names.js';
import { newerThanStored } from '../sync/lww.js';
import { SyncService } from '../sync/sync.service.js';
import { NAKSHATRA_SYLLABLES, rashiOfPada } from './names.logic.js';
import { babyNames, nameFavorites, nameShares, NAME_GENDERS, NAME_ORIGINS } from './names.schema.js';

const columns = {
  id: babyNames.id,
  latin: babyNames.latin,
  bengali: babyNames.bengali,
  devanagari: babyNames.devanagari,
  gender: babyNames.gender,
  meaning: babyNames.meaning,
  origin: babyNames.origin,
  nakshatras: babyNames.nakshatras,
  rashis: babyNames.rashis,
  tags: babyNames.tags,
  license: babyNames.license,
  attribution: babyNames.attribution,
};

export type NameScript = 'latin' | 'bn' | 'deva';
const scriptColumn = (s: NameScript) => (s === 'bn' ? babyNames.bengali : s === 'deva' ? babyNames.devanagari : babyNames.latin);
const like = (s: string) => s.replace(/[%_\\]/g, '\\$&');

export interface NameQuery {
  letter?: string;
  script: NameScript;
  gender?: (typeof NAME_GENDERS)[number];
  nakshatra?: number;
  rashi?: number;
  origin?: (typeof NAME_ORIGINS)[number];
  q?: string;
  limit: number;
  cursor?: string;
}

@Injectable()
export class NamesService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly config: ConfigService<Env, true>,
    private readonly sync: SyncService,
  ) {}

  /** Filter options for the UI: nakshatras with their syllables, rashis, genders, origins. */
  meta() {
    return {
      nakshatras: NAKSHATRAS.map((name, i) => ({
        number: i + 1,
        name,
        syllables: NAKSHATRA_SYLLABLES[i].map((p) => p[0]),
        rashis: [...new Set([1, 2, 3, 4].map((p) => rashiOfPada(i + 1, p)))],
      })),
      rashis: RASHIS.map((name, i) => ({ number: i + 1, name })),
      genders: NAME_GENDERS,
      origins: NAME_ORIGINS,
    };
  }

  async list(q: NameQuery) {
    const cursor = decodeCursor(q.cursor);
    const col = scriptColumn(q.script);
    const term = q.q ? `%${like(q.q)}%` : null;
    const rows = await this.db
      .select(columns)
      .from(babyNames)
      .where(
        and(
          eq(babyNames.status, 'published'),
          q.letter ? ilike(col, `${like(q.letter)}%`) : undefined,
          q.gender ? (q.gender === 'unisex' ? eq(babyNames.gender, 'unisex') : inArray(babyNames.gender, [q.gender, 'unisex'])) : undefined,
          q.nakshatra ? arrayContains(babyNames.nakshatras, [q.nakshatra]) : undefined,
          q.rashi ? arrayContains(babyNames.rashis, [q.rashi]) : undefined,
          q.origin ? eq(babyNames.origin, q.origin) : undefined,
          term ? or(ilike(babyNames.latin, term), ilike(babyNames.bengali, term), ilike(babyNames.devanagari, term), ilike(sql`${babyNames.meaning}::text`, term)) : undefined,
          cursor ? sql`(lower(${babyNames.latin}), ${babyNames.id}) > (${cursor[0]}, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(asc(sql`lower(${babyNames.latin})`), asc(babyNames.id))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > q.limit && last ? encodeCursor([last.latin.toLowerCase(), last.id]) : null };
  }

  /** First letters with counts, for an alphabet strip. */
  letters(script: NameScript) {
    return this.cache.wrap(publicCacheKey('names', 'letters', script), 600, async () => {
      const col = scriptColumn(script);
      const first = script === 'latin' ? sql<string>`upper(left(${col}, 1))` : sql<string>`left(${col}, 1)`;
      return this.db
        .select({ letter: first, count: sql<number>`count(*)`.mapWith(Number) })
        .from(babyNames)
        .where(and(eq(babyNames.status, 'published'), sql`${col} is not null and ${col} <> ''`))
        .groupBy(first)
        .orderBy(first);
    });
  }

  async get(id: string) {
    const [row] = await this.db
      .select({ ...columns, sourceName: sources.name, sourceUrl: sources.url })
      .from(babyNames)
      .leftJoin(sources, eq(sources.id, babyNames.sourceId))
      .where(and(eq(babyNames.id, id), eq(babyNames.status, 'published')));
    if (!row) throw new NotFoundException('Name not found');
    return row;
  }

  private webUrl(path: string) {
    return `${this.config.get('PUBLIC_WEB_URL', { infer: true }).replace(/\/$/, '')}${path}`;
  }

  /** Text and link for the OS share sheet. */
  async share(id: string, locale: Locale) {
    const n = await this.get(id);
    const native = locale === 'bn' ? n.bengali : locale === 'hi' || locale === 'sa' ? n.devanagari : null;
    const url = this.webUrl(`/names/${n.id}`);
    return { url, text: `${native ? `${native} (${n.latin})` : n.latin}: ${pickText(n.meaning, locale)}\n${url}` };
  }

  // ---------- favorites ----------

  favorites(userId: string) {
    return this.db
      .select({ ...columns, favoritedAt: nameFavorites.createdAt })
      .from(nameFavorites)
      .innerJoin(babyNames, eq(babyNames.id, nameFavorites.nameId))
      .where(and(eq(nameFavorites.userId, userId), eq(babyNames.status, 'published')))
      .orderBy(desc(nameFavorites.createdAt));
  }

  async favorite(userId: string, nameId: string, clientUpdatedAt = new Date()) {
    const [n] = await this.db.select({ id: babyNames.id }).from(babyNames).where(eq(babyNames.id, nameId));
    if (!n) throw new NotFoundException('Name not found');
    const [row] = await this.db
      .insert(nameFavorites)
      .values({ userId, nameId, clientUpdatedAt })
      .onConflictDoUpdate({ target: [nameFavorites.userId, nameFavorites.nameId], set: { clientUpdatedAt }, where: newerThanStored(nameFavorites.clientUpdatedAt) })
      .returning();
    return { row, applied: !!row };
  }

  async unfavorite(userId: string, nameId: string) {
    const rows = await this.db
      .delete(nameFavorites)
      .where(and(eq(nameFavorites.userId, userId), eq(nameFavorites.nameId, nameId)))
      .returning({ nameId: nameFavorites.nameId });
    if (rows.length) await this.sync.tombstone(userId, 'name_favorites', nameId);
    return rows.length > 0;
  }

  pullFavorites(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(nameFavorites)
      .where(and(eq(nameFavorites.userId, userId), since ? gt(nameFavorites.updatedAt, since) : undefined))
      .then((rows) => rows.map((r) => ({ id: r.nameId, ...r })));
  }

  // ---------- shared shortlists ----------

  /** Share a shortlist by link (default: all favorites). Links expire after 90 days. */
  async createShare(userId: string, input: { title?: string; nameIds?: string[] }) {
    const ids = input.nameIds?.length ? [...new Set(input.nameIds)] : (await this.favorites(userId)).map((f) => f.id);
    if (!ids.length) throw new BadRequestException('Nothing to share yet');
    if (ids.length > 200) throw new BadRequestException('At most 200 names per shortlist');
    const token = randomBytes(12).toString('base64url');
    await this.db.insert(nameShares).values({ token, userId, title: input.title ?? null, nameIds: ids, expiresAt: new Date(Date.now() + 90 * 86_400_000) });
    return { token, url: this.webUrl(`/names/shared/${token}`) };
  }

  async shared(token: string) {
    const [s] = await this.db.select().from(nameShares).where(eq(nameShares.token, token));
    if (!s || s.expiresAt < new Date()) throw new NotFoundException('This shortlist link has expired');
    const rows = await this.db.select(columns).from(babyNames).where(and(inArray(babyNames.id, s.nameIds), eq(babyNames.status, 'published')));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { title: s.title, createdAt: s.createdAt, names: s.nameIds.map((id) => byId.get(id)).filter((n) => !!n) };
  }

  async exportData(userId: string) {
    const [favorites, shares] = await Promise.all([
      this.db.select().from(nameFavorites).where(eq(nameFavorites.userId, userId)),
      this.db.select().from(nameShares).where(eq(nameShares.userId, userId)),
    ]);
    return { favorites, shares };
  }
}
