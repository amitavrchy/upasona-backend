import { Body, Controller, Get, HttpCode, Module, Param, Patch, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { outOfScopeTerm } from '../../common/scope/out-of-scope.js';
import { isoDate } from '../../common/time/dates.js';
import { tradition } from '../../db/columns.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta, hhmm } from '../upasona/upasona.schemas.js';
import { BOOKING_STATUS, pandits, type BookingStatus, type WeeklyHours } from './pandits.schema.js';
import { PanditsService } from './pandits.service.js';

export const weeklyHours = z
  .array(z.object({ day: z.number().int().min(0).max(6), start: hhmm, end: hhmm }).refine((h) => h.start < h.end, { message: 'start must be before end', path: ['end'] }))
  .max(21);
export const panditServiceSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]{2,40}$/),
  name: localizedText,
  durationMinutes: z.number().int().min(15).max(720),
  fee: z.number().min(0).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  online: z.boolean().optional(),
});
const panditBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  name: localizedText,
  bio: optionalLocalizedText.nullable().optional(),
  photoKey: z.string().max(300).nullable().optional(),
  tradition: z.enum(tradition.enumValues).default('general'),
  languages: z.array(z.string().min(2).max(10)).max(10).default([]),
  services: z.array(panditServiceSchema).max(30).default([]),
  city: z.string().trim().max(120).nullable().optional(),
  serviceArea: z.string().trim().max(300).nullable().optional(),
  requirements: optionalLocalizedText.nullable().optional(),
  unavailableDates: z.array(z.iso.date()).max(366).default([]),
  country: z.string().regex(/^[A-Z]{2}$/),
  regionId: z.uuid().nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  serviceRadiusKm: z.number().int().min(1).max(500).default(25),
  timezone: z.string().max(64).default('Asia/Dhaka'),
  weeklyHours: weeklyHours.default([]),
  acceptingBookings: z.boolean().default(true),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/).nullable().optional(),
  email: z.email().nullable().optional(),
  verified: z.boolean().default(false),
  ...contentMeta,
});
const guard = (p: { name?: unknown; bio?: unknown; services?: { key: string; name: Record<string, string | undefined> }[] }, ctx: z.RefinementCtx) => {
  const term = outOfScopeTerm(p.name as never, p.bio as never, ...(p.services ?? []).flatMap((s) => [s.key, s.name]));
  if (term) ctx.addIssue({ code: 'custom', message: `"${term}" is outside this app's scope`, path: ['services'] });
};
const timezoneCheck = (p: { timezone?: string }, ctx: z.RefinementCtx) => {
  if (!p.timezone) return;
  try {
    new Intl.DateTimeFormat('en', { timeZone: p.timezone });
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Unknown timezone', path: ['timezone'] });
  }
};

const PanditsAdmin = createAdminCrudController({
  path: 'pandits',
  module: 'pandits',
  entityType: 'pandit',
  table: pandits,
  create: panditBase.superRefine(guard).superRefine(timezoneCheck),
  update: panditBase.partial().superRefine(guard).superRefine(timezoneCheck),
  workflow: true,
  localizedFields: ['name', 'bio', 'requirements'],
  labelField: 'name',
  searchColumns: () => [pandits.slug, pandits.name, pandits.city],
});

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  city: z.string().trim().max(120).optional(),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  language: z.string().max(10).optional(),
  service: z.string().max(40).optional(),
  tradition: z.enum(tradition.enumValues).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
const idOrSlug = z.string().min(1).max(80);

@ApiTags('pandits')
@Public()
@Controller('pandits')
export class PanditsPublicController {
  constructor(private readonly pandits: PanditsService) {}

  @Get()
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>) {
    return this.pandits.list(q);
  }

  @Get(':id')
  get(@Param('id', { schema: idOrSlug }) id: string) {
    return this.pandits.get(id);
  }

  /** Weekly hours and busy intervals, to pick a free time. */
  @Get(':id/availability')
  availability(@Param('id', { schema: idOrSlug }) id: string, @Query({ schema: z.object({ from: z.coerce.date(), to: z.coerce.date() }) }) q: { from: Date; to: Date }) {
    return this.pandits.availability(id, q.from, q.to);
  }
}

const requestSchema = z.object({
  serviceKey: z.string().max(40),
  date: isoDate,
  startTime: hhmm,
  mode: z.enum(['in_person', 'online']).default('in_person'),
  address: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
  contactPhone: z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/).optional(),
});
const reason = z.object({ reason: z.string().trim().max(500).optional() });

@ApiTags('pandits')
@ApiBearerAuth()
@Can.Anyone()
@Controller()
export class PanditBookingsController {
  constructor(private readonly pandits: PanditsService) {}

  /** Request a booking; the pandit is notified and accepts or declines. */
  @Post('pandits/:id/bookings')
  request(@CurrentUser() user: AuthUser, @Param('id', { schema: idOrSlug }) id: string, @Body({ schema: requestSchema }) b: z.infer<typeof requestSchema>) {
    return this.pandits.request(user, id, b);
  }

