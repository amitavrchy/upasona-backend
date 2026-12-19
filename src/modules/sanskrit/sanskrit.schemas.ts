import { COURSE_SUBJECTS } from './sanskrit.schema.js';
import { z } from 'zod';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { exerciseType } from './sanskrit.schema.js';

const key = z.string().min(1).max(300);

export const lessonBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), body: localizedText }),
  z.object({ type: z.enum(['video', 'audio', 'image']), key, caption: optionalLocalizedText.optional() }),
  z.object({ type: z.literal('example'), devanagari: z.string().min(1), transliteration: z.string().optional(), meaning: localizedText }),
]);

export const DATA_SCHEMAS = {
  matching: z.object({ pairs: z.array(z.object({ left: z.string().min(1), right: z.string().min(1) })).min(2).max(12) }),
  fill_blank: z
    .object({ text: z.string().min(1).max(2000), answers: z.array(z.array(z.string().min(1)).min(1)).min(1).max(10) })
    .refine((d) => (d.text.match(/___/g) ?? []).length === d.answers.length, 'Use one ___ per blank, matching the answers'),
  mcq: z
    .object({ options: z.array(localizedText).min(2).max(6), correct: z.number().int().min(0) })
    .refine((d) => d.correct < d.options.length, 'correct must point at an option'),
  pronunciation: z.object({ text: z.string().min(1).max(500), transliteration: z.string().max(500).optional(), audioKey: key.optional(), passScore: z.number().int().min(1).max(100).optional() }),
  flashcard: z.object({ front: z.string().min(1).max(500), back: localizedText, audioKey: key.optional() }),
} as const;

const exerciseBase = z.object({
  lessonId: z.uuid().nullable().optional(),
  testId: z.uuid().nullable().optional(),
  position: z.number().int().default(0),
  type: z.enum(exerciseType.enumValues),
  prompt: localizedText,
  data: z.record(z.string(), z.unknown()),
  explanation: optionalLocalizedText.nullable().optional(),
  xp: z.number().int().min(0).max(100).default(5),
});

const validateExercise = (v: Partial<z.infer<typeof exerciseBase>>, ctx: z.RefinementCtx) => {
  if (v.type && v.data) {
    const res = DATA_SCHEMAS[v.type].safeParse(v.data);
    if (!res.success) for (const issue of res.error.issues) ctx.addIssue({ code: 'custom', message: issue.message, path: ['data', ...issue.path.map(String)] });
  }
  if (v.lessonId === undefined && v.testId === undefined) return;
  if (!!v.lessonId === !!v.testId) ctx.addIssue({ code: 'custom', message: 'An exercise belongs to exactly one lesson or test', path: ['lessonId'] });
};
export const exerciseSchema = exerciseBase.superRefine(validateExercise);
export const exerciseUpdate = exerciseBase.partial().superRefine(validateExercise);

export const courseSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
  /** Which language the course teaches. */
  subject: z.enum(COURSE_SUBJECTS).default('sanskrit'),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  level: z.number().int().min(1).max(20).default(1),
  coverKey: key.nullable().optional(),
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});
export const unitSchema = z.object({ courseId: z.uuid(), title: localizedText, position: z.number().int().default(0) });
export const lessonSchema = z.object({
  courseId: z.uuid(),
  unitId: z.uuid(),
  title: localizedText,
  position: z.number().int().default(0),
  blocks: z.array(lessonBlock).max(100).default([]),
  xp: z.number().int().min(0).max(500).default(10),
  ...contentMeta,
});
export const testSchema = z.object({
  courseId: z.uuid().nullable().optional(),
  level: z.number().int().min(1).max(20).default(1),
  title: localizedText,
  passingScore: z.number().int().min(1).max(100).default(70),
  certificate: z.boolean().default(false),
  timeLimitSeconds: z.number().int().min(30).max(14_400).nullable().optional(),
  xp: z.number().int().min(0).max(1000).default(50),
  ...contentMeta,
});
export const wordSchema = z.object({
  devanagari: z.string().trim().min(1).max(200),
  transliteration: z.string().trim().min(1).max(200),
  meaning: localizedText,
  partOfSpeech: z.string().max(40).nullable().optional(),
  example: z.string().max(1000).nullable().optional(),
  audioKey: key.nullable().optional(),
  scheduledDate: isoDate.nullable().optional(),
  ...contentMeta,
});

/** Drag-and-drop result from the course builder: the new order of units and their lessons. */
export const structureSchema = z.object({
  units: z
    .array(z.object({ id: z.uuid(), lessons: z.array(z.uuid()).max(500) }))
    .max(200),
});

export const answerSchema = z.object({ answer: z.unknown(), recordingKey: z.string().max(300).optional() });
export const testSubmitSchema = z.object({ answers: z.array(z.object({ exerciseId: z.uuid(), answer: z.unknown() })).max(200) });
export const reviewSchema = z.object({ cardId: z.string().regex(/^(word|ex):[0-9a-f-]{36}$/), grade: z.number().int().min(0).max(5), clientUpdatedAt: z.coerce.date().optional() });
export const uploadSchema = z.object({ contentType: z.enum(['audio/mp4', 'audio/m4a', 'audio/aac', 'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/wav']), size: z.number().int().min(1).max(5_000_000) });
