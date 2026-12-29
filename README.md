# Daily Vedic Life Backend

This is the NestJS 12 REST API for **Daily Vedic Life** (formerly Upasona) by Bangladesh Agniveer, a daily Hindu spiritual companion for Bangladesh, India and the diaspora. It serves three apps:
- the mobile app (`upasona-mobile`)
- the client web app (`upasona-client`)
- the admin panel (`upasona-admin`)

**Stack:** NestJS 12 (ESM), PostgreSQL 16 + pgvector, Drizzle ORM, Redis, BullMQ, S3-compatible storage, Firebase Cloud Messaging, Claude (chatbot answers) and Voyage (embeddings).

## What it covers
| Area | Modules |
|---|---|
| Daily practice | Upasona (morning and evening schedules per region, streaks, nudges), Pranayam (guided types with safety levels), Ashtanga (eight limbs, encrypted journal) |
| Study | Gita and Upanishads (verses, commentary, reading plans), Sanskrit LMS (lessons, five exercise types, SRS, tests, certificates), daily mantra, PDF library |
| Calendar and media | Panjika (tithi, nakshatra, sunrise, Rahu kaal, festival dates), bhajan player (albums, playlists, offline manifest) |
| Assistant | A RAG chatbot over approved sources only: robots-compliant crawling, cited answers, not-found when unsure |
| Family | Baby names (letter, nakshatra and rashi filters), kids' stories with a parental gate, quizzes with XP, badges and leaderboards (quiz and Sanskrit only) |
| Community | Temple finder, pandit booking, donations (bKash, Nagad, bank transfer by transaction ID, checked by staff) with receipts, events with RSVPs, a moderated forum |
| Platform | OTP plus Google and Apple sign-in, RBAC (4 staff roles), content workflow with source and license on every item, audit log, offline sync (last write wins), encryption, data export and delete, notification preferences and campaigns, consent-based analytics |

Out of scope by design, with titles naming these topics refused: Puran, puja vidhi, vrata katha, rashifal/Jyotish/kundali, japa counter, Shraddha/Tarpan/Antyeshti.

## Quick start
```bash
docker compose up -d postgres redis s3 s3-init mailpit
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm start:dev        # http://localhost:3000, OpenAPI docs at /docs
```
Sign in as `admin@upasona.local` (or your `SEED_ADMIN_EMAIL`) with the dev OTP `123456`. See [setup](docs/setup.md) for the optional keys.

## Tests
```bash
pnpm test        # unit
pnpm test:e2e    # end-to-end against Postgres + Redis
pnpm lint && pnpm typecheck
```

## Docs
- [Setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [ER diagram](docs/er-diagram.md)
- [API](docs/api.md) and [OpenAPI document](docs/openapi.json)
- [Deployment](docs/deployment.md), including the nginx headers that rate limiting by visitor IP needs (`TRUSTED_PROXIES`)
- [Decisions](docs/decisions.md)
