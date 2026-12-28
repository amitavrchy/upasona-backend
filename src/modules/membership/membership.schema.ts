import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, integer, pgSequence, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { regions, users } from '../../db/core.schema.js';

export const MEMBERSHIP_STATUS = ['pending', 'active', 'rejected', 'suspended', 'cancelled'] as const;
/** How a membership began: an application, an admin adding the person, or signing up to the app. */
export const MEMBERSHIP_SOURCES = ['applied', 'admin', 'signup'] as const;
export type MembershipSource = (typeof MEMBERSHIP_SOURCES)[number];
export type MembershipStatus = (typeof MEMBERSHIP_STATUS)[number];
export const DUES_STATUS = ['due', 'paid', 'waived'] as const;
export type DuesStatus = (typeof DUES_STATUS)[number];
export const PAYMENT_STATUS = ['submitted', 'verified', 'rejected'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUS)[number];
/** How a member paid. Mobile wallets and bank carry a transaction id; cash is recorded by an admin. */
export const PAYMENT_METHODS = ['bkash', 'nagad', 'rocket', 'upay', 'bank', 'cash', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * A kind of membership the organisation offers (general, life, patron, student...).
 * Admins name them, set the default monthly dues and whether people may apply for it.
 * Amounts are in minor units (paisa).
 */
export const membershipTiers = table('membership_tiers', {
  id: id(),
  code: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  monthlyFee: bigint({ mode: 'number' }).notNull().default(0),
  currency: text().notNull().default('BDT'),
  /**
   * Everyone of this type pays the type's fee (e.g. general members): changing it changes every
   * member's dues from this month on. Off = the fee is only the starting point, set per member.
   */
  uniformFee: boolean().notNull().default(false),
  openForApplication: boolean().notNull().default(true),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  ...timestamps,
});

/** A position a member holds (president, secretary, treasurer, volunteer, member...), named by admins. */
export const memberRoles = table('member_roles', {
  id: id(),
  code: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  ...timestamps,
});

/** Member numbers come from one sequence, assigned when a membership first becomes active. */
export const memberNoSeq = pgSequence('member_no_seq', { startWith: 1 });
/** Dues receipt numbers, one per verified payment. */
export const memberReceiptSeq = pgSequence('member_receipt_seq', { startWith: 1 });

export const memberships = table(
  'memberships',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    memberNo: text().unique(),
    tierId: uuid()
      .notNull()
      .references(() => membershipTiers.id, { onDelete: 'restrict' }),
    roleId: uuid().references(() => memberRoles.id, { onDelete: 'set null' }),
    /** The division this member belongs to; decides which division's staff see them. Null = not set yet (central only). */
    regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
    status: text().$type<MembershipStatus>().notNull().default('pending'),
    source: text().$type<MembershipSource>().notNull().default('applied'),
    /** This member's monthly dues (minor units); starts from the tier's fee and admins may change it. */
    monthlyFee: bigint({ mode: 'number' }).notNull().default(0),
    currency: text().notNull().default('BDT'),
    fullName: text().notNull(),
    phone: text(),
    address: text(),
    /** What the applicant wrote. */
    note: text(),
    /** Only admins see this. */
    adminNote: text(),
    statusReason: text(),
    /** First month dues are owed for, 'YYYY-MM'. */
    duesStartPeriod: text(),
    appliedAt: timestamp({ withTimezone: true }),
    approvedAt: timestamp({ withTimezone: true }),
    approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    endedAt: timestamp({ withTimezone: true }),
    lastReminderAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.status), index().on(t.tierId), index().on(t.roleId), index().on(t.regionId, t.status)],
);

/** Labels staff put on members (new, volunteer, donor…) to filter the list by. Shared by all divisions. */
export const memberTags = table(
  'member_tags',
  {
    id: id(),
    name: text().notNull(),
    color: text().notNull().default('slate'),
    ...timestamps,
  },
  (t) => [uniqueIndex('member_tags_name_unique').on(sql`lower(${t.name})`)],
);

