import { Body, Controller, Get, Headers, HttpCode, Module, Param, Post, Query, Req, Res, type OnModuleInit, type RawBodyRequest } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { ReqLocale } from '../../common/http/locale.decorator.js';
import { localizedText, optionalLocalizedText, type Locale } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { SUPPORTED_CURRENCIES } from './donations.gateways.js';
import { DonationAppealsService } from './donations.appeals.js';
import { APPEAL_AUDIENCE, DONATION_STATUS, GATEWAYS, donationAppeals, donationCampaigns, type AppealAudience, type DonationStatus, type GatewayName } from './donations.schema.js';
import { DonationsService, type CreateDonation } from './donations.service.js';

const currency = z.enum(SUPPORTED_CURRENCIES as [string, ...string[]]);
const campaignBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  templeId: z.uuid().nullable().optional(),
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
  estimate(@Body({ schema: z.object({ audience: z.enum(APPEAL_AUDIENCE), tierIds: z.array(z.uuid()).max(50).default([]) }) }) b: { audience: AppealAudience; tierIds: string[] }) {
    return this.appeals.estimate(b.audience, b.tierIds);
  }

  /** Send the appeal as a push notification now, or at scheduledAt. */
  @Post(':id/send')
  @AdminAccess('donations', 'publish')
  @HttpCode(200)
  send(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ scheduledAt: z.coerce.date().nullable().optional() }) }) b: { scheduledAt?: Date | null }) {
    return this.appeals.send(id, b.scheduledAt ?? null);
  }

  @Post(':id/cancel')
  @AdminAccess('donations', 'publish')
  @HttpCode(200)
  cancel(@Param('id', { schema: uuidParam }) id: string) {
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
  gateway: z.enum(GATEWAYS),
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

  /** Configured gateways for a currency (local wallets first). */
  @Get('gateways')
  gateways(@Query({ schema: z.object({ currency: currency.optional() }) }) q: { currency?: string }) {
    return this.donations.available(q.currency);
  }

  /** Signed gateway webhooks / IPN (raw body is verified). */
  @Post('webhooks/:gateway')
  @HttpCode(200)
  webhook(@Param('gateway', { schema: z.enum(GATEWAYS) }) gateway: GatewayName, @Req() req: RawBodyRequest<Request>) {
    return this.donations.webhook(gateway, { headers: req.headers, rawBody: req.rawBody ?? Buffer.from(''), body: req.body });
  }

  /** Where the gateway sends the donor back (GET or form POST); redirects to the app's result page. */
  @Get('return/:gateway/:id')
  async returnGet(@Param('gateway', { schema: z.enum(GATEWAYS) }) gateway: GatewayName, @Param('id', { schema: uuidParam }) id: string, @Query() q: Record<string, string>, @Res() res: Response) {
    res.redirect(303, await this.donations.returnFrom(gateway, id, q));
  }

  @Post('return/:gateway/:id')
  async returnPost(@Param('gateway', { schema: z.enum(GATEWAYS) }) gateway: GatewayName, @Param('id', { schema: uuidParam }) id: string, @Query() q: Record<string, string>, @Body() b: Record<string, string>, @Res() res: Response) {
    res.redirect(303, await this.donations.returnFrom(gateway, id, { ...q, ...b }));
  }
}

@ApiTags('donations')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('donations')
export class DonationsController {
  constructor(private readonly donations: DonationsService) {}

  /** Start a donation; returns the gateway page (or SDK data for Razorpay) and a guest access token. */
  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } }) // each call opens a gateway session
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  create(@Body({ schema: createSchema }) b: CreateDonation, @CurrentUser() user: AuthUser | null, @ReqLocale() locale: Locale, @Headers('idempotency-key') key?: string) {
    return this.donations.create(user, b, locale, key?.slice(0, 100));
  }

  @Get(':id')
  status(@Param('id', { schema: uuidParam }) id: string, @Query({ schema: tokenQuery }) q: { token?: string }, @CurrentUser() user: AuthUser | null) {
    return this.donations.status(id, user, q.token);
  }

  /** Razorpay Checkout result: razorpay_order_id, razorpay_payment_id, razorpay_signature. */
  @Post(':id/razorpay/verify')
  @HttpCode(200)
  verify(
    @Param('id', { schema: uuidParam }) id: string,
    @Query({ schema: tokenQuery }) q: { token?: string },
    @Body({ schema: z.object({ razorpay_order_id: z.string().max(100), razorpay_payment_id: z.string().max(100), razorpay_signature: z.string().max(200) }) }) b: Record<string, string>,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.donations.verifyRazorpay(id, user, q.token, b);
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

const listQuery = z.object({
  campaignId: z.uuid().optional(),
  status: z.enum(DONATION_STATUS).optional(),
  gateway: z.enum(GATEWAYS).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const reportQuery = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  campaignId: z.uuid().optional(),
  groupBy: z.enum(['day', 'campaign', 'gateway', 'currency']).default('day'),
  format: z.enum(['json', 'csv']).default('json'),
});

@ApiTags('admin:donations')
@ApiBearerAuth()
@Controller('admin/donations')
export class DonationsAdminController {
  constructor(private readonly donations: DonationsService) {}

  @Get()
  @AdminAccess('donations', 'read')
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery> & { status?: DonationStatus; gateway?: GatewayName }) {
    return this.donations.list(q);
  }

  /** Totals by day, campaign, gateway or currency; CSV with format=csv. */
  @Get('report')
  @AdminAccess('donations', 'read')
  async report(@Query({ schema: reportQuery }) q: z.infer<typeof reportQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.donations.report(q);
    if (q.format === 'csv') {
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="donations-${q.groupBy}.csv"` });
      return this.donations.reportCsv(r);
    }
    return r;
  }

  @Post(':id/refund')
  @AdminAccess('donations', 'write')
  @HttpCode(200)
  refund(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ manual: z.boolean().default(false) }) }) b: { manual: boolean }) {
    return this.donations.refund(id, b.manual);
  }

  /** Ask the gateway for the payment's current state. */
  @Post(':id/reconcile')
  @AdminAccess('donations', 'write')
  @HttpCode(200)
  reconcile(@Param('id', { schema: uuidParam }) id: string) {
    return this.donations.reconcile(id);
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
