# StockFlow 360 - Known Limitations & Blocked Decisions

**Date:** 2026-12-22 (reconciled through Slice E)  
**Branch:** `backend-finish` (base HEAD c0020a2 + Slice E changes)  
This document records limitations that are intentionally not represented as complete. It complements `MASTER_BACKEND_GAP_AUDIT.md`, `MASTER_BACKEND_COMPLETION_REPORT.md`, `SECURITY_AUDIT.md`, `IDEMPOTENCY_AUDIT.md` and `docs/backlog-deferred-tests.md`.

## 1. Implemented in current scope (not blocked)

| Item | Status | Notes |
|---|---|---|
| Warehouse Transfers / Transfer Orders (F) | **IMPLEMENTED (scoped)** | TransferOrder/Line workflow (DRAFT->APPROVED->IN_TRANSIT->PARTIALLY_RECEIVED/RECEIVED/CANCELLED), atomic dispatch posting TRANSFER_OUT/IN, partial receipt/discrepancy, DB SoD, additive migration 20261221200000, tests PASS. Serial-tracked transfer dispatch has no dedicated serial-selection API beyond existing movement enforcement. |
| Tenant-scoped Organization Admin (G) | **IMPLEMENTED (tenant-scoped)** | Invitations/accept/revoke, role CRUD, role permission grant/revoke, user role assign/remove, user deactivate/reactivate, membership list; last-ORG_ADMIN protection; additive migration 20261221210000. **Platform-wide organization creation remains BLOCKED** (no platform auth model). |
| DB-3b inventory HTTP surface (B) | **IMPLEMENTED** | Adjustments/counts/transfer-discrepancies HTTP endpoints wired with DTOs/service/controller/tests. |
| Catalog/Warehouse mutations (C) | **IMPLEMENTED (scoped)** | Product/warehouse/location/category/unit/zone update+archive/create/list flows; SKU immutable; tracking-lock rules; cursor pagination compat (raw arrays preserved when no cursor/limit params). |
| Customer return inspection/disposition (D) | **IMPLEMENTED (minimum baseline)** | Customer return lines only, POSTED + QUARANTINED, full-line quantity; RESTOCK -> QUARANTINE_RELEASE, SCRAP -> SCRAP, RETURN_TO_SUPPLIER -> inventory-side SUPPLIER_RETURN (no SupplierReturn document); SoD; idempotent API. Additive migration 20261221240000. |
| Goods receipt quality inspection (E) | **IMPLEMENTED (minimum authorized baseline)** | `QualityInspection`/`InspectionItem` for POSTED goods receipts with QUARANTINED lines; PENDING/PASSED/FAILED/QUARANTINED; approval atomically posts QUARANTINE_RELEASE for PASSED, SCRAP/SUPPLIER_RETURN for FAILED dispositions, none for QUARANTINED; SoD approver != creator/recorder; permissions `quality.read`/`quality.inspect`/`quality.approve`; additive migration 20261221250000. No inspection plans/sampling/CAPA/partial/reopen; goods receipts only. |
| Runtime security matrix (A) | **IMPLEMENTED** | Runtime matrix covers 163 routes (401/403/uniform 404 cross-tenant/validation/idempotency where applicable); `INTERNAL_ERROR count: 0` (Slice H baseline). |
| Weighted-average costing + valuation (I) | **IMPLEMENTED (scoped)** | GRN unit cost -> ProductCost weighted average; production consumption stamped via StockMovementCost sidecar; inventory valuation report. FIFO not implemented. Missing-cost fallback is an explicit assumption (see §6). |
| Read-only reporting (J) | **IMPLEMENTED (scoped)** | Inventory valuation/movements, receipt/issue/transfer history, production-consumption-variance (operational proxy), supplier-performance (minimal), expiring-lots. `reports.read` required. |

## 2. Explicitly blocked / unauthorized work

| Item | Status | Reason / isolation |
|---|---|---|
| Platform-wide organization creation (G scope limit) | **BLOCKED** | No platform authentication/authorization model exists. Tenant-scoped org admin is implemented; platform-wide org creation was not invented. |
| `wip-unauthorized` (`20df060`) | **NOT MERGED / PRESERVED** | Historical WIP branch preserved untouched; do not count as merged scope unless explicitly merged later. |
| `wip-agent-dirty` (`f7d81da`) | **NOT MERGED** | Unverified WIP with reported TS errors; preserved untouched. |

