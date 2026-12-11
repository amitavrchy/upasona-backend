import { doublePrecision, index, integer, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';
import { temples } from '../temples/temples.schema.js';

export const EVENT_KINDS = ['satsang', 'kirtan', 'festival', 'class', 'seva', 'retreat', 'other'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** A community event (satsang, kirtan, class, seva) with RSVPs; no puja procedures. */
export const communityEvents = table(
  'community_events',
  {
    id: id(),
    slug: text().notNull().unique(),
    title: localized().notNull(),
    description: localized(),
    kind: text().$type<EventKind>().notNull().default('satsang'),
    templeId: uuid().references(() => temples.id, { onDelete: 'set null' }),
    regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
    organizer: text(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    timezone: text().notNull().default('Asia/Dhaka'),
    venue: text(),
    address: text(),
    latitude: doublePrecision(),
    longitude: doublePrecision(),
    onlineUrl: text(),
    /** Seats including guests; null = unlimited. */
    capacity: integer(),
    coverKey: text(),
    cancelledAt: timestamp({ withTimezone: true }),
    cancelReason: text(),
    ...contentColumns(),
  },
  (t) => [index().on(t.startsAt), index().on(t.templeId)],
);

export const RSVP_STATUS = ['going', 'interested', 'not_going', 'waitlist'] as const;
export type RsvpStatus = (typeof RSVP_STATUS)[number];

export const eventRsvps = table(
  'event_rsvps',
  {
    eventId: uuid()
      .notNull()
      .references(() => communityEvents.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text().$type<RsvpStatus>().notNull(),
    guests: smallint().notNull().default(0),
    /** Minutes before the start to remind; null = no reminder. */
    reminderMinutes: integer().default(120),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index().on(t.userId), index().on(t.eventId, t.status, t.createdAt)],
);
