import { boolean, date, doublePrecision, index, integer, jsonb, pgEnum, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../../common/localized.js';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const exerciseType = pgEnum('sanskrit_exercise_type', ['matching', 'fill_blank', 'mcq', 'pronunciation', 'flashcard']);
export type ExerciseType = (typeof exerciseType.enumValues)[number];

export type LessonBlock =
  | { type: 'text'; body: LocalizedText }
  | { type: 'video' | 'audio' | 'image'; key: string; caption?: LocalizedText }
  | { type: 'example'; devanagari: string; transliteration?: string; meaning: LocalizedText };

export type ExerciseData =
  | { pairs: { left: string; right: string }[] }
  | { text: string; answers: string[][] }
  | { options: LocalizedText[]; correct: number }
  | { text: string; transliteration?: string; audioKey?: string; passScore?: number }
  | { front: string; back: LocalizedText; audioKey?: string };

/** The language a course teaches: the learning module carries Sanskrit and Hindi courses. */
export const COURSE_SUBJECTS = ['sanskrit', 'hindi'] as const;
export type CourseSubject = (typeof COURSE_SUBJECTS)[number];

export const sanskritCourses = table('sanskrit_courses', {
  id: id(),
  slug: text().notNull().unique(),
  subject: text().$type<CourseSubject>().notNull().default('sanskrit'),
  title: localized().notNull(),
  description: localized(),
  level: integer().notNull().default(1),
  coverKey: text(),
  sortOrder: integer().notNull().default(0),
  ...contentColumns(),
});

export const sanskritUnits = table(
  'sanskrit_units',
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => sanskritCourses.id, { onDelete: 'cascade' }),
    title: localized().notNull(),
    position: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index().on(t.courseId, t.position)],
);

export const sanskritLessons = table(
  'sanskrit_lessons',
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => sanskritCourses.id, { onDelete: 'cascade' }),
    unitId: uuid()
      .notNull()
      .references(() => sanskritUnits.id, { onDelete: 'cascade' }),
    title: localized().notNull(),
    position: integer().notNull().default(0),
    /** Video/audio/text/image/example blocks. */
    blocks: jsonb().$type<LessonBlock[]>().notNull().default([]),
    xp: integer().notNull().default(10),
    ...contentColumns(),
  },
  (t) => [index().on(t.unitId, t.position), index().on(t.courseId)],
);

/** Level test; passing a certificate test issues a PDF certificate. */
export const sanskritTests = table('sanskrit_tests', {
  id: id(),
  courseId: uuid().references(() => sanskritCourses.id, { onDelete: 'cascade' }),
  level: integer().notNull().default(1),
  title: localized().notNull(),
  passingScore: integer().notNull().default(70),
  certificate: boolean().notNull().default(false),
  timeLimitSeconds: integer(),
  xp: integer().notNull().default(50),
  ...contentColumns(),
});

/** An exercise in a lesson or a test. Answers live in `data` and never reach learners. */
export const sanskritExercises = table(
  'sanskrit_exercises',
  {
    id: id(),
    lessonId: uuid().references(() => sanskritLessons.id, { onDelete: 'cascade' }),
    testId: uuid().references(() => sanskritTests.id, { onDelete: 'cascade' }),
    position: integer().notNull().default(0),
    type: exerciseType().notNull(),
    prompt: localized().notNull(),
    data: jsonb().$type<ExerciseData>().notNull(),
    explanation: localized(),
    xp: integer().notNull().default(5),
    ...timestamps,
  },
  (t) => [index().on(t.lessonId, t.position), index().on(t.testId, t.position)],
);

/** Vocabulary: word of the day and SRS flashcards. */
export const sanskritWords = table('sanskrit_words', {
  id: id(),
  devanagari: text().notNull(),
  transliteration: text().notNull(),
  meaning: localized().notNull(),
  partOfSpeech: text(),
  example: text(),
  audioKey: text(),
  scheduledDate: date({ mode: 'string' }).unique(),
  ...contentColumns(),
});

export const sanskritLessonProgress = table(
  'sanskrit_lesson_progress',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lessonId: uuid()
      .notNull()
      .references(() => sanskritLessons.id, { onDelete: 'cascade' }),
    score: integer().notNull().default(0),
    completedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.lessonId] })],
);

export const sanskritAttempts = table(
  'sanskrit_attempts',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    exerciseId: uuid()
      .notNull()
      .references(() => sanskritExercises.id, { onDelete: 'cascade' }),
    correct: boolean().notNull(),
    score: integer().notNull(),
    answer: jsonb().$type<unknown>(),
    /** Pronunciation recording in the user's own storage area. */
    recordingKey: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId, t.exerciseId)],
);

export const sanskritTestAttempts = table(
  'sanskrit_test_attempts',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    testId: uuid()
      .notNull()
      .references(() => sanskritTests.id, { onDelete: 'cascade' }),
    score: integer().notNull(),
    passed: boolean().notNull(),
    answers: jsonb().$type<unknown>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId, t.testId)],
);

export const sanskritCertificates = table('sanskrit_certificates', {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  testId: uuid()
    .notNull()
    .references(() => sanskritTests.id, { onDelete: 'cascade' }),
  code: text().notNull().unique(),
  recipientName: text().notNull(),
  title: text().notNull(),
  score: integer().notNull(),
  pdfKey: text().notNull(),
  issuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/** Spaced-repetition state per card (SM-2). cardId is 'word:<id>' or 'ex:<id>'. */
export const sanskritSrs = table(
  'sanskrit_srs',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cardId: text().notNull(),
    ease: doublePrecision().notNull().default(2.5),
    intervalDays: integer().notNull().default(0),
    reps: integer().notNull().default(0),
    reviews: integer().notNull().default(0),
    dueOn: date({ mode: 'string' }).notNull(),
    lastReviewedAt: timestamp({ withTimezone: true }),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.cardId] }), index().on(t.userId, t.dueOn), index().on(t.userId, t.updatedAt)],
);
