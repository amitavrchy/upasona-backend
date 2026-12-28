import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query, Res, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { centralOnly, divisionOf } from '../../common/scope/division.js';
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

const divisionQuery = z.object({ regionId: z.uuid().optional() });
const tagSchema = z.object({
  name: z.string().trim().min(2).max(40),
  color: z.enum(['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink']).default('slate'),
});
const tagMembersSchema = z
  .object({
    membershipIds: z.array(z.uuid()).min(1).max(500),
    add: z.array(z.uuid()).max(20).default([]),
    remove: z.array(z.uuid()).max(20).default([]),
  })
  .refine((b) => b.add.length + b.remove.length, { message: 'Choose at least one tag', path: ['add'] });
const listQuery = z.object({
  /** One division; 'none' lists members without a division. */
  regionId: z.union([z.uuid(), z.literal('none')]).optional(),
  tagId: z.uuid().optional(),
  joinedFrom: isoDate.optional(),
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
    regionId: z.uuid().nullable().optional(),
    tagIds: z.array(z.uuid()).max(20).optional(),
    monthlyFee: fee.optional(),
    duesStartPeriod: period.optional(),
    address: z.string().trim().max(300).optional(),
    adminNote: z.string().trim().max(1000).optional(),
  })
  .refine((b) => b.email || b.phone, { message: 'Give an email or a phone number', path: ['email'] });