  @Get('me/pandit-bookings')
  mine(@CurrentUser() user: AuthUser) {
    return this.pandits.myBookings(user.id);
  }

  @Get('me/pandit-bookings/:id')
  one(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.pandits.myBooking(user.id, id);
  }

  @Post('me/pandit-bookings/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reason }) b: { reason?: string }) {
    return this.pandits.cancel(id, user, 'user', b.reason);
  }

  @Post('me/pandit-bookings/:id/review')
  review(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(1000).optional() }) }) b: { rating: number; comment?: string }) {
    return this.pandits.review(user.id, id, b);
  }

  // ----- the pandit's own side (account linked by an admin) -----

  @Get('me/pandit')
  profile(@CurrentUser() user: AuthUser) {
    return this.pandits.myPandit(user.id);
  }

  @Patch('me/pandit')
  updateProfile(@CurrentUser() user: AuthUser, @Body({ schema: z.object({ weeklyHours: weeklyHours.optional(), acceptingBookings: z.boolean().optional() }) }) b: { weeklyHours?: WeeklyHours[]; acceptingBookings?: boolean }) {
    return this.pandits.updateMyAvailability(user.id, b);
  }

  @Get('me/pandit/bookings')
  requests(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ status: z.enum(BOOKING_STATUS).optional() }) }) q: { status?: BookingStatus }) {
    return this.pandits.panditBookings(user.id, q.status);
  }

  @Post('me/pandit/bookings/:id/accept')
  @HttpCode(200)
  accept(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.pandits.accept(id, user, 'pandit');
  }

  @Post('me/pandit/bookings/:id/decline')
  @HttpCode(200)
  decline(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reason }) b: { reason?: string }) {
    return this.pandits.decline(id, user, 'pandit', b.reason);
  }

  @Post('me/pandit/bookings/:id/cancel')
  @HttpCode(200)
  panditCancel(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reason }) b: { reason?: string }) {
    return this.pandits.cancel(id, user, 'pandit', b.reason);
  }

  @Post('me/pandit/bookings/:id/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.pandits.complete(id, user, 'pandit');
  }
}

const pageQuery = { limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) };

@ApiTags('admin:pandits')
@ApiBearerAuth()
@Controller('admin/pandit-bookings')
export class PanditBookingsAdminController {
  constructor(private readonly pandits: PanditsService) {}

  @Get()
  @AdminAccess('pandits', 'read')
  list(@Query({ schema: z.object({ status: z.enum(BOOKING_STATUS).optional(), panditId: z.uuid().optional(), ...pageQuery }) }) q: { status?: BookingStatus; panditId?: string; limit: number; offset: number }) {
    return this.pandits.adminBookings(q);
  }

  /** Act for a pandit who has no app account (e.g. after a phone call). */
  @Post(':id/accept')
  @AdminAccess('pandits', 'write')
  @HttpCode(200)
  accept(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.pandits.accept(id, user, 'admin');
  }

  @Post(':id/decline')
  @AdminAccess('pandits', 'write')
  @HttpCode(200)
  decline(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reason }) b: { reason?: string }) {
    return this.pandits.decline(id, user, 'admin', b.reason);
  }

  @Post(':id/cancel')
  @AdminAccess('pandits', 'write')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reason }) b: { reason?: string }) {
    return this.pandits.cancel(id, user, 'admin', b.reason);
  }
}

@ApiTags('admin:pandits')
@ApiBearerAuth()
@Controller('admin/pandit-tools')
export class PanditToolsAdminController {
  constructor(private readonly pandits: PanditsService) {}

  /** Link a pandit profile to the pandit's own app account (null unlinks). */
  @Put('link/:panditId')
  @AdminAccess('pandits', 'write')
  link(@Param('panditId', { schema: uuidParam }) panditId: string, @Body({ schema: z.object({ userId: z.uuid().nullable() }) }) b: { userId: string | null }) {
    return this.pandits.link(panditId, b.userId);
  }

  @Get('reviews')
  @AdminAccess('pandits', 'read')
  reviews(@Query({ schema: z.object({ status: z.enum(['visible', 'pending', 'hidden']).optional(), ...pageQuery }) }) q: { status?: 'visible' | 'pending' | 'hidden'; limit: number; offset: number }) {
    return this.pandits.adminReviews(q);
  }

  @Patch('reviews/:id')
  @AdminAccess('pandits', 'review')
  setReview(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ status: z.enum(['visible', 'hidden']) }) }) b: { status: 'visible' | 'hidden' }) {
    return this.pandits.setReviewStatus(id, b.status);
  }
}

@Module({
  controllers: [PanditsPublicController, PanditBookingsController, PanditBookingsAdminController, PanditToolsAdminController, PanditsAdmin],
  providers: [PanditsService],
})
export class PanditsModule implements OnModuleInit {
  constructor(
    private readonly pandits: PanditsService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'pandits', export: (userId) => this.pandits.exportData(userId) });
  }
}

