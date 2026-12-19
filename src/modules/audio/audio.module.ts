import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { tradition } from '../../db/columns.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { audioAlbums, audioTracks } from './audio.schema.js';
import { AudioService } from './audio.service.js';
import { PremiumFeature } from '../premium/premium.decorator.js';

const slug = z.string().regex(/^[a-z0-9-]{2,80}$/);
const tags = z.array(z.string().trim().min(1).max(40)).max(30).default([]);
const albumSchema = z.object({
  slug,
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  artist: z.string().max(200).nullable().optional(),
  coverKey: z.string().max(300).nullable().optional(),
  tradition: z.enum(tradition.enumValues).default('general'),
  tags,
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});
const trackSchema = z.object({
  slug,
  albumId: z.uuid().nullable().optional(),
  title: localizedText,
  artist: z.string().max(200).nullable().optional(),
  audioKey: z.string().min(1).max(300),
  durationSeconds: z.number().int().min(1).max(36_000).nullable().optional(),
  fileSize: z.number().int().min(1).nullable().optional(),
  lyrics: optionalLocalizedText.nullable().optional(),
  transliteration: optionalLocalizedText.nullable().optional(),
  meaning: optionalLocalizedText.nullable().optional(),
  trackNumber: z.number().int().min(0).default(0),
  tags,
  ...contentMeta,
});

const AlbumsAdmin = createAdminCrudController({
  path: 'audio/albums',
  module: 'audio',
  entityType: 'audio_album',
  table: audioAlbums,
  create: albumSchema,
  update: albumSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [audioAlbums.slug, audioAlbums.title, audioAlbums.artist],
  orderColumn: () => audioAlbums.sortOrder,
});
const TracksAdmin = createAdminCrudController({
  path: 'audio/tracks',
  module: 'audio',
  entityType: 'audio_track',
  table: audioTracks,
  create: trackSchema,
  update: trackSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'lyrics', 'transliteration', 'meaning'],
  labelField: 'title',
  searchColumns: () => [audioTracks.slug, audioTracks.title, audioTracks.artist],
  filters: z.object({ albumId: z.uuid().optional() }),
  where: (f) => (f.albumId ? eq(audioTracks.albumId, f.albumId) : undefined),
});

const trackQuery = z.object({
  albumId: z.uuid().optional(),
  tag: z.string().max(40).optional(),
  artist: z.string().max(100).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
});
const idOrSlug = z.string().min(1).max(80);
const playlistSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  trackIds: z.array(z.uuid()).max(500).default([]),
});
const playlistPatch = z.object({ name: z.string().trim().min(1).max(100).optional(), trackIds: z.array(z.uuid()).max(500).optional() });

@ApiTags('audio')
@Authenticate({ optional: true })
@Can.Anyone()
@PremiumFeature('audio')
@Controller('audio')
export class AudioPublicController {
  constructor(private readonly audio: AudioService) {}

  @Get('albums')
  albums(@Query({ schema: z.object({ tradition: z.enum(tradition.enumValues).optional(), tag: z.string().max(40).optional() }) }) q: { tradition?: (typeof tradition.enumValues)[number]; tag?: string }) {
    return this.audio.albums(q);
  }

  @Get('albums/:id')
  album(@Param('id', { schema: idOrSlug }) id: string) {
    return this.audio.album(id);
  }

  @Get('tracks')
  tracks(@Query({ schema: trackQuery }) q: z.infer<typeof trackQuery>) {
    return this.audio.tracks(q);
  }

  @Get('popular')
  popular() {
    return this.audio.popular();
  }

  /** Lyrics, stream URL (background/lock-screen playback) and download URL (offline). */
  @Get('tracks/:id')
  track(@Param('id', { schema: idOrSlug }) id: string) {
    return this.audio.track(id);
  }

  /** Re-sign download URLs for saved tracks; `version` tells whether an offline copy is outdated. */
  @Post('offline-manifest')
  @HttpCode(200)
  manifest(@Body({ schema: z.object({ trackIds: z.array(z.uuid()).max(500) }) }) b: { trackIds: string[] }) {
    return this.audio.offlineManifest(b.trackIds);
  }
}

