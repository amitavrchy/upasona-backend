# API

The complete, typed reference is the OpenAPI 3 document:
- Live: `GET /docs` (Swagger UI) and `GET /docs-json`.
- Committed at [`openapi.json`](openapi.json). Regenerate it with `pnpm openapi:emit` after changing a route.

The admin and client web apps generate their TypeScript client from this file with `pnpm gen:api`. The Flutter app's models in `lib/data/` follow the same schemas. There are about 840 operations in all.

## Conventions
| Topic | Rule |
|---|---|
| Base URL | `PUBLIC_API_URL`, for example `https://api.dailyvediclife.site`. No version prefix: breaking changes get new routes. |
| Auth | `Authorization: Bearer <access token>`. Access tokens last 15 minutes. Refresh tokens rotate on every `POST /auth/refresh`; reusing an old one revokes the whole session family. |
| Who can call | Public routes need no token. User routes need any signed-in user. Admin routes (`/admin/**`) need a staff role with the module permission, for example `upasona:publish`. |
| Locale | `?lang=` wins, then `Accept-Language`, then the user's saved locale, then `bn`. Localized fields come back resolved to a single string per field, falling back to Bangla. Admin routes return the full `{ bn, en, hi, sa }` objects. |
| Validation | Bodies, queries and params are validated with Zod. A failure returns `400` with `details` listing each field issue. |
| Errors | Always `{ statusCode, error, message, errorCode?, details? }`. `errorCode` is a stable machine key, for example `chat_rate_limited`, `moderation_blocked` or `parental_gate_required`. |
| Pagination | Lists take `?limit=&cursor=` and return `{ items, nextCursor }`. Pass `nextCursor` back until it is `null`. |
| Idempotency | `POST /sync` requires an `Idempotency-Key` header. `POST /donations` accepts one. A retried request returns the first response. |
| Rate limits | Global per-IP limits, tighter limits on auth and donations, and per-user hourly quotas on chat and forum. Exceeding one returns `429` with `Retry-After`. |
| Media | Responses carry short-lived signed URLs (`*Url` fields), never raw bucket paths. Uploads use presigned `PUT` URLs from `POST /admin/media/uploads` (then `/admin/media/{id}/confirm`) or a feature's own `upload-url` route. |
| Content | Only `published` content appears on public routes. Every content item carries `license`, `attribution` and `source { name, url }` for display. |
| Time | Timestamps are ISO-8601 UTC. Calendar dates (`date`) are `YYYY-MM-DD` in the user's or region's time zone. |

