# Assumptions / Blockers (backend-finish)

## This session (C completion + J partial)
- DB used: `stockflow_test` only (name verified before prepare/migrate/test commands). No other DB touched.
- No new migrations modified historical files. New additive migrations: `20261221190000_s4c_catalog_warehouse_ops` (IdempotencyRecord operation allow-list for catalog/warehouse update/archive/zone ops), `20261221193000_reports_read_permission` (reports.read permission + ORG_ADMIN grant).

## Slice C (catalog/warehouse mutations) assumptions
- Product/Warehouse/StorageLocation "archive" maps to existing `INACTIVE` status (schema enums are ACTIVE/INACTIVE only). No `ARCHIVED` enum invented. Archive is explicit endpoint (`POST /:id/archive`) and returns 409 when already inactive.
- Unit/Category/WarehouseZone have no status field in schema; no archive status invented. Update endpoints provided.
- "Tracking flags locked once stock exists" interpreted conservatively as: block `trackLots`/`trackSerials` change when any `StockBalance` row exists OR any `StockMovement` row exists for the product in org. Returns 409 `CONFLICT`.
- SKU immutability: `sku` accepted in DTO for validation surface but any attempt to change an existing SKU returns 409 `CONFLICT` (`SKU is immutable`).
- List compatibility preserved: default GET list responses remain raw JSON arrays when no `cursor/limit/q/status` query params supplied. When pagination/filter params are supplied, response becomes `{ items, nextCursor }` envelope.
- WarehouseZone CRUD implemented as tenant-scoped (`warehouses.read` / `warehouses.manage`) with idempotent create/update; no delete/archive (no status field).

## Slice J (reports) assumptions
- Reports are read-only (`GET`) and require `reports.read`. No protected-table writes; queries are tenant-scoped by `organizationId` in SQL WHERE clauses.
- `production-consumption-variance` compares BOM line planned component quantity (scaled by outputQuantity) vs `ProductionOrderComponent.requiredQuantity` actually recorded; this is an operational proxy, not a financial variance.
- `supplier-performance` is a minimal operational summary (PO/posted receipt/reversed receipt counts) from existing tables; no lead-time/delivery-SLA fields exist.
- `expiring-lots` uses `ProductLot.expiresAt` (schema field name) and `days` query param (default 30).

## Blockers / status (historical checkpoint + final)

**Historical checkpoint (C+J partial session):** F/G/I were not implemented in that session.

**Final verified status (HEAD 6056291, full integration 51/378 PASS):**
- D (returns inspection/disposition): **BLOCKED** pending design decisions (inspection stages, disposition codes/transitions, SoD, no-availability-before-approved-disposition rules, DB schema/functions). No rules invented.
- E (quality inspection): **BLOCKED** pending quality policy/design decisions.
- H (transportation/delivery): **BLOCKED/MISSING** pending business scope/field/authority decisions.
- G (platform-wide organization creation): **BLOCKED** (no platform auth). Not implemented.
- F (TransferOrder workflow): **IMPLEMENTED** (scoped) — see "Slice F" section below.
- G (tenant-scoped org admin): **IMPLEMENTED** (tenant-scoped) — platform-wide org creation remains blocked.
- I (operational costing weighted average + valuation endpoint): **IMPLEMENTED** (weighted-average scope) — see final stabilization assumptions below.

## Security/contract notes
- Cross-tenant not-found mapping hardened earlier (db-error.ts): tenant-scoped DB "not found in organization" / `*_not_found` (23514/P0001) and composite-FK 23503 org-constraint cases return uniform `RESOURCE_NOT_FOUND` (404).
- No global strict ValidationPipe added; route-level pipes preserved.
- No `any`/`@ts-ignore` added in src (tests use existing project pattern only where present).

