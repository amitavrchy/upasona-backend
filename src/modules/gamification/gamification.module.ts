import { Controller, Get, Global, Module, Param, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { BADGE_METRICS, badges, xpSource } from './gamification.schema.js';
import { GamificationService } from './gamification.service.js';

const badgeSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  iconKey: z.string().max(300).nullable().optional(),
  rule: z.object({ metric: z.enum(BADGE_METRICS), source: z.enum(xpSource.enumValues).optional(), threshold: z.number().int().min(1) }),
  ...contentMeta,
});

/** Badge rules are part of the quiz/gamification admin module. */
const BadgesAdmin = createAdminCrudController({
  path: 'badges',
  module: 'quiz',
  entityType: 'badge',
  table: badges,
  create: badgeSchema,
  update: badgeSchema.partial(),
  workflow: true,
  localizedFields: ['name', 'description'],
  labelField: 'name',
  searchColumns: () => [badges.slug, badges.name],
});

@ApiTags('gamification')
@ApiBearerAuth()
@Can.Anyone()
@Controller()
export class GamificationController {
  constructor(private readonly gamification: GamificationService) {}

  /** XP per source, level, quiz/Sanskrit streaks and badges (earned and still to earn). */
  @Get('me/gamification')
  profile(@CurrentUser() user: AuthUser) {
    return this.gamification.profile(user.id);
  }

  /** Leaderboards exist only for quiz and Sanskrit, never for upasona or yoga. */
  @Get('leaderboards/:source')
  leaderboard(
    @CurrentUser() user: AuthUser,
    @Param('source', { schema: z.enum(xpSource.enumValues) }) source: (typeof xpSource.enumValues)[number],
    @Query({ schema: z.object({ period: z.enum(['all', 'week']).default('week') }) }) q: { period: 'all' | 'week' },
  ) {
    return this.gamification.leaderboard(source, q.period, user.id);
  }
}

@Global()
@Module({
  controllers: [GamificationController, BadgesAdmin],
  providers: [GamificationService],
  exports: [GamificationService],
})
export class GamificationModule implements OnModuleInit {
  constructor(
    private readonly gamification: GamificationService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'gamification', export: (userId) => this.gamification.exportData(userId) });
  }
}
