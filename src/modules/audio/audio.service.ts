import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, arrayContains, asc, desc, eq, gt, gte, ilike, inArray, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources } from '../../db/core.schema.js';
import type { Tradition } from '../../db/columns.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import { newerThanStored } from '../sync/lww.js';
import { SyncService } from '../sync/sync.service.js';
import { MediaService } from '../media/media.service.js';
import { audioAlbums, audioFavorites, audioPlaylists, audioPlays, audioTracks } from './audio.schema.js';
import { ref } from '../../db/ref.js';

const trackSummary = {
  id: audioTracks.id,
  slug: audioTracks.slug,
  albumId: audioTracks.albumId,
  title: audioTracks.title,
  artist: audioTracks.artist,
  durationSeconds: audioTracks.durationSeconds,
  fileSize: audioTracks.fileSize,
  trackNumber: audioTracks.trackNumber,
  tags: audioTracks.tags,
  version: audioTracks.version,
  license: audioTracks.license,
  attribution: audioTracks.attribution,
};

const albumSummary = {
  id: audioAlbums.id,
  slug: audioAlbums.slug,
  title: audioAlbums.title,
  description: audioAlbums.description,
  artist: audioAlbums.artist,
  coverKey: audioAlbums.coverKey,
  tradition: audioAlbums.tradition,
  tags: audioAlbums.tags,
  license: audioAlbums.license,
  attribution: audioAlbums.attribution,
  publishedAt: audioAlbums.publishedAt,
};

const MAX_PLAYLIST = 500;
const published = eq(audioTracks.status, 'published');
const byIdOrSlug = (idCol: typeof audioTracks.id | typeof audioAlbums.id, slugCol: typeof audioTracks.slug | typeof audioAlbums.slug, v: string) =>
  or(sql`${idCol}::text = ${v}`, eq(slugCol, v));

