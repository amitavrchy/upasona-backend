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
import { divisionOf } from '../../common/scope/division.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { currentBrand } from '../../common/brand.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { PAYMENT_METHODS } from '../membership/membership.schema.js';
import { isoDate } from '../../common/time/dates.js';
import { CONTRIBUTION_STATUS, EVENT_KINDS, INVITE_STATUS, RECURRENCE, communityEvents, type ContributionStatus, type InviteStatus } from './events.schema.js';
import { EventsService } from './events.service.js';
import { OnusthanService, type ContributionInput, type InviteInput } from './events.onusthan.js';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const timelineItem = z.object({
  date: isoDate.nullable().optional(),
  time: hm,
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
});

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
  /** Poster / cover image. */
  coverKey: z.string().max(300).nullable().optional(),
  /** weekly or monthly (same day of the month): a regular sadhay, until recurrenceUntil if given. */
  recurrence: z.enum(RECURRENCE).default('none'),
  recurrenceUntil: isoDate.nullable().optional(),
  /** The programme, step by step. */
  timeline: z.array(timelineItem).max(60).default([]),
  /** Only invited people can see it. */
  inviteOnly: z.boolean().default(false),
  /** Contribution (chada) asked of each invitee, in paisa; null = none. */
  contributionAmount: z.number().int().min(0).max(100_000_000).nullable().optional(),
  currency: z.enum(['BDT', 'INR', 'USD', 'EUR', 'GBP']).default('BDT'),
  /** What the programme is planned to cost, in paisa. */
  budgetAmount: z.number().int().min(0).max(100_000_000_000).nullable().optional(),
  contributionNote: optionalLocalizedText.nullable().optional(),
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
  division: () => communityEvents.regionId,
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

  /** Upcoming events the caller may see (a division's sadhay shows to that division; invite-only ones to invitees). */
  @Get()
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>, @CurrentUser() user: AuthUser | null) {
    return this.events.list(q, user);
  }

  /** The event with its timeline, updates, and the caller's RSVP and invitation. */
  @Get(':id')
  get(@Param('id', { schema: idOrSlug }) id: string, @CurrentUser() user: AuthUser | null) {
    return this.events.get(id, user);
  }

  /** Add to calendar (iCalendar). */
  @Get(':id/ics')
  @Public()
  async ics(@Param('id', { schema: idOrSlug }) id: string, @ReqLocale() locale: Locale, @Res() res: Response) {
    const { ics, slug } = await this.events.ics(id, locale, this.config.get('PUBLIC_WEB_URL', { infer: true }), currentBrand(this.config).app);
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${slug}.ics"` }).send(ics);
  }
}

const rsvpSchema = z.object({
  status: z.enum(['going', 'interested', 'not_going']),
  guests: z.number().int().min(0).max(10).default(0),
  reminderMinutes: z.number().int().min(5).max(7 * 24 * 60).nullable().default(120),
});

const contributionSchema = z
  .object({
    amount: z.number().int().positive().max(100_000_000),
    method: z.enum(PAYMENT_METHODS),
    transactionId: z.string().trim().min(4).max(60).regex(/^[A-Za-z0-9-_/]+$/, 'Letters, digits, - _ / only').optional(),
    payerAccount: z.string().trim().max(60).optional(),
    paidOn: isoDate,
  })
  .superRefine((p, ctx) => {
    if (!['cash', 'other'].includes(p.method) && !p.transactionId) ctx.addIssue({ code: 'custom', message: 'Transaction ID is required for this payment method', path: ['transactionId'] });
  });

@ApiTags('events')
@ApiBearerAuth()
@Can.Anyone()
@Controller()
export class EventsUserController {
  constructor(
    private readonly events: EventsService,
    private readonly onusthan: OnusthanService,
  ) {}

  /** Upcoming events the caller is invited to (home screen: countdown, or pay the contribution). */
  @Get('me/invites')
  invites(@CurrentUser() user: AuthUser) {
    return this.onusthan.mine(user.id, this.events);
  }

  /** Accept or decline an invitation. */
  @Put('events/:id/invite')
  respond(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ status: z.enum(['accepted', 'declined']) }) }) b: { status: 'accepted' | 'declined' }) {
    return this.onusthan.respond(user.id, id, b.status);
  }

  /** Report the contribution paid by bKash/Nagad/Rocket/bank with its transaction ID; an admin confirms it. */
  @Post('events/:id/contribution')
  contribute(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: contributionSchema }) b: ContributionInput) {
    return this.onusthan.contribute(user.id, id, b);
  }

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

const inviteSchema = z
  .object({
    userIds: z.array(z.uuid()).max(5000).optional(),
    tierIds: z.array(z.uuid()).max(50).optional(),
    regionIds: z.array(z.uuid()).max(50).optional(),
    allMembers: z.boolean().optional(),
    contributionAmount: z.number().int().min(0).max(100_000_000).nullable().optional(),
  })
  .refine((b) => b.userIds?.length || b.tierIds?.length || b.regionIds?.length || b.allMembers, { message: 'Choose people, membership types, divisions or all members' });
