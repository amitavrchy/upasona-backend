import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { LocalizedText } from '../common/localized.js';
import { id, localized, table, timestamps, tradition } from './columns.js';

export const userRole = pgEnum('user_role', ['user', 'super_admin', 'editor', 'moderator', 'content_reviewer']);
export type UserRole = (typeof userRole.enumValues)[number];
export const localeEnum = pgEnum('locale', ['bn', 'en', 'hi', 'sa']);

// ---------- regions (used by upasona schedules, panjika, temples) ----------
export const regions = table('regions', {
  id: id(),
  code: text().notNull().unique(),
  name: localized().notNull(),
  country: text().notNull(),
  timezone: text().notNull(),
  latitude: doublePrecision().notNull(),
  longitude: doublePrecision().notNull(),
  isDefault: boolean().notNull().default(false),
  active: boolean().notNull().default(true),
  ...timestamps,
});

// ---------- users & auth ----------
export const users = table(
  'users',
  {
    id: id(),
    email: text().unique(),
    phone: text().unique(),
    emailVerified: boolean().notNull().default(false),
    phoneVerified: boolean().notNull().default(false),
    name: text(),
    avatarKey: text(),
    role: userRole().notNull().default('user'),
    locale: localeEnum().notNull().default('bn'),
    timezone: text().notNull().default('Asia/Dhaka'),
    regionId: uuid().references(() => regions.id, { onDelete: 'set null' }),
    /**
     * Staff limited to one division: they see and change only that division's members, money and
     * events. Null = central (everything their role allows). `restrict`, because clearing it when a
     * division is deleted would silently turn its staff into central staff.
     */
    scopeRegionId: uuid().references(() => regions.id, { onDelete: 'restrict' }),
    tradition: tradition(),
    fontScale: doublePrecision().notNull().default(1),
    theme: text().notNull().default('system'),
    analyticsConsent: boolean().notNull().default(false),
    /** Per-user data key, wrapped with MASTER_KEY (AES-256-GCM). Never leaves the server. */
    dataKeyWrapped: text(),
    disabled: boolean().notNull().default(false),
    /**
     * Inside an organisation: a copy of a platform super admin, made when they work there from the
     * main app. It has no email or phone, cannot sign in on its own and is left out of the
     * organisation's user and staff lists; the main app's account decides its access on every request.
     */
    platformStaff: boolean().notNull().default(false),
    lastActiveAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('users_role_idx').on(t.role), index('users_last_active_idx').on(t.lastActiveAt)],
);

export const authIdentities = table(
  'auth_identities',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text().$type<'google' | 'apple'>().notNull(),
    subject: text().notNull(),
    email: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('auth_identities_provider_subject').on(t.provider, t.subject), index().on(t.userId)],
);

export const otpCodes = table(
  'otp_codes',
  {
    id: id(),
    channel: text().$type<'email' | 'sms'>().notNull(),
    destination: text().notNull(),
    codeHash: text().notNull(),
    attempts: integer().notNull().default(0),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    consumedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('otp_codes_destination_idx').on(t.destination, t.createdAt)],
);

export const refreshTokens = table(
  'refresh_tokens',
  {
    id: text().primaryKey(),
    familyId: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    familyExpiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    claims: jsonb().$type<Record<string, unknown>>(),
  },
  (t) => [index().on(t.familyId), index().on(t.userId), index().on(t.familyExpiresAt)],
);

export const revokedRefreshFamilies = table('revoked_refresh_families', {
  familyId: text().primaryKey(),
  revokedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// ---------- RBAC ----------
export const ADMIN_MODULES = [
  'dashboard',
  'users',
  'roles',
  'audit',
  'media',
  'sources',
  'regions',
  'translations',
  'notifications',
  'upasona',
  'pranayam',
  'ashtanga',
  'scripture',
  'daily_content',
  'library',
  'panjika',
  'audio',
  'sanskrit',
  'quiz',
  'chatbot',
  'names',
  'kids',
  'temples',
  'pandits',
  'donations',
  'membership',
  /** The organisation's own accounts: income, expenses, programme and charity budgets. */
  'funds',
  /** Checking transaction IDs people sent in (donations, membership dues) against the statement. */
  'payments',
  'messaging',
  'tenants',
  'events',
  'forum',
  'videos',
  'settings',
] as const;
export type AdminModule = (typeof ADMIN_MODULES)[number];
export const ADMIN_ACTIONS = ['read', 'write', 'review', 'publish', 'delete'] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

export const rolePermissions = table(
  'role_permissions',
  {
    role: userRole().notNull(),
    module: text().$type<AdminModule>().notNull(),
    actions: text().$type<AdminAction>().array().notNull().default(sql`'{}'::text[]`),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.role, t.module] })],
);

// ---------- sources, media, versions, audit ----------
export const sources = table('sources', {
  id: id(),
  name: text().notNull(),
  url: text(),
  tradition: tradition().notNull().default('general'),
  license: text().notNull(),
  attribution: text(),
  notes: text(),
  ...timestamps,
});

