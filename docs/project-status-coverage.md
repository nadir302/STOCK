# StockFlow — Project Status / Coverage Matrix (Corrected)

**Date:** 2026-12-18  
**Status:** P0-A auth/session hardening implemented and staged (uncommitted, pending owner confirmation of staged file list). Phase 4B supply-chain API workflow completion (GRN, sales shipment, customer/supplier returns) implemented and verified in the working tree (uncommitted). Warehouse transfer workflow remains a documented capability gap.  
**Master prompt source:** `docs/spec/master-prompt.md` is currently a PLACEHOLDER (full text to be pasted by owner). This matrix is regenerated against the owner-specified numbering below; when the full master prompt text is added, this matrix must be rechecked for any additional requirement.

## Numbering used (owner-specified / master prompt)
- **Modules 01-15:** 01 Organization, 02 Access, 03 Catalog, 04 Procurement, 05 Production, 06 Quality, 07 Warehouse, 08 Inventory, 09 Transfers, 10 Sales, 11 Transportation, 12 Delivery, 13 Returns, 14 Finance/Costing, 15 Analytics/AI
- **Workflows A-F:** A Procurement, B Manufacturing, C Warehouse Transfer, D Sales, E Returns, F Traceability
- **Parts 7-13:** 7 API Design, 8 Security, 9 UX, 10 Reporting, 11 AI, 12 Testing, 13 Non-functional

## Status legend (strict)
- **DONE** = implemented and proven by at least one passing test named below.
- **PARTIAL** = real implementation exists, but subset only / prototype / not production-complete.
- **MISSING** = no implementation evidence found.
- **DEFERRED** = explicitly documented as deferred (not implemented now).

## Evidence baseline
- DB migrations: 9 (`apps/api/prisma/migrations/*` through `20261217125139_db6_manufacturing`).
- Last full `pnpm verify` (2026-12-17): **PASS** — typecheck + 3 unit suites/13 tests + 22 integration suites/183 tests + build.
- Phase 4B targeted verification (2026-12-18): typecheck EXIT 0; build EXIT 0; unit 3 suites/13 tests EXIT 0; `backend-supply-chain.integration-spec.ts` **20/20 passed** (52.9s); `backend-workflows.integration-spec.ts` 4/4; `backend-api.integration-spec.ts` 7/7; `p0a-auth.integration-spec.ts` 32/32. Full integration suite split re-run after Phase 4B changes: remaining 22 suites / 183 tests passed (169.6s, EXIT 0) plus the 4 suites above (20+4+7+32 = 63 tests), total 26 suites / 246 tests green.
- Backend API e2e: `apps/api/test/backend-api.integration-spec.ts` (7 tests) + `apps/api/test/backend-supply-chain.integration-spec.ts` (20 tests).
- Frontend: `apps/web` placeholder only (`package.json`, `README.md`).
- Infra: `compose.yaml` (Postgres only). No Dockerfile, no `.github/workflows`, no Redis/BullMQ/Socket.IO/object storage.

---

## 1) Modules 01-15 (strict matrix)

