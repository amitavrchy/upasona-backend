import { sql } from 'drizzle-orm';
import { date, index, integer, jsonb, pgEnum, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../../common/localized.js';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const quizDifficulty = pgEnum('quiz_difficulty', ['easy', 'medium', 'hard']);

export const quizCategories = table('quiz_categories', {
  id: id(),
  slug: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  sortOrder: integer().notNull().default(0),
  ...timestamps,
});

/** The question bank. */
export const quizQuestions = table(
  'quiz_questions',
  {
    id: id(),
    categoryId: uuid().references(() => quizCategories.id, { onDelete: 'set null' }),
    difficulty: quizDifficulty().notNull().default('easy'),
    type: text().$type<'mcq' | 'true_false'>().notNull().default('mcq'),
    question: localized().notNull(),
    options: jsonb().$type<LocalizedText[]>().notNull(),
    correctIndex: integer().notNull(),
    explanation: localized(),
    ...contentColumns(),
  },
  (t) => [index().on(t.status, t.categoryId, t.difficulty)],
);

/** Daily (one per date) or topic quizzes: fixed questions or a sample from the bank. */
export const quizzes = table('quizzes', {
  id: id(),
  slug: text().notNull().unique(),
  kind: text().$type<'daily' | 'topic'>().notNull().default('topic'),
  title: localized().notNull(),
  description: localized(),
  categoryId: uuid().references(() => quizCategories.id, { onDelete: 'set null' }),
  difficulty: quizDifficulty(),
  questionIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
  questionCount: integer().notNull().default(10),
  scheduledDate: date({ mode: 'string' }).unique(),
  timeLimitSeconds: integer(),
  xpPerCorrect: integer().notNull().default(2),
  ...contentColumns(),
});

export const quizAttempts = table(
  'quiz_attempts',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    quizId: uuid()
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    questionIds: uuid().array().notNull(),
    answers: jsonb().$type<{ questionId: string; choice: number | null }[]>(),
    correct: integer(),
    total: integer().notNull(),
    xp: integer().notNull().default(0),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.userId, t.quizId), index().on(t.quizId, t.completedAt)],
);
