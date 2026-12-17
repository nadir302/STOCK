# DB-5b Test Report

## Scope
DB-5b Sorties & retours (second slice): `CustomerReturn`/`CustomerReturnLine`/`CustomerReturnLineSerial`, `SupplierReturn`/`SupplierReturnLine`/`SupplierReturnLineSerial`, CUSTOMER_RETURN/SUPPLIER_RETURN posting and reversal via DB-3 (`inventory_apply_movement` / `inventory_reverse_movement_core`), net guards `return_exceeds_shipped` / `return_exceeds_received`, `PurchaseOrderLine.returnedQuantity` projection, `return_immutable`, `so` (10) / `po` (9) lock ordering, returns permissions, audit actions/keys, idempotency operations.

## Environment
- DB: PostgreSQL 18.7 (container), host port 5433
- Test DB: `stockflow_test` (fresh recreate via `node scripts/prepare-test-db.mjs`, owner migration + runtime tests)
- Runtime role: `stockflow_runtime` (least privilege). Owner used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261217120638_db5b_returns/migration.sql`

## Commands / results (green)

| Command | Result |
|---|---|
| `pnpm --filter @stockflow/api prisma:validate` | PASS (schema valid) |
| `pnpm --filter @stockflow/api typecheck` | PASS |
| `pnpm --filter @stockflow/api test` (unit) | PASS - 3 suites, 12 tests |
| `pnpm --filter @stockflow/api test:integration` (full, fresh DB) | PASS - 21 suites, 170 tests |
| `pnpm --filter @stockflow/api build` | PASS |
| `pnpm verify` (full sequential gate) | PASS |

## Test counts (DB-0..DB-5a regression + DB-5b)

- DB-3/DB-4/DB-5a regression: unchanged and green (all pre-existing suites pass in the full integration run; baseline catalog expectations updated for the additive tables/permissions).
- DB-5b new: `test/db5b-returns.integration-spec.ts` - 16 tests, PASS.
- Full integration total: **21 suites / 170 tests PASS** (was 20/154 at DB-5a closeout).
- Unit total: **3 suites / 12 tests PASS**.

## Migration content (fresh-chain)

- 8 migrations total applied as owner with no SQL error (DB-0..DB-5b).
- 6 new tables: `CustomerReturn`, `CustomerReturnLine`, `CustomerReturnLineSerial`, `SupplierReturn`, `SupplierReturnLine`, `SupplierReturnLineSerial`.
- 2 new enums: `CustomerReturnStatus`, `SupplierReturnStatus`.
- 1 new column: `PurchaseOrderLine.returnedQuantity DECIMAL(18,6) NOT NULL DEFAULT 0` (+ non-negative CHECK).
- 2 partial unique indexes: `CustomerReturnLine_movementId_uq`, `SupplierReturnLine_movementId_uq` (one movement per return line).
- 11 new check constraints on shape/quantity/state (`returnNumber` non-empty, quantity > 0, lineNo > 0, `destinationState`/`sourceState` in ON_HAND/QUARANTINED, PO returnedQuantity >= 0).
- 14 new functions: 10 public return functions (`create/record_line/submit/post/reverse_customer_return`, `create/record_line/submit/post/reverse_supplier_return`) and 4 guard triggers (`returns_guard_customer_return(_line)`, `returns_guard_supplier_return(_line)`). `inventory_audit_allowed_keys()` replaced additively (+4 keys: `customerReturnId`, `customerReturnLineId`, `supplierReturnId`, `supplierReturnLineId`). `IdempotencyRecord_operation_check` extended additively with the 10 return operations.
- Permission seeds (+3): `returns.read`, `returns.manage_customer_return`, `returns.manage_supplier_return`, inserted into existing `ORG_ADMIN` roles and propagated to new ones by the DB-1 trigger (catalog 33 -> 36).
- Privileges: runtime `SELECT` on the 6 tables (no DML); runtime `EXECUTE` on the 10 public functions only; PUBLIC revoked on all new functions and tables; guards not runtime-executable.

## Failures encountered and fixes (fresh test DB only; dev untouched for testing)

1. **DB-5b test setup attempted direct `UPDATE "ProductSerial" SET status`:** blocked by the DB-3 serial guard (`ProductSerial status can only change inside a posting function`).
   - Fix: test setups use DB-3 posting functions (`RECEIPT` via `postMovement` / goods receipt, `ISSUE` via `post_movement`) to reach `IN_STOCK`/`ISSUED` states instead of direct updates.
2. **DB-5b test reused a POSTED customer return for the `serial_not_allowed` case:** returned `return_immutable` instead of `serial_not_allowed`.
   - Fix: use a fresh DRAFT customer return for that validation case.
3. **Baseline catalog tests updated for additive DB-5b:** `db1-schema-and-integrity.integration-spec.ts` (6 new tables + 3 returns permission codes) and `db2-catalog-warehouse.integration-spec.ts` (permission count 33 -> 36).
4. **No DB-5b migration SQL changes were required after the fresh-chain test run.** (During development, concurrent `prisma generate` invocations from separate commands caused a transient generated-client `ENOTEMPTY` race; running the verification commands sequentially resolved it.)

## Evidence / notes
- Reconciliation zero drift asserted via `expectZeroReconciliation` in every DB-5b test, including a mixed customer+supplier returns property test with reversals and other inventory movements.
- Audit allow-list parity (DB `inventory_audit_allowed_keys()` == TS `AUDIT_METADATA_ALLOWED_KEYS`) passes; every DB-written returns metadata payload is flat and accepted by `validateAuditMetadata`.
- No DB-3/DB-4/DB-5a invariants relaxed. No runtime table DML granted on DB-5b tables. `StockBalance` remains the only mutable projection (besides the documented `PurchaseOrderLine.returnedQuantity` projection).
- Concurrency: two concurrent customer returns against the same shipment line and two concurrent supplier returns against the same PO line each serialize on the `so` (10) / `po` (9) advisory lock; exactly one posts, the other fails the net guard and stays DRAFT with no partial side effects.
- Serial behavior: customer return moves ISSUED -> RETURNED and reversal restores ISSUED; supplier return moves IN_STOCK -> RETURNED_TO_SUPPLIER and reversal restores IN_STOCK; DB-3 guards/serial-link checks enforce transitions.
- D20/DB-3 interaction: non-serial shipment reversal succeeds with a POSTED customer return on the shipment; serialized shipment reversal is rejected by DB-3 `serial_status_link_mismatch` while the serial is RETURNED (state unchanged).
- Customer return uses destination warehouse/location derived from the referenced SO line source; supplier return uses source warehouse/location derived from the PO line destination; destination/source states ON_HAND/QUARANTINED both tested, including QUARANTINED reversal movement swap.
- Supplier return projection: `PurchaseOrderLine.returnedQuantity` incremented/decremented by wrapper; PO status unchanged by returns (tested `PARTIALLY_RECEIVED` and `RECEIVED`). DB-4 `reverse_goods_receipt` interaction tested: projection can exceed `receivedQuantity`; new returns blocked; supplier return reversal clamps to 0 and restores stock.

## Residual / deviations (explicit)
- `submit_customer_return` / `submit_supplier_return` are audit-only (no status transition) because return statuses are `{DRAFT,POSTED,REVERSED}` (DEF-24 pattern). Tracked as DEF-30.
- Customer return net guard is dynamic (sum over POSTED returns) and adds no shipment-line/SO-line returned projection column; design §4.5 "(as modeled)" projection is realized only on the supplier PO line. Documented in design implementation notes.
- Serialized shipment reversal after a serialized customer return is blocked by DB-3 `serial_status_link_mismatch` (non-serial reversal unaffected). Tracked as DEF-31.
- Supplier `returnedQuantity` projection is not coordinated with DB-4 `reverse_goods_receipt` (receipt reversal does not adjust it); block/clamp behavior tested, reconciliation between receipt reversals and returns deferred. Tracked as DEF-32.
- Optional `SupplierReturnLine.goodsReceiptLineId` is validated for traceability only; no per-`GoodsReceiptLine` returned projection (D21).
- Allowed parent statuses: customer return create/post requires SO in `APPROVED`/`PARTIALLY_SHIPPED`/`SHIPPED`/`CLOSED`; supplier return create/post requires PO in `APPROVED`/`PARTIALLY_RECEIVED`/`RECEIVED`/`CLOSED`.
