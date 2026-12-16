# DB-4 Test Report

## Scope
DB-4 Purchasing / inbound supply (Suppliers, Purchase Orders, Goods Receipts) on top of DB-0..DB-3b baseline.

## Environment
- DB: PostgreSQL 18.7 (container), host port 5433
- Test DB: `stockflow_test` (fresh recreate via `node scripts/prepare-test-db.mjs`, owner migration + runtime tests)
- Runtime role: `stockflow_runtime` (least privilege). Owner used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261216165634_db4_purchasing_inbound/migration.sql`

## Commands / results (green)

| Command | Result |
|---|---|
| `pnpm --filter @stockflow/api prisma:validate` | PASS (schema valid) |
| `pnpm --filter @stockflow/api typecheck` | PASS |
| `pnpm --filter @stockflow/api test` (unit) | PASS — 3 suites, 12 tests |
| `pnpm --filter @stockflow/api test:integration` (full, fresh DB) | PASS — 19 suites, 141 tests |
| `pnpm --filter @stockflow/api build` | PASS |

## Test counts (DB-3 regression + DB-4)

- DB-3 regression: unchanged and green (all pre-existing DB-0..DB-3b suites pass in full integration run).
- DB-4 new: `test/db4-purchasing.integration-spec.ts` — 15 tests, PASS.
- Full integration total: **19 suites / 141 tests PASS**.
- Unit total: **3 suites / 12 tests PASS**.

## Failures encountered and fixes (fresh test DB only; dev untouched)

1. **Migration apply failed (P3018/42703):** RolePermission seed used `permissionId` but actual schema column is `permissionCode`.
   - Fix: changed seed insert/select/conflict columns to `permissionCode`.
2. **DB-4 runtime tests failed with `column p.id does not exist`:** `purchasing_assert_permission` joined `RolePermission.permissionId` (non-existent).
   - Fix: join `Permission.code = RolePermission.permissionCode`.
3. **PO guard blocked reversal recompute:** `RECEIVED -> APPROVED` transition missing in PO status trigger.
   - Fix: allowed `RECEIVED -> APPROVED` (needed when full reversal returns receivedQuantity to 0).
4. **Serial transition guard rejected updates:** wrapper used wrong GUC name (`app.serial_transition_allowed`).
   - Fix: use DB-3 GUC `stockflow.serial_transition`.
5. **StockMovementSerial insert failed:** wrong column names (`statusBefore/statusAfter`).
   - Fix: use `serialStatusBefore` / `serialStatusAfter` with enum cast.
6. **Test harness issues fixed:** wrong setup option names (`lotTracked/serialTracked` -> `trackLots/trackSerials`), `movementKey()` returns object (used `.key/.hash`), inactive-org test used `SUSPENDED` (actual enum) not `INACTIVE`, serial atomicity fixture switched to pre-reversed underlying movement (valid non-reversible case) because IN_STOCK->SOLD is not an allowed DB-3 transition.
7. **Baseline catalog tests updated for additive DB-4:** `db1-schema-and-integrity.integration-spec.ts` (expected tables + permission codes) and `db2-catalog-warehouse.integration-spec.ts` (permission count 21 -> 27) updated to include the 6 DB-4 tables and 6 purchasing permissions.

## Evidence / notes
- Reconciliation zero drift asserted in DB-4 mixed property test (`reconcile_stock_balances(NULL)` / expectZeroReconciliation).
- Audit allow-list parity (DB `inventory_audit_allowed_keys()` == TS `AUDIT_METADATA_ALLOWED_KEYS`) passes in DB-4 test and DB-3b parity regression.
- No DB-3 invariants relaxed. No runtime table DML granted on DB-4 tables.
- D9 atomicity test proves wrapper rollback (receipt remains POSTED, receivedQuantity unchanged) when a line movement is non-reversible.

## Residual / deviations (explicit)
- `post_goods_receipt` / `reverse_goods_receipt` compose DB-3 internal helpers (not public post/reverse functions) to preserve D6/D16 operation namespace barrier (see design additive note (a)).
- `reverse_goods_receipt` acquires PO lock then per-line balance locks in line order (deterministic) and relies on `inventory_reverse_movement_core` for movement-level checks; see design note (e).
- `submit_goods_receipt` is audit-only (no status transition) per D5/DEF-24.
- Lot/serial auto-create path uses generated identifiers when not pre-linked (see design note (f)).
