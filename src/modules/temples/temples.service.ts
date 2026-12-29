import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { tradition } from '../../db/columns.js';
import { localizedText, optionalLocalizedText, type LocalizedText } from '../../common/localized.js';
import { ContentService } from '../../common/content/content.service.js';
import { transitionPath } from '../../common/content/workflow.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import { outOfScopeTerm } from '../../common/scope/out-of-scope.js';
import { MediaService } from '../media/media.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { AuthUser } from '../users/user.types.js';
import { hhmm } from '../upasona/upasona.schemas.js';
import { templeFavorites, templeSubmissions, temples } from './temples.schema.js';

export const aratiSchema = z.object({ label: localizedText, time: hhmm, days: z.array(z.number().int().min(0).max(6)).max(7).optional() });
const phone = z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/, 'Invalid phone number');
const website = z.url({ protocol: /^https?$/ }).max(300);

/** Fields a user may propose for a new temple or a correction. */
export const submissionData = z.object({
  name: optionalLocalizedText.refine((n) => Object.values(n).some((v) => v && v.trim()), 'Name is required'),
  description: optionalLocalizedText.optional(),
  tradition: z.enum(tradition.enumValues).optional(),
  address: z.string().trim().min(3).max(500),
  city: z.string().trim().max(120).optional(),
  country: z.string().regex(/^[A-Z]{2}$/, 'Use a 2-letter country code'),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  aratiTimes: z.array(aratiSchema.extend({ label: optionalLocalizedText })).max(20).optional(),
  phone: phone.optional(),
  email: z.email().optional(),
  website: website.optional(),
  photoKeys: z.array(z.string().max(300)).max(10).optional(),
});
export type SubmissionData = z.infer<typeof submissionData>;

const PUBLIC_COLUMNS = {
  id: temples.id,
  slug: temples.slug,
  name: temples.name,
  description: temples.description,
  tradition: temples.tradition,
  address: temples.address,
  city: temples.city,
  country: temples.country,
  latitude: temples.latitude,
  longitude: temples.longitude,
  aratiTimes: temples.aratiTimes,
  openingHours: temples.openingHours,
  phone: temples.phone,
  email: temples.email,
  website: temples.website,
  coverKey: temples.coverKey,
  photoKeys: temples.photoKeys,
  verified: temples.verified,
  license: temples.license,
  attribution: temples.attribution,
  sourceId: temples.sourceId,
  updatedAt: temples.updatedAt,
};

const published = eq(temples.status, 'published');
const earth = (lat: number, lng: number) => sql`ll_to_earth(${lat}::float8, ${lng}::float8)`;
const templeEarth = sql`ll_to_earth(${temples.latitude}, ${temples.longitude})`;

/** Make a URL slug from any script (non-Latin names keep a short random suffix). */
export function slugFor(name: string): string {
  const base = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60)
    .replace(/^-|-$/g, '');
  return `${base || 'temple'}-${Math.random().toString(36).slice(2, 7)}`;
}

