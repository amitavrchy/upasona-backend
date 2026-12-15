import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { snakeCase } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { LocalizedText } from '../../common/localized.js';

/**
 * The tenant registry lives in its own `platform` schema of the main database. Tenant schemas
 * never get these tables (the tenant migrator skips "platform" statements).
 */
export const platform = snakeCase.schema('platform');

/** Features a tenant can turn on or off; each hides its app screens and closes its public API. */
export const TENANT_FEATURES = [
  'upasona',
  'pranayam',
  'ashtanga',
  'scripture',
  'daily',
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
  'events',
  'donations',
  'membership',
  'forum',
  'videos',
  'messaging',
] as const;
export type TenantFeature = (typeof TENANT_FEATURES)[number];

/** Staff roles a tenant may use; one turned off makes its holders plain users in that tenant. */
export const TENANT_STAFF_ROLES = ['super_admin', 'editor', 'moderator', 'content_reviewer'] as const;
export type TenantStaffRole = (typeof TENANT_STAFF_ROLES)[number];

export interface TenantContact {
  phone?: string;
  whatsapp?: string;
  email?: string;
  address?: string;
  website?: string;
  facebook?: string;
  mapUrl?: string;
}

export interface TenantBranding {
  /** Launcher / store name of a white-label build, and the app bar title. */
  appName: string;
  title?: LocalizedText;
  tagline?: LocalizedText;
  about?: LocalizedText;
  logoUrl?: string;
  iconUrl?: string;
  /** #rrggbb */
  primaryColor?: string;
  secondaryColor?: string;
  defaultLanguage?: 'bn' | 'en' | 'hi';
  contact?: TenantContact;
}

export interface TenantMessaging {
  sms: boolean;
  whatsapp: boolean;
  /** Moderators may message users (admins always can). */
  moderators: boolean;
  /** Country calling code used to turn local numbers (01…) into international ones for WhatsApp. */
  countryCode: string;
  /** Appended to messages, e.g. the organisation's name. */
  signature?: string;
}

export interface TenantBuild {
  androidPackage?: string;
  iosBundleId?: string;
}

export const TENANT_STATUS = ['provisioning', 'active', 'suspended'] as const;
export type TenantStatus = (typeof TENANT_STATUS)[number];

export const tenants = platform.table('tenants', {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  code: text().notNull().unique(),
  schemaName: text().notNull().unique(),
  name: text().notNull(),
  status: text().$type<TenantStatus>().notNull().default('provisioning'),
  branding: jsonb().$type<TenantBranding>().notNull(),
  features: jsonb().$type<Partial<Record<TenantFeature, boolean>>>().notNull().default({}),
  roles: jsonb().$type<Partial<Record<TenantStaffRole, boolean>>>().notNull().default({}),
  messaging: jsonb().$type<TenantMessaging>().notNull(),
  build: jsonb().$type<TenantBuild>().notNull().default({}),
  /** Listed on the tenant app's "find your organisation" screen. */
  discoverable: boolean().notNull().default(false),
  note: text(),
  lastMigration: text(),
  createdBy: uuid(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
export type Tenant = typeof tenants.$inferSelect;

export const featureOn = (t: Pick<Tenant, 'features'>, f: TenantFeature) => t.features[f] !== false;
export const roleOn = (t: Pick<Tenant, 'roles'>, r: string) => (t.roles as Record<string, boolean | undefined>)[r] !== false;
