import { boolean, date, index, integer, jsonb, pgEnum, text, time, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { contentColumns } from '../../db/content-columns.js';
import { regions, users } from '../../db/core.schema.js';

export const upasonaSlot = pgEnum('upasona_slot', ['morning', 'evening']);
export type UpasonaSlot = (typeof upasonaSlot.enumValues)[number];
export const SLOTS: UpasonaSlot[] = ['morning', 'evening'];

/** Alarm sounds bundled in the apps (iOS: <name>.caf, ≤30 s; Android: res/raw/<name>). */
export const UPASONA_SOUNDS = ['conch', 'bell', 'temple_bell', 'flute', 'om', 'default'] as const;
/** A bundled sound, or `tone:<id>`: a tone the admin uploaded (see upasonaAlarmTones). */
export type UpasonaSound = (typeof UPASONA_SOUNDS)[number] | `tone:${string}`;
export const TONE_PREFIX = 'tone:';

/**
 * Alarm tones the admin uploads; people pick one for their upasona alarm and the app downloads
 * it. Keep them short (under 30 s: the phone repeats it). iPhones play only WAV, AIFF or CAF.
 */
export const upasonaAlarmTones = table(
  'upasona_alarm_tones',
  {
    id: id(),
    name: localized().notNull(),
    audioKey: text().notNull(),
    durationSeconds: integer(),
    sortOrder: integer().notNull().default(0),
    ...contentColumns(),
  },
  (t) => [index().on(t.status)],
);

/** The content of a session: lyrics in several languages, audio and the timer length. */
export const upasonaSessions = table(
  'upasona_sessions',
  {
    id: id(),
    slug: text().notNull().unique(),
    /** Null: usable for either slot. */
    slot: upasonaSlot(),
    title: localized().notNull(),
    lyrics: localized().notNull(),
    /** The Sanskrit text transliterated into Bangla, Devanagari or Latin script. */
    transliteration: localized(),
    meaning: localized(),
    audioKey: text(),
    durationSeconds: integer().notNull().default(900),
    ...contentColumns(),
  },
  (t) => [index().on(t.status)],
);

/** Admin-managed timetable: the time of each session for a region and date. */
export const upasonaSchedules = table(
  'upasona_schedules',
  {
    id: id(),
    regionId: uuid()
      .notNull()
      .references(() => regions.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    slot: upasonaSlot().notNull(),
    /** Local time in the region's time zone. */
    time: time().notNull(),
    sessionId: uuid().references(() => upasonaSessions.id, { onDelete: 'set null' }),
    /** Minutes after the start during which completing counts as on time. */
    windowMinutes: integer().notNull().default(60),
    note: localized(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [uniqueIndex('upasona_schedules_region_date_slot').on(t.regionId, t.date, t.slot), index().on(t.date)],
);

/** Rotating cards on the benefits of regular practice, each with a quote and its source. */
export const upasonaBenefitCards = table('upasona_benefit_cards', {
  id: id(),
  title: localized().notNull(),
  quote: localized().notNull(),
  body: localized(),
  /** Citation inside the source, e.g. "Bhagavad Gita 6.17". */
  reference: text(),
  imageKey: text(),
  weight: integer().notNull().default(1),
  ...contentColumns(),
});

export const NUDGE_KINDS = ['missed', 'pre_reminder', 'reminder', 'restart'] as const;
export type NudgeKind = (typeof NUDGE_KINDS)[number];

/** Push texts for reminders and the gentle missed-session nudge. */
export const upasonaNudgeTemplates = table('upasona_nudge_templates', {
  id: id(),
  kind: text().$type<NudgeKind>().notNull(),
  slot: upasonaSlot(),
  title: localized().notNull(),
  body: localized().notNull(),
  ...contentColumns(),
});

/** One row per user, date and slot: completed or deliberately skipped. Synced offline-first. */
export const upasonaLogs = table(
  'upasona_logs',
  {
    /** Client-generated, so offline writes keep their id. */
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    slot: upasonaSlot().notNull(),
    status: text().$type<'completed' | 'skipped'>().notNull().default('completed'),
    sessionId: uuid().references(() => upasonaSessions.id, { onDelete: 'set null' }),
    completedAt: timestamp({ withTimezone: true }),
    durationSeconds: integer().notNull().default(0),
    /** Marked automatically when the timer ran to the end. */
    auto: boolean().notNull().default(false),
    /** Completed after the schedule window closed. */
    late: boolean().notNull().default(false),
    clientUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('upasona_logs_user_date_slot').on(t.userId, t.date, t.slot), index().on(t.userId, t.updatedAt), index().on(t.date)],
);

export type SlotPrefs = {
  enabled: boolean;
  /** Shift the alarm from the scheduled time, −120…120 minutes. */
  offsetMinutes: number;
  /** Keep the alarm inside this local window (it moves to the nearest edge). */
  window: { start: string; end: string } | null;
  sound: UpasonaSound;
  preReminder: boolean;
  /** Minutes before the alarm for the pre-reminder; unset uses the organisation's setting. */
  preReminderMinutes?: number | null;
  /** Weekdays the alarm rings on, 0 = Sunday … 6 = Saturday (of the schedule's local date). */
  days: number[];
};

export const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
export const DEFAULT_SLOT_PREFS: SlotPrefs = { enabled: true, offsetMinutes: 0, window: null, sound: 'conch', preReminder: true, days: ALL_WEEKDAYS };

/** Weekday (0 = Sunday) of a YYYY-MM-DD calendar date. */
export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** The user's controls for alarms: per-slot enable, offset, window, sound and snooze. */
export const upasonaUserSettings = table('upasona_user_settings', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  morning: jsonb().$type<SlotPrefs>().notNull().default(DEFAULT_SLOT_PREFS),
  evening: jsonb().$type<SlotPrefs>().notNull().default(DEFAULT_SLOT_PREFS),
  snoozeMinutes: integer().notNull().default(5),
  missedNudge: boolean().notNull().default(true),
  clientUpdatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
