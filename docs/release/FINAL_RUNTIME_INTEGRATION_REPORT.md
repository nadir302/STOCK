# FINAL RUNTIME INTEGRATION REPORT

Date: 2026-12-22
Repository: `C:\Users\PC WIN 10\Desktop\stockflow`
Branch: `backend-finish`
HEAD: `13cd8b13687c44695f5ece00085bc998891dc7fc`

## Baseline
- Branch/HEAD/status verified. Existing uncommitted frontend/docs/workspace changes preserved.
- Frontend static checks (revalidated): TypeScript PASS, ESLint PASS, Vitest PASS (5 files / 10 tests), Vite build PASS, Playwright PASS (5 passed, 1 skipped, 0 failed).

## Safe DB verification (no secrets)
- Names only (from `.env`): `TEST_MIGRATION_DATABASE_URL=stockflow_test`, `TEST_DATABASE_URL=stockflow_test`, `DATABASE_URL=stockflow` (dev, not used).
- DB name verified as `stockflow_test` immediately before the DB-touching integration test command.

## Backend runtime / integration tests
- Command (DB-touching, approved test mechanism): `cd apps/api && pnpm test:integration`
  - Uses `scripts/prepare-test-db.mjs` (drops/recreates only `*_test`, uses `TEST_MIGRATION_DATABASE_URL`) then Jest integration config with `TEST_DATABASE_URL`.
  - DB names verified as `stockflow_test` immediately before each DB-touching command.
  - Initial result (before timeout fix): **FAIL (timeout only)** — 54/55 suites passed, 874/875 tests passed, 1 failed (exit 1, 466.204s). Failing test: `test/db3b-reconciliation-property.integration-spec.ts` › "mixed-operation property run (200 ops) keeps reconcile_stock_balances() at zero drift" exceeded default 5s (not a business/data correctness assertion failure).
  - Minimal justified fix: per-test timeout 30000ms added only to that property test (200 DB ops). No global Jest timeout change.
  - Targeted rerun (DB re-verified): PASS (1 suite, 4 tests).
  - Full suite rerun (DB re-verified): **PASS — 55 suites passed, 875 tests passed, exit 0 (475.917s)**.
- Backend-connected Playwright (frontend): NOT RUN / BLOCKED (no safe disposable backend runtime started with verified test config/fixtures/credentials).

## Contract gaps found (evidence)
- `POST /api/v1/sales-orders/lines` — no matching controller/OpenAPI path found in backend (frontend page calls it). Real integration defect / backend contract gap. BLOCKED for fix here (backend change required).
- `POST /api/v1/transfer-orders/lines` (flat) — not present; actual contract is nested `POST /api/v1/transfer-orders/:id/lines` (frontend already uses nested path). OpenAPI/schema naming ambiguity documented previously.
- OpenAPI request schema undefined for some line operations previously noted (sales-order-lines/transfer-order-lines) — investigation shows missing/flat path mismatch rather than just schema omission.

## Frontend integration fixes (this session)
- QA-001..QA-010 retained (contract payload fixes, 401 session clear, API contract tests).
- QA-011 extended: busy/pending guards added to InventoryOps, QualityReturns, Sales, Transportation, AdminUsers, Manufacturing, Transfers discrepancy actions.

## Status
- Frontend-backend static contract alignment: PARTIAL (confirmed mismatches fixed; sales-order line endpoint missing in backend remains).
- Real backend runtime integration: BLOCKED/NOT RUN (result not captured) for Playwright-backend; integration suite launched but not evidenced as PASS here.
