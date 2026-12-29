# ER diagram

These diagrams show the main tables, their keys and how they relate, one diagram per domain. Columns are trimmed to the ones that matter for the relationships. The full definitions are in each module's `*.schema.ts`, and the generated SQL is in `drizzle/`.

**Columns shared by every content table** (the `contentColumns()` helper):
- `status`: draft, review, approved, published or archived.
- `publishAt`, `publishedAt` and `version`.
- `sourceId`, a foreign key to `sources`.
- `license` (required) and `attribution`.
- `createdBy` and `updatedBy`, foreign keys to `users`.
- `createdAt` and `updatedAt`.

**User-owned rows that sync across devices** carry a client-generated UUID `id`, `clientUpdatedAt` (used for last-write-wins) and `updatedAt`.

## Core
```mermaid
erDiagram
  regions ||--o{ users : "home region"
  users ||--o{ auth_identities : has
  users ||--o{ refresh_tokens : has
  users ||--o{ devices : registers
  users ||--|| notification_prefs : has
  users ||--o{ notification_log : receives
  users ||--o{ data_exports : requests
  users ||--o{ audit_log : performs
  media_assets }o--|| users : "uploaded by"
  notification_campaigns ||--o{ notification_log : sends
  users ||--o{ sync_batches : pushes
  users ||--o{ sync_tombstones : owns

  regions {
    uuid id PK
    text code UK
    jsonb name
    text timezone
    float latitude
    float longitude
  }
  users {
    uuid id PK
    text email UK
    text phone UK
    enum role
    enum locale
    uuid regionId FK
    bool analyticsConsent
    text dataKeyWrapped
  }
  role_permissions {
    enum role PK
    text module PK
    text_arr actions
  }
  sources {
    uuid id PK
    text name
    text url
    text license
    text attribution
  }
  content_versions {
    uuid id PK
    text entityType
    uuid entityId
    int version
    text status
    jsonb snapshot
  }
  audit_log {
    bigint id PK
    uuid actorId FK
    text action
    text entityType
    text entityId
    jsonb diff
  }
  notification_prefs {
    uuid userId PK
    jsonb categories
    time quietHoursStart
    time quietHoursEnd
    jsonb windows
  }
  notification_campaigns {
    uuid id PK
    jsonb segment
    jsonb variants
    enum status
    timestamptz scheduledAt
  }
```

## Daily practice: upasona, pranayam, ashtanga
```mermaid
erDiagram
  regions ||--o{ upasona_schedules : "30-day schedule"
  upasona_sessions ||--o{ upasona_schedules : "used by"
  upasona_sessions ||--o{ upasona_logs : completed
  users ||--o{ upasona_logs : logs
  users ||--|| upasona_user_settings : has
  users ||--o{ pranayam_logs : logs
  users ||--o{ pranayam_acknowledgements : accepts
  users ||--o{ ashtanga_days : tracks
  users ||--o{ journal_entries : "writes (encrypted)"

  upasona_sessions {
    uuid id PK
    text slug UK
    enum slot
    jsonb title
    jsonb lyrics
    text audioKey
  }
  upasona_schedules {
    uuid id PK
    uuid regionId FK
    date date
    enum slot
    time time
    uuid sessionId FK
  }
  upasona_benefit_cards {
    uuid id PK
    jsonb title
    jsonb quote
    text reference
    int weight
  }
  upasona_nudge_templates {
    uuid id PK
    text kind
    enum slot
    jsonb title
    jsonb body
  }
  upasona_logs {
    uuid id PK
    uuid userId FK
    date date
    enum slot
    text status
    bool auto
  }
  pranayam_types {
    uuid id PK
    text slug UK
    enum warningLevel
    text technique
    jsonb levels
  }
  pranayam_logs {
    uuid id PK
    uuid userId FK
    text typeSlug
    text level
    int rounds
    text noteEncrypted
  }
  ashtanga_limbs {
    uuid id PK
    enum limb UK
    jsonb description
  }
  ashtanga_items {
    uuid id PK
    enum limb
    text key
  }
  ashtanga_days {
    uuid id PK
    uuid userId FK
    date date
    text_arr yama
    text_arr niyama
    int asanaMinutes
  }
  journal_entries {
    uuid id PK
    uuid userId FK
    date date
    text bodyEncrypted
  }
```