export const mediaKind = pgEnum('media_kind', ['image', 'audio', 'video', 'pdf', 'other']);
export const mediaAssets = table(
  'media_assets',
  {
    id: id(),
    key: text().notNull().unique(),
    kind: mediaKind().notNull(),
    contentType: text().notNull(),
    size: integer(),
    durationSeconds: integer(),
    title: text(),
    license: text().notNull().default('unspecified'),
    attribution: text(),
    sourceId: uuid().references(() => sources.id, { onDelete: 'set null' }),
    uploadedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    confirmed: boolean().notNull().default(false),
    ...timestamps,
  },
  (t) => [index().on(t.kind, t.createdAt)],
);

export const contentVersions = table(
  'content_versions',
  {
    id: id(),
    entityType: text().notNull(),
    entityId: uuid().notNull(),
    version: integer().notNull(),
    status: text().notNull(),
    snapshot: jsonb().notNull(),
    note: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.entityType, t.entityId, t.version)],
);

export const auditLog = table(
  'audit_log',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    entityType: text(),
    entityId: text(),
    diff: jsonb(),
    ip: text(),
    userAgent: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.createdAt), index().on(t.entityType, t.entityId), index().on(t.actorId)],
);

// ---------- settings ----------
export const appSettings = table('app_settings', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// ---------- devices & notifications ----------
export const devices = table(
  'devices',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text().$type<'android' | 'ios' | 'web'>().notNull(),
    fcmToken: text().notNull().unique(),
    appVersion: text(),
    locale: localeEnum(),
    timezone: text(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId)],
);

export const NOTIFICATION_CATEGORIES = [
  'upasona',
  'upasona_pre_reminder',
  'missed_nudge',
  'daily_mantra',
  'night_mantra',
  'study_reminder',
  'sanskrit',
  'quiz',
  'festival',
  'community',
  'pandit_booking',
  'donation',
  'donation_appeal',
  'membership',
  'sadhay',
  'onusthan',
  'premium',
  'campaign',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const notificationPrefs = table('notification_prefs', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  pushEnabled: boolean().notNull().default(true),
  emailEnabled: boolean().notNull().default(false),
  /** Per-category on/off. Missing keys default to on. */
  categories: jsonb().$type<Partial<Record<NotificationCategory, boolean>>>().notNull().default({}),
  quietHoursStart: time(),
  quietHoursEnd: time(),
  /** Allowed delivery windows for non-urgent categories, local time: [{start:'06:00', end:'21:00'}] */
  windows: jsonb().$type<{ start: string; end: string }[]>().notNull().default([]),
  dailyMantraTime: time().default('07:00'),
  /** Bedtime (shayan) mantra push; null = off. */
  nightMantraTime: time().default('21:30'),
  studyReminderTime: time().default('20:00'),
  maxPerDay: integer().notNull().default(6),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const campaignStatus = pgEnum('campaign_status', ['draft', 'scheduled', 'sending', 'sent', 'cancelled']);
export type CampaignVariant = { key: string; weight: number; title: LocalizedText; body: LocalizedText; deepLink?: string };
export type CampaignSegment = {
  regionIds?: string[];
  locales?: string[];
  platforms?: ('android' | 'ios' | 'web')[];
  traditions?: string[];
  activeWithinDays?: number;
  inactiveForDays?: number;
  roles?: string[];
};

export const notificationCampaigns = table('notification_campaigns', {
  id: id(),
  name: text().notNull(),
  category: text().$type<NotificationCategory>().notNull().default('campaign'),
  status: campaignStatus().notNull().default('draft'),
  segment: jsonb().$type<CampaignSegment>().notNull().default({}),
  variants: jsonb().$type<CampaignVariant[]>().notNull(),
  scheduledAt: timestamp({ withTimezone: true }),
  sentAt: timestamp({ withTimezone: true }),
  stats: jsonb().$type<Record<string, { sent: number; failed: number; opened: number }>>().notNull().default({}),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

export const notificationLog = table(
  'notification_log',
  {
    id: id(),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    campaignId: uuid().references(() => notificationCampaigns.id, { onDelete: 'set null' }),
    category: text().notNull(),
    variant: text(),
    title: text(),
    body: text(),
    status: text().$type<'sent' | 'failed' | 'skipped' | 'logged'>().notNull(),
    reason: text(),
    openedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId, t.createdAt), index().on(t.campaignId)],
);

// ---------- sync & privacy ----------
export const syncBatches = table(
  'sync_batches',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    idempotencyKey: text().notNull(),
    response: jsonb().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.idempotencyKey] })],
);

export const syncTombstones = table(
  'sync_tombstones',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    domain: text().notNull(),
    entityId: text().notNull(),
    deletedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId, t.domain, t.deletedAt)],
);

export const dataExports = table('data_exports', {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  status: text().$type<'pending' | 'ready' | 'failed'>().notNull().default('pending'),
  fileKey: text(),
  error: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp({ withTimezone: true }),
});