const updateSchema = z.object({
  tierId: z.uuid().optional(),
  roleId: z.uuid().nullable().optional(),
  /** Only central staff move a member to another division. */
  regionId: z.uuid().nullable().optional(),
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
const paymentsQuery = divisionQuery.extend({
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
  overview(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery }) q: { regionId?: string }) {
    return this.membership.overview(divisionOf(user, q.regionId));
  }

  @Get('members')
  @AdminAccess('membership', 'read')
  list(@CurrentUser() user: AuthUser, @Query({ schema: listQuery }) q: z.infer<typeof listQuery> & { status?: MembershipStatus }) {
    return this.membership.list({ ...q, regionId: divisionOf(user, q.regionId) });
  }

  @Post('members')
  @AdminAccess('membership', 'write')
  add(@CurrentUser() user: AuthUser, @Body({ schema: addSchema }) b: AddMemberInput) {
    return this.membership.add(user, b);
  }

  @Get('members/:id')
  @AdminAccess('membership', 'read')
  async detail(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.membership.assertMember(user, id);
    return this.membership.detail(id);
  }

  @Patch('members/:id')
  @AdminAccess('membership', 'write')
  async update(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: updateSchema }) b: UpdateMemberInput) {
    await this.membership.assertMember(user, id);
    if (b.regionId !== undefined && b.regionId !== user.scopeRegionId) centralOnly(user);
    return this.membership.update(id, b);
  }

  /** Delete a member added by mistake; refused once they have payments on record. */
  @Delete('members/:id')
  @AdminAccess('membership', 'delete')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.membership.assertMember(user, id);
    await this.membership.remove(id);
  }

  @Get('members/:id/remarks')
  @AdminAccess('membership', 'read')
  async remarks(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.membership.assertMember(user, id);
    return this.membership.remarks(id);
  }

  @Post('members/:id/remarks')
  @AdminAccess('membership', 'write')
  async addRemark(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ body: z.string().trim().min(2).max(2000) }) }) b: { body: string }) {
    await this.membership.assertMember(user, id);
    return this.membership.addRemark(user.id, id, b.body);
  }

  @Delete('members/:id/remarks/:remarkId')
  @AdminAccess('membership', 'write')
  @HttpCode(204)
  async removeRemark(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('remarkId', { schema: uuidParam }) remarkId: string) {
    await this.membership.assertMember(user, id);
    await this.membership.removeRemark(user, id, remarkId);
  }

  /** Every tag, with how many members (of the division) carry it. */
  @Get('tags')
  @AdminAccess('membership', 'read')
  tags(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery }) q: { regionId?: string }) {
    return this.membership.tags(divisionOf(user, q.regionId));
  }

  @Post('tags')
  @AdminAccess('membership', 'write')
  createTag(@Body({ schema: tagSchema }) b: z.infer<typeof tagSchema>) {
    return this.membership.saveTag(b);
  }

  /** Tags are shared by every division, so renaming and deleting them is central. */
  @Patch('tags/:id')
  @AdminAccess('membership', 'write')
  updateTag(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: tagSchema }) b: z.infer<typeof tagSchema>) {
    centralOnly(user);
    return this.membership.saveTag(b, id);
  }

  @Delete('tags/:id')
  @AdminAccess('membership', 'write')
  @HttpCode(204)
  async removeTag(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    centralOnly(user);
    await this.membership.removeTag(id);
  }

  /** Put tags on, or take them off, one or many members. */
  @Post('tag-members')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  tagMembers(@CurrentUser() user: AuthUser, @Body({ schema: tagMembersSchema }) b: z.infer<typeof tagMembersSchema>) {
    return this.membership.tag(b, divisionOf(user));
  }

  @Post('members/:id/approve')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async approve(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: approveSchema }) b: z.infer<typeof approveSchema>) {
    await this.membership.assertMember(user, id);
    return this.membership.approve(user.id, id, b);
  }

  @Post('members/:id/reject')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async reject(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reasonSchema }) b: { reason: string }) {
    await this.membership.assertMember(user, id);
    return this.membership.reject(id, b.reason);
  }

  /** Suspend, end or reactivate. */
  @Post('members/:id/status')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async status(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: statusSchema }) b: z.infer<typeof statusSchema>) {
    await this.membership.assertMember(user, id);
    return this.membership.setStatus(id, b.to, b.reason);
  }

  /** Push a dues reminder to this member now. */
  @Post('members/:id/remind')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async remind(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.membership.assertMember(user, id);
    return this.membership.remind({ membershipId: id, manual: true });
  }

  /** Record money received (cash, bank) for this member; verified at once. */
  @Post('members/:id/payments')
  @AdminAccess('membership', 'write')
  async record(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: paymentSchema }) b: PaymentInput) {
    await this.membership.assertMember(user, id);
    return this.membership.recordPayment(user.id, id, b);
  }

  @Post('members/:id/dues/:period/waive')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async waive(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('period', { schema: period }) p: string, @Body({ schema: reasonSchema }) b: { reason: string }) {
    await this.membership.assertMember(user, id);
    return this.membership.waive(id, p, b.reason);
  }

  @Post('members/:id/dues/:period/unwaive')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async unwaive(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('period', { schema: period }) p: string) {
    await this.membership.assertMember(user, id);
    return this.membership.unwaive(id, p);
  }

  /** Push a dues reminder to every member who owes, now. */
  @Post('reminders')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  remindAll(@CurrentUser() user: AuthUser) {
    return this.membership.remind({ manual: true, regionId: divisionOf(user) });
  }

  /** Payments people sent in (the review queue with status=submitted). */
  @Get('payments')
  @AdminAccess('payments', 'read')
  payments(@CurrentUser() user: AuthUser, @Query({ schema: paymentsQuery }) q: z.infer<typeof paymentsQuery> & { status?: PaymentStatus; method?: PaymentMethod }) {
    return this.membership.listPayments({ ...q, regionId: divisionOf(user, q.regionId) });
  }

  @Post('payments/:id/verify')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async verify(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ note: z.string().trim().max(500).optional() }) }) b: { note?: string }) {
    await this.membership.assertPayment(user, id);
    return this.membership.verifyPayment(user.id, id, b.note);
  }

  @Post('payments/:id/reject')
  @AdminAccess('payments', 'review')
  @HttpCode(200)
  async rejectPayment(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: reasonSchema }) b: { reason: string }) {
    await this.membership.assertPayment(user, id);
    return this.membership.rejectPayment(user.id, id, b.reason);
  }

  @Get('payments/:id/receipt')
  @AdminAccess('membership', 'read')
  async receipt(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Res() res: Response) {
    await this.membership.assertPayment(user, id);
    const { pdf, filename } = await this.membership.receipt(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }

  /** One month's dues for every member (the collection sheet); CSV with format=csv. */
  @Get('sheet')
  @AdminAccess('membership', 'read')
  async sheet(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery.extend({ period, format: z.enum(['json', 'csv']).default('json') }) }) q: { period: string; regionId?: string; format: 'json' | 'csv' }, @Res({ passthrough: true }) res: Response) {
    const rows = await this.membership.sheet(q.period, divisionOf(user, q.regionId));
    if (q.format === 'csv') {
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="dues-${q.period}.csv"` });
      return this.membership.sheetCsv(q.period, rows);
    }
    return rows;
  }

  /** Verified dues collected by month and method. */
  @Get('collections')
  @AdminAccess('membership', 'read')
  collections(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery.extend({ from: isoDate, to: isoDate }) }) q: { from: string; to: string; regionId?: string }) {
    return this.membership.collections(q.from, q.to, divisionOf(user, q.regionId));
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
