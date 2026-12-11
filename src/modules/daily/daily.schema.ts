import { boolean, date, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';

/** Daily mantra: Sanskrit, transliteration, meaning and audio. A date pins it; no date = pool. */
export const dailyMantras = table('daily_mantras', {
  id: id(),
  sanskrit: text().notNull(),
  transliteration: localized(),
  meaning: localized().notNull(),
  audioKey: text(),
  scheduledDate: date({ mode: 'string' }).unique(),
  ...contentColumns(),
});

export const MOTIVATION_KINDS = ['quote', 'thought', 'teaching'] as const;
export const motivationalItems = table('motivational_items', {
  id: id(),
  kind: text().$type<(typeof MOTIVATION_KINDS)[number]>().notNull().default('quote'),
  body: localized().notNull(),
  author: text(),
  imageKey: text(),
  scheduledDate: date({ mode: 'string' }).unique(),
  ...contentColumns(),
});

/** What shows on each date (pinned by admin or auto-filled from the pool). */
export const dailyAssignments = table(
  'daily_assignments',
  {
    date: date({ mode: 'string' }).notNull(),
    kind: text().$type<'mantra' | 'motivation'>().notNull(),
    itemId: uuid().notNull(),
    auto: boolean().notNull().default(true),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.date, t.kind] })],
);
