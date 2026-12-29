# Architecture

## System overview
```mermaid
flowchart LR
  subgraph Clients
    M[upasona-mobile<br/>Flutter]
    W[upasona-client<br/>Next.js PWA]
    A[upasona-admin<br/>Next.js]
  end
  M & W & A -->|REST + JWT| API[upasona-backend<br/>NestJS]
  API --> PG[(PostgreSQL + pgvector)]
  API --> R[(Redis)]
  API --> Q[BullMQ workers]
  Q --> R
  API --> S3[(S3 / MinIO)]
  Q --> FCM[FCM / APNs]
  Q --> V[Voyage embeddings]
  API --> C[Claude API]
  M -.local alarms.-> OS[AlarmManager / UNNotifications]
```

## Repositories
Daily Vedic Life ships as four repositories, still named after its first name, Upasona. They share no code: the backend publishes `docs/openapi.json`, and each client generates or hand-writes its own typed client from it.

| Repo | Role |
|---|---|
| `upasona-backend` | This NestJS API, background workers and scheduled jobs |
| `upasona-admin` | Next.js admin panel (RBAC, content workflow, dashboard) |
| `upasona-client` | Next.js PWA for users on the web |
| `upasona-mobile` | Flutter app (Android and iOS), offline-first with native alarms |

## Process layout
One Node process serves HTTP and runs the BullMQ workers. Scale it horizontally: recurring jobs are BullMQ job schedulers (`upsertJobScheduler`), so each run executes once across all instances, and queue jobs are spread over the instances. Every job retries with backoff.

| Queue / job | What it does |
|---|---|
| `notifications` | Push (FCM), email and inbox delivery that respects categories, windows, quiet hours and the daily cap; admin campaigns (segment resolution, A/B variants) |
| `reminders` | Delayed per-user jobs (`RemindersService.schedule(kind, key, fireAt)`): upasona pre-reminders and nudges, plan reminders, panjika and event reminders, pandit booking reminders |
| `ingestion` | Crawl allowlisted sites, chunk, embed and index; PDF indexing |
| `privacy` | Builds data-export archives |
| `scheduler` | Nightly panjika precompute, daily-content auto-fill, analytics roll-up and retention purge, donation reconciliation (15 min), pandit housekeeping (hourly), event reminder planning (hourly), re-crawls |

## Source layout
```
src/
  config/          env schema (Zod), validated at boot
  db/              Drizzle setup, shared columns, core schema, migrate and seed scripts
  common/          cross-cutting building blocks (below)
  modules/         one folder per feature: schema, service, controllers, admin CRUD, tests
  feature-modules.ts  the list of product modules wired into AppModule
```
Each feature module owns its tables (`*.schema.ts`), public and user controllers, an admin controller built with `createAdminCrudController`, and registrations for sync, privacy export and scheduled jobs.

## Cross-cutting building blocks
| Concern | Where | How |
|---|---|---|
| Authentication | `modules/auth` | Email/phone OTP, Google and Apple ID tokens; short-lived JWT access tokens and rotating refresh tokens (reuse revokes the whole family) |
| Authorization | `modules/rbac` | Roles `super_admin`, `editor`, `moderator`, `content_reviewer`, `user`; a per-module action matrix (`read`, `write`, `review`, `publish`, `delete`) editable by super admins; `@AdminAccess(module, action)` on every admin route |
| Content workflow | `common/content` | `draft → review → approved → published` (plus `archived`), scheduled `publishAt`, a version snapshot per change in `content_versions`, and mandatory `sourceId` / `license` / `attribution` on every content table |
| Admin CRUD | `common/content/admin-crud.factory.ts` | List/search/filter, create, update, delete, workflow transitions, bulk transitions, CSV/JSON import (dry run with a per-row report) and export, for every content type |
| Audit | `common/audit` | An interceptor records every admin write: actor, action, entity, before/after diff, IP |
| Localization | `common/localized.ts`, `common/i18n` | Content fields are JSONB `{ bn, en?, hi?, sa? }` (bn required); responses pick the request locale with a bn fallback; server messages come from `catalogs.ts` |
| Sync | `modules/sync` | `GET /sync?since=&domains=` returns changed rows and tombstones per domain plus a `serverTime` for the next pull; `POST /sync` pushes batches under an `Idempotency-Key`; conflicts resolve last-write-wins on `clientUpdatedAt` |
| Encryption | `common/crypto` | Journals and practice notes are encrypted with a per-user AES-256-GCM key, itself wrapped by `MASTER_KEY` |
| Privacy | `modules/privacy` | Each module registers an exporter; `POST /me/export` builds a JSON archive; `DELETE /me` erases the account |
| Caching | `common/redis` | `RedisCache.wrap` caches public reads under `pub:<module>:*`; admin writes clear the module prefix |
| Rate limits | `common/http/rate-limit.module.ts` | Global throttler in Redis; tighter limits on OTP and auth routes and on starting a donation; per-user hourly quotas for chat questions and forum posts |
| Moderation | `common/moderation` | Shared text filter (threats, admin terms, links, spam patterns, out-of-scope topics) for forum posts, answers and pandit reviews |
| Scope guard | `common/scope/out-of-scope.ts` | Refuses titles and categories naming excluded topics (Puran, puja vidhi, vrata katha, Jyotish, japa counter, Shraddha and related rites) |
| Media | `modules/media` | Presigned S3 uploads and signed download URLs (optionally behind `CDN_BASE_URL`) |

