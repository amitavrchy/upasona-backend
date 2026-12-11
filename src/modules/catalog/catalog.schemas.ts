import { z } from 'zod';
import { tradition } from '../../db/columns.js';
import { localizedText } from '../../common/localized.js';

export const sourceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  url: z.url().max(500).optional().nullable(),
  tradition: z.enum(tradition.enumValues).default('general'),
  license: z.string().trim().min(1).max(200),
  attribution: z.string().trim().max(500).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});

export const regionSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9-]{2,40}$/),
  name: localizedText,
  country: z.string().trim().length(2).toUpperCase(),
  timezone: z.string().trim().min(3).max(64),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
});