| Module | DB tables / DB functions (evidence) | API endpoints (evidence) | Tests (passing evidence) | Frontend | Status | Evidence / strict note |
|---|---|---|---|---|---|---|
| 01 Organization | `Organization`, `OrganizationSettings` (`schema.prisma`, DB-1 migration `20261215193950_db1_organization_access`). | None. | `db1-schema-and-integrity.integration-spec.ts`, `db1-tenant-write-patterns.integration-spec.ts`, `db1-prisma-relations.integration-spec.ts` | None | **PARTIAL** | Tenant/org DB foundation proven; no org management API. |
| 02 Access | `AppUser`, `Role`, `Permission`, `UserRole`, `RolePermission`, `PlatformAdmin`; `AccessService`; `AuditService`/metadata allow-list. | `POST /api/v1/auth/login`, `GET /api/v1/auth/me` (`auth.controller.ts`); `AuthGuard`/`PermissionsGuard`. | `db1-access-service.integration-spec.ts`, `db1-org-admin-and-hierarchy.integration-spec.ts`, `db1-privileges-and-audit.integration-spec.ts`, `password.spec.ts`, `env.spec.ts`, `backend-api.integration-spec.ts` (login fail/success, protected me). | None | **PARTIAL** | Auth/RBAC prototype works. Missing user/role CRUD API, token revocation+`aud`, login throttling, refresh/session admin, platform-admin API. |
| 03 Catalog | `UnitOfMeasure`, `ProductCategory`, `Product` (DB-2). Product stock-evidence/identity guards. | `GET/POST /units`, `GET/POST /categories`, `GET/POST /products`, `GET /products/:id` (`catalog.controller.ts`). | `db2-catalog-warehouse.integration-spec.ts`, `db2-privileges-and-stock-evidence.integration-spec.ts`, `backend-api.integration-spec.ts`. | None | **PARTIAL** | DB proven; API thin CRUD prototype (no DTO whitelist hardening, no patch/archive/search/pagination). |
| 04 Procurement | `Supplier`, `PurchaseOrder`, `PurchaseOrderLine`, `GoodsReceipt`, `GoodsReceiptLine`, `GoodsReceiptLineSerial` (DB-4). Functions: supplier/PO/receipt lifecycle incl. post/reverse. | `GET/POST /suppliers`, `GET /purchase-orders`, `POST /purchase-orders`, `/purchase-orders/lines`, `/purchase-orders/submit`, `/purchase-orders/approve`, `GET/POST /goods-receipts`, `/goods-receipts/lines`, `/goods-receipts/submit`, `/goods-receipts/post`, `/goods-receipts/reverse` (`supply-chain.controller.ts`). | DB: `db4-purchasing.integration-spec.ts`. API e2e: `backend-supply-chain.integration-spec.ts` (8 GRN tests: full/partial/over-receipt+tolerance/validation/idempotency/multi-line rollback/concurrent same doc + same key) and `backend-workflows.integration-spec.ts`. | None | **PARTIAL** | DB + HTTP happy/negative/concurrency flows proven. Missing reject/cancel PO, DTO whitelist, `Idempotency-Key` header contract. |
| 05 Production | `BillOfMaterial`, `BillOfMaterialLine`, `ProductionOrder`, `ProductionOrderComponent`, `ProductionOrderComponentSerial`, `ProductionOrderOutputSerial` (DB-6). Functions: BOM create/add/activate/archive; order create/record/post/reverse. | `GET/POST /manufacturing/boms`, `/boms/lines`, `/boms/activate`, `GET/POST /manufacturing/orders`, `/orders/components`, `/orders/post`, `/orders/reverse` (`manufacturing.controller.ts`). | `db6-manufacturing.integration-spec.ts` (13 tests), `backend-api.integration-spec.ts` (BOM->order->post flow). | None | **PARTIAL** | Core proven. Missing archive endpoint exposure, cancel/workflow (DEF-30 deferred), DTO hardening, full e2e coverage. |
| 06 Quality | Quarantine movement/state exists in inventory ledger; goods receipt supports destination state. Slice E minimum baseline adds `QualityInspection` / `InspectionItem` tables + `PENDING`/`PASSED`/`FAILED`/`QUARANTINED` states; DB functions create/record/approve with SoD, tenant checks, audit, idempotency (migration `20261221250000_e_goods_receipt_quality_inspection`). | `GET/POST /api/v1/quality-inspections`, `POST /api/v1/quality-inspections/items`, `POST /api/v1/quality-inspections/approve` (`quality.read`/`quality.inspect`/`quality.approve`; mutating routes idempotent). | `e-quality-inspection.integration-spec.ts` (8 PASS: direct DB + API, release-only-at-approval, dispositions, guards, SoD, tenant isolation, lot/serial, idempotency, error mapping); matrix covers 4 routes; full suite 53/818 PASS. | None | **PARTIAL (minimum authorized baseline)** | Goods receipt quality inspection baseline implemented: PASSED approval releases quarantine via `QUARANTINE_RELEASE`; FAILED supports `SCRAP`/inventory-side `SUPPLIER_RETURN`; QUARANTINED stays quarantined. Not implemented: inspection plans/sampling, CAPA/non-conformance, partial/reopen, returns/manufacturing gating. |
| 07 Warehouse | `Site`, `Department`, `Warehouse`, `WarehouseZone`, `StorageLocation` (DB-1/DB-2). | `GET/POST /warehouses`, `GET /warehouses/:id`, `GET/POST /locations` (`warehouses.controller.ts`). No site/department/zone endpoints. | `db2-catalog-warehouse.integration-spec.ts`, DB-1 integrity tests, `backend-api.integration-spec.ts` (warehouse read). | None | **PARTIAL** | DB proven; API prototype subset. |
| 08 Inventory | `StockBalance`, `StockMovement`, `StockMovementSerial`, `StockReservation`, `StockReservationEvent`, `IdempotencyRecord` (DB-3a/b). Functions: post/reverse movement, post production, transfer group reversal, reservations create/consume/release/expire, reconcile, adjustments/counts/discrepancies. | `GET /inventory/balances/movements/reservations/reconciliation`, `POST /inventory/movements/post`, `POST /inventory/reservations(/consume|/release)` (`inventory.controller.ts`). | `db3a-ledger.integration-spec.ts`, `db3a-reservations.integration-spec.ts`, `db3a-permissions-privileges.integration-spec.ts`, `db3a-concurrency-property.integration-spec.ts`, `db3b-adjustments.integration-spec.ts`, `db3b-counts.integration-spec.ts`, `db3b-discrepancies.integration-spec.ts`, `db3b-reconciliation-property.integration-spec.ts`, `backend-api.integration-spec.ts`. | None | **PARTIAL** | Ledger/invariants strongly proven at DB. API exposes subset only (no reversal/transfer-group/expire/adjustment/count/discrepancy endpoints). |
| 09 Transfers | DB-3 transfer primitives exist: `TRANSFER_OUT/TRANSFER_IN`, `transferGroupId`, `reverse_transfer_group`, serial/location/lot integrity in ledger. No `TransferOrder` document/workflow. | No dedicated transfer endpoints. | Transfer ledger behavior covered in DB-3a suites (full verify). No transfer-workflow API test. | None | **PARTIAL (ledger primitives only)** | **Explicit capability gap (Phase 4B):** DB-0..DB-6 contain NO `TransferOrder`/transfer-line/transfer-state tables or functions (only ledger movement primitives `TRANSFER_OUT`/`TRANSFER_IN`/`transferGroupId`/`reverse_transfer_group` and adjustment discrepancy primitives). A transfer workflow (request, approval, picking, dispatch, in transit, receipt, discrepancy) cannot be implemented without a new schema migration (e.g. DB-3c) and owner design approval; no endpoints were invented. |
| 10 Sales | `Customer`, `SalesOrder`, `SalesOrderLine`, `SalesOrderLineReservation`, `SalesShipment`, `SalesShipmentLine`, `SalesShipmentLineSerial` (DB-5a). | `GET/POST /customers`, `GET /sales-orders`, `POST /sales-orders`, `/sales-orders/submit`, `/sales-orders/approve`, `GET/POST /sales-shipments`, `/sales-shipments/lines`, `/sales-shipments/submit`, `/sales-shipments/post`, `/sales-shipments/reverse` (`supply-chain.controller.ts`). | `db5a-sales-outbound.integration-spec.ts`. API e2e: `backend-supply-chain.integration-spec.ts` (7 shipment tests: full/partial/over-shipment+tolerance/insufficient stock/validation/multi-line rollback/concurrent same doc/concurrent consumption). | None | **PARTIAL** | DB + HTTP full/partial/over/insufficient/concurrency proven. Missing SO cancel/reject, DTO whitelist, `Idempotency-Key` header contract. |
| 11 Transportation | Slice H minimum baseline: `Vehicle`/`Driver` tenant-scoped fleet records (ACTIVE/INACTIVE, create/list/get/update) + `DeliveryShipment` linked 1:1 to existing POSTED same-tenant `SalesShipment` (migration `20261221260000_h_transportation_delivery`, DB functions, tenant/permission checks, idempotency, audit). | `GET/POST /api/v1/transportation/vehicles`, `GET/POST /api/v1/transportation/vehicles/:id/update`, `GET/POST /api/v1/transportation/drivers`, `GET/POST /api/v1/transportation/drivers/:id/update` (`transportation.read/manage_fleet`). | `h-transportation-delivery.integration-spec.ts` (4 PASS), contract/route-audit/matrix coverage (163 routes, 479 tests, INTERNAL_ERROR 0). | None | **PARTIAL (minimum baseline)** | Fleet master records implemented. No route optimization, GPS, carrier integrations, or vehicle/driver assignment policy beyond active-status dispatch guard. |
| 12 Delivery | Slice H minimum baseline: `DeliveryShipment` lifecycle + append-only `ShipmentEvent`, `DeliveryException` (OPEN/RESOLVED, one open per shipment), `DeliveryProof` (recipientName + deliveredAt). Dispatch/exception/resolve/confirm/cancel are DB-authoritative and auditable. | `GET/POST /api/v1/transportation/shipments`, `GET /api/v1/transportation/shipments/:id`, `POST .../dispatch`, `POST .../report-exception`, `POST .../resolve-exception`, `POST .../confirm-delivery`, `POST .../cancel` (`transportation.read/manage_shipment/confirm_delivery`). | `h-transportation-delivery.integration-spec.ts` (4 PASS: lifecycle+exception+proof+audit, unposted/cross-tenant rejection, permission/idempotency, cancel/proof validation, API smoke/cross-tenant 404). | None | **PARTIAL (minimum baseline)** | Linked to existing POSTED `SalesShipment` only; lifecycle DRAFT->IN_TRANSIT->DELIVERED with EXCEPTION/resolve and DRAFT cancel only. No POD signature capture, GPS, carrier, partial delivery, or post-dispatch cancellation/return-to-stock policy. |
| 13 Returns | `CustomerReturn*`, `SupplierReturn*` (DB-5b). Functions: create/record/submit/post/reverse. Slice D adds `CustomerReturnDisposition` + enums (`RESTOCK`/`SCRAP`/`RETURN_TO_SUPPLIER`; `PENDING`/`APPROVED`) and DB functions create/approve with SoD, tenant checks, audit, idempotency (migration `20261221240000_d_return_disposition`). | `GET/POST /customer-returns`, `/customer-returns/lines`, `/customer-returns/submit`, `/customer-returns/post`, `/customer-returns/reverse`, `POST /customer-returns/dispositions`, `POST /customer-returns/dispositions/approve`, `GET/POST /supplier-returns`, `/supplier-returns/lines`, `/supplier-returns/submit`, `/supplier-returns/post`, `/supplier-returns/reverse` (`supply-chain.controller.ts`). | `db5b-returns.integration-spec.ts`. API e2e: `backend-supply-chain.integration-spec.ts` (customer + supplier return full HTTP lifecycle, over-return rejection, reverse freeing guard, cross-tenant). Disposition: `d-return-disposition.integration-spec.ts` (6 PASS: RESTOCK release, SCRAP, RETURN_TO_SUPPLIER, SoD, non-quarantined/not-posted rejection). | None | **PARTIAL (posting/reversal + customer-return disposition baseline)** | DB + HTTP posting/reversal proven. Customer return disposition minimum baseline implemented for POSTED+QUARANTINED lines, full quantity; RESTOCK uses `QUARANTINE_RELEASE`; RETURN_TO_SUPPLIER is inventory-side `SUPPLIER_RETURN` only (no SupplierReturn document). Remaining: partial/cancellation/reopen, dedicated SupplierReturn integration, broader gating. |
| 14 Finance/Costing | Slice I minimum (weighted-average): `ProductCost`, `GoodsReceiptLine.unitCost`, GRN weighted-average update, production-consumption `StockMovementCost` stamping, inventory valuation report. I1-A (approved): missing/invalid ProductCost basis blocks production consumption (DB-authoritative; legitimate zero avg allowed when row exists). | goods receipt line `unitCost`; `GET /api/v1/reports/inventory-valuation` (`reports.read`) | `i-costing-smoke.integration-spec.ts` (1 PASS); `i-production-costing.integration-spec.ts` (1 PASS); `i-missing-cost-basis.integration-spec.ts` (5 PASS); `j-reports.integration-spec.ts` | None | **PARTIAL (minimum, I1-A enforced)** | Weighted-average only. No FIFO/landed cost/COGS/tax/finance subledger. Receipts without unitCost can still leave stock without ProductCost row (valuation limitation). |
| 15 Analytics/AI | No analytics/AI modules. | None. | None. | None | **MISSING** | No evidence. |

