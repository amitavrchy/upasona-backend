import { boolean, date, index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, localized, table, timestamps } from '../../db/columns.js';
import { users } from '../../db/core.schema.js';

/**
 * One column of the daily conduct tracker (dainik jibonachoron): morning mantra, yoga,
 * sandhya (morning/evening), swadhyay, devayajna, pitriyajna, aryakriti, bath, meal and bedtime mantras.
 * Admins name, group, order and switch them; `key` stays fixed so past days keep their meaning.
 */
export const conductItems = table('conduct_items', {
  id: id(),
  key: text().notNull().unique(),
  name: localized().notNull(),
  /** Heading the item sits under (e.g. "Brahmayajna"), shown as a group in the app. */
  groupName: localized(),
  description: localized(),
  /** Material icon name for the app. */
  icon: text(),
  /** Morning, day or evening: the app orders the checklist by the time of day. */
  timeOfDay: text().$type<'morning' | 'day' | 'evening' | 'any'>().notNull().default('any'),
  sortOrder: integer().notNull().default(0),
  active: boolean().notNull().default(true),
  ...timestamps,
});

/** What a person did on a day: the keys of the items they ticked. */
export const conductLogs = table(
  'conduct_logs',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: date({ mode: 'string' }).notNull(),
    done: text().array().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.date] }), index().on(t.date)],
);
