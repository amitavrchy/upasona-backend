import { sql } from 'drizzle-orm';
import { doublePrecision, index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const libraryCategories = table('library_categories', {
  id: id(),
  slug: text().notNull().unique(),
  name: localized().notNull(),
  description: localized(),
  sortOrder: integer().notNull().default(0),
  ...timestamps,
});

/** A PDF book. License is mandatory (never 'unspecified'). */
export const libraryBooks = table(
  'library_books',
  {
    id: id(),
    slug: text().notNull().unique(),
    title: localized().notNull(),
    author: text(),
    description: localized(),
    categoryId: uuid().references(() => libraryCategories.id, { onDelete: 'set null' }),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    language: text().notNull().default('bn'),
    pdfKey: text().notNull(),
    coverKey: text(),
    pageCount: integer(),
    fileSize: integer(),
    textIndexedAt: timestamp({ withTimezone: true }),
    ...contentColumns(),
  },
  (t) => [index().on(t.status, t.categoryId), index('library_books_tags_idx').using('gin', t.tags)],
);

/** Extracted text per page, for in-book search (and chatbot ingestion of app PDFs). */
export const libraryBookPages = table(
  'library_book_pages',
  {
    bookId: uuid()
      .notNull()
      .references(() => libraryBooks.id, { onDelete: 'cascade' }),
    page: integer().notNull(),
    text: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.page] }), index('library_book_pages_text_trgm').using('gin', t.text.op('gin_trgm_ops'))],
);

/** Last-read position per book (page and zoom). */
export const libraryPositions = table(
  'library_positions',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid()
      .notNull()
      .references(() => libraryBooks.id, { onDelete: 'cascade' }),
    page: integer().notNull(),
    zoom: doublePrecision().notNull().default(1),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] }), index().on(t.userId, t.updatedAt)],
);

export const libraryBookmarks = table(
  'library_bookmarks',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid()
      .notNull()
      .references(() => libraryBooks.id, { onDelete: 'cascade' }),
    page: integer().notNull(),
    label: text(),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.userId, t.bookId), index().on(t.userId, t.updatedAt)],
);
