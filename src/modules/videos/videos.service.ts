import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, arrayContains, asc, desc, eq, gt, ilike, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources } from '../../db/core.schema.js';
import type { Tradition } from '../../db/columns.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import { newerThanStored } from '../sync/lww.js';
import { SyncService } from '../sync/sync.service.js';
import { MediaService } from '../media/media.service.js';
import { embedUrl, providerThumbnail } from './videos.logic.js';
import { VIDEO_CATEGORIES, videoFavorites, videos, type VideoCategory } from './videos.schema.js';

const summary = {
  id: videos.id,
  slug: videos.slug,
  title: videos.title,
  description: videos.description,
  category: videos.category,
  tradition: videos.tradition,
  language: videos.language,
  provider: videos.provider,
  externalUrl: videos.externalUrl,
  thumbnailKey: videos.thumbnailKey,
  sortOrder: videos.sortOrder,
  durationSeconds: videos.durationSeconds,
  speaker: videos.speaker,
  tags: videos.tags,
  version: videos.version,
  license: videos.license,
  attribution: videos.attribution,
  publishedAt: videos.publishedAt,
};

type SummaryRow = { provider: (typeof videos.$inferSelect)['provider']; externalUrl: string | null; thumbnailKey: string | null };

const published = eq(videos.status, 'published');
const escapeLike = (s: string) => s.replace(/[%_\\]/g, '\\$&');

export type VideoListQuery = { category?: VideoCategory; tradition?: Tradition; tag?: string; language?: string; q?: string; limit: number; cursor?: string };

@Injectable()
export class VideosService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly sync: SyncService,
  ) {}

  /** Adds `thumbnailUrl` (uploaded image or the provider's) and `embedUrl`. */
  private async present<T extends SummaryRow>(rows: T[]) {
    return Promise.all(
      rows.map(async ({ thumbnailKey, ...row }) => ({
        ...row,
        thumbnailUrl: (await this.media.url(thumbnailKey)) ?? providerThumbnail(row.provider, row.externalUrl),
        embedUrl: embedUrl(row.provider, row.externalUrl),
      })),
    );
  }

  /** Published video counts per category (empty categories omitted). */
  categories() {
    return this.cache.wrap(publicCacheKey('videos', 'categories'), 300, async () => {
      const rows = await this.db
        .select({ category: videos.category, count: sql<number>`count(*)`.mapWith(Number) })
        .from(videos)
        .where(published)
        .groupBy(videos.category);
      const counts = new Map(rows.map((r) => [r.category, r.count]));
      return VIDEO_CATEGORIES.filter((c) => counts.has(c)).map((c) => ({ category: c, count: counts.get(c)! }));
    });
  }

  /** Newest first, filtered and searchable (title, description, speaker), cursor paginated. */
  async list(q: VideoListQuery) {
    const cursor = decodeCursor(q.cursor);
    const term = q.q ? `%${escapeLike(q.q)}%` : null;
    const rows = await this.db
      .select(summary)
      .from(videos)
      .where(
        and(
          published,
          q.category ? eq(videos.category, q.category) : undefined,
          q.tradition ? eq(videos.tradition, q.tradition) : undefined,
          q.tag ? arrayContains(videos.tags, [q.tag]) : undefined,
          q.language ? eq(videos.language, q.language as never) : undefined,
          term
            ? or(ilike(sql`${videos.title}::text`, term), ilike(sql`coalesce(${videos.description}::text, '')`, term), ilike(sql`coalesce(${videos.speaker}, '')`, term))
            : undefined,
          cursor
            ? sql`(${videos.sortOrder} > ${Number(cursor[0])}::int or (${videos.sortOrder} = ${Number(cursor[0])}::int and (${videos.publishedAt}, ${videos.id}) < (${cursor[1]}::timestamptz, ${cursor[2]}::uuid)))`
            : undefined,
        ),
      )
      // Lower sortOrder first (admins pin videos), then newest.
      .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.id))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return {
      items: await this.present(items),
      nextCursor: rows.length > q.limit && last?.publishedAt ? encodeCursor([last.sortOrder ?? 0, last.publishedAt, last.id]) : null,
    };
  }

  async detail(idOrSlug: string) {
    const [row] = await this.db
      .select({ ...summary, videoKey: videos.videoKey, sourceName: sources.name, sourceUrl: sources.url })
      .from(videos)
      .leftJoin(sources, eq(sources.id, videos.sourceId))
      .where(and(published, or(sql`${videos.id}::text = ${idOrSlug}`, eq(videos.slug, idOrSlug))));
    if (!row) throw new NotFoundException('Video not found');
    const { videoKey, ...rest } = row;
    const [view] = await this.present([rest]);
    const ext = videoKey?.match(/\.[a-z0-9]{2,4}$/i)?.[0] ?? '.mp4';
    return {
      ...view!,
      streamUrl: row.provider === 'upload' ? await this.media.url(videoKey) : row.provider === 'url' ? row.externalUrl : null,
      downloadUrl: row.provider === 'upload' && videoKey ? await this.media.url(videoKey, { download: `${row.slug}${ext}` }) : null,
      related: await this.related(row.id, row.category),
    };
  }

  private async related(id: string, category: VideoCategory) {
    const rows = await this.db
      .select(summary)
      .from(videos)
      .where(and(published, eq(videos.category, category), sql`${videos.id} <> ${id}`))
      .orderBy(desc(videos.publishedAt))
      .limit(6);
    return this.present(rows);
  }

  // ---------- favorites ----------

  async favorites(userId: string) {
    const rows = await this.db
      .select({ ...summary, favoritedAt: videoFavorites.createdAt })
      .from(videoFavorites)
      .innerJoin(videos, eq(videos.id, videoFavorites.videoId))
      .where(and(eq(videoFavorites.userId, userId), published))
      .orderBy(desc(videoFavorites.createdAt));
    return this.present(rows);
  }

  async favorite(userId: string, videoId: string, clientUpdatedAt = new Date()) {
    const [v] = await this.db.select({ id: videos.id }).from(videos).where(eq(videos.id, videoId));
    if (!v) throw new NotFoundException('Video not found');
    const [row] = await this.db
      .insert(videoFavorites)
      .values({ userId, videoId, clientUpdatedAt })
      .onConflictDoUpdate({ target: [videoFavorites.userId, videoFavorites.videoId], set: { clientUpdatedAt }, where: newerThanStored(videoFavorites.clientUpdatedAt) })
      .returning();
    return { row, applied: !!row };
  }

  async unfavorite(userId: string, videoId: string) {
    const rows = await this.db
      .delete(videoFavorites)
      .where(and(eq(videoFavorites.userId, userId), eq(videoFavorites.videoId, videoId)))
      .returning({ videoId: videoFavorites.videoId });
    if (rows.length) await this.sync.tombstone(userId, 'video_favorites', videoId);
    return rows.length > 0;
  }

  pullFavorites(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(videoFavorites)
      .where(and(eq(videoFavorites.userId, userId), since ? gt(videoFavorites.updatedAt, since) : undefined))
      .then((rows) => rows.map((r) => ({ id: r.videoId, ...r })));
  }

  async exportData(userId: string) {
    return { favorites: await this.db.select().from(videoFavorites).where(eq(videoFavorites.userId, userId)) };
  }
}
