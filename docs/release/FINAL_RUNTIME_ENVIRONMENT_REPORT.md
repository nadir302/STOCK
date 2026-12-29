# FINAL RUNTIME ENVIRONMENT REPORT

Date: 2026-12-22
Repository: `C:\Users\PC WIN 10\Desktop\stockflow`
Branch: `backend-finish`
HEAD: `13cd8b13687c44695f5ece00085bc998891dc7fc`

## Baseline
- Branch/HEAD/working tree verified. Existing uncommitted frontend/docs/workspace changes preserved.
- Frontend frozen: QA-001..QA-011 intact; unsupported sales-order line action remains disabled with explicit warning.

## Test DB safety (names only)
- `TEST_MIGRATION_DATABASE_URL` dbname=`stockflow_test` (verified before each DB-touching command).
- `TEST_DATABASE_URL` dbname=`stockflow_test` (verified before each DB-touching command).
- `DATABASE_URL` dbname=`stockflow` (dev) — NOT used for tests.

## Environment findings
- Local PostgreSQL container observed: `stockflow-360-postgres-1` (postgres:18.7-alpine, healthy).
- Test prep script exists: `apps/api/scripts/prepare-test-db.mjs` (drops/recreates only `*_test`, uses `TEST_MIGRATION_DATABASE_URL`).
- Integration tests use `TEST_DATABASE_URL` (setup-env redirects DATABASE_URL to TEST_DATABASE_URL).

## Runtime startup
- BLOCKED for browser E2E: no documented safe test credentials/tenant fixtures for Playwright login; inventing credentials is forbidden.
- Backend integration runtime executed via Jest integration suite (real API/service/DB against `stockflow_test`).

## Result
- Disposable test DB runtime for integration suite: PASS (used safely).
- Browser-accessible backend+frontend test runtime for Playwright E2E: BLOCKED (missing safe fixture/credential mechanism).
