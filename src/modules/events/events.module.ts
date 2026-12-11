import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, Res, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { ReqLocale } from '../../common/http/locale.decorator.js';
import { localizedText, optionalLocalizedText, type Locale } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { EVENT_KINDS, communityEvents } from './events.schema.js';
import { EventsService } from './events.service.js';

const eventBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  kind: z.enum(EVENT_KINDS).default('satsang'),
  templeId: z.uuid().nullable().optional(),
  regionId: z.uuid().nullable().optional(),
  organizer: z.string().trim().max(200).nullable().optional(),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  timezone: z.string().max(64).default('Asia/Dhaka'),
  venue: z.string().trim().max(200).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  onlineUrl: z.url({ protocol: /^https?$/ }).max(500).nullable().optional(),
  capacity: z.number().int().positive().max(1_000_000).nullable().optional(),
  coverKey: z.string().max(300).nullable().optional(),
  ...contentMeta,
});
const guard = rejectOutOfScope(['title', 'description', 'slug']);
const order = (e: { startsAt?: Date; endsAt?: Date; timezone?: string }, ctx: z.RefinementCtx) => {
  if (e.startsAt && e.endsAt && e.endsAt <= e.startsAt) ctx.addIssue({ code: 'custom', message: 'endsAt must be after startsAt', path: ['endsAt'] });
  if (e.timezone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: e.timezone });
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Unknown timezone', path: ['timezone'] });
    }
  }
};

const EventsAdmin = createAdminCrudController({
  path: 'events',
  module: 'events',
  entityType: 'community_event',
  table: communityEvents,
  create: eventBase.superRefine(guard).superRefine(order),
  update: eventBase.partial().superRefine(guard).superRefine(order),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [communityEvents.slug, communityEvents.title, communityEvents.venue],
  orderColumn: () => communityEvents.startsAt,
});

const listQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  templeId: z.uuid().optional(),
  regionId: z.uuid().optional(),
  kind: z.enum(EVENT_KINDS).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().min(1).max(500).default(50),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
const idOrSlug = z.string().min(1).max(80);

@ApiTags('events')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('events')
export class EventsPublicController {
  constructor(
    private readonly events: EventsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get()
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>) {
    return this.events.list(q);
  }

  @Get(':id')
  get(@Param('id', { schema: idOrSlug }) id: string, @CurrentUser() user: AuthUser | null) {
    return this.events.get(id, user?.id);
  }

  /** Add to calendar (iCalendar). */
  @Get(':id/ics')
  @Public()
  async ics(@Param('id', { schema: idOrSlug }) id: string, @ReqLocale() locale: Locale, @Res() res: Response) {
    const { ics, slug } = await this.events.ics(id, locale, this.config.get('PUBLIC_WEB_URL', { infer: true }));
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${slug}.ics"` }).send(ics);
  }
}

const rsvpSchema = z.object({
  status: z.enum(['going', 'interested', 'not_going']),
  guests: z.number().int().min(0).max(10).default(0),
  reminderMinutes: z.number().int().min(5).max(7 * 24 * 60).nullable().default(120),
});

@ApiTags('events')
@ApiBearerAuth()
@Can.Anyone()
@Controller()
export class EventsUserController {
  constructor(private readonly events: EventsService) {}

  /** RSVP; when the event is full a "going" RSVP is waitlisted (status "waitlist"). */
  @Put('events/:id/rsvp')
  rsvp(@CurrentUser() user: AuthUser, @Param('id', { schema: idOrSlug }) id: string, @Body({ schema: rsvpSchema }) b: z.infer<typeof rsvpSchema>) {
    return this.events.rsvp(user.id, id, b);
  }

  @Delete('events/:id/rsvp')
  @HttpCode(200)
  leave(@CurrentUser() user: AuthUser, @Param('id', { schema: idOrSlug }) id: string) {
    return this.events.leave(user.id, id);
  }

  @Get('me/events')
  mine(@CurrentUser() user: AuthUser) {
    return this.events.myEvents(user.id);
  }
}

@ApiTags('admin:events')
@ApiBearerAuth()
@Controller('admin/event-tools')
export class EventsAdminController {
  constructor(private readonly events: EventsService) {}

  /** Cancel an event and notify everyone who RSVPed. */
  @Post(':id/cancel')
  @AdminAccess('events', 'publish')
  @HttpCode(200)
  cancel(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ reason: z.string().trim().min(2).max(500) }) }) b: { reason: string }) {
    return this.events.cancel(id, b.reason);
  }

  @Get(':id/attendees')
  @AdminAccess('events', 'read')
  attendees(@Param('id', { schema: uuidParam }) id: string) {
    return this.events.attendees(id);
  }
}

@Module({ controllers: [EventsPublicController, EventsUserController, EventsAdminController, EventsAdmin], providers: [EventsService] })
export class EventsModule implements OnModuleInit {
  constructor(
    private readonly events: EventsService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'events', export: (userId) => this.events.exportData(userId) });
  }
}
