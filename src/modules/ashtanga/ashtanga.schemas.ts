import { z } from 'zod';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { ASHTANGA_LIMBS } from './ashtanga.schema.js';

const limb = z.enum(ASHTANGA_LIMBS);

export const limbSchema = z.object({
  limb,
  name: localizedText,
  sanskrit: z.string().max(100).nullable().optional(),
  summary: optionalLocalizedText.nullable().optional(),
  description: localizedText,
  imageKey: z.string().max(300).nullable().optional(),
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});

export const itemSchema = z.object({
  limb: z.enum(['yama', 'niyama']),
  key: z.string().regex(/^[a-z0-9_-]{2,40}$/),
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});

export const promptSchema = z.object({ limb: limb.default('samadhi'), text: localizedText, ...contentMeta });

export const daySchema = z.object({
  id: z.uuid().optional(),
  yama: z.array(z.string().max(40)).max(20).optional(),
  niyama: z.array(z.string().max(40)).max(20).optional(),
  asanaMinutes: z.number().int().min(0).max(1440).optional(),
  pratyaharaSeconds: z.number().int().min(0).max(86400).optional(),
  dharanaSeconds: z.number().int().min(0).max(86400).optional(),
  dhyanaSeconds: z.number().int().min(0).max(86400).optional(),
  samadhiReflected: z.boolean().optional(),
  clientUpdatedAt: z.coerce.date().optional(),
});

/** A finished Pratyahara/Dharana/Dhyana timer (or Asana session) to add to the day. */
export const timerSchema = z.object({
  limb: z.enum(['asana', 'pratyahara', 'dharana', 'dhyana']),
  seconds: z.number().int().min(1).max(4 * 3600),
  date: isoDate.optional(),
});

export const journalSchema = z.object({
  id: z.uuid().optional(),
  date: isoDate.optional(),
  limb: limb.nullable().optional(),
  promptId: z.uuid().nullable().optional(),
  title: z.string().max(300).nullable().optional(),
  body: z.string().min(1).max(20_000),
  mood: z.string().max(40).nullable().optional(),
  clientUpdatedAt: z.coerce.date().optional(),
});

export const historyQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
export const radarQuery = z.object({ period: z.enum(['week', 'month']).default('week'), date: isoDate.optional() });
export const journalQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().optional(), limb: limb.optional() });
export { isoDate };
