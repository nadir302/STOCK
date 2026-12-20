# Backend Assumptions

This file records engineering assumptions made during autonomous backend completion.

## 2026-12-20 - Scope reconciliation
- Baseline commit verified: `13aaf78` on `main` (clean). `091dbf0` (DEF-32) is an ancestor of `13aaf78`.
- Work is performed on `backend-finish` branch only.
- `wip-unauthorized` isolates Organization Admin and Warehouse Transfers drafts; they are not merged/integrated.
- `wip-agent-dirty` contains an unverified WIP with reported TS errors; not merged.

## 2026-12-20 - Environment
- `node v24.14.1` and `git` available. `pnpm` wrapper broken (`@scarf/scarf`); direct node commands used from `apps/api`.
- Integration tests use disposable local `stockflow_test` only (verified from TEST_MIGRATION_DATABASE_URL / TEST_DATABASE_URL dbname).

## 2026-12-20 - Request ID
- `X-Request-Id` client header is ignored; server generates a UUID per request. This aligns with S1 contract requirement and avoids untrusted correlation IDs.
