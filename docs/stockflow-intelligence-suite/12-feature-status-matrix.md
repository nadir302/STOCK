# 12 — Feature Status Matrix

Legend: `VERIFIED` (existing, evidence cited in [01-repository-audit.md](01-repository-audit.md)) · `PARTIALLY_IMPLEMENTED` · `MISSING` · `PROPOSED` · `BLOCKED` · `UNKNOWN`.

`UNKNOWN` means not verifiable without runtime/database access in this mission; it is not `MISSING`.

---

## 1. Existing ERP capabilities (baseline)

| Capability | Status | Evidence |
|---|---|---|
| JWT auth + revocable sessions + active user/org checks | `VERIFIED` | `apps/api/src/auth/auth.guard.ts`, `auth.controller.ts` (3 endpoints in OpenAPI) |
| RBAC permission guard + seeded permission codes | `VERIFIED` | `apps/api/src/auth/permissions.guard.ts`, permissions migrations |
| Tenant scoping in reports/services | `VERIFIED` | `apps/api/src/reports/reports.service.ts`, `organizationId` across schema |
| Admin users/roles/invitations endpoints | `VERIFIED` | `apps/api/src/admin/admin.controller.ts`, `invitation-accept.controller.ts` |
| Admin UI permission names / invite payload alignment | `PARTIALLY_IMPLEMENTED` | UI uses `admin.*` codes and `roleId` payload vs backend `users.*`/`roles.*` and `{email,displayName}`; see audit §4.1 |
| Catalog + warehouses + locations CRUD | `VERIFIED` | `catalog.controller.ts`, `warehouses.controller.ts`, OpenAPI |
| Inventory movements, balances, reservations | `VERIFIED` | `inventory.controller.ts` (29 operations), SQL ledger functions |
| Adjustments, counts, transfer discrepancies | `PARTIALLY_IMPLEMENTED` | POST workflows exist; no GET list/detail read endpoints confirmed in OpenAPI |
| Purchasing: PO, GRN, supplier returns | `VERIFIED` | `supply-chain.controller.ts`, migration DB-4/DB-5b |
| Quality inspections | `VERIFIED` | `20261221250000_e_goods_receipt_quality_inspection`, supply-chain endpoints |
| Sales: customers, SO, shipments, customer returns | `VERIFIED` | `supply-chain.controller.ts`, migrations DB-5a/DB-5b/DB-5c |
| Transfer orders | `VERIFIED` | `transfers.controller.ts` (8 operations) |
| Manufacturing: BOM, production orders, costing | `VERIFIED` | `manufacturing.controller.ts` (10 ops), DB-6 + costing migrations |
| Transportation: vehicles, drivers, delivery shipments/exceptions | `VERIFIED` | `transportation.controller.ts` (16 ops), migration H |
| Reports (9 read-only GET endpoints) | `VERIFIED` | `reports.controller.ts`, `reports.service.ts` |
| AuditLog + idempotency infrastructure | `VERIFIED` | `schema.prisma`, `common/idempotency*.ts`, SQL functions |
| Background job scheduler/queue | `MISSING` | only `SessionRevocationCleanupService` `setInterval` |
| Weighted average costing (`ProductCost`, `StockMovementCost`) | `VERIFIED` (SQL tables) | costing migrations; no Prisma models for these two tables |
| OpenAPI contract | `VERIFIED` | `docs/api/openapi.json` regenerated: 145 paths / 168 operations / 93 schemas (includes `GET /api/v1/forecasts/readiness`, `/stock-risk`, `/alerts`, `/reorder-suggestions`); contract test passed |
| Migration count | `VERIFIED` | 24 migration directories; latest `20261222130000_j_add_sales_order_line` |

---

## 2. AI Intelligence

