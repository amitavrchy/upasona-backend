import { z } from 'zod';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { PRANAYAM_LEVELS, pranayamWarning } from './pranayam.schema.js';

const seconds = z.number().min(0).max(120);
export const levelSchema = z.object({
  level: z.enum(PRANAYAM_LEVELS),
  inhale: seconds,
  holdIn: seconds,
  exhale: seconds,
  holdOut: seconds,
  rounds: z.number().int().min(1).max(200),
  strokesPerRound: z.number().int().min(1).max(200).optional(),
  restSeconds: z.number().min(0).max(300).default(0),
  notes: optionalLocalizedText.optional(),
});

const cue = optionalLocalizedText.optional();

const typeBase = z.object({
    slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
    name: localizedText,
    summary: optionalLocalizedText.nullable().optional(),
    instructions: localizedText,
    benefits: optionalLocalizedText.nullable().optional(),
    safetyNotes: optionalLocalizedText.nullable().optional(),
    contraindications: optionalLocalizedText.nullable().optional(),
    warningLevel: z.enum(pranayamWarning.enumValues).default('normal'),
    technique: z.enum(['ratio', 'rapid']).default('ratio'),
    levels: z
      .array(levelSchema)
      .min(1)
      .refine((l) => new Set(l.map((x) => x.level)).size === l.length, 'Each level appears once'),
    voiceCues: z.object({ inhale: cue, holdIn: cue, exhale: cue, holdOut: cue, rest: cue, finish: cue }).nullable().optional(),
    videoKey: z.string().max(300).nullable().optional(),
    audioKey: z.string().max(300).nullable().optional(),
    imageKey: z.string().max(300).nullable().optional(),
    sortOrder: z.number().int().default(0),
    ...contentMeta,
});

export const typeSchema = typeBase
  .refine((t) => t.warningLevel === 'normal' || !!t.safetyNotes?.bn, { message: 'Caution and strong types need safety notes', path: ['safetyNotes'] })
  .refine((t) => t.technique !== 'rapid' || t.levels.every((l) => l.strokesPerRound), { message: 'Rapid techniques need strokesPerRound on every level', path: ['levels'] });

export const typeUpdateSchema = typeBase.partial();

export const logSchema = z.object({
  id: z.uuid().optional(),
  typeId: z.uuid(),
  level: z.enum(PRANAYAM_LEVELS),
  rounds: z.number().int().min(0).max(1000).default(0),
  durationSeconds: z.number().int().min(1).max(4 * 3600),
  startedAt: z.coerce.date().optional(),
  date: isoDate.optional(),
  note: z.string().max(5000).nullable().optional(),
  /** The user accepted the warning shown before this session. */
  acknowledged: z.boolean().default(false),
  clientUpdatedAt: z.coerce.date().optional(),
});

export const ackSchema = z.object({ subject: z.union([z.literal('general'), z.uuid()]) });
export const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
