import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Mailer } from '@nestjs/mail';
import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { isForeignKeyViolation, isUniqueViolation } from '../../db/errors.js';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import { pickText, type Locale } from '../../common/localized.js';
import { withTenantQuery } from '../../common/tenancy/tenant-context.js';
import { memberOf, writeDivision } from '../../common/scope/division.js';
import { MediaService } from '../media/media.service.js';
import { memberships } from '../membership/membership.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from '../users/user.types.js';
import { toMajor } from './donations.money.js';
import { receiptPdf } from './donations.receipt.js';
import { DONATION_METHODS, donationCampaigns, donationReceiptSeq, donations, type DonationMethod, type DonationStatus } from './donations.schema.js';

type Donation = typeof donations.$inferSelect;
type Campaign = typeof donationCampaigns.$inferSelect;

/** Smallest donation per currency, in minor units. */
const MINIMUM: Record<string, number> = { BDT: 1000, INR: 1000, JPY: 100 };
const METHOD_NAMES: Record<string, string> = {
  bkash: 'bKash',
  nagad: 'Nagad',
  rocket: 'Rocket',
  upay: 'Upay',
  bank: 'Bank transfer',
  other: 'Other',
  cash: 'Cash',
  sslcommerz: 'SSLCommerz',
  stripe: 'Card (Stripe)',
  razorpay: 'Razorpay',
};

export interface CreateDonation {
  campaignId: string;
  amount: number;
  currency: string;
  method: DonationMethod;
  transactionId: string;
  payerAccount?: string;
  paidOn?: string;
  donorName?: string;
  donorEmail?: string;
  donorPhone?: string;
  anonymous: boolean;
  message?: string;
}

export interface RecordDonation {
  campaignId: string;
  amount: number;
  currency: string;
  method: DonationMethod;
  transactionId?: string;
  payerAccount?: string;
  paidOn: string;
  /** The donor, when they are a member. */
  membershipId?: string;
  donorName?: string;
  donorEmail?: string;
  donorPhone?: string;
  regionId?: string | null;
  anonymous: boolean;
  message?: string;
}

const receiptNo = () => sql`'UPS-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('${sql.raw(donationReceiptSeq.seqName ?? 'donation_receipt_seq')}')::text, 6, '0')`;

/**
 * Donations without a payment gateway: the donor sends money to one of the organisation's
 * accounts (bKash, Nagad, bank...) and gives the transaction ID here; staff (moderators and up)
 * check it against the statement and verify or reject it. Verified donations get a receipt.
 */
@Injectable()
export class DonationsService {
  private readonly logger = new Logger(DonationsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly mailer: Mailer,
    private readonly settings: SettingsService,
  ) {}

  /** Guest access token for a donation's status and receipt (HMAC, so emails can carry it). */
  accessToken(id: string) {
    return createHmac('sha256', this.config.get('JWT_SECRET', { infer: true })).update(`donation:${id}`).digest('base64url');
  }

