import { date, index, integer, jsonb, text, timestamp } from 'drizzle-orm/pg-core';
import { id, table } from '../../db/columns.js';

/** Daily aggregates kept in Postgres (Redis HyperLogLogs hold the live unique counts). */
export const analyticsDaily = table('analytics_daily', {
  date: date({ mode: 'string' }).primaryKey(),
  dau: integer().notNull(),
  wau: integer().notNull(),
  mau: integer().notNull(),
  newUsers: integer().notNull(),
  computedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const ANALYTICS_EVENTS = [
  'app_open',
  'screen_view',
  'onboarding_step',
  'onboarding_complete',
  'upasona_open',
  'upasona_complete',
  'pranayam_start',
  'pranayam_complete',
  'lesson_start',
  'lesson_complete',
  'quiz_start',
  'quiz_complete',
  'reader_open',
  'audio_play',
  'chat_ask',
  'donation_start',
  'donation_complete',
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

/**
 * Product events from people who opted in. The actor is a keyed hash, never the user id,
 * and rows are deleted after the retention period.
 */
export const analyticsEvents = table(
  'analytics_events',
  {
    id: id(),
    name: text().$type<AnalyticsEventName>().notNull(),
    actor: text().notNull(),
    platform: text(),
    appVersion: text(),
    locale: text(),
    props: jsonb().$type<Record<string, string | number | boolean>>().notNull().default({}),
    occurredAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.name, t.occurredAt), index().on(t.occurredAt)],
);
