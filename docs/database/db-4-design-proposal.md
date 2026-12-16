# DB-4 Design Proposal - Purchasing / Inbound Supply (Revision 1.4, DRAFT)

- **Scope:** Suppliers + Purchase Orders + Goods Receipts. DB-4 adds business-document tables and reviewed SECURITY DEFINER functions that post goods receipts through the existing DB-3 inventory ledger boundary (RECEIPT movements). No schema, migration, service, or test file is written in this pass.
- **Status:** **Design only — no schema, migration, service, or test file written; awaiting approval.**
- **Baseline:** DB-3 closed on local \`main\` at \`5b2ae67\` (DB-3a \`abc07f3\`, DB-3b \`bdc52c0\`). Dev DB has 5 migrations applied (db0 -> db3b), \`reconcile_stock_balances(NULL)\` zero drift. Open backlog: DEF-19, DEF-20..23.
- **Process prerequisites (unchanged):** migrate-diff workflow (\`docs/deployment-notes.md\`, \`apps/api/scripts/generate-migration.mjs\`); no \`prisma migrate dev\` (P3006/P3018); additive migrations only; custom-object drops reverted; dev backup before dev migration.

## Revision 1.4 change log

| Item | Resolution | Sections |
|---|---|---|
| D18 | REVERSED/POSTED receipt header and lines fully immutable. No field edits on GoodsReceipt/GoodsReceiptLine once POSTED (including after REVERSED). Guard trigger (INVOKER, DB-3 pattern) rejects UPDATE/DELETE when status is POSTED or REVERSED except the single POSTED->REVERSED transition performed inside reverse_goods_receipt (sets status=reversedAt/reversedByUserId). Any other update rejected with 23514 receipt_immutable. Corrections/re-receipt only via new receipt (D17). | 4, 6, 7, 12, 15 |

## Revision 1.3 change log

| Item | Resolution | Sections |
|---|---|---|
| D17 | Re-receipt after reversal allowed under normal D4/D8 rules (freed receivedQuantity receivable again; over-receipt tolerance/po_over_receipt/DEF-15 apply). No new guard/audit linkage beyond D9/D16; new receipt = new document/movements (independent rows, not reversal-of-reversal, not reuse of original movement). Same receipt id is terminal after reversal (receipt_already_reversed). | 3, 6, 7, 12, 15 |

## Revision 1.2 change log

| Item | Resolution | Sections |
|---|---|---|
| D16 | reverse_goods_receipt per-line reversal idempotency mapping (mirrors D6): one whole-receipt claim (operation='reverse_goods_receipt', caller key); per-line reversals use same operation+key+legNo (receipt line id ascending) through DB-3 reversal path; operation namespace barrier (never reuses reverse_movement/post_movement); deterministic replay; double-reversal blocked by state guard (23514 receipt_already_reversed) + DB-3 StockMovement_reversal_uq backstop. | 7, 9, 15 |

## Revision 1.1 change log (re-opened item resolutions)

| Item | Resolution | Sections |
|---|---|---|
| D3 | Reject returns PO to DRAFT (PENDING_APPROVAL -> DRAFT); clears approvedByUserId/approvedAt; appends purchasing.po.rejected; no REJECTED terminal status; re-submit goes through submit_purchase_order. | 2, 6, 7, 15 |
| D5 | GoodsReceipt.status = {DRAFT, POSTED, REVERSED} (CANCELLED dropped). DRAFT has no movements/side effects and is abandonable without status transition. POSTED reversed only via atomic reverse_goods_receipt wrapper -> REVERSED + reversedAt/reversedByUserId. No cancel-posted-receipt path. | 4, 6, 7, 15 |
| D6 | One whole-receipt idempotency claim (operation='post_goods_receipt', caller key, legNo=0..n-1 stable order). Per-line movements use same operation+key+legNo through DB-3 path; DB-3 A1 uniqueness makes replay deterministic. Operation namespace is collision barrier (post_goods_receipt never uses post_movement). Replay same key/payload -> stored receipt id; different payload -> 23514 idempotency_payload_mismatch. | 7, 9, 15 |
| D7 | Lot/serial resolve/create inside same SECURITY DEFINER wrapper, before posting locks (DB-3 A4). Serial transition per DB-3 §13 (RECEIVED or IN_STOCK) with transaction-local serial-transition flag for wrapper duration. Runtime has no lot/serial table DML in DB-4 path; existing DB-2 ProductLot runtime INSERT/UPDATE grants remain unchanged and are not widened/relied on by DB-4 path. DEF-16 unchanged. | 5, 7, 15 |
| D9 | reverse_goods_receipt is a single atomic SECURITY DEFINER wrapper: lock po class (ordinal 9) then DB-3 balance locks for all line movements (sorted, DB-3 §8.4 global order), verify all reversible per R1-R6 (incl. linked-id exclusions + serial statusAfter guard), call DB-3 reversal path per line, decrement PO line receivedQuantity, recompute PO status, set receipt REVERSED + audit. Any failure rolls back whole tx (no partial reversal/decrement). Not public-step orchestration. | 6, 7, 8, 9, 12, 15 |
| D13 | Intentional: inactive supplier blocks new PO creation but does not block receiving against already-APPROVED PO. DEF-15 still enforced for product/warehouse/location at posting. | 1, 7, 12, 15 |

## Revision 1 change log

| Item | Change | Sections |
|---|---|---|
| Initial draft | DB-4 purchasing/inbound supply design (Suppliers, Purchase Orders, Goods Receipts) posting through DB-3 ledger boundary. D1..D15 proposed (pending approval). | all |

## Scope and exclusions

**In scope (D1):** Supplier master, Purchase Order (header + lines), Goods Receipt (header + lines), receipt posting that creates DB-3 RECEIPT movements, PO received-quantity projection, purchasing permissions/audit/idempotency, DEF coverage and test plan.

**Explicitly out of scope:** invoicing/AP, three-way match, RFQ, blanket PO, supplier returns (later movement/doc), ASN/EDI, putaway tasks, quality inspection workflow beyond existing DB-3 quarantine movements, HTTP endpoints, reporting/analytics, multi-currency conversion, tax. No DB-5 work.

## 0. Model in one paragraph

A \`Supplier\` is a tenant-owned party master (ACTIVE/INACTIVE). A \`PurchaseOrder\` is a tenant-owned approval document with one or more \`PurchaseOrderLine\` rows, each requesting one DB-2 \`Product\` into a destination warehouse/location in base units. A \`GoodsReceipt\` belongs to exactly one PO and contains \`GoodsReceiptLine\` rows referencing PO lines; posting the receipt is a single atomic DB-4 definer transaction that (for each line, in deterministic order) resolves/creates lot/serial rows as required, calls the DB-3 \`post_stock_movement\` invariant path for a \`RECEIPT\` (ON_HAND or QUARANTINED destination state), stores the resulting movement id on the receipt line, and updates PO-line \`receivedQuantity\` / PO status. No DB-4 code writes \`StockBalance\` or \`StockMovement\` rows directly; the DB-3 ledger boundary remains the only stock-mutation path.

## ERD

```text
Organization 1---* Supplier
Organization 1---* PurchaseOrder *---1 Supplier
Organization 1---* PurchaseOrder *---1 AppUser (createdBy / approvedBy)
PurchaseOrder 1---* PurchaseOrderLine *---1 Product (baseUnitId must match)
PurchaseOrderLine *---1 Warehouse
PurchaseOrderLine *---1 StorageLocation (same org+warehouse)
PurchaseOrder 1---* GoodsReceipt
GoodsReceipt 1---* GoodsReceiptLine *---1 PurchaseOrderLine
GoodsReceipt *---1 AppUser (createdBy / postedBy)
GoodsReceiptLine 0..1---1 StockMovement (org,id)  [posted RECEIPT movement]
GoodsReceiptLine *---0..1 ProductLot (when lot-tracked)
GoodsReceiptLine 1---* GoodsReceiptLineSerial? (or serial ids payload; see D7) ---1 ProductSerial