@ApiTags('audio')
@Authenticate({ optional: true })
@Can.Anyone()
@PremiumFeature('audio')
@Controller('audio')
export class AudioPlaysController {
  constructor(private readonly audio: AudioService) {}

  /** Listening event (guests too) for recently played and popular content. */
  @Post('plays')
  @HttpCode(201)
  play(@Body({ schema: z.object({ trackId: z.uuid(), seconds: z.number().int().min(0).max(36_000).default(0) }) }) b: { trackId: string; seconds: number }, @CurrentUser() user: AuthUser | null) {
    return this.audio.recordPlay(user?.id ?? null, b.trackId, b.seconds);
  }
}

@ApiTags('audio')
@ApiBearerAuth()
@Can.Anyone()
@PremiumFeature('audio')
@Controller('me/audio')
export class AudioUserController {
  constructor(private readonly audio: AudioService) {}

  @Get('recent')
  recent(@CurrentUser() user: AuthUser) {
    return this.audio.recent(user.id);
  }

  @Get('favorites')
  favorites(@CurrentUser() user: AuthUser) {
    return this.audio.favorites(user.id);
  }

  @Put('favorites/:trackId')
  async favorite(@CurrentUser() user: AuthUser, @Param('trackId', { schema: uuidParam }) trackId: string) {
    await this.audio.favorite(user.id, trackId);
    return { favorite: true };
  }

  @Delete('favorites/:trackId')
  @HttpCode(204)
  async unfavorite(@CurrentUser() user: AuthUser, @Param('trackId', { schema: uuidParam }) trackId: string) {
    await this.audio.unfavorite(user.id, trackId);
  }

  @Get('playlists')
  playlists(@CurrentUser() user: AuthUser) {
    return this.audio.playlists(user.id);
  }

  @Post('playlists')
  async create(@CurrentUser() user: AuthUser, @Body({ schema: playlistSchema }) b: z.infer<typeof playlistSchema>) {
    return (await this.audio.savePlaylist(user.id, b)).row;
  }

  @Get('playlists/:id')
  playlist(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.audio.playlist(user.id, id);
  }

  /** Rename and/or reorder (send the full trackIds order). */
  @Patch('playlists/:id')
  update(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: playlistPatch }) b: z.infer<typeof playlistPatch>) {
    return this.audio.updatePlaylist(user.id, id, b);
  }

  @Post('playlists/:id/tracks')
  add(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ trackId: z.uuid() }) }) b: { trackId: string }) {
    return this.audio.addToPlaylist(user.id, id, b.trackId);
  }

  @Delete('playlists/:id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.audio.deletePlaylist(user.id, id);
  }
}

const syncPlaylist = playlistSchema.extend({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });
const syncFavorite = z.object({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });

@Module({
  controllers: [AudioPublicController, AudioPlaysController, AudioUserController, AlbumsAdmin, TracksAdmin],
  providers: [AudioService],
  exports: [AudioService],
})
export class AudioModule implements OnModuleInit {
  constructor(
    private readonly audio: AudioService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    const run = async <T extends { id: string }>(records: Record<string, unknown>[], schema: z.ZodType<T>, apply: (r: T) => Promise<{ applied: boolean }>) => {
      const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
      for (const record of records) {
        const parsed = schema.safeParse(record);
        if (!parsed.success) {
          result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
          continue;
        }
        try {
          if ((await apply(parsed.data)).applied) result.applied++;
          else result.stale.push(parsed.data.id);
        } catch (error) {
          result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
        }
      }
      return result;
    };
    this.sync.register({
      name: 'audio_playlists',
      pull: (u, s) => this.audio.pullPlaylists(u, s),
      push: (u, records) => run(records, syncPlaylist, (r) => this.audio.savePlaylist(u, r)),
      remove: async (u, id) => (await this.audio.deletePlaylist(u, id), true),
    });
    // Favorites are keyed by track id.
    this.sync.register({
      name: 'audio_favorites',
      pull: (u, s) => this.audio.pullFavorites(u, s),
      push: (u, records) => run(records, syncFavorite, (r) => this.audio.favorite(u, r.id, r.clientUpdatedAt)),
      remove: (u, id) => this.audio.unfavorite(u, id),
    });
    this.privacy.register({ name: 'audio', export: (userId) => this.audio.exportData(userId) });
  }
}
