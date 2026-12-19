import type { TenantFeature } from '../../modules/tenants/tenants.schema.js';

/** First path segment of the public (non-admin) API → the feature that owns it. */
const PUBLIC_PREFIXES: Record<string, TenantFeature> = {
  upasona: 'upasona',
  pranayam: 'pranayam',
  ashtanga: 'ashtanga',
  scripture: 'scripture',
  daily: 'daily',
  library: 'library',
  panjika: 'panjika',
  audio: 'audio',
  sanskrit: 'sanskrit',
  quiz: 'quiz',
  chat: 'chatbot',
  names: 'names',
  kids: 'kids',
  temples: 'temples',
  pandits: 'pandits',
  events: 'events',
  donations: 'donations',
  membership: 'membership',
  forum: 'forum',
  videos: 'videos',
};

/** Admin API prefixes that only exist for a feature (content admin stays open so it can be prepared). */
const ADMIN_PREFIXES: Record<string, TenantFeature> = {
  messaging: 'messaging',
};

/** The feature a request path belongs to, or null for core routes (auth, me, sync, notifications…). */
export function featureOfPath(path: string): TenantFeature | null {
  const parts = path.split('?')[0].split('/').filter(Boolean);
  if (parts[0] === 'admin') return ADMIN_PREFIXES[parts[1] ?? ''] ?? null;
  if (parts[0] === 'me') return PUBLIC_PREFIXES[parts[1] ?? ''] ?? null;
  return PUBLIC_PREFIXES[parts[0] ?? ''] ?? null;
}

/**
 * Content copied from the main app into a new tenant, by feature. `base` always goes along
 * (regions, sources and media other content points at). Organisation data — members,
 * donations, events, forum posts — is never copied.
 */
export const CONTENT_TABLES: Partial<Record<TenantFeature | 'base', string[]>> = {
  base: ['regions', 'sources', 'media_assets', 'badges'],
  upasona: ['upasona_sessions', 'upasona_schedules', 'upasona_benefit_cards', 'upasona_nudge_templates'],
  pranayam: ['pranayam_types'],
  ashtanga: ['ashtanga_limbs', 'ashtanga_items', 'ashtanga_prompts'],
  scripture: ['scripture_texts', 'scripture_chapters', 'scripture_verses', 'scripture_commentaries', 'reading_plans', 'reading_plan_days'],
  daily: ['daily_mantras', 'motivational_items', 'daily_assignments', 'conduct_items'],
  library: ['library_categories', 'library_books', 'library_book_pages'],
  panjika: ['festivals', 'festival_dates', 'panjika_days'],
  audio: ['audio_albums', 'audio_tracks'],
  sanskrit: ['sanskrit_courses', 'sanskrit_units', 'sanskrit_lessons', 'sanskrit_tests', 'sanskrit_exercises', 'sanskrit_words'],
  quiz: ['quiz_categories', 'quizzes', 'quiz_questions'],
  chatbot: ['chat_sites', 'chat_documents', 'chat_chunks', 'chat_blocklist'],
  names: ['baby_names'],
  kids: ['kids_stories'],
  temples: ['temples'],
  pandits: ['pandits'],
  forum: ['forum_categories', 'moderation_terms'],
  videos: ['videos'],
};
