# ADR-0002 — Local PostgreSQL and Migration Harness

- **Status:** Accepted for DB-0
- **Date:** 2026-12-15

## Context

DB-0 needs a reproducible local PostgreSQL instance and a migration workflow that can be verified against a real database before any business table is designed.

Local port 5432 was already occupied on the development machine. Port 3000 was free.

## Decision

- Use `postgres:18.7-alpine` in `compose.yaml`.
- Map host port `${POSTGRES_PORT:-5433}` to container port 5432; `.env.example` uses 5433.
- Persist data in the named Docker volume `stockflow360_postgres_data`.
- Mount the volume at `/var/lib/postgresql`, not `/var/lib/postgresql/data`, because PostgreSQL 18 official images use a versioned data directory below `/var/lib/postgresql`.
- Give the container a `pg_isready` health check and use `docker compose up -d --wait postgres` so scripts only continue after the database is ready.
- Keep one root `.env` for Compose, API, and Prisma. `.env.example` contains only placeholders. Prisma and the API load the root file for local development, while real environment variables override it.
- Use Prisma 7 with `prisma.config.ts` and `@prisma/adapter-pg` in the API.
- Track migrations in `apps/api/prisma/migrations/` and apply them with `prisma migrate deploy`.
- Add a single baseline migration, `20261215000000_db0_baseline`, containing only `SELECT 1;`. It creates no business tables, constraints, or data. Its only purpose is to prove migration history, deployment, and test infrastructure.
- Test infrastructure with Jest against the real database: health connectivity, applied baseline migration, absence of business tables, and rollback of a failed transaction that creates and populates a transient table.

## Consequences

- `pnpm db:down` keeps the named volume; local data survives normal stops.
- The baseline migration is part of migration history. It must not be edited or deleted after being applied anywhere shared. Future changes are new migrations.
- Prisma migrations are forward-only at the application level. DB-0 proves PostgreSQL transactional rollback, not automatic rollback of a deployed migration.
- The generated Prisma client is not committed. `prisma:generate` runs explicitly before typecheck, tests, and build.
- No Row-Level Security, extensions, schemas, or business tables exist yet.
