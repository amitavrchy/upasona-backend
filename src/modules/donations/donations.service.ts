import { currentTenant, withTenantQuery } from '../../common/tenancy/tenant-context.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Mailer } from '@nestjs/mail';
import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import type { Env } from '../../config/env.js';
import { pickText, type Locale } from '../../common/localized.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { MediaService } from '../media/media.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { AuthUser } from '../users/user.types.js';
import {
  BkashGateway,
  InvalidSignatureError,
  RazorpayGateway,
  SslCommerzGateway,
  StripeGateway,
  toMajor,
  type GatewayEvent,
  type PaymentGateway,
  type WebhookRequest,
} from './donations.gateways.js';
import { receiptPdf } from './donations.receipt.js';
import { donationCampaigns, donationEvents, donationReceiptSeq, donations, type DonationStatus, type GatewayName } from './donations.schema.js';

type Donation = typeof donations.$inferSelect;
type Campaign = typeof donationCampaigns.$inferSelect;

/** Preferred order of gateways per currency (local wallets first). */
const PREFERENCE: GatewayName[] = ['bkash', 'sslcommerz', 'razorpay', 'stripe'];
/** Smallest donation per currency, in minor units. */
const MINIMUM: Record<string, number> = { BDT: 1000, INR: 1000, JPY: 100 };

export interface CreateDonation {
  campaignId: string;
  amount: number;
  currency: string;
  gateway: GatewayName;
  donorName?: string;
  donorEmail?: string;
  donorPhone?: string;
  anonymous: boolean;
  message?: string;
}

