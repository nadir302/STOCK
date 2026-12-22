# Business Decisions Required (StockFlow 360 Backend)

Status: **NOT APPROVED**. These items are documented blockers/decision points only. No business rule was invented in code.

## D — Customer return disposition (and supplier-return linkage)

**Current implementation (verified):** `CustomerReturnDisposition` exists for POSTED customer return lines with `destinationState=QUARANTINED`, full line quantity, one disposition per line. Approval is atomic, idempotent, tenant-scoped, permissioned (`returns.manage_customer_return`), SoD-enforced, and audited. RESTOCK posts `QUARANTINE_RELEASE` (QUARANTINED -> ON_HAND). SCRAP posts `SCRAP` from QUARANTINED. `RETURN_TO_SUPPLIER` posts inventory-side `SUPPLIER_RETURN` movement from QUARANTINED only (no `SupplierReturn` procurement document created).

**Missing / decision needed:**
1. **SupplierReturn procurement document on RETURN_TO_SUPPLIER disposition** — create linked `SupplierReturn`/lines automatically, or keep inventory-only movement? Impact: procurement/commercial traceability, supplier debit/claim workflow, reconciliation. Safe default: keep inventory-only movement until supplier-return workflow/policy is defined; expose explicit linkage requirement.
2. **Partial disposition / multiple dispositions per return line** — currently full quantity, one disposition. Impact: real returns may need split decisions. Safe default: remain blocked; require line-split or quantity-based disposition model.
3. **Cancellation/reopen of disposition** — currently immutable after approval. Impact: operator correction flow. Safe default: remain blocked; require reversal/compensating workflow with audit/SoD.

## E — Goods receipt quality inspection

**Current implementation (verified):** `QualityInspection`/`InspectionItem` for POSTED goods receipts with QUARANTINED lines only; one inspection per GRN; one item per quarantine line; full quantity. Decisions PENDING/PASSED/FAILED/QUARANTINED; FAILED requires SCRAP or RETURN_TO_SUPPLIER. Approval is atomic, idempotent, tenant-scoped, permissioned (`quality.approve`), SoD-enforced (approver != creator and != any recorder), audited. PASSED releases via `QUARANTINE_RELEASE`; FAILED+SCRAP posts `SCRAP`; FAILED+RETURN_TO_SUPPLIER posts inventory-side `SUPPLIER_RETURN` (no SupplierReturn document); QUARANTINED remains quarantined.

**Missing / decision needed:**
1. **Sampling / partial inspection / split quantities** — currently full-line only. Impact: QC operations and throughput. Safe default: blocked until sampling policy and quantity model are defined.
2. **CAPA / non-conformance workflow** — not implemented. Impact: regulated quality management. Safe default: blocked; requires separate domain model.
3. **Reopen/re-inspection/cancellation** — terminal after approval. Impact: correction handling. Safe default: blocked; require compensating/audit policy.
4. **SupplierReturn document on RETURN_TO_SUPPLIER** — same as D.
5. **Quality gates for returns/manufacturing outputs** — not implemented. Impact: broader quality coverage. Safe default: blocked until scope/policy approved.

## G — Organization administration / platform tenancy

**Current implementation (verified):** Tenant-scoped user invitation/acceptance, deactivation/reactivation, custom roles, permission grants/revocations, role assignments, audit-log reads, last-ORG_ADMIN protection. DB functions enforce permission/tenant checks.

**Missing / decision needed (BLOCKED):**
1. **Platform authentication / platform admin model** — no platform auth exists. Impact: cannot safely expose cross-tenant org provisioning.
2. **Platform-wide organization creation/provisioning workflow** — blocked by (1). Safe default: keep blocked; do not fake platform auth or bypass tenant boundaries.

## H — Transportation / delivery

**Current implementation (verified):** Tenant-scoped Vehicle/Driver master records; `DeliveryShipment` linked 1:1 to existing POSTED same-tenant `SalesShipment`; lifecycle DRAFT->IN_TRANSIT->DELIVERED with IN_TRANSIT<->EXCEPTION (OPEN/RESOLVED, one open) and DRAFT->CANCELLED only; delivery proof requires `recipientName` + `deliveredAt` (immutable); append-only `ShipmentEvent`; idempotent/audited/permissioned DB functions.

**Missing / decision needed:**
1. **Post-dispatch cancellation / return-to-stock / reversal policy** — currently DRAFT-only cancel. Impact: failed deliveries after dispatch. Safe default: keep blocked; require explicit operational/stock policy.
2. **Partial delivery / split shipment / multi-leg** — currently 1:1 shipment to posted sales shipment. Impact: real logistics. Safe default: blocked.
3. **Proof-of-delivery evidence requirements** — currently name+timestamp (+ optional note/reference). Signature/photo/GPS/carrier proof not implemented. Safe default: blocked until compliance/product requirement defined.
4. **GPS/carrier/route optimization** — not implemented. Safe default: out of scope until integration contracts exist.

## I — Inventory costing / financial policy

**Current implementation (verified):** Weighted-average `ProductCost` update on GRN post when `GoodsReceiptLine.unitCost` is provided. Production consumption stamps `StockMovementCost` using current `ProductCost.averageCost` (locked). Inventory valuation report uses `sum(onHandQuantity * averageCost)`. No FIFO/landed cost/COGS subledger.

**Missing / decision needed:**
1. **Missing ProductCost at consumption** — current explicit assumption/fallback: consumption cost is stamped as 0 and ProductCost totals are not decremented when no ProductCost row exists. Impact: understated COGS/valuation, misstated margins, audit risk. Alternatives: (a) block consumption posting until cost exists; (b) require manual standard/fallback cost; (c) keep current explicit zero-cost fallback with reporting flag. Safe default recommendation: **(a) block** for production posting when cost basis is required by finance, or **(c)** only as an explicitly flagged temporary policy; do not silently keep unreviewed.
2. **Landed cost / freight / duties / tax allocation** — not implemented. Impact: inaccurate inventory value. Safe default: blocked.
3. **COGS recognition / accounting subledger / reversal accounting** — not implemented. Impact: finance integration. Safe default: blocked until accounting model approved.

## Cross-cutting

- Any change that creates supplier-return documents, reopens closed quality/disposition decisions, changes costing fallback behavior, or adds post-dispatch cancellation must be treated as a business-policy change with migration/API/test/docs updates and explicit approval.
