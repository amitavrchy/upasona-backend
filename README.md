# Upasona Backend

This is the NestJS 12 REST API for **Upasona**, a daily Hindu spiritual companion. It serves the mobile app (`upasona-mobile`), the client web panel (`upasona-client`) and the admin panel (`upasona-admin`).

**Stack:** NestJS 12 (ESM), PostgreSQL 16 + pgvector, Drizzle ORM, Redis, BullMQ, S3-compatible storage, Firebase Cloud Messaging, Claude (chatbot answers), Voyage (embeddings).

## Quick start
```bash
docker compose up -d postgres redis minio minio-init mailpit
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm start:dev        # http://localhost:3000, OpenAPI docs at /docs
```

## Docs
- [Setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [ER diagram](docs/er-diagram.md)
- [API](docs/api.md)
- [Deployment](docs/deployment.md)
- [Decisions](docs/decisions.md)
