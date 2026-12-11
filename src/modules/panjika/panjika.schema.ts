import { sql } from 'drizzle-orm';
import { boolean, date, index, jsonb, primaryKey, smallint, text, time, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps, tradition } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';
import type { SpecialDay } from '../../common/vedic/names.js';
import type { Span } from './panjika.astro.js';

/**
 * One date of the panjika for a region. `computed` rows come from astronomy-engine and are
 * recomputed freely; `verified` rows were entered or corrected by an admin and are never overwritten.
 */
export const panjikaDays = table(
  'panjika_days',
  {
    regionId: uuid()
      .notNull()
      .references(() => regions.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    sunrise: timestamp({ withTimezone: true }),
    sunset: timestamp({ withTimezone: true }),
    moonrise: timestamp({ withTimezone: true }),
    moonset: timestamp({ withTimezone: true }),
    tithi: smallint().notNull(),
    tithiEndsAt: timestamp({ withTimezone: true }),
    tithis: jsonb().$type<Span[]>().notNull().default([]),
    nakshatra: smallint().notNull(),
    nakshatraEndsAt: timestamp({ withTimezone: true }),
    nakshatras: jsonb().$type<Span[]>().notNull().default([]),
    rahuKaalStart: timestamp({ withTimezone: true }),
    rahuKaalEnd: timestamp({ withTimezone: true }),
    special: text().$type<SpecialDay>().array().notNull().default(sql`'{}'::text[]`),
    source: text().$type<'computed' | 'verified'>().notNull().default('computed'),
    note: localized(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.regionId, t.date] })],
);

export const FESTIVAL_KINDS = ['festival', 'jayanti', 'observance'] as const;

/** A festival (name and a short description only: dates, never puja procedures). */
export const festivals = table('festivals', {
  id: id(),
  slug: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  kind: text().$type<(typeof FESTIVAL_KINDS)[number]>().notNull().default('festival'),
  tradition: tradition().notNull().default('general'),
  imageKey: text(),
  ...contentColumns(),
});

/** When a festival falls, per region (null region = everywhere). */
export const festivalDates = table(
  'festival_dates',
  {
    id: id(),
    festivalId: uuid()
      .notNull()
      .references(() => festivals.id, { onDelete: 'cascade' }),
    regionId: uuid().references(() => regions.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    endDate: date({ mode: 'string' }),
    note: localized(),
    ...timestamps,
  },
  (t) => [unique().on(t.festivalId, t.regionId, t.date).nullsNotDistinct(), index().on(t.date)],
);

/** Which panjika days a user wants reminders for. */
export const panjikaUserSettings = table('panjika_user_settings', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  festivals: text().$type<'all' | 'subscribed' | 'none'>().notNull().default('subscribed'),
  ekadashi: boolean().notNull().default(false),
  purnima: boolean().notNull().default(false),
  amavasya: boolean().notNull().default(false),
  daysBefore: smallint().notNull().default(0),
  reminderTime: time().notNull().default('07:00'),
  clientUpdatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
});

export const festivalSubscriptions = table(
  'festival_subscriptions',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    festivalId: uuid()
      .notNull()
      .references(() => festivals.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.festivalId] })],
);
