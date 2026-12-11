import { sql } from 'drizzle-orm';
import { boolean, index, integer, primaryKey, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { users } from '../../db/core.schema.js';

export const forumCategories = table('forum_categories', {
  id: id(),
  slug: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  sortOrder: integer().notNull().default(0),
  /** Only staff can start threads (announcements). */
  locked: boolean().notNull().default(false),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

export const FORUM_STATUS = ['visible', 'pending', 'hidden', 'removed'] as const;
export type ForumStatus = (typeof FORUM_STATUS)[number];

export const forumPosts = table(
  'forum_posts',
  {
    id: id(),
    categoryId: uuid()
      .notNull()
      .references(() => forumCategories.id, { onDelete: 'restrict' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    body: text().notNull(),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    locale: text().notNull().default('bn'),
    status: text().$type<ForumStatus>().notNull().default('visible'),
    moderationReasons: text().array().notNull().default(sql`'{}'::text[]`),
    contentHash: text().notNull(),
    answerCount: integer().notNull().default(0),
    score: integer().notNull().default(0),
    reportCount: integer().notNull().default(0),
    acceptedAnswerId: uuid(),
    pinned: boolean().notNull().default(false),
    lockedAt: timestamp({ withTimezone: true }),
    editedAt: timestamp({ withTimezone: true }),
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [
    index().on(t.categoryId, t.status, t.lastActivityAt),
    index().on(t.status, t.createdAt),
    index().on(t.userId, t.createdAt),
    index('forum_posts_title_trgm').using('gin', t.title.op('gin_trgm_ops')),
  ],
);

export const forumAnswers = table(
  'forum_answers',
  {
    id: id(),
    postId: uuid()
      .notNull()
      .references(() => forumPosts.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    body: text().notNull(),
    status: text().$type<ForumStatus>().notNull().default('visible'),
    moderationReasons: text().array().notNull().default(sql`'{}'::text[]`),
    contentHash: text().notNull(),
    score: integer().notNull().default(0),
    reportCount: integer().notNull().default(0),
    editedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.postId, t.createdAt), index().on(t.status, t.createdAt), index().on(t.userId, t.createdAt)],
);

export type ForumTarget = 'post' | 'answer';

export const forumVotes = table(
  'forum_votes',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetType: text().$type<ForumTarget>().notNull(),
    targetId: uuid().notNull(),
    value: smallint().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.targetType, t.targetId] }), index().on(t.targetType, t.targetId)],
);

export const REPORT_REASONS = ['spam', 'hate', 'harassment', 'off_topic', 'misinformation', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const forumReports = table(
  'forum_reports',
  {
    id: id(),
    reporterId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetType: text().$type<ForumTarget>().notNull(),
    targetId: uuid().notNull(),
    reason: text().$type<ReportReason>().notNull(),
    note: text(),
    status: text().$type<'open' | 'actioned' | 'dismissed'>().notNull().default('open'),
    resolvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.reporterId, t.targetType, t.targetId), index().on(t.status, t.createdAt), index().on(t.targetType, t.targetId)],
);

/** Users barred from posting (until a date, or indefinitely). */
export const forumBans = table('forum_bans', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  until: timestamp({ withTimezone: true }),
  reason: text().notNull(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
