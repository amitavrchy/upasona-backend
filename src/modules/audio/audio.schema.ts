import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, tradition } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const audioAlbums = table('audio_albums', {
  id: id(),
  slug: text().notNull().unique(),
  title: localized().notNull(),
  description: localized(),
  artist: text(),
  coverKey: text(),
  tradition: tradition().notNull().default('general'),
  tags: text().array().notNull().default(sql`'{}'::text[]`),
  sortOrder: integer().notNull().default(0),
  ...contentColumns(),
});

/** A bhajan/kirtan/stotra recording with lyrics in several languages. */
export const audioTracks = table(
  'audio_tracks',
  {
    id: id(),
    albumId: uuid().references(() => audioAlbums.id, { onDelete: 'set null' }),
    slug: text().notNull().unique(),
    title: localized().notNull(),
    artist: text(),
    audioKey: text().notNull(),
    durationSeconds: integer(),
    fileSize: integer(),
    lyrics: localized(),
    transliteration: localized(),
    meaning: localized(),
    trackNumber: integer().notNull().default(0),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    ...contentColumns(),
  },
  (t) => [index().on(t.albumId, t.trackNumber), index('audio_tracks_title_trgm').using('gin', sql`(${t.title}::text) gin_trgm_ops`)],
);

/** A user's playlist; track order is the array order. */
export const audioPlaylists = table(
  'audio_playlists',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    trackIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.userId, t.updatedAt)],
);

export const audioFavorites = table(
  'audio_favorites',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    trackId: uuid()
      .notNull()
      .references(() => audioTracks.id, { onDelete: 'cascade' }),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.trackId] }), index().on(t.userId, t.updatedAt)],
);

/** Listening events (guests included) for "recently played" and popular-content analytics. */
export const audioPlays = table(
  'audio_plays',
  {
    id: id(),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    trackId: uuid()
      .notNull()
      .references(() => audioTracks.id, { onDelete: 'cascade' }),
    seconds: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.trackId, t.createdAt), index().on(t.userId, t.createdAt)],
);