---

## 2) Workflows A-F (strict matrix)

| Workflow | Evidence | Tests | Status | Strict note |
|---|---|---|---|---|
| A Procurement | Supplier/PO/GR DB functions + HTTP supplier/PO lifecycle and GRN create/line/submit/post/reverse. | `db4-purchasing.integration-spec.ts`, `backend-supply-chain.integration-spec.ts` (8 GRN tests incl. idempotency/concurrency), `backend-workflows.integration-spec.ts`. | **PARTIAL** | DB + HTTP core flow proven; no reject/cancel; DTO/header hardening pending. |
| B Manufacturing | BOM/production order DB functions + API happy path. | `db6-manufacturing.integration-spec.ts`, `backend-api.integration-spec.ts`. | **PARTIAL** | Core flow proven; not full production lifecycle/UI. |
| C Warehouse Transfer | Transfer ledger primitives in DB-3 (transfer out/in, transfer group reversal) and transfer discrepancy primitives (DB-3b). No TransferOrder workflow/API. | DB-3a/DB-3b suites (full verify). | **PARTIAL (primitives only)** | Documented capability gap: no TransferOrder schema/API in DB-0..DB-6; requires new design/migration before implementation. |
| D Sales | Customer/SO/shipment DB functions + HTTP SO lifecycle and shipment create/line/submit/post/reverse. | `db5a-sales-outbound.integration-spec.ts`, `backend-supply-chain.integration-spec.ts` (7 shipment tests incl. insufficient stock/concurrency), `backend-workflows.integration-spec.ts`. | **PARTIAL** | DB + HTTP core flow proven; no cancel/reject; DTO/header hardening pending. |
| E Returns | Customer/supplier return DB functions + full HTTP create/line/submit/post/reverse for both return types; customer-return disposition baseline (Slice D) and goods-receipt quality inspection baseline (Slice E). | `db5b-returns.integration-spec.ts`, `backend-supply-chain.integration-spec.ts` (customer/supplier return HTTP E2E + over-return + reversal + cross-tenant), `d-return-disposition.integration-spec.ts`, `e-quality-inspection.integration-spec.ts`. | **PARTIAL** | DB + HTTP posting/reversal proven; customer-return disposition and goods-receipt inspection minimum baselines implemented; policy extensions (partial/reopen, CAPA, dedicated SupplierReturn document, broader gating) remain. |
| F Traceability | Lot/serial/movement links exist in DB (movements, serial links, production/receipt/shipment/return links). No bidirectional traceability endpoints/service. | Indirect via DB-3/4/5/6 tests. No traceability API test. | **MISSING (workflow/API)** | Core data exists; bidirectional traceability API is a core recall requirement and must be brought forward in P2. |

