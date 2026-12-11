import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

export const NAME_GENDERS = ['boy', 'girl', 'unisex'] as const;
export const NAME_ORIGINS = ['sanskrit', 'bengali', 'hindi', 'tamil', 'telugu', 'marathi', 'gujarati', 'other'] as const;

export const babyNames = table(
  'baby_names',
  {
    id: id(),
    /** Latin spelling (also the English display). */
    latin: text().notNull(),
    bengali: text(),
    devanagari: text(),
    gender: text().$type<(typeof NAME_GENDERS)[number]>().notNull(),
    meaning: localized().notNull(),
    origin: text().$type<(typeof NAME_ORIGINS)[number]>().notNull().default('sanskrit'),
    nakshatras: smallint().array().notNull().default(sql`'{}'::smallint[]`),
    rashis: smallint().array().notNull().default(sql`'{}'::smallint[]`),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    popularity: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [
    index('baby_names_latin_idx').on(sql`lower(${t.latin})`, t.id),
    index().on(t.gender),
    index().using('gin', t.nakshatras),
    index().using('gin', t.rashis),
  ],
);

export const nameFavorites = table(
  'name_favorites',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    nameId: uuid()
      .notNull()
      .references(() => babyNames.id, { onDelete: 'cascade' }),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.nameId] }), index().on(t.userId, t.updatedAt)],
);

/** A shortlist shared by link (e.g. with family), a snapshot of names at share time. */
export const nameShares = table('name_shares', {
  token: text().primaryKey(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  title: text(),
  nameIds: uuid().array().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
});