DB-3 (unchanged): StockMovement/StockBalance/StockReservation* remain the ledger/projection;
post_stock_movement remains the posting path. DB-4 functions CALL it; they do not replace it.
```

## 1. Supplier (D2)

Columns: `id` UUID PK, `organizationId`, `code` text, `name` text, `status` enum `SupplierStatus {ACTIVE, INACTIVE}` default `ACTIVE`, `contactName` text NULL, `contactEmail` text NULL, `contactPhone` text NULL, `taxId` text NULL, `currencyCode` char(3)/text NULL (ISO-4217 shape), `paymentTerms` text NULL, `createdAt`, `updatedAt`.

Constraints/indexes:
- PK `id`.
- Unique `(organizationId, code)`.
- Composite unique `(organizationId, id)` for tenant-safe FKs.
- FK `(organizationId) -> Organization(id)` RESTRICT.
- CHECK `code` non-empty/trimmed length bounds; `name` non-empty.
- CHECK `currencyCode` NULL or uppercase 3 letters.

Rules: soft status only, no hard delete (no runtime DELETE; table has no runtime DML). INACTIVE supplier blocks new PO creation (D13) but does not invalidate existing approved POs/receipts.

## 2. PurchaseOrder (D3, D4)

Columns: `id` UUID PK, `organizationId`, `supplierId`, `poNumber` text, `status` enum `PurchaseOrderStatus {DRAFT, PENDING_APPROVAL, APPROVED, PARTIALLY_RECEIVED, RECEIVED, CLOSED, CANCELLED}`, `createdByUserId`, `approvedByUserId` NULL, `approvedAt` timestamptz NULL, `submittedAt` timestamptz NULL, `cancelledAt` timestamptz NULL, `cancelledByUserId` NULL, `note` text NULL, `createdAt`, `updatedAt`.

Constraints/indexes:
- Unique `(organizationId, poNumber)`.
- Composite unique `(organizationId, id)`.
- FK `(organizationId, supplierId) -> Supplier(organizationId, id)` RESTRICT.
- FK `(organizationId, createdByUserId/approvedByUserId/cancelledByUserId) -> AppUser(organizationId, id)` RESTRICT.
- CHECK status/approval/cancel field coherence (approved fields set only when approved/received/closed as applicable; cancelled fields only when CANCELLED).
- SoD: `approvedByUserId IS NULL OR approvedByUserId <> createdByUserId` (trigger + function re-check, DB-3 pattern, `23514 approval_separation_of_duties`).

Rejection (D3 resolution): `reject_purchase_order` is allowed only from `PENDING_APPROVAL`; it sets status back to `DRAFT`, clears `approvedByUserId`/`approvedAt` if set, records audit event `purchasing.po.rejected`, and requires SoD (`approver != creator`). No `REJECTED` terminal status is introduced. Re-submission uses `submit_purchase_order` again.

## 3. PurchaseOrderLine (D4, D8, D12)

Columns: `id` UUID PK, `organizationId`, `purchaseOrderId`, `lineNo` int, `productId`, `baseUnitId`, `orderedQuantity` Decimal(18,6), `receivedQuantity` Decimal(18,6) NOT NULL DEFAULT 0, `overReceiptTolerance` Decimal(18,6) NOT NULL DEFAULT 0, `unitPrice` Decimal(18,6) NULL, `currencyCode` text NULL, `expectedDate` date NULL, `destinationWarehouseId`, `destinationStorageLocationId`, `note` text NULL, `createdAt`, `updatedAt`.

Constraints/indexes:
- Unique `(organizationId, purchaseOrderId, lineNo)`.
- Composite unique `(organizationId, id)`.
- Composite unique `(organizationId, purchaseOrderId, id)` for receipt-line FK.
- FK `(organizationId, purchaseOrderId) -> PurchaseOrder(organizationId, id)` RESTRICT.
- FK `(organizationId, productId) -> Product(organizationId, id)` RESTRICT.
- FK `(organizationId, baseUnitId) -> UnitOfMeasure(organizationId, id)` RESTRICT.
- FK `(organizationId, destinationWarehouseId, destinationStorageLocationId) -> StorageLocation(organizationId, warehouseId, id)` RESTRICT.
- CHECK `orderedQuantity > 0`, `receivedQuantity >= 0`, `overReceiptTolerance >= 0`.
- CHECK `receivedQuantity <= orderedQuantity + overReceiptTolerance` (projection guard; posting function is authoritative).
- CHECK `unitPrice IS NULL OR unitPrice >= 0`; currency shape check.
- CHECK line product `baseUnitId` equals `Product.baseUnitId` (trigger/function guard, because FK alone cannot compare to Product row).

Rules: one product per line. Over-receipt not allowed unless tolerance > 0 and within tolerance (D4/D8). `receivedQuantity` is a maintained projection updated only by posting/reversal definer functions. After a receipt reversal, decremented `receivedQuantity` frees quantity for re-receipt under a new receipt (D17), subject to the same D4/D8/DEF-15 rules.

## 4. GoodsReceipt (D5, D6, D9)

Columns: `id` UUID PK, `organizationId`, `purchaseOrderId`, `receiptNumber` text, `status` enum `GoodsReceiptStatus {DRAFT, POSTED, REVERSED}`, `createdByUserId`, `postedByUserId` NULL, `postedAt` timestamptz NULL, `reversedAt` timestamptz NULL, `reversedByUserId` NULL, `note` text NULL, `createdAt`, `updatedAt`.

Constraints/indexes:
- Unique `(organizationId, receiptNumber)`.
- Composite unique `(organizationId, id)`.
- Composite unique `(organizationId, purchaseOrderId, id)` (optional, for consistency).
- FK `(organizationId, purchaseOrderId) -> PurchaseOrder(organizationId, id)` RESTRICT.
- FK actor fields to `AppUser(organizationId,id)` RESTRICT.
- CHECK posted/reversed field coherence by status.

Rule (D5 resolution): one PO per receipt header. `CANCELLED` is not used. A DRAFT receipt has no movements/side effects and is abandonable without a status transition. A POSTED receipt can only be reversed via the atomic `reverse_goods_receipt` wrapper, which sets status = `REVERSED` and `reversedAt`/`reversedByUserId`. No "cancel a posted receipt" path. No field edits on a POSTED or REVERSED receipt header/lines (D18, immutable terminal audit document); corrections/re-receipt only via a new receipt (D17).

## 5. GoodsReceiptLine (D5, D6, D7, D8, D11)

Columns: `id` UUID PK, `organizationId`, `goodsReceiptId`, `purchaseOrderLineId`, `lineNo` int, `receivedQuantity` Decimal(18,6), `destinationState` `MovementState` (ON_HAND or QUARANTINED, DB-3), `lotId` NULL, `movementId` NULL, `note` text NULL, `createdAt`, `updatedAt`.

Constraints/indexes:
- Unique `(organizationId, goodsReceiptId, lineNo)`.
- Composite unique `(organizationId, id)`.
- FK `(organizationId, goodsReceiptId) -> GoodsReceipt(organizationId, id)` RESTRICT.
- FK `(organizationId, purchaseOrderId, purchaseOrderLineId) -> PurchaseOrderLine(organizationId, purchaseOrderId, id)` RESTRICT (requires receipt/line PO consistency; enforced by trigger/function too).
- FK `(organizationId, productId, lotId) -> ProductLot(organizationId, productId, id)` RESTRICT when lotId present (productId resolved from PO line; enforced in function/trigger).
- FK `(organizationId, movementId) -> StockMovement(organizationId, id)` RESTRICT.
- Partial unique `(organizationId, movementId) WHERE movementId IS NOT NULL` (one receipt line owns one movement).
- CHECK `receivedQuantity > 0`.
- CHECK destinationState in ('ON_HAND','QUARANTINED').

Serials: serial-tracked lines require serial IDs captured for the line (implementation detail: child table `GoodsReceiptLineSerial(organizationId, goodsReceiptLineId, productSerialId)` with composite FKs, or equivalent normalized structure) so posting is deterministic and auditable; no serial IDs for non-serial products. (See D7 flag.)

## 6. State machines

### PurchaseOrder
```text
DRAFT -> PENDING_APPROVAL -> APPROVED -> PARTIALLY_RECEIVED -> RECEIVED -> CLOSED
  ^            |                 \
  |            +-> DRAFT (reject, SoD; clears approval fields; audit purchasing.po.rejected)
  |                              +-> CANCELLED (only if no receipts)
  +------------------------------+ (CANCELLED from DRAFT)