## Slice F (TransferOrder) assumptions (this session)
- TransferOrder workflow modeled as DRAFT/APPROVED/IN_TRANSIT/PARTIALLY_RECEIVED/RECEIVED/CANCELLED.
- Dispatch is atomic and posts stock movements (TRANSFER_OUT + TRANSFER_IN) per line using existing `post_stock_movement`; each line gets one transferGroupId and deterministic per-leg idempotency keys (`<dispatch-key>:dispatch:<lineId>:out/in`) with sha256 payload hashes.
- "Receipt" records received quantities against dispatched (shipped) quantities; no over-receipt. It does not create a second stock movement (dispatch already moved stock). Discrepancy creation uses existing TransferDiscrepancy row when requested for shortfall.
- Cancellation allowed only before dispatch (DRAFT/APPROVED).
- SoD enforced: creator cannot approve or dispatch (DB 42501 -> 403).
- Invalid state/over-receipt/cancel-after-dispatch use SQLSTATE 55000 -> 409 CONFLICT.
- Table SELECT grants added for stockflow_runtime on TransferOrder/TransferOrderLine (reads use raw SQL).
- Serial-tracked product transfer dispatch is not specially modeled beyond post_stock_movement's own enforcement (no serial selection API added).

## 2026-12-21 (final stabilization)
- **I costing (weighted-average, GRN):** `ProductCost.averageCost` updated atomically on GRN post when `GoodsReceiptLine.unitCost` is provided. No FIFO. Unit cost is optional on GRN line; when omitted, no ProductCost update occurs for that line.
- **I costing (production consumption):** consumption movements are stamped via append-only `StockMovementCost` sidecar (StockMovement is append-only). Cost basis = current `ProductCost.averageCost` at posting time (locked FOR UPDATE). If no `ProductCost` row exists for a component, consumption `unitCost/totalCost` default to 0 and ProductCost totals are not decremented. This is an explicit fallback assumption (not a silent business policy choice for valuation of un-costed stock); finance/product must confirm.
- **Inventory valuation report:** on-hand value = `sum(onHandQuantity * averageCost)` from `ProductCost`; products with stock but no ProductCost row contribute 0 value. I1-A blocks production consumption when cost basis is missing/invalid; stock received without `unitCost` can still exist with no ProductCost row (valuation limitation).
- **Cross-tenant contract:** tenant-scoped missing/foreign resources return uniform 404 `RESOURCE_NOT_FOUND` (no existence leak), including DB function "not found in organization" / composite-FK cases mapped in `common/db-error.ts`.
- **Unit test command:** `jest.unit.config.cjs` absent; use `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand` (default `jest.config.cjs`).

## Slice D (return disposition) assumptions
- Disposition applies to **customer return lines** only, one disposition per line, full line quantity (no partial disposition). Scope limited to POSTED customer returns with line destinationState=QUARANTINED.
- RESTOCK executes an approved QUARANTINE_RELEASE movement (QUARANTINED -> ON_HAND, same warehouse/location/lot). Required by baseline.
- SCRAP executes a SCRAP movement from QUARANTINED (inventory-side effect).
- RETURN_TO_SUPPLIER executes a SUPPLIER_RETURN movement from QUARANTINED (inventory-side effect only). **Assumption:** this does not create a SupplierReturn procurement document; physical/commercial supplier-return workflow remains separate. Confirm with product/operations.
- No disposition cancellation/reopen flow (not specified).

## Slice E (goods receipt quality inspection) assumptions
- Scope is the minimum authorized baseline: `QualityInspection` and `InspectionItem` tables for **goods receipts** (incoming goods). Customer/supplier returns and manufacturing outputs are not inspection-gated in this slice.
- One `QualityInspection` per goods receipt; only `POSTED` receipts with at least one `QUARANTINED` goods receipt line are inspectable.
- One `InspectionItem` per `QUARANTINED` `GoodsReceiptLine`, always for the full received line quantity (no partial inspection/disposition).
- Item recording decisions: `PENDING` -> `PASSED` | `FAILED` | `QUARANTINED`. `FAILED` requires `dispositionKind` `SCRAP` or `RETURN_TO_SUPPLIER`; non-`FAILED` items must not carry a disposition. Decided items are immutable before approval (no re-record/reopen).
- Recording a decision does not move stock: quarantined stock stays quarantined/not available until an authorized approval.
- Approval SoD: approver must differ from the inspection creator (`inspectedByUserId`) and from every item recorder (`recordedByUserId`). Permission `quality.approve` alone is insufficient if SoD fails.
- Approval atomically executes inventory movements: `PASSED` => `QUARANTINE_RELEASE` (QUARANTINED -> ON_HAND at the receipt destination warehouse/location/lot; `businessReferenceType` `QUALITY_INSPECTION_PASS`), `FAILED` + `SCRAP` => `SCRAP` movement, `FAILED` + `RETURN_TO_SUPPLIER` => `SUPPLIER_RETURN` movement (inventory-side effect only), `QUARANTINED` => no movement. `quantity` is the line received quantity. One `InspectionItem.movementId` is stamped per executed item.
- `RETURN_TO_SUPPLIER` does **not** create a `SupplierReturn` procurement document; only the `SUPPLIER_RETURN` inventory movement is recorded (same explicit assumption as Slice D). Confirm with product/operations.
- Final inspection status precedence on approval: `FAILED` if any item `FAILED`, else `QUARANTINED` if any item `QUARANTINED`, else `PASSED`. All items must be decided before approval; approval happens once and is terminal.
- Permissions seeded: `quality.read` (list), `quality.inspect` (create inspection, record item), `quality.approve` (approve), all granted to `ORG_ADMIN`.
- Inspection decisions/executions are audited (`quality.inspection.created`, `quality.inspection.item_recorded`, `quality.inspection.item_executed`, `quality.inspection.approved`) and idempotency operations added to `IdempotencyRecord_operation_check`: `quality_inspection.create`, `quality_inspection.record_item`, `quality_inspection.approve`.
- No inspection plans/sampling, CAPA/non-conformance lifecycle, cancellation/reopen, partial quantity, or lot-level split inspections invented; those require owner business-policy decisions.

