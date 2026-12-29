# Test Infrastructure Guide

## Prerequisites
- Local PostgreSQL available (project uses dockerized postgres `stockflow-360-postgres-1` in local dev).
- Node/pnpm installed.
- `.env` provides `TEST_MIGRATION_DATABASE_URL` and `TEST_DATABASE_URL` pointing to disposable `stockflow_test` only.

## Safety rules (mandatory)
- Before EVERY DB-touching command verify DB name is exactly `stockflow_test` and print only the name.
- Use `TEST_MIGRATION_DATABASE_URL` for migrations/prep; `TEST_DATABASE_URL` for runtime/tests.
- Never use `DATABASE_URL` for tests.
- Never run `prisma db push`, `prisma migrate reset`, `prisma migrate dev`.
- Never touch dev/prod/Neon/shared/customer DBs.

## DB prep (approved)
- `apps/api/scripts/prepare-test-db.mjs` recreates only `*_test` DB and applies existing migrations.
- Run via `cd apps/api && pnpm test:integration` (runs prep then Jest integration suite) after DB-name verification.

## Known gap
- No documented browser E2E fixture credentials/seed command for Playwright login. Integration tests create fixtures programmatically inside test code.
