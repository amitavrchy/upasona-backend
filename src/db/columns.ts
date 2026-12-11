import { sql } from 'drizzle-orm';
import { jsonb, pgEnum, snakeCase, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../common/localized.js';

export const contentStatus = pgEnum('content_status', ['draft', 'review', 'approved', 'published', 'archived']);
export type ContentStatus = (typeof contentStatus.enumValues)[number];

export const tradition = pgEnum('tradition', [
  'general',
  'vaishnava',
  'shaiva',
  'shakta',
  'smarta',
  'advaita',
  'dvaita',
  'vishishtadvaita',
  'other',
]);
export type Tradition = (typeof tradition.enumValues)[number];

export const id = () => uuid().primaryKey().default(sql`gen_random_uuid()`);

export const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const localized = () => jsonb().$type<LocalizedText>();


/** All tables use snake_case column names derived from the camelCase keys. */
export const table = snakeCase.table;
