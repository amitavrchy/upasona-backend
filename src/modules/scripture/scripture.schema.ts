import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, pgEnum, primaryKey, text, time, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../../common/localized.js';
import { id, localized, table, timestamps, tradition } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const scriptureKind = pgEnum('scripture_kind', ['gita', 'upanishad']);
export type WordMeaning = { word: string; meaning: LocalizedText };

/** Bhagavad Gita and each Upanishad. */
export const scriptureTexts = table('scripture_texts', {
  id: id(),
  slug: text().notNull().unique(),
  kind: scriptureKind().notNull(),
  title: localized().notNull(),
  description: localized(),
  tradition: tradition().notNull().default('general'),
  coverKey: text(),
  sortOrder: integer().notNull().default(0),
  ...contentColumns(),
});

export const scriptureChapters = table(
  'scripture_chapters',
  {
    id: id(),
    textId: uuid()
      .notNull()
      .references(() => scriptureTexts.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    title: localized().notNull(),
    summary: localized(),
    ...timestamps,
  },
  (t) => [uniqueIndex('scripture_chapters_text_number').on(t.textId, t.number)],
);

/** One verse: Devanagari, transliterations, word meanings, translations and audio. */
export const scriptureVerses = table(
  'scripture_verses',
  {
    id: id(),
    textId: uuid()
      .notNull()
      .references(() => scriptureTexts.id, { onDelete: 'cascade' }),
    chapterId: uuid()
      .notNull()
      .references(() => scriptureChapters.id, { onDelete: 'cascade' }),
    chapter: integer().notNull(),
    number: integer().notNull(),
    /** Global reading order inside the text (chapter * 1000 + verse). */
    sortKey: integer().notNull(),
    devanagari: text().notNull(),
    /** bn / hi / en (IAST) transliteration. */
    transliteration: localized(),
    wordMeanings: jsonb().$type<WordMeaning[]>().notNull().default([]),
    translation: localized().notNull(),
    audioKey: text(),
    ...contentColumns(),
  },
  (t) => [uniqueIndex('scripture_verses_text_ref').on(t.textId, t.chapter, t.number), index().on(t.textId, t.sortKey), index().on(t.status)],
);

/** A commentary on a verse, always with its author and source. */
export const scriptureCommentaries = table(
  'scripture_commentaries',
  {
    id: id(),
    verseId: uuid()
      .notNull()
      .references(() => scriptureVerses.id, { onDelete: 'cascade' }),
    author: text().notNull(),
    tradition: tradition().notNull().default('general'),
    body: localized().notNull(),
    ...contentColumns(),
  },
  (t) => [index().on(t.verseId)],
);

/** 30/90/365-day plans per text, or custom multi-text plans. */
export const readingPlans = table('reading_plans', {
  id: id(),
  slug: text().notNull().unique(),
  /** Null for a custom plan that spans several texts. */
  textId: uuid().references(() => scriptureTexts.id, { onDelete: 'cascade' }),
  title: localized().notNull(),
  description: localized(),
  days: integer().notNull(),
  isCustom: boolean().notNull().default(false),
  ...contentColumns(),
});

/** What to read on each day of a plan: a verse range in one text. */
export const readingPlanDays = table(
  'reading_plan_days',
  {
    id: id(),
    planId: uuid()
      .notNull()
      .references(() => readingPlans.id, { onDelete: 'cascade' }),
    day: integer().notNull(),
    textId: uuid()
      .notNull()
      .references(() => scriptureTexts.id, { onDelete: 'cascade' }),
    fromSortKey: integer().notNull(),
    toSortKey: integer().notNull(),
    title: localized(),
  },
  (t) => [index().on(t.planId, t.day)],
);

/** A user following a plan: pause/resume and catch-up shift the schedule, not the content. */
export const planEnrollments = table(
  'plan_enrollments',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planId: uuid()
      .notNull()
      .references(() => readingPlans.id, { onDelete: 'cascade' }),
    startedOn: date({ mode: 'string' }).notNull(),
    status: text().$type<'active' | 'paused' | 'completed'>().notNull().default('active'),
    pausedOn: date({ mode: 'string' }),
    /** Days spent paused (or shifted by catch-up); the plan's current day ignores them. */
    offsetDays: integer().notNull().default(0),
    completedDays: integer().array().notNull().default(sql`'{}'::int[]`),
    reminderTime: time(),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.userId, t.updatedAt), uniqueIndex('plan_enrollments_user_plan').on(t.userId, t.planId)],
);

export const verseBookmarks = table(
  'verse_bookmarks',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    verseId: uuid()
      .notNull()
      .references(() => scriptureVerses.id, { onDelete: 'cascade' }),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('verse_bookmarks_user_verse').on(t.userId, t.verseId), index().on(t.userId, t.updatedAt)],
);

/** Private notes on verses (encrypted). */
export const verseNotes = table(
  'verse_notes',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    verseId: uuid()
      .notNull()
      .references(() => scriptureVerses.id, { onDelete: 'cascade' }),
    bodyEncrypted: text().notNull(),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('verse_notes_user_verse').on(t.userId, t.verseId), index().on(t.userId, t.updatedAt)],
);

/** Verses the user has read (progress per text). */
export const verseReads = table(
  'verse_reads',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    verseId: uuid()
      .notNull()
      .references(() => scriptureVerses.id, { onDelete: 'cascade' }),
    textId: uuid()
      .notNull()
      .references(() => scriptureTexts.id, { onDelete: 'cascade' }),
    readAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.verseId] }), index().on(t.userId, t.textId), index().on(t.userId, t.readAt)],
);