## Request path
```mermaid
sequenceDiagram
  participant C as Client
  participant API as NestJS
  participant G as Guards
  participant S as Service
  participant R as Redis
  participant DB as Postgres
  C->>API: HTTPS request (Bearer JWT, Accept-Language)
  API->>G: helmet, CORS, throttler, auth, RBAC
  G->>S: validated input (Zod)
  S->>R: cache lookup (public reads)
  alt cache miss
    S->>DB: Drizzle query
    S->>R: store
  end
  S-->>C: JSON (localized, signed media URLs)
  Note over API: admin writes are audited and clear the module cache
```

## Chatbot (RAG)
```mermaid
flowchart LR
  Sites[Allowlisted sites] -->|robots.txt-compliant crawl| Chunk
  PDFs[Library and uploaded PDFs] --> Chunk
  Chunk[Chunks of ~1800 chars<br/>250 overlap] --> Embed[Voyage embeddings]
  Embed --> Vec[(pgvector HNSW)]
  Q[User question] --> Filter[Abuse and scope filter]
  Filter --> Retrieve[Top-K above similarity threshold<br/>+ tradition filter]
  Vec --> Retrieve
  Retrieve -->|no passages| NF[Not-found reply]
  Retrieve --> Claude[claude-opus-5-5<br/>search_result blocks + citations]
  Claude -->|zero citations or refusal| NF
  Claude --> SSE[SSE stream with citations]
```

## Organisations (multi-tenant)
Besides the main app, the platform hosts organisations (temples, committees), each with its own app (the mobile `lib/main_tenant.dart`) and completely separate data.

- **Registry:** `platform.tenants` holds each organisation's code, status, branding (name, title, tagline, about, logo, colours, contact), feature switches, allowed staff roles, messaging settings and white-label build values. Super admins manage it under `admin/tenants`.
- **Data:** every organisation has its own Postgres schema `t_<code>` with every table. `TenantMiddleware` reads `X-Tenant` (or `?tenant=`), checks the organisation (404 `tenant_unknown`, 403 `tenant_suspended`, 404 `feature_off` for a switched-off feature's routes) and runs the request in an `AsyncLocalStorage` context. The injected database is a proxy (`DbRouter`) that sends each query to a per-organisation pool whose connections use `search_path=t_<code>,public`; Redis keys get a `t:<code>:` prefix the same way. Services need no changes.
- **Auth:** access tokens carry the organisation (`tn`) and work only there. No main-app account reaches an organisation's data, not even a Super Admin: the platform manages the registry (create, features, roles, first admin) and sees only head counts; the organisation's own staff run it. Accounts mirrored in by an older version are disabled by every tenant migration. A staff role the organisation turned off counts as a plain user there.
- **Files:** an organisation's uploads live under `t/<code>/` in the bucket. `MediaService.readable` refuses another organisation's files and the main app's private files (exports, avatars, users' own files); content copied from the main app keeps its shared files.
- **Jobs:** queued jobs carry the organisation and restore its context; scheduled tasks run for the main app and then for every active organisation.
- **Migrations:** `db:migrate` migrates the main schema and then replays the same migrations into each organisation's schema (recorded in `t_<code>.__tenant_migrations`). A new organisation can copy chosen content (scripture, panjika and so on) from the main app; only empty tables are filled.
- **Messaging:** staff message people through their own phone. The app opens `sms:` or `wa.me` with the number and text filled in; no SMS or WhatsApp API is used, and the server only logs what was opened (`admin/messaging`).

## Payments (donations)
There is no payment gateway. The donor sends money to one of the app's accounts (`donations.paymentAccounts`) and reports the method and transaction ID. The donation stays `pending` until staff with `payments: review` (moderators, editors, Super Admins) find it in the statement and verify it, with the amount that arrived, or reject it with a reason the donor sees. A transaction ID can have one live claim per method. Receipt numbers (`UPS-YYYY-######`) come from a database sequence when a donation is verified. Membership dues work the same way.

## Songothon (organisation CRM)
Modules `membership`, `songothon` and `funds` together run the organisation: members with tags, remarks and roles; committees by term; attendance; purohits; and accounts.

- **Scope:** an account with `users.scope_region_id` works for one division. Services call `divisionOf` for reads, `writeDivision` for new records and `centralOnly` for actions that reach everyone. Another division's record answers 404 or 403.
- **Member activity:** `GET /admin/songothon/members/{id}/activity` reads what the member recorded in the app (upasona logs and the daily conduct checklist) with their participation, giving and positions. Journals and notes stay encrypted and are never shown; bookings are only counted.
- **Accounts:** `FundsService` builds one ledger from verified dues, donations, programme contributions and `fund_entries`. Balance, monthly and yearly totals, programme budgets and charity balances all come from it. A record belongs to the division in `region_id`, or to central when that is null.

## Analytics
Daily and monthly active users are counted with Redis HyperLogLog, recorded on authenticated requests, so there are no per-user rows. Product events (`POST /analytics/events`) are stored only with consent, under a keyed-hash pseudonym, and purged after 180 days. A nightly job rolls the counts into `analytics_daily` for the admin dashboard.
