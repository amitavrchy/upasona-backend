import { date, index, integer, jsonb, pgEnum, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../../common/localized.js';
import { id, localized, table } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { users } from '../../db/core.schema.js';

/** strong = Kapalbhati/Bhastrika-type practices that need an explicit acknowledgement first. */
export const pranayamWarning = pgEnum('pranayam_warning', ['normal', 'caution', 'strong']);
export const PRANAYAM_LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export type PranayamLevel = (typeof PRANAYAM_LEVELS)[number];

/** Breathing pattern for one level. `ratio` types use the phase seconds; `rapid` types use strokes. */
export type LevelConfig = {
  level: PranayamLevel;
  inhale: number;
  holdIn: number;
  exhale: number;
  holdOut: number;
  rounds: number;
  /** Rapid exhalations per round (Kapalbhati, Bhastrika). */
  strokesPerRound?: number;
  restSeconds: number;
  notes?: LocalizedText;
};

/** Spoken cue text per phase (apps use TTS when no recorded voice exists). */
export type VoiceCues = Partial<Record<'inhale' | 'holdIn' | 'exhale' | 'holdOut' | 'rest' | 'finish', LocalizedText>>;

export const pranayamTypes = table(
  'pranayam_types',
  {
    id: id(),
    slug: text().notNull().unique(),
    name: localized().notNull(),
    summary: localized(),
    instructions: localized().notNull(),
    benefits: localized(),
    safetyNotes: localized(),
    contraindications: localized(),
    warningLevel: pranayamWarning().notNull().default('normal'),
    technique: text().$type<'ratio' | 'rapid'>().notNull().default('ratio'),
    levels: jsonb().$type<LevelConfig[]>().notNull(),
    voiceCues: jsonb().$type<VoiceCues>(),
    videoKey: text(),
    audioKey: text(),
    imageKey: text(),
    sortOrder: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [index().on(t.status, t.sortOrder)],
);

/** One practice session. Notes are encrypted with the user's data key. */
export const pranayamLogs = table(
  'pranayam_logs',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    typeId: uuid().references(() => pranayamTypes.id, { onDelete: 'set null' }),
    typeSlug: text().notNull(),
    level: text().$type<PranayamLevel>().notNull(),
    rounds: integer().notNull().default(0),
    durationSeconds: integer().notNull(),
    date: date({ mode: 'string' }).notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    noteEncrypted: text(),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.userId, t.date), index().on(t.userId, t.updatedAt)],
);

/** The user read and accepted a safety warning ('general' or a type id). */
export const pranayamAcknowledgements = table(
  'pranayam_acknowledgements',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject: text().notNull(),
    acknowledgedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.subject] })],
);