---

## 3) Parts 7-13 (strict matrix)

| Part | Evidence | Tests | Status | Strict note |
|---|---|---|---|---|
| 7 API Design | NestJS controllers/services exist; no OpenAPI, no DTO whitelist standard, no consistent error contract, no idempotency header convention. | `backend-api.integration-spec.ts` (5 tests). | **PARTIAL** | Prototype only; P0 hardening required. |
| 8 Security | Argon2id password hashing, RBAC guards, tenant-scoped DB functions/privileges, audit service allow-list. Missing token revocation+`aud`, login throttling, helmet/CORS hardening finalization, runtime-role assertion, full endpoint 401/403/cross-tenant tests. | `password.spec.ts`, `db1-access-service.integration-spec.ts`, `db1-audit-service.integration-spec.ts`, `db1-privileges-and-audit.integration-spec.ts`, partial `backend-api.integration-spec.ts`. | **PARTIAL** | Baseline present; hardening incomplete. |
| 9 UX | No frontend. | None. | **MISSING** | `apps/web` placeholder. |
| 10 Reporting | Only technical reconciliation endpoint (`GET /inventory/reconciliation`). No business KPIs/dashboards. | `backend-api.integration-spec.ts` checks reconciliation. | **MISSING** | KPI/reporting not implemented. |
| 11 AI | No AI features. | None. | **MISSING** | No evidence. |
| 12 Testing | Strong DB integration harness; unit tests; P0-A auth integration suite (32 tests); supply-chain HTTP E2E suite (20 tests covering GRN/shipment/returns/concurrency/tenant isolation); API happy/negative suite (7 tests). No CI, no table-driven endpoint security coverage over every endpoint, no frontend tests. | Phase 4B targeted: typecheck/build EXIT 0; unit 3/13; `backend-supply-chain` 20/20; `backend-workflows` 4/4; `backend-api` 7/7; `p0a-auth` 32/32. Full integration suite split re-run: 22 suites/183 tests EXIT 0 (169.6s) + 4 targeted suites (63 tests) = 26 suites/246 tests. | **PARTIAL** | Good DB/API workflow coverage; table-driven P0 security coverage over every endpoint and CI still missing. |
| 13 Non-functional | Postgres compose + deployment notes. No Dockerfile/CI/observability/backup automation/rate limiting/production hardening. | None. | **PARTIAL** | Local/dev baseline only. |

