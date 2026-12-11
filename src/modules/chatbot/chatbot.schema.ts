import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, real, smallint, text, timestamp, unique, uuid, vector } from 'drizzle-orm/pg-core';
import { id, table, timestamps, tradition } from '../../db/columns.js';
import { sources, users } from '../../db/core.schema.js';
import { libraryBooks } from '../library/library.schema.js';

export const EMBEDDING_DIMENSIONS = 1024;

/** An approved website the chatbot may learn from (robots.txt is always honoured). */
export const chatSites = table('chat_sites', {
  id: id(),
  name: text().notNull(),
  baseUrl: text().notNull().unique(),
  /** Path prefixes to crawl, e.g. ["/gita/"]; empty = the whole site. */
  allowedPaths: text().array().notNull().default(sql`'{}'::text[]`),
  tradition: tradition().notNull().default('general'),
  sourceId: uuid().references(() => sources.id, { onDelete: 'set null' }),
  license: text().notNull(),
  attribution: text(),
  enabled: boolean().notNull().default(true),
  maxPages: integer().notNull().default(200),
  recrawlDays: integer().notNull().default(7),
  lastCrawledAt: timestamp({ withTimezone: true }),
  lastStatus: text(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

export const CHAT_DOC_KINDS = ['web', 'pdf', 'library'] as const;
export const CHAT_DOC_STATUS = ['pending', 'indexed', 'failed', 'robots_blocked'] as const;

/** One ingested source text: a crawled page, an uploaded PDF or a library book. */
export const chatDocuments = table(
  'chat_documents',
  {
    id: id(),
    kind: text().$type<(typeof CHAT_DOC_KINDS)[number]>().notNull(),
    siteId: uuid().references(() => chatSites.id, { onDelete: 'cascade' }),
    libraryBookId: uuid().references(() => libraryBooks.id, { onDelete: 'cascade' }),
    mediaKey: text(),
    url: text(),
    title: text().notNull(),
    tradition: tradition().notNull().default('general'),
    sourceId: uuid().references(() => sources.id, { onDelete: 'set null' }),
    license: text().notNull(),
    attribution: text(),
    contentHash: text(),
    status: text().$type<(typeof CHAT_DOC_STATUS)[number]>().notNull().default('pending'),
    error: text(),
    chunkCount: integer().notNull().default(0),
    fetchedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique().on(t.url), unique().on(t.libraryBookId), index().on(t.status)],
);

export const chatChunks = table(
  'chat_chunks',
  {
    id: id(),
    documentId: uuid()
      .notNull()
      .references(() => chatDocuments.id, { onDelete: 'cascade' }),
    ordinal: integer().notNull(),
    text: text().notNull(),
    page: integer(),
    tradition: tradition().notNull().default('general'),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  },
  (t) => [index('chat_chunks_embedding_hnsw').using('hnsw', t.embedding.op('vector_cosine_ops')), index().on(t.documentId, t.ordinal)],
);

export const chatConversations = table(
  'chat_conversations',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    ...timestamps,
  },
  (t) => [index().on(t.userId, t.updatedAt)],
);

export const CHAT_STATUS = ['answered', 'not_found', 'blocked', 'refused', 'error'] as const;
export type ChatStatus = (typeof CHAT_STATUS)[number];

export interface ChatCitation {
  /** 1-based number shown in the answer. */
  n: number;
  documentId: string;
  title: string;
  url: string | null;
  page: number | null;
  tradition: string;
  license: string;
  citedText: string;
}

/** One question/answer pair (the admin answer log is this table). */
export const chatMessages = table(
  'chat_messages',
  {
    id: id(),
    conversationId: uuid()
      .notNull()
      .references(() => chatConversations.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    question: text().notNull(),
    answer: text().notNull().default(''),
    status: text().$type<ChatStatus>().notNull(),
    citations: jsonb().$type<ChatCitation[]>().notNull().default([]),
    locale: text().notNull().default('bn'),
    traditions: text().array().notNull().default(sql`'{}'::text[]`),
    topScore: real(),
    model: text(),
    inputTokens: integer(),
    outputTokens: integer(),
    latencyMs: integer(),
    blockedReason: text(),
    feedback: smallint(),
    feedbackNote: text(),
    flagged: boolean().notNull().default(false),
    flagReason: text(),
    reviewStatus: text().$type<'open' | 'ok' | 'wrong'>(),
    reviewNote: text(),
    reviewedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.conversationId, t.createdAt), index().on(t.createdAt), index().on(t.status)],
);

/** Topics the chatbot refuses (keyword or regex), managed by admins. */
export const chatBlocklist = table('chat_blocklist', {
  id: id(),
  pattern: text().notNull(),
  kind: text().$type<'keyword' | 'regex'>().notNull().default('keyword'),
  reason: text(),
  enabled: boolean().notNull().default(true),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});