  private canSee(d: Donation, user: AuthUser | null, token?: string) {
    if (user && d.userId === user.id) return true;
    if (!token) return false;
    const a = Buffer.from(token);
    const b = Buffer.from(this.accessToken(d.id));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Where to send money and how: the donation accounts, or the membership ones when none are set. */
  async paymentOptions() {
    const own = await this.settings.get('donations.paymentAccounts');
    const accounts = own.length ? own : (await this.settings.get('membership.paymentAccounts')).filter((a) => a.method !== 'cash');
    return { methods: DONATION_METHODS, accounts, minimum: MINIMUM };
  }

  // ---------- campaigns ----------

  private active() {
    return and(
      eq(donationCampaigns.status, 'published'),
      or(isNull(donationCampaigns.startsAt), lte(donationCampaigns.startsAt, sql`now()`)),
      or(isNull(donationCampaigns.endsAt), gte(donationCampaigns.endsAt, sql`now()`)),
    );
  }

  private async totals(ids: string[]) {
    if (!ids.length) return new Map<string, { currency: string; amount: number; donors: number }[]>();
    const rows = await this.db
      .select({
        campaignId: donations.campaignId,
        currency: donations.currency,
        amount: sql<number>`coalesce(sum(${donations.amount}), 0)`.mapWith(Number),
        donors: sql<number>`count(distinct coalesce(${donations.userId}::text, ${donations.donorEmail}, ${donations.donorPhone}, ${donations.id}::text))`.mapWith(Number),
      })
      .from(donations)
      .where(and(inArray(donations.campaignId, ids), eq(donations.status, 'succeeded')))
      .groupBy(donations.campaignId, donations.currency);
    const map = new Map<string, { currency: string; amount: number; donors: number }[]>();
    for (const r of rows) map.set(r.campaignId, [...(map.get(r.campaignId) ?? []), { currency: r.currency, amount: r.amount, donors: r.donors }]);
    return map;
  }

  private async present(c: Campaign, totals: { currency: string; amount: number; donors: number }[] = []) {
    const primary = totals.find((t) => t.currency === c.currency);
    return {
      ...c,
      coverUrl: await this.media.url(c.coverKey),
      raised: primary?.amount ?? 0,
      raisedByCurrency: totals.map(({ currency, amount }) => ({ currency, amount })),
      donors: totals.reduce((n, t) => n + t.donors, 0),
      progress: c.goalAmount ? Math.min(1, (primary?.amount ?? 0) / c.goalAmount) : null,
    };
  }

  async campaigns(templeId?: string) {
    const rows = await this.db
      .select()
      .from(donationCampaigns)
      .where(and(this.active(), templeId ? eq(donationCampaigns.templeId, templeId) : undefined))
      .orderBy(desc(donationCampaigns.publishedAt));
    const totals = await this.totals(rows.map((r) => r.id));
    return Promise.all(rows.map((r) => this.present(r, totals.get(r.id))));
  }

  private async campaignRow(idOrSlug: string, activeOnly: boolean) {
    const [c] = await this.db
      .select()
      .from(donationCampaigns)
      .where(and(activeOnly ? this.active() : eq(donationCampaigns.status, 'published'), or(sql`${donationCampaigns.id}::text = ${idOrSlug}`, eq(donationCampaigns.slug, idOrSlug))));
    if (!c) throw new NotFoundException('Campaign not found or not open');
    return c;
  }

  async campaign(idOrSlug: string) {
    const c = await this.campaignRow(idOrSlug, false);
    const recent = await this.db
      .select({ name: sql<string>`coalesce(${donations.donorName}, ${users.name})`, amount: donations.amount, currency: donations.currency, paidAt: donations.paidAt })
      .from(donations)
      .leftJoin(users, eq(users.id, donations.userId))
      .where(and(eq(donations.campaignId, c.id), eq(donations.status, 'succeeded'), eq(donations.anonymous, false)))
      .orderBy(desc(donations.paidAt))
      .limit(10);
    return { ...(await this.present(c, (await this.totals([c.id])).get(c.id))), recentDonors: recent };
  }

  // ---------- donating ----------

  /** The donor has sent the money and reports it; it waits for staff to check the transaction. */
  async create(user: AuthUser | null, input: CreateDonation, idempotencyKey?: string) {
    if (user && idempotencyKey) {
      const [prior] = await this.db
        .select()
        .from(donations)
        .where(and(eq(donations.userId, user.id), eq(donations.idempotencyKey, idempotencyKey)));
      if (prior) return this.submitted(prior);
    }
    const c = await this.campaignRow(input.campaignId, true);
    if (!c.acceptedCurrencies.includes(input.currency)) throw new BadRequestException(`This campaign takes ${c.acceptedCurrencies.join(', ')}`);
    if (input.amount < (MINIMUM[input.currency] ?? 100)) throw new BadRequestException('Amount is below the minimum');
    if (!user && (!input.donorName || !(input.donorEmail || input.donorPhone))) throw new BadRequestException('Name and email or phone are required');
    const today = new Date().toISOString().slice(0, 10);
    if (input.paidOn && input.paidOn > today) throw new BadRequestException('The payment date cannot be in the future');
    try {
      const [d] = await this.db
        .insert(donations)
        .values({
          campaignId: c.id,
          regionId: c.regionId,
          userId: user?.id ?? null,
          amount: input.amount,
          currency: input.currency,
          method: input.method,
          transactionId: input.transactionId.trim(),
          payerAccount: input.payerAccount?.trim() || null,
          paidOn: input.paidOn ?? today,
          idempotencyKey: user ? (idempotencyKey ?? null) : null,
          donorName: input.donorName ?? null,
          donorEmail: input.donorEmail?.toLowerCase() ?? user?.email ?? null,
          donorPhone: input.donorPhone ?? null,
          anonymous: input.anonymous,
          message: input.message ?? null,
        })
        .returning();
      return this.submitted(d);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This transaction ID has already been submitted');
      throw error;
    }
  }

  private submitted(d: Donation) {
    return { ...this.view(d), donationId: d.id, accessToken: this.accessToken(d.id) };
  }

  // ---------- donor views ----------

  private view(d: Donation) {
    return {
      id: d.id,
      campaignId: d.campaignId,
      amount: d.amount,
      currency: d.currency,
      method: d.method ?? d.gateway,
      transactionId: d.transactionId ?? d.gatewayPaymentId,
      status: d.status,
      /** Why staff rejected it (shown to the donor). */
      reason: d.status === 'failed' ? (d.reviewNote ?? d.failureReason) : null,
      receiptNo: d.receiptNo,
      anonymous: d.anonymous,
      paidOn: d.paidOn,
      paidAt: d.paidAt,
      createdAt: d.createdAt,
    };
  }

  async status(id: string, user: AuthUser | null, token?: string) {
    const [d] = await this.db.select().from(donations).where(eq(donations.id, id));
    if (!d || !this.canSee(d, user, token)) throw new NotFoundException('Donation not found');
    return this.view(d);
  }

  async myDonations(userId: string) {
    const rows = await this.db
      .select({ d: donations, title: donationCampaigns.title })
      .from(donations)
      .innerJoin(donationCampaigns, eq(donationCampaigns.id, donations.campaignId))
      .where(eq(donations.userId, userId))
      .orderBy(desc(donations.createdAt))
      .limit(200);
    return rows.map((r) => ({ ...this.view(r.d), campaignTitle: r.title }));
  }

  async receipt(id: string, user: AuthUser | null, token: string | undefined, locale: Locale) {
    const [row] = await this.db
      .select({ d: donations, c: donationCampaigns, userName: users.name })
      .from(donations)
      .innerJoin(donationCampaigns, eq(donationCampaigns.id, donations.campaignId))
      .leftJoin(users, eq(users.id, donations.userId))
      .where(eq(donations.id, id));
    if (!row || !this.canSee(row.d, user, token)) throw new NotFoundException('Donation not found');
    if (row.d.status !== 'succeeded' || !row.d.receiptNo || !row.d.paidAt) throw new ConflictException('A receipt is issued once the payment is verified');
    const method = row.d.method ?? row.d.gateway ?? 'other';
    const pdf = await receiptPdf({
      receiptNo: row.d.receiptNo,
      paidAt: row.d.paidAt,
      donor: row.d.donorName ?? row.userName ?? 'Donor',
      campaign: pickText(row.c.title, locale),
      beneficiary: row.c.beneficiary,
      registrationInfo: row.c.registrationInfo,
      amount: `${toMajor(row.d.amount, row.d.currency)} ${row.d.currency}`,
      method: METHOD_NAMES[method] ?? method,
      transactionId: row.d.transactionId ?? row.d.gatewayPaymentId,
      issuer: currentBrand(this.config).app,
    });
    return { pdf, filename: `${row.d.receiptNo}.pdf` };
  }

  private receiptUrl(d: Donation) {
    return withTenantQuery(`${this.config.get('PUBLIC_API_URL', { infer: true }).replace(/\/$/, '')}/donations/${d.id}/receipt?token=${this.accessToken(d.id)}`);
  }

  private async thank(d: Donation) {
    const amount = `${toMajor(d.amount, d.currency)} ${d.currency}`;
    if (d.userId) {
      await this.notifications.notifyUser(d.userId, {
        category: 'donation',
        titleKey: 'community.donation_title',
        bodyKey: 'community.donation_body',
        args: { amount, receipt: d.receiptNo ?? '' },
        data: { type: 'donation', donationId: d.id },
      });
    }
    if (d.donorEmail) {
      const brand = currentBrand(this.config);
      await this.mailer
        .send({ to: d.donorEmail, subject: `${brand.app} donation receipt ${d.receiptNo}`, text: `Thank you for your donation of ${amount}.\nReceipt ${d.receiptNo}: ${this.receiptUrl(d)}\n\n--\n${brand.signature}\n` })
        .catch((e: Error) => this.logger.warn(`Receipt email failed: ${e.message}`));
    }
  }

  private async tellRejected(d: Donation) {
    const amount = `${toMajor(d.amount, d.currency)} ${d.currency}`;
    const args = { amount, trx: d.transactionId ?? '', reason: d.reviewNote ?? '' };
    if (d.userId) {
      await this.notifications.notifyUser(d.userId, {
        category: 'donation',
        titleKey: 'community.donation_rejected_title',
        bodyKey: 'community.donation_rejected_body',
        args,
        data: { type: 'donation', donationId: d.id },
      });
    }
    if (d.donorEmail) {
      const brand = currentBrand(this.config);
      await this.mailer
        .send({
          to: d.donorEmail,
          subject: `${brand.app}: your donation could not be matched`,
          text: `We could not match your donation of ${amount} (transaction ${args.trx}).\n${args.reason}\nPlease check the transaction ID and send it again.\n\n--\n${brand.signature}\n`,
        })
        .catch((e: Error) => this.logger.warn(`Rejection email failed: ${e.message}`));
    }
  }

  // ---------- staff review ----------

  /**
   * The money is in the statement: mark it received and issue the receipt. `amount` is what
   * actually arrived when it differs from what the donor reported.
   */
  async verify(reviewerId: string, id: string, input: { amount?: number; note?: string }) {
    const [row] = await this.db
      .update(donations)
      .set({
        status: 'succeeded',
        ...(input.amount !== undefined && { amount: input.amount }),
        paidAt: new Date(),
        reviewedBy: reviewerId,
        reviewedAt: new Date(),
        reviewNote: input.note ?? null,
        failureReason: null,
        receiptNo: receiptNo(),
      })
      .where(and(eq(donations.id, id), eq(donations.status, 'pending')))
      .returning();
    if (!row) throw new ConflictException('Only a donation waiting for review can be verified');
    await this.thank(row);
    return row;
  }

  /** The transaction isn't in the statement (or doesn't match): the donor is told why and may send it again. */
  async reject(reviewerId: string, id: string, reason: string) {
    const [row] = await this.db
      .update(donations)
      .set({ status: 'failed', reviewedBy: reviewerId, reviewedAt: new Date(), reviewNote: reason, failureReason: 'rejected' })
      .where(and(eq(donations.id, id), eq(donations.status, 'pending')))
      .returning();
    if (!row) throw new ConflictException('Only a donation waiting for review can be rejected');
    await this.tellRejected(row);
    return row;
  }

  /** Staff limited to a division review what was paid into its own account; central staff review everything. */
  async assertDonation(user: Pick<AuthUser, 'scopeRegionId'>, id: string) {
    if (!user.scopeRegionId) return;
    const [d] = await this.db.select({ regionId: donations.regionId }).from(donations).where(eq(donations.id, id));
    if (d?.regionId !== user.scopeRegionId) throw new NotFoundException('Donation not found');
  }

  /**
   * Staff enter a donation they received themselves (cash in hand, a line on the statement): it
   * counts at once and gets a receipt. The donor may be a member, or anyone by name.
   */
  async record(staff: Pick<AuthUser, 'id' | 'scopeRegionId'>, input: RecordDonation) {
    const [c] = await this.db.select().from(donationCampaigns).where(eq(donationCampaigns.id, input.campaignId));
    if (!c || (staff.scopeRegionId && c.regionId && c.regionId !== staff.scopeRegionId)) throw new NotFoundException('Campaign not found');
    if (!c.acceptedCurrencies.includes(input.currency)) throw new BadRequestException(`This campaign takes ${c.acceptedCurrencies.join(', ')}`);
    let donor: { userId: string; fullName: string } | undefined;
    if (input.membershipId) {
      [donor] = await this.db
        .select({ userId: memberships.userId, fullName: memberships.fullName })
        .from(memberships)
        .where(and(eq(memberships.id, input.membershipId), staff.scopeRegionId ? eq(memberships.regionId, staff.scopeRegionId) : undefined));
      if (!donor) throw new NotFoundException('Member not found');
    }
    try {
      const [row] = await this.db
        .insert(donations)
        .values({
          campaignId: c.id,
          userId: donor?.userId ?? null,
          regionId: writeDivision(staff, input.regionId === undefined ? (staff.scopeRegionId ?? c.regionId) : input.regionId),
          recordedBy: staff.id,
          amount: input.amount,
          currency: input.currency,
          method: input.method,
          transactionId: input.transactionId?.trim() || null,
          payerAccount: input.payerAccount?.trim() || null,
          paidOn: input.paidOn,
          donorName: input.donorName ?? donor?.fullName ?? null,
          donorEmail: input.donorEmail?.toLowerCase() ?? null,
          donorPhone: input.donorPhone ?? null,
          anonymous: input.anonymous,
          message: input.message ?? null,
          status: 'succeeded',
          // Reports group by when the money came in, not when it was typed in.
          paidAt: new Date(`${input.paidOn}T12:00:00Z`) < new Date() ? new Date(`${input.paidOn}T12:00:00Z`) : new Date(),
          reviewedBy: staff.id,
          reviewedAt: new Date(),
          receiptNo: receiptNo(),
        })
        .returning();
      await this.thank(row);
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This transaction ID is already recorded');
      if (isForeignKeyViolation(error)) throw new BadRequestException('Unknown division');
      throw error;
    }
  }

  /** The receipt of any received donation, for staff to print or send. */
  async staffReceipt(id: string, locale: Locale) {
    return this.receipt(id, null, this.accessToken(id), locale);
  }

  /** Record money given back to the donor (outside the app). */
  async refund(reviewerId: string, id: string, note?: string) {
    const [row] = await this.db
      .update(donations)
      .set({ status: 'refunded', refundedAt: new Date(), reviewedBy: reviewerId, reviewNote: note ?? null })
      .where(and(eq(donations.id, id), eq(donations.status, 'succeeded')))
      .returning();
    if (!row) throw new ConflictException('Only a received donation can be refunded');
    return row;
  }

  // ---------- admin ----------

  async list(q: { regionId?: string; campaignId?: string; status?: DonationStatus; method?: DonationMethod; from?: Date; to?: Date; q?: string; limit: number; offset: number }) {
    const term = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const rows = await this.db
      .select({ d: donations, campaignTitle: donationCampaigns.title, userName: users.name, userPhone: users.phone })
      .from(donations)
      .innerJoin(donationCampaigns, eq(donationCampaigns.id, donations.campaignId))
      .leftJoin(users, eq(users.id, donations.userId))
      .where(
        and(
          // A division sees what came into its account and what its own members gave elsewhere.
          q.regionId ? or(eq(donations.regionId, q.regionId), memberOf(donations.userId, q.regionId)) : undefined,
          q.campaignId ? eq(donations.campaignId, q.campaignId) : undefined,
          q.status ? eq(donations.status, q.status) : undefined,
          q.method ? eq(donations.method, q.method) : undefined,
          q.from ? gte(donations.createdAt, q.from) : undefined,
          q.to ? lt(donations.createdAt, q.to) : undefined,
          term
            ? or(
                ilike(donations.donorName, term),
                ilike(donations.donorEmail, term),
                ilike(donations.donorPhone, term),
                ilike(donations.receiptNo, term),
                ilike(donations.transactionId, term),
                ilike(donations.payerAccount, term),
              )
            : undefined,
        ),
      )
      // The review queue reads oldest first; everything else newest first.
      .orderBy(q.status === 'pending' ? donations.createdAt : desc(donations.createdAt))
      .limit(q.limit)
      .offset(q.offset);
    return rows.map((r) => ({ ...r.d, campaignTitle: r.campaignTitle, donorName: r.d.donorName ?? r.userName, donorPhone: r.d.donorPhone ?? r.userPhone }));
  }

  /** Received and refunded totals grouped by day, campaign, payment method or currency (always split by currency). */
  async report(q: { regionId?: string; from: Date; to: Date; campaignId?: string; groupBy: 'day' | 'campaign' | 'method' | 'currency' }) {
    const key = {
      day: sql<string>`to_char(date_trunc('day', ${donations.paidAt}), 'YYYY-MM-DD')`,
      campaign: sql<string>`${donations.campaignId}::text`,
      method: sql<string>`coalesce(${donations.method}, ${donations.gateway})`,
      currency: sql<string>`${donations.currency}`,
    }[q.groupBy];
    const rows = await this.db
      .select({
        key,
        currency: donations.currency,
        count: sql<number>`count(*) filter (where ${donations.status} = 'succeeded')`.mapWith(Number),
        amount: sql<number>`coalesce(sum(${donations.amount}) filter (where ${donations.status} = 'succeeded'), 0)`.mapWith(Number),
        refundedCount: sql<number>`count(*) filter (where ${donations.status} = 'refunded')`.mapWith(Number),
        refundedAmount: sql<number>`coalesce(sum(${donations.amount}) filter (where ${donations.status} = 'refunded'), 0)`.mapWith(Number),
      })
      .from(donations)
      .where(
        and(
          inArray(donations.status, ['succeeded', 'refunded']),
          gte(donations.paidAt, q.from),
          lt(donations.paidAt, q.to),
          q.regionId ? eq(donations.regionId, q.regionId) : undefined,
          q.campaignId ? eq(donations.campaignId, q.campaignId) : undefined,
        ),
      )
      .groupBy(key, donations.currency)
      .orderBy(key, donations.currency);
    return { from: q.from, to: q.to, groupBy: q.groupBy, rows };
  }

  reportCsv(r: Awaited<ReturnType<DonationsService['report']>>) {
    const lines = [`${r.groupBy},currency,count,amount,refunded_count,refunded_amount`];
    for (const row of r.rows) lines.push([row.key, row.currency, row.count, toMajor(row.amount, row.currency), row.refundedCount, toMajor(row.refundedAmount, row.currency)].join(','));
    return `${lines.join('\n')}\n`;
  }

  async exportData(userId: string) {
    return { donations: (await this.db.select().from(donations).where(eq(donations.userId, userId))).map((d) => this.view(d)) };
  }
}