---

## 4) Explicit gap callouts (owner-requested)

| Item | Status | Evidence / required next step |
|---|---|---|
| Module 09 Transfers | **PARTIAL (ledger primitives only) - Phase 4B capability gap documented** | DB-3 transfer movements/reversal + DB-3b discrepancy primitives exist. No TransferOrder tables/functions exist in DB-0..DB-6, so request/approval/picking/dispatch/in-transit/receipt workflow could not be built without inventing schema. Requires owner-approved design + new migration built on existing ledger primitives. No transfer endpoints were invented. |
| Modules 11-12 Transportation/Delivery | **PARTIAL (minimum baseline, Slice H)** | Tenant-scoped Vehicle/Driver/DeliveryShipment/DeliveryProof/DeliveryException/ShipmentEvent schema+DB functions+API+tests implemented; no GPS/carrier/route optimization/signature/partial delivery. |
| Module 06 Quality beyond goods receipt | **PARTIAL (minimum baseline implemented)** | Slice E goods receipt quality inspection baseline (`QualityInspection`/`InspectionItem`, quarantine release on PASSED, SCRAP/SUPPLIER_RETURN on FAILED, SoD, audit, idempotent API; 8 tests PASS). Inspection plans/sampling/CAPA/non-conformance, partial/reopen, and return/manufacturing gating remain not implemented. |
| Module 13 Returns inspection/disposition | **PARTIAL (customer-return disposition minimum baseline implemented)** | Slice D customer return disposition baseline (`CustomerReturnDisposition`, POSTED+QUARANTINED lines, RESTOCK/SCRAP/RETURN_TO_SUPPLIER, SoD, idempotent API; 6 tests PASS). Partial/cancellation/reopen, dedicated SupplierReturn document, broader gating remain. |
| Module 14 Finance/Costing | **PARTIAL (minimum, I1-A enforced)** | Weighted-average costing + missing-cost guard implemented; no FIFO/landed/COGS/subledger. |
| Workflow F Traceability both directions | **MISSING (API/workflow)** | Lot/serial/movement links exist; no bidirectional traceability endpoints. Bring forward in P2. |
| Module 15 Analytics/AI | **MISSING** | No schema/API/tests. |
| Infra (Redis, BullMQ, Socket.IO, object storage, Docker, CI) | **MISSING** except Postgres compose | `compose.yaml` only. |
| Part 8 Security hardening | **PARTIAL** | Needs P0 hardening items. |
| Part 10 Reporting KPIs | **MISSING** | Only reconciliation technical check. |

