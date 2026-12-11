import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';
import type { Locale, LocalizedText } from '../../common/localized.js';

export type StoryPage = { text: LocalizedText; imageKey?: string | null };
export type StoryQuestion = { prompt: LocalizedText; options: LocalizedText[]; correctIndex: number };

/** An illustrated children's story with narration, a moral and a short quiz. */
export const kidsStories = table(
  'kids_stories',
  {
    id: id(),
    slug: text().notNull().unique(),
    title: localized().notNull(),
    summary: localized(),
    pages: jsonb().$type<StoryPage[]>().notNull(),
    coverKey: text(),
    /** Narration audio per language. */
    audio: jsonb().$type<Partial<Record<Locale, string>>>().notNull().default({}),
    moral: localized().notNull(),
    quiz: jsonb().$type<StoryQuestion[]>().notNull().default([]),
    ageMin: smallint().notNull().default(3),
    ageMax: smallint().notNull().default(12),
    readingMinutes: smallint(),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    sortOrder: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [index().on(t.ageMin, t.ageMax)],
);

export const kidsProgress = table(
  'kids_progress',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    storyId: uuid()
      .notNull()
      .references(() => kidsStories.id, { onDelete: 'cascade' }),
    lastPage: smallint().notNull().default(0),
    completed: boolean().notNull().default(false),
    quizScore: smallint(),
    quizTotal: smallint(),
    completedAt: timestamp({ withTimezone: true }),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.storyId] }), index().on(t.userId, t.updatedAt)],
);

/** Kids mode settings, guarded by the parental gate (PIN hashed with scrypt). */
export const kidsSettings = table('kids_settings', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  pinHash: text(),
  childAge: smallint(),
  dailyLimitMinutes: smallint(),
  failedAttempts: smallint().notNull().default(0),
  lockedUntil: timestamp({ withTimezone: true }),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
