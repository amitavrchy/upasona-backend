import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { OnEvent } from '@nestjs/event-emitter';
import { aliasedTable, and, asc, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { ConfigService } from '@nestjs/config';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import type { Database, Executor } from '../../db/database.js';
import { regions, users } from '../../db/core.schema.js';
import { isForeignKeyViolation, isUniqueViolation } from '../../db/errors.js';
import { ref } from '../../db/ref.js';
import { divisionOf } from '../../common/scope/division.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { toMajor } from '../donations/donations.money.js';
import { simpleReceiptPdf } from '../donations/donations.receipt.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import type { AuthUser } from '../users/user.types.js';
import {
  committeeMembers,
  committees,
  memberDues,
  memberNoSeq,
  memberPayments,
  memberReceiptSeq,
  memberRemarks,
  memberRoles,
  memberTagLinks,
  memberTags,
  memberships,
  membershipTiers,
  type DuesStatus,
  type MembershipStatus,
  type PaymentMethod,
  type PaymentStatus,
} from './membership.schema.js';
import { addMonths, laterPeriod, periodOf } from './periods.js';
import { localDate } from '../../common/time/dates.js';
import { premiumState, reminderDue, type PremiumState } from './premium.logic.js';

type Membership = typeof memberships.$inferSelect;
type Payment = typeof memberPayments.$inferSelect;

/** "500 BDT" (no ".00" on whole amounts) for notification text. */
export const moneyText = (amount: number, currency: string) => `${toMajor(amount, currency).replace(/\.0+$/, '')} ${currency}`;

export interface ApplyInput {
  tierId: string;
  fullName: string;
  phone?: string;
  address?: string;
  note?: string;
}

export interface PaymentInput {
  amount: number;
  method: PaymentMethod;
  transactionId?: string;
  payerAccount?: string;
  paidOn: string;
  periods: string[];
  note?: string;
}

export interface AddMemberInput {
  email?: string;
  phone?: string;
  fullName: string;
  tierId: string;
  roleId?: string | null;
  regionId?: string | null;
  tagIds?: string[];
  monthlyFee?: number;
  duesStartPeriod?: string;
  address?: string;
  adminNote?: string;
}

export interface UpdateMemberInput {
  tierId?: string;
  roleId?: string | null;
  regionId?: string | null;
  monthlyFee?: number;
  /** Also change the amount of months already owed but not yet paid. */
  applyToUnpaid?: boolean;
  fullName?: string;
  phone?: string | null;
  address?: string | null;
  adminNote?: string | null;
  duesStartPeriod?: string;
}

export interface MemberListQuery {
  status?: MembershipStatus;
  tierId?: string;
  roleId?: string;
  /** One division, or 'none' for members without one. */
  regionId?: string;
  tagId?: string;
  /** Became a member on or after this date. */
  joinedFrom?: string;
  q?: string;
  /** Only members who owe at least one month. */
  owing?: boolean;
  limit: number;
  offset: number;
}

/** A member's tags as JSON, for list and detail rows. */
const tagsOf = () =>
  sql<{ id: string; name: string; color: string }[]>`(select coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) order by t.name), '[]'::json) from ${memberTagLinks} l join ${memberTags} t on t.id = l.tag_id where l.membership_id = ${ref(memberships.id)})`;

const memberNo = () => sql`'M-' || lpad(nextval('${sql.raw(memberNoSeq.seqName ?? 'member_no_seq')}')::text, 5, '0')`;
const receiptNo = () => sql`'MD-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('${sql.raw(memberReceiptSeq.seqName ?? 'member_receipt_seq')}')::text, 6, '0')`;

@Injectable()
export class MembershipService implements OnModuleInit {
  private readonly logger = new Logger(MembershipService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly scheduler: SchedulerService,
    private readonly cache: RedisCache,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    // 04:00 UTC is 10:00 in Dhaka: after the night, before the working day ends.
    this.scheduler.register({ name: 'membership.dues', pattern: '0 4 * * *', handler: () => this.daily() });
  }

  async currentPeriod(at = new Date()) {
    return periodOf(at, await this.settings.get('membership.timezone'));
  }

  // ---------- tiers, roles, settings ----------

  /** What a visitor needs to apply and to pay: open tiers, roles, payment accounts and dues rules. */
  async options() {
    const [tiers, roles, open, accounts, dueDay, maxAdvance] = await Promise.all([
      this.db.select().from(membershipTiers).where(eq(membershipTiers.active, true)).orderBy(asc(membershipTiers.sortOrder), asc(membershipTiers.createdAt)),
      this.db.select().from(memberRoles).where(eq(memberRoles.active, true)).orderBy(asc(memberRoles.sortOrder), asc(memberRoles.createdAt)),
      this.settings.get('membership.applicationsOpen'),
      this.settings.get('membership.paymentAccounts'),
      this.settings.get('membership.dueDay'),
      this.settings.get('membership.maxAdvanceMonths'),
    ]);
    return {
      applicationsOpen: open,
      tiers: tiers.map((t) => ({ id: t.id, code: t.code, name: t.name, description: t.description, monthlyFee: t.monthlyFee, currency: t.currency, openForApplication: t.openForApplication })),
      roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name, description: r.description })),
      paymentAccounts: accounts,
      dueDay,
      maxAdvanceMonths: maxAdvance,
      currentPeriod: await this.currentPeriod(),
    };
  }

  /**
   * The central committee of the current term; before one is set up, active members who hold a
   * position (division committees left out). Anyone can read this, so it carries no contact
   * details or member numbers and stays empty until an admin publishes it.
   */
  async committee() {
    if (!(await this.settings.get('sangathan.showCommittee'))) return [];
    const term = await this.db
      .select({ name: committeeMembers.fullName, role: committeeMembers.roleName })
      .from(committeeMembers)
      .innerJoin(committees, eq(committees.id, committeeMembers.committeeId))
      .where(and(eq(committees.status, 'active'), isNull(committees.regionId)))
      .orderBy(asc(committeeMembers.sortOrder), asc(committeeMembers.createdAt))
      .limit(200);
    if (term.length) return term;
    return this.db
      .select({ name: memberships.fullName, role: memberRoles.name })
      .from(memberships)
      .innerJoin(memberRoles, eq(memberRoles.id, memberships.roleId))
      .where(and(eq(memberships.status, 'active'), eq(memberRoles.active, true),
          sql`not exists (select 1 from ${committeeMembers} cm join ${committees} c on c.id = cm.committee_id where cm.membership_id = ${ref(memberships.id)} and c.status = 'active' and c.region_id is not null)`,
        ),
      )
      .orderBy(asc(memberRoles.sortOrder), asc(memberRoles.createdAt), asc(memberships.approvedAt))
      .limit(200);
  }

  private async tier(id: string, q: Executor = this.db) {
    const [t] = await q.select().from(membershipTiers).where(eq(membershipTiers.id, id));
    if (!t || !t.active) throw new BadRequestException('Unknown or inactive membership type');
    return t;
  }

  private async role(id: string | null | undefined, q: Executor = this.db) {
    if (!id) return null;
    const [r] = await q.select().from(memberRoles).where(eq(memberRoles.id, id));
    if (!r || !r.active) throw new BadRequestException('Unknown or inactive member role');
    return r;
  }

  // ---------- dues ----------

  /** Create the owed months (start → this month) for active members with dues; existing months stay as they are. */
  async ensureDues(membershipId?: string, q: Executor = this.db) {
    const current = await this.currentPeriod();
    const res = await q.execute(sql`
      insert into ${memberDues} (membership_id, period, amount, currency)
      select m.id, to_char(gs, 'YYYY-MM'), m.monthly_fee, m.currency
      from ${memberships} m
      cross join lateral generate_series(to_date(m.dues_start_period, 'YYYY-MM'), to_date(${current}, 'YYYY-MM'), interval '1 month') gs
      where m.status = 'active' and m.monthly_fee > 0 and m.dues_start_period is not null
        ${membershipId ? sql`and m.id = ${membershipId}` : sql``}
      on conflict (membership_id, period) do nothing`);
    return (res as unknown as { rowCount?: number | null }).rowCount ?? 0;
  }

  /** Months owed (due, up to this month) that no payment awaiting review already covers. */
  private owedWhere(current: string) {
    return and(
      eq(memberDues.status, 'due'),
      lte(memberDues.period, current),
      sql`not exists (select 1 from ${memberPayments} p where p.membership_id = ${ref(memberDues.membershipId)} and p.status = 'submitted' and ${ref(memberDues.period)} = any(p.periods))`,
    );
  }

  private async summary(membershipId: string) {
    const current = await this.currentPeriod();
    const [owed] = await this.db
      .select({ months: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${memberDues.amount}), 0)`.mapWith(Number) })
      .from(memberDues)
      .where(and(eq(memberDues.membershipId, membershipId), this.owedWhere(current)));
    const [pending] = await this.db
      .select({ count: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${memberPayments.amount}), 0)`.mapWith(Number) })
      .from(memberPayments)
      .where(and(eq(memberPayments.membershipId, membershipId), eq(memberPayments.status, 'submitted')));
    const [paid] = await this.db
      .select({ last: sql<string | null>`max(${memberDues.period})` })
      .from(memberDues)
      .where(and(eq(memberDues.membershipId, membershipId), eq(memberDues.status, 'paid')));
    return { currentPeriod: current, owedMonths: owed.months, owedAmount: owed.amount, pendingPayments: pending.count, pendingAmount: pending.amount, paidThrough: paid.last };
  }

  private dues(membershipId: string) {
    return this.db
      .select({ id: memberDues.id, period: memberDues.period, amount: memberDues.amount, currency: memberDues.currency, status: memberDues.status, paidAt: memberDues.paidAt, paymentId: memberDues.paymentId, waivedReason: memberDues.waivedReason })
      .from(memberDues)
      .where(eq(memberDues.membershipId, membershipId))
      .orderBy(desc(memberDues.period))
      .limit(240);
  }

  private payments(membershipId: string) {
    return this.db.select().from(memberPayments).where(eq(memberPayments.membershipId, membershipId)).orderBy(desc(memberPayments.createdAt)).limit(200);
  }

  private paymentView(p: Payment) {
    return {
      id: p.id,
      amount: p.amount,
      currency: p.currency,
      method: p.method,
      transactionId: p.transactionId,
      payerAccount: p.payerAccount,
      paidOn: p.paidOn,
      periods: p.periods,
      status: p.status,
      note: p.note,
      reviewNote: p.reviewNote,
      reviewedAt: p.reviewedAt,
      receiptNo: p.receiptNo,
      recordedByAdmin: !!p.recordedBy,
      createdAt: p.createdAt,
    };
  }

  // ---------- the member's own view ----------

  private memberView(m: Membership) {
    const { adminNote: _a, approvedBy: _b, lastReminderAt: _c, ...rest } = m;
    return rest;
  }

  private async withNames(m: Membership) {
    const [tier] = await this.db.select({ id: membershipTiers.id, code: membershipTiers.code, name: membershipTiers.name }).from(membershipTiers).where(eq(membershipTiers.id, m.tierId));
    const [role] = m.roleId ? await this.db.select({ id: memberRoles.id, code: memberRoles.code, name: memberRoles.name }).from(memberRoles).where(eq(memberRoles.id, m.roleId)) : [];
    return { tier: tier ?? null, role: role ?? null };
  }

  async mine(userId: string) {
    const [m] = await this.db.select().from(memberships).where(eq(memberships.userId, userId));
    if (!m) return { membership: null };
    if (m.status === 'active') await this.ensureDues(m.id);
    const [names, dues, payments, summary] = await Promise.all([this.withNames(m), this.dues(m.id), this.payments(m.id), this.summary(m.id)]);
    return { membership: { ...this.memberView(m), ...names }, summary, dues, payments: payments.map((p) => this.paymentView(p)) };
  }

  async apply(user: AuthUser, input: ApplyInput) {
    if (!(await this.settings.get('membership.applicationsOpen'))) throw new ForbiddenException('Membership applications are closed right now');
    const tier = await this.tier(input.tierId);
    if (!tier.openForApplication) throw new BadRequestException('This membership type is given by the committee; it cannot be applied for');
    const values = {
      tierId: tier.id,
      roleId: null,
      fullName: input.fullName,
      phone: input.phone ?? user.phone ?? null,
      address: input.address ?? null,
      note: input.note ?? null,
      monthlyFee: tier.monthlyFee,
      currency: tier.currency,
      status: 'pending' as const,
      statusReason: null,
      appliedAt: new Date(),
    };
    // Someone whose earlier application was turned down, or who left, may apply again.
    const [again] = await this.db
      .update(memberships)
      .set(values)
      .where(and(eq(memberships.userId, user.id), inArray(memberships.status, ['rejected', 'cancelled'])))
      .returning();
    if (again) return this.memberView(again);
    try {
      const [row] = await this.db.insert(memberships).values({ ...values, regionId: user.regionId, userId: user.id }).returning();
      return this.memberView(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('You already have a membership or an application under review');
      throw error;
    }
  }

  /** Withdraw an application still under review. */
  async withdraw(userId: string) {
    const [row] = await this.db
      .update(memberships)
      .set({ status: 'cancelled', statusReason: 'withdrawn', endedAt: new Date() })
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'pending')))
      .returning();
    if (!row) throw new NotFoundException('No application under review');
    return this.memberView(row);
  }

  /**
   * Check the months a payment covers and lock them: each must be owed (or a future month within
   * the advance limit, created now), and not already in another payment awaiting review.
   */
  private async claimPeriods(tx: Executor, m: Membership, periods: string[], admin: boolean) {
    const current = await this.currentPeriod();
    const maxAhead = addMonths(current, await this.settings.get('membership.maxAdvanceMonths'));
    const sorted = [...new Set(periods)].sort();
    const existing = await tx
      .select()
      .from(memberDues)
      .where(and(eq(memberDues.membershipId, m.id), inArray(memberDues.period, sorted)))
      .for('update');
    const have = new Map(existing.map((d) => [d.period, d]));
    const start = m.duesStartPeriod ?? current;
    for (const p of sorted) {
      const d = have.get(p);
      if (d && d.status !== 'due') throw new ConflictException(`${p} is already ${d.status === 'paid' ? 'paid' : 'waived'}`);
      if (!d && (p > maxAhead || (!admin && p < start))) throw new BadRequestException(`${p} is not a month you owe or can pay ahead for`);
    }
    if (m.monthlyFee <= 0 && sorted.some((p) => !have.has(p))) throw new BadRequestException('This membership has no monthly dues');
    const missing = sorted.filter((p) => !have.has(p));
    if (missing.length) {
      const created = await tx
        .insert(memberDues)
        .values(missing.map((period) => ({ membershipId: m.id, period, amount: m.monthlyFee, currency: m.currency })))
        .onConflictDoNothing()
        .returning();
      if (created.length !== missing.length) throw new ConflictException('These months changed meanwhile; please try again');
      existing.push(...created);
    }
    const [busy] = await tx
      .select({ id: memberPayments.id })
      .from(memberPayments)
      .where(and(eq(memberPayments.membershipId, m.id), eq(memberPayments.status, 'submitted'), sql`${memberPayments.periods} && ${sql.param(sorted)}::text[]`))
      .limit(1);
    if (busy) throw new ConflictException('A payment for one of these months is already awaiting review');
    return { periods: sorted, expected: existing.reduce((n, d) => n + d.amount, 0) };
  }

  async submitPayment(userId: string, input: PaymentInput) {
    const [m] = await this.db.select().from(memberships).where(eq(memberships.userId, userId));
    if (!m || !['active', 'suspended'].includes(m.status)) throw new ConflictException('Only members can pay dues');
    if (m.status === 'active') await this.ensureDues(m.id);
    try {
      const { payment, expected } = await this.db.transaction(async (tx) => {
        const { periods, expected } = await this.claimPeriods(tx, m, input.periods, false);
        const [payment] = await tx
          .insert(memberPayments)
          .values({
            membershipId: m.id,
            amount: input.amount,
            currency: m.currency,
            method: input.method,
            transactionId: input.transactionId?.trim() || null,
            payerAccount: input.payerAccount?.trim() || null,
            paidOn: input.paidOn,
            periods,
            note: input.note ?? null,
          })
          .returning();
        return { payment, expected };
      });
      // Months under review count as covered: premium keeps going while the payment is checked.
      await this.cache.del(this.premiumKey(userId));
      return { ...this.paymentView(payment), expectedAmount: expected };
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This transaction ID has already been submitted');
      throw error;
    }
  }

  async myReceipt(userId: string, paymentId: string) {
    const [row] = await this.db
      .select({ p: memberPayments })
      .from(memberPayments)
      .innerJoin(memberships, eq(memberships.id, memberPayments.membershipId))
      .where(and(eq(memberPayments.id, paymentId), eq(memberships.userId, userId)));
    if (!row) throw new NotFoundException('Payment not found');
    return this.receipt(row.p.id);
  }

  async receipt(paymentId: string) {
    const [row] = await this.db
      .select({ p: memberPayments, m: memberships, tierName: membershipTiers.name })
      .from(memberPayments)
      .innerJoin(memberships, eq(memberships.id, memberPayments.membershipId))
      .innerJoin(membershipTiers, eq(membershipTiers.id, memberships.tierId))
      .where(eq(memberPayments.id, paymentId));
    if (!row) throw new NotFoundException('Payment not found');
    if (row.p.status !== 'verified' || !row.p.receiptNo) throw new ConflictException('A receipt is issued once the payment is verified');
    const issuer = currentBrand(this.config).app;
    const pdf = await simpleReceiptPdf({
      issuer,
      title: `${issuer} membership dues receipt ${row.p.receiptNo}`,
      heading: 'Membership dues receipt',
      rows: [
        ['Receipt no.', row.p.receiptNo],
        ['Date', row.p.paidOn],
        ['Member', row.m.fullName],
        ['Member no.', row.m.memberNo],
        ['Membership', row.tierName.en ?? row.tierName.bn],
        ['Months', row.p.periods.join(', ')],
        ['Amount', moneyText(row.p.amount, row.p.currency)],
        ['Paid via', row.p.method],
        ['Transaction', row.p.transactionId],
      ],
      thanks: 'Thank you for supporting the organisation.',
    });
    return { pdf, filename: `${row.p.receiptNo}.pdf` };
  }

  // ---------- admin: members ----------

  private memberColumns() {
    return {
      m: memberships,
      email: users.email,
      userPhone: users.phone,
      userName: users.name,
      tierName: membershipTiers.name,
      roleName: memberRoles.name,
    };
  }

  /** 404 unless the member is in the division this staff member is limited to (central staff see everyone). */
  async assertMember(user: Pick<AuthUser, 'scopeRegionId'>, id: string) {
    const m = await this.row(id);
    if (user.scopeRegionId && m.regionId !== user.scopeRegionId) throw new NotFoundException('Member not found');
    return m;
  }

  async assertPayment(user: Pick<AuthUser, 'scopeRegionId'>, paymentId: string) {
    if (!user.scopeRegionId) return;
    const [p] = await this.db.select({ regionId: memberships.regionId }).from(memberPayments).innerJoin(memberships, eq(memberships.id, memberPayments.membershipId)).where(eq(memberPayments.id, paymentId));
    if (p?.regionId !== user.scopeRegionId) throw new NotFoundException('Payment not found');
  }

  private inRegion(regionId?: string) {
    if (!regionId) return undefined;
    return regionId === 'none' ? isNull(memberships.regionId) : eq(memberships.regionId, regionId);
  }

  async list(q: MemberListQuery) {
    const current = await this.currentPeriod();
    const term = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const owedMonths = sql<number>`(select count(*)::int from ${memberDues} d where d.membership_id = ${ref(memberships.id)} and d.status = 'due' and d.period <= ${current})`;
    const owedAmount = sql<number>`(select coalesce(sum(d.amount), 0) from ${memberDues} d where d.membership_id = ${ref(memberships.id)} and d.status = 'due' and d.period <= ${current})`.mapWith(Number);
    const rows = await this.db
      .select({ ...this.memberColumns(), regionName: regions.name, tags: tagsOf(), owedMonths, owedAmount })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(membershipTiers, eq(membershipTiers.id, memberships.tierId))
      .leftJoin(memberRoles, eq(memberRoles.id, memberships.roleId))
      .leftJoin(regions, eq(regions.id, memberships.regionId))
      .where(
        and(
          this.inRegion(q.regionId),
          q.tagId ? sql`exists (select 1 from ${memberTagLinks} l where l.membership_id = ${ref(memberships.id)} and l.tag_id = ${q.tagId})` : undefined,
          q.joinedFrom ? gte(memberships.approvedAt, sql`${q.joinedFrom}::date`) : undefined,
          q.status ? eq(memberships.status, q.status) : undefined,
          q.tierId ? eq(memberships.tierId, q.tierId) : undefined,
          q.roleId ? eq(memberships.roleId, q.roleId) : undefined,
          q.owing ? sql`${owedMonths} > 0` : undefined,
          term ? or(ilike(memberships.fullName, term), ilike(memberships.memberNo, term), ilike(memberships.phone, term), ilike(users.email, term), ilike(users.phone, term)) : undefined,
        ),
      )
      .orderBy(sql`case ${memberships.status} when 'pending' then 0 else 1 end`, desc(memberships.createdAt))
      .limit(q.limit)
      .offset(q.offset);
    return rows.map(({ m, ...r }) => ({ ...m, ...r }));
  }

  private async row(id: string, q: Executor = this.db) {
    const [m] = await q.select().from(memberships).where(eq(memberships.id, id));
    if (!m) throw new NotFoundException('Member not found');
    return m;
  }

  async detail(id: string) {
    const m = await this.row(id);
    if (m.status === 'active') await this.ensureDues(m.id);
    const [[u], [extra], names, dues, payments, summary] = await Promise.all([
      this.db.select({ email: users.email, phone: users.phone, name: users.name, locale: users.locale }).from(users).where(eq(users.id, m.userId)),
      this.db.select({ regionName: regions.name, tags: tagsOf() }).from(memberships).leftJoin(regions, eq(regions.id, memberships.regionId)).where(eq(memberships.id, id)),
      this.withNames(m),
      this.dues(m.id),
      this.payments(m.id),
      this.summary(m.id),
    ]);
    return { ...m, ...names, ...extra, user: u ?? null, summary, dues, payments: payments.map((p) => this.paymentView(p)) };
  }

  /** Admin adds someone directly: an existing account by email/phone, or a new one they can sign in to later. */
  async add(admin: Pick<AuthUser, 'id' | 'scopeRegionId'>, input: AddMemberInput) {
    const regionId = divisionOf(admin, input.regionId);
    if (!input.email && !input.phone) throw new BadRequestException('Give the member’s email or phone');
    const tier = await this.tier(input.tierId);
    await this.role(input.roleId);
    const userId = await this.findOrCreateUser(input.email?.toLowerCase(), input.phone, input.fullName);
    const current = await this.currentPeriod();
    const values = {
      tierId: tier.id,
      roleId: input.roleId ?? null,
      fullName: input.fullName,
      phone: input.phone ?? null,
      address: input.address ?? null,
      adminNote: input.adminNote ?? null,
      monthlyFee: input.monthlyFee ?? tier.monthlyFee,
      currency: tier.currency,
      duesStartPeriod: input.duesStartPeriod ?? current,
      status: 'active' as const,
      source: 'admin' as const,
      statusReason: null,
      approvedAt: new Date(),
      approvedBy: admin.id,
      endedAt: null,
      ...(regionId && { regionId }),
    };
    const [prior] = await this.db.select().from(memberships).where(eq(memberships.userId, userId));
    if (admin.scopeRegionId && prior?.regionId && prior.regionId !== admin.scopeRegionId) {
      throw new ConflictException('This person belongs to another division; ask the central office to move them');
    }
    let row: Membership;
    if (prior) {
      // Someone who joined by signing up is moved to the type the admin chose; their paid months stay.
      const upgrade = prior.source === 'signup' && ['active', 'suspended'].includes(prior.status);
      if (!upgrade && ['active', 'suspended'].includes(prior.status)) throw new ConflictException(`This person is already a member (${prior.memberNo ?? prior.status})`);
      if (upgrade) {
        values.duesStartPeriod = input.duesStartPeriod ?? prior.duesStartPeriod ?? current;
        await this.db
          .update(memberDues)
          .set({ amount: values.monthlyFee })
          .where(and(eq(memberDues.membershipId, prior.id), eq(memberDues.status, 'due'), gte(memberDues.period, current), isNull(memberDues.paymentId)));
      }
      [row] = await this.db
        .update(memberships)
        .set({ ...values, memberNo: sql`coalesce(${memberships.memberNo}, ${memberNo()})` })
        .where(and(eq(memberships.id, prior.id), eq(memberships.status, prior.status)))
        .returning();
      if (!row) throw new ConflictException('The membership changed meanwhile; please reload');
    } else {
      try {
        const [u] = await this.db.select({ regionId: users.regionId }).from(users).where(eq(users.id, userId));
        [row] = await this.db.insert(memberships).values({ ...values, regionId: regionId ?? u?.regionId ?? null, userId, memberNo: memberNo() }).returning();
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('This person is already a member');
        throw error;
      }
    }
    await this.ensureDues(row.id);
    if (regionId) await this.shareDivision(userId, regionId);
    if (input.tagIds?.length) await this.tag({ membershipIds: [row.id], add: input.tagIds, remove: [] });
    await this.notify(row, prior?.status === 'pending' ? 'approved' : 'added', { tier: tier.name, memberNo: row.memberNo ?? '' });
    return this.detail(row.id);
  }

  /** The app uses the person's division for prayer times and sadhay pushes: fill it in if they never chose one. */
  private async shareDivision(userId: string, regionId: string) {
    await this.db.update(users).set({ regionId }).where(and(eq(users.id, userId), isNull(users.regionId)));
  }

  /** Someone picked their division in the app: a member without one gets it (staff decide after that). */
  @OnEvent('user.region')
  async onUserRegion(e: { userId: string; regionId: string }) {
    await this.db.update(memberships).set({ regionId: e.regionId }).where(and(eq(memberships.userId, e.userId), isNull(memberships.regionId)));
  }

  /**
   * Take a member off the list for good (someone added by mistake, a duplicate). Their dues and
   * remarks go too, so it is refused once money was received: that would change the accounts.
   */
  async remove(id: string) {
    const m = await this.row(id);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.id, id)).for('update');
      const [paid] = await tx.select({ id: memberPayments.id }).from(memberPayments).where(and(eq(memberPayments.membershipId, id), inArray(memberPayments.status, ['verified', 'submitted']))).limit(1);
      if (paid) throw new ConflictException('This member has payments on record. End the membership instead, so the accounts stay right.');
      await tx.delete(memberships).where(eq(memberships.id, id));
    });
    await this.cache.del(this.premiumKey(m.userId));
  }

  // ---------- admin: tags and remarks ----------

  tags(regionId?: string) {
    return this.db
      .select({
        id: memberTags.id,
        name: memberTags.name,
        color: memberTags.color,
        members: sql<number>`(select count(*)::int from ${memberTagLinks} l join ${memberships} m on m.id = l.membership_id where l.tag_id = ${ref(memberTags.id)} ${regionId ? sql`and m.region_id = ${regionId}` : sql``})`,
      })
      .from(memberTags)
      .orderBy(asc(memberTags.name));
  }

  async saveTag(input: { name: string; color?: string }, id?: string) {
    try {
      const [row] = id ? await this.db.update(memberTags).set(input).where(eq(memberTags.id, id)).returning() : await this.db.insert(memberTags).values(input).returning();
      if (!row) throw new NotFoundException('Tag not found');
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A tag with this name already exists');
      throw error;
    }
  }

  async removeTag(id: string) {
    const rows = await this.db.delete(memberTags).where(eq(memberTags.id, id)).returning({ id: memberTags.id });
    if (!rows.length) throw new NotFoundException('Tag not found');
  }

  /** Put tags on, or take them off, one or many members. With a division, only its members change. */
  async tag(input: { membershipIds: string[]; add: string[]; remove: string[] }, regionId?: string) {
    const own = await this.db.select({ id: memberships.id }).from(memberships).where(and(inArray(memberships.id, input.membershipIds), this.inRegion(regionId)));
    if (own.length !== new Set(input.membershipIds).size) throw new NotFoundException('Member not found');
    const ids = own.map((o) => o.id);
    try {
      await this.db.transaction(async (tx) => {
        if (input.remove.length) await tx.delete(memberTagLinks).where(and(inArray(memberTagLinks.membershipId, ids), inArray(memberTagLinks.tagId, input.remove)));
        if (input.add.length) await tx.insert(memberTagLinks).values(ids.flatMap((membershipId) => input.add.map((tagId) => ({ membershipId, tagId })))).onConflictDoNothing();
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new BadRequestException('Unknown tag');
      throw error;
    }
    return { members: ids.length };
  }

  remarks(membershipId: string) {
    return this.db
      .select({ id: memberRemarks.id, body: memberRemarks.body, createdBy: memberRemarks.createdBy, authorName: users.name, createdAt: memberRemarks.createdAt, updatedAt: memberRemarks.updatedAt })
      .from(memberRemarks)
      .leftJoin(users, eq(users.id, memberRemarks.createdBy))
      .where(eq(memberRemarks.membershipId, membershipId))
      .orderBy(desc(memberRemarks.createdAt))
      .limit(200);
  }

  async addRemark(adminId: string, membershipId: string, body: string) {
    const [row] = await this.db.insert(memberRemarks).values({ membershipId, body, createdBy: adminId }).returning();
    return row;
  }

  /** A remark is removed by whoever wrote it, or a super admin. */
  async removeRemark(user: Pick<AuthUser, 'id' | 'role'>, membershipId: string, remarkId: string) {
    const rows = await this.db
      .delete(memberRemarks)
      .where(and(eq(memberRemarks.id, remarkId), eq(memberRemarks.membershipId, membershipId), user.role === 'super_admin' ? undefined : eq(memberRemarks.createdBy, user.id)))
      .returning({ id: memberRemarks.id });
    if (!rows.length) throw new NotFoundException('Remark not found, or written by someone else');
  }

  private async findOrCreateUser(email: string | undefined, phone: string | undefined, name: string) {
    const match = or(email ? eq(users.email, email) : undefined, phone ? eq(users.phone, phone) : undefined);
    const [found] = await this.db.select({ id: users.id }).from(users).where(match);
    if (found) return found.id;
    try {
      // Not verified: the person proves the address or number the first time they sign in.
      const [created] = await this.db.insert(users).values({ email: email ?? null, phone: phone ?? null, name }).returning({ id: users.id });
      return created.id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const [again] = await this.db.select({ id: users.id }).from(users).where(match);
      if (!again) throw error;
      return again.id;
    }
  }

  async approve(adminId: string, id: string, input: { tierId?: string; roleId?: string | null; monthlyFee?: number; duesStartPeriod?: string }) {
    const m = await this.row(id);
    if (m.status !== 'pending') throw new ConflictException(`The application is ${m.status}`);
    const tier = await this.tier(input.tierId ?? m.tierId);
    await this.role(input.roleId);
    const [row] = await this.db
      .update(memberships)
      .set({
        status: 'active',
        statusReason: null,
        tierId: tier.id,
        roleId: input.roleId === undefined ? m.roleId : input.roleId,
        monthlyFee: input.monthlyFee ?? (tier.id === m.tierId ? m.monthlyFee : tier.monthlyFee),
        currency: tier.currency,
        duesStartPeriod: input.duesStartPeriod ?? (await this.currentPeriod()),
        memberNo: sql`coalesce(${memberships.memberNo}, ${memberNo()})`,
        approvedAt: new Date(),
        approvedBy: adminId,
        endedAt: null,
      })
      .where(and(eq(memberships.id, id), eq(memberships.status, 'pending')))
      .returning();
    if (!row) throw new ConflictException('The application changed meanwhile; please reload');
    await this.ensureDues(row.id);
    await this.notify(row, 'approved', { tier: tier.name, memberNo: row.memberNo ?? '' });
    return this.detail(row.id);
  }

  async reject(id: string, reason: string) {
    const [row] = await this.db
      .update(memberships)
      .set({ status: 'rejected', statusReason: reason })
      .where(and(eq(memberships.id, id), eq(memberships.status, 'pending')))
      .returning();
    if (!row) throw new ConflictException('Only an application under review can be rejected');
    await this.notify(row, 'rejected', { reason });
    return this.detail(row.id);
  }

  /** Suspend, end, or reactivate a membership. */
  async setStatus(id: string, to: 'active' | 'suspended' | 'cancelled', reason?: string) {
    const from: Record<typeof to, MembershipStatus[]> = { active: ['suspended', 'cancelled'], suspended: ['active'], cancelled: ['active', 'suspended'] };
    const current = await this.currentPeriod();
    const [row] = await this.db
      .update(memberships)
      .set(
        to === 'active'
          ? {
              status: 'active',
              statusReason: null,
              endedAt: null,
              memberNo: sql`coalesce(${memberships.memberNo}, ${memberNo()})`,
              // Months while away are not owed; earlier unpaid months stay owed.
              duesStartPeriod: sql`greatest(coalesce(${memberships.duesStartPeriod}, ${current}), ${current})`,
            }
          : { status: to, statusReason: reason ?? null, endedAt: to === 'cancelled' ? new Date() : null },
      )
      .where(and(eq(memberships.id, id), inArray(memberships.status, from[to])))
      .returning();
    if (!row) {
      const m = await this.row(id);
      throw new ConflictException(`A ${m.status} membership cannot become ${to}`);
    }
    if (to === 'active') await this.ensureDues(row.id);
    await this.forgetPremium(row.id);
    await this.notify(row, to === 'active' ? 'reactivated' : to, { reason: reason ?? '', memberNo: row.memberNo ?? '' });
    return this.detail(row.id);
  }

  async update(id: string, input: UpdateMemberInput) {
    const m = await this.row(id);
    const tier = input.tierId && input.tierId !== m.tierId ? await this.tier(input.tierId) : null;
    if (input.roleId) await this.role(input.roleId);
    const current = await this.currentPeriod();
    const fee = input.monthlyFee;
    const feeChanged = fee !== undefined && fee !== m.monthlyFee;
    let duesStart = input.duesStartPeriod ?? m.duesStartPeriod;
    // Starting dues on a membership that had none: owe from now, never for the free months behind.
    if (feeChanged && m.monthlyFee === 0 && fee > 0 && input.duesStartPeriod === undefined) duesStart = laterPeriod(duesStart ?? current, current);
    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(memberships)
        .set({
          tierId: tier?.id ?? m.tierId,
          currency: tier?.currency ?? m.currency,
          roleId: input.roleId === undefined ? m.roleId : input.roleId,
          regionId: input.regionId === undefined ? m.regionId : input.regionId,
          monthlyFee: fee ?? m.monthlyFee,
          fullName: input.fullName ?? m.fullName,
          phone: input.phone === undefined ? m.phone : input.phone,
          address: input.address === undefined ? m.address : input.address,
          adminNote: input.adminNote === undefined ? m.adminNote : input.adminNote,
          duesStartPeriod: duesStart,
        })
        .where(eq(memberships.id, id))
        .returning();
      if (feeChanged && input.applyToUnpaid) {
        await tx
          .update(memberDues)
          .set({ amount: fee })
          .where(
            and(
              eq(memberDues.membershipId, id),
              eq(memberDues.status, 'due'),
              sql`not exists (select 1 from ${memberPayments} p where p.membership_id = ${id} and p.status = 'submitted' and ${ref(memberDues.period)} = any(p.periods))`,
            ),
          );
      }
      // Moving the start later drops months before it that were never paid.
      if (duesStart && m.duesStartPeriod && duesStart > m.duesStartPeriod) {
        await tx.delete(memberDues).where(and(eq(memberDues.membershipId, id), eq(memberDues.status, 'due'), lt(memberDues.period, duesStart), isNull(memberDues.paymentId)));
      }
      return row;
    });
    if (updated.status === 'active') await this.ensureDues(id);
    if (input.regionId) await this.shareDivision(m.userId, input.regionId);
    if (feeChanged && ['active', 'suspended'].includes(updated.status)) await this.notify(updated, 'fee', { amount: moneyText(updated.monthlyFee, updated.currency) });
    return this.detail(id);
  }

  async waive(id: string, period: string, reason: string) {
    const [row] = await this.db
      .update(memberDues)
      .set({ status: 'waived', waivedReason: reason })
      .where(and(eq(memberDues.membershipId, id), eq(memberDues.period, period), eq(memberDues.status, 'due')))
      .returning();
    if (!row) throw new NotFoundException(`${period} is not owed`);
    await this.forgetPremium(id);
    return row;
  }

  /** Undo a waiver (the month is owed again). */
  async unwaive(id: string, period: string) {
    const [row] = await this.db
      .update(memberDues)
      .set({ status: 'due', waivedReason: null })
      .where(and(eq(memberDues.membershipId, id), eq(memberDues.period, period), eq(memberDues.status, 'waived')))
      .returning();
    if (!row) throw new NotFoundException(`${period} is not waived`);
    await this.forgetPremium(id);
    return row;
  }

  // ---------- admin: payments ----------

  async listPayments(q: { regionId?: string; status?: PaymentStatus; method?: PaymentMethod; membershipId?: string; q?: string; from?: string; to?: string; limit: number; offset: number }) {
    const term = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const reviewer = aliasedTable(users, 'reviewer');
    return this.db
      .select({
        ...this.paymentColumns(),
        expectedAmount: sql<number>`(select coalesce(sum(d.amount), 0) from ${memberDues} d where d.membership_id = ${ref(memberPayments.membershipId)} and d.period = any(${ref(memberPayments.periods)}))`.mapWith(Number),
        reviewerName: reviewer.name,
      })
      .from(memberPayments)
      .innerJoin(memberships, eq(memberships.id, memberPayments.membershipId))
      .leftJoin(reviewer, eq(reviewer.id, memberPayments.reviewedBy))
      .where(
        and(
          this.inRegion(q.regionId),
          q.status ? eq(memberPayments.status, q.status) : undefined,
          q.method ? eq(memberPayments.method, q.method) : undefined,
          q.membershipId ? eq(memberPayments.membershipId, q.membershipId) : undefined,
          q.from ? gte(memberPayments.paidOn, q.from) : undefined,
          q.to ? lte(memberPayments.paidOn, q.to) : undefined,
          term ? or(ilike(memberPayments.transactionId, term), ilike(memberPayments.payerAccount, term), ilike(memberships.fullName, term), ilike(memberships.memberNo, term), ilike(memberPayments.receiptNo, term)) : undefined,
        ),
      )
      .orderBy(sql`case ${memberPayments.status} when 'submitted' then 0 else 1 end`, desc(memberPayments.createdAt))
      .limit(q.limit)
      .offset(q.offset);
  }

  private paymentColumns() {
    return {
      id: memberPayments.id,
      membershipId: memberPayments.membershipId,
      memberNo: memberships.memberNo,
      fullName: memberships.fullName,
      amount: memberPayments.amount,
      currency: memberPayments.currency,
      method: memberPayments.method,
      transactionId: memberPayments.transactionId,
      payerAccount: memberPayments.payerAccount,
      paidOn: memberPayments.paidOn,
      periods: memberPayments.periods,
      status: memberPayments.status,
      note: memberPayments.note,
      reviewNote: memberPayments.reviewNote,
      reviewedAt: memberPayments.reviewedAt,
      recordedBy: memberPayments.recordedBy,
      receiptNo: memberPayments.receiptNo,
      createdAt: memberPayments.createdAt,
    };
  }

  /** Mark the months paid by a payment; every month must still be owed. */
  private async settle(tx: Executor, p: Payment) {
    const settled = await tx
      .update(memberDues)
      .set({ status: 'paid', paymentId: p.id, paidAt: new Date() })
      .where(and(eq(memberDues.membershipId, p.membershipId), inArray(memberDues.period, p.periods), eq(memberDues.status, 'due')))
      .returning({ period: memberDues.period });
    if (settled.length !== p.periods.length) {
      const done = new Set(settled.map((s) => s.period));
      throw new ConflictException(`Not owed any more: ${p.periods.filter((x) => !done.has(x)).join(', ')}. Reject this payment, or waive/undo those months first.`);
    }
  }

  async verifyPayment(adminId: string, id: string, note?: string) {
    const p = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(memberPayments)
        .set({ status: 'verified', reviewedBy: adminId, reviewedAt: new Date(), reviewNote: note ?? null, receiptNo: receiptNo() })
        .where(and(eq(memberPayments.id, id), eq(memberPayments.status, 'submitted')))
        .returning();
      if (!row) throw new ConflictException('Only a payment awaiting review can be verified');
      await this.settle(tx, row);
      return row;
    });
    await this.paymentNotice(p, 'payment_verified');
    return this.paymentView(p);
  }

  async rejectPayment(adminId: string, id: string, reason: string) {
    const [p] = await this.db
      .update(memberPayments)
      .set({ status: 'rejected', reviewedBy: adminId, reviewedAt: new Date(), reviewNote: reason })
      .where(and(eq(memberPayments.id, id), eq(memberPayments.status, 'submitted')))
      .returning();
    if (!p) throw new ConflictException('Only a payment awaiting review can be rejected');
    await this.paymentNotice(p, 'payment_rejected');
    return this.paymentView(p);
  }

  /** An admin records money received (cash in hand, a bank statement line): verified at once. */
  async recordPayment(adminId: string, membershipId: string, input: PaymentInput) {
    const m = await this.row(membershipId);
    if (!['active', 'suspended', 'cancelled'].includes(m.status)) throw new ConflictException('Approve the membership first');
    if (m.status === 'active') await this.ensureDues(m.id);
    try {
      const p = await this.db.transaction(async (tx) => {
        const { periods } = await this.claimPeriods(tx, m, input.periods, true);
        const [row] = await tx
          .insert(memberPayments)
          .values({
            membershipId: m.id,
            amount: input.amount,
            currency: m.currency,
            method: input.method,
            transactionId: input.transactionId?.trim() || null,
            payerAccount: input.payerAccount?.trim() || null,
            paidOn: input.paidOn,
            periods,
            note: input.note ?? null,
            status: 'verified',
            recordedBy: adminId,
            reviewedBy: adminId,
            reviewedAt: new Date(),
            receiptNo: receiptNo(),
          })
          .returning();
        await this.settle(tx, row);
        return row;
      });
      await this.paymentNotice(p, 'payment_verified');
      return this.paymentView(p);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This transaction ID is already recorded');
      throw error;
    }
  }

  // ---------- admin: overview and reports ----------

  async overview(regionId?: string) {
    const own = this.inRegion(regionId);
    const current = await this.currentPeriod();
    const byStatus = await this.db.select({ status: memberships.status, n: sql<number>`count(*)::int` }).from(memberships).where(own).groupBy(memberships.status);
    const byTier = await this.db
      .select({ tierId: membershipTiers.id, name: membershipTiers.name, n: sql<number>`count(${memberships.id})::int` })
      .from(membershipTiers)
      .leftJoin(memberships, and(eq(memberships.tierId, membershipTiers.id), eq(memberships.status, 'active'), own))
      .groupBy(membershipTiers.id)
      .orderBy(asc(membershipTiers.sortOrder));
    const [review] = await this.db.select({ n: sql<number>`count(*)::int` }).from(memberPayments).innerJoin(memberships, eq(memberships.id, memberPayments.membershipId)).where(and(eq(memberPayments.status, 'submitted'), own));
    const thisMonth = await this.db
      .select({ currency: memberDues.currency, owed: sql<number>`count(*) filter (where ${memberDues.status} = 'due')::int`, paid: sql<number>`count(*) filter (where ${memberDues.status} = 'paid')::int`, collected: sql<number>`coalesce(sum(${memberDues.amount}) filter (where ${memberDues.status} = 'paid'), 0)`.mapWith(Number), expected: sql<number>`coalesce(sum(${memberDues.amount}) filter (where ${memberDues.status} <> 'waived'), 0)`.mapWith(Number) })
      .from(memberDues)
      .innerJoin(memberships, eq(memberships.id, memberDues.membershipId))
      .where(and(eq(memberDues.period, current), own))
      .groupBy(memberDues.currency);
    const outstanding = await this.db
      .select({ currency: memberDues.currency, members: sql<number>`count(distinct ${memberDues.membershipId})::int`, amount: sql<number>`coalesce(sum(${memberDues.amount}), 0)`.mapWith(Number) })
      .from(memberDues)
      .innerJoin(memberships, eq(memberships.id, memberDues.membershipId))
      .where(and(eq(memberDues.status, 'due'), lte(memberDues.period, current), inArray(memberships.status, ['active', 'suspended']), own))
      .groupBy(memberDues.currency);
    return {
      currentPeriod: current,
      members: Object.fromEntries(byStatus.map((r) => [r.status, r.n])) as Partial<Record<MembershipStatus, number>>,
      byTier,
      paymentsToReview: review.n,
      thisMonth,
      outstanding,
    };
  }

  /** Every member's dues for one month: the treasurer's collection sheet. */
  async sheet(period: string, regionId?: string) {
    await this.ensureDues();
    const d = aliasedTable(memberDues, 'd');
    return this.db
      .select({
        membershipId: memberships.id,
        memberNo: memberships.memberNo,
        fullName: memberships.fullName,
        phone: memberships.phone,
        memberStatus: memberships.status,
        tierName: membershipTiers.name,
        roleName: memberRoles.name,
        amount: d.amount,
        currency: sql<string>`coalesce(${d.currency}, ${memberships.currency})`,
        status: sql<DuesStatus | 'none'>`coalesce(${d.status}, 'none')`,
        paidAt: d.paidAt,
        receiptNo: memberPayments.receiptNo,
        method: memberPayments.method,
        transactionId: memberPayments.transactionId,
      })
      .from(memberships)
      .innerJoin(membershipTiers, eq(membershipTiers.id, memberships.tierId))
      .leftJoin(memberRoles, eq(memberRoles.id, memberships.roleId))
      .leftJoin(d, and(eq(d.membershipId, memberships.id), eq(d.period, period)))
      .leftJoin(memberPayments, eq(memberPayments.id, d.paymentId))
      .where(and(this.inRegion(regionId), or(inArray(memberships.status, ['active', 'suspended']), sql`${d.id} is not null`)))
      .orderBy(asc(memberships.memberNo));
  }

  sheetCsv(period: string, rows: Awaited<ReturnType<MembershipService['sheet']>>) {
    const esc = (v: string | number | null | undefined) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s;
    };
    const lines = ['period,member_no,name,phone,membership,role,member_status,amount,currency,status,paid_at,receipt,method,transaction_id'];
    for (const r of rows) {
      lines.push(
        [period, r.memberNo, r.fullName, r.phone, r.tierName?.en ?? r.tierName?.bn, r.roleName?.en ?? r.roleName?.bn, r.memberStatus, r.amount === null ? '' : toMajor(r.amount, r.currency), r.currency, r.status, r.paidAt?.toISOString() ?? '', r.receiptNo, r.method, r.transactionId]
          .map(esc)
          .join(','),
      );
    }
    return `${lines.join('\n')}\n`;
  }

  /** Verified collections by month paid and method. */
  async collections(from: string, to: string, regionId?: string) {
    const month = sql<string>`to_char(${memberPayments.paidOn}, 'YYYY-MM')`;
    return this.db
      .select({ month, method: memberPayments.method, currency: memberPayments.currency, count: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${memberPayments.amount}), 0)`.mapWith(Number) })
      .from(memberPayments)
      .innerJoin(memberships, eq(memberships.id, memberPayments.membershipId))
      .where(and(this.inRegion(regionId), eq(memberPayments.status, 'verified'), gte(memberPayments.paidOn, from), lte(memberPayments.paidOn, to)))
      .groupBy(month, memberPayments.method, memberPayments.currency)
      .orderBy(month, memberPayments.method);
  }

  // ---------- reminders ----------

  /**
   * Daily job: keep fixed-fee types in step, create this month's dues, and on the reminder days
   * (by default 5 and 2 days before the due day, and on it) push a reminder to members who owe.
   */
  async daily(at = new Date()) {
    await this.syncUniformFees();
    const created = await this.ensureDues();
    const [timezone, dueDay, offsets] = await Promise.all([this.settings.get('membership.timezone'), this.settings.get('membership.dueDay'), this.settings.get('membership.reminderOffsets')]);
    const due = reminderDue(localDate(timezone, at), dueDay, offsets);
    const reminded = due ? (await this.remind({ dueIn: due.offset, period: due.period })).reminded : 0;
    return { created, reminded };
  }

  /**
   * Members of a fixed-fee type (uniformFee) all pay the type's fee: bring their fee, and the
   * unpaid dues from this month on, in line with it. Returns how many memberships changed.
   */
  async syncUniformFees(tierId?: string) {
    const current = await this.currentPeriod();
    const changed = await this.db.execute(sql`
      update ${memberships} m set monthly_fee = t.monthly_fee, currency = t.currency, updated_at = now()
      from ${membershipTiers} t
      where t.id = m.tier_id and t.uniform_fee and m.status in ('active', 'suspended', 'pending')
        and (m.monthly_fee <> t.monthly_fee or m.currency <> t.currency)
        ${tierId ? sql`and t.id = ${tierId}` : sql``}`);
    await this.db.execute(sql`
      update ${memberDues} d set amount = m.monthly_fee, currency = m.currency, updated_at = now()
      from ${memberships} m join ${membershipTiers} t on t.id = m.tier_id
      where d.membership_id = m.id and t.uniform_fee and d.status = 'due' and d.payment_id is null and d.period >= ${current}
        and d.amount <> m.monthly_fee
        ${tierId ? sql`and t.id = ${tierId}` : sql``}
        and not exists (select 1 from ${memberPayments} p where p.membership_id = m.id and p.status = 'submitted' and d.period = any(p.periods))`);
    return (changed as unknown as { rowCount?: number | null }).rowCount ?? 0;
  }

  @OnEvent('content.saved')
  async onContentSaved(e: { entityType: string; row: { id?: string; uniformFee?: boolean } }) {
    if (e.entityType === 'membership_tier' && e.row?.uniformFee && e.row.id) await this.syncUniformFees(e.row.id);
  }

  // ---------- joining by signing up ----------

  /**
   * Give a new app user the sign-up membership type (by default "sodosso"), active at once with
   * that type's fee. Does nothing when no type is set, it's gone, or the person already has a membership.
   */
  async enrollOnSignup(userId: string) {
    const code = await this.settings.get('membership.signupTierCode');
    if (!code) return null;
    const [tier] = await this.db.select().from(membershipTiers).where(and(eq(membershipTiers.code, code), eq(membershipTiers.active, true)));
    if (!tier) return null;
    const [u] = await this.db.select({ name: users.name, phone: users.phone, email: users.email, role: users.role, regionId: users.regionId }).from(users).where(eq(users.id, userId));
    if (!u) return null;
    const [row] = await this.db
      .insert(memberships)
      .values({
        userId,
        tierId: tier.id,
        status: 'active',
        source: 'signup',
        monthlyFee: tier.monthlyFee,
        currency: tier.currency,
        fullName: u.name?.trim() || u.phone || u.email || 'Member',
        phone: u.phone,
        regionId: u.regionId,
        duesStartPeriod: await this.currentPeriod(),
        appliedAt: new Date(),
        approvedAt: new Date(),
        memberNo: memberNo(),
      })
      .onConflictDoNothing({ target: memberships.userId })
      .returning();
    if (row) await this.ensureDues(row.id);
    return row ?? null;
  }

  @OnEvent('user.created')
  async onUserCreated(e: { userId: string }) {
    await this.enrollOnSignup(e.userId).catch((error: Error) => this.logger.warn(`Sign-up membership for ${e.userId}: ${error.message}`));
  }

  // ---------- premium ----------

  private premiumKey = (userId: string) => `premium:${userId}`;

  /** premium(), cached for a minute (payments and status changes clear it). */
  cachedPremium(user: Pick<AuthUser, 'id' | 'role'>, fresh = false) {
    if (fresh) return this.premium(user).then(async (p) => (await this.cache.set(this.premiumKey(user.id), p, 60), p));
    return this.cache.wrap(this.premiumKey(user.id), 60, () => this.premium(user));
  }

  /** Forget cached premium for a membership's holder (after a payment or status change). */
  private async forgetPremium(membershipId: string) {
    const [m] = await this.db.select({ userId: memberships.userId }).from(memberships).where(eq(memberships.id, membershipId));
    if (m) await this.cache.del(this.premiumKey(m.userId));
  }

  /** Premium for a user: on while their membership is active and no month is past due + grace days. */
  async premium(user: Pick<AuthUser, 'id' | 'role'>): Promise<PremiumState & { membershipId: string | null; tier: { code: string; name: unknown } | null }> {
    let [m] = await this.db.select().from(memberships).where(eq(memberships.userId, user.id));
    if (!m && user.role === 'user') {
      const enrolled = await this.enrollOnSignup(user.id);
      if (enrolled) m = enrolled;
    }
    const [timezone, dueDay, graceDays] = await Promise.all([this.settings.get('membership.timezone'), this.settings.get('membership.dueDay'), this.settings.get('premium.graceDays')]);
    const today = localDate(timezone);
    const [tier] = m ? await this.db.select({ code: membershipTiers.code, name: membershipTiers.name }).from(membershipTiers).where(eq(membershipTiers.id, m.tierId)) : [];
    const extra = { membershipId: m?.id ?? null, tier: tier ?? null };
    if (user.role !== 'user') return { active: true, reason: 'staff', until: null, daysLeft: null, ...extra };
    if (!m) return { ...premiumState({ status: null, monthlyFee: 0, owedPeriods: [], paidThrough: null, joinedOn: null, currentPeriod: today.slice(0, 7), today, dueDay, graceDays }), ...extra };
    if (m.status === 'active') await this.ensureDues(m.id);
    const current = today.slice(0, 7);
    const [owed, [paid]] = await Promise.all([
      this.db.select({ period: memberDues.period }).from(memberDues).where(and(eq(memberDues.membershipId, m.id), this.owedWhere(current))),
      this.db.select({ last: sql<string | null>`max(${memberDues.period})` }).from(memberDues).where(and(eq(memberDues.membershipId, m.id), eq(memberDues.status, 'paid'))),
    ]);
    const joinedOn = localDate(timezone, m.approvedAt ?? m.createdAt);
    return {
      ...premiumState({ status: m.status, monthlyFee: m.monthlyFee, owedPeriods: owed.map((o) => o.period), paidThrough: paid?.last ?? null, joinedOn, currentPeriod: current, today, dueDay, graceDays }),
      ...extra,
    };
  }

  /**
   * Push a dues reminder to active members who owe (months awaiting review don't count).
   * The scheduled run skips anyone reminded in the last 20 hours; an admin's manual run doesn't.
   */
  async remind(opts: { membershipId?: string; regionId?: string; manual?: boolean; dueIn?: number; period?: string }) {
    const current = laterPeriod(await this.currentPeriod(), opts.period ?? '0000-00');
    const owing = await this.db
      .select({ id: memberships.id, userId: memberships.userId, currency: memberDues.currency, months: sql<number>`count(*)::int`, amount: sql<number>`sum(${memberDues.amount})`.mapWith(Number) })
      .from(memberDues)
      .innerJoin(memberships, eq(memberships.id, memberDues.membershipId))
      .where(
        and(
          eq(memberships.status, 'active'),
          this.owedWhere(current),
          opts.membershipId ? eq(memberships.id, opts.membershipId) : undefined,
          this.inRegion(opts.regionId),
          opts.manual ? undefined : or(isNull(memberships.lastReminderAt), lt(memberships.lastReminderAt, sql`now() - interval '20 hours'`)),
        ),
      )
      .groupBy(memberships.id, memberDues.currency);
    let sent = 0;
    for (const o of owing) {
      try {
        const kind = opts.dueIn === undefined ? 'dues' : opts.dueIn === 0 ? 'dues_today' : 'dues_soon';
        const status = await this.notifications.notifyUser(o.userId, {
          category: 'membership',
          titleKey: `membership.${kind}_title`,
          bodyKey: `membership.${kind}_body`,
          args: { months: o.months, amount: moneyText(o.amount, o.currency), days: opts.dueIn ?? 0 },
          data: { type: 'membership_dues', deepLink: '/membership/pay' },
        });
        if (status === 'sent' || status === 'logged') sent++;
      } catch (error) {
        this.logger.warn(`Dues reminder for ${o.id}: ${(error as Error).message}`);
      }
    }
    if (owing.length) await this.db.update(memberships).set({ lastReminderAt: new Date() }).where(inArray(memberships.id, owing.map((o) => o.id)));
    return { owing: owing.length, reminded: sent };
  }

  private async notify(m: Membership, kind: 'approved' | 'added' | 'rejected' | 'suspended' | 'reactivated' | 'cancelled' | 'fee', args: Record<string, string | number | { bn: string } | null>) {
    await this.notifications
      .notifyUser(m.userId, { category: 'membership', titleKey: `membership.${kind}_title`, bodyKey: `membership.${kind}_body`, args, data: { type: 'membership', deepLink: '/membership' } })
      .catch((e: Error) => this.logger.warn(`Membership notice failed: ${e.message}`));
  }

  private async paymentNotice(p: Payment, kind: 'payment_verified' | 'payment_rejected') {
    await this.forgetPremium(p.membershipId);
    const [m] = await this.db.select({ userId: memberships.userId }).from(memberships).where(eq(memberships.id, p.membershipId));
    if (!m) return;
    await this.notifications
      .notifyUser(m.userId, {
        category: 'membership',
        titleKey: `membership.${kind}_title`,
        bodyKey: `membership.${kind}_body`,
        args: { amount: moneyText(p.amount, p.currency), periods: p.periods.join(', '), receipt: p.receiptNo ?? '', trx: p.transactionId ?? '—', reason: p.reviewNote ?? '' },
        data: { type: 'membership_payment', paymentId: p.id, deepLink: '/membership' },
      })
      .catch((e: Error) => this.logger.warn(`Payment notice failed: ${e.message}`));
  }

  // ---------- privacy ----------

  async exportData(userId: string) {
    const [m] = await this.db.select().from(memberships).where(eq(memberships.userId, userId));
    if (!m) return { membership: null };
    const [dues, payments, tags, remarks] = await Promise.all([
      this.dues(m.id),
      this.payments(m.id),
      this.db.select({ name: memberTags.name }).from(memberTagLinks).innerJoin(memberTags, eq(memberTags.id, memberTagLinks.tagId)).where(eq(memberTagLinks.membershipId, m.id)),
      this.db.select({ body: memberRemarks.body, createdAt: memberRemarks.createdAt }).from(memberRemarks).where(eq(memberRemarks.membershipId, m.id)),
    ]);
    return { membership: this.memberView(m), tags: tags.map((t) => t.name), remarks, dues, payments: payments.map((p) => this.paymentView(p)) };
  }
}