export const memberTagLinks = table(
  'member_tag_links',
  {
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    tagId: uuid()
      .notNull()
      .references(() => memberTags.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.tagId] }), index().on(t.tagId)],
);

/** What staff noted about a member over time; only staff see it. */
export const memberRemarks = table(
  'member_remarks',
  {
    id: id(),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    body: text().notNull(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index().on(t.membershipId, t.createdAt)],
);

export const COMMITTEE_STATUS = ['draft', 'active', 'ended'] as const;
export type CommitteeStatus = (typeof COMMITTEE_STATUS)[number];

/** A committee's term (usually one year), central or of one division. Renewing starts the next term from the last. */
export const committees = table(
  'committees',
  {
    id: id(),
    /** Null = the central committee. */
    regionId: uuid().references(() => regions.id, { onDelete: 'restrict' }),
    name: localized().notNull(),
    startsOn: date({ mode: 'string' }).notNull(),
    endsOn: date({ mode: 'string' }).notNull(),
    status: text().$type<CommitteeStatus>().notNull().default('draft'),
    /** The term this one was renewed from. */
    previousId: uuid(),
    note: text(),
    ...timestamps,
  },
  (t) => [
    index().on(t.regionId, t.startsOn),
    uniqueIndex('committees_one_active').on(sql`coalesce(${t.regionId}::text, 'central')`).where(sql`${t.status} = 'active'`),
  ],
);

/** Who holds which position in a term. The name and position are kept as text so past terms stay readable. */
export const committeeMembers = table(
  'committee_members',
  {
    id: id(),
    committeeId: uuid()
      .notNull()
      .references(() => committees.id, { onDelete: 'cascade' }),
    membershipId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
    roleId: uuid().references(() => memberRoles.id, { onDelete: 'set null' }),
    fullName: text().notNull(),
    roleName: localized().notNull(),
    sortOrder: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [unique().on(t.committeeId, t.membershipId), index().on(t.membershipId)],
);

export const memberPayments = table(
  'member_payments',
  {
    id: id(),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    amount: bigint({ mode: 'number' }).notNull(),
    currency: text().notNull(),
    method: text().$type<PaymentMethod>().notNull(),
    transactionId: text(),
    /** Payer's wallet / account number, as the member typed it (helps matching a statement). */
    payerAccount: text(),
    paidOn: date({ mode: 'string' }).notNull(),
    /** Months this payment covers, 'YYYY-MM'. */
    periods: text().array().notNull(),
    status: text().$type<PaymentStatus>().notNull().default('submitted'),
    note: text(),
    reviewNote: text(),
    reviewedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp({ withTimezone: true }),
    /** Set when an admin recorded the payment (e.g. cash) instead of the member. */
    recordedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    receiptNo: text().unique(),
    ...timestamps,
  },
  (t) => [
    index().on(t.membershipId, t.createdAt),
    index().on(t.status, t.createdAt),
    // One live claim per wallet transaction: a rejected one may be corrected and sent again.
    uniqueIndex('member_payments_trx_unique')
      .on(t.method, sql`lower(${t.transactionId})`)
      .where(sql`${t.transactionId} is not null and ${t.status} <> 'rejected'`),
  ],
);

/** One row per member per month owed. */
export const memberDues = table(
  'member_dues',
  {
    id: id(),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    period: text().notNull(),
    amount: bigint({ mode: 'number' }).notNull(),
    currency: text().notNull(),
    status: text().$type<DuesStatus>().notNull().default('due'),
    paymentId: uuid().references(() => memberPayments.id, { onDelete: 'set null' }),
    paidAt: timestamp({ withTimezone: true }),
    waivedReason: text(),
    ...timestamps,
  },
  (t) => [unique().on(t.membershipId, t.period), index().on(t.status, t.period)],
);
