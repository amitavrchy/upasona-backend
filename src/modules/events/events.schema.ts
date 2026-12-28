import { bigint, boolean, date, doublePrecision, foreignKey, index, integer, jsonb, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../../common/localized.js';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';
import { temples } from '../temples/temples.schema.js';

/**
 * sadhay: the regular (often weekly) gathering of a division, announced to everyone in it.
 * onusthan: a programme with a timeline, poster, updates, invitations and contributions (chada).
 */
export const EVENT_KINDS = ['sadhay', 'onusthan', 'satsang', 'kirtan', 'festival', 'class', 'seva', 'retreat', 'other'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const RECURRENCE = ['none', 'weekly', 'monthly'] as const;
export type Recurrence = (typeof RECURRENCE)[number];

/** One step of a programme: a time (local HH:MM, optional date for multi-day ones) and what happens. */
export type TimelineItem = { date?: string | null; time: string; title: LocalizedText; description?: LocalizedText | null };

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
    /** The poster or cover image. */
    coverKey: text(),
    /** weekly = every 7 days from startsAt; monthly = the same day of each month (months without it are skipped). Until recurrenceUntil, if set. */
    recurrence: text().$type<Recurrence>().notNull().default('none'),
    recurrenceUntil: date({ mode: 'string' }),
    timeline: jsonb().$type<TimelineItem[]>().notNull().default([]),
    /** Only invited people see it (otherwise it is listed like any event). */
    inviteOnly: boolean().notNull().default(false),
    /** What each invitee is asked to contribute (minor units); null = no contribution. */
    contributionAmount: bigint({ mode: 'number' }),
    /** What the programme is planned to cost (minor units), for its accounts. */
    budgetAmount: bigint({ mode: 'number' }),
    currency: text().notNull().default('BDT'),
    contributionNote: localized(),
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

/** News posted on an event page (onusthan updates); invitees and RSVPs get a push. */
export const eventUpdates = table(
  'event_updates',
  {
    id: id(),
    eventId: uuid()
      .notNull()
      .references(() => communityEvents.id, { onDelete: 'cascade' }),
    body: localized().notNull(),
    imageKey: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index().on(t.eventId, t.createdAt)],
);

export const INVITE_STATUS = ['invited', 'accepted', 'declined'] as const;
export type InviteStatus = (typeof INVITE_STATUS)[number];
/** none: nothing sent yet; submitted: the invitee reported a payment; confirmed by an admin; rejected; waived. */
export const CONTRIBUTION_STATUS = ['none', 'submitted', 'confirmed', 'rejected', 'waived'] as const;
export type ContributionStatus = (typeof CONTRIBUTION_STATUS)[number];

/** A person invited to an event, and their contribution (chada) toward it. */
export const eventInvites = table(
  'event_invites',
  {
    eventId: uuid()
      .notNull()
      .references(() => communityEvents.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text().$type<InviteStatus>().notNull().default('invited'),
    invitedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** This person's share (minor units); null = none asked. */
    contributionAmount: bigint({ mode: 'number' }),
    contributionStatus: text().$type<ContributionStatus>().notNull().default('none'),
    paidAmount: bigint({ mode: 'number' }),
    method: text(),
    transactionId: text(),
    payerAccount: text(),
    paidOn: date({ mode: 'string' }),
    submittedAt: timestamp({ withTimezone: true }),
    reviewedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewNote: text(),
    respondedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index().on(t.userId), index().on(t.eventId, t.contributionStatus)],
);

/** One meeting of an event whose attendance was taken (a weekly sadhay has one per week). */
export const eventSessions = table(
  'event_sessions',
  {
    eventId: uuid()
      .notNull()
      .references(() => communityEvents.id, { onDelete: 'cascade' }),
    /** The local date of the meeting, in the event's time zone. */
    date: date({ mode: 'string' }).notNull(),
    /** People who came without being members. */
    guests: integer().notNull().default(0),
    note: text(),
    takenBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.eventId, t.date] }), index().on(t.date)],
);

/** Who actually came to a meeting (an RSVP only says who meant to). */
export const eventAttendance = table(
  'event_attendance',
  {
    eventId: uuid().notNull(),
    date: date({ mode: 'string' }).notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    markedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.date, t.userId] }),
    index().on(t.userId, t.date),
    foreignKey({ columns: [t.eventId, t.date], foreignColumns: [eventSessions.eventId, eventSessions.date] }).onDelete('cascade'),
  ],
);