## Slice H (transportation / delivery) assumptions
- Scope is the minimum authorized baseline for transportation/delivery linked to existing posted sales shipments.
- `Vehicle` and `Driver` are tenant-scoped master records with create/list/get/update and `ACTIVE`/`INACTIVE` status. Codes are unique per organization. Only `ACTIVE` vehicle/driver can be used for dispatch.
- `DeliveryShipment` is linked 1:1 to an existing same-tenant `SalesShipment` (`salesShipmentId`, unique per org). Creation is rejected unless the source `SalesShipment` is `POSTED` and belongs to the same organization (cross-tenant references return uniform 404/not-found mapping; unposted returns invalid-state mapping).
- Shipment lifecycle baseline (minimal, explicit): `DRAFT -> IN_TRANSIT` (dispatch), `IN_TRANSIT -> DELIVERED` (confirm delivery), `IN_TRANSIT -> EXCEPTION` (report exception), `EXCEPTION -> IN_TRANSIT` (resolve exception), `DRAFT -> CANCELLED`. Delivered/cancelled are terminal. Cancellation is allowed only before dispatch (`DRAFT`) to avoid inventing post-dispatch cancellation/stock/logistics reversal policy.
- Dispatch requires an assigned `ACTIVE` vehicle and `ACTIVE` driver (provided at create or at dispatch). Dispatch records actor/time and is auditable.
- Delivery proof is required on delivery confirmation: `recipientName` + `deliveredAt` timestamp are mandatory; `note`/`proofReference` are optional. Proof is stored as one `DeliveryProof` per delivered shipment and is immutable.
- Delivery exceptions are tracked as `DeliveryException` records with states `OPEN`/`RESOLVED` and auditable report/resolve transitions. Only one OPEN exception is allowed at a time per shipment (partial unique index). Reporting an exception moves shipment to `EXCEPTION`; resolving moves it back to `IN_TRANSIT`.
- `ShipmentEvent` is append-only lifecycle/tracking history (`SHIPMENT_CREATED`, `SHIPMENT_DISPATCHED`, `EXCEPTION_REPORTED`, `EXCEPTION_RESOLVED`, `DELIVERY_CONFIRMED`, `SHIPMENT_CANCELLED`).
- Permissions seeded: `transportation.read`, `transportation.manage_fleet`, `transportation.manage_shipment`, `transportation.confirm_delivery`, all granted to `ORG_ADMIN`.
- Idempotency operations added to `IdempotencyRecord_operation_check`: `vehicle.create`, `vehicle.update`, `driver.create`, `driver.update`, `delivery_shipment.create`, `delivery_shipment.dispatch`, `delivery_shipment.report_exception`, `delivery_shipment.resolve_exception`, `delivery_shipment.confirm_delivery`, `delivery_shipment.cancel`.
- No pricing, route optimization, GPS tracking, carrier integrations, proof-of-delivery signature capture, partial delivery quantities, or multi-leg/carrier handoff workflow invented.
