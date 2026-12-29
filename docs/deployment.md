# Deployment

## What runs
A single container image (see `Dockerfile`) runs the HTTP API, the BullMQ workers and the recurring jobs. Run two or more replicas behind a load balancer:
- Recurring jobs are BullMQ job schedulers, so each run executes once.
- Queue jobs are shared across replicas.

**Managed services needed:**

| Service | Requirement |
|---|---|
| PostgreSQL 16+ | Extensions `vector`, `pg_trgm`, `cube` and `earthdistance` (available on RDS, Cloud SQL, Supabase and Neon). Point-in-time recovery on. |
| Redis 7+ | Persistence (AOF) on; `maxmemory-policy noeviction`, because BullMQ needs it. |
| S3-compatible storage | A private bucket, optionally behind a CDN (`CDN_BASE_URL`). Clients only ever receive signed URLs. |
| SMTP | For OTP and receipt emails. |
| SMS gateway | An HTTP provider for phone OTPs. |
| Firebase project | A service account for FCM pushes. |

## Release steps
```bash
docker build -t upasona-backend:$(git rev-parse --short HEAD) .
# 1. Apply migrations (one-off task, same image, before the new version takes traffic)
docker run --rm --env-file prod.env upasona-backend:<tag> node dist/db/migrate.js
# 2. Roll out the new image; health checks gate the rollout
```
- **Liveness:** `GET /health`.
- **Readiness:** `GET /ready` checks the database and Redis.
- **Shutdown:** the server drains connections on `SIGTERM`.
- **Organisations:** the same migrate step also migrates every organisation's schema, so run it before rollout as usual. In a container whose `drizzle/` folder is not at the default place, set `MIGRATIONS_DIR`. Each organisation opens its own small connection pool (`TENANT_POOL_MAX`, default 4) on first use: budget replicas × (`DATABASE_POOL_MAX` + active organisations × `TENANT_POOL_MAX`) against the database's connection limit.
- **Migrations:** add columns as nullable or with defaults, and backfill in a later release, so the old version keeps working during a rolling deploy.
- **Seed:** `node dist/db/seed/seed.js` is for staging and demos only. It adds sample places, people and dates.
- **Rename from Upasona:** a database seeded before the rename still credits "Upasona editorial team" and similar on its content. `node dist/db/rebrand.js` lists those rows, and `node dist/db/rebrand.js --apply` changes them to `APP_NAME`, for the main app and every organisation. It is safe to re-run. It leaves the version history and PDFs already issued as they are. Public lists can show the old text for up to an hour, until their cache expires.

## Production environment
Every variable is listed and validated in `src/config/env.ts`. The server refuses to start without the required ones. In production it also refuses to start with the example `JWT_SECRET` or `MASTER_KEY`, or with `OTP_DEV_CODE` set.

| Variable | Notes |
|---|---|
| `NODE_ENV=production` | Turns on JSON logs and strict checks |
| `PUBLIC_API_URL`, `PUBLIC_WEB_URL`, `CORS_ORIGINS` | Exact origins of the admin and client apps |
| `DATABASE_URL`, `REDIS_URL` | Use TLS (`?sslmode=require`, `rediss://`) |
| `JWT_SECRET`, `MASTER_KEY` | Each from `openssl rand -base64 32`, kept in a secrets manager. `MASTER_KEY` wraps every user's data key: losing it makes journals unreadable, so back it up separately. |
| `S3_*`, `CDN_BASE_URL`, `SIGNED_URL_TTL` | Storage |
| `APP_NAME`, `ORG_NAME` | Optional. The names in emails, SMS, receipts and certificates; default `Daily Vedic Life` and `Bangladesh Agniveer` |
| `SMTP_*`, `MAIL_FROM`, `SMS_*` | OTP delivery. Without `SMTP_HOST` (or with `SMS_PROVIDER=console`) codes are only logged, and nobody can sign in with them. `MAIL_FROM` is the sender name and address, e.g. `Daily Vedic Life <no-reply@dailyvediclife.site>`: verify the address with the SMTP provider and publish its SPF and DKIM records. The gateway must approve `SMS_SENDER_ID` (at most 11 characters) |
| `GOOGLE_CLIENT_IDS`, `APPLE_CLIENT_IDS` | Every Android, iOS and web client ID, comma-separated |
| `FIREBASE_SERVICE_ACCOUNT` | Service account JSON, raw or base64 |
| `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY` | Chatbot. `CHAT_MODEL` defaults to `claude-opus-5-5` |
| `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` | Optional. Written by `npx @nestjs/observe link` |

## Payments
There is no payment gateway. Donors and members send money to the organisation's own accounts (bKash, Nagad, Rocket, Upay, bank) and enter the transaction ID in the app. Moderators, editors and Super Admins check it against the statement and verify or reject it (`payments` permission). Each app sets its accounts in the admin panel: `donations.paymentAccounts` (falls back to `membership.paymentAccounts`).

## Performance
- **Target:** p95 under 300 ms for common reads.
- **Caching:** public catalog reads are cached in Redis and cleared on admin writes.
- **Indexes:** lists use keyset pagination and indexed filters.
- **Media:** goes to storage and the CDN directly, never through the API.
- **Pool size:** set `DATABASE_POOL_MAX` per replica so that replicas × pool stays under the database connection limit.
- **Pooling:** put PgBouncer (transaction mode) in front of Postgres if you run many replicas.

## Security checklist
- [ ] TLS everywhere: load balancer, database and Redis.
- [ ] Secrets in a secrets manager, never in the image.
- [ ] The bucket is private. Its CORS allows only the admin and client origins: `PUT` for presigned uploads, `GET` and `HEAD` for playback.
- [ ] `trust proxy` is set for exactly one proxy hop. Adjust it if there are more, or rate limits will key on the wrong IP.
- [ ] Database backups and `MASTER_KEY` backups are stored apart.
- [ ] A super admin account exists only for named people; everyone else gets the narrowest role.
- [ ] Review the audit log (`/admin/audit`) regularly.
