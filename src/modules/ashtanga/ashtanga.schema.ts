import { boolean, date, index, integer, pgEnum, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { id, localized, table } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const ASHTANGA_LIMBS = ['yama', 'niyama', 'asana', 'pranayama', 'pratyahara', 'dharana', 'dhyana', 'samadhi'] as const;
export const ashtangaLimb = pgEnum('ashtanga_limb', ASHTANGA_LIMBS);
export type AshtangaLimb = (typeof ASHTANGA_LIMBS)[number];
/** How each limb is practised in the app. */
export const LIMB_PRACTICE: Record<AshtangaLimb, 'checklist' | 'duration' | 'auto' | 'timer' | 'reflection'> = {
  yama: 'checklist',
  niyama: 'checklist',
  asana: 'duration',
  pranayama: 'auto',
  pratyahara: 'timer',
  dharana: 'timer',
  dhyana: 'timer',
  samadhi: 'reflection',
};

/** Explanation of each of the eight limbs (admin-edited). */
export const ashtangaLimbs = table('ashtanga_limbs', {
  id: id(),
  limb: ashtangaLimb().notNull().unique(),
  name: localized().notNull(),
  sanskrit: text(),
  summary: localized(),
  description: localized().notNull(),
  imageKey: text(),
  sortOrder: integer().notNull().default(0),
  ...contentColumns(),
});

/** Checklist items for Yama and Niyama (ahimsa, satya… shaucha, santosha…). */
export const ashtangaItems = table(
  'ashtanga_items',
  {
    id: id(),
    limb: ashtangaLimb().notNull(),
    key: text().notNull(),
    name: localized().notNull(),
    description: localized(),
    sortOrder: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [uniqueIndex('ashtanga_items_limb_key').on(t.limb, t.key)],
);

/** Reflection prompts (Samadhi reflection, Dhyana and journal prompts). */
export const ashtangaPrompts = table('ashtanga_prompts', {
  id: id(),
  limb: ashtangaLimb().notNull().default('samadhi'),
  text: localized().notNull(),
  ...contentColumns(),
});

/** The user's practice for one day. Pranayama is not stored: it comes from pranayam sessions. */
export const ashtangaDays = table(
  'ashtanga_days',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    yama: text().array().notNull().default(sql`'{}'::text[]`),
    niyama: text().array().notNull().default(sql`'{}'::text[]`),
    asanaMinutes: integer().notNull().default(0),
    pratyaharaSeconds: integer().notNull().default(0),
    dharanaSeconds: integer().notNull().default(0),
    dhyanaSeconds: integer().notNull().default(0),
    samadhiReflected: boolean().notNull().default(false),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('ashtanga_days_user_date').on(t.userId, t.date), index().on(t.userId, t.updatedAt)],
);

/** Private journal. Title and body are encrypted with the user's data key; staff can't read them. */
export const journalEntries = table(
  'journal_entries',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    limb: ashtangaLimb(),
    promptId: uuid().references(() => ashtangaPrompts.id, { onDelete: 'set null' }),
    titleEncrypted: text(),
    bodyEncrypted: text().notNull(),
    mood: text(),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.userId, t.date), index().on(t.userId, t.updatedAt)],
);