---

## 5) Current API endpoint inventory (prototype)

Counted by route decorators in `apps/api/src` (**70 handlers**, audited 2026-12-18):
- Health: `GET /api/v1/health` (1)
- Auth: `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/logout` (3)
- Catalog: units/categories/products (7)
- Warehouses/locations (5)
- Inventory (8)
- Manufacturing (9)
- Supply chain (37) - suppliers, PO + submit/approve, GRN full lifecycle + list/reverse, customers, SO + submit/approve, shipment full lifecycle + list/reverse, customer/supplier returns full lifecycle + list

**Endpoint-vs-test reality:** backend HTTP E2E coverage is `backend-supply-chain.integration-spec.ts` (20 tests: GRN/shipment/returns/concurrency/tenant isolation), `backend-api.integration-spec.ts` (7 tests), `p0a-auth.integration-spec.ts` (32 tests). **No table-driven 401/403/cross-tenant coverage over every endpoint yet.** This remains a P0 acceptance gap.

---

## 6) Ordered remaining plan (corrected; awaiting approval)

### P0 — API hardening foundation (FIRST; no code before approval)
**Depends on:** DB-0..DB-6.  
**Design gate:** deliver corrected matrix + `docs/api/api-foundation-design.md`; owner approves design; then code.

**P0 must include (all required):**
- Token revocation and `aud` (plus issuer/`jti`/session revocation policy).
- Login throttling.
- DTO whitelist (`forbidNonWhitelisted`, transform, no `any` bodies).
- Tenant and actor only from authenticated context (never client-supplied).
- `Idempotency-Key` convention for mutating commands.
- Safe error mapping (no SQL/stack/constraint leakage).
- Runtime-role assertion at startup/health.
- Helmet / CORS / OpenAPI.
- Table-driven test over **EVERY** endpoint for **401/403/cross-tenant isolation**.
- Endpoint count vs test count reported.

