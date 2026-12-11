import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgSequence, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';
import { temples } from '../temples/temples.schema.js';

export const GATEWAYS = ['bkash', 'sslcommerz', 'stripe', 'razorpay'] as const;
export type GatewayName = (typeof GATEWAYS)[number];
export const DONATION_STATUS = ['pending', 'succeeded', 'failed', 'cancelled', 'refunded'] as const;
export type DonationStatus = (typeof DONATION_STATUS)[number];

/** A fundraising campaign (temple renovation, annadan, relief). Amounts are in minor units. */
export const donationCampaigns = table('donation_campaigns', {
  id: id(),
  slug: text().notNull().unique(),
  title: localized().notNull(),
  description: localized(),
  templeId: uuid().references(() => temples.id, { onDelete: 'set null' }),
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
    amount: bigint({ mode: 'number' }).notNull(),
    currency: text().notNull(),
    gateway: text().$type<GatewayName>().notNull(),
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
  ],
);

/** Every verified gateway event once (webhook retries and duplicate callbacks are no-ops). */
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
