# Architecture decisions

"Confirmed" means the product owner chose it. "Default" means engineering chose it, as the brief allowed.

| # | Decision | Why | Status |
|---|---|---|---|
| 1 | Four separate repos: `upasona-backend`, `upasona-admin`, `upasona-client`, `upasona-mobile`, each a private GitHub repo | Independent apps, deploys and CI | confirmed |
| 2 | Client and admin are separate Next.js apps that generate their own typed client from this API's OpenAPI spec (`docs/openapi.json`) | No shared packages across repos. The spec is the contract | confirmed |
| 3 | The mobile app ID is `com.softvence.upasona` | Store and Firebase IDs can't change later | confirmed |
| 4 | Drizzle ORM through `@nestjs/drizzle` with the `pg` driver | First-party Nest integration, native pgvector type | default |
| 5 | `@nestjs/authentication` (JWT plus rotating refresh tokens stored in Postgres, `refresh_tokens` + `revoked_refresh_families`) and `@nestjs/authorization` policies | First-party. Tokens survive Redis flushes. Reuse of a refresh token revokes its whole family | default |
| 6 | Localized content is stored as JSONB `LocalizedText {bn, en, hi?, sa?}`, with bn as the default | One row per item. Missing translations are easy to list | default |
| 7 | Content workflow: `status` draft/review/approved/published, `publish_at`, `version`, and `content_versions` snapshots | A single workflow and versioning model for every module | default |
| 8 | Every content item has a `source_id` and a mandatory `license` | Copyright requirement. The UI shows the source label | default |
| 9 | Sync: last write wins on `client_updated_at`, tombstones, an `Idempotency-Key` on batches recorded in the `sync_batches` table (a replay returns the stored result) | Brief requirement. Safe to retry offline, and transactional with the writes | default |
| 10 | AES-256-GCM envelope encryption for journals and practice notes, with a per-user data key wrapped by `MASTER_KEY` | Encrypted at rest, and the key can move to a KMS later | default |
| 11 | The chatbot answers with Claude `claude-opus-5-5` using native document citations and server-side refusal fallbacks | Citations come from the source passages | default |
| 12 | Embeddings: Voyage AI behind `EmbeddingProvider`, stored as `vector(1024)` with an HNSW index | Anthropic has no embeddings API. Voyage is multilingual | confirmed |
| 13 | Below the similarity threshold the chatbot answers "not found" without calling the LLM, and an answer with zero citations is replaced by "not found" | Never fabricate | default |
| 14 | Panjika values are computed by `astronomy-engine` (`computed`) and can be overridden by admin or CSV (`verified`) | No paid API needed. Admins keep the final say | default |
| 15 | Leaderboards are Redis sorted sets, for quiz and Sanskrit only | Never rank upasona or yoga | default |
| 16 | Maps use OpenStreetMap tiles with a configurable tile URL | No key needed. Use a commercial provider for production traffic | default |
| 17 | Payments go through a gateway interface with Stripe, Razorpay, SSLCommerz and bKash adapters, in sandbox by default | A configurable gateway. Merchant keys are set at deploy | default |
| 18 | SMS goes through an `SmsSender` interface: console in dev, gateway by env | Dev needs no SMS vendor | default |
| 19 | One commit per milestone, pushed to GitHub | Reviewable progress | confirmed |
| 20 | Recurring jobs (scheduled publishing, nudges, re-crawls) are BullMQ job schedulers, not `@nestjs/schedule` with locks | Each job runs exactly once across replicas, and the jobs are visible in Redis | default |
| 21 | The cache is an in-house `RedisCache` (`get/set/wrap/delPrefix`) on ioredis, not `@nestjs/cache-manager` | Prefix invalidation for content lists, and one Redis client | default |
| 22 | Local S3 is SeaweedFS (`chrislusf/seaweedfs server -s3`), not MinIO | MinIO images were unavailable from the registries. Production uses any S3-compatible store | default |
| 23 | Local compose maps Postgres to 5433 and Redis to 6380 | Avoids clashing with a locally installed Postgres or Redis on the default ports | default |
| 24 | Per-user timed pushes (upasona backup alarm, pre-reminder, missed nudge, and later mantra/study/event reminders) are delayed BullMQ jobs whose id includes the fire time; the handler re-checks state before sending | Exact timing without a per-minute scan; a changed setting turns stale jobs into no-ops | default |
| 25 | Ashtanga's Pranayama limb is computed from pranayam sessions, not stored twice | One source of truth, so the auto-link can't drift | default |
| 26 | Strong pranayam types (Kapalbhati, Bhastrika) need a stored acknowledgement before a session is saved (HTTP 428 otherwise) | Brief requires stronger warnings; the server enforces it for every client | default |
| 27 | Upasona streak counts days with at least one completed session; a separate full-day streak counts green days | Gentle by default, still shows full-practice runs | default |
| 28 | Out-of-scope guard: library categories/books and quiz categories reject titles naming Puran, Puja vidhi, Vrata katha, Rashifal/Jyotish/Kundali, Japa, Shraddha/Tarpan/Antyeshti (multi-script term list) | The brief excludes these; the server refuses them for every client | default |
| 29 | XP, badges and leaderboards only take `sanskrit` or `quiz` sources (enum); boards are Redis sorted sets (all-time + ISO week) rebuilt nightly from `xp_events` | Never rank upasona or yoga; Redis can be flushed safely | default |
| 30 | Daily content resolves in order: explicit assignment, then an item pinned to the date, then the least-recently-used pool item (auto-fill) | Admins schedule ahead; the app never shows an empty day | default |
| 31 | A reading plan with fewer verses than days shrinks to its content length | No empty plan days | default |
| 32 | Sanskrit certificates are generated server-side with pdf-lib and bundled Noto fonts (OFL, `assets/fonts`), verifiable by code | Bengali/Devanagari names render correctly; no external service | default |
| 33 | Flashcard scheduling is SM-2 on the server, synced to clients as the `sanskrit_srs` domain | Same schedule on every device | default |
| 34 | Panjika: tithi from Moon–Sun elongation at local sunrise, nakshatra from the sidereal Moon (Lahiri ayanamsa), Rahu kaal as the weekday's eighth of daytime; a vriddhi tithi marks only its first day, a kshaya tithi marks the day it falls in | Standard sunrise-based panjika rules; admins can override any day for tradition-specific dates | default |
| 35 | Panjika days are cached in `panjika_days` per region (precomputed 90 days ahead nightly); admin corrections are `verified` and never recomputed; custom coordinates are computed live | Fast reads, admin keeps the final say, diaspora users get their own place | default |
| 36 | Festivals hold only name, short description and dates (global or per region; a regional date within 45 days replaces the global one); text naming puja procedures is refused | Brief: festival dates only, no puja vidhi | default |
| 37 | Baby-name nakshatra/rashi tags are filled from the traditional starting syllables (namakshara) unless the admin sets them | Brief asks for these filters; no horoscope is computed | default |
| 38 | Kids parental gate: an adult arithmetic challenge or a family PIN (scrypt, 5 tries then a 15-minute lock) issues a 10-minute token bound to the user; kids settings need it | Store guidance for kids' sections; the server enforces it | default |
| 39 | Deletions sync: REST deletes write a tombstone, and sync push accepts `{ id, deleted: true }` for deletable domains | Without it, a deletion on one device never reached the others | default |
| 40 | Correlated subqueries reference outer columns through `ref(column)` (table-qualified) | Drizzle renders a bare `"id"` in single-table selects, which binds to the subquery's own table | default |
| 41 | Admin bulk actions: `POST /admin/<type>/transition` moves many items through each workflow step (every step permission-checked); imports take `defaults` (e.g. license, source) for all rows | Bulk import of hundreds of items must be publishable without one-by-one clicks | default |
| 42 | Chatbot retrieval uses Voyage `voyage-3.5` embeddings (1024 dims) in pgvector with an HNSW cosine index; without a key, a local hashed embedding keeps dev/tests working | User chose Voyage AI; local fallback avoids a hard dependency in CI | user choice |
| 43 | Below `RAG_MIN_SIMILARITY` (0.45) the bot answers "not found" without calling the model; an answer with zero citations is also replaced by "not found"; a refusal discards any partial text | Brief: approved sources only, no fabrication | default |
| 44 | Answers come from `claude-opus-5-5` (adaptive thinking, effort `low`, server-side fallbacks), with passages sent as `search_result` blocks with citations enabled; streamed to clients as SSE (`meta`, `delta`, `citation`, `replace`, `done`) or as JSON with `stream: false` | Citations give the source and page; SSE gives fast first text | default |
| 45 | Crawler: allowlisted sites and path prefixes only, robots.txt per RFC 9309 (missing → allowed, unreachable → nothing crawled), Crawl-delay or `CRAWL_DELAY_MS` (whichever is longer), its own user agent, 2 MB page cap, pages now disallowed are removed; re-crawl every `recrawlDays` | Brief: robots-compliant ingestion from 2–3 approved sites | default |
| 46 | Published library books and admin-uploaded PDFs are indexed per page (citations carry the page); unpublished books leave the index every 30 minutes | Brief: app PDFs are approved sources | default |
| 47 | Abuse filter before retrieval: prompt-injection phrases, the out-of-scope term list, the admin keyword/regex blocklist, spam patterns; 30 questions per user per hour (`CHAT_MAX_QUESTIONS_PER_HOUR`) | Brief: rate limits and abuse filter | default |
| 48 | Sync pull cursors come from the database clock, and each pull re-reads a 5-second overlap | App and DB clocks differ slightly, and late commits could otherwise be missed; re-delivery is idempotent | default |