| Feature | Status | Notes |
|---|---|---|
| Demand forecast data fields (`SalesOrderLine`, `SalesShipmentLine`, `StockMovement`, etc.) | `VERIFIED` | fields exist; business demand definition open (see [11-open-decisions.md](11-open-decisions.md)) |
| Historical demand dataset / real volume per tenant (production) | `UNKNOWN` | no verified production dataset inspected; read-only `stockflow_test` fixture measurement is not production evidence; see [01 §9–§11](01-repository-audit.md) |
| Measured demand-history coverage on disposable `stockflow_test` (test fixture) | `VERIFIED` | verified read-only run: 76 confirmed lines, 75 (98.68%) missing `requestedDate`, 1 dated series spanning 1 calendar day (1 day with demand, 0 without), 0/1 ≥28 days (0.00%), 0/1 ≥90 days (0.00%); see [01 §11](01-repository-audit.md) |
| Production 28-day / 90-day demand-history readiness | `UNKNOWN` | not measured on production data and cannot be claimed from test fixtures; 28-day and 90-day production readiness remain unverified |
| Forecast tables (`ForecastRun`, `ForecastPoint`, `ForecastEvaluation`, `ForecastEvaluationPoint`) | `PROPOSED` | additive migration proposed in [07-database-and-api-design.md](07-database-and-api-design.md); no migration/table created in readiness pass |
| Deterministic fixed-point decimal helpers (`NUMERIC(18,6)`) | `VERIFIED` | `apps/api/src/forecasts/decimal.ts`; unit-tested in `baselines.spec.ts` |
| Coverage / missing-date / forecast eligibility evaluation (`NEEDS_DATA` reasons, `NO_OBSERVED_DEMAND`, unapproved policy boundary) | `VERIFIED` (pure logic) | `apps/api/src/forecasts/coverage.ts`, `demand-policy.ts`; `coverage.spec.ts` (25 forecast unit tests total across 2 specs) |
| Baseline: moving average 7 / seasonal naive J-7 | `PARTIALLY_IMPLEMENTED` | Deterministic pure functions with strict no-leakage cutoff and missing-day `NEEDS_DATA` in `apps/api/src/forecasts/baselines.ts`; unit-tested (`baselines.spec.ts`); **not exposed as numeric forecast outputs** because demand policy is unapproved |
| Rolling-origin backtest windows + WAPE/MAE/bias | `PARTIALLY_IMPLEMENTED` | Pure functions in `apps/api/src/forecasts/backtest.ts` (4×7 non-overlapping windows, explicit nulls for zero actual sum); unit-tested; no persistence/API yet |
| LightGBM optional batch (`services/forecast/`) | `PROPOSED` | Phase 4; only if baseline beaten by ≥ ~10% WAPE across windows |
| Stock risk indicators (shortage, overstock, expiring; projected stockout; slow/dead/abnormal variation) | `PARTIALLY_IMPLEMENTED` | Read-only `GET /api/v1/forecasts/stock-risk` (reports.read, tenant-scoped, bounded filters) computes low-stock/overstock from configured Product.min/max and onHand-reserved-quarantined, plus expiring-lot risk from ProductLot.expiresAt + positive available stock. Projected stockout is explicitly `NEEDS_POLICY` (no numeric demand forecast). Slow/dead-moving and abnormal variation remain `PROPOSED` (no approved thresholds). Explanations include ruleId/version/formula/inputs/threshold/observedValue/evidenceRefs. |
| Reorder recommendations | `PARTIALLY_IMPLEMENTED` | Read-only `GET /api/v1/forecasts/reorder-suggestions` (reports.read, advisory only) computes suggestions from configured min/max, available (onHand-reserved-quarantined), and open approved/partially-received PO quantities; includes latest supplier context when available. No PO creation, no lead-time/safety-stock/review-period/MOQ assumptions (D-04/D-05 remain open). Returns `NEEDS_POLICY` when thresholds missing. |
| Anomaly detection rules | `PROPOSED` | deterministic rules; no ML required |
| Demand data-quality / readiness endpoint `GET /api/v1/forecasts/readiness` | `VERIFIED` (measurement-only) | `apps/api/src/forecasts/forecasts.{controller,service}.ts`, `dto/readiness-query.dto.ts`; `reports.read`, tenant-scoped, bounded `limit` 1..200, read-only; reports missing-`requestedDate` counts/percent, status breakdown, coverage facts, issues (`DEMAND_POLICY_NOT_APPROVED`, `MISSING_REQUESTED_DATE`, `NO_DATED_SALES_ORDER_LINES`) and per-series `NEEDS_DATA`; integration test 4/4 passed |
| Deterministic fixed-date test fixtures | `VERIFIED` (test helper) | `apps/api/test/helpers/demand-fixtures.ts` uses existing sales-order SQL helpers with fixed calendar dates; `forecasts-readiness.integration-spec.ts` covers approved/draft/cancelled-after-approval/missing-date/two-tenant scenarios against disposable `stockflow_test` |
| Data quality checks (other domains) | `PROPOSED` | `OrganizationSettings`, `Product`, `Supplier`, `ProductLot` fields available; gaps tracked; only demand readiness checks implemented |
| Smart alerts | `PARTIALLY_IMPLEMENTED` | Read-only computed `GET /api/v1/forecasts/alerts` derives active advisory alerts from low-stock and expiring-lot risk evidence (no persistence, no notification channels). Projected-stockout alerts return explicit `NEEDS_POLICY`. Rule/threshold persistence, acknowledgement workflow, and channels remain `PROPOSED`/`BLOCKED` (D-04/D-07). |
| Unified traceability view | `PARTIALLY_IMPLEMENTED` | genealogy/traceability APIs exist in inventory; unified UI missing |

