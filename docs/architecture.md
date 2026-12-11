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

_The sections below are completed in later milestones._