**P0 acceptance criteria:** endpoint inventory == table-driven security test coverage; DTO on every endpoint; cross-tenant tests pass; revoked/wrong-aud tokens rejected; throttling tested; runtime role mismatch fails safely; OpenAPI published; `pnpm verify` + API e2e green.

### P1 — Complete DB-backed API coverage
**Depends on:** P0.  
**Scope:** expose remaining DB-proven commands (procurement/sales/returns lifecycles, GR/shipment create-record-submit-reverse, inventory reversal/transfer-group/expire-reservations, adjustments/counts/discrepancies, manufacturing archive/read). All via DB functions where required.  
**Acceptance:** per-command e2e happy path + permission denial + idempotency/conflict + cross-tenant; no direct stock DML.

### P2 — Missing business modules (design-first; Workflow F brought forward)
**Depends on:** P1 conventions. Each module starts with a design for owner approval.

**P2 order:**
1. **Workflow F Traceability (bidirectional)** — bring forward (core recall; data already exists). Design read model/endpoints for lot/serial/movement/document trace both directions.
2. **Module 09 Transfers (TransferOrder workflow)** — explicit: request, approval, picking, dispatch, in transit, receipt, discrepancy; built on existing DB-3 ledger primitives.
3. **Module 06 Quality** + **Module 13 Returns inspection/disposition** — **DB-5c design required** for inspection/disposition so returned goods never become available without inspection.
4. **Modules 11-12 Transportation/Delivery (beyond minimum Slice H baseline)**: route optimization, GPS/carrier integration, POD signature capture, partial delivery / post-dispatch cancellation policy.
5. **Module 14 Finance/Costing** (beyond I1-A minimum): FIFO/landed cost/COGS/tax/finance subledger/standard-cost policy.

