import { Body, Controller, Get, Headers, HttpCode, Module, Param, Post, Query, Res, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { ReqLocale } from '../../common/http/locale.decorator.js';
import { localizedText, optionalLocalizedText, type Locale } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { centralOnly, divisionOf } from '../../common/scope/division.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { SUPPORTED_CURRENCIES } from './donations.money.js';
import { DonationAppealsService } from './donations.appeals.js';
import { APPEAL_AUDIENCE, DONATION_METHODS, DONATION_STATUS, RECORDED_METHODS, donationAppeals, donationCampaigns, type AppealAudience, type DonationMethod, type DonationStatus } from './donations.schema.js';
import { DonationsService, type CreateDonation, type RecordDonation } from './donations.service.js';

const currency = z.enum(SUPPORTED_CURRENCIES as [string, ...string[]]);
const campaignBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  templeId: z.uuid().nullable().optional(),
  /** A division's own campaign; empty = the whole organisation. */
  regionId: z.uuid().nullable().optional(),
  /** The programme it raises money for. */
  eventId: z.uuid().nullable().optional(),
  beneficiary: z.string().trim().min(2).max(300),
  registrationInfo: z.string().trim().max(300).nullable().optional(),
  currency: currency.default('BDT'),
  acceptedCurrencies: z.array(currency).min(1).max(10).default(['BDT']),
  goalAmount: z.number().int().positive().nullable().optional(),
  presetAmounts: z.array(z.number().int().positive()).max(8).default([]),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  coverKey: z.string().max(300).nullable().optional(),
  ...contentMeta,
});
const guard = rejectOutOfScope(['title', 'description', 'slug']);
const dates = (c: { startsAt?: Date | null; endsAt?: Date | null; currency?: string; acceptedCurrencies?: string[] }, ctx: z.RefinementCtx) => {
  if (c.startsAt && c.endsAt && c.endsAt <= c.startsAt) ctx.addIssue({ code: 'custom', message: 'endsAt must be after startsAt', path: ['endsAt'] });
  if (c.currency && c.acceptedCurrencies && !c.acceptedCurrencies.includes(c.currency)) ctx.addIssue({ code: 'custom', message: 'The main currency must be accepted', path: ['acceptedCurrencies'] });
};

const CampaignsAdmin = createAdminCrudController({
  path: 'donations/campaigns',
  module: 'donations',
  entityType: 'donation_campaign',
  table: donationCampaigns,
  create: campaignBase.superRefine(guard).superRefine(dates),
  update: campaignBase.partial().superRefine(guard).superRefine(dates),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [donationCampaigns.slug, donationCampaigns.title],
  division: () => donationCampaigns.regionId,
});

const appealBase = z.object({
  campaignId: z.uuid().nullable().optional(),
  title: localizedText,
  /** The context: why the money is needed, what it will do. */
  message: localizedText,
  audience: z.enum(APPEAL_AUDIENCE).default('members'),
  tierIds: z.array(z.uuid()).max(50).default([]),
  suggestedAmount: z.number().int().positive().max(10_000_000_000).nullable().optional(),
  currency: currency.default('BDT'),
  deadline: z.coerce.date().nullable().optional(),
});
const appealTiers = (a: { audience?: AppealAudience; tierIds?: string[] }, ctx: z.RefinementCtx) => {
  if (a.audience === 'tiers' && !a.tierIds?.length) ctx.addIssue({ code: 'custom', message: 'Choose at least one membership type', path: ['tierIds'] });
};
const appealGuard = rejectOutOfScope(['title', 'message']);

const AppealsAdmin = createAdminCrudController({
  path: 'donations/appeals',
  module: 'donations',
  entityType: 'donation_appeal',
  table: donationAppeals,
  create: appealBase.superRefine(appealGuard).superRefine(appealTiers),
  update: appealBase.partial().superRefine(appealGuard).superRefine(appealTiers),
  localizedFields: ['title', 'message'],
  labelField: 'title',
  searchColumns: () => [donationAppeals.title],
});

@ApiTags('admin:donations')
@ApiBearerAuth()
@Controller('admin/donations/appeals')
export class AppealActionsController {
  constructor(private readonly appeals: DonationAppealsService) {}

  /** How many people an audience reaches. */
  @Post('estimate')
  @AdminAccess('donations', 'read')
  @HttpCode(200)
  estimate(@CurrentUser() user: AuthUser, @Body({ schema: z.object({ audience: z.enum(APPEAL_AUDIENCE), tierIds: z.array(z.uuid()).max(50).default([]) }) }) b: { audience: AppealAudience; tierIds: string[] }) {
    centralOnly(user);
    return this.appeals.estimate(b.audience, b.tierIds);
  }

