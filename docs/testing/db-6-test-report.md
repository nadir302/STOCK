# DB-6 Test Report

## Scope
DB-6 Manufacturing: `BillOfMaterial` / `BillOfMaterialLine`, `ProductionOrder` / `ProductionOrderComponent` / `ProductionOrderComponentSerial` / `ProductionOrderOutputSerial`, production posting through DB-3 `post_production` (`PRODUCTION_CONSUMPTION` / `PRODUCTION_OUTPUT`), and atomic production-order reversal through DB-3 `inventory_reverse_movement_core`. Includes BOM lifecycle/versioning, component/lot/serial validation, output lot/serial creation, `mo` advisory lock, dual-permission posting/reversal, audit/idempotency allow-list extension, runtime SELECT-only tables and public-function EXECUTE boundary.

## Environment
- DB: PostgreSQL 18.7 (container), host port 5433
- Test DB: `stockflow_test` (fresh recreate via `node scripts/prepare-test-db.mjs`, owner migration + runtime tests)
- Runtime role: `stockflow_runtime` (least privilege). Owner used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261217125139_db6_manufacturing/migration.sql`

## Commands / results (green)

| Command | Result |
|---|---|
| `pnpm --filter @stockflow/api prisma:validate` | PASS (schema valid) |
| `pnpm --filter @stockflow/api typecheck` | PASS |
| `pnpm --filter @stockflow/api test` (unit) | PASS - 3 suites, 12 tests |
| `pnpm --filter @stockflow/api test:integration` (fresh test DB, 9 migrations) | PASS - 22 suites, 183 tests |
| `pnpm verify` (validate + typecheck + unit + integration + build) | PASS |
| `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/db6-manufacturing.integration-spec.ts` | PASS - 1 suite, 13 tests |

## DB-6 integration coverage (13 tests)
1. **BOM lifecycle / versioning / uniqueness / guards**: create + idempotency replay + payload mismatch; DRAFT status/version; output quantity/number/product validation; empty-BOM activation rejected; self-reference/duplicate/invalid/inactive component rejected; duplicate BOM number rejected; active uniqueness blocks second ACTIVE for same product; non-draft line mutation blocked; archive terminal/transition guards; DRAFT line delete allowed, identity immutable.
2. **Production order drafting / BOM fidelity / lot-serial validation**: ACTIVE BOM required; order number unique; component not in BOM, wrong quantity, duplicate component/line rejected; lot required/found/not-allowed checks; serial count/mismatch/product/lot/status checks; incomplete order blocks posting with no side effects; inactive master data at record time rejected; output lot validation at order creation.
3. **Plain posting happy path**: two-component posting creates PRODUCTION_CONSUMPTION/PRODUCTION_OUTPUT movements with `productionGroupId`, leg order, no business reference, component/output movement links, balances, audit events; idempotent replay and payload mismatch; POSTED immutability (no re-post, no component/header mutation, no delete).
4. **Lot-tracked output**: QUARANTINED auto-created output lot (`PRD-<orderId12>`), output movement destination lot/state, quarantined balance; explicit output lot ON_HAND path; wrong-product output lot rejected.
5. **Serial-tracked production + reversal**: component serials `IN_STOCK -> ISSUED`; output serials auto-created `SN-MO-<orderId8>-<n>` as `RECEIVED -> IN_STOCK`; reversal restores component serials to `IN_STOCK` and output serials to `RECEIVED`; reversal movements are REVERSAL rows (output leg 0, component leg 1), no `productionGroupId`, replay/mismatch/terminal guards.
6. **Atomic rollback**: inactive component at posting rolls back order/movements/auto-created output lot+serial/idempotency claim; drained stock rolls back with `insufficient_available_stock`; no stock drift.
7. **Archived BOM / existing DRAFT order**: archived BOM cannot create new order but already-created DRAFT order remains postable.
8. **Reversal guards**: DRAFT cannot be reversed; unavailable output stock fails atomically with `reversal_would_go_negative` and no partial reversal; later serial movement blocks reversal with `serial_status_link_mismatch`.
9. **Permissions / boundaries**: runtime denied without `manufacturing.manage_bom`/`manufacturing.manage_production`; posting requires both `manufacturing.manage_production` and `inventory.create_movement` (DB-3 boundary); ORG_ADMIN receives manufacturing seeds; 6 new tables runtime SELECT-only and direct DML denied; guard/helper functions not runtime-executable; PUBLIC has no grants on DB-6 functions.
10. **Cross-org / actor / org-state denials**: cross-org actor denied before write; cross-org references invisible; INVITED/SUSPENDED actors denied; inactive-org actor denied with `inventory_actor_invalid`; no side effects.
11. **Audit allow-list parity / flat metadata**: DB `inventory_audit_allowed_keys()` equals TS `AUDIT_METADATA_ALLOWED_KEYS` (49 keys); manufacturing keys present; all manufacturing/inventory audit rows flat and TS-validated.
12. **Mixed lifecycle property**: post/reverse/archive mix leaves expected balances and `reconcile_stock_balances(NULL)` zero drift.
13. **Concurrency**: two orders competing for same component stock serialize -> one POSTED + one `insufficient_available_stock` DRAFT; same-order concurrent posting -> one success + one `production_order_status_invalid`; zero drift.

## Baseline updates
- `apps/api/test/db1-schema-and-integrity.integration-spec.ts`: expected permission catalog includes 3 manufacturing permissions (39 total) and 6 DB-6 tables.
- `apps/api/test/db2-catalog-warehouse.integration-spec.ts`: permission catalog length 39.
- `apps/api/src/audit/audit-metadata.ts`: added `billOfMaterialId`, `billOfMaterialLineId`, `productionOrderId`, `productionComponentId`, `productionGroupId`.

## Deviations / notes
- **D-DB6-01 (dual permission on posting/reversal):** `post_production_order` and `reverse_production_order` assert both `manufacturing.manage_production` and `inventory.create_movement` because DB-3 `post_production` asserts `inventory.create_movement` and DB-3 reversal core is an inventory operation boundary. Tests cover denial when only manufacturing permission is present.
- **D-DB6-02 (nested post_production idempotency key):** wrapper calls DB-3 `post_production` with deterministic key `mo:<orderId>:<outerKey>` and outer payload hash so the outer manufacturing operation does not collide with direct `post_production` callers and replay remains deterministic.
- **D-DB6-03 (output lot/serial auto-creation):** auto-created output lot uses `PRD-<orderId12>` and serials use `SN-MO-<orderId8>-<n>`; created before DB-3 posting inside the same transaction, so failures roll back. Explicit output lot must belong to the output product.
- **D-DB6-04 (BOM versioning):** version is `MAX(version)+1` per `(org, productId)` across all BOM statuses (including DRAFT/ARCHIVED), so version numbers are monotonic and never reused.
- **D-DB6-05 (no cancellation/workflow):** DB-6 has no production-order cancel/submit/approve workflow and no BOM deletion function; DRAFT row deletion remains owner-only and guarded (non-draft immutable).

## Result
DB-6 manufacturing slice is green on a fresh migrated test DB with runtime-role tests and zero reconciliation drift.
