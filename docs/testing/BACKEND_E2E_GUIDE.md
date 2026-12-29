# Backend E2E Guide

## Status: BLOCKED
- Frontend Playwright smoke runs (no backend). Backend-connected Playwright is gated by `E2E_BACKEND=1`.
- Missing prerequisite: safe disposable backend runtime started with `TEST_DATABASE_URL` (stockflow_test verified) + documented test fixtures/credentials.

## Safe startup (when fixtures exist)
1. Verify `TEST_MIGRATION_DATABASE_URL` and `TEST_DATABASE_URL` dbname = `stockflow_test` (print names only).
2. Prepare DB with approved script.
3. Start API with test env (DATABASE_URL overridden by TEST_DATABASE_URL in-process only; no config file edits).
4. Start web with `VITE_API_PROXY_TARGET` pointing to test API.
5. Run `cd apps/web && npx playwright test` with `E2E_BACKEND=1` and env-provided test creds.
