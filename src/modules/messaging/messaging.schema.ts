import { boolean, index, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, table, timestamps } from '../../db/columns.js';
import { users } from '../../db/core.schema.js';

export const MESSAGE_CHANNELS = ['sms', 'whatsapp'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

/**
 * Saved texts for messaging people from the admin panel or the tenant app. Placeholders:
 * {name} {memberNo} {owed} {months} {org}. Nothing is sent by the server: the staff member's
 * phone opens its SMS or WhatsApp app with the number and the text filled in.
 */
export const messageTemplates = table('message_templates', {
  id: id(),
  name: text().notNull(),
  body: text().notNull(),
  /** 'any', 'sms' or 'whatsapp'. */
  channel: text().$type<'any' | MessageChannel>().notNull().default('any'),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

/** Who was messaged, how and by whom (the staff member confirmed opening the app for them). */
export const messageLogs = table(
  'message_logs',
  {
    id: id(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    phone: text().notNull(),
    channel: text().$type<MessageChannel>().notNull(),
    body: text().notNull(),
    templateId: uuid().references(() => messageTemplates.id, { onDelete: 'set null' }),
    sentBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('message_logs_created_idx').on(t.createdAt), index('message_logs_user_idx').on(t.userId)],
);
