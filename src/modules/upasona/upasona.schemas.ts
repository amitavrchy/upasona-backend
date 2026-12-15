import { z } from 'zod';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { NUDGE_KINDS, TONE_PREFIX, UPASONA_SOUNDS, upasonaSlot } from './upasona.schema.js';

const slot = z.enum(upasonaSlot.enumValues);
export const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM');

/** Source, license and attribution every content item carries. */
export const contentMeta = {
  sourceId: z.uuid().nullable().optional(),
  license: z.string().trim().min(1).max(200),
  attribution: z.string().trim().max(500).nullable().optional(),
};

export const sessionSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  slot: slot.nullable().optional(),
  title: localizedText,
  lyrics: localizedText,
  transliteration: optionalLocalizedText.nullable().optional(),
  meaning: optionalLocalizedText.nullable().optional(),
  audioKey: z.string().max(300).nullable().optional(),
  durationSeconds: z.number().int().min(60).max(7200).default(900),
  ...contentMeta,
});

export const scheduleSchema = z.object({
  regionId: z.uuid(),
  date: isoDate,
  slot,
  time: hhmm,
  sessionId: z.uuid().nullable().optional(),
  windowMinutes: z.number().int().min(10).max(360).default(60),
  note: optionalLocalizedText.nullable().optional(),
});

export const benefitCardSchema = z.object({
  title: localizedText,
  quote: localizedText,
  body: optionalLocalizedText.nullable().optional(),
  reference: z.string().max(200).nullable().optional(),
  imageKey: z.string().max(300).nullable().optional(),
  weight: z.number().int().min(1).max(10).default(1),
  ...contentMeta,
});

export const nudgeTemplateSchema = z.object({
  kind: z.enum(NUDGE_KINDS),
  slot: slot.nullable().optional(),
  title: localizedText,
  body: localizedText,
  ...contentMeta,
});

export const calendarQuery = z.object({ regionId: z.uuid(), from: isoDate, days: z.coerce.number().int().min(1).max(366).default(30) });

export const copyForwardSchema = z
  .object({
    regionId: z.uuid(),
    /** The block to copy, inclusive. */
    sourceFrom: isoDate,
    sourceTo: isoDate,
    /** First date it is copied to; the block repeats until `until`. */
    targetFrom: isoDate,
    until: isoDate.optional(),
    overwrite: z.boolean().default(false),
    /** Also copy to these regions (same times). */
    toRegionIds: z.array(z.uuid()).max(50).optional(),
  })
  .refine((v) => v.sourceFrom <= v.sourceTo, 'sourceFrom must not be after sourceTo')
  .refine((v) => v.targetFrom > v.sourceTo || (v.toRegionIds?.length ?? 0) > 0, 'targetFrom must come after the source block');

export const scheduleImportSchema = z.object({
  /** CSV columns: region,date,slot,time,session,window_minutes (session = slug, optional). */
  csv: z.string().min(1).max(5_000_000),
  dryRun: z.boolean().default(false),
  overwrite: z.boolean().default(true),
});

export const validateQuery = z.object({
  regionId: z.uuid().optional(),
  from: isoDate.optional(),
  days: z.coerce.number().int().min(1).max(120).default(30),
});

export const analyticsQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  regionId: z.uuid().optional(),
});

// ---------- user side ----------
export const scheduleQuery = z.object({
  regionId: z.uuid().optional(),
  from: isoDate.optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
});

export const logSchema = z.object({
  id: z.uuid().optional(),
  date: isoDate,
  slot,
  status: z.enum(['completed', 'skipped']).default('completed'),
  sessionId: z.uuid().nullable().optional(),
  completedAt: z.coerce.date().optional(),
  durationSeconds: z.number().int().min(0).max(4 * 3600).default(0),
  auto: z.boolean().default(false),
  clientUpdatedAt: z.coerce.date().optional(),
});

export const skipSchema = z.object({ date: isoDate.optional(), slot: slot.optional() });

/** An uploaded alarm tone, by id. */
const TONE_RE = new RegExp(`^${TONE_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, 'i');

const slotPrefs = z.object({
  enabled: z.boolean(),
  /** Negative rings before the scheduled time (up to three hours early). */
  offsetMinutes: z.number().int().min(-180).max(120),
  window: z.object({ start: hhmm, end: hhmm }).nullable(),
  sound: z.union([z.enum(UPASONA_SOUNDS), z.string().regex(TONE_RE).transform((v) => v.toLowerCase() as `tone:${string}`)]),
  preReminder: z.boolean(),
  preReminderMinutes: z.number().int().min(1).max(180).nullable(),
  /** Weekdays the alarm rings on (0 = Sunday … 6 = Saturday); an empty list silences the slot. */
  days: z
    .array(z.number().int().min(0).max(6))
    .max(7)
    .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
});

export const userSettingsSchema = z.object({
  morning: slotPrefs.partial().optional(),
  evening: slotPrefs.partial().optional(),
  snoozeMinutes: z.number().int().min(1).max(30).optional(),
  missedNudge: z.boolean().optional(),
  clientUpdatedAt: z.coerce.date().optional(),
});

export const historyQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
export const summaryQuery = z.object({ year: z.coerce.number().int().min(2020).max(2100).optional() });

export const alarmToneSchema = z.object({
  name: localizedText,
  audioKey: z.string().min(1).max(300),
  durationSeconds: z.number().int().min(1).max(600).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  ...contentMeta,
});
