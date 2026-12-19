import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Authenticate } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam, withoutDefaults } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { tradition } from '../../db/columns.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { temples } from './temples.schema.js';
import { aratiSchema, submissionData, TemplesService, type SubmissionData } from './temples.service.js';
import { PremiumFeature } from '../premium/premium.decorator.js';

const templeBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  tradition: z.enum(tradition.enumValues).default('general'),
  address: z.string().trim().min(3).max(500),
  city: z.string().trim().max(120).nullable().optional(),
  country: z.string().regex(/^[A-Z]{2}$/),
  regionId: z.uuid().nullable().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  aratiTimes: z.array(aratiSchema).max(20).default([]),
  openingHours: optionalLocalizedText.nullable().optional(),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/).nullable().optional(),
  email: z.email().nullable().optional(),
  website: z.url({ protocol: /^https?$/ }).max(300).nullable().optional(),
  coverKey: z.string().max(300).nullable().optional(),
  photoKeys: z.array(z.string().max(300)).max(20).default([]),
  verified: z.boolean().default(false),
  ...contentMeta,
});
const guard = rejectOutOfScope(['name', 'description', 'slug']);
/** What a moderator may change while approving a submission. */
const overridesSchema = withoutDefaults(templeBase.omit({ slug: true, sourceId: true, license: true, attribution: true, verified: true }).partial()).superRefine(guard);

const TemplesAdmin = createAdminCrudController({
  path: 'temples',
  module: 'temples',
  entityType: 'temple',
  table: temples,
  create: templeBase.superRefine(guard),
  update: templeBase.partial().superRefine(guard),
  workflow: true,
  localizedFields: ['name', 'description', 'openingHours'],
  labelField: 'name',
  searchColumns: () => [temples.slug, temples.name, temples.city, temples.address],
  filters: z.object({ country: z.string().regex(/^[A-Z]{2}$/).optional(), verified: z.stringbool().optional() }),
  where: (f) => {
    const parts = [];
    if (f.country) parts.push(eq(temples.country, f.country));
    if (f.verified !== undefined) parts.push(eq(temples.verified, f.verified));
    return parts.length ? and(...parts) : undefined;
  },
  beforeWrite: (d) => (d.verified === true && !d.verifiedAt ? { ...d, verifiedAt: new Date() } : d),
});

const nearbyQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce.number().min(0.1).max(500).default(25),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  tradition: z.enum(tradition.enumValues).optional(),
});
const boxQuery = z.object({
  minLat: z.coerce.number().min(-90).max(90),
  minLng: z.coerce.number().min(-180).max(180),
  maxLat: z.coerce.number().min(-90).max(90),
  maxLng: z.coerce.number().min(-180).max(180),
});
const searchQuery = z.object({
  q: z.string().trim().max(100).optional(),
  city: z.string().trim().max(120).optional(),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  tradition: z.enum(tradition.enumValues).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(500).optional(),
});
const idOrSlug = z.string().min(1).max(80);

@ApiTags('temples')
@Authenticate({ optional: true })
@Can.Anyone()
@PremiumFeature('temples')
@Controller('temples')
export class TemplesPublicController {
  constructor(private readonly temples: TemplesService) {}

  /** Nearest published temples to a point (distance in metres). */
  @Get('nearby')
  nearby(@Query({ schema: nearbyQuery }) q: z.infer<typeof nearbyQuery>) {
    return this.temples.nearby(q);
  }

  /** Map markers within a bounding box. */
  @Get('map')
  map(@Query({ schema: boxQuery }) q: z.infer<typeof boxQuery>) {
    return this.temples.inBox(q);
  }

  @Get()
  search(@Query({ schema: searchQuery }) q: z.infer<typeof searchQuery>) {
    return this.temples.search(q);
  }

  @Get(':id')
  get(@Param('id', { schema: idOrSlug }) id: string) {
    return this.temples.get(id);
  }
}

const submitSchema = z.object({ templeId: z.uuid().optional(), data: submissionData, note: z.string().trim().max(1000).optional() });

@ApiTags('temples')
@ApiBearerAuth()
@Can.Anyone()
@PremiumFeature('temples')
@Controller('me/temples')
export class TemplesUserController {
  constructor(private readonly temples: TemplesService) {}

  @Get('favorites')
  favorites(@CurrentUser() user: AuthUser) {
    return this.temples.favorites(user.id);
  }

  @Put('favorites/:id')
  favorite(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.temples.favorite(user.id, id);
  }

  @Delete('favorites/:id')
  @HttpCode(204)
  async unfavorite(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.temples.unfavorite(user.id, id);
  }

  /** Propose a new temple, or a correction when templeId is given. A moderator verifies it. */
  @Post('submissions')
  submit(@CurrentUser() user: AuthUser, @Body({ schema: submitSchema }) b: { templeId?: string; data: SubmissionData; note?: string }) {
    return this.temples.submit(user.id, b);
  }

  @Get('submissions')
  submissions(@CurrentUser() user: AuthUser) {
    return this.temples.mySubmissions(user.id);
  }
}

@ApiTags('admin:temples')
@ApiBearerAuth()
@Controller('admin/temple-submissions')
export class TempleSubmissionsAdminController {
  constructor(private readonly temples: TemplesService) {}

  @Get()
  @AdminAccess('temples', 'read')
  list(@Query({ schema: z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }) }) q: { status?: 'pending' | 'approved' | 'rejected'; limit: number; offset: number }) {
    return this.temples.submissions(q);
  }

  /** Verify and accept a submission (optionally edited, optionally published at once). */
  @Post(':id/approve')
  @AdminAccess('temples', 'review')
  @HttpCode(200)
  approve(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ overrides: overridesSchema.optional(), publish: z.boolean().default(false), reviewNote: z.string().trim().max(1000).optional(), license: z.string().trim().min(1).max(200).default('CC BY-SA 4.0') }) })
    b: { overrides?: Record<string, unknown>; publish: boolean; reviewNote?: string; license: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.temples.approve(id, user, b);
  }

  @Post(':id/reject')
  @AdminAccess('temples', 'review')
  @HttpCode(200)
  reject(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ reviewNote: z.string().trim().min(2).max(1000) }) }) b: { reviewNote: string }, @CurrentUser() user: AuthUser) {
    return this.temples.reject(id, user, b.reviewNote);
  }
}

@Module({ controllers: [TemplesPublicController, TemplesUserController, TempleSubmissionsAdminController, TemplesAdmin], providers: [TemplesService], exports: [TemplesService] })
export class TemplesModule implements OnModuleInit {
  constructor(
    private readonly temples: TemplesService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'temples', export: (userId) => this.temples.exportData(userId) });
  }
}