@Injectable()
export class AudioService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly sync: SyncService,
  ) {}

  // ---------- catalog ----------

  albums(q: { tradition?: Tradition; tag?: string }) {
    return this.cache.wrap(publicCacheKey('audio', 'albums', q.tradition, q.tag), 300, async () => {
      const rows = await this.db
        .select({
          ...albumSummary,
          tracks: sql<number>`(select count(*) from audio_tracks t where t.album_id = ${ref(audioAlbums.id)} and t.status = 'published')`.mapWith(Number),
        })
        .from(audioAlbums)
        .where(and(eq(audioAlbums.status, 'published'), q.tradition ? eq(audioAlbums.tradition, q.tradition) : undefined, q.tag ? arrayContains(audioAlbums.tags, [q.tag]) : undefined))
        .orderBy(asc(audioAlbums.sortOrder), desc(audioAlbums.publishedAt));
      return this.media.withUrls(rows);
    });
  }

  async album(idOrSlug: string) {
    const [album] = await this.db
      .select({ ...albumSummary, sourceName: sources.name, sourceUrl: sources.url })
      .from(audioAlbums)
      .leftJoin(sources, eq(sources.id, audioAlbums.sourceId))
      .where(and(eq(audioAlbums.status, 'published'), byIdOrSlug(audioAlbums.id, audioAlbums.slug, idOrSlug)));
    if (!album) throw new NotFoundException('Album not found');
    const tracks = await this.db
      .select(trackSummary)
      .from(audioTracks)
      .where(and(published, eq(audioTracks.albumId, album.id)))
      .orderBy(asc(audioTracks.trackNumber), asc(audioTracks.slug));
    const [withCover] = await this.media.withUrls([album]);
    return { ...withCover, tracks };
  }

  async tracks(q: { albumId?: string; tag?: string; artist?: string; q?: string; limit: number; cursor?: string }) {
    const cursor = decodeCursor(q.cursor);
    const term = q.q ? `%${q.q.replace(/[%_]/g, '\\$&')}%` : null;
    const rows = await this.db
      .select({ ...trackSummary, publishedAt: audioTracks.publishedAt })
      .from(audioTracks)
      .where(
        and(
          published,
          q.albumId ? eq(audioTracks.albumId, q.albumId) : undefined,
          q.tag ? arrayContains(audioTracks.tags, [q.tag]) : undefined,
          q.artist ? ilike(audioTracks.artist, `%${q.artist.replace(/[%_]/g, '\\$&')}%`) : undefined,
          term ? or(ilike(sql`${audioTracks.title}::text`, term), ilike(sql`coalesce(${audioTracks.lyrics}::text, '')`, term), ilike(audioTracks.artist, term)) : undefined,
          cursor ? sql`(${audioTracks.publishedAt}, ${audioTracks.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(audioTracks.publishedAt), desc(audioTracks.id))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > q.limit && last?.publishedAt ? encodeCursor([last.publishedAt, last.id]) : null };
  }

  /** Full track: lyrics in every language, a stream URL and a download URL for offline. */
  async track(idOrSlug: string) {
    const [row] = await this.db
      .select({
        ...trackSummary,
        audioKey: audioTracks.audioKey,
        lyrics: audioTracks.lyrics,
        transliteration: audioTracks.transliteration,
        meaning: audioTracks.meaning,
        albumTitle: audioAlbums.title,
        albumCoverKey: audioAlbums.coverKey,
        sourceName: sources.name,
        sourceUrl: sources.url,
      })
      .from(audioTracks)
      .leftJoin(audioAlbums, eq(audioAlbums.id, audioTracks.albumId))
      .leftJoin(sources, eq(sources.id, audioTracks.sourceId))
      .where(and(published, byIdOrSlug(audioTracks.id, audioTracks.slug, idOrSlug)));
    if (!row) throw new NotFoundException('Track not found');
    const { audioKey, albumCoverKey, ...rest } = row;
    return {
      ...rest,
      coverUrl: await this.media.url(albumCoverKey),
      streamUrl: await this.media.url(audioKey),
      downloadUrl: await this.media.url(audioKey, { download: `${row.slug}${audioKey.match(/\.[a-z0-9]{2,4}$/i)?.[0] ?? '.mp3'}` }),
    };
  }

  /** For offline: fresh download URLs plus a version to tell whether a saved copy is outdated. */
  async offlineManifest(trackIds: string[]) {
    if (!trackIds.length) return [];
    const rows = await this.db
      .select({ ...trackSummary, audioKey: audioTracks.audioKey, updatedAt: audioTracks.updatedAt })
      .from(audioTracks)
      .where(and(published, inArray(audioTracks.id, trackIds)));
    return Promise.all(
      rows.map(async ({ audioKey, ...r }) => ({ ...r, downloadUrl: await this.media.url(audioKey, { download: `${r.slug}.mp3` }) })),
    );
  }

  popular(days = 30, limit = 20) {
    return this.cache.wrap(publicCacheKey('audio', 'popular', days, limit), 600, () =>
      this.db
        .select({ ...trackSummary, plays: sql<number>`count(${audioPlays.id})`.mapWith(Number) })
        .from(audioPlays)
        .innerJoin(audioTracks, eq(audioTracks.id, audioPlays.trackId))
        .where(and(published, gte(audioPlays.createdAt, new Date(Date.now() - days * 86_400_000))))
        .groupBy(audioTracks.id)
        .orderBy(desc(sql`count(${audioPlays.id})`))
        .limit(limit),
    );
  }

  async recordPlay(userId: string | null, trackId: string, seconds: number) {
    const [t] = await this.db.select({ id: audioTracks.id }).from(audioTracks).where(and(published, eq(audioTracks.id, trackId)));
    if (!t) throw new NotFoundException('Track not found');
    await this.db.insert(audioPlays).values({ userId, trackId, seconds });
    return { recorded: true };
  }

  async recent(userId: string, limit = 20) {
    const rows = await this.db
      .select({ ...trackSummary, lastPlayedAt: sql<Date>`max(${audioPlays.createdAt})` })
      .from(audioPlays)
      .innerJoin(audioTracks, eq(audioTracks.id, audioPlays.trackId))
      .where(and(eq(audioPlays.userId, userId), published))
      .groupBy(audioTracks.id)
      .orderBy(desc(sql`max(${audioPlays.createdAt})`))
      .limit(limit);
    return rows;
  }

  // ---------- favorites ----------

  favorites(userId: string) {
    return this.db
      .select({ ...trackSummary, favoritedAt: audioFavorites.createdAt })
      .from(audioFavorites)
      .innerJoin(audioTracks, eq(audioTracks.id, audioFavorites.trackId))
      .where(and(eq(audioFavorites.userId, userId), published))
      .orderBy(desc(audioFavorites.createdAt));
  }

  async favorite(userId: string, trackId: string, clientUpdatedAt = new Date()) {
    const [t] = await this.db.select({ id: audioTracks.id }).from(audioTracks).where(eq(audioTracks.id, trackId));
    if (!t) throw new NotFoundException('Track not found');
    const [row] = await this.db
      .insert(audioFavorites)
      .values({ userId, trackId, clientUpdatedAt })
      .onConflictDoUpdate({ target: [audioFavorites.userId, audioFavorites.trackId], set: { clientUpdatedAt }, where: newerThanStored(audioFavorites.clientUpdatedAt) })
      .returning();
    return { row, applied: !!row };
  }

  async unfavorite(userId: string, trackId: string) {
    const rows = await this.db
      .delete(audioFavorites)
      .where(and(eq(audioFavorites.userId, userId), eq(audioFavorites.trackId, trackId)))
      .returning({ trackId: audioFavorites.trackId });
    if (rows.length) await this.sync.tombstone(userId, 'audio_favorites', trackId);
    return rows.length > 0;
  }

  pullFavorites(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(audioFavorites)
      .where(and(eq(audioFavorites.userId, userId), since ? gt(audioFavorites.updatedAt, since) : undefined))
      .then((rows) => rows.map((r) => ({ id: r.trackId, ...r })));
  }

  // ---------- playlists ----------

  playlists(userId: string) {
    return this.db
      .select({ id: audioPlaylists.id, name: audioPlaylists.name, trackCount: sql<number>`cardinality(${audioPlaylists.trackIds})`.mapWith(Number), updatedAt: audioPlaylists.updatedAt })
      .from(audioPlaylists)
      .where(eq(audioPlaylists.userId, userId))
      .orderBy(desc(audioPlaylists.updatedAt));
  }

  async playlist(userId: string, id: string) {
    const [p] = await this.db.select().from(audioPlaylists).where(and(eq(audioPlaylists.id, id), eq(audioPlaylists.userId, userId)));
    if (!p) throw new NotFoundException('Playlist not found');
    const rows = p.trackIds.length ? await this.db.select(trackSummary).from(audioTracks).where(and(published, inArray(audioTracks.id, p.trackIds))) : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Keep the user's order; unpublished or deleted tracks drop out.
    return { ...p, tracks: p.trackIds.map((t) => byId.get(t)).filter((t) => !!t) };
  }

  private async checkTracks(trackIds: string[]) {
    if (trackIds.length > MAX_PLAYLIST) throw new BadRequestException(`At most ${MAX_PLAYLIST} tracks per playlist`);
    const unique = [...new Set(trackIds)];
    if (!unique.length) return;
    const found = await this.db.select({ id: audioTracks.id }).from(audioTracks).where(inArray(audioTracks.id, unique));
    if (found.length !== unique.length) throw new BadRequestException('Unknown track in playlist');
  }

  /** Create or replace (last-write-wins on clientUpdatedAt). */
  async savePlaylist(userId: string, input: { id?: string; name: string; trackIds: string[]; clientUpdatedAt?: Date }) {
    await this.checkTracks(input.trackIds);
    const values = { id: input.id ?? randomUUID(), userId, name: input.name, trackIds: input.trackIds, clientUpdatedAt: input.clientUpdatedAt ?? new Date() };
    const [row] = await this.db
      .insert(audioPlaylists)
      .values(values)
      .onConflictDoUpdate({
        target: audioPlaylists.id,
        set: { name: values.name, trackIds: values.trackIds, clientUpdatedAt: values.clientUpdatedAt },
        where: and(newerThanStored(audioPlaylists.clientUpdatedAt), eq(audioPlaylists.userId, userId)),
      })
      .returning();
    return { row, applied: !!row };
  }

  async updatePlaylist(userId: string, id: string, patch: { name?: string; trackIds?: string[] }) {
    const [p] = await this.db.select().from(audioPlaylists).where(and(eq(audioPlaylists.id, id), eq(audioPlaylists.userId, userId)));
    if (!p) throw new NotFoundException('Playlist not found');
    return (await this.savePlaylist(userId, { id, name: patch.name ?? p.name, trackIds: patch.trackIds ?? p.trackIds })).row;
  }

  async addToPlaylist(userId: string, id: string, trackId: string) {
    const p = await this.playlist(userId, id);
    if (p.trackIds.includes(trackId)) return p;
    await this.updatePlaylist(userId, id, { trackIds: [...p.trackIds, trackId] });
    return this.playlist(userId, id);
  }

  async deletePlaylist(userId: string, id: string) {
    const rows = await this.db.delete(audioPlaylists).where(and(eq(audioPlaylists.id, id), eq(audioPlaylists.userId, userId))).returning({ id: audioPlaylists.id });
    if (!rows.length) throw new NotFoundException('Playlist not found');
    await this.sync.tombstone(userId, 'audio_playlists', id);
  }

  pullPlaylists(userId: string, since: Date | null) {
    return this.db.select().from(audioPlaylists).where(and(eq(audioPlaylists.userId, userId), since ? gt(audioPlaylists.updatedAt, since) : undefined));
  }

  async exportData(userId: string) {
    const [playlists, favorites, plays] = await Promise.all([
      this.db.select().from(audioPlaylists).where(eq(audioPlaylists.userId, userId)),
      this.db.select().from(audioFavorites).where(eq(audioFavorites.userId, userId)),
      this.db.select().from(audioPlays).where(eq(audioPlays.userId, userId)).orderBy(desc(audioPlays.createdAt)).limit(10_000),
    ]);
    return { playlists, favorites, plays };
  }
}