## Scripture, daily content and library
```mermaid
erDiagram
  scripture_texts ||--o{ scripture_chapters : has
  scripture_chapters ||--o{ scripture_verses : has
  scripture_verses ||--o{ scripture_commentaries : has
  reading_plans ||--o{ reading_plan_days : has
  scripture_texts ||--o{ reading_plan_days : "range in"
  users ||--o{ plan_enrollments : enrolls
  reading_plans ||--o{ plan_enrollments : "enrolled in"
  users ||--o{ verse_bookmarks : saves
  users ||--o{ verse_notes : writes
  scripture_verses ||--o{ verse_bookmarks : "related"
  daily_mantras ||--o{ daily_assignments : "assigned to date"
  motivational_items ||--o{ daily_assignments : "assigned to date"
  library_categories ||--o{ library_books : contains
  library_books ||--o{ library_book_pages : "text per page"
  users ||--o{ library_positions : "last read"
  users ||--o{ library_bookmarks : saves

  scripture_texts {
    uuid id PK
    text slug UK
    enum kind
    enum tradition
  }
  scripture_verses {
    uuid id PK
    uuid textId FK
    int chapter
    int number
    int sortKey
    text devanagari
    jsonb translation
  }
  scripture_commentaries {
    uuid id PK
    uuid verseId FK
    text author
    enum tradition
    jsonb body
  }
  reading_plan_days {
    uuid id PK
    uuid planId FK
    int day
    uuid textId FK
    int fromSortKey
    int toSortKey
  }
  plan_enrollments {
    uuid id PK
    uuid userId FK
    uuid planId FK
    text status
    int offsetDays
    int_arr completedDays
  }
  daily_mantras {
    uuid id PK
    text sanskrit
    jsonb meaning
    date scheduledDate UK
  }
  library_books {
    uuid id PK
    text slug UK
    uuid categoryId FK
    text pdfKey
    text language
  }
```

## Learning: Sanskrit, quiz, gamification, kids
```mermaid
erDiagram
  sanskrit_courses ||--o{ sanskrit_units : has
  sanskrit_units ||--o{ sanskrit_lessons : has
  sanskrit_lessons ||--o{ sanskrit_exercises : has
  sanskrit_tests ||--o{ sanskrit_exercises : has
  sanskrit_courses ||--o{ sanskrit_tests : has
  users ||--o{ sanskrit_lesson_progress : completes
  users ||--o{ sanskrit_attempts : answers
  users ||--o{ sanskrit_test_attempts : takes
  users ||--o{ sanskrit_srs : reviews
  users ||--o{ sanskrit_certificates : earns
  quiz_categories ||--o{ quiz_questions : groups
  quiz_categories ||--o{ quizzes : groups
  quizzes ||--o{ quiz_attempts : "attempted in"
  users ||--o{ quiz_attempts : takes
  users ||--o{ xp_events : earns
  badges ||--o{ user_badges : "awarded as"
  users ||--o{ user_badges : holds
  kids_stories ||--o{ kids_progress : "read in"
  users ||--o{ kids_progress : tracks
  users ||--|| kids_settings : "parental gate"

  sanskrit_exercises {
    uuid id PK
    uuid lessonId FK
    uuid testId FK
    enum type
    jsonb data
  }
  sanskrit_words {
    uuid id PK
    text devanagari
    date scheduledDate UK
  }
  quiz_questions {
    uuid id PK
    uuid categoryId FK
    enum difficulty
    jsonb options
    int correctIndex
  }
  quizzes {
    uuid id PK
    text slug UK
    text kind
    uuid_arr questionIds
    date scheduledDate UK
  }
  xp_events {
    uuid id PK
    uuid userId FK
    enum source
    int amount
    text refType
    text refId
    date date
  }
  badges {
    uuid id PK
    text slug UK
    jsonb rule
  }
  kids_stories {
    uuid id PK
    text slug UK
    jsonb pages
    jsonb moral
    jsonb quiz
  }
```
Leaderboards are Redis sorted sets fed by `xp_events`, which accepts only `sanskrit` and `quiz` as sources.

## Calendar, audio and names
```mermaid
erDiagram
  regions ||--o{ panjika_days : "computed per region"
  festivals ||--o{ festival_dates : "dated (global or regional)"
  regions ||--o{ festival_dates : "related"
  users ||--|| panjika_user_settings : has
  users ||--o{ festival_subscriptions : subscribes
  festivals ||--o{ festival_subscriptions : "related"
  audio_albums ||--o{ audio_tracks : contains
  users ||--o{ audio_playlists : owns
  users ||--o{ audio_favorites : likes
  users ||--o{ audio_plays : plays
  baby_names ||--o{ name_favorites : "related"
  users ||--o{ name_favorites : saves
  users ||--o{ name_shares : shares

  panjika_days {
    uuid regionId FK
    date date
    smallint tithi
    smallint nakshatra
    timestamptz sunrise
    timestamptz rahuKaalStart
    text_arr special
    text source
  }
  festivals {
    uuid id PK
    text slug UK
    jsonb name
    text kind
    enum tradition
  }
  festival_dates {
    uuid id PK
    uuid festivalId FK
    uuid regionId FK
    date date
    date endDate
  }
  audio_tracks {
    uuid id PK
    uuid albumId FK
    text slug UK
    text audioKey
    jsonb lyrics
  }
  baby_names {
    uuid id PK
    text latin
    text gender
    smallint_arr nakshatras
    smallint_arr rashis
  }
```

