import { z } from 'zod';
import { NOTIFICATION_CATEGORIES } from '../../db/core.schema.js';
import { localizedText } from '../../common/localized.js';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const deviceSchema = z.object({
  platform: z.enum(['android', 'ios', 'web']),
  fcmToken: z.string().min(20).max(4096),
  appVersion: z.string().max(40).optional(),
  locale: z.enum(['bn', 'en', 'hi', 'sa']).optional(),
  timezone: z.string().max(64).optional(),
});

export const prefsSchema = z
  .object({
    pushEnabled: z.boolean(),
    emailEnabled: z.boolean(),
    categories: z.partialRecord(z.enum(NOTIFICATION_CATEGORIES), z.boolean()),
    quietHoursStart: hm.nullable(),
    quietHoursEnd: hm.nullable(),
    windows: z.array(z.object({ start: hm, end: hm })).max(6),
    dailyMantraTime: hm.nullable(),
    nightMantraTime: hm.nullable(),
    studyReminderTime: hm.nullable(),
    maxPerDay: z.number().int().min(1).max(30),
  })
  .partial();

const segmentSchema = z.object({
  regionIds: z.array(z.uuid()).optional(),
  locales: z.array(z.enum(['bn', 'en', 'hi', 'sa'])).optional(),
  platforms: z.array(z.enum(['android', 'ios', 'web'])).optional(),
  traditions: z.array(z.string()).optional(),
  activeWithinDays: z.number().int().positive().optional(),
  inactiveForDays: z.number().int().positive().optional(),
  roles: z.array(z.string()).optional(),
});

export const campaignSchema = z.object({
  name: z.string().trim().min(1).max(200),
  category: z.enum(NOTIFICATION_CATEGORIES).default('campaign'),
  segment: segmentSchema.default({}),
  variants: z
    .array(
      z.object({
        key: z.string().trim().regex(/^[A-Za-z0-9_-]{1,20}$/),
        weight: z.number().int().min(0).max(100),
        title: localizedText,
        body: localizedText,
        deepLink: z.string().max(300).optional(),
      }),
    )
    .min(1)
    .max(5),
});
export { segmentSchema };
