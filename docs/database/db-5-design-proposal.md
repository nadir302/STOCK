# DB-5 Design Proposal - Sorties & retours (Revision 1.2, DRAFT)

- **Scope:** Outbound sales orders/shipments and returns (customer returns + supplier returns) posting through the existing DB-3 inventory ledger boundary. DB-5 adds business-document tables and reviewed SECURITY DEFINER functions; no stock balance/movement table DML outside DB-3-owned paths.
- **Status:** **Design only - no schema, migration, service, or test file written; awaiting approval.**
- **Baseline:** DB-4 committed on local \`main\` at \`046ae0f\` (DB-3a \`abc07f3\`, DB-3b \`bdc52c0\`, closeout \`5b2ae67\`). Dev DB migrated DB-0..DB-4 (6 migrations), \`reconcile_stock_balances(NULL)\` zero drift. Backups: \`stockflow-dev-backup-db3a-20261216.dump\`, \`...db3b-20261216.dump\`, \`...db4-20261216.dump\` (do not overwrite). Nothing pushed.
- **Process prerequisites (unchanged):** migrate-diff workflow; no \`prisma migrate dev\` (P3006/P3018); additive migrations only; custom-object drops reverted; fresh \`stockflow_test\` proof before dev; dev backup before dev migration.

## Revision 1.2 change log

| Item | Resolution (folded, pending approval) | Sections |
|---|---|---|
| D19 (N1) | Re-created shipment after reversal allowed (DB-4 D17 analogue). REVERSED shipment frees shipped quantity (DB-3 ISSUE reversal restores stock) -> new SalesShipment (new id/lines/movements) against same SO line under normal rules (D8 tolerance, DEF-15). Same SalesShipment.id terminal after REVERSED; re-post same id with new key rejected by state guard (`23514 shipment_already_reversed`), same pattern as `receipt_already_reversed` DB-4 D16. DB-3 reversal rows linked via `reversalOfMovementId` (`StockMovement_reversal_uq`); new shipment creates new movements (new idempotencyKey, new legNo namespace), no reversal-of-reversal, no reuse of original movements. No new guard/audit linkage beyond D16/D6. Traceability: SO line -> shipment lines -> movement ids. | 4.4, 5, 6, 16 |
| D20 (N2) | Customer return vs later-cancelled SO: defensively impossible/unreachable. `post_customer_return` requires referenced SalesShipmentLine POSTED (same org/SO, shipment not REVERSED). SO not cancellable if posted shipment exists (D3/D7). If a shipment is later REVERSED, existing POSTED customer return remains unaffected (independent document/movements). Posting return against REVERSED shipment rejected by state guard. | 4.1, 4.5, 5, 6 |
| D21 (N3) | No `GoodsReceiptLine.returnedQuantity` projection. `PurchaseOrderLine.returnedQuantity` (D11) is sufficient for PO-line net-received guard (`returnedQuantity <= receivedQuantity - alreadyReturnedQuantity` on PO line). Supplier return references PO line (required) + optional GoodsReceiptLine for traceability only; no per-receipt-line return projection (returns may span partial receipts). PO status unchanged by returns (D11). | 3.6, 4.6, 5, 6 |
| D22 (N4) | No QUARANTINED source for sales shipment ISSUE (no DB-5a exception). D8 = ON_HAND only. DB-3 ISSUE requires ON_HAND source state; quarantined stock must be QUARANTINE_RELEASEd first (DB-3) then shipped. DB-5a wrapper must not bypass. | 3.4, 4.3, 5, 6 |

## Revision 1.1 change log

| Item | Resolution (folded, pending approval) | Sections |
|---|---|---|
| D1 | Split into DB-5a / DB-5b. DB-5a = Customer master, Sales orders, line-level reservations (reusing StockReservation), picking/shipment, ISSUE via DB-3, \`so\` lock class, shipment reversal. DB-5b = Customer returns (referenced to shipment lines), Supplier returns (referenced to PO lines), CUSTOMER_RETURN/SUPPLIER_RETURN, return reversals. Separate migrations/tests/reports/commits; DB-5b starts only after DB-5a accepted in writing. | 1, 4, 16 |
| D5/D6/D7 | Reuse StockReservation DB-3 directly; one reservation per SO line; \`businessReferenceType='SALES_ORDER'\` + \`businessReferenceId=salesOrderId\`; additive 1:1 join \`SalesOrderLineReservation\`. Shipment line carries nullable \`reservationId\` -> ISSUE with reservationId; wrapper consumes via DB-3 \`consume_stock_reservation\` (partial D18 allowed) so \`reserved = SUM(events)\` holds. SO cancellable only when no posted shipment and no ACTIVE reservation - explicit \`release_stock_reservation\` first, no implicit release. Shipment reversal <-> consumed reservation: no implicit unconsume; mirror DB-3 D21 (reversal restores onHand only, reservation stays CONSUMED terminal; partial keeps remaining claim); new reservation created explicitly if wanted. Serial reversal per DB-3 R5. | 3, 4, 5, 6 |
| D8 | Over-shipment tolerance default 0, per-line configurable > 0; over-ship rejected \`23514 so_over_shipment\` unless within tolerance. Source ON_HAND only. | 3, 4, 6 |
| D9 | Customer return referenced to \`SalesShipmentLine\`; guard \`returnedQuantity <= shippedQuantity - alreadyReturnedQuantity\` per line (\`23514 return_exceeds_shipped\`). CUSTOMER_RETURN posts onHand +q in chosen bucket (ON_HAND or QUARANTINED per DB-3 D5); serial -> RETURNED (DB-3 §13). Document \`{DRAFT, POSTED, REVERSED}\`, immutable after POSTED (\`23514 return_immutable\`), reversible via DB-3 reversal path (atomic wrapper, \`operation='reverse_customer_return'\` + legNo, mirror DB-4 D16). | 3, 4, 6 |
| D11 | Supplier return referenced to \`PurchaseOrderLine\` + optional \`GoodsReceiptLine\`; guard \`returnedQuantity <= receivedQuantity - alreadyReturnedQuantity\` on PO line (\`23514 return_exceeds_received\`). PO line gains \`returnedQuantity\` projection maintained by wrapper; PO status unchanged by returns. Serial -> RETURNED_TO_SUPPLIER (DB-3 §13). Document \`{DRAFT, POSTED, REVERSED}\`, immutable after POSTED, reversible via DB-3 reversal path. | 3, 4, 6 |
| D14 | New \`so\` advisory lock class ordinal 10 after \`po\` (9). Shipment/customer return: \`so\` X lock on SO id + DB-3 balance locks in global order. Supplier return: reuse \`po\` X lock ordinal 9 + DB-3 balance locks. No new class beyond \`so\` (10). | 4, 6 |
| D15 | Permissions (additive seed, ORG_ADMIN only, no new roles). DB-5a: \`sales.read\`, \`sales.manage_customer\`, \`sales.create_order\`, \`sales.approve_order\`, \`sales.ship\`, \`sales.cancel_order\`. DB-5b: \`returns.read\`, \`returns.manage_customer_return\`, \`returns.manage_supplier_return\`. | 6, 16 |
| D16 | Idempotency operations (additive). 5a: \`create_customer, update_customer, create_sales_order, submit_sales_order, approve_sales_order, reject_sales_order, cancel_sales_order, create_sales_shipment, record_shipment_line, submit_sales_shipment, post_sales_shipment, reverse_sales_shipment\`. 5b: \`create_customer_return, record_customer_return_line, submit_customer_return, post_customer_return, reverse_customer_return, create_supplier_return, record_supplier_return_line, submit_supplier_return, post_supplier_return, reverse_supplier_return\`. Whole-document claim + per-line legNo 0..n-1 stable order + operation namespace barrier (mirror DB-4 D6/D16). | 6, 16 |
| D18 | Audit keys/actions (additive). \`sales.customer.created/updated\`, \`sales.order.created/submitted/approved/rejected/cancelled\`, \`sales.shipment.created/submitted/posted/reversed\`, \`returns.customer_return.created/submitted/posted/reversed\`, \`returns.supplier_return.created/submitted/posted/reversed\`. Extend \`inventory_audit_allowed_keys()\` + TS \`AUDIT_METADATA_ALLOWED_KEYS\` additively; A7 parity test extended. | 6, 16 |

## 0. Scope confirmation

**DB number/topic:** DB-5 is **Sorties & retours** (outbound + returns), as requested. No roadmap/backlog conflict found. Proposed file: \`docs/database/db-5-design-proposal.md\` (revision 1.1, uncommitted until approval).

## 1. In scope / out of scope

**In scope (D1 - proposed split, pending approval):**
- **DB-5a:** Customer master, Sales Order (header + lines), line-level reservations (reusing DB-3 \`StockReservation\`), Sales Shipment (header + lines), ISSUE posting via DB-3, \`so\` lock class, shipment reversal.
- **DB-5b:** Customer Return (header + lines, referenced to shipment lines), Supplier Return (header + lines, referenced to PO lines), CUSTOMER_RETURN/SUPPLIER_RETURN posting via DB-3, return reversals.

**Explicitly out of scope:** invoicing/AR/AP, pricing/discounts/taxes, credit notes, RFQ, blanket orders, ASN/EDI, putaway tasks, quality inspection workflow beyond DB-3 quarantine movements, HTTP endpoints (separate API phase), reporting/analytics, multi-currency conversion, DB-6, carrier integration, partial-pick waves/WMS.

## 2. DB-3 / DB-4 contact points (must preserve)

- **DB-3 posting boundary:** runtime has SELECT + EXECUTE only on intended public definer surface; no runtime table DML on inventory tables. All new definer functions pinned \`search_path = pg_catalog, public\`, \`REVOKE ALL ... FROM PUBLIC\`, runtime EXECUTE only on intended public functions. Internal helpers/guards no runtime EXECUTE.
- **DB-3 movements used:** \`ISSUE\` (shipment), \`CUSTOMER_RETURN\` (customer return), \`SUPPLIER_RETURN\` (supplier return). Existing \`MovementType\` already contains them.
- **DB-3 reservations:** reuse \`StockReservation\` / \`StockReservationEvent\` (ACTIVE/RELEASED/CONSUMED/EXPIRED; events CREATED/CONSUMED/RELEASED/EXPIRED). Use \`businessReferenceType='SALES_ORDER'\`, \`businessReferenceId=salesOrderId\`. Consume/release/expire only through DB-3 reservation functions to preserve \`reserved = SUM(events)\` / balance invariant.
- **DB-3 invariants unchanged:** StockBalance only mutable stock qty projection; append-only movement/reservation-event ledgers; idempotency claim/complete/replay + payload-hash conflict; DEF-14..18; reconciliation zero drift; D25/reservation/quarantine/serial/reversal rules; DB-3b linked-id exclusions (\`reversal_not_allowed_for_movement_type\` vs \`movement_not_reversible\`); serial status transitions only via posting functions.
- **DB-4 contacts:** Supplier Return references \`PurchaseOrderLine\` (and optional \`GoodsReceiptLine\`) for received-net quantity guard; reuses PO advisory lock class ordinal 9. DB-4 receipt_immutable and D16/D17/D18 remain unchanged.
- **DB-2/DEF-15:** inactive product/warehouse/location cannot receive/issue stock at posting (\`23514 inactive_placement\` equivalent). Product baseUnitId must match line unit.
- **Tenant isolation:** every table/row scoped by \`organizationId\`; composite FKs \`(organizationId,...)\`; no cross-org links.
- **Audit/idempotency parity:** additive extension of \`inventory_audit_allowed_keys()\` and TS \`AUDIT_METADATA_ALLOWED_KEYS\` together; additive \`IdempotencyRecord_operation_check\` extension.

## 3. Proposed model (summary)

### 3.1 Customer (new master) — DB-5a (D2)
- Columns: id UUID PK, organizationId, code, name, status enum \`CustomerStatus {ACTIVE, INACTIVE}\` default ACTIVE, contactName/email/phone NULL, taxId NULL, currencyCode NULL (ISO-4217 shape), paymentTerms NULL, createdAt/updatedAt.
- Constraints: unique (organizationId, code), composite unique (organizationId,id), FK org RESTRICT, non-empty code/name, currency shape.
- Rules: soft status only; no hard delete; INACTIVE blocks new SO creation (D2) but not posting of already-approved documents except where DEF-15 applies to master data used by posting.

### 3.2 SalesOrder / SalesOrderLine — DB-5a (D2, D3, D4, D8, D17)
- SalesOrder: id, organizationId, customerId, soNumber, status enum \`SalesOrderStatus {DRAFT,PENDING_APPROVAL,APPROVED,PARTIALLY_SHIPPED,SHIPPED,CLOSED,CANCELLED}\`, createdBy/approvedBy/cancelledBy users, timestamps, note.
- SalesOrderLine: id, organizationId, salesOrderId, lineNo, productId, baseUnitId, orderedQuantity (>0), shippedQuantity (>=0 default 0, maintained by wrappers), overShipmentTolerance (>=0 default 0), unitPrice NULL >=0, currencyCode NULL, requestedDate NULL, sourceWarehouseId, sourceStorageLocationId, note.
- Constraints: unique (org,soNumber), unique (org,soId,lineNo), composite uniques for FKs, FKs to Customer/Product/UoM/Warehouse/StorageLocation/AppUser RESTRICT, baseUnitId matches Product.baseUnitId (trigger/guard), SoD approver != creator (\`approval_separation_of_duties\`).
- Over-shipment guard (D8): \`shippedQuantity <= orderedQuantity + overShipmentTolerance\`; reject \`23514 so_over_shipment\` when exceeded.

### 3.3 SalesOrderLineReservation — DB-5a (D5, D6, D7)
- Additive 1:1 join table: organizationId, salesOrderLineId, reservationId, createdAt.
- Composite FKs: (org,salesOrderLineId) -> SalesOrderLine; (org,reservationId) -> StockReservation.
- Unique (org,salesOrderLineId) and unique (org,reservationId) enforce one reservation per SO line and one line per reservation.
- Reservation created via DB-3 \`create_stock_reservation\` with \`businessReferenceType='SALES_ORDER'\`, \`businessReferenceId=salesOrderId\`.

### 3.4 SalesShipment / SalesShipmentLine — DB-5a (D3, D4, D8, D12, D13)
- SalesShipment: id, organizationId, salesOrderId, shipmentNumber, status enum \`SalesShipmentStatus {DRAFT,POSTED,REVERSED}\` (no CANCELLED; DRAFT abandonable), createdBy/postedBy/reversedBy, postedAt/reversedAt, note.
- SalesShipmentLine: id, organizationId, salesShipmentId, salesOrderLineId, lineNo, shippedQuantity (>0), sourceState \`MovementState\` (ON_HAND only, D8/D22), lotId NULL, reservationId NULL, movementId NULL, note.
- Child serial table (if serial-tracked): \`SalesShipmentLineSerial(organizationId, salesShipmentLineId, productSerialId)\`.
- Constraints: unique (org,shipmentNumber), unique (org,shipmentId,lineNo), partial unique (org,movementId) where not null, composite FKs; line references SO line of same SO (trigger/guard); 1:1 line->movement.

### 3.5 CustomerReturn / CustomerReturnLine — DB-5b (D9, D12, D13)
- Header: id, organizationId, salesOrderId, returnNumber, status enum \`CustomerReturnStatus {DRAFT,POSTED,REVERSED}\`, createdBy/postedBy/reversedBy, postedAt/reversedAt, note.
- Line: id, organizationId, customerReturnId, salesShipmentLineId, lineNo, returnedQuantity (>0), destinationState \`MovementState\` (ON_HAND or QUARANTINED), lotId NULL, movementId NULL, note.
- Child serial table: \`CustomerReturnLineSerial\`.
- Guard: \`returnedQuantity <= shippedQuantity - alreadyReturnedQuantity\` per shipment line net of reversals (\`23514 return_exceeds_shipped\`). Reference must be a POSTED shipment line belonging to same org/SO.
- Serial: CUSTOMER_RETURN posts onHand +q in chosen bucket (ON_HAND or QUARANTINED per DB-3 D5); serial -> RETURNED (DB-3 §13).

### 3.6 SupplierReturn / SupplierReturnLine — DB-5b (D11, D12, D13)
- Header: id, organizationId, purchaseOrderId, returnNumber, status enum \`SupplierReturnStatus {DRAFT,POSTED,REVERSED}\`, createdBy/postedBy/reversedBy, postedAt/reversedAt, note.
- Line: id, organizationId, supplierReturnId, purchaseOrderLineId, goodsReceiptLineId NULL (optional evidence link), lineNo, returnedQuantity (>0), sourceState \`MovementState\` (ON_HAND or QUARANTINED), lotId NULL, movementId NULL, note.
- Child serial table: \`SupplierReturnLineSerial\`.
- Guard: \`returnedQuantity <= receivedQuantity - alreadyReturnedQuantity\` on PO line net of reversals (\`23514 return_exceeds_received\`). PO line gains \`returnedQuantity\` projection maintained by wrapper; PO status unchanged by returns.
- Serial: -> RETURNED_TO_SUPPLIER (DB-3 §13).

## 4. Posting / lifecycle rules (proposed)

### 4.1 Sales order — DB-5a (D2, D3, D7)
- Create: customer must be ACTIVE. DRAFT editable.
- Submit/approve/reject/cancel: DB-4 D3 pattern; SoD on approve/reject; reject -> DRAFT (clears approval fields).
- Cancel allowed only DRAFT/PENDING_APPROVAL/APPROVED with no posted shipments and no ACTIVE reservations. Explicit \`release_stock_reservation\` required first; no implicit release.

### 4.2 Reservations — DB-5a (D5, D6, D7)
- Reuse DB-3 \`StockReservation\` directly (no parallel reservation ledger).
- One reservation per SO line via \`SalesOrderLineReservation\` (1:1). Reservation references SO via \`businessReferenceType='SALES_ORDER'\`, \`businessReferenceId=salesOrderId\`.
- Shipment line carries nullable \`reservationId\`; when present wrapper consumes via DB-3 \`consume_stock_reservation\` (partial D18 allowed) so \`reserved = SUM(events)\` holds. Wrapper must not insert CONSUMED events directly.

### 4.3 Shipment posting — DB-5a (D4, D8, D12, D13, D16)
- \`post_sales_shipment\` is a single atomic SECURITY DEFINER wrapper.
- Preconditions: permission \`sales.ship\`; active org/actor; shipment DRAFT; SO APPROVED/PARTIALLY_SHIPPED; each line maps to same SO; source product/location ACTIVE (DEF-15); quantity > 0; no over-shipment beyond ordered+tolerance (\`23514 so_over_shipment\`); source ON_HAND only.
- For each line in stable order (lineNo,id asc, legNo 0..n-1): resolve/validate lot/serial (D13); lock \`so\` (ordinal 10) on SO id + DB-3 balance locks in global order; if reservationId present, consume reservation via DB-3 \`consume_stock_reservation\`; post ISSUE movement through DB-3 posting path/composition with operation namespace \`post_sales_shipment\`, idempotency key, legNo, \`businessReferenceType='SALES_SHIPMENT'\`, \`businessReferenceId=shipmentId\`.
- Store movementId on shipment line; increment SO line shippedQuantity; recompute SO status.
- Idempotency: whole-shipment claim (D6 pattern), replay same key/payload returns same result; payload mismatch 23514.

### 4.4 Shipment reversal — DB-5a (D7, D12, D14, D16)
- \`reverse_sales_shipment\` atomic wrapper (DB-4 D9/D16 pattern): \`so\` X lock on SO id + DB-3 balance locks in global order; verify all movements reversible per DB-3 R1-R6 incl. linked-id exclusions and serial guards; reverse via DB-3 reversal core with operation \`reverse_sales_shipment\` + same key/legNo; decrement shippedQuantity; recompute SO status; set shipment REVERSED + audit.
- Reservation interaction (D7): no implicit unconsume; mirror DB-3 D21. Reversal restores onHand only; reservation stays CONSUMED terminal (partial keeps remaining claim, including where reservation was partially consumed before shipment). New reservation created explicitly if wanted. Serial reversal per DB-3 R5.
- Re-created shipment after reversal (D19/N1): allowed under a **new SalesShipment id** (new lines/movements), subject to normal D8 tolerance/DEF-15 rules. Same SalesShipment.id is terminal after REVERSED; re-post same id with new key rejected `23514 shipment_already_reversed` (DB-4 D16 pattern). DB-3 reversal rows remain linked via `reversalOfMovementId` (`StockMovement_reversal_uq`); no reversal-of-reversal, no reuse of original movements. Traceability: SO line -> shipment lines -> movement ids.

### 4.5 Customer return posting/reversal — DB-5b (D9, D12, D13, D14, D16)
- \`post_customer_return\`: atomic wrapper; permission \`returns.manage_customer_return\`; \`so\` X lock on SO id + DB-3 balance locks; validates referenced SalesShipmentLine is POSTED (same org/SO, shipment not REVERSED) and net-return guard; posts CUSTOMER_RETURN movement (destination ON_HAND or QUARANTINED) with operation \`post_customer_return\` + legNo; increments shipment-line/SO-line return projection (as modeled); serial -> RETURNED per DB-3 §13.
- \`reverse_customer_return\`: atomic wrapper; same lock/order rules; reverses via DB-3 reversal path with operation \`reverse_customer_return\` + legNo; decrements return projection; sets return REVERSED.

### 4.6 Supplier return posting/reversal — DB-5b (D11, D12, D13, D14, D16)
- \`post_supplier_return\`: atomic wrapper; permission \`returns.manage_supplier_return\`; reuse \`po\` X lock ordinal 9 + DB-3 balance locks; validates PO line (+ optional GoodsReceiptLine for traceability only) and net-received guard at PO-line level; posts SUPPLIER_RETURN movement (source ON_HAND or QUARANTINED) with operation \`post_supplier_return\` + legNo; increments PO line \`returnedQuantity\` projection; PO status unchanged by returns; serial -> RETURNED_TO_SUPPLIER per DB-3 §13.
- \`reverse_supplier_return\`: atomic wrapper; same locks; reverses via DB-3 reversal path with operation \`reverse_supplier_return\` + legNo; decrements PO line returnedQuantity; sets return REVERSED.

## 5. D-items (status table)

| ID | Item | Status |
|---|---|---|
| D1 | Split DB-5a / DB-5b (separate migrations/tests/reports/commits; 5b after 5a accepted in writing) | Proposed (revised, pending approval) |
| D2 | Customer master minimum fields / uniqueness / soft status | Proposed (pending approval) |
| D3 | SO/shipment/return lifecycles (reject->DRAFT, no REJECTED; docs DRAFT/POSTED/REVERSED) | Proposed (pending approval) |
| D4 | One shipment belongs to one SO (simple) | Proposed (pending approval) |
| D5 | Reuse StockReservation DB-3 directly (no parallel ledger) | Proposed (revised, pending approval) |
| D6 | 1:1 SO line <-> reservation join; reservation references SO via businessReferenceType/Id; shipment line nullable reservationId | Proposed (revised, pending approval) |
| D7 | Cancel only with no posted shipment and no ACTIVE reservation; explicit release first; reversal does not unconsume (DB-3 D21 mirror) | Proposed (revised, pending approval) |
| D8 | Over-shipment tolerance default 0 per line configurable; reject \`so_over_shipment\`; source ON_HAND only | Proposed (revised, pending approval) |
| D9 | Customer return referenced to SalesShipmentLine; net-return guard; ON_HAND/QUARANTINED destination; serial RETURNED | Proposed (revised, pending approval) |
| D10 | Customer return serial/quantity rules detail (as drafted + D9) | Proposed (pending approval) |
| D11 | Supplier return referenced to PO line (+ optional GoodsReceiptLine); net-received guard; PO line returnedQuantity projection; PO status unchanged | Proposed (revised, pending approval) |
| D12 | Atomic reversal wrappers via DB-3 reversal path; no reversal-of-reversal; immutable posted docs | Proposed (pending approval) |
| D13 | Lot/serial resolve/create inside definer wrapper before posting locks; DB-3 serial guard GUC; no runtime table DML | Proposed (pending approval) |
| D14 | New \`so\` lock class ordinal 10 after \`po\` 9; no new class beyond so | Proposed (revised, pending approval) |
| D15 | Permissions additive / ORG_ADMIN only (5a sales.*, 5b returns.*) | Proposed (revised, pending approval) |
| D16 | Idempotency operations additive (5a/5b lists); whole-doc claim + legNo + namespace barrier | Proposed (revised, pending approval) |
| D17 | Optional unitPrice/currencyCode on SO line only; no totals/tax/discount/AR/AP | Proposed (pending approval) |
| D18 | Audit actions/keys additive; allow-list parity DB+TS; A7 parity extended | Proposed (revised, pending approval) |
| D19 (N1) | Re-created shipment after reversal allowed (new shipment id), same id terminal (`shipment_already_reversed`); no reversal-of-reversal | Proposed (revised, pending approval) |
| D20 (N2) | Customer return vs later-cancelled/reversed SO/shipment: defensive guards; posted return independent of later shipment reversal | Proposed (revised, pending approval) |
| D21 (N3) | Supplier return projection PO-line only; no GoodsReceiptLine.returnedQuantity | Proposed (revised, pending approval) |
| D22 (N4) | Sales shipment source ON_HAND only; QUARANTINED forbidden (no DB-5a exception) | Proposed (revised, pending approval) |

## 6. Named constraints / guardrails (proposed)

- New named constraints: \`so_over_shipment\`, \`return_exceeds_shipped\`, \`return_exceeds_received\`, \`return_immutable\`, \`shipment_immutable\`.
- Reused: \`approval_separation_of_duties\`, \`inactive_placement\`, \`idempotency_payload_mismatch\`, \`StockMovement_reversal_uq\`, DB-3 reversal/serial guards.

## 7. Resolved ambiguities N1..N4 / remaining open points

1. **Re-created shipment after reversal (DB-4 D17 analogue):** recommended **yes** — a REVERSED shipment may be re-created/re-posted against the same SO line via a **new shipment id** (new document/movements), subject to normal over-shipment/tolerance/DEF-15 rules; same shipment id remains terminal. *Status: Proposed (pending approval).*
2. **Customer return when SO later cancelled:** recommended **no** — customer return may reference a POSTED shipment line only when the referenced SO/shipment context is valid; do not allow return creation/posting against a cancelled SO workflow state except where explicitly defined. Recommended guard: shipment line must be POSTED and belong to same org/SO; SO cancellation is already blocked when posted shipments exist (D3/D7), so this should be unreachable by normal lifecycle; enforce defensively. *Status: Proposed (pending approval).*
3. **Supplier return projection scope:** D11 sets PO line \`returnedQuantity\` projection and keeps PO status unchanged. Confirm whether GoodsReceiptLine also needs a returned projection or whether PO-line net is sufficient for DB-5b. *Status: Proposed (pending approval).*
4. **Shipment source QUARANTINED:** D8 fixes ON_HAND only for sales shipment ISSUE. Confirm no exception needed in DB-5a. *Status: Proposed (pending approval).*

## 16. DB-5a / DB-5b scope split and exit criteria (D1)

### DB-5a (first)
**Scope:** Customer master; SalesOrder/SalesOrderLine; SalesOrderLineReservation; SalesShipment/SalesShipmentLine (+ serial links); reserve/release integration via DB-3; post/reverse shipment (ISSUE); \`so\` lock class ordinal 10; D2-D8/D12-D18 aspects applicable to sales/shipments.

**Exit criteria (must all be true before DB-5a accepted):**
- Design approved in writing for DB-5a scope.
- Fresh \`stockflow_test\` migration proof (DB-0..DB-4 + DB-5a) green.
- DB-3/DB-4 regression green (all existing suites/tests pass).
- DB-5a integration tests green (runtime) covering: customer CRUD/status; SO lifecycle + SoD + reject->DRAFT; reservation 1:1/linkage + consume via DB-3 + no direct event DML; shipment post happy/partial/over-ship tolerance/\`so_over_shipment\`; DEF-15; serial/lot resolve-create; D6 idempotency replay/mismatch/namespace barrier; shipment reversal atomicity + D21 reservation-stays-CONSUMED semantics; cancel rules (no posted shipment, no ACTIVE reservation); permissions/42501; audit parity; cross-org/INVITED/SUSPENDED/inactive-org denial zero side effects; reconciliation zero drift.
- \`pnpm verify\` green. Dev backup taken; dev migrated; post-migration sanity green. One DB-5a commit, nothing pushed.

### DB-5b (second, only after DB-5a accepted in writing)
**Scope:** CustomerReturn/lines (+serial links), SupplierReturn/lines (+serial links), post/reverse customer/supplier returns, net-return/net-received guards, PO line returnedQuantity projection.

**Exit criteria (must all be true before DB-5b accepted):**
- DB-5a accepted in writing.
- Design approved in writing for DB-5b scope.
- Fresh \`stockflow_test\` migration proof (DB-0..DB-5a + DB-5b) green.
- DB-3/DB-4/DB-5a regression green.
- DB-5b integration tests green covering: customer return referenced to shipment line + net-return guard + ON_HAND/QUARANTINED + serial RETURNED; supplier return referenced to PO line (+ optional receipt line) + net-received guard + PO lock ordinal 9 + returnedQuantity projection + PO status unchanged + serial RETURNED_TO_SUPPLIER; post/reverse idempotency/namespace barrier; immutability \`return_immutable\`; permissions/42501; audit parity; denial zero side effects; reconciliation zero drift.
- \`pnpm verify\` green. Dev backup taken; dev migrated; post-migration sanity green. One DB-5b commit, nothing pushed.

## 17. Non-goals / guardrails

- No DB-6.
- No HTTP endpoints/services/controllers.
- No weakening of DB-3 posting boundary / no runtime table DML.
- No \`prisma migrate dev\`.
- No dev DB changes during design.
- No secrets printed; \`.env\` ignored.

## Implementation notes (DB-5a, additive - approved sections unchanged)

Recorded during DB-5a implementation (revision 1.2 contract approved in writing). These are additive consistency notes, not rewrites of D1..D22.

- **(a) Reserved-line posting composition:** \`post_sales_shipment\` posts unreserved lines as direct \`ISSUE\` movements under \`operation='post_sales_shipment'\` + stable \`legNo\` (DB-3 \`inventory_apply_sides_delta\` + class-4 balance locks). Reserved lines are posted by DB-3 \`consume_stock_reservation\` (partial allowed), so their movement carries DB-3's \`consume_reservation\` operation and legNo 0, with a deterministic per-leg inner idempotency key derived from the document key. The outer \`post_sales_shipment\` claim remains the document-level idempotency boundary (D6/D16).
- **(b) Reservation join linkage:** \`SalesOrderLineReservation\` is created/updated by \`record_shipment_line\` when a \`reservationId\` is supplied (after validating reservation reference/scope/status). Reservation create/release/expire remain the DB-3 public reservation functions (D5).
- **(c) Outbound lot/serial are validated, not created:** shipment lines require an existing lot for lot-tracked products and complete, IN_STOCK/RETURNED serial lists for serial-tracked products; an outbound ISSUE cannot manufacture a lot/serial. DB-4 inbound auto-create is unchanged (D13 for outbound = resolve/validate).
- **(d) \`submit_sales_shipment\` is audit-only:** shipment statuses are \`{DRAFT,POSTED,REVERSED}\` (D5), so submit records \`sales.shipment.submitted\` without a status transition (same as DB-4 DEF-24).
- **(e) \`SalesOrder.CLOSED\` is administrative:** the guard allows \`SHIPPED -> CLOSED\` but no DB-5a public function sets it (same as DB-4 PO \`CLOSED\`); tracked as DEF-25.
- **(f) \`create_sales_order\` is atomic for header+lines:** DB-5a has no separate \`add_sales_order_line\` function; lines are supplied as a JSON array in the create call (DEF-29).
- **(g) Lock ordering:** the \`so\` class (ordinal 10) is acquired before DB-3 balance/reservation locks, mirroring the accepted DB-4 \`po\`-then-balance ordering; all DB-3 lock classes remain acquired in their own ascending order inside DB-3 helpers.

## Implementation notes (DB-5b, additive - approved sections unchanged)

Recorded during DB-5b implementation (revision 1.2 contract approved in writing). Additive consistency notes, not rewrites of D1..D22.

- **(h) Customer return net guard is dynamic (no projection columns):** \`post_customer_return\` sums POSTED \`CustomerReturnLine.returnedQuantity\` on the referenced shipment line plus prior lines of the same document in \`(lineNo,id)\` order and compares against \`SalesShipmentLine.shippedQuantity\` (\`return_exceeds_shipped\`). No \`returnedQuantity\` column is added to \`SalesShipmentLine\` or \`SalesOrderLine\`; §4.5's "(as modeled)" projection is realized only on the supplier PO line. Reversing a customer return moves it out of the POSTED sum and frees the guard.
- **(i) Supplier net guard and projection:** \`post_supplier_return\` checks \`PurchaseOrderLine.returnedQuantity + line.returnedQuantity > receivedQuantity\` (\`return_exceeds_received\`) and increments \`returnedQuantity\` per line inside the wrapper. \`reverse_supplier_return\` decrements with \`GREATEST(0, ...)\`. PO status is never changed by supplier returns/reversals. DB-4 \`reverse_goods_receipt\` does not adjust \`returnedQuantity\`, so a receipt reversal may leave \`returnedQuantity > receivedQuantity\`; further returns are blocked until the projection is reduced by reversing a return or receiving more stock (tracked as DEF-32).
- **(j) Submit operations are audit-only:** \`submit_customer_return\` / \`submit_supplier_return\` validate DRAFT status and at least one line, then record \`returns.*_return.submitted\` without a status transition (return statuses are \`{DRAFT,POSTED,REVERSED}\`; same pattern as DB-4 DEF-24). Tracked as DEF-30.
- **(k) D20 shipment reversal vs serial interaction:** non-serial shipment reversal succeeds while a POSTED customer return references its lines; the return stays POSTED and reversible, and posting/recording against a REVERSED shipment is rejected \`return_shipment_not_posted\`; CANCELLED SOs are rejected. For serialized lines, DB-3's serial-link guard blocks reversing the shipment while the serialized return is POSTED (\`serial_status_link_mismatch\`) because the return is a later effective movement link on each serial; reversing the customer return first restores ISSUED and allows the shipment reversal. Tracked as DEF-31.
- **(l) Allowed parent statuses:** customer return create requires the SO in \`APPROVED\`, \`PARTIALLY_SHIPPED\`, \`SHIPPED\`, or \`CLOSED\`; supplier return create/post requires the PO in \`APPROVED\`, \`PARTIALLY_RECEIVED\`, \`RECEIVED\`, or \`CLOSED\`. Record/post always re-check the referenced shipment is POSTED and the parent is not CANCELLED/DRAFT.
- **(m) Placement and traceability details:** customer return destination warehouse/location is derived from the referenced SO line's \`sourceWarehouseId\`/\`sourceStorageLocationId\`; supplier return source warehouse/location is derived from the PO line's \`destinationWarehouseId\`/\`destinationStorageLocationId\`. Customer return destination state and supplier return source state are \`ON_HAND\` or \`QUARANTINED\`; reversals swap sides through DB-3. Optional \`SupplierReturnLine.goodsReceiptLineId\` is traceability-only (must exist, match the PO line and PO, belong to a POSTED receipt, and its lot must agree when both carry a lot); no per-receipt projection is maintained (D21). Serial transitions follow DB-3 (customer: ISSUED/SOLD -> RETURNED, and serial must be on the referenced shipment line; supplier: IN_STOCK/RETURNED -> RETURNED_TO_SUPPLIER).