**Acceptance per P2 module:** design approved; additive migration; runtime integration tests; reconciliation/audit/idempotency/permission rules; API endpoints + e2e; traceability matrix/test report.

### P3 — Frontend (Next.js)
**Depends on:** P0/P1 stable contracts (P2 can overlap after contract stability).  
**Acceptance:** typed API client, RBAC UI guards, validated forms, Playwright critical flows.

### P4 — Reporting / Analytics / AI
**Depends on:** P1/P2 data + consumers.  
**Scope:** Part 10 KPIs/reporting first, then Part 11 AI (read-only/action-gated, audited, feature-flagged).  
**Acceptance:** defined KPI queries/tests; AI actions audited and permission-gated.

### P5 — Production readiness
**Depends on:** P0 minimum; ideally P1-P3.  
**Scope:** Docker/CI/CD, Redis/BullMQ/Socket.IO/object storage only where justified, observability, backups/restore drills, RLS/security hardening, runbooks.  
**Acceptance:** CI green gate, reproducible deploy, restore drill passed, security checklist passed.

## 6.1) P0-B backlog (registered)
- **P0-B-THROTTLE-01 (known weakness):** login throttle defaults (limit 10 / window 60s, independent IP+identity buckets, policy A counts all admitted attempts) limit burst speed but do not stop slow distributed guessing below threshold. Register follow-up: longer-window secondary quota (and/or progressive backoff/captcha/external store) without weakening P0-A independent-bucket semantics. Not a P0-A blocker; P0-A remains as implemented.

## 6.2) Phase 4B supply-chain workflow evidence (2026-12-18, working tree uncommitted)
- Added HTTP exposure for existing DB functions only (no schema migration, no DB-0..DB-6 edits, no new domain): customer/supplier return line/submit/reverse endpoints, GRN/shipment reverse endpoints, `GET /goods-receipts` and `GET /sales-shipments` tenant-scoped list endpoints, PO/SO submit/approve routes with correct permissions.
- `SupplyChainService` validates request fields (dependency-free validators) and maps DB errors to safe generic responses (`common/db-error.ts` unwraps Prisma `P2010` driver-adapter PG cause).
- `backend-supply-chain.integration-spec.ts` (20 tests, 52.9s, EXIT 0) proves via real HTTP + DB assertions: GRN full/partial/over-receipt+tolerance/validation/idempotency/multi-line rollback/concurrent same doc/concurrent same key; shipment full/partial/over-shipment+tolerance/insufficient stock/validation/multi-line rollback/concurrent same doc/concurrent consumption; customer and supplier return HTTP line->submit->post->reverse, over-return rejection, reversal freeing guard/projection restore; cross-tenant read/mutation/balance isolation for all document types.
- Known semantic notes: return `submit` is an audit marker only (status remains DRAFT until POST) per DB-5b; over-return is enforced at POST time; shipment line endpoint uses `shipmentId`, while post/reverse accept `salesShipmentId` or `shipmentId` (alias) for compatibility.
- Warehouse transfer workflow: NOT implemented - capability gap documented; no TransferOrder exists in DB-0..DB-6.

## 7) Approval gate
**Phase 4B status (2026-12-18):** Phase 4B supply-chain API workflows (GRN, shipment, returns, concurrency, tenant isolation) = complete and proven at targeted-suite level; full integration suite split re-run is green (26 suites / 246 tests); full P0 acceptance items remain open. **P0 audit result (2026-12-17):** P0 GATE = **CHANGES REQUIRED**. Corrected matrix + `docs/api/api-foundation-design.md` delivered; P0 validation report added (`docs/api/p0-validation-report.md`). No new backend feature implementation started. P0 hardening code may proceed only under explicit owner approval/mandate; critical blockers must be resolved before feature work.