@Injectable()
export class TemplesService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly content: ContentService,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
  ) {}

  private async present<T extends { coverKey: string | null; photoKeys: string[] }>(row: T) {
    return {
      ...row,
      coverUrl: row.coverKey ? await this.media.url(row.coverKey) : null,
      photoUrls: await Promise.all(row.photoKeys.map((k) => this.media.url(k))),
    };
  }

  /** Temples near a point, nearest first, within `radiusKm`. */
  async nearby(q: { lat: number; lng: number; radiusKm: number; limit: number; tradition?: string }) {
    const meters = q.radiusKm * 1000;
    const distance = sql<number>`earth_distance(${earth(q.lat, q.lng)}, ${templeEarth})`;
    const rows = await this.db
      .select({ ...PUBLIC_COLUMNS, distanceM: distance.mapWith(Number) })
      .from(temples)
      .where(
        and(
          published,
          sql`earth_box(${earth(q.lat, q.lng)}, ${meters}::float8) @> ${templeEarth}`,
          sql`${distance} <= ${meters}::float8`,
          q.tradition ? eq(temples.tradition, q.tradition as never) : undefined,
        ),
      )
      .orderBy(distance)
      .limit(q.limit);
    return Promise.all(rows.map((r) => this.present({ ...r, distanceM: Math.round(r.distanceM) })));
  }

  /** Map markers inside a bounding box (light rows, no media URLs). */
  async inBox(b: { minLat: number; minLng: number; maxLat: number; maxLng: number }) {
    if (b.minLat > b.maxLat) throw new BadRequestException('minLat is above maxLat');
    // A box crossing the antimeridian has minLng > maxLng.
    const lng = b.minLng <= b.maxLng ? sql`${temples.longitude} between ${b.minLng} and ${b.maxLng}` : sql`(${temples.longitude} >= ${b.minLng} or ${temples.longitude} <= ${b.maxLng})`;
    return this.db
      .select({ id: temples.id, slug: temples.slug, name: temples.name, latitude: temples.latitude, longitude: temples.longitude, tradition: temples.tradition, verified: temples.verified })
      .from(temples)
      .where(and(published, sql`${temples.latitude} between ${b.minLat} and ${b.maxLat}`, lng))
      .limit(500);
  }

  async search(q: { q?: string; city?: string; country?: string; tradition?: string; limit: number; cursor?: string }) {
    const cursor = decodeCursor(q.cursor);
    const term = q.q ? `%${q.q.replace(/[%_]/g, '\\$&')}%` : null;
    const conds: (SQL | undefined)[] = [
      published,
      term ? or(ilike(sql`${temples.name}::text`, term), ilike(temples.address, term), ilike(temples.city, term)) : undefined,
      q.city ? ilike(temples.city, q.city) : undefined,
      q.country ? eq(temples.country, q.country.toUpperCase()) : undefined,
      q.tradition ? eq(temples.tradition, q.tradition as never) : undefined,
      cursor ? sql`(${temples.slug}, ${temples.id}) > (${cursor[0]}, ${cursor[1]}::uuid)` : undefined,
    ];
    const rows = await this.db.select(PUBLIC_COLUMNS).from(temples).where(and(...conds)).orderBy(asc(temples.slug), asc(temples.id)).limit(q.limit + 1);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return { items: await Promise.all(items.map((r) => this.present(r))), nextCursor: rows.length > q.limit && last ? encodeCursor([last.slug, last.id]) : null };
  }

  async get(idOrSlug: string) {
    const [row] = await this.db
      .select(PUBLIC_COLUMNS)
      .from(temples)
      .where(and(published, or(sql`${temples.id}::text = ${idOrSlug}`, eq(temples.slug, idOrSlug))));
    if (!row) throw new NotFoundException('Temple not found');
    return this.present(row);
  }

  // ---------- favorites ----------

  async favorites(userId: string) {
    const rows = await this.db
      .select(PUBLIC_COLUMNS)
      .from(templeFavorites)
      .innerJoin(temples, eq(temples.id, templeFavorites.templeId))
      .where(and(eq(templeFavorites.userId, userId), published))
      .orderBy(desc(templeFavorites.createdAt));
    return Promise.all(rows.map((r) => this.present(r)));
  }

  async favorite(userId: string, templeId: string) {
    await this.get(templeId);
    await this.db.insert(templeFavorites).values({ userId, templeId }).onConflictDoNothing();
    return { ok: true };
  }

  async unfavorite(userId: string, templeId: string) {
    await this.db.delete(templeFavorites).where(and(eq(templeFavorites.userId, userId), eq(templeFavorites.templeId, templeId)));
  }

  // ---------- submissions ----------

  async submit(userId: string, input: { templeId?: string; data: SubmissionData; note?: string }) {
    const term = outOfScopeTerm(input.data.name, input.data.description, input.note);
    if (term) throw new BadRequestException(`Out of scope for this app: ${term}`);
    if (input.templeId) await this.get(input.templeId);
    const pending = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(templeSubmissions)
      .where(and(eq(templeSubmissions.userId, userId), eq(templeSubmissions.status, 'pending')));
    if ((pending[0]?.n ?? 0) >= 10) throw new ConflictException('You already have 10 submissions waiting for review');
    const [row] = await this.db
      .insert(templeSubmissions)
      .values({ userId, kind: input.templeId ? 'correction' : 'new', templeId: input.templeId ?? null, data: input.data, note: input.note ?? null })
      .returning();
    return row;
  }

  mySubmissions(userId: string) {
    return this.db.select().from(templeSubmissions).where(eq(templeSubmissions.userId, userId)).orderBy(desc(templeSubmissions.createdAt)).limit(100);
  }

  submissions(q: { status?: 'pending' | 'approved' | 'rejected'; limit: number; offset: number }) {
    return this.db
      .select()
      .from(templeSubmissions)
      .where(q.status ? eq(templeSubmissions.status, q.status) : undefined)
      .orderBy(asc(templeSubmissions.createdAt))
      .limit(q.limit)
      .offset(q.offset);
  }

  private async pendingSubmission(id: string) {
    const [s] = await this.db.select().from(templeSubmissions).where(eq(templeSubmissions.id, id));
    if (!s) throw new NotFoundException('Submission not found');
    if (s.status !== 'pending') throw new ConflictException(`Submission is already ${s.status}`);
    return s;
  }

  /**
   * Approve: a new temple is created (marked verified) or the correction is applied, with
   * the moderator's edits on top. With `publish`, a new temple goes live in the same step
   * (each workflow step still checks the moderator's permissions).
   */
  async approve(id: string, actor: AuthUser, opts: { overrides?: Record<string, unknown>; publish: boolean; reviewNote?: string; license: string }) {
    const s = await this.pendingSubmission(id);
    const d = { ...(s.data as SubmissionData), ...opts.overrides } as SubmissionData & Record<string, unknown>;
    const name = d.name as Partial<LocalizedText>;
    const fields: Record<string, unknown> = {
      ...d,
      name: { ...name, bn: name.bn || name.en || name.hi || name.sa || '' },
      aratiTimes: (d.aratiTimes ?? []).map((a) => ({ ...a, label: { ...a.label, bn: a.label.bn || a.label.en || a.time } })),
      verified: true,
      verifiedAt: new Date(),
    };
    let templeId = s.templeId;
    if (s.kind === 'new') {
      const row = await this.content.create(temples, 'temple', { ...fields, slug: slugFor(name.en || name.bn || 'temple'), submittedBy: s.userId, license: opts.license, attribution: 'Community submission' }, actor);
      templeId = row.id as string;
      if (opts.publish) {
        for (const to of transitionPath('draft', 'published')) await this.content.transition(temples, 'temple', 'temples', templeId, to, actor);
      }
    } else if (templeId) {
      await this.content.update(temples, 'temple', 'temples', templeId, fields, actor);
    }
    const [row] = await this.db
      .update(templeSubmissions)
      .set({ status: 'approved', templeId, reviewNote: opts.reviewNote ?? null, reviewedBy: actor.id, reviewedAt: new Date() })
      .where(eq(templeSubmissions.id, id))
      .returning();
    await this.notify(s.userId, 'approved', opts.reviewNote);
    return row;
  }

  async reject(id: string, actor: AuthUser, reviewNote: string) {
    const s = await this.pendingSubmission(id);
    const [row] = await this.db
      .update(templeSubmissions)
      .set({ status: 'rejected', reviewNote, reviewedBy: actor.id, reviewedAt: new Date() })
      .where(eq(templeSubmissions.id, id))
      .returning();
    await this.notify(s.userId, 'rejected', reviewNote);
    return row;
  }

  private notify(userId: string, outcome: 'approved' | 'rejected', note?: string) {
    return this.notifications.notifyUser(userId, {
      category: 'community',
      titleKey: `community.submission_${outcome}_title`,
      bodyKey: `community.submission_${outcome}_body`,
      args: { note: note ?? '' },
      data: { type: 'temple_submission', outcome },
    });
  }

  async exportData(userId: string) {
    return {
      submissions: await this.mySubmissions(userId),
      favorites: await this.db.select().from(templeFavorites).where(eq(templeFavorites.userId, userId)),
    };
  }
}
