import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, integer, jsonb, pgSequence, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';
import { communityEvents } from '../events/events.schema.js';
import { temples } from '../temples/temples.schema.js';

/** Online gateways donations once went through; kept only to read old rows. */
export const GATEWAYS = ['bkash', 'sslcommerz', 'stripe', 'razorpay'] as const;
export type GatewayName = (typeof GATEWAYS)[number];
/**
 * How a donor paid: they send money to one of the organisation's accounts (mobile wallet or bank)
 * and give the transaction ID; staff check it against the statement. No payment gateway.
 */
export const DONATION_METHODS = ['bkash', 'nagad', 'rocket', 'upay', 'bank', 'other'] as const;
/** Staff may also enter cash they were handed. */
export const RECORDED_METHODS = [...DONATION_METHODS, 'cash'] as const;
export type DonationMethod = (typeof RECORDED_METHODS)[number];
/** pending = sent in, waiting for staff; succeeded = verified; failed = rejected by staff. */
export const DONATION_STATUS = ['pending', 'succeeded', 'failed', 'cancelled', 'refunded'] as const;
export type DonationStatus = (typeof DONATION_STATUS)[number];

/** A fundraising campaign (temple renovation, annadan, relief). Amounts are in minor units. */
export const donationCampaigns = table('donation_campaigns', {
  id: id(),
  slug: text().notNull().unique(),
  title: localized().notNull(),
  description: localized(),
  templeId: uuid().references(() => temples.id, { onDelete: 'set null' }),
  /** A division's own campaign; null = the whole organisation. */
  regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
  /** The programme this campaign raises money for: its donations count in that programme's accounts. */
  eventId: uuid().references(() => communityEvents.id, { onDelete: 'set null' }),
  /** Who receives the money, and their registration (shown on receipts). */
  beneficiary: text().notNull(),
  registrationInfo: text(),
  currency: text().notNull().default('BDT'),
  acceptedCurrencies: text().array().notNull().default(sql`'{BDT}'::text[]`),
  goalAmount: bigint({ mode: 'number' }),
  presetAmounts: integer().array().notNull().default(sql`'{}'::integer[]`),
  startsAt: timestamp({ withTimezone: true }),
  endsAt: timestamp({ withTimezone: true }),
  coverKey: text(),
  ...contentColumns(),
});

/** Receipt numbers come from one sequence, so they are unique and gap-free per success. */
export const donationReceiptSeq = pgSequence('donation_receipt_seq', { startWith: 1 });

export const donations = table(
  'donations',
  {
    id: id(),
    campaignId: uuid()
      .notNull()
      .references(() => donationCampaigns.id, { onDelete: 'restrict' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** Whose account the money went into: the campaign's division, or the one that collected it. Null = central. */
    regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
    /** Set when staff entered it (cash, a statement line) instead of the donor. */
    recordedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    amount: bigint({ mode: 'number' }).notNull(),
    currency: text().notNull(),
    method: text().$type<DonationMethod>(),
    /** The wallet / bank transaction ID the donor gave. */
    transactionId: text(),
    /** The donor's wallet or account number, as they typed it (helps matching a statement). */
    payerAccount: text(),
    paidOn: date({ mode: 'string' }),
    reviewedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp({ withTimezone: true }),
    /** Staff note on verifying, or the reason it was rejected. */
    reviewNote: text(),
    /** Old gateway donations only. */
    gateway: text().$type<GatewayName>(),
    status: text().$type<DonationStatus>().notNull().default('pending'),
    /** Checkout session / order / payment id at the gateway. */
    gatewayRef: text(),
    /** The captured payment (Stripe payment intent, Razorpay payment, bKash trxID, SSLCommerz bank tran id). */
    gatewayPaymentId: text(),
    checkoutUrl: text(),
    idempotencyKey: text(),
    receiptNo: text().unique(),
    donorName: text(),
    donorEmail: text(),
    donorPhone: text(),
    anonymous: boolean().notNull().default(false),
    message: text(),
    failureReason: text(),
    paidAt: timestamp({ withTimezone: true }),
    refundedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique().on(t.gateway, t.gatewayRef),
    unique().on(t.userId, t.idempotencyKey),
    index().on(t.campaignId, t.status),
    index().on(t.userId, t.createdAt),
    index().on(t.status, t.createdAt),
    index().on(t.regionId, t.paidAt),
    // One live claim per transaction: a rejected one may be corrected and sent again.
    uniqueIndex('donations_trx_unique')
      .on(t.method, sql`lower(${t.transactionId})`)
      .where(sql`${t.transactionId} is not null and ${t.status} <> 'failed'`),
  ],
);

/** Old gateway events (webhooks), kept for the record: every verified gateway event once (webhook retries and duplicate callbacks are no-ops). */
export const donationEvents = table(
  'donation_events',
  {
    id: id(),
    gateway: text().$type<GatewayName>().notNull(),
    eventId: text().notNull(),
    donationId: uuid().references(() => donations.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    outcome: text().notNull(),
    payload: jsonb().$type<unknown>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.gateway, t.eventId), index().on(t.donationId)],
);

/** Who an appeal goes to: every user, active members, or members of some membership types. */
export const APPEAL_AUDIENCE = ['all', 'members', 'tiers'] as const;
export type AppealAudience = (typeof APPEAL_AUDIENCE)[number];
export const APPEAL_STATUS = ['draft', 'scheduled', 'sending', 'sent', 'cancelled'] as const;
export type AppealStatus = (typeof APPEAL_STATUS)[number];

/**
 * A request for donations with its context (why, for what, by when), sent as a push
 * notification and shown in the app. It may point at a campaign people can give to online.
 */
export const donationAppeals = table(
  'donation_appeals',
  {
    id: id(),
    campaignId: uuid().references(() => donationCampaigns.id, { onDelete: 'set null' }),
    title: localized().notNull(),
    /** The context: why the money is needed and what it will do. */
    message: localized().notNull(),
    audience: text().$type<AppealAudience>().notNull().default('members'),
    tierIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** A suggested amount in minor units (shown, never enforced). */
    suggestedAmount: bigint({ mode: 'number' }),
    currency: text().notNull().default('BDT'),
    /** Last day to give, if there is one. */
    deadline: timestamp({ withTimezone: true }),
    status: text().$type<AppealStatus>().notNull().default('draft'),
    scheduledAt: timestamp({ withTimezone: true }),
    sentAt: timestamp({ withTimezone: true }),
    recipients: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index().on(t.status, t.scheduledAt), index().on(t.sentAt)],
);
