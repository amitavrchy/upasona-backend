# Local setup

## Requirements
- Node.js 22 and pnpm 10 (`corepack enable`).
- Docker, either Docker Desktop or Colima (`colima start`).

## 1. Start the services
```bash
docker compose up -d postgres redis s3 s3-init mailpit
```

| Service | Host port | Notes |
|---|---|---|
| PostgreSQL 16 + pgvector | 5433 | Databases `upasona` and `upasona_test`, with extensions `vector`, `pg_trgm`, `cube` and `earthdistance` |
| Redis 7 | 6380 | Cache, queues, rate limits, leaderboards. Tests use DB 1 |
| SeaweedFS (S3 API) | 9000 | Bucket `upasona-media` |
| Mailpit | 1025 (SMTP), 8025 (web UI) | Catches OTP and receipt emails at http://localhost:8025 |

The ports are offset from the defaults so they don't clash with a locally installed Postgres or Redis.

## 2. Configure
```bash
cp .env.example .env
```
The defaults are enough to run everything locally. The optional keys are:

| Feature | Variables | Without them |
|---|---|---|
| Chatbot answers | `ANTHROPIC_API_KEY` | `POST /chat/ask` returns an error event. For local work you can run `ant auth login` instead of setting a key. |
| Chatbot embeddings | `VOYAGE_API_KEY` | A local hashed embedding is used. It is fine for development, but retrieval quality is poor. |
| Push notifications | `FIREBASE_SERVICE_ACCOUNT` | Pushes are logged, not sent. |
| SMS OTP | `SMS_PROVIDER=http`, `SMS_HTTP_URL`, `SMS_HTTP_TOKEN` | SMS codes are printed to the console. |
| Google and Apple sign-in | `GOOGLE_CLIENT_IDS`, `APPLE_CLIENT_IDS` | Those sign-in routes reject tokens. |
| Donations | `STRIPE_*`, `RAZORPAY_*`, `SSLCOMMERZ_*`, `BKASH_*` (sandbox keys, `PAYMENT_MODE=sandbox`) | That gateway is not offered. |
| Seed admin | `SEED_ADMIN_EMAIL` | `admin@upasona.local` is used. |

## 3. Migrate, seed, run
```bash
pnpm install
pnpm db:migrate
pnpm db:seed          # safe to re-run; only adds what is missing
pnpm start:dev        # http://localhost:3000, Swagger UI at http://localhost:3000/docs
```
To sign in to the admin panel, use the seed admin email. Outside production, any OTP request accepts the code in `OTP_DEV_CODE`, which defaults to `123456` in `.env.example`.

**What the seed adds:**
- Regions `bd` and `in-kol`.
- Upasona sessions with a 30-day schedule per region.
- Six pranayam types and the eight ashtanga limbs.
- Sample Gita and Isha Upanishad verses with 30-, 90- and 365-day plans.
- Daily mantras.
- A library book with a generated PDF.
- A Sanskrit level-1 course.
- A quiz with badges.
- Festivals.
- An audio album.
- 32 names and two kids' stories.
- Sample temples, a pandit, an event, forum categories, moderation terms, a donation campaign and chatbot blocklist examples.

The places, people, festival dates and campaigns are demo data.

## 4. Tests
```bash
pnpm test             # unit tests
pnpm test:e2e         # end-to-end against upasona_test + Redis DB 1 (migrations applied automatically)
pnpm lint && pnpm typecheck
```
The e2e suite needs the Postgres and Redis containers from step 1. Payment gateways are replaced by a local mock server. The chatbot uses a scripted answerer and local embeddings, so no keys are needed.

## Useful commands
| Command | Purpose |
|---|---|
| `pnpm db:generate` | Create a migration after changing a `*.schema.ts` file |
| `pnpm openapi:emit` | Rewrite `docs/openapi.json` |
| `docker compose --profile app up --build` | Run the API in a container too |
| `docker compose down -v` | Stop everything and delete the local data |
