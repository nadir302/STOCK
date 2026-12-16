# DB-5a Traceability Matrix

Status: draft evidence for DB-5a (Sorties & retours, first slice: Customer master, Sales orders, line-level reservations, Sales shipments, ISSUE posting via DB-3, `so` lock class, shipment reversal). DB-3/DB-4 baseline remains green. DB-5b (returns) is not implemented.

## Runtime / evidence

- Fresh-chain integration source of truth: `stockflow_test` rebuilt by `node scripts/prepare-test-db.mjs` and migrated DB-0..DB-5a as owner.
- Integration suites run as `stockflow_runtime` (least-privilege). Owner role used only for owner-only setup/assertions.
- Migration: `apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql` (additive; DB-3/DB-4 objects not redefined except additive audit/idempotency allow-list extensions).

## Matrix

| Requirement / invariant | Implementation (DB) | Test(s) | Result |
|---|---|---|---|
| D2 Customer create/update/status; unique (org, code); inactive customer blocks new SO | `Customer` checks + unique; `create_customer`, `update_customer`; `create_sales_order` customer ACTIVE check | `db5a-sales-outbound.integration-spec.ts` "D2 customer create/update/status..." | PASS |
| D3 SO lifecycle DRAFT->PENDING_APPROVAL->APPROVED; reject -> DRAFT (no REJECTED status); SoD | `submit/approve/reject_sales_order`, `sales_guard_sales_order` trigger | "D3 SO lifecycle + reject->DRAFT + SoD..." | PASS |
| D7 Cancel only when no posted shipment and no ACTIVE reservation; explicit release first | `cancel_sales_order` checks `sales_order_has_shipments` / `sales_order_has_active_reservation` | "D3 SO lifecycle..." (reservation block, release, cancel) | PASS |
| D5/D6 Reservation reuse of DB-3 `StockReservation`; `businessReferenceType='SALES_ORDER'`; 1:1 `SalesOrderLineReservation` | `record_shipment_line` validates reservation reference/scope and calls `sales_link_reservation`; unique (org, SO line) / (org, reservation) | "D5/D6/D7 reservation reuse..." | PASS |
| D18 Partial reservation consumption via DB-3 `consume_stock_reservation` (reserved = SUM(events) preserved) | `post_sales_shipment` calls DB-3 consume for reserved lines | "D5/D6/D7 reservation reuse..." (ACTIVE + quantityConsumed 3, then CONSUMED 5) | PASS |
| D7 Reversal does not unconsume; reservation stays terminal, partial remaining claim intact (DB-3 D21 mirror) | `reverse_sales_shipment` calls `inventory_reverse_movement_core` only (reserved_delta 0) | "D5/D6/D7 reservation reuse..." (status/quantityConsumed unchanged after reversal) | PASS |
| D8 Shipment posting happy path, partial shipments, SO status recompute, movement operation/legNo/business reference | `post_sales_shipment` wrapper (ISSUE movement, operation `post_sales_shipment`, legNo stable, `SALES_SHIPMENT` reference) | "D8 post happy/partial..." | PASS |
| D8 Over-shipment rejected (`23514 so_over_shipment`) unless within per-line tolerance | `post_sales_shipment` ordered+tolerance guard | "D8 post happy/partial..." (reject 2 over, tolerance 2 allows 12/10) | PASS |
| DEF-15 inactive product/warehouse/location blocks shipment posting | `post_sales_shipment` ACTIVE checks (`inactive_placement`) | "DEF-15 inactive placement + D22..." | PASS |
| D22 Shipment source ON_HAND only; QUARANTINED rejected; QUARANTINE_RELEASE first | `record_shipment_line`/`post_sales_shipment` sourceState check; DB-3 balance availability | "DEF-15 inactive placement + D22..." (QUARANTINED param rejected; held stock insufficient; release then post) | PASS |
| D13 Lot required/validated for lot-tracked; serial count/status/transition validated; serials ISSUED | `record_shipment_line` + `post_sales_shipment` serial handling (`stockflow.serial_transition`), `SalesShipmentLineSerial` | "D13 lot and serial validation..." | PASS |
| D16 Whole-shipment idempotency replay same key/payload; payload mismatch; operation namespace barrier vs `post_movement` | `inventory_idempotency_claim/complete`, operation `post_sales_shipment`, per-line legNo, derived inner consume keys | "D16 idempotency..." | PASS |
| D19 Reverse atomicity on non-reversible line (full rollback), shippedQuantity decrement, SO status recompute, shipment REVERSED terminal | `reverse_sales_shipment` + `inventory_reverse_movement_core`, `sales_recompute_order_status` | "D19 reverse: atomic failure..." | PASS |
| D19/D16 Same shipment id re-post after reversal rejected `shipment_already_reversed`; re-create shipment under new id posts | state guard + terminal REVERSED; normal new shipment path | "D19 reverse: atomic failure..." | PASS |
| D18 `shipment_immutable` on POSTED/REVERSED header/lines (owner-path guard 23514) | `sales_guard_sales_shipment` / `sales_guard_sales_shipment_line` triggers | "D18 shipment_immutable..." | PASS |
| D15 Six `sales.*` permissions seeded; direct-write denied on the 7 new tables (runtime 42501) | Permission/RolePermission seeds + REVOKE/GRANT | "D15 six sales permissions..." | PASS |
| D18 Sales audit actions emitted; `inventory_audit_allowed_keys()` == TS `AUDIT_METADATA_ALLOWED_KEYS` | `append_inventory_audit` calls + allow-list extension | "D18 sales audit events..." | PASS |
| Cross-org / INVITED / SUSPENDED / inactive-org denial with zero side effects | `inventory_assert_permission` (org + actor ACTIVE + permission) | "cross-org / INVITED / SUSPENDED..." | PASS |
| Reconciliation zero drift after mixed sales+inventory run | DB-3 `reconcile_stock_balances` + posting path | "mixed sales+inventory property..." | PASS |
| DB-3/DB-4 regression + unit baseline | unchanged | full `pnpm verify` (see test report) | PASS |

## Notes / limits

- `post_sales_shipment` composes DB-3 internal helpers for unreserved lines (direct ISSUE movement + `inventory_apply_sides_delta` + class-4 balance locks) and DB-3 `consume_stock_reservation` for reserved lines (D6/D18). Reserved-line movements therefore carry DB-3's `consume_reservation` operation/legNo 0; the document-level `post_sales_shipment` idempotency claim remains the outer boundary.
- The `so` advisory lock class (ordinal 10) is taken before DB-3 balance locks, mirroring the DB-4 `po`-then-balance ordering.
- `SalesOrderLineReservation` is linked when `record_shipment_line` receives a `reservationId`; reservation create/release/expire stays on the DB-3 public reservation functions.
- Denial coverage is representative across function families (not an exhaustive Cartesian product of every public function x every denial state); guards share the same helper pattern.
