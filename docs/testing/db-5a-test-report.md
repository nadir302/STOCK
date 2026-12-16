# DB-5a Test Report

## Scope
DB-5a Sorties & retours (first slice): Customer master, SalesOrder/SalesOrderLine, SalesOrderLineReservation (DB-3 `StockReservation` reuse), SalesShipment/SalesShipmentLine (+ serial links), `so` advisory lock class 10, shipment post/reverse (ISSUE via DB-3). DB-5b (customer/supplier returns) is not implemented.

## Environment
- DB: PostgreSQL 18.7 (container), host port 5433
- Test DB: `stockflow_test` (fresh recreate via `node scripts/prepare-test-db.mjs`, owner migration + runtime tests)
- Runtime role: `stockflow_runtime` (least privilege). Owner used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql`

## Commands / results (green)

| Command | Result |
|---|---|
| `pnpm --filter @stockflow/api prisma:validate` | PASS (schema valid) |
| `pnpm --filter @stockflow/api typecheck` | PASS |
| `pnpm --filter @stockflow/api test` (unit) | PASS - 3 suites, 12 tests |
| `pnpm --filter @stockflow/api test:integration` (full, fresh DB) | PASS - 20 suites, 154 tests |
| `pnpm --filter @stockflow/api build` | PASS |

## Test counts (DB-3/DB-4 regression + DB-5a)

- DB-3/DB-4 regression: unchanged and green (all pre-existing DB-0..DB-4 suites pass in the full integration run).
- DB-5a new: `test/db5a-sales-outbound.integration-spec.ts` - 13 tests, PASS.
- Full integration total: **20 suites / 154 tests PASS** (was 19/141 at DB-4 closeout).
- Unit total: **3 suites / 12 tests PASS**.

## Migration content (fresh-chain)

- 7 new tables: `Customer`, `SalesOrder`, `SalesOrderLine`, `SalesOrderLineReservation`, `SalesShipment`, `SalesShipmentLine`, `SalesShipmentLineSerial`.
- 3 new enums: `CustomerStatus`, `SalesOrderStatus`, `SalesShipmentStatus`.
- 19 new functions: 12 public surface (`create_customer`, `update_customer`, `create/submit/approve/reject/cancel_sales_order`, `create_sales_shipment`, `record_shipment_line`, `submit/post/reverse_sales_shipment`), 4 guard triggers, 3 internal helpers (`sales_lock_so`, `sales_recompute_order_status`, `sales_link_reservation`). `inventory_audit_allowed_keys()` replaced additively.
- Privileges: runtime `SELECT` on the 7 tables (no DML); runtime `EXECUTE` on the 12 public functions only; PUBLIC revoked on all new functions and tables.
- Fresh-chain result: DB-0..DB-5a applied as owner with no SQL error (7 migrations).

## Failures encountered and fixes (fresh test DB only; dev untouched)

1. **DB-4 regression failure after DB-5a apply:** `IdempotencyRecord_operation_check` was replaced without `add_purchase_order_line` (DB-4 adds that operation in a second extension), so DB-4 helpers failed with `23514` check violation.
   - Fix: include `add_purchase_order_line` in the DB-5a additive operation list (full DB-4 list preserved).
2. **DB-5a test expectation:** a second SO line reusing a reservation is rejected earlier by `reservation_reference_mismatch` (the reservation references the first SO) than by the 1:1 conflict.
   - Fix: assert `reservation_reference_mismatch` for the wrapper guard and add an owner-path insert asserting the 1:1 unique backstop (`23505`).
3. **Baseline catalog tests updated for additive DB-5a:** `db1-schema-and-integrity.integration-spec.ts` (expected tables + 6 sales permission codes) and `db2-catalog-warehouse.integration-spec.ts` (permission count 27 -> 33).

## Evidence / notes
- Reconciliation zero drift asserted in the DB-5a mixed property test (`reconcile_stock_balances(NULL)` / `expectZeroReconciliation`).
- Audit allow-list parity (DB `inventory_audit_allowed_keys()` == TS `AUDIT_METADATA_ALLOWED_KEYS`) passes in DB-5a and DB-3b/DB-4 parity regressions.
- No DB-3/DB-4 invariants relaxed. No runtime table DML granted on DB-5a tables.
- `so` lock class ordinal 10 taken before DB-3 balance locks (same ordering shape as DB-4 `po` 9).
- Reservation partial consume and reversal-no-unconsume asserted (`quantityConsumed` unchanged, status ACTIVE->CONSUMED terminal).
- Reversal atomicity proves wrapper rollback (shipment stays POSTED, shippedQuantity unchanged) when a line movement is already reversed.

## Residual / deviations (explicit)
- `SalesOrder.CLOSED` has no public transition in DB-5a (guard allows SHIPPED->CLOSED only), matching the DB-4 PO CLOSED administrative state. Tracked as DEF-25.
- Outbound lot/serial are validated/resolved, not auto-created: shipping cannot manufacture a lot or serial. DB-4 inbound keeps its auto-create path (DEF-26).
- `submit_sales_shipment` is audit-only (no status transition) because shipment statuses are `{DRAFT,POSTED,REVERSED}` (D5/DEF-24 pattern).
- `SalesOrderLineReservation` is linked by `record_shipment_line` when a `reservationId` is supplied; reservation create/release/expire remain DB-3 public functions (DEF-27).
- Reserved-line ISSUE is posted by DB-3 `consume_stock_reservation` under operation `consume_reservation` with a derived per-leg inner key; the outer `post_sales_shipment` idempotency claim remains the document boundary (DEF-28).
- `create_sales_order` takes all lines atomically (no separate `add_sales_order_line` in DB-5a) (DEF-29).