  /** Send the appeal as a push notification now, or at scheduledAt. */
  @Post(':id/send')
  @AdminAccess('donations', 'publish')
  @HttpCode(200)
  send(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ scheduledAt: z.coerce.date().nullable().optional() }) }) b: { scheduledAt?: Date | null }) {
    centralOnly(user);
    return this.appeals.send(id, b.scheduledAt ?? null);
  }

  @Post(':id/cancel')
  @AdminAccess('donations', 'publish')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    centralOnly(user);
    return this.appeals.cancel(id);
  }
}

@ApiTags('donations')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('donations/appeals')
export class AppealsController {
  constructor(private readonly appeals: DonationAppealsService) {}

  /** Recent appeals for the caller (members also see members-only ones). */
  @Get()
  list(@CurrentUser() user: AuthUser | null) {
    return this.appeals.list(user);
  }

  @Get(':id')
  one(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser | null) {
    return this.appeals.one(id, user);
  }
}

const createSchema = z.object({
  campaignId: z.string().min(1).max(80),
  amount: z.number().int().positive().max(10_000_000_000),
  currency,
  method: z.enum(DONATION_METHODS),
  /** The transaction ID from the wallet or bank. */
  transactionId: z.string().trim().min(4).max(60),
  payerAccount: z.string().trim().max(60).optional(),
  paidOn: z.iso.date().optional(),
  donorName: z.string().trim().min(2).max(120).optional(),
  donorEmail: z.email().optional(),
  donorPhone: z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/).optional(),
  anonymous: z.boolean().default(false),
  message: z.string().trim().max(500).optional(),
});
const tokenQuery = z.object({ token: z.string().max(100).optional() });

@ApiTags('donations')
@Public()
@Controller('donations')
export class DonationsPublicController {
  constructor(private readonly donations: DonationsService) {}

  @Get('campaigns')
  campaigns(@Query({ schema: z.object({ templeId: z.uuid().optional() }) }) q: { templeId?: string }) {
    return this.donations.campaigns(q.templeId);
  }

  @Get('campaigns/:id')
  campaign(@Param('id', { schema: z.string().min(1).max(80) }) id: string) {
    return this.donations.campaign(id);
  }

  /** Where to send the money (the organisation's bKash, Nagad, bank accounts...) and the minimum per currency. */
  @Get('payment-options')
  paymentOptions() {
    return this.donations.paymentOptions();
  }
}

@ApiTags('donations')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('donations')
export class DonationsController {
  constructor(private readonly donations: DonationsService) {}

  /** Report a donation sent to one of the organisation's accounts; it waits for staff to check the transaction. Returns a guest access token. */
  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  create(@Body({ schema: createSchema }) b: CreateDonation, @CurrentUser() user: AuthUser | null, @Headers('idempotency-key') key?: string) {
    return this.donations.create(user, b, key?.slice(0, 100));
  }

  @Get(':id')
  status(@Param('id', { schema: uuidParam }) id: string, @Query({ schema: tokenQuery }) q: { token?: string }, @CurrentUser() user: AuthUser | null) {
    return this.donations.status(id, user, q.token);
  }

  /** PDF receipt for a successful donation. */
  @Get(':id/receipt')
  async receipt(@Param('id', { schema: uuidParam }) id: string, @Query({ schema: tokenQuery }) q: { token?: string }, @CurrentUser() user: AuthUser | null, @ReqLocale() locale: Locale, @Res() res: Response) {
    const { pdf, filename } = await this.donations.receipt(id, user, q.token, locale);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }
}

@ApiTags('donations')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/donations')
export class MyDonationsController {
  constructor(private readonly donations: DonationsService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.donations.myDonations(user.id);
  }
}

const recordSchema = z
  .object({
    campaignId: z.uuid(),
    amount: z.number().int().positive().max(10_000_000_000),
    currency: currency.default('BDT'),
    method: z.enum(RECORDED_METHODS),
    transactionId: z.string().trim().min(4).max(60).optional(),
    payerAccount: z.string().trim().max(60).optional(),
    paidOn: z.iso.date(),
    /** The donor, when they are a member; otherwise give a name (or mark it anonymous). */
    membershipId: z.uuid().optional(),
    donorName: z.string().trim().min(2).max(120).optional(),
    donorEmail: z.email().optional(),
    donorPhone: z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/).optional(),
    /** The division that collected it; empty = the campaign's. */
    regionId: z.uuid().nullable().optional(),
    anonymous: z.boolean().default(false),
    message: z.string().trim().max(500).optional(),
  })
  .superRefine((d, ctx) => {
    if (!d.membershipId && !d.donorName && !d.anonymous) ctx.addIssue({ code: 'custom', message: 'Give the donor’s name, choose a member, or mark it anonymous', path: ['donorName'] });
    if (!['cash', 'other'].includes(d.method) && !d.transactionId) ctx.addIssue({ code: 'custom', message: 'Transaction ID is required for this payment method', path: ['transactionId'] });
    if (d.paidOn > new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10)) ctx.addIssue({ code: 'custom', message: 'The payment date cannot be in the future', path: ['paidOn'] });
  });