---

## 3. QR Stock Management

| Feature | Status | Notes |
|---|---|---|
| QR generation / label printing | `MISSING` | no lib/code |
| QR payload specification | `PROPOSED` | `stockflow://scan/v1/<type>/<id>` proposed |
| Scan resolution endpoint `POST /api/v1/scan/resolve` | `PROPOSED` | not in OpenAPI; labeled PROPOSED |
| Entity identifiers for QR | `VERIFIED` existing | `Product.id/sku`, `ProductLot.id/lotNumber`, `ProductSerial.id/serialNumber`, `Warehouse.id/code`, `StorageLocation.id/code` |
| `/scan` responsive page (camera/USB/manual) | `PROPOSED` | no page currently |
| Guided receipt/issue/transfer/count flows using existing endpoints | `PROPOSED` | must reuse existing `POST /goods-receipts/*`, `/sales-shipments/*`, `/transfer-orders/*`, `/inventory/counts/*` |
| Scan audit events | `PROPOSED` | could reuse `AuditLog`; optional dedicated table |
| Permission for scanning | `PROPOSED` | reuse existing permissions and/or new `scan.use` (decision open) |

---

## 4. Supplier Invoice Intelligence

| Feature | Status | Notes |
|---|---|---|
| Invoice model (supplier or customer) | `MISSING` | absent from schema/migrations |
| Invoice endpoints | `MISSING` | absent from OpenAPI |
| File upload / storage / document viewer | `MISSING` | no multer/FileInterceptor/storage config |
| OCR (Tesseract) pipeline | `MISSING` | no OCR dependency |
| Local Ollama fallback extraction | `MISSING` | no Ollama integration anywhere |
| Invoice tables (`SupplierInvoice`, `SupplierInvoiceLine`, `InvoiceExtraction`, `InvoiceMatchRun`, `InvoiceMatchFinding`) | `PROPOSED` | see 07 |
| Invoice states (`DRAFT`, `EXTRACTION_PENDING`, `NEEDS_REVIEW`, `VALIDATED`, `REJECTED`) | `PROPOSED` | proposed contract; not in app |
| Three-way matching PO ↔ GRN ↔ invoice | `PROPOSED` | PO/GRN fields verified available to match |
| Human validation UI | `PROPOSED` | none exists |
| Audit for invoice operations | `PROPOSED` | via AuditLog/functions pattern |

---

## 5. AI Assistant

