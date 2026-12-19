import { sql } from 'drizzle-orm';
import { boolean, date, doublePrecision, index, integer, jsonb, real, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps, tradition } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';
import type { LocalizedText } from '../../common/localized.js';

/** A service a pandit offers (names only; the app carries no puja procedures). */
export type PanditService = { key: string; name: LocalizedText; durationMinutes: number; fee?: number | null; currency?: string | null; online?: boolean };
/** Weekly hours in the pandit's timezone; day 0 = Sunday. */
export type WeeklyHours = { day: number; start: string; end: string };

export const pandits = table(
  'pandits',
  {
    id: id(),
    slug: text().notNull().unique(),
    name: localized().notNull(),
    bio: localized(),
    photoKey: text(),
    /** The pandit's own app account, so they can accept or decline requests. */
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    tradition: tradition().notNull().default('general'),
    languages: text().array().notNull().default(sql`'{}'::text[]`),
    services: jsonb().$type<PanditService[]>().notNull().default([]),
    city: text(),
    /** Where they serve, in words (areas, thanas), shown with the city. */
    serviceArea: text(),
    /** What the host should arrange or know before booking (items, space, timing, dakshina). */
    requirements: localized(),
    /** Dates they are away, on top of the weekly hours (YYYY-MM-DD). */
    unavailableDates: text().array().notNull().default(sql`'{}'::text[]`),
    country: text().notNull(),
    regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
    latitude: doublePrecision(),
    longitude: doublePrecision(),
    serviceRadiusKm: integer().notNull().default(25),
    timezone: text().notNull().default('Asia/Dhaka'),
    weeklyHours: jsonb().$type<WeeklyHours[]>().notNull().default([]),
    acceptingBookings: boolean().notNull().default(true),
    /** Shared with a user only after their booking is accepted. */
    phone: text(),
    email: text(),
    verified: boolean().notNull().default(false),
    ratingAvg: real().notNull().default(0),
    ratingCount: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [uniqueIndex('pandits_user_unique').on(t.userId), index().on(t.country, t.city)],
);

export const BOOKING_STATUS = ['requested', 'accepted', 'declined', 'cancelled', 'completed', 'expired'] as const;
export type BookingStatus = (typeof BOOKING_STATUS)[number];

export const panditBookings = table(
  'pandit_bookings',
  {
    id: id(),
    panditId: uuid()
      .notNull()
      .references(() => pandits.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    serviceKey: text().notNull(),
    serviceName: localized().notNull(),
    date: date({ mode: 'string' }).notNull(),
    startTime: text().notNull(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    mode: text().$type<'in_person' | 'online'>().notNull().default('in_person'),
    address: text(),
    notes: text(),
    contactPhone: text(),
    status: text().$type<BookingStatus>().notNull().default('requested'),
    declineReason: text(),
    cancelledBy: text().$type<'user' | 'pandit' | 'admin'>(),
    respondedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.panditId, t.startsAt), index().on(t.userId, t.createdAt), index().on(t.status, t.startsAt)],
);

export const panditReviews = table(
  'pandit_reviews',
  {
    id: id(),
    bookingId: uuid()
      .notNull()
      .unique()
      .references(() => panditBookings.id, { onDelete: 'cascade' }),
    panditId: uuid()
      .notNull()
      .references(() => pandits.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rating: smallint().notNull(),
    comment: text(),
    status: text().$type<'visible' | 'pending' | 'hidden'>().notNull().default('visible'),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.panditId, t.createdAt)],
);
