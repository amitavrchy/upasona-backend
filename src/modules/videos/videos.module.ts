import { Controller, Delete, Get, HttpCode, Module, Param, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Authenticate } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam, withoutDefaults } from '../../common/content/admin-crud.factory.js';
import { LOCALES, localizedText, optionalLocalizedText } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { tradition } from '../../db/columns.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { videoSourceProblem } from './videos.logic.js';
import { VIDEO_CATEGORIES, VIDEO_PROVIDERS, videos } from './videos.schema.js';
import { VideosService } from './videos.service.js';
import { PremiumFeature } from '../premium/premium.decorator.js';

const videoSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  category: z.enum(VIDEO_CATEGORIES).default('other'),
  tradition: z.enum(tradition.enumValues).default('general'),
  language: z.enum(LOCALES).nullable().optional(),
  provider: z.enum(VIDEO_PROVIDERS).default('upload'),
  videoKey: z.string().min(1).max(300).nullable().optional(),
  externalUrl: z.url({ protocol: /^https$/ }).max(1000).nullable().optional(),
  thumbnailKey: z.string().max(300).nullable().optional(),
  durationSeconds: z.number().int().min(1).max(86_400).nullable().optional(),
  speaker: z.string().trim().max(200).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});
const guard = rejectOutOfScope(['title', 'slug', 'description', 'tags']);
/** Provider and source must agree; on update this only runs when the provider is sent. */
const source = (v: { provider?: (typeof VIDEO_PROVIDERS)[number]; externalUrl?: string | null; videoKey?: string | null }, ctx: z.RefinementCtx) => {
  if (!v.provider) return;
  const problem = videoSourceProblem(v.provider, v.externalUrl, v.videoKey);
  if (problem) ctx.addIssue({ code: 'custom', message: problem, path: [v.provider === 'upload' ? 'videoKey' : 'externalUrl'] });
};

const VideosAdmin = createAdminCrudController({
  path: 'videos',
  module: 'videos',
  entityType: 'video',
  table: videos,
  create: videoSchema.superRefine(guard).superRefine(source),
  update: withoutDefaults(videoSchema).superRefine(guard).superRefine(source),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [videos.slug, videos.title, videos.speaker],
  filters: z.object({ category: z.enum(VIDEO_CATEGORIES).optional() }),
  where: (f) => (f.category ? eq(videos.category, f.category) : undefined),
  orderColumn: () => videos.sortOrder,
});

const listQuery = z.object({
  category: z.enum(VIDEO_CATEGORIES).optional(),
  tradition: z.enum(tradition.enumValues).optional(),
  tag: z.string().max(40).optional(),
  language: z.enum(LOCALES).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});
const idOrSlug = z.string().min(1).max(80);

@ApiTags('videos')
@Authenticate({ optional: true })
@Can.Anyone()
@PremiumFeature('videos')
@Controller('videos')
export class VideosPublicController {
  constructor(private readonly videos: VideosService) {}

  /** Published videos, newest first (pinned first). Filter by category, tradition, tag, language; `q` searches title, description and speaker. */
  @Get()
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>) {
    return this.videos.list(q);
  }

  /** Categories that have published videos, with counts. */
  @Get('categories')
  categories() {
    return this.videos.categories();
  }

  /** One video: `streamUrl` (uploaded or direct file), `embedUrl` (YouTube/Vimeo), `downloadUrl` (uploaded only), source and related videos. */
  @Get(':id')
  detail(@Param('id', { schema: idOrSlug }) id: string) {
    return this.videos.detail(id);
  }
}

@ApiTags('videos')
@ApiBearerAuth()
@Can.Anyone()
@PremiumFeature('videos')
@Controller('me/videos')
export class VideosUserController {
  constructor(private readonly videos: VideosService) {}

  @Get('favorites')
  favorites(@CurrentUser() user: AuthUser) {
    return this.videos.favorites(user.id);
  }

  @Put('favorites/:videoId')
  async favorite(@CurrentUser() user: AuthUser, @Param('videoId', { schema: uuidParam }) videoId: string) {
    await this.videos.favorite(user.id, videoId);
    return { favorite: true };
  }

  @Delete('favorites/:videoId')
  @HttpCode(204)
  async unfavorite(@CurrentUser() user: AuthUser, @Param('videoId', { schema: uuidParam }) videoId: string) {
    await this.videos.unfavorite(user.id, videoId);
  }
}

const syncFavorite = z.object({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });

@Module({ controllers: [VideosPublicController, VideosUserController, VideosAdmin], providers: [VideosService], exports: [VideosService] })
export class VideosModule implements OnModuleInit {
  constructor(
    private readonly videos: VideosService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    // Favorites are keyed by video id.
    this.sync.register({
      name: 'video_favorites',
      pull: (u, s) => this.videos.pullFavorites(u, s),
      push: async (u, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        for (const record of records) {
          const parsed = syncFavorite.safeParse(record);
          if (!parsed.success) {
            result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          try {
            if ((await this.videos.favorite(u, parsed.data.id, parsed.data.clientUpdatedAt)).applied) result.applied++;
            else result.stale.push(parsed.data.id);
          } catch (error) {
            result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
          }
        }
        return result;
      },
      remove: (u, id) => this.videos.unfavorite(u, id),
    });
    this.privacy.register({ name: 'videos', export: (userId) => this.videos.exportData(userId) });
  }
}
