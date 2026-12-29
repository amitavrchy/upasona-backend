import { bigint, date, index, text, uuid } from 'drizzle-orm/pg-core';
import { id, table, timestamps } from '../../db/columns.js';
import { regions, users } from '../../db/core.schema.js';
import { donationCampaigns } from '../donations/donations.schema.js';
import { communityEvents } from '../events/events.schema.js';

export const FUND_KINDS = ['income', 'expense'] as const;
export type FundKind = (typeof FUND_KINDS)[number];
/**
 * Money that comes in outside the app. Dues, donations and programme contributions are not entered
 * here: the accounts already count them from where they are verified.
 */
export const INCOME_CATEGORIES = ['opening_balance', 'collection', 'grant', 'sale', 'interest', 'other_income'] as const;
export const EXPENSE_CATEGORIES = ['rent', 'utilities', 'salary', 'honorarium', 'food', 'decoration', 'sound', 'transport', 'printing', 'relief', 'equipment', 'maintenance', 'bank_charge', 'other_expense'] as const;
export type FundCategory = (typeof INCOME_CATEGORIES)[number] | (typeof EXPENSE_CATEGORIES)[number];

/** One line of the organisation's cash book. Amounts are positive, in minor units. */
export const fundEntries = table(
  'fund_entries',
  {
    id: id(),
    kind: text().$type<FundKind>().notNull(),
    category: text().$type<FundCategory>().notNull(),
    /** The division whose account it is; null = central. */
    regionId: uuid().references(() => regions.id, { onDelete: 'restrict' }),
    amount: bigint({ mode: 'number' }).notNull(),
    currency: text().notNull().default('BDT'),
    occurredOn: date({ mode: 'string' }).notNull(),
    description: text().notNull(),
    /** Who was paid, or who paid. */
    party: text(),
    method: text(),
    /** Voucher, bill or transaction number. */
    reference: text(),
    /** The programme this belongs to. */
    eventId: uuid().references(() => communityEvents.id, { onDelete: 'restrict' }),
    /** The charity campaign whose money was spent. */
    campaignId: uuid().references(() => donationCampaigns.id, { onDelete: 'restrict' }),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index().on(t.occurredOn), index().on(t.regionId, t.occurredOn), index().on(t.eventId), index().on(t.campaignId)],
);