const listQuery = z.object({
  regionId: z.uuid().optional(),
  campaignId: z.uuid().optional(),
  status: z.enum(DONATION_STATUS).optional(),
  method: z.enum(RECORDED_METHODS).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const reportQuery = z.object({
  regionId: z.uuid().optional(),
  from: z.coerce.date(),
  to: z.coerce.date(),
  campaignId: z.uuid().optional(),
  groupBy: z.enum(['day', 'campaign', 'method', 'currency']).default('day'),
  format: z.enum(['json', 'csv']).default('json'),
});

@ApiTags('admin:donations')
@ApiBearerAuth()
@Controller('admin/donations')
export class DonationsAdminController {
  constructor(private readonly donations: DonationsService) {}

  /** Donations people sent in (the review queue with status=pending). */
  @Get()
  @AdminAccess('payments', 'read')
  list(@CurrentUser() user: AuthUser, @Query({ schema: listQuery }) q: z.infer<typeof listQuery> & { status?: DonationStatus; method?: DonationMethod }) {
    return this.donations.list({ ...q, regionId: divisionOf(user, q.regionId) });
  }

  /** Totals by day, campaign, payment method or currency; CSV with format=csv. */
  @Get('report')
  @AdminAccess('donations', 'read')
  async report(@CurrentUser() user: AuthUser, @Query({ schema: reportQuery }) q: z.infer<typeof reportQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.donations.report({ ...q, regionId: divisionOf(user, q.regionId) });
    if (q.format === 'csv') {
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="donations-${q.groupBy}.csv"` });
      return this.donations.reportCsv(r);
    }
    return r;
  }

  /** Enter a donation staff received themselves (cash, a statement line); it counts at once and gets a receipt. */
  @Post('record')
  @AdminAccess('payments', 'review')
  record(@Body({ schema: recordSchema }) b: RecordDonation, @CurrentUser() user: AuthUser) {
    return this.donations.record(user, b);
  }

  /** PDF receipt of a received donation. */
  @Get(':id/receipt')
  @AdminAccess('payments', 'read')
  async receipt(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser, @ReqLocale() locale: Locale, @Res() res: Response) {
    await this.donations.assertDonation(user, id);
    const { pdf, filename } = await this.donations.staffReceipt(id, locale);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }

  /** The transaction is in the statement: mark it received (with the amount that arrived, if different) and send the receipt. */
  @Post(':id/verify')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async verify(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ amount: z.number().int().positive().max(10_000_000_000).optional(), note: z.string().trim().max(500).optional() }) }) b: { amount?: number; note?: string },
    @CurrentUser() user: AuthUser,
  ) {
    await this.donations.assertDonation(user, id);
    return this.donations.verify(user.id, id, b);
  }

  /** The transaction can't be found or doesn't match: the donor is told the reason. */
  @Post(':id/reject')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async reject(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ reason: z.string().trim().min(3).max(500) }) }) b: { reason: string }, @CurrentUser() user: AuthUser) {
    await this.donations.assertDonation(user, id);
    return this.donations.reject(user.id, id, b.reason);
  }

  /** Record money given back to the donor outside the app. */
  @Post(':id/refund')
  @AdminAccess('donations', 'write')
  @HttpCode(200)
  async refund(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ note: z.string().trim().max(500).optional() }) }) b: { note?: string }, @CurrentUser() user: AuthUser) {
    await this.donations.assertDonation(user, id);
    return this.donations.refund(user.id, id, b.note);
  }
}

// Appeal routes come before the donation routes, so /donations/appeals is not read as a donation id.
@Module({
  controllers: [AppealsController, AppealActionsController, DonationsPublicController, DonationsController, MyDonationsController, DonationsAdminController, CampaignsAdmin, AppealsAdmin],
  providers: [DonationsService, DonationAppealsService],
})
export class DonationsModule implements OnModuleInit {
  constructor(
    private readonly donations: DonationsService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'donations', export: (userId) => this.donations.exportData(userId) });
  }
}