## 3. Missing business modules requiring owner design/policy decisions

| Module | Current state | Decision needed before implementation | Safe alternatives considered |
|---|---|---|---|
| 13 Returns inspection/disposition (DB-5c) beyond minimum baseline | Customer return disposition minimum baseline implemented (Slice D): POSTED+QUARANTINED lines, full quantity, RESTOCK/SCRAP/RETURN_TO_SUPPLIER, SoD, idempotent API. Returns posting/reversal exists; goods post directly to `ON_HAND`/`QUARANTINED` per DB-5b semantics. | Remaining: partial/cancellation/reopen policy, dedicated SupplierReturn document integration, broader return-type gating, inspection queue views/claims, reversal interaction (DEF-31/32). | Existing Slice D baseline is additive and does not auto-release quarantine; do not invent additional policies silently. |
| 06 Quality beyond minimum baseline | Goods receipt quality inspection minimum baseline implemented (Slice E): `QualityInspection`/`InspectionItem`, PENDING/PASSED/FAILED/QUARANTINED, QUARANTINE_RELEASE/SCRAP/SUPPLIER_RETURN on approval, SoD, audit, permissions. | Inspection plans/sampling, CAPA/non-conformance lifecycle, partial-line/quantity inspection, reopen/re-inspection, return/manufacturing gating, quality reporting. | Existing baseline only; quarantine/UNQUARANTINE movements exist through inventory API; no CAPA/planning module. |
| 11 Transportation | No schema/API/tests. | Scope (carrier/vehicle/route/waybill/tracking), cost/GL integration, permissions. | None implemented; avoid inventing schema. |
| 12 Delivery | No delivery/dispatch module (sales shipment is not full delivery management). | Delivery notes, dispatch planning, proof-of-delivery, status model, integration with sales/transport. | Sales shipment exists as outbound execution primitive. |
| 14 Finance/Costing (beyond I scope) | Weighted-average ProductCost + inventory valuation implemented (scoped). I1-A missing-cost production guard enforced. No full finance module. | FIFO/specific identification, COGS timing, landed costs, tax/currency, posting rules/corrections, GL integration. | Quantity/weighted-average value reporting exists; do not infer full financial accounting. |
| 15 Analytics/AI | No analytics/AI; read-only operational reports exist (J). | KPI/report definitions beyond J, AI scope, feature flags, permissions, audit, data-safety policy. | Existing J reports are operational/read-only. |
| 10 Reporting / KPIs (beyond J) | Scoped read-only reports implemented. | Additional KPIs, aggregation periods, exports, finance/quality/transport KPIs. | Existing J reports only. |

## 4. Partial modules & remaining safe enhancements

- **Catalog/Warehouse:** create/list/get/update/archive/zone CRUD and pagination compat implemented. Remaining enhancements (product decision): richer search/indexing, delete semantics, site/department management API, catalog/warehouse versioned envelope decision.
- **Procurement/Sales:** core flows implemented; supplier/customer update DB functions exist but are not exposed as HTTP endpoints; document detail GET-by-id endpoints are absent (list endpoints exist).
- **Manufacturing:** BOM archive is exposed and tested; no BOM/order detail GET by id; production order has no submit/approve/cancel workflow (DEF-30); no quantity scaling/multi-level BOM/co-products/scrap (DEF-31).
- **Inventory:** adjustments/counts/discrepancies/transfer workflow endpoints exist. Remaining: reservation expiry operational policy/scheduler hardening beyond tests, richer operator UX/reporting.
- **Traceability:** lot/serial/document traceability is read-only and tenant-scoped. Lot genealogy production-output-lot linkage and some document trace type integration coverage remain partial; no recall impact/export report.
- **Costing:** weighted-average only. I1-A enforces missing/invalid ProductCost basis block on production consumption (legitimate zero allowed when ProductCost row exists). No FIFO; no landed cost/tax/currency.

## 5. Security & operational limitations

