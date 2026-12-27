import { Body, Controller, Get, HttpCode, Module, Param, Patch, Post, Query, Res, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { MEMBERSHIP_STATUS, PAYMENT_METHODS, PAYMENT_STATUS, memberRoles, membershipTiers, type MembershipStatus, type PaymentMethod, type PaymentStatus } from './membership.schema.js';
import { MembershipService, type AddMemberInput, type ApplyInput, type PaymentInput, type UpdateMemberInput } from './membership.service.js';
import { period } from './periods.js';

const code = z.string().regex(/^[a-z0-9-_]{2,60}$/, 'Lowercase letters, digits, - and _');
const fee = z.number().int().min(0).max(100_000_000);
const currency = z.enum(['BDT', 'INR', 'USD', 'EUR', 'GBP']);

const tierBase = z.object({
  code,
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  monthlyFee: fee.default(0),
  currency: currency.default('BDT'),
  /** Everyone of this type pays the type's fee; changing it changes every member's dues from this month. */
  uniformFee: z.boolean().default(false),
  openForApplication: z.boolean().default(true),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
const roleBase = z.object({
  code,
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});

const TiersAdmin = createAdminCrudController({
  path: 'membership/tiers',
  module: 'membership',
  entityType: 'membership_tier',
  table: membershipTiers,
  create: tierBase,
  update: tierBase.partial(),
  localizedFields: ['name', 'description'],
  labelField: 'name',
  searchColumns: () => [membershipTiers.code, membershipTiers.name],
  orderColumn: () => membershipTiers.sortOrder,
});

const RolesAdmin = createAdminCrudController({
  path: 'membership/roles',
  module: 'membership',
  entityType: 'member_role',
  table: memberRoles,
  create: roleBase,
  update: roleBase.partial(),
  localizedFields: ['name', 'description'],
  labelField: 'name',
  searchColumns: () => [memberRoles.code, memberRoles.name],
  orderColumn: () => memberRoles.sortOrder,
});

const phone = z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/, 'Enter a valid phone number');
const applySchema = z.object({
  tierId: z.uuid(),
  fullName: z.string().trim().min(2).max(120),
  phone: phone.optional(),
  address: z.string().trim().max(300).optional(),
  note: z.string().trim().max(1000).optional(),
});

const paymentSchema = z
  .object({
    amount: z.number().int().positive().max(100_000_000),
    method: z.enum(PAYMENT_METHODS),
    transactionId: z.string().trim().min(4).max(60).regex(/^[A-Za-z0-9-_/]+$/, 'Letters, digits, - _ / only').optional(),
    payerAccount: z.string().trim().max(60).optional(),
    paidOn: isoDate,
    periods: z.array(period).min(1).max(24),
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((p, ctx) => {
    if (!['cash', 'other'].includes(p.method) && !p.transactionId) ctx.addIssue({ code: 'custom', message: 'Transaction ID is required for this payment method', path: ['transactionId'] });
    if (p.paidOn > new Date(Date.now() + 36 * 3_600_000).toISOString().slice(0, 10)) ctx.addIssue({ code: 'custom', message: 'Payment date is in the future', path: ['paidOn'] });
  });

@ApiTags('membership')
@Public()
@Controller('membership')
export class MembershipPublicController {
  constructor(private readonly membership: MembershipService) {}

  /** Membership types, roles, where to pay and the dues rules. */
  @Get('options')
  options() {
    return this.membership.options();
  }

  /** Office bearers (name and position only); empty unless an admin publishes the list. */
  @Get('committee')
  committee() {
    return this.membership.committee();
  }
}

@ApiTags('membership')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/membership')
export class MyMembershipController {
  constructor(private readonly membership: MembershipService) {}

  /** The caller's membership with dues, payments and what they owe ({ membership: null } when none). */
  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.membership.mine(user.id);
  }

  @Post('apply')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  apply(@CurrentUser() user: AuthUser, @Body({ schema: applySchema }) b: ApplyInput) {
    return this.membership.apply(user, b);
  }

  @Post('withdraw')
  @HttpCode(200)
  withdraw(@CurrentUser() user: AuthUser) {
    return this.membership.withdraw(user.id);
  }

  /** Report a dues payment (bKash/Nagad/bank transaction ID); an admin verifies it. */
  @Post('payments')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  pay(@CurrentUser() user: AuthUser, @Body({ schema: paymentSchema }) b: PaymentInput) {
    return this.membership.submitPayment(user.id, b);
  }

  @Get('payments/:id/receipt')
  async receipt(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Res() res: Response) {
    const { pdf, filename } = await this.membership.myReceipt(user.id, id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }
}

const listQuery = z.object({
  status: z.enum(MEMBERSHIP_STATUS).optional(),
  tierId: z.uuid().optional(),
  roleId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  owing: z.stringbool().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const addSchema = z
  .object({
    email: z.email().optional(),
    phone: phone.optional(),
    fullName: z.string().trim().min(2).max(120),
    tierId: z.uuid(),
    roleId: z.uuid().nullable().optional(),
    monthlyFee: fee.optional(),
    duesStartPeriod: period.optional(),
    address: z.string().trim().max(300).optional(),
    adminNote: z.string().trim().max(1000).optional(),
  })
  .refine((b) => b.email || b.phone, { message: 'Give an email or a phone number', path: ['email'] });
const updateSchema = z.object({
  tierId: z.uuid().optional(),
  roleId: z.uuid().nullable().optional(),
  monthlyFee: fee.optional(),
  applyToUnpaid: z.boolean().optional(),
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: phone.nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  adminNote: z.string().trim().max(1000).nullable().optional(),
  duesStartPeriod: period.optional(),
});
const approveSchema = z.object({ tierId: z.uuid().optional(), roleId: z.uuid().nullable().optional(), monthlyFee: fee.optional(), duesStartPeriod: period.optional() });
const reasonSchema = z.object({ reason: z.string().trim().min(2).max(500) });
const statusSchema = z.object({ to: z.enum(['active', 'suspended', 'cancelled']), reason: z.string().trim().max(500).optional() });
const paymentsQuery = z.object({
  status: z.enum(PAYMENT_STATUS).optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  membershipId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

@ApiTags('admin:membership')
@ApiBearerAuth()
@Controller('admin/membership')
export class MembershipAdminController {
  constructor(private readonly membership: MembershipService) {}

  @Get('overview')
  @AdminAccess('membership', 'read')
  overview() {
    return this.membership.overview();
  }

  @Get('members')
  @AdminAccess('membership', 'read')
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery> & { status?: MembershipStatus }) {
    return this.membership.list(q);
  }

  @Post('members')
  @AdminAccess('membership', 'write')
  add(@CurrentUser() user: AuthUser, @Body({ schema: addSchema }) b: AddMemberInput) {
    return this.membership.add(user.id, b);
  }

  @Get('members/:id')
  @AdminAccess('membership', 'read')
  detail(@Param('id', { schema: uuidParam }) id: string) {
    return this.membership.detail(id);
  }

  @Patch('members/:id')
  @AdminAccess('membership', 'write')
  update(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: updateSchema }) b: UpdateMemberInput) {
    return this.membership.update(id, b);
  }

  @Post('members/:id/approve')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  approve(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: approveSchema }) b: z.infer<typeof approveSchema>) {
    return this.membership.approve(user.id, id, b);
  }

  @Post('members/:id/reject')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  reject(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: reasonSchema }) b: { reason: string }) {
    return this.membership.reject(id, b.reason);
  }

  /** Suspend, end or reactivate. */
  @Post('members/:id/status')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  status(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: statusSchema }) b: z.infer<typeof statusSchema>) {
    return this.membership.setStatus(id, b.to, b.reason);
  }

  /** Push a dues reminder to this member now. */
  @Post('members/:id/remind')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  remind(@Param('id', { schema: uuidParam }) id: string) {
    return this.membership.remind({ membershipId: id, manual: true });
  }

  /** Record money received (cash, bank) for this member; verified at once. */
  @Post('members/:id/payments')
  @AdminAccess('membership', 'write')
  record(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: paymentSchema }) b: PaymentInput) {
    return this.membership.recordPayment(user.id, id, b);
  }

  @Post('members/:id/dues/:period/waive')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  waive(@Param('id', { schema: uuidParam }) id: string, @Param('period', { schema: period }) p: string, @Body({ schema: reasonSchema }) b: { reason: string }) {
    return this.membership.waive(id, p, b.reason);
  }

  @Post('members/:id/dues/:period/unwaive')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  unwaive(@Param('id', { schema: uuidParam }) id: string, @Param('period', { schema: period }) p: string) {
    return this.membership.unwaive(id, p);
  }

  /** Push a dues reminder to every member who owes, now. */
  @Post('reminders')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  remindAll() {
    return this.membership.remind({ manual: true });
  }

  /** Payments people sent in (the review queue with status=submitted). */
  @Get('payments')
  @AdminAccess('payments', 'read')
  payments(@Query({ schema: paymentsQuery }) q: z.infer<typeof paymentsQuery> & { status?: PaymentStatus; method?: PaymentMethod }) {
    return this.membership.listPayments(q);
  }

  @Post('payments/:id/verify')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  verify(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ note: z.string().trim().max(500).optional() }) }) b: { note?: string }) {
    return this.membership.verifyPayment(user.id, id, b.note);
  }

  @Post('payments/:id/reject')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  rejectPayment(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reasonSchema }) b: { reason: string }) {
    return this.membership.rejectPayment(user.id, id, b.reason);
  }

  @Get('payments/:id/receipt')
  @AdminAccess('membership', 'read')
  async receipt(@Param('id', { schema: uuidParam }) id: string, @Res() res: Response) {
    const { pdf, filename } = await this.membership.receipt(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }

  /** One month's dues for every member (the collection sheet); CSV with format=csv. */
  @Get('sheet')
  @AdminAccess('membership', 'read')
  async sheet(@Query({ schema: z.object({ period, format: z.enum(['json', 'csv']).default('json') }) }) q: { period: string; format: 'json' | 'csv' }, @Res({ passthrough: true }) res: Response) {
    const rows = await this.membership.sheet(q.period);
    if (q.format === 'csv') {
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="dues-${q.period}.csv"` });
      return this.membership.sheetCsv(q.period, rows);
    }
    return rows;
  }

  /** Verified dues collected by month and method. */
  @Get('collections')
  @AdminAccess('membership', 'read')
  collections(@Query({ schema: z.object({ from: isoDate, to: isoDate }) }) q: { from: string; to: string }) {
    return this.membership.collections(q.from, q.to);
  }
}

@Module({
  controllers: [MembershipPublicController, MyMembershipController, MembershipAdminController, TiersAdmin, RolesAdmin],
  providers: [MembershipService],
  exports: [MembershipService],
})
export class MembershipModule implements OnModuleInit {
  constructor(
    private readonly membership: MembershipService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'membership', export: (userId) => this.membership.exportData(userId) });
  }
}