PENDING_APPROVAL -> CANCELLED (only if no receipts)
APPROVED -> CANCELLED (only if no receipts)

Not allowed: CANCELLED from PARTIALLY_RECEIVED/RECEIVED/CLOSED. No REJECTED terminal status.
```
Posting effects: first successful receipt moves APPROVED -> PARTIALLY_RECEIVED; when all lines fully received (within tolerance) -> RECEIVED. CLOSED is an explicit administrative close (optional terminal) after RECEIVED (or policy-defined); cannot close with open unposted receipts. Reversal recomputes status (RECEIVED/PARTIALLY_RECEIVED -> PARTIALLY_RECEIVED/APPROVED as remaining receivedQuantity dictates).

### GoodsReceipt
```text
DRAFT -> POSTED
POSTED -> REVERSED (atomic reverse_goods_receipt wrapper only)
```
No CANCELLED status. DRAFT has no movements/side effects and is abandonable without a status transition. No edit after POSTED, including after REVERSED, except the single POSTED -> REVERSED transition performed inside `reverse_goods_receipt` (D5/D9/D18). Reversal sets status = REVERSED and reversedAt/reversedByUserId. A REVERSED receipt is a terminal, immutable audit document.

## 7. Posting function set, permissions, in-database auth

All public functions are `SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE ... TO stockflow_runtime` only. Internal helpers/guards are not executable by runtime. No runtime table DML on inventory tables or on DB-4 purchasing tables.

**Public functions (proposed):**
- `create_supplier`, `update_supplier`
- `create_purchase_order`, `submit_purchase_order`, `approve_purchase_order`, `reject_purchase_order`, `cancel_purchase_order`
- `create_goods_receipt`, `record_goods_receipt_line`, `submit_goods_receipt`, `post_goods_receipt`, `reverse_goods_receipt`

**Internal helpers (no runtime EXECUTE):** purchasing permission/assert helpers (or reuse DB-3 `inventory_assert_permission` pattern / shared assert function only if additively exposed safely), PO status guards, receipt-line validation, PO received-quantity recompute helper, audit/idempotency helpers reused from DB-3 pattern.

**In-DB auth (same as DB-3):** each public function asserts active org + active same-org actor + required permission inside the DB before any write. SoD for PO approval/rejection/receipt posting decisions where applicable: approver <> creator (`23514 approval_separation_of_duties`).

**Permission codes (D10, additive seed):** `purchasing.read`, `purchasing.manage_supplier`, `purchasing.create_po`, `purchasing.approve_po`, `purchasing.receive_po`, `purchasing.cancel_po`. Default grant to existing `ORG_ADMIN` role per DB-3 pattern; no new roles invented.

| Operation family | Permission |
|---|---|
| supplier create/update | `purchasing.manage_supplier` |
| PO create/submit/cancel (draft-side) | `purchasing.create_po` / `purchasing.cancel_po` as applicable |
| PO approve/reject | `purchasing.approve_po` |
| receipt create/record/submit/post/reverse | `purchasing.receive_po` |
| read models/views | `purchasing.read` (service-layer; DB SELECT grants follow table grant policy) |

**Posting boundary (D6, D7, critical):** `post_goods_receipt(...)` is a thin definer wrapper. For each receipt line (stable order: line number / receipt line id ascending) it:
1. validates receipt/PO/line state, actor/org/permission, destination ACTIVE (DEF-15), supplier/PO eligibility (D13), over-receipt tolerance (D8).
2. resolves/creates `ProductLot`/`ProductSerial` as needed inside the same SECURITY DEFINER wrapper, before DB-3 posting locks are taken (DB-3 A4). Serial transition uses DB-3 §13 receipt transition (RECEIVED or IN_STOCK) with a transaction-local serial-transition flag for the wrapper duration. Runtime has no lot/serial table DML in the DB-4 path; existing DB-2 `ProductLot` runtime INSERT/UPDATE grants remain unchanged and are not widened/relied on by DB-4. DEF-16 guard behavior unchanged.
3. calls DB-3 `post_stock_movement` (or equivalent internal DB-3 posting function surface) to create the RECEIPT movement with `destinationState` ON_HAND/QUARANTINED, `businessReferenceType='PURCHASE_RECEIPT'`, `businessReferenceId=receiptId`, idempotency operation `post_goods_receipt` + caller key + `legNo` (D6).
4. stores movement id on receipt line (1:1), increments PO line `receivedQuantity`, recomputes PO status.

It does **not** directly `INSERT/UPDATE` `StockBalance` or `StockMovement`. Any additive extension to DB-3 functions must preserve existing signatures/behavior.

**Whole-receipt reversal (D9, D16, D17, critical):** `reverse_goods_receipt(...)` is a single atomic SECURITY DEFINER wrapper (not public-step orchestration). In one transaction it:
1. claims idempotency for the whole call (operation=`reverse_goods_receipt`, caller-supplied key; see D16 mapping below) and locks the `po` class lock (ordinal 9) on the PO id.
2. verifies receipt is `POSTED` (not already `REVERSED`); if already REVERSED, rejects `23514 receipt_already_reversed` before any movement is attempted.
3. acquires DB-3 balance locks for every line's movement (sorted, DB-3 §8.4 global order), verifies every line's movement is reversible per DB-3 R1-R6 (including linked-id exclusions and serial `statusAfter` guard), and pre-checks each line is unreversed under the PO lock (DB-3 `StockMovement_reversal_uq` remains the last-line backstop).
4. invokes the DB-3 reversal path for each line with the same operation=`reverse_goods_receipt` + same idempotency key + `legNo = 0..n-1` in stable order (receipt line id ascending, matching D6). `StockMovement(organizationId, operation, idempotencyKey, legNo)` uniqueness (DB-3 A1) makes whole-receipt reversal replay deterministic — a replay cannot insert a subset or a duplicate.
5. decrements `PurchaseOrderLine.receivedQuantity`, recomputes PO status (RECEIVED/PARTIALLY_RECEIVED -> PARTIALLY_RECEIVED/APPROVED as dictated by remaining receivedQuantity), sets `GoodsReceipt.status = REVERSED` + `reversedAt`/`reversedByUserId`, appends audit.

If any line fails, the whole transaction rolls back — no partial reversal, no partial receivedQuantity decrement.

**Re-receipt after reversal (D17):** A REVERSED receipt's PO lines may be re-received under a **new** `GoodsReceipt` against the same PO, subject to normal D4/D8 rules: `receivedQuantity` was decremented on reversal, so the freed quantity is receivable again; over-receipt tolerance, `23514 po_over_receipt`, and DEF-15 (`inactive_placement` for product/warehouse/location INACTIVE) all apply as normal at the new receipt's posting. No new guard or audit linkage is required beyond D9/D16: the reversal already wrote its own `purchasing.receipt.reversed` audit row and DB-3 reversal movement rows; the new receipt writes its own `purchasing.receipt.posted` audit and new movements. The two receipts are separate documents with separate ids; the PO line's `receivedQuantity` is a projection recomputed from effective (non-reversed) receipt lines, and the DB-3 ledger reflects the net effect. Traceability remains via the PO line -> receipt lines -> movement ids chain (D11).

The DB-3 reversal rows remain linked to their original movements via `reversalOfMovementId` (DB-3 `StockMovement_reversal_uq` — one reversal per original movement). A new receipt against the same PO line creates new movements (new idempotency key, new `legNo` namespace for that call), not a reversal-of-reversal and not a reuse of the original movement. The original reversal row stays; the new receipt's movements are independent rows. This is consistent with DB-3 R1 (a REVERSAL cannot be reversed) and requires no DB-3 change.

Not allowed: re-posting the same `GoodsReceipt` id again after reversal — its status is `REVERSED`, terminal for that document; a new key against the same receipt id is rejected by the state guard (`23514 receipt_already_reversed`); a new receipt id is the only re-receipt path. This is a document-level rule, not a movement-level one.

**Immutability (D18):** No field edits on `GoodsReceipt` or `GoodsReceiptLine` once the receipt is POSTED (including after REVERSED). Guard trigger (INVOKER, DB-3 guard pattern) rejects UPDATE/DELETE when header status is POSTED or REVERSED, except the single allowed POSTED -> REVERSED transition performed inside `reverse_goods_receipt` (sets status=`REVERSED`, `reversedAt`, `reversedByUserId`). Any other update — including line edits, quantity edits, PO linkage changes — is rejected with `23514 receipt_immutable`. No runtime EXECUTE needed; runtime has SELECT only on these tables and the only writer is the definer wrapper. Audit rows (`purchasing.receipt.posted` / `purchasing.receipt.reversed`) remain append-only per DB-3 audit pattern; edits are not possible, so no audit rewrite path exists.

Named constraints (D17/D18): `23514 receipt_already_reversed` (state guard), `23514 receipt_immutable` (guard trigger), plus existing `po_over_receipt`, `inactive_placement`, `idempotency_payload_mismatch`.

**D16 idempotency mapping (reversal):** one `IdempotencyRecord` claim row for the whole call (operation=`reverse_goods_receipt`). Operation namespace is the collision barrier: `reverse_goods_receipt` never reuses `reverse_movement` or `post_movement`; direct reversal callers keep operation `reverse_movement`, DB-4 wrapper callers use `reverse_goods_receipt` exclusively. Replay same key/payload -> stored receipt id returned, no re-reversal; different payload -> `23514 idempotency_payload_mismatch`. A second `reverse_goods_receipt` against an already-REVERSED receipt with a new key is rejected by the state guard (`23514 receipt_already_reversed`) before any movement is attempted. LegNo stability: computed the same way as posting legs (receipt line id ascending), so the same receipt produces the same leg numbering on post and on reverse; no reliance on insertion order or wall-clock. No new named constraint beyond `23514 receipt_already_reversed` and existing `idempotency_payload_mismatch`; `StockMovement_reversal_uq` is reused as-is.

## 8. Locking matrix

Global order is the DB-3 rule: acquire locks in deterministic `(class, key)` order across the full operation; never upgrade shared->exclusive.

| Class (ordinal) | Key | Mode | Used by |
|---:|---|---|---|
| 1 product | `(org, productId)` | shared/exclusive per DB-3 rules | receipt posting when lot/serial/product identity involved (DB-3 A4) |
| 2 balance key | `(org, product, warehouse, location, lot-or-zero)` | exclusive (DB-3) | movement posting inside DB-3 path |
| 3 movement | movement id | exclusive | reversals |
| 4 transfer group | transferGroupId | exclusive | transfer reversal (unchanged) |
| 5 reservation | reservation id | exclusive | reservation ops (unchanged) |
| 6 adjustment | adjustment id | exclusive | adjustment ops (unchanged) |
| 7 discrepancy | discrepancy id | exclusive | discrepancy ops (unchanged) |
| 8 count (cnt) | count id | exclusive | count ops (unchanged) |
| **9 po** | **`(org, purchaseOrderId)`** | **exclusive** | PO submit/approve/cancel/post-receipt/reverse-receipt paths that mutate PO/line projections |
| 10 receipt (optional) | `(org, goodsReceiptId)` | exclusive | receipt post/reverse |

Rules (D8): `post_goods_receipt` computes the full lock set up front (PO id, receipt id, all affected product/balance keys from lines in deterministic order), acquires class-9/10 document locks, then performs DB-3 posting calls which take their own balance locks in DB-3 order. The wrapper must not interleave document mutation and lock acquisition in a way that violates global ordering; implementation must document the exact combined order. PO line `receivedQuantity` check/update happens under class-9 PO lock to prevent concurrent over-receipt.

## 9. Idempotency (D14, D6)

DB-4 uses the DB-3 `IdempotencyRecord` contract (claim/complete/replay, same-key/same-payload returns stored response; same-key/different-payload conflict `23514`; PROCESSING never observable as committed success).

**New operations (additive allow-list extension):** `create_supplier`, `update_supplier`, `create_purchase_order`, `submit_purchase_order`, `approve_purchase_order`, `reject_purchase_order`, `cancel_purchase_order`, `create_goods_receipt`, `record_goods_receipt_line`, `submit_goods_receipt`, `post_goods_receipt`, `reverse_goods_receipt`.

`post_goods_receipt` (D6 resolution): one idempotency claim for the whole receipt call (operation = `post_goods_receipt`, caller-supplied idempotency key, `legNo = 0..n-1` for receipt lines in stable order — line number / receipt line id ascending). The wrapper's claim row is the only `IdempotencyRecord` row for that call. Per-line `StockMovement` rows are created through the DB-3 movement path with the same operation + idempotency key + `legNo`; `StockMovement(organizationId, operation, idempotencyKey, legNo)` uniqueness (DB-3 A1) makes whole-receipt replay deterministic. The operation namespace is the collision barrier: direct `post_stock_movement` callers use operation `post_movement` and can never collide with `post_goods_receipt` keys; `post_goods_receipt` never reuses `post_movement` as its operation. Replay same key/payload -> stored receipt id; different payload -> `23514 idempotency_payload_mismatch`; per-line movements are never re-inserted.

**`reverse_goods_receipt` (D16 resolution, mirrors D6):** one idempotency claim for the whole call (operation = `reverse_goods_receipt`, caller-supplied idempotency key, `legNo = 0..n-1` for receipt lines in stable order — receipt line id ascending, matching D6). The wrapper's claim row is the only `IdempotencyRecord` row for that call. Per-line reversal movements are created through the DB-3 reversal path with the same operation + idempotency key + `legNo`; `StockMovement(organizationId, operation, idempotencyKey, legNo)` uniqueness (DB-3 A1) makes whole-receipt reversal replay deterministic (no subset, no duplicate). Operation namespace is the collision barrier: `reverse_goods_receipt` never reuses `reverse_movement` or `post_movement`; direct reversal callers keep operation `reverse_movement`, DB-4 wrapper callers use `reverse_goods_receipt` exclusively. Replay same key/payload -> stored receipt id returned, no re-reversal; different payload -> `23514 idempotency_payload_mismatch`. A second `reverse_goods_receipt` against an already-REVERSED receipt with a new key is rejected by state guard `23514 receipt_already_reversed` before any movement is attempted. Per-line double-reversal backstop: DB-3 `StockMovement_reversal_uq` remains last-line backstop; wrapper pre-checks each line unreversed under PO lock and fails whole tx if any line already has a reversal row. LegNo stability same as posting (receipt line id ascending).

## 10. Views / reconciliation touchpoints

DB-4 does not change DB-3 reconciliation formulas. Required touchpoints:
- Existing `reconcile_stock_balances()` remains valid and must still return zero drift after receipt posting/reversal scenarios.
- Optional DB-4 convenience views (read-only): PO received summary, open PO lines, receipts by PO/movement. Any view is SECURITY INVOKER unless explicitly justified; runtime gets SELECT only as needed.
- Receipt-to-movement traceability is primary through `GoodsReceiptLine.movementId` FK (D11); `StockMovement.businessReferenceType='PURCHASE_RECEIPT'` / `businessReferenceId=receiptId` is secondary traceability.

## 11. DEF coverage

| DEF / rule | DB-4 impact |
|---|---|
| DEF-14 stock evidence / identity lock | No change to rule. Receipt posting creates movements/lots/serials through existing paths; product identity remains locked by existing evidence. |
| DEF-15 inactive master data cannot receive stock | Enforced at receipt posting (destination product/warehouse/location INACTIVE -> `23514 inactive_placement` via DB-3/DB-4 guard). D13: draft PO may reference inactive master data, posting may not. |
| DEF-16 serial status lifecycle | Receipt serial transitions must use allowed DB-3 transitions only; no new serial statuses; runtime grant model unchanged. |
| DEF-17 runtime SELECT on trigger-read tables | Any new DB-4 trigger-read table gets explicit runtime SELECT in same migration; privilege test added. |
| DEF-18 warehouse/location immutability after stock evidence | Unchanged; receipts use existing locations. |
| DEF-19..23 | Out of DB-4 scope except no regression; DEF-23 remains a known nuance. |

## 12. Acceptance / concurrency test plan (real PostgreSQL, `stockflow_runtime`)

All integration tests run against real PostgreSQL as `stockflow_runtime` except owner-only setup/assertions (per DB-3 pattern).

1. **Supplier CRUD/guards:** create/update, unique code per org, inactive supplier blocks new PO creation (D13), direct table DML denied.
2. **PO lifecycle:** DRAFT -> PENDING_APPROVAL -> APPROVED happy path; reject returns PENDING_APPROVAL -> DRAFT (approval fields cleared, purchasing.po.rejected audited, SoD enforced); cancel allowed only DRAFT/PENDING_APPROVAL/APPROVED with no receipts; invalid transitions rejected.
3. **Receipt posting happy path:** APPROVED PO, one receipt line posts one RECEIPT movement via DB-3 path; movement has correct type/state/qty/reference; `GoodsReceiptLine.movementId` set; PO line `receivedQuantity` incremented; PO becomes PARTIALLY_RECEIVED/RECEIVED.
4. **Atomicity:** multi-line receipt where a later line fails (over-receipt / inactive destination / invalid serial) rolls back all movements, all receipt-line movement links, and PO receivedQuantity changes.
5. **Over-receipt:** default tolerance 0 rejects excess (`23514 po_over_receipt`); tolerance > 0 allows within tolerance and rejects above.
6. **Concurrency:** two concurrent partial receipts against same PO line cannot both over-receive; one succeeds or both succeed only within remaining tolerance; final receivedQuantity consistent; no deadlock (lock-order test).
7. **Idempotency:** same-key/same-payload post_goods_receipt replay returns stored response, no duplicate movement, no double receivedQuantity; same-key/different-payload conflicts (`23514 idempotency_payload_mismatch`).
8. **Reversal (D9):** whole-receipt reversal reverses movements via DB-3 reversal path, decrements PO receivedQuantity in same transaction, recomputes PO status; fails whole reversal if any movement non-reversible (R1-R6 / serial consumed / linked-id exclusion); no partial reversal. Receipt becomes REVERSED.
9. **Re-receipt after reversal (D17):** reverse a posted receipt -> receivedQuantity decremented -> new receipt against the same PO line posts -> receivedQuantity back up -> PO status recomputes correctly -> reconciliation zero drift; same receipt id re-post after reversal rejected `23514 receipt_already_reversed`. New receipt creates independent movements (not reversal-of-reversal).
10. **DEF-15 / D13:** posting to INACTIVE product/warehouse/location rejected with named constraint; draft PO may reference inactive master data. Supplier deactivated after PO approval -> receipt still posts; supplier deactivated before PO creation -> create_purchase_order rejected with `23514 supplier_inactive`.
11. **Lot/serial (D7):** lot-tracked receipt creates/resolves lot before posting locks inside wrapper; serial-tracked receipt sets allowed serial status (RECEIVED/IN_STOCK per DB-3) and stores serial linkage; invalid serial transition rejected; no runtime lot/serial table DML required in DB-4 path.
12. **Permissions/auth:** every public function denies missing permission / wrong-org / INVITED/SUSPENDED/DEACTIVATED actor / inactive org with zero side effects; runtime has no table DML on Supplier/PO/Receipt tables.
13. **Audit/idempotency allow-list parity:** DB allow-list function equals TS `AUDIT_METADATA_ALLOWED_KEYS` after additive extension (A7 parity pattern).
14. **Reconciliation:** after mixed PO/receipt/reversal/property run, `reconcile_stock_balances()` returns zero drift.
15. **Privilege/catalog checks:** new permissions seeded; ORG_ADMIN has them; runtime EXECUTE only on intended public functions; no PUBLIC grants; internal helpers not executable.
16. **Receipt immutability (D18):** attempt UPDATE on a POSTED receipt header or line (any field) as runtime -> 42501 (no runtime table DML); as definer/wrapper context outside the POSTED -> REVERSED transition -> `23514 receipt_immutable`; the POSTED -> REVERSED transition inside `reverse_goods_receipt` succeeds; attempt DELETE on a POSTED/REVERSED receipt -> rejected (`23514 receipt_immutable` / guard).

## 13. Custom SQL inventory (expected)

- Enums: `SupplierStatus`, `PurchaseOrderStatus`, `GoodsReceiptStatus`.
- Tables/indexes/FKs/CHECKs as above (Prisma for structure; custom SQL for partial uniques/complex CHECKs/triggers as needed).
- Triggers: PO/receipt status field coherence, SoD guard, PO line baseUnit/product consistency guard, receipt-line/PO-line org consistency guard, append-only/no-delete guards where needed.
- SECURITY DEFINER functions: public DB-4 functions + internal helpers; `REVOKE ALL FROM PUBLIC`; runtime EXECUTE grants on public functions only.
- Additive extensions: `IdempotencyRecord_operation_check` allow-list, audit allow-list function, TS audit metadata keys, permission seed rows, ORG_ADMIN role-permission grants.
- Explicit grants: runtime `SELECT` on Supplier/PurchaseOrder/PurchaseOrderLine/GoodsReceipt/GoodsReceiptLine (and any receipt-serial child table); no runtime INSERT/UPDATE/DELETE.
- No changes to DB-3 balance math, movement/reservation/count/adjustment/discrepancy functions except additive-safe allow-list extensions.

## 14. DB-3 invariants that remain unchanged

- `StockBalance` is the only mutable stock quantity projection; `StockMovement` and reservation events remain append-only ledgers.
- No runtime table DML on inventory tables; runtime has SELECT + EXECUTE only on intended public surfaces.
- DB-3 SECURITY DEFINER posting boundary remains authoritative (pinned `search_path`, `REVOKE ALL FROM PUBLIC`, runtime EXECUTE only on intended public functions; internal helpers/guards not executable).
- Tenant isolation via composite FKs `(organizationId, ...)`; DB-2 SECURITY INVOKER rule for any new non-posting/non-definer helper.
- Idempotency claim/complete/replay contract and payload-hash conflict behavior unchanged.
- DEF-14..18 guarantees unchanged.
- Reconciliation zero-drift contract (`reconcile_stock_balances()`), D25/reservation/quarantine/serial invariants, reversal rules including DB-3b linked-id exclusions unchanged.
- Audit append-only + flat allow-list parity preserved (additive extension only).
- No changes to balance math, reservation semantics, transfer discrepancy logic, count/adjustment posting, or reconciliation formulas.

## 15. Decision status (proposed — pending approval)

| ID | Decision | Status | Notes / reopen flag |
|---|---|---|---|
| D1 | Suppliers + POs + Goods Receipts only; exclusions as listed | **Proposed (pending approval)** | — |
| D2 | Supplier model: code unique per org, ACTIVE/INACTIVE, contact/tax/currency/payment terms nullable; soft status only; composite FKs | **Proposed (pending approval)** | Consider whether `currencyCode` should be constrained to a known ISO list vs shape-only CHECK. |
| D3 | PO lifecycle DRAFT -> PENDING_APPROVAL -> APPROVED -> PARTIALLY_RECEIVED -> RECEIVED -> CLOSED + CANCELLED (from DRAFT/PENDING_APPROVAL/APPROVED only when no receipts); reject PENDING_APPROVAL -> DRAFT (clear approval fields, audit purchasing.po.rejected, SoD); no REJECTED terminal status; re-submit via submit_purchase_order | **Proposed (revised, pending approval)** | Resolution 1.1 applied. |
| D4 | PO line: one product per line, orderedQty, baseUnitId = Product.baseUnitId, nullable unitPrice/currency, expectedDate, destination warehouse/location; receivedQuantity projection; over-receipt not allowed unless per-line tolerance > 0 (default 0) | **Proposed (pending approval)** | — |
| D5 | One PO per receipt header; receipt DRAFT/POSTED/REVERSED (CANCELLED dropped); DRAFT abandonable with no status transition; POSTED reversed only via atomic reverse_goods_receipt wrapper setting REVERSED + reversedAt/reversedByUserId | **Proposed (revised, pending approval)** | Resolution 1.1 applied. |
| D6 | New thin SECURITY DEFINER `post_goods_receipt(...)` uses DB-3 posting path; one idempotency claim for whole receipt (operation='post_goods_receipt', caller key, legNo=0..n-1 stable order); per-line movements use same operation+key+legNo through DB-3 path; operation namespace prevents collision with post_movement; deterministic replay/conflict as specified | **Proposed (revised, pending approval)** | Resolution 1.1 applied. |
| D7 | Wrapper resolves/creates ProductLot/ProductSerial inside same SECURITY DEFINER wrapper before posting locks (DB-3 A4); DB-3 §13 serial transition + transaction-local serial-transition flag for wrapper duration; runtime has no lot/serial table DML in DB-4 path; existing DB-2 ProductLot runtime grants unchanged/not widened; DEF-16 unchanged | **Proposed (revised, pending approval)** | Resolution 1.1 applied. |
| D8 | receivedQuantity maintained by posting function in same transaction; over-receipt rejected `23514 po_over_receipt` unless within tolerance; exclusive `po` class lock (ordinal 9) + DB-3 balance locks; global (class,key) order per DB-3 §8.4 | **Proposed (pending approval)** | — |
| D9 | Atomic `reverse_goods_receipt` wrapper: lock po (ordinal 9) then DB-3 balance locks (sorted, §8.4), verify all lines reversible per R1-R6 + linked-id/serial statusAfter guards, reverse each line via DB-3 path, decrement PO receivedQuantity, recompute PO status, set receipt REVERSED + audit; any failure rolls back whole tx; not public-step orchestration | **Proposed (revised, pending approval)** | Resolution 1.1 applied. |
| D10 | Six permission codes: `purchasing.read`, `purchasing.manage_supplier`, `purchasing.create_po`, `purchasing.approve_po`, `purchasing.receive_po`, `purchasing.cancel_po`; default grant to existing ORG_ADMIN; no new roles; SoD in DB + function | **Proposed (pending approval)** | — |
| D11 | Structured linkage: receipt line -> movementId FK to StockMovement(organizationId,id), nullable until posted, partial unique when not null; 1:1 receipt line/RECEIPT movement; StockMovement.businessReferenceType/Id set to PURCHASE_RECEIPT/receipt id for traceability; no ledger row mutation | **Proposed (pending approval)** | — |
| D12 | Financials deferred: unitPrice/currencyCode nullable on PO line only; no totals/tax/AP/currency conversion | **Proposed (pending approval)** | — |
| D13 | PO creation allows DRAFT referencing INACTIVE supplier/product/location; receipt posting enforces DEF-15; INACTIVE supplier blocks new PO creation but not receiving against already-APPROVED PO (intentional; deactivation after approval does not block receipt) | **Proposed (revised, pending approval)** | Resolution 1.1 applied. |
| D14 | New idempotency operations + audit events as listed; `inventory_audit_allowed_keys()` + TS allow-list extended additively; A7 parity test extended | **Proposed (pending approval)** | — |
| D15 | Scope exclusions explicitly listed | **Proposed (pending approval)** | — |
| D16 | reverse_goods_receipt per-line reversal idempotency mapping mirrors D6: one whole-receipt claim (operation='reverse_goods_receipt', caller key, legNo=0..n-1 stable order); per-line reversals via DB-3 path with same operation+key+legNo; operation namespace barrier (never reuses reverse_movement/post_movement); replay same key/payload -> stored receipt id/no re-reversal, different payload -> 23514 idempotency_payload_mismatch; second reverse of already-REVERSED receipt with new key -> 23514 receipt_already_reversed; StockMovement_reversal_uq backstop + pre-check under PO lock; legNo stable (receipt line id ascending) | **Proposed (revised, pending approval)** | Resolution 1.2 applied. |
| D17 | Re-receipt after reversal allowed under normal D4/D8 rules: reversed receipt's PO lines may be re-received under a new GoodsReceipt (new id) against same PO; freed receivedQuantity receivable again; over-receipt tolerance/po_over_receipt/DEF-15 apply normally. No new guard/audit linkage beyond D9/D16 (reversal wrote audit+reversal movements; new receipt writes own audit+independent movements; separate docs/ids; PO line receivedQuantity is projection from effective non-reversed lines). Original reversal rows remain linked via reversalOfMovementId (not reversal-of-reversal, no reuse). Same receipt id is terminal after reversal (23514 receipt_already_reversed); new receipt id is only re-receipt path. | **Proposed (revised, pending approval)** | Resolution 1.3 applied. |
| D18 | POSTED/REVERSED receipt header and lines fully immutable (no field edits). Guard trigger (INVOKER, DB-3 pattern) rejects UPDATE/DELETE when status POSTED or REVERSED, except single POSTED->REVERSED transition inside reverse_goods_receipt (sets status/reversedAt/reversedByUserId). Any other update rejected 23514 receipt_immutable. Corrections/re-receipt only via new receipt (D17). Audit rows append-only; no rewrite path. | **Proposed (revised, pending approval)** | Resolution 1.4 applied. |

## 16. Awaiting approval

**Awaiting approval — no schema, migration, service, or test file will be written until this design is explicitly approved.**  
After approval: fresh test DB first, dev backup before dev migration, additive migration only, reviewed SQL, runtime/owner boundary tests, full regression, then one DB-4 commit (nothing pushed).


## Implementation consistency notes (additive, 2026-12-16)

- (a) **Posting/reversal composition (D6/D16):** `post_goods_receipt` / `reverse_goods_receipt` are implemented as SECURITY DEFINER wrappers that compose DB-3 internal helpers (`inventory_apply_sides_delta`, advisory balance locks, `inventory_reverse_movement_core`) and insert receipt `StockMovement` rows with `operation='post_goods_receipt'` / `operation='reverse_goods_receipt'` + stable `legNo` (receipt line id ascending). They do **not** call public `post_stock_movement` / `reverse_stock_movement` (those hardcode `post_movement`/`reverse_movement` and would break the D6/D16 operation namespace barrier). DB-3 balance/movement invariants remain enforced; no runtime table DML granted.
- (b) **ERD/table list (D7):** `GoodsReceiptLineSerial` is part of the DB-4 schema (org-scoped link table: receipt line -> ProductSerial, composite FKs, unique (org,line,serial)). It is used for serial-tracked receipt lines and validated during posting.
- (c) **D14 operation allow-list:** `add_purchase_order_line` is included in the idempotency operation allow-list extension (in addition to the operations listed in D14).
- (d) **submit_goods_receipt:** audit-only marker (no status transition). D5 defines only `{DRAFT, POSTED, REVERSED}`; submit appends `purchasing.receipt.submitted` and completes idempotency but does not change receipt status. See **DEF-24**.
- (e) **Reversal lock ordering:** `reverse_goods_receipt` takes the PO advisory lock (ordinal 9 / `po` class) then per-line balance advisory locks and calls `inventory_reverse_movement_core` per line in stable line order. This preserves deterministic idempotency and no-partial-reversal atomicity; it is a narrower composition than DB-3's full global-key pre-scan.
- (f) **Lot/serial creation (D7):** wrapper auto-creates a lot (generated `RCV-<lineid8>`) when a lot-tracked line has no `lotId`; for serial-tracked lines it auto-creates ProductSerial rows + `GoodsReceiptLineSerial` links when none are pre-linked (quantity must be integer), then transitions serials to `IN_STOCK` under the DB-3 serial-transition GUC. Pre-linked lot/serial rows are resolved/validated.