## Chatbot
```mermaid
erDiagram
  chat_sites ||--o{ chat_documents : crawled
  library_books ||--o{ chat_documents : indexed
  chat_documents ||--o{ chat_chunks : split
  users ||--o{ chat_conversations : has
  chat_conversations ||--o{ chat_messages : contains

  chat_sites {
    uuid id PK
    text baseUrl
    text_arr allowedPaths
    bool enabled
    int recrawlDays
  }
  chat_documents {
    uuid id PK
    text kind
    uuid siteId FK
    uuid libraryBookId FK
    text url
    enum tradition
    text license
  }
  chat_chunks {
    uuid id PK
    uuid documentId FK
    int ordinal
    text text
    vector embedding
    int page
    enum tradition
  }
  chat_messages {
    uuid id PK
    uuid conversationId FK
    uuid userId FK
    text question
    text answer
    text status
    jsonb citations
    smallint feedback
    bool flagged
  }
  chat_blocklist {
    uuid id PK
    text pattern
    text kind
    bool enabled
  }
```

## Community
```mermaid
erDiagram
  regions ||--o{ temples : "related"
  temples ||--o{ temple_submissions : "corrections"
  users ||--o{ temple_submissions : submits
  users ||--o{ temple_favorites : saves
  temples ||--o{ temple_favorites : "related"
  users |o--o| pandits : "pandit account"
  pandits ||--o{ pandit_bookings : receives
  users ||--o{ pandit_bookings : requests
  pandit_bookings ||--o| pandit_reviews : reviewed
  temples ||--o{ donation_campaigns : "beneficiary of"
  donation_campaigns ||--o{ donations : receives
  users ||--o{ donations : gives
  donations ||--o{ donation_events : "gateway events"
  temples ||--o{ community_events : hosts
  community_events ||--o{ event_rsvps : "related"
  users ||--o{ event_rsvps : rsvps
  forum_categories ||--o{ forum_posts : contains
  forum_posts ||--o{ forum_answers : has
  users ||--o{ forum_posts : writes
  users ||--o{ forum_votes : casts
  users ||--o{ forum_reports : files
  users ||--o| forum_bans : "may have"
  users ||--o| memberships : "is a member"
  regions |o--o{ memberships : "division"
  member_roles |o--o{ memberships : "position"
  memberships ||--o{ member_payments : pays
  memberships ||--o{ member_dues : owes
  memberships ||--o{ member_remarks : "staff notes"
  memberships ||--o{ member_tag_links : tagged
  member_tags ||--o{ member_tag_links : "related"
  regions |o--o{ committees : "null = central"
  committees ||--o{ committee_members : "term"
  memberships ||--o{ committee_members : serves
  community_events ||--o{ event_sessions : "one per date"
  event_sessions ||--o{ event_attendance : roll
  community_events |o--o{ fund_entries : "programme"
  donation_campaigns |o--o{ fund_entries : "charity spending"
  regions |o--o{ fund_entries : "null = central"

  temples {
    uuid id PK
    text slug UK
    float latitude
    float longitude
    jsonb aratiTimes
    bool verified
  }
  pandits {
    uuid id PK
    uuid userId FK
    jsonb services
    jsonb weeklyHours
    text timezone
    real ratingAvg
  }
  pandit_bookings {
    uuid id PK
    uuid panditId FK
    uuid userId FK
    timestamptz startsAt
    timestamptz endsAt
    text status
  }
  donations {
    uuid id PK
    uuid campaignId FK
    bigint amount
    text currency
    text gateway
    text status
    text receiptNo UK
  }
  donation_events {
    uuid id PK
    text gateway
    text eventId
    uuid donationId FK
  }
  community_events {
    uuid id PK
    text slug UK
    timestamptz startsAt
    int capacity
    timestamptz cancelledAt
  }
  committees {
    uuid id PK
    uuid regionId FK
    text status
  }
  fund_entries {
    uuid id PK
    text kind
    text category
    bigint amount
    date occurredOn
    uuid regionId FK
    uuid eventId FK
    uuid campaignId FK
  }
  event_rsvps {
    uuid eventId PK
    uuid userId PK
    text status
    smallint guests
  }
  forum_posts {
    uuid id PK
    uuid categoryId FK
    uuid userId FK
    text status
    int score
    int answerCount
    uuid acceptedAnswerId
  }
  moderation_terms {
    uuid id PK
    text pattern
    text category
    text action
  }
```

## Analytics
```mermaid
erDiagram
  analytics_daily {
    date date PK
    int dau
    int wau
    int mau
    int newUsers
  }
  analytics_events {
    uuid id PK
    text name
    text actor
    text platform
    jsonb props
    timestamptz occurredAt
  }
```
`analytics_events.actor` is a keyed hash of the user or device id, never the raw id, and rows are kept for 180 days. Daily active user counts live in Redis HyperLogLogs (`an:dau:<date>`) until the nightly roll-up.
