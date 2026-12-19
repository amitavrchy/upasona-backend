import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, tradition } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';
import type { Locale } from '../../common/localized.js';

export const VIDEO_CATEGORIES = ['discourse', 'guided_practice', 'pranayam', 'yoga', 'scripture', 'sanskrit', 'bhajan', 'festival', 'kids', 'sadhay_class', 'other'] as const;
export type VideoCategory = (typeof VIDEO_CATEGORIES)[number];

/** Where the video file lives: uploaded to our bucket, or hosted by YouTube/Vimeo/another HTTPS URL. */
export const VIDEO_PROVIDERS = ['upload', 'youtube', 'vimeo', 'url'] as const;
export type VideoProvider = (typeof VIDEO_PROVIDERS)[number];

/** A video in the library (talks, guided practice, festival explainers). */
export const videos = table(
  'videos',
  {
    id: id(),
    slug: text().notNull().unique(),
    title: localized().notNull(),
    description: localized(),
    category: text().$type<VideoCategory>().notNull().default('other'),
    tradition: tradition().notNull().default('general'),
    /** Spoken language of the video, when known. */
    language: text().$type<Locale>(),
    provider: text().$type<VideoProvider>().notNull().default('upload'),
    videoKey: text(),
    externalUrl: text(),
    thumbnailKey: text(),
    durationSeconds: integer(),
    speaker: text(),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    sortOrder: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [index().on(t.category, t.status), index('videos_title_trgm').using('gin', sql`(${t.title}::text) gin_trgm_ops`)],
);

export const videoFavorites = table(
  'video_favorites',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    videoId: uuid()
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.videoId] }), index().on(t.userId, t.updatedAt)],
);
