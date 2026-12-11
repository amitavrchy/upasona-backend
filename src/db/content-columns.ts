import { integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { contentStatus, timestamps } from './columns.js';
import { sources, users } from './core.schema.js';

/**
 * Columns every admin-managed content table carries: the review workflow
 * (draft → review → approved → published), scheduled publishing, versioning,
 * and the mandatory source/license/attribution the brief requires.
 */
export const contentColumns = () => ({
  status: contentStatus().notNull().default('draft'),
  publishAt: timestamp({ withTimezone: true }),
  publishedAt: timestamp({ withTimezone: true }),
  version: integer().notNull().default(1),
  sourceId: uuid().references(() => sources.id, { onDelete: 'set null' }),
  license: text().notNull().default('unspecified'),
  attribution: text(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});
