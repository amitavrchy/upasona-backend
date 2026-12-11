import { date, index, integer, jsonb, pgEnum, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

/** XP only comes from learning: quizzes and Sanskrit. Upasona and yoga are never ranked. */
export const xpSource = pgEnum('xp_source', ['sanskrit', 'quiz']);
export type XpSource = (typeof xpSource.enumValues)[number];

export const BADGE_METRICS = ['xp_total', 'streak_days', 'lessons_completed', 'quizzes_completed', 'perfect_quizzes', 'tests_passed', 'flashcards_reviewed'] as const;
export type BadgeMetric = (typeof BADGE_METRICS)[number];
export type BadgeRule = { metric: BadgeMetric; source?: XpSource; threshold: number };

export const xpEvents = table(
  'xp_events',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: xpSource().notNull(),
    amount: integer().notNull(),
    /** What earned it (lesson, exercise, quiz…); unique per user so retries never double-count. */
    refType: text().notNull(),
    refId: text().notNull(),
    date: date({ mode: 'string' }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('xp_events_user_ref').on(t.userId, t.refType, t.refId), index().on(t.source, t.createdAt), index().on(t.userId, t.source, t.date)],
);

export const badges = table('badges', {
  id: id(),
  slug: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  iconKey: text(),
  rule: jsonb().$type<BadgeRule>().notNull(),
  ...contentColumns(),
});

export const userBadges = table(
  'user_badges',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    badgeId: uuid()
      .notNull()
      .references(() => badges.id, { onDelete: 'cascade' }),
    awardedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.badgeId] })],
);