## Route groups
| Area | User and public routes | Admin routes |
|---|---|---|
| Auth and account | `/auth/otp/request`, `/auth/otp/verify`, `/auth/google`, `/auth/apple`, `/auth/refresh`, `/auth/logout[-all]`, `/me`, `/me/export`, `DELETE /me` | `/admin/users`, `/admin/roles`, `/admin/audit` |
| Content (cross-module) | n/a | `/admin/content/types`, `/admin/content/review` (review queue), `/admin/content/translations[/summary]`, `PATCH /admin/content/translations/{entityType}/{id}` |
| Catalog and settings | `/regions`, `/sources`, `/settings` | `/admin/regions`, `/admin/sources`, `/admin/settings`, `/admin/media` |
| Notifications | `/notifications/devices`, `/notifications/prefs`, `/notifications/inbox` | `/admin/notifications/campaigns` (segments, schedule, A/B), templates, delivery log |
| Sync | `GET /sync?since=&domains=`, `POST /sync` | n/a |
| Upasona (3.1) | `/upasona/today`, `/upasona/schedule`, `/upasona/my-schedule`, `/upasona/logs`, `/upasona/skip`, `/upasona/history`, `/upasona/stats`, `/upasona/summary`, `/upasona/benefit-cards[/today]`, `/upasona/settings` | sessions, schedules (CSV import, copy-forward, calendar, validation), times by sunrise and sunset (`/admin/upasona/sun-times`), benefit cards, nudge templates, analytics |
| Pranayam (3.2) | `/pranayam/types`, `/pranayam/acknowledgements`, `/pranayam/sessions`, `/pranayam/history`, `/pranayam/stats` | types (levels, safety, media) |
| Ashtanga (3.3) | `/ashtanga/limbs`, `/ashtanga/days/{date}`, `/ashtanga/timers`, `/ashtanga/radar`, `/ashtanga/counters`, `/ashtanga/journal`, `/ashtanga/prompts/today` | limbs, items, prompts |
| Scripture (3.4) | `/scripture/texts`, chapters, whole text for offline (`/scripture/texts/{slug}/offline`), verses, search, plans, enrollments (pause, resume, catch-up), bookmarks, notes, reads, progress | texts, chapters, verses (CSV/JSON import), commentaries, plans |
| Sanskrit (3.5) | `/sanskrit/courses`, lessons, exercises (answer), tests (submit), SRS (`/srs/due`, `/srs/review`), word of the day, certificates (PDF, public verify), recordings upload | course builder: units, lessons (reorder), exercises, tests, words |
| Daily (3.6) | `/daily/today`, `/daily/widget` | mantras, motivational items, schedule queue, auto-fill |
| Library (3.7) | `/library/categories`, books, offline manifest, in-book search, position, bookmarks, recent | categories, books (upload, license), page-text indexing |
| Panjika (3.8) | `/panjika/day`, `/range`, `/month`, `/location`, `/upcoming`, `/festivals`, `/me/panjika/settings`, festival subscriptions | days (verified overrides, CSV), festivals, festival dates |
| Audio (3.9) | `/audio/albums`, tracks, popular, offline manifest, plays, `/me/audio/favorites`, `/me/audio/playlists` | albums, tracks |
| Chatbot (3.10) | `POST /chat/ask` (SSE or JSON), conversations, message feedback, flag | sites, crawl, documents, PDF upload, reindex, library sync, preview, answer log, review, stats, blocklist |
| Names (3.11) | `/names`, `/names/meta`, `/names/letters`, share links, `/me/names/favorites` | names (CSV import) |
| Quiz and gamification (3.12) | `/quiz/categories`, topics, daily, start, submit, history; `/me/gamification`; `/leaderboards/{sanskrit\|quiz}` | questions, categories, quizzes (schedule), badges |
| Kids (3.13) | `/kids/stories`, story quiz, parental gate (challenge, PIN), `/me/kids/progress`, `/me/kids/settings` | stories |
| Temples (3.14) | `/temples/nearby`, `/temples/map`, `/temples`, `/me/temples/favorites`, `/me/temples/submissions` | temples, submissions (approve, reject) |
| Pandits (3.14) | `/pandits`, availability, `POST /pandits/{id}/bookings`, `/me/pandit-bookings` (cancel, review); the pandit's own `/me/pandit/bookings/{id}/accept\|decline\|cancel\|complete` | pandits, bookings, reviews, link a user account |
| Donations (3.14) | `/donations/campaigns`, `/donations/payment-options`, `POST /donations` (method + transaction ID), status, receipt PDF, `/me/donations` | campaigns, donations (review queue), verify, reject, report (JSON or CSV), refund |
| Events (3.14) | `/events`, `/events/{id}/ics`, `PUT\|DELETE /events/{id}/rsvp`, `/me/events` | events, cancel, attendees |
| Membership | `/membership/options`, `/membership/committee`, `/me/membership` (apply, withdraw, payments, receipt) | `/admin/membership/members` (add, edit, delete, approve, status, remarks), `tags`, `tag-members`, `payments`, `sheet`, `collections` |
| Songothon | n/a | `/admin/songothon/dashboard`, `divisions`, `members/{id}/activity`, `members/{id}/purohit`, `purohits`, `committees` (members, activate, end, renew), `attendance`, `events/{id}/sessions/{date}` |
| Funds | n/a | `/admin/funds/summary`, `entries` (CSV export), `programs`, `campaigns`, `options` |
| Forum (3.14) | `/forum/categories`, posts, answers, accept, vote, report | moderation queue, reports, moderate, pin/lock, bans, categories, moderation terms |
| Videos | `/videos` (category, tradition, tag, language, `q` search, cursor), `/videos/categories`, `/videos/{id}` (stream, embed, download URLs, related), `/me/videos/favorites` (synced as `video_favorites`) | `/admin/videos` (upload or YouTube/Vimeo/HTTPS URL, workflow) |
| Analytics | `POST /analytics/events` (stored only with consent) | `/admin/dashboard/overview`, `engagement`, `funnels`, `popular`, `history` |
| Health | `/health` (liveness), `/ready` (database and Redis) | n/a |

## Example: sign in and fetch today's upasona
```bash
curl -X POST $API/auth/otp/request -H 'Content-Type: application/json' -d '{"channel":"email","destination":"me@example.com"}'
curl -X POST $API/auth/otp/verify  -H 'Content-Type: application/json' -d '{"channel":"email","destination":"me@example.com","code":"123456"}'
# → { "accessToken": "...", "refreshToken": "...", "user": { ... } }
curl $API/upasona/today -H "Authorization: Bearer $TOKEN" -H 'Accept-Language: en'
```
The code `123456` works only where `OTP_DEV_CODE` is set, which must never be the case in production.

## Example: ask the chatbot (SSE)
```bash
curl -N -X POST $API/chat/ask -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"question":"What does the Gita say about action?","traditions":["general"]}'
```
The stream emits events in this order:
1. `meta`: the conversation and message ids.
2. `delta`: text chunks.
3. `citation`: the source title, URL or page, and the cited text.
4. `replace`: sent only when the answer is withdrawn, for example because it had no citations.
5. `done`: the status, one of `answered`, `not_found`, `refused`, `blocked` or `error`.