const reason = z.object({ reason: z.string().trim().min(2).max(500) });

@ApiTags('admin:events')
@ApiBearerAuth()
@Controller('admin/event-tools')
export class EventsAdminController {
  constructor(
    private readonly events: EventsService,
    private readonly onusthan: OnusthanService,
  ) {}

  /** A division's staff act on their own members only, on an event they can see. */
  private async member(user: AuthUser, eventId: string, userId: string) {
    await this.events.assertDivision(user, eventId, true);
    await this.onusthan.assertMemberOf(userId, divisionOf(user));
  }

  /** Invite people; each gets a push (with the contribution asked, if any). */
  @Post(':id/invites')
  @AdminAccess('events', 'write')
  @HttpCode(200)
  async invite(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: inviteSchema }) b: InviteInput) {
    await this.events.assertDivision(user, id);
    return this.onusthan.invite(user.id, id, { ...b, onlyRegionId: divisionOf(user) });
  }

  /** Invitees with their answer and contribution, plus totals (expected, confirmed, awaiting review). */
  @Get(':id/invites')
  @AdminAccess('events', 'read')
  async invites(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidParam }) id: string,
    @Query({ schema: z.object({ contribution: z.enum(CONTRIBUTION_STATUS).optional(), status: z.enum(INVITE_STATUS).optional() }) }) q: { contribution?: ContributionStatus; status?: InviteStatus },
  ) {
    await this.events.assertDivision(user, id, true);
    return this.onusthan.invites(id, { ...q, regionId: divisionOf(user) });
  }

  @Delete(':id/invites/:userId')
  @AdminAccess('events', 'write')
  @HttpCode(200)
  async uninvite(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('userId', { schema: uuidParam }) userId: string) {
    await this.member(user, id, userId);
    return this.onusthan.uninvite(id, userId);
  }

  @Post(':id/invites/:userId/confirm')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async confirm(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: z.object({ note: z.string().trim().max(500).optional() }) }) b: { note?: string }) {
    await this.member(user, id, userId);
    return this.onusthan.confirm(user.id, id, userId, b.note);
  }

  @Post(':id/invites/:userId/reject')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async rejectContribution(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: reason }) b: { reason: string }) {
    await this.member(user, id, userId);
    return this.onusthan.reject(user.id, id, userId, b.reason);
  }

  /** Record a contribution received by hand; confirmed at once. */
  @Post(':id/invites/:userId/record')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async record(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: contributionSchema }) b: ContributionInput) {
    await this.member(user, id, userId);
    return this.onusthan.record(user.id, id, userId, b);
  }

  @Post(':id/invites/:userId/waive')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async waive(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: reason }) b: { reason: string }) {
    await this.member(user, id, userId);
    return this.onusthan.waive(user.id, id, userId, b.reason);
  }

  /** Post news on the event; invitees and RSVPs get a push unless notify is false. */
  @Post(':id/updates')
  @AdminAccess('events', 'write')
  async postUpdate(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ body: localizedText, imageKey: z.string().max(300).nullable().optional(), notify: z.boolean().default(true) }) }) b: { body: Record<string, string>; imageKey?: string | null; notify?: boolean },
  ) {
    await this.events.assertDivision(user, id);
    return this.onusthan.postUpdate(user.id, id, b);
  }

  @Get(':id/updates')
  @AdminAccess('events', 'read')
  async updates(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.events.assertDivision(user, id, true);
    return this.events.updates(id);
  }

  @Delete(':id/updates/:updateId')
  @AdminAccess('events', 'write')
  @HttpCode(204)
  async deleteUpdate(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('updateId', { schema: uuidParam }) updateId: string) {
    await this.events.assertDivision(user, id);
    return this.onusthan.deleteUpdate(id, updateId);
  }

  /** Cancel an event and notify everyone who RSVPed. */
  @Post(':id/cancel')
  @AdminAccess('events', 'publish')
  @HttpCode(200)
  async cancel(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ reason: z.string().trim().min(2).max(500) }) }) b: { reason: string }) {
    await this.events.assertDivision(user, id);
    return this.events.cancel(id, b.reason);
  }

  @Get(':id/attendees')
  @AdminAccess('events', 'read')
  async attendees(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.events.assertDivision(user, id, true);
    return this.events.attendees(id, divisionOf(user));
  }
}

@Module({ controllers: [EventsPublicController, EventsUserController, EventsAdminController, EventsAdmin], providers: [EventsService, OnusthanService], exports: [EventsService] })
export class EventsModule implements OnModuleInit {
  constructor(
    private readonly events: EventsService,
    private readonly onusthan: OnusthanService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'events', export: async (userId) => ({ ...(await this.events.exportData(userId)), ...(await this.onusthan.exportData(userId)) }) });
  }
}