| Feature | Status | Notes |
|---|---|---|
| AI Center `/ai` page | `PARTIALLY_IMPLEMENTED` | `apps/web/src/pages/IntelligencePage.tsx` + `IntelligencePage.test.tsx` now includes real tabs for stock risk, computed alerts, reorder suggestions, and forecast readiness/data quality. Calls real tenant-scoped endpoints with `reports.read`; shows summaries, filters, explanations, policy/NEEDS_POLICY states, and links to existing workflows. No fabricated actions. QR/invoice/assistant screens remain `MISSING`. |
| Assistant API/chat endpoint | `MISSING` | no routes |
| Ollama local runtime integration | `MISSING` | none in repo; local-only proposed |
| Hardware GPU/VRAM actual values | `UNKNOWN` | owner reports NVIDIA GPU unknown model, Ryzen 5, 16 GB RAM, Windows 10; not verified from repo; no execution |
| Whitelisted read-only tools | `PROPOSED` | map to existing `/reports/*`, `/inventory/*`, etc. plus proposed forecast/risk tools |
| Tool auth/tenant/permission enforcement | `PROPOSED` | reuse `AuthGuard`, `PermissionsGuard` and services |
| Prompt-injection defenses | `PROPOSED` | system prompts, tool allow-list, argument validation, output caps |
| Assistant audit logging | `PROPOSED` | AuditLog entries / dedicated table |
| RAG / vector DB | `MISSING` (deferred by policy) | no corpus; not recommended now |
| Frontend chat UI | `PROPOSED` | new screen |

---

## 6. Cross-cutting/proposed infrastructure

| Item | Status | Notes |
|---|---|---|
| New NestJS modules | `PARTIALLY_IMPLEMENTED` | `forecasts` exists (`apps/api/src/forecasts/`, registered in `app.module.ts`) with read-only readiness + stock-risk + alerts + reorder-suggestions endpoints and pure helpers; `scan`, `invoice-intelligence`, `ai-assistant`, `anomaly-detection` remain `PROPOSED`/`MISSING` |
| Python CLI batch `services/forecast/` | `PROPOSED` | optional Phase 4 |
| Minimal new permissions (`forecasts.run`, `invoices.read/manage/validate`, `assistant.use`, `alerts.read/manage/configure`); optional deferred split (`forecasts.read`, `scan.use`) | `PROPOSED` | reuse-or-justify in 07/10; default reuses existing `reports.read`/module read permissions for reads; see D-08 in 11 |
| Dedicated DB batch role `stockflow_forecast_writer` | `PROPOSED` | narrowly scoped; `stockflow_runtime` stays unchanged |
| Demo data isolation (`isDemo`, `dataSource`) | `PROPOSED` (policy) | no demo tables currently exist; policy defined in 07/09 |
| New frontend screens (10) | `PARTIALLY_IMPLEMENTED` | `/ai` now provides stock-risk/alerts/reorder/readiness views (real API-backed). Scan, invoice intake/review/matching, assistant chat, and dedicated anomaly/history screens remain `MISSING`/`PROPOSED`. |

---

## 7. Business decisions currently blocking precision

| Decision | Status |
|---|---|
| Demand definition (ordered vs shipped, statuses, dates, returns, warehouse) | `BLOCKED` pending Product Owner approval - default proposed in 11; evidence, unapproved date-policy options and fixture acceptance criteria in [13-demand-policy-and-fixture-review.md](13-demand-policy-and-fixture-review.md). The implemented readiness endpoint enforces this boundary (`policyStatus: UNAPPROVED`, per-series `NEEDS_DATA`, `numericForecastAvailable: false`) and does not choose a policy. |
| Minimum history threshold + acceptance rule for LightGBM | `BLOCKED` — recommended default proposed (90 days + 4×7-day windows, ≥10% WAPE gain) |
| Invoice scope (supplier only vs also customer; PDF-only?) | `BLOCKED` — default proposed: supplier invoices PDF only |
| QR payload scheme and label content/printing | `BLOCKED` — proposed default in 04/11 |
| Permission model for forecasts/scan/invoices/assistant | `OPEN` — default proposed in 07/11 |
| Assistant tool list and allowed model candidates | `OPEN` — see 06/11 |
