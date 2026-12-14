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

## Production environment
Every variable is listed and validated in `src/config/env.ts`. The server refuses to start without the required ones. In production it also refuses to start with the example `JWT_SECRET` or `MASTER_KEY`, or with `OTP_DEV_CODE` or `PAYMENT_MOCK_BASE_URL` set.

| Variable | Notes |
|---|---|
| `NODE_ENV=production` | Turns on JSON logs and strict checks |
| `PUBLIC_API_URL`, `PUBLIC_WEB_URL`, `CORS_ORIGINS` | Exact origins of the admin and client apps |
| `DATABASE_URL`, `REDIS_URL` | Use TLS (`?sslmode=require`, `rediss://`) |
| `JWT_SECRET`, `MASTER_KEY` | Each from `openssl rand -base64 32`, kept in a secrets manager. `MASTER_KEY` wraps every user's data key: losing it makes journals unreadable, so back it up separately. |
| `S3_*`, `CDN_BASE_URL`, `SIGNED_URL_TTL` | Storage |
| `SMTP_*`, `MAIL_FROM`, `SMS_*` | OTP delivery |
| `GOOGLE_CLIENT_IDS`, `APPLE_CLIENT_IDS` | Every Android, iOS and web client ID, comma-separated |
| `FIREBASE_SERVICE_ACCOUNT` | Service account JSON, raw or base64 |
| `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY` | Chatbot. `CHAT_MODEL` defaults to `claude-opus-5-5` |
| `PAYMENT_MODE=live` and gateway keys | See below |
| `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` | Optional. Written by `npx @nestjs/observe link` |

## Payment gateways
Register these URLs with each gateway (replace the host):

| Gateway | Webhook / IPN | Return |
|---|---|---|
| Stripe | `https://api.example.com/donations/webhooks/stripe` (events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`) | Set by the API per checkout |
| Razorpay | `https://api.example.com/donations/webhooks/razorpay` (`payment.captured`, `order.paid`, `payment.failed`, `refund.processed`) | Client SDK, then `POST /donations/{id}/razorpay/verify` |
| SSLCommerz | IPN `https://api.example.com/donations/webhooks/sslcommerz` | Set by the API per session |
| bKash | Not used: the API executes and queries the payment on return | Set by the API per payment |

`PAYMENT_RETURN_URL` is the client page the donor lands on after paying. Pending payments are reconciled with each gateway every 15 minutes.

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
