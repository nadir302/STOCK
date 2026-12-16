# DB-3b Test Report

Date: 2026-12-16
Branch/commit base: `main` / `abc07f3` (DB-3a accepted baseline)

## Scope

DB-3b (adjustments, inventory counts, transfer discrepancies) per `docs/database/db-3-design-proposal.md` rev 3 / §17.2.

## Migration / environment

- Migration: `apps/api/prisma/migrations/20261216134318_db3b_adjustments_counts_discrepancies/migration.sql`
- Fresh test DB: `stockflow_test` (localhost:5433, PostgreSQL 18.7 container), rebuilt via `node scripts/prepare-test-db.mjs` (owner applies migrations; tests run as `stockflow_runtime`).
- Dev DB: **not touched** before verification (and not touched before this report).

## Fresh-chain result

Full chain applied successfully on fresh `stockflow_test`:
1. `20261215000000_db0_baseline`
2. `20261215193950_db1_organization_access`
3. `20261215230000_db2_catalog_warehouse`
4. `20261216071026_db3a_inventory_ledger_core`
5. `20261216134318_db3b_adjustments_counts_discrepancies`

## Commands / results (real)

- `pnpm exec prisma validate` (apps/api) — PASS (schema valid).
- `pnpm exec tsc --noEmit` (apps/api) — PASS.
- `pnpm test -- --runInBand` (apps/api, unit) — PASS: 3 suites, 12 tests.
- `pnpm test:integration --runInBand` (apps/api, fresh DB prepared by script) — PASS: 18 suites, 126 tests.
- `pnpm run build` (apps/api) — PASS.

## Test counts

- DB-3a regression (existing): 14 integration suites / 107 tests (included in full run) + 3 unit suites / 12 tests — all PASS.
- DB-3b new: 4 integration suites / 19 tests — PASS.
  - `test/db3b-adjustments.integration-spec.ts` (7)
  - `test/db3b-counts.integration-spec.ts` (4)
  - `test/db3b-discrepancies.integration-spec.ts` (4)
  - `test/db3b-reconciliation-property.integration-spec.ts` (4)
- Full integration total: 18 suites / 126 tests PASS.

## Failures encountered and fixes (in migration/tests, not by weakening DB-3a)

1. **Fresh migration apply errors (fixed in migration, fresh test DB only):** syntax/delimiter mismatch in reconstructed `inventory_reverse_movement_core`; wrong CHECK referenced `snapshotAt` on `InventoryCountLine` (moved to trigger); residue query referenced nonexistent `StockMovement.lotId` (fixed to source/destination lot + discrepancy linkage); missing `guard_inventory_count_line_mutation`/delete guard functions (added); duplicate index/constraint/declaration fragments from patching (deduped). Re-applied via `prepare-test-db.mjs` until green.
2. **Helper parameter mismatches (fixed in tests/helpers):** DB-3b helper functions passed wrong arg counts / missing `operation` parameter for idempotency-enabled SQL functions. Fixed helpers + test calls.
3. **Idempotency operation CHECK too narrow (fixed in migration, additive):** DB-3a `IdempotencyRecord_operation_check` allowed only DB-3a ops; extended additively with DB-3b operations (`adjustment.*`, `count.*`, `discrepancy.*`).
4. **Reversal constraint-name regression (fixed in migration):** DB-3b guard initially returned `reversal_not_allowed_for_movement_type` for type-based reversals, breaking DB-3a expectation `movement_not_reversible` for REVERSAL-of-REVERSAL. Fixed by ordering guards: linked-id (adjustmentId/countLineId/discrepancyId) => `reversal_not_allowed_for_movement_type` (per DB-3b confirmation); type-based REVERSAL/ADJUSTMENT/TRANSFER_RETURN/TRANSFER_WRITE_OFF => `movement_not_reversible` (preserves DB-3a).
5. **Count-posted ADJUSTMENT shape (fixed in migration):** `validate_movement_shape` required `adjustmentId` for every ADJUSTMENT; count-posted adjustments carry `countLineId` (no StockAdjustment row). Fixed to require `adjustmentId OR countLineId` for ADJUSTMENT.
6. **DB-1/DB-2 catalog expectations (updated tests):** DB-1 table/permission catalog and DB-2 permission-count assertions updated to include DB-3b additions (4 tables, 3 permissions). Not a DB-3a weakening.

## Known limits (unchanged / DB-3b scope)

- No DB-4 (reservations/duty enhancements beyond DB-3a, etc.) implemented.
- Some DB-3b edge cases named in the task are covered by implementation/SQL invariants but not every one has a standalone named stress test (see traceability matrix notes).
- Dev DB migration not performed before this report.

## Security / role boundary

- New DB-3b definer/public functions: `REVOKE ALL FROM PUBLIC`, `EXECUTE` granted only to `stockflow_runtime` for intended public functions.
- Internal helpers/guards (`inventory_assert_org_active`, `inventory_transfer_residue_for_group`, approval/count guards, replaced internal `inventory_apply_movement`) have no runtime EXECUTE.
- Runtime has `SELECT` only on `StockAdjustment`, `InventoryCount`, `InventoryCountLine`, `TransferDiscrepancy`; no runtime table DML.