- **Runtime security matrix:** covers 163 routes (A DONE, current baseline). Still not a substitute for penetration testing/fuzzing.
- **RLS not adopted (DEF-07):** tenant isolation relies on authenticated-context scoping, composite tenant FKs, DB functions/privileges; no row-level security evaluation ADR/test yet.
- **Platform-admin boundary (DEF-02/03/05):** platform admin API not implemented; tenant-scoped admin exists.
- **Login throttle (P0-B-THROTTLE-01):** burst protection; slower distributed guessing below threshold remains possible.
- **Audit nested metadata (DEF-06):** app enforces flat allow-list; DB CHECK enforces top-level JSON keys only.
- **Global strict ValidationPipe disabled by design:** route-level strictness only.
- **Session revocation cleanup scheduler (G-29):** code/config exists; periodic cleanup behavior not stress-tested.
- **No CI/CD, Dockerfile, observability, backup/restore drill, load/pool tests:** DEF-10/11/12 remain open.
- **No frontend:** `apps/web` placeholder only.
- **Test environment:** disposable local Postgres DB `stockflow_test`; `pnpm` wrapper broken on this workstation (`@scarf/scarf`) so direct node commands used; some suites need `--testTimeout=30000`.

## 6. Deferred database/domain behaviors (from `docs/backlog-deferred-tests.md`)

| Ref | Limitation |
|---|---|
| DEF-01..05 | User/role access-management service audit tests and platform-admin auth/API tests unavailable for platform boundary (tenant-scoped admin exists). |
| DEF-06 | Audit metadata nested JSON DB check limitation (owner direct SQL only). |
| DEF-07 | RLS evaluation/adoption not done. |
| DEF-08 | Request-layer tenant isolation matrix is broad (163 routes) but not a pen test. |
| DEF-09 | `pg` deprecation warning regression/upgrade deferred. |
| DEF-10..12 | CI fresh deploy, migration rollback/backup restore, load/performance tests not implemented. |
| DEF-19 | `@ts-ignore` on `@jest/globals` imports in integration specs remains due to ESM/ts-jest/tsconfig typing. |
| DEF-20..22 | Named standalone hardening tests for count-posting race, quarantine/other-key count cases, serial A6 fixture not added; covered by core SQL/property tests. |
| DEF-23/24/30 | Submit operations are audit-only (adjustments/GRN/returns), production order has no approval/cancel status in DB. |
| DEF-25 | `SalesOrder CLOSED` has no public transition. |
| DEF-26 | Outbound lot/serial must already exist (not auto-created); FEFO/picking strategy absent. |
| DEF-27/29 | Reservation linked at shipment-line recording, not SO approval; SO lines created atomically with header. |
| DEF-28 | Reserved shipment lines post through DB-3 `consume_reservation` namespace with deterministic per-leg keys; outer document idempotency boundary remains. |
| DEF-31 | Reversing a serialized shipment while a serialized customer return remains POSTED is blocked by serial-link guard; reverse return first. |
| DEF-32 | GRN reversal does not adjust `PurchaseOrderLine.returnedQuantity`; projection may temporarily exceed received quantity until returns reversed/stock received. |
| DEF-30 (backlog second entry) | BOM/production planning lacks scaling/multi-level/by-products/scrap. |

## 7. Product/policy decisions still required

1. Returns inspection/disposition policy extensions beyond Slice D minimum baseline (partial/reopen/cancellation, SupplierReturn document integration, return gating breadth).
2. Finance/costing valuation policy beyond weighted-average (FIFO/specific ID, landed cost, tax/currency, COGS timing, COGS/subledger) and confirmation of standard/fallback costing policy for receipts without unitCost.
3. Quality module extensions beyond Slice E minimum baseline (inspection plans/sampling, CAPA/non-conformance, partial/reopen, broader gating).
4. Platform-wide org creation authorization + design.
5. Transportation/Delivery scope.
6. Analytics/KPI definitions and AI policy.
7. Idempotency record retention/cleanup policy.
8. RLS adoption decision (DEF-07).
9. CI/CD and observability/backup scope.
10. Catalog/warehouse list envelope versioning decision (compat preserved today).

## Slice H (transportation / delivery) known limitations
- Minimum baseline only: no route optimization, GPS tracking, carrier integrations, POD signature capture, partial delivery quantities, multi-leg handoff, or automated customer notification.
- DeliveryShipment is 1:1 with an existing POSTED SalesShipment; no standalone delivery documents or multi-shipment splits.
- Cancellation allowed only from DRAFT (before dispatch). No post-dispatch cancellation/return-to-stock policy implemented.
- Delivery proof is recipient name + deliveredAt (+ optional note/reference); no signature/image/document capture workflow.
- Exception handling is OPEN/RESOLVED with manual resolve; no SLA/escalation/dispatch reassignment workflow.
