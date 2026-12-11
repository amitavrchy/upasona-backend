import { sql } from 'drizzle-orm';
import { boolean, doublePrecision, index, jsonb, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps, tradition } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';
import type { LocalizedText } from '../../common/localized.js';

/** A daily arati (or darshan) time; `days` 0–6 (Sunday = 0), empty = every day. */
export type AratiTime = { label: LocalizedText; time: string; days?: number[] };

/** A temple in the finder: map position, arati times and contact details. */
export const temples = table(
  'temples',
  {
    id: id(),
    slug: text().notNull().unique(),
    name: localized().notNull(),
    description: localized(),
    tradition: tradition().notNull().default('general'),
    address: text().notNull(),
    city: text(),
    /** ISO 3166-1 alpha-2. */
    country: text().notNull(),
    regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
    latitude: doublePrecision().notNull(),
    longitude: doublePrecision().notNull(),
    aratiTimes: jsonb().$type<AratiTime[]>().notNull().default([]),
    openingHours: localized(),
    phone: text(),
    email: text(),
    website: text(),
    coverKey: text(),
    photoKeys: text().array().notNull().default(sql`'{}'::text[]`),
    /** Checked by a moderator (in person, by phone or from an official source). */
    verified: boolean().notNull().default(false),
    verifiedAt: timestamp({ withTimezone: true }),
    submittedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...contentColumns(),
  },
  (t) => [
    index('temples_geo_idx').using('gist', sql`ll_to_earth(${t.latitude}, ${t.longitude})`),
    index().on(t.country, t.city),
  ],
);

export const SUBMISSION_STATUS = ['pending', 'approved', 'rejected'] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUS)[number];

/** A user's proposed new temple, or a correction to an existing one, awaiting review. */
export const templeSubmissions = table(
  'temple_submissions',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text().$type<'new' | 'correction'>().notNull(),
    /** For corrections, and the created temple once a new one is approved. */
    templeId: uuid().references(() => temples.id, { onDelete: 'set null' }),
    data: jsonb().$type<Record<string, unknown>>().notNull(),
    note: text(),
    status: text().$type<SubmissionStatus>().notNull().default('pending'),
    reviewNote: text(),
    reviewedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.status, t.createdAt), index().on(t.userId)],
);

/** Saved temples. */
export const templeFavorites = table(
  'temple_favorites',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    templeId: uuid()
      .notNull()
      .references(() => temples.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.templeId] })],
);