@Injectable()
export class DonationsService implements OnModuleInit {
  private readonly logger = new Logger(DonationsService.name);
  readonly gateways = new Map<GatewayName, PaymentGateway>();

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly mailer: Mailer,
    private readonly scheduler: SchedulerService,
  ) {
    const get = <K extends keyof Env>(k: K) => config.get(k, { infer: true });
    const mock = get('PAYMENT_MOCK_BASE_URL');
    if (mock && get('NODE_ENV') === 'production') throw new Error('PAYMENT_MOCK_BASE_URL must not be set in production');
    const live = get('PAYMENT_MODE') === 'live';
    const base = (name: string, real: string) => (mock ? `${mock.replace(/\/$/, '')}/${name}` : real);
    this.add(new StripeGateway(get('STRIPE_SECRET_KEY'), get('STRIPE_WEBHOOK_SECRET'), base('stripe', 'https://api.stripe.com')));
    this.add(new RazorpayGateway(get('RAZORPAY_KEY_ID'), get('RAZORPAY_KEY_SECRET'), get('RAZORPAY_WEBHOOK_SECRET'), base('razorpay', 'https://api.razorpay.com')));
    this.add(new SslCommerzGateway(get('SSLCOMMERZ_STORE_ID'), get('SSLCOMMERZ_STORE_PASSWORD'), base('sslcommerz', live ? 'https://securepay.sslcommerz.com' : 'https://sandbox.sslcommerz.com')));
    this.add(
      new BkashGateway(
        { appKey: get('BKASH_APP_KEY'), appSecret: get('BKASH_APP_SECRET'), username: get('BKASH_USERNAME'), password: get('BKASH_PASSWORD') },
        base('bkash', live ? 'https://tokenized.pay.bka.sh/v1.2.0-beta' : 'https://tokenized.sandbox.bka.sh/v1.2.0-beta'),
      ),
    );
  }

  private add(g: PaymentGateway) {
    this.gateways.set(g.name, g);
  }

  onModuleInit() {
    this.scheduler.register({ name: 'donations.reconcile', pattern: '*/15 * * * *', handler: () => this.reconcilePending() });
  }

  private gateway(name: GatewayName) {
    const g = this.gateways.get(name);
    if (!g?.configured) throw new ServiceUnavailableException(`${name} is not configured`);
    return g;
  }

  /** Configured gateways that take this currency, preferred first. */
  available(currency?: string) {
    return PREFERENCE.map((n) => this.gateways.get(n)!)
      .filter((g) => g.configured && (!currency || g.currencies.includes(currency)))
      .map((g) => ({ name: g.name, currencies: g.currencies, flow: g.name === 'razorpay' ? 'sdk' : 'redirect' }));
  }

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
      gateways: [...new Set(c.acceptedCurrencies.flatMap((cur) => this.available(cur).map((g) => g.name)))],
    };
  }

  async campaigns(templeId?: string) {
    const rows = await this.db.select().from(donationCampaigns).where(and(this.active(), templeId ? eq(donationCampaigns.templeId, templeId) : undefined)).orderBy(desc(donationCampaigns.publishedAt));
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

  async create(user: AuthUser | null, input: CreateDonation, locale: Locale, idempotencyKey?: string) {
    if (user && idempotencyKey) {
      const [prior] = await this.db.select().from(donations).where(and(eq(donations.userId, user.id), eq(donations.idempotencyKey, idempotencyKey)));
      if (prior) return this.checkoutResponse(prior, null);
    }
    const c = await this.campaignRow(input.campaignId, true);
    if (!c.acceptedCurrencies.includes(input.currency)) throw new BadRequestException(`This campaign takes ${c.acceptedCurrencies.join(', ')}`);
    if (input.amount < (MINIMUM[input.currency] ?? 100)) throw new BadRequestException('Amount is below the minimum');
    const g = this.gateway(input.gateway);
    if (!g.currencies.includes(input.currency)) throw new BadRequestException(`${g.name} does not take ${input.currency}`);
    if (!user && (!input.donorName || !(input.donorEmail || input.donorPhone))) throw new BadRequestException('Name and email or phone are required');

    const [d] = await this.db
      .insert(donations)
      .values({
        campaignId: c.id,
        userId: user?.id ?? null,
        amount: input.amount,
        currency: input.currency,
        gateway: g.name,
        idempotencyKey: user ? (idempotencyKey ?? null) : null,
        donorName: input.donorName ?? null,
        donorEmail: input.donorEmail?.toLowerCase() ?? user?.email ?? null,
        donorPhone: input.donorPhone ?? null,
        anonymous: input.anonymous,
        message: input.message ?? null,
      })
      .returning();
    const api = this.config.get('PUBLIC_API_URL', { infer: true }).replace(/\/$/, '');
    try {
      const checkout = await g.createCheckout({
        donationId: d.id,
        amount: d.amount,
        currency: d.currency,
        description: `${pickText(c.title, locale)} · ${currentTenant().tenant?.branding.appName ?? 'Upasona'}`,
        donor: { name: d.donorName, email: d.donorEmail, phone: d.donorPhone },
        returnUrl: withTenantQuery(`${api}/donations/return/${g.name}/${d.id}`),
        cancelUrl: withTenantQuery(`${api}/donations/return/${g.name}/${d.id}?status=cancel`),
        notifyUrl: withTenantQuery(`${api}/donations/webhooks/${g.name}`),
      });
      const [updated] = await this.db.update(donations).set({ gatewayRef: checkout.gatewayRef, checkoutUrl: checkout.redirectUrl }).where(eq(donations.id, d.id)).returning();
      return this.checkoutResponse(updated, checkout.clientData ?? null);
    } catch (error) {
      await this.db.update(donations).set({ status: 'failed', failureReason: 'checkout_failed' }).where(eq(donations.id, d.id));
      this.logger.error(`Checkout with ${g.name} failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException('The payment gateway is not responding; please try again');
    }
  }

  private checkoutResponse(d: Donation, clientData: Record<string, unknown> | null) {
    return { donationId: d.id, status: d.status, gateway: d.gateway, redirectUrl: d.checkoutUrl, clientData, accessToken: this.accessToken(d.id) };
  }

  // ---------- gateway events ----------

  private async find(gateway: GatewayName, ev: GatewayEvent) {
    const conds: SQL[] = [];
    if (ev.donationId && /^[0-9a-f-]{36}$/i.test(ev.donationId)) conds.push(eq(donations.id, ev.donationId));
    if (ev.gatewayRef) conds.push(eq(donations.gatewayRef, ev.gatewayRef));
    if (ev.paymentId) conds.push(eq(donations.gatewayPaymentId, ev.paymentId));
    if (!conds.length) return undefined;
    const [d] = await this.db.select().from(donations).where(and(eq(donations.gateway, gateway), or(...conds)));
    return d;
  }

  /**
   * Apply a verified gateway event once. Success is accepted even after a local cancel
   * (money was taken); amounts must match; refunds only follow a success.
   */
  async apply(gateway: GatewayName, ev: GatewayEvent): Promise<Donation | undefined> {
    const d = await this.find(gateway, ev);
    if (!d) {
      this.logger.warn(`${gateway} event ${ev.eventId} matches no donation`);
      return undefined;
    }
    if (ev.status === 'pending') return d;
    const [logged] = await this.db
      .insert(donationEvents)
      .values({ gateway, eventId: ev.eventId, donationId: d.id, type: ev.type, outcome: ev.status, payload: ev.raw as never })
      .onConflictDoNothing()
      .returning({ id: donationEvents.id });
    if (!logged) return d; // already applied

    const from: Record<Exclude<GatewayEvent['status'], 'pending'>, DonationStatus[]> = {
      succeeded: ['pending', 'failed', 'cancelled'],
      failed: ['pending'],
      cancelled: ['pending'],
      refunded: ['succeeded'],
    };
    if (!from[ev.status].includes(d.status)) return d;

    if (ev.status === 'succeeded') {
      if ((ev.amount !== undefined && ev.amount !== d.amount) || (ev.currency && ev.currency !== d.currency)) {
        this.logger.error(`Donation ${d.id}: paid ${ev.amount} ${ev.currency}, expected ${d.amount} ${d.currency}`);
        const [row] = await this.db.update(donations).set({ status: 'failed', failureReason: 'amount_mismatch' }).where(eq(donations.id, d.id)).returning();
        return row;
      }
      const [row] = await this.db
        .update(donations)
        .set({
          status: 'succeeded',
          paidAt: new Date(),
          gatewayPaymentId: ev.paymentId ?? d.gatewayPaymentId,
          failureReason: null,
          receiptNo: sql`'UPS-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('${sql.raw(donationReceiptSeq.seqName ?? 'donation_receipt_seq')}')::text, 6, '0')`,
        })
        .where(and(eq(donations.id, d.id), inArray(donations.status, from.succeeded)))
        .returning();
      if (row) await this.thank(row);
      return row ?? d;
    }
    const [row] = await this.db
      .update(donations)
      .set(ev.status === 'refunded' ? { status: 'refunded', refundedAt: new Date() } : { status: ev.status, failureReason: ev.type })
      .where(and(eq(donations.id, d.id), inArray(donations.status, from[ev.status])))
      .returning();
    return row ?? d;
  }

  async webhook(gateway: GatewayName, req: WebhookRequest) {
    const g = this.gateway(gateway);
    if (!g.handleWebhook) throw new NotFoundException();
    try {
      const ev = await g.handleWebhook(req);
      if (ev) await this.apply(gateway, ev);
      return { received: true };
    } catch (error) {
      if (error instanceof InvalidSignatureError) throw new ForbiddenException('Invalid signature');
      throw error;
    }
  }

  /** The donor comes back from the gateway: confirm with it, then send them to the app's result page. */
  async returnFrom(gateway: GatewayName, id: string, params: Record<string, string>) {
    const [d] = await this.db.select().from(donations).where(and(eq(donations.id, id), eq(donations.gateway, gateway)));
    const target = new URL(this.config.get('PAYMENT_RETURN_URL', { infer: true }));
    target.searchParams.set('donation', id);
    if (!d) return target.toString();
    let current: Donation | undefined = d;
    try {
      const g = this.gateway(gateway);
      if (params.status === 'cancel' && gateway !== 'bkash') {
        current = await this.apply(gateway, { eventId: `ret:${d.id}:cancel`, type: 'return', status: 'cancelled', donationId: d.id, gatewayRef: d.gatewayRef ?? undefined, raw: null });
      } else if (g.handleReturn) {
        const ev = await g.handleReturn(params, d);
        if (ev) current = await this.apply(gateway, { ...ev, donationId: d.id });
      } else if (g.query) {
        const ev = await g.query(d);
        if (ev) current = await this.apply(gateway, { ...ev, donationId: d.id });
      }
    } catch (error) {
      this.logger.warn(`Return from ${gateway} for ${id}: ${(error as Error).message}`);
    }
    target.searchParams.set('status', current?.status ?? d.status);
    target.searchParams.set('token', this.accessToken(id));
    return target.toString();
  }

  /** Razorpay: the client SDK hands back the payment and its signature. */
  async verifyRazorpay(id: string, user: AuthUser | null, token: string | undefined, body: Record<string, string>) {
    const [d] = await this.db.select().from(donations).where(and(eq(donations.id, id), eq(donations.gateway, 'razorpay')));
    if (!d || !this.canSee(d, user, token)) throw new NotFoundException('Donation not found');
    try {
      const ev = await this.gateway('razorpay').handleReturn!(body, d);
      const row = ev ? await this.apply('razorpay', { ...ev, donationId: d.id }) : d;
      return this.view(row ?? d);
    } catch (error) {
      if (error instanceof InvalidSignatureError) throw new BadRequestException('Payment could not be verified');
      throw error;
    }
  }

  // ---------- donor views ----------

  private view(d: Donation) {
    return {
      id: d.id,
      campaignId: d.campaignId,
      amount: d.amount,
      currency: d.currency,
      gateway: d.gateway,
      status: d.status,
      receiptNo: d.receiptNo,
      anonymous: d.anonymous,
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
    if (row.d.status !== 'succeeded' || !row.d.receiptNo || !row.d.paidAt) throw new ConflictException('A receipt is issued once the payment succeeds');
    const pdf = await receiptPdf({
      receiptNo: row.d.receiptNo,
      paidAt: row.d.paidAt,
      donor: row.d.donorName ?? row.userName ?? 'Donor',
      campaign: pickText(row.c.title, locale),
      beneficiary: row.c.beneficiary,
      registrationInfo: row.c.registrationInfo,
      amount: `${toMajor(row.d.amount, row.d.currency)} ${row.d.currency}`,
      gateway: row.d.gateway,
      transactionId: row.d.gatewayPaymentId,
    });
    return { pdf, filename: `${row.d.receiptNo}.pdf` };
  }

  private async thank(d: Donation) {
    const amount = `${toMajor(d.amount, d.currency)} ${d.currency}`;
    const receiptUrl = withTenantQuery(`${this.config.get('PUBLIC_API_URL', { infer: true }).replace(/\/$/, '')}/donations/${d.id}/receipt?token=${this.accessToken(d.id)}`);
    if (d.userId) {
      await this.notifications.notifyUser(d.userId, { category: 'donation', titleKey: 'community.donation_title', bodyKey: 'community.donation_body', args: { amount, receipt: d.receiptNo ?? '' }, data: { type: 'donation', donationId: d.id } });
    }
    if (d.donorEmail) {
      await this.mailer
        .send({ to: d.donorEmail, subject: `Upasona donation receipt ${d.receiptNo}`, text: `Thank you for your donation of ${amount}.\nReceipt ${d.receiptNo}: ${receiptUrl}\n` })
        .catch((e: Error) => this.logger.warn(`Receipt email failed: ${e.message}`));
    }
  }

  // ---------- admin ----------

  async list(q: { campaignId?: string; status?: DonationStatus; gateway?: GatewayName; from?: Date; to?: Date; q?: string; limit: number; offset: number }) {
    const term = q.q ? `%${q.q.replace(/[%_]/g, '\\$&')}%` : null;
    return this.db
      .select()
      .from(donations)
      .where(
        and(
          q.campaignId ? eq(donations.campaignId, q.campaignId) : undefined,
          q.status ? eq(donations.status, q.status) : undefined,
          q.gateway ? eq(donations.gateway, q.gateway) : undefined,
          q.from ? gte(donations.createdAt, q.from) : undefined,
          q.to ? lt(donations.createdAt, q.to) : undefined,
          term ? or(ilike(donations.donorName, term), ilike(donations.donorEmail, term), ilike(donations.receiptNo, term), ilike(donations.gatewayPaymentId, term)) : undefined,
        ),
      )
      .orderBy(desc(donations.createdAt))
      .limit(q.limit)
      .offset(q.offset);
  }

  /** Succeeded and refunded totals grouped by day, campaign, gateway or currency (always split by currency). */
  async report(q: { from: Date; to: Date; campaignId?: string; groupBy: 'day' | 'campaign' | 'gateway' | 'currency' }) {
    const key = {
      day: sql<string>`to_char(date_trunc('day', ${donations.paidAt}), 'YYYY-MM-DD')`,
      campaign: sql<string>`${donations.campaignId}::text`,
      gateway: sql<string>`${donations.gateway}`,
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
      .where(and(inArray(donations.status, ['succeeded', 'refunded']), gte(donations.paidAt, q.from), lt(donations.paidAt, q.to), q.campaignId ? eq(donations.campaignId, q.campaignId) : undefined))
      .groupBy(key, donations.currency)
      .orderBy(key, donations.currency);
    return { from: q.from, to: q.to, groupBy: q.groupBy, rows };
  }

  reportCsv(r: Awaited<ReturnType<DonationsService['report']>>) {
    const lines = [`${r.groupBy},currency,count,amount,refunded_count,refunded_amount`];
    for (const row of r.rows) lines.push([row.key, row.currency, row.count, toMajor(row.amount, row.currency), row.refundedCount, toMajor(row.refundedAmount, row.currency)].join(','));
    return `${lines.join('\n')}\n`;
  }

  /** Refund through the gateway where it supports it; otherwise record a refund made in its panel. */
  async refund(id: string, manual: boolean) {
    const [d] = await this.db.select().from(donations).where(eq(donations.id, id));
    if (!d) throw new NotFoundException('Donation not found');
    if (d.status !== 'succeeded') throw new ConflictException(`Donation is ${d.status}`);
    const g = this.gateways.get(d.gateway);
    let refundId = 'manual';
    if (!manual) {
      if (!g?.refund) throw new BadRequestException(`${d.gateway} refunds are made in its merchant panel; record it with manual: true`);
      refundId = (await this.gateway(d.gateway).refund!(d)).refundId;
    }
    return this.apply(d.gateway, { eventId: `refund:${refundId}:${d.id}`, type: manual ? 'manual_refund' : 'refund', status: 'refunded', donationId: d.id, raw: { refundId } });
  }

  async reconcile(id: string) {
    const [d] = await this.db.select().from(donations).where(eq(donations.id, id));
    if (!d) throw new NotFoundException('Donation not found');
    const g = this.gateway(d.gateway);
    const ev = g.query ? await g.query(d) : null;
    return (ev ? await this.apply(d.gateway, { ...ev, donationId: d.id }) : d) ?? d;
  }

  /** Pending payments older than 15 minutes are checked with the gateway; after 24 hours they are cancelled. */
  async reconcilePending() {
    const stale = await this.db
      .select()
      .from(donations)
      .where(and(eq(donations.status, 'pending'), lt(donations.createdAt, sql`now() - interval '15 minutes'`), gte(donations.createdAt, sql`now() - interval '3 days'`)))
      .limit(200);
    let checked = 0;
    for (const d of stale) {
      const g = this.gateways.get(d.gateway);
      try {
        if (g?.configured && g.query && d.gatewayRef) {
          const ev = await g.query(d);
          if (ev) await this.apply(d.gateway, { ...ev, donationId: d.id });
          checked++;
        }
      } catch (error) {
        this.logger.warn(`Reconcile ${d.id}: ${(error as Error).message}`);
      }
    }
    const expired = await this.db
      .update(donations)
      .set({ status: 'cancelled', failureReason: 'abandoned' })
      .where(and(eq(donations.status, 'pending'), lt(donations.createdAt, sql`now() - interval '24 hours'`)))
      .returning({ id: donations.id });
    return { checked, expired: expired.length };
  }

  async exportData(userId: string) {
    return { donations: (await this.db.select().from(donations).where(eq(donations.userId, userId))).map((d) => this.view(d)) };
  }
}
