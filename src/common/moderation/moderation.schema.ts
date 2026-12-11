import { boolean, text, uuid } from 'drizzle-orm/pg-core';
import { id, table, timestamps } from '../../db/columns.js';
import { users } from '../../db/core.schema.js';

export const MODERATION_CATEGORIES = ['hate', 'abuse', 'spam', 'other'] as const;
export type ModerationCategory = (typeof MODERATION_CATEGORIES)[number];

/** Admin-managed words and patterns for user-written text (forum, reviews): block outright or hold for review. */
export const moderationTerms = table('moderation_terms', {
  id: id(),
  pattern: text().notNull(),
  kind: text().$type<'keyword' | 'regex'>().notNull().default('keyword'),
  category: text().$type<ModerationCategory>().notNull().default('other'),
  action: text().$type<'block' | 'review'>().notNull().default('review'),
  enabled: boolean().notNull().default(true),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});
