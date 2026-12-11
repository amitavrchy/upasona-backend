import { z } from 'zod';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { tradition } from '../../db/columns.js';
import { contentMeta, hhmm } from '../upasona/upasona.schemas.js';

const slug = z.string().regex(/^[a-z0-9-]{2,80}$/);

export const textSchema = z.object({
  slug,
  kind: z.enum(['gita', 'upanishad']),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  tradition: z.enum(tradition.enumValues).default('general'),
  coverKey: z.string().max(300).nullable().optional(),
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});

export const chapterSchema = z.object({
  textId: z.uuid(),
  number: z.number().int().min(1).max(500),
  title: localizedText,
  summary: optionalLocalizedText.nullable().optional(),
});

export const wordMeaning = z.object({ word: z.string().min(1).max(200), meaning: optionalLocalizedText });

export const verseSchema = z.object({
  textId: z.uuid(),
  chapterId: z.uuid(),
  chapter: z.number().int().min(1).max(500),
  number: z.number().int().min(1).max(999),
  devanagari: z.string().min(1).max(5000),
  transliteration: optionalLocalizedText.nullable().optional(),
  wordMeanings: z.array(wordMeaning).max(200).default([]),
  translation: localizedText,
  audioKey: z.string().max(300).nullable().optional(),
  ...contentMeta,
});

export const commentarySchema = z.object({
  verseId: z.uuid(),
  author: z.string().trim().min(1).max(200),
  tradition: z.enum(tradition.enumValues).default('general'),
  body: localizedText,
  ...contentMeta,
  // A commentary must name its source.
  sourceId: z.uuid(),
});

export const planSchema = z.object({
  slug,
  textId: z.uuid().nullable().optional(),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  days: z.number().int().min(1).max(730),
  isCustom: z.boolean().default(false),
  ...contentMeta,
});

export const generatePlanSchema = z.object({
  /** Texts to cover in order (defaults to the plan's own text). */
  textIds: z.array(z.uuid()).min(1).max(20).optional(),
});

export const customPlanDaysSchema = z.object({
  days: z
    .array(
      z.object({
        day: z.number().int().min(1),
        textId: z.uuid(),
        fromRef: z.string().regex(/^\d+\.\d+$/),
        toRef: z.string().regex(/^\d+\.\d+$/),
        title: optionalLocalizedText.nullable().optional(),
      }),
    )
    .min(1)
    .max(2000),
});

/** CSV/JSON verse import for one text. CSV uses dotted headers (translation.bn, transliteration.hi…). */
export const verseImportSchema = z.object({
  textId: z.uuid(),
  format: z.enum(['json', 'csv']),
  data: z.union([z.string().max(20_000_000), z.array(z.record(z.string(), z.unknown())).max(5000)]),
  dryRun: z.boolean().default(false),
  publish: z.boolean().default(false),
  license: z.string().trim().min(1).max(200),
  sourceId: z.uuid().nullable().optional(),
});

export const verseImportRow = z.object({
  chapter: z.coerce.number().int().min(1),
  verse: z.coerce.number().int().min(1),
  chapter_title: optionalLocalizedText.optional(),
  devanagari: z.string().min(1),
  transliteration: optionalLocalizedText.optional(),
  translation: localizedText,
  word_meanings: z.array(wordMeaning).optional(),
  audio_key: z.string().optional(),
  commentary: z
    .object({ author: z.string().min(1), body: localizedText, source: z.string().optional(), tradition: z.enum(tradition.enumValues).optional() })
    .optional(),
});

export const enrollSchema = z.object({
  id: z.uuid().optional(),
  planId: z.uuid(),
  startOn: isoDate.optional(),
  reminderTime: hhmm.nullable().optional(),
});
export const enrollmentPatch = z.object({ reminderTime: hhmm.nullable() });
export const catchUpSchema = z.object({
  /** shift: move the schedule so today is the first unread day; combine: read missed days now. */
  strategy: z.enum(['shift', 'combine']),
});
export const noteSchema = z.object({ body: z.string().min(1).max(10_000), clientUpdatedAt: z.coerce.date().optional() });
export const searchQuery = z.object({ q: z.string().trim().min(2).max(100), textId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) });
