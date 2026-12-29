# 02 — Product Specification

**Status:** PROPOSED product requirements. No capability described here is implemented by this mission.
**Companion documents:** [Repository audit](01-repository-audit.md) · [AI intelligence](03-ai-intelligence-architecture.md) · [Database & API](07-database-and-api-design.md) · [Roadmap](10-implementation-roadmap.md) · [Open decisions](11-open-decisions.md)

---

## 1. Product vision and scope

The Intelligence Suite adds a read/analyse/advise layer to the existing StockFlow 360 ERP:

- it **reads** existing operational data through authorized, tenant-scoped services;
- it **explains** what it computes with visible formulas, source references and evidence;
- it **recommends** actions to authorized users;
- it **never bypasses** existing workflows, approvals, Segregation of Duties, idempotency or audit.

**Top priority:** a trustworthy 7-day demand forecast per `Product × Warehouse` with deterministic baselines first and deterministic fallback when data is insufficient.

**Out of scope for the first increment:** automatic Purchase Orders, automatic stock movements, automatic accounting postings or payments, cloud LLM providers, RAG/vector database, and any change to existing ERP workflows.

### 1.1 Product principles

1. **Honest output over impressive output** — `NEEDS_DATA` is a valid, first-class result.
2. **NestJS is the authority** — auth, RBAC, tenant scope, validation, rules and audit stay in the backend.
3. **Existing contracts win** — when a requirement conflicts with verified code/migrations, the code is authoritative and the conflict is recorded in [11-open-decisions.md](11-open-decisions.md).
4. **Deterministic before ML, ML before LLM** — formulas and baselines are cheaper, explainable and safer than models.
5. **Local-only AI** — Ollama on the local machine only; no cloud API, no hidden fallback.
6. **Synthetic data is quarantined and labelled** (see §7).

---

## 2. Users, roles and permissions

StockFlow 360 authorizes users through roles carrying granular permission codes; the actual role names and bundles are tenant-configurable (`Role`, `RolePermission`, `UserRole` — VERIFIED in [01-repository-audit.md](01-repository-audit.md)). The personas below are **functional**, not claims about seeded roles.

| Persona | Primary goals | Existing permissions to reuse | Proposed additional permissions (see [07](07-database-and-api-design.md)) |
|---|---|---|---|
| Inventory / Operations Manager | Forecast demand, review stock risk and reorder suggestions, monitor anomalies | `inventory.read`, `warehouses.read`, `reports.read` | `forecasts.read` (or reuse `reports.read` — open decision) |
| Warehouse Operator | Scan labels, consult stock, start guided receipt/issue/transfer/count workflows | `inventory.read`, `inventory.create_movement`, `inventory.count`, `purchasing.receive_po`, `sales.ship` | `scan.use` (or reuse existing permissions) |
| Procurement Buyer / Planner | Review supplier timing, reorder suggestions, invoice discrepancies | `purchasing.read`, `purchasing.manage_supplier`, `reports.read` | `forecasts.read`, `invoices.read` |
| Finance / Accounts Payable Reviewer | Import supplier invoices, review extraction, validate three-way match, reject discrepancies | `purchasing.read` | `invoices.read`, `invoices.manage`, `invoices.validate` |
| Sales / Customer Service | Consult forecast and product availability | `sales.read`, `inventory.read` | `forecasts.read` |
| Business Analyst / Management | Review KPIs, traceability, alerts, audit evidence | `reports.read`, `audit.read` | `forecasts.read`, `alerts.read` |
| Organization Administrator | Configure alert rules, permissions, demo-data visibility | `users.read`, `roles.read`, `roles.manage` | `alerts.manage`, `alerts.configure` |
| Auditor | Inspect audit trail, forecast runs, invoice decisions, assistant tool usage | `audit.read` | read-only audit access to new actions |

Rules:

- Every new endpoint must enforce authentication, tenant scope **from the authenticated token only**, and an explicit permission.
- The assistant and QR scanner must never grant more access than the calling user already has. Effective permissions are the intersection of user permissions and the tool/query's required permission.
- Role redesign must reuse the existing `Role`/`Permission` tables and admin UI patterns; see the Reuse-or-Justify tables in [07](07-database-and-api-design.md) and [10](10-implementation-roadmap.md).

---

## 3. Product requirements and priorities

| ID | Capability | Priority | Target phase | Notes |
|---|---|---|---|---|
| PR-F01 | 7-day demand forecast per product × warehouse | P0 | Phase 1 | Deterministic baselines first |
| PR-F02 | Rolling-origin backtest (4 windows × 7 days), WAPE/MAE/bias, per-series fallback | P0 | Phase 1 | Required before any ML |
| PR-F03 | Stock risk indicators | P0 | Phase 1 | Reuse existing reports where possible |
| PR-F04 | Reorder recommendations (suggestions only) | P0 | Phase 1 | Never create POs |
| PR-Q01 | QR label payload and label set | P1 | Phase 2 | Identification only, never authorization |
| PR-Q02 | Responsive scanner (`/scan`) with camera, USB keyboard, manual entry | P1 | Phase 2 | Guided workflows call existing APIs |
| PR-Q03 | Read-only `POST /api/v1/scan/resolve` | P1 | Phase 2 | Org scope from token |
| PR-I01 | Supplier invoice import + local text/OCR extraction | P2 | Phase 3 | New tables/storage required |
| PR-I02 | Three-way match PO ↔ GRN ↔ invoice + human validation | P2 | Phase 3 | No posting/payment/stock movement |
| PR-M01 | Optional LightGBM batch + backtest comparison | P2 | Phase 4 | Only if baseline gain criterion met |
| PR-A01 | Local Ollama assistant over whitelisted read-only tools | P3 | Phase 5 | No SQL, no direct DB, audited |
| PR-O01 | Anomaly detection, smart alerts, data quality | P3 | Phase 6 | Deterministic rules first |
| PR-O02 | Unified traceability chain | P3 | Phase 6 | Extend verified genealogy/traceability APIs |

---

## 4. User stories and acceptance criteria

### 4.1 Demand forecast (P0)

**US-F1 — As an inventory manager, I want a 7-day forecast per product and warehouse so that I can anticipate shortages.**

Acceptance criteria:

- [ ] Forecast horizon is exactly 7 days from the organization's configured timezone (`OrganizationSettings.timezone`; VERIFIED field exists).
- [ ] Every forecast row is identified by `organizationId`, `productId`, `warehouseId`, forecast date, model/baseline used, run ID and generation timestamp.
- [ ] Outputs include `status` (`OK`, `BASELINE_FALLBACK`, `NEEDS_DATA`, `NO_OBSERVED_DEMAND`) and `fallbackReason`.
- [ ] When usable continuous history is below the approved threshold, the API returns `NEEDS_DATA` (or a baseline fallback only if the minimum viable history rule is met) — never a fabricated number.
- [ ] Zero-sales series are distinguished: with complete coverage of at least 28 consecutive days, an `ACTIVE` product and zero total demand, the series is labelled `NO_OBSERVED_DEMAND` (numeric 0 with explicit label); fewer than 28 consecutive days, missing/incomplete coverage or an inactive product returns `NEEDS_DATA`.
- [ ] Baseline is deterministic moving average and/or seasonal naive J-7; LightGBM is never used silently.
- [ ] Every numeric output is traceable to a `ForecastRun` with data coverage metadata.

**US-F2 — As a planner, I want to compare LightGBM with baselines on the same backtest windows before trusting it.**

Acceptance criteria:

- [ ] Reproducible rolling-origin backtest: **4 windows × 7 days** using only data available before each window (no leakage).
- [ ] Metrics computed per window and pooled: **WAPE**, **MAE**, and **bias** (sum of forecast errors / sum of actuals, with denominators documented), plus actual-vs-forecast counts.
- [ ] LightGBM is eligible only when the series meets the minimum continuous history threshold (recommended default: **90 continuous days** and **4 windows**; pending Product Owner approval).
- [ ] ML adoption default rule (PROPOSED, pending approval): pooled relative WAPE improvement of **≥ 10%** versus the best deterministic baseline across the four windows, with no catastrophic window degradation; otherwise each series falls back to its deterministic baseline.
- [ ] Per-series results and fallback reasons are stored and displayed; no global "ML wins" claim when only some series pass.

**US-F3 — As a manager, I want `NEEDS_DATA` explained so I can fix data rather than distrust the forecast.**

Acceptance criteria:

- [ ] Response includes `dataCoverage` (requested days, days present, first/last observation), `fallbackReason`, and a human-readable explanation.
- [ ] Missing fields, missing warehouse attribution, cancelled-only history or inconsistent units produce explicit reasons.
- [ ] The UI shows a neutral "Not enough data" state, not a blank chart or a fake line.

### 4.2 Stock risk and reorder suggestions (P0)

**US-R1 — As an operations manager, I want a stock-risk list with formulas and evidence.**

Acceptance criteria:

- [ ] Risk indicators include at minimum: shortage, overstock, slow-moving, dead stock, expiring lots, repeated shortages, abnormal stock variations — each with source fields, formula, window, limitations and evidence links (see [03](03-ai-intelligence-architecture.md)).
- [ ] Available quantity uses the verified stock formula: `onHandQuantity - reservedQuantity - quarantinedQuantity` (`StockBalance`, `ReportsService.lowStock` — VERIFIED).
- [ ] Expiring lots, low stock and valuation reuse or extend existing report queries where possible.
- [ ] Each indicator returns its inputs and calculation timestamp so a user can audit it.

**US-R2 — As a buyer, I want reorder suggestions that I can review but not auto-execute.**

Acceptance criteria:

- [ ] Suggestion considers available stock, active reservations, expected demand (forecast or fallback), open Purchase Orders, observed supplier lead time and `Product.minStockLevel`/`maxStockLevel` where present.
- [ ] Supplier lead time is derived transparently from observed timestamps (for example PO approval/submission to posted GRN) because `Supplier` has no promised lead-time field (VERIFIED absence); if insufficient observations, label it `UNKNOWN` and show the assumption used.
- [ ] Each suggestion shows the formula and evidence; no Purchase Order is created.
- [ ] Action is a deep link to the existing procurement workflow for authorized users (`purchasing.create_po` etc.).

### 4.3 QR stock management (P1)

**US-Q1 — As a warehouse operator, I want to scan a product, lot, serial, location or document QR and immediately see the authorized stock context.**

Acceptance criteria:

- [ ] `/scan` works on phone/tablet camera, USB/Bluetooth keyboard-wedge scanners and manual code entry.
- [ ] Camera permission denial, unsupported `BarcodeDetector`, damaged/invalid QR and unknown identifier produce clear, safe states.
- [ ] `POST /api/v1/scan/resolve` (PROPOSED) resolves only entities in the caller's organization; an organization identifier embedded in a QR payload is never trusted or used for scoping.
- [ ] Response contains entity type, identifier, product/location/warehouse context, stock summary, lot/serial information if applicable and actions allowed by the user's permissions.
- [ ] Scanning never posts a movement. Guided receipt/issue/transfer/count actions prefill and navigate to existing authorized workflows; existing Idempotency-Key, approvals, SoD and audit remain enforced.
- [ ] Duplicate scans do not create duplicate business actions; mutation requests from guided screens still use idempotency keys.

**US-Q2 — As an operations lead, I want printable, versioned labels with clear identifiers and no secrets.**

Acceptance criteria:

- [ ] Payload versions are explicit (proposed `stockflow://scan/v1/<entityType>/<entityId>` with optional non-authoritative display hints).
- [ ] Labels support product, lot, serial, warehouse, storage location and supported document references; each label shows human-readable code/name and the printed QR.
- [ ] Payloads contain no tokens, passwords, personal data or trusted organization scope.
- [ ] Label generation/printing is proposed; if added, it must not require writing to core ERP tables.

### 4.4 Supplier invoice intelligence (P2)

**US-I1 — As an AP reviewer, I want supplier PDFs imported and locally extracted so I can validate them against PO and receipt data.**

Acceptance criteria:

- [ ] Invoice models, upload, storage and viewer are absent today (VERIFIED `MISSING`); their design is additive and labelled `PROPOSED`.
- [ ] Local pipeline order: PDF text extraction → Tesseract OCR for scanned pages → deterministic parsing → optional local Ollama fallback → strict schema validation → field-level confidence and source page/coordinates.
- [ ] The LLM never invents values; unrecognized/ambiguous fields remain empty or `uncertain` and require human review.
- [ ] Extracted fields cover supplier, invoice number/date, due date, currency, line product references, quantities, unit prices, discounts, tax rates/amounts, subtotal and total.
- [ ] Three-way matching compares ordered vs received vs invoiced quantities, unit prices, currency, tax, total and supplier, and flags over-invoicing, price gaps, unknown supplier, duplicate invoice, missing PO/receipt, incorrect totals and unexplained discrepancies.
- [ ] Human validation is mandatory for uncertain documents. Accept/reject/correction actions are audited with actor, timestamp and before/after values.
- [ ] No accounting posting, payment, stock movement or automatic PO is triggered by invoice validation.

**US-I2 — As a finance controller, I want duplicate invoices and mismatches blocked from silent approval.**

Acceptance criteria:

- [ ] Duplicate detection uses tenant-scoped supplier + normalized invoice number + date/currency/total (exact dedup key documented in [07](07-database-and-api-design.md)).
- [ ] States reconcile with existing contracts: proposed `DRAFT → EXTRACTION_PENDING → NEEDS_REVIEW → VALIDATED | REJECTED`; no state bypass.
- [ ] Every validation/rejection is visible in audit history and exposes the matching evidence.

### 4.5 AI assistant (P3)

**US-A1 — As a manager, I want to ask questions about my organization's stock and orders and receive grounded answers with sources.**

Acceptance criteria:

- [ ] Chat UI calls a NestJS endpoint; the assistant calls only whitelisted read-only tools backed by existing/proposed authorized services.
- [ ] No direct database access, no LLM-generated SQL, no arbitrary HTTP calls from the model.
- [ ] Every tool call enforces auth, org scope, permission, input validation and bounded results, and writes an audit record.
- [ ] Answers cite the tool/data scope used (for example report/endpoint, filters, timestamp) and never expose another organization's data.
- [ ] Model runtime is **local Ollama only**; no cloud provider or cloud fallback. If Ollama is unavailable or times out, the UI shows a clear degraded/unavailable state.
- [ ] Prompt-injection and tool-misuse attempts are contained by allow-lists, server-side argument validation and output limits.
- [ ] RAG and vector databases are deferred; no corpus justifies them today.

### 4.6 Anomalies, alerts, data quality and traceability (P3)

**US-O1 — As an operations lead, I want anomalies and smart alerts with evidence, not black-box scores.**

Acceptance criteria:

- [ ] Anomaly rules cover unusual movements, negative stock, abnormal cost variations, over-receipts, transfer discrepancies, blocked reservations and repeated adjustments (detailed in [03](03-ai-intelligence-architecture.md)).
- [ ] Each alert is organization-scoped and permission-aware; recipients cannot receive data they cannot access.
- [ ] Alert rules have configurable thresholds and a false-positive dismissal reason; KPIs are measurable.
- [ ] Data-quality checks report missing SKU/incomplete product, invalid warehouse, inconsistent units, missing supplier info, insufficient history, missing lead-time information and inconsistent stock records, with actionable explanations.
- [ ] Traceability extends the verified genealogy/traceability APIs (`GET /api/v1/inventory/lots/:lotId/genealogy`, `/serials/:serialId/genealogy`, `/traceability/:documentType/:documentId`) to a unified UI chain; unsupported links are labelled `UNKNOWN`/`MISSING`.

---

## 5. Business workflows

### 5.1 Forecast generation and review (PROPOSED)

1. A scheduled or user-triggered run resolves organization timezone and authorized scope.
2. Demand history is built from the verified sales contract using the approved demand definition (see §6 and [03](03-ai-intelligence-architecture.md)).
3. Coverage checks run; per-series status is selected (`NEEDS_DATA`, `NO_OBSERVED_DEMAND`, deterministic baseline, optional eligible ML).
4. A `ForecastRun` record and immutable output rows are written by a narrowly scoped server-side process (writer DB role proposed; runtime role stays read-only).
5. Authorized users open Demand Forecast / Stock Risk / Reorder screens, inspect formulas and evidence, and optionally navigate to existing PO creation screens.
6. No PO, adjustment or transfer is created automatically.

### 5.2 QR scan-to-workflow (PROPOSED)

1. Operator opens `/scan`, scans a label or types a code.
2. Backend resolves the identifier inside the token's organization and returns allowed actions.
3. Operator chooses a permitted action; the UI navigates to or prefills the existing ERP workflow (for example goods receipt line, shipment line, transfer, or count line).
4. The existing workflow performs any write with its existing permissions, approvals, SoD, `Idempotency-Key` and audit.

### 5.3 Invoice validation (PROPOSED)

1. AP user uploads supplier PDF/scan (new upload endpoint; virus/type/size checks).
2. Local pipeline extracts text, parses fields and computes confidence; extracted lines are stored in proposed invoice tables.
3. Matching engine compares invoice lines to PO and posted GRN lines and records findings.
4. Reviewer sees PDF, side-by-side extracted fields, confidence, mismatches and audit history; edits and accepts/rejects.
5. Validation records the human decision only; no payment, posting, stock movement or PO write occurs.

### 5.4 Assistant question (PROPOSED)

1. User asks a question in the chat screen.
2. Backend sends a constrained request to local Ollama with a system policy and the whitelisted tool catalogue.
3. Requested tools are validated and executed server-side under the user's identity and org scope; results are bounded and audited.
4. Model composes an answer using only tool results; UI displays sources, limits and any tool failures.

---

## 6. Demand definition — product requirement pending approval

The verified schema supports both ordered and shipped views:

- `SalesOrderLine` has `orderedQuantity`, `shippedQuantity`, `requestedDate` (nullable), `sourceWarehouseId`, and order-level status (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`, `CANCELLED`).
- `SalesShipmentLine` has `shippedQuantity` and links to the order line; `SalesShipment` has `POSTED`/`REVERSED`.
- `CustomerReturnLine` has `returnedQuantity` linked to shipment lines.

**Recommended default (PROPOSED, Product Owner approval required — see [11](11-open-decisions.md)):**

- Demand unit = `SalesOrderLine.orderedQuantity` for orders whose status is in `{APPROVED, PARTIALLY_SHIPPED, SHIPPED, CLOSED}` (exclude `DRAFT`, `PENDING_APPROVAL`, `CANCELLED`; explain that using ordered quantity captures committed demand while pending drafts may be noise).
- Demand date = `requestedDate` when non-null, otherwise `createdAt` date; date converted in `OrganizationSettings.timezone`.
- Demand warehouse = `SalesOrderLine.sourceWarehouseId`.
- Customer returns are **not** deducted by default (measure gross demand; record the limitation). Shipped-quantity demand is an alternative model to compare if backtests require it.
- All choices, gaps and alternatives must be documented in the API metadata and UI info panel.

---

## 7. Demo data isolation requirement

MANDATORY policy, inherited by every screen and endpoint (PROPOSED implementation):

- Every synthetic demo record must carry explicit metadata: `isDemo = true` and `dataSource = 'DEMO_SYNTHETIC_V1'`.
- Demo data must never be written into core ERP business tables (`SalesOrder`, `PurchaseOrder`, `GoodsReceipt`, `StockMovement`, `Invoice`, `StockBalance`, etc.).
- Demo data must live in clearly separated demo datasets/tables or an ephemeral sandbox with run identifiers, and must be removable per demo run.
- API responses must carry demo metadata; UI must show a persistent **DEMO** badge and keep demo rows out of real KPIs and reports.
- Forecast/risk screens must display a warning when any row is demo data; "demo" can never silently mix with real stock/sales.
- If the chosen architecture cannot guarantee this separation, the demo capability must be marked `BLOCKED` and not shipped.

---

## 8. KPIs and acceptance targets

No measured baseline exists in the repository, and no database/runtime access was performed in this mission. Every target below is **PROPOSED**, not measured. Actual values are `UNKNOWN` until a pilot dataset is measured.

| Area | KPI | Definition | Proposed target (to validate) | Measurement |
|---|---|---|---|---|
| Forecast accuracy | Relative WAPE improvement | `(WAPE_baseline − WAPE_candidate) / WAPE_baseline` on pooled backtest windows | ≥ 10% to adopt ML; otherwise deterministic fallback | Backtest job + stored metrics |
| Forecast accuracy | WAPE (deterministic baseline) | `Σ|actual − forecast| / Σ actual` (zero-actual windows handled explicitly) | Track by product/warehouse; compare windows | Backtest report |
| Forecast accuracy | MAE and bias | Mean absolute error; `Σ(forecast − actual) / Σ actual` | Documented per run; bias magnitude reviewed | Backtest report |
| Forecast honesty | Coverage/fallback transparency | % of series with explicit status `OK` / `BASELINE_FALLBACK` / `NEEDS_DATA` / `NO_OBSERVED_DEMAND` | 100% rows have status + reason | API contract test |
| Stock risk | Indicator traceability | % indicators with source fields, formula and timestamp | 100% | Schema/UI review |
| Reorder | Non-automatic guarantee | POs created automatically by the suite | 0 | Security/integration tests |
| QR | Valid-label resolution success | % resolvable active labels returning correct entity in caller org | Target defined after pilot; no invented baseline | Scan API tests + pilot telemetry |
| QR | Resolve latency | Server p95 for `POST /api/v1/scan/resolve` | Target to validate (for example ≤ 500 ms local); measure before committing | Instrumented test |
| QR | Cross-tenant leakage | Unauthorized cross-org resolutions | 0 | Security test matrix |
| Invoice | Field extraction accuracy | Correct fields / reviewed fields, reported per field and document type (digital PDF vs scan) | Measured pilot target; totals/currency/date should be highest; no unmeasured promise | Validation dataset |
| Invoice | Human correction rate | Corrected fields / extracted fields | Decrease over pilots; track by field | Validation logs |
| Invoice | Duplicate detection | Duplicate invoices correctly blocked from validation | 100% in test matrix | Integration tests |
| Assistant | Tool authorization | Unauthorized/cross-org tool calls executed | 0 | Security tests + audit |
| Assistant | Answer traceability | Answers with at least one verified tool/source reference where applicable | 100% of data answers | Contract/UI check |
| Assistant | Latency / timeout | Response latency and timeout rate on target hardware | Measured on Ryzen 5 / 16 GB; no claim before measurement | Benchmark log |
| Anomaly detection | Precision / false positives | Confirmed anomalies / flagged anomalies; dismissed alerts | Pilot-based target; dismissal reasons tracked | Review workflow |
| Alerts | Permission-aware delivery | Alerts delivered to users lacking permission for underlying data | 0 | Security tests |
| Data quality | Quality pass rate | Records meeting each rule / inspected records | Baseline measured first; target after remediation | Data-quality endpoint |

---

## 9. Non-functional requirements

- **Security:** preserve JWT auth + revocation checks, RBAC, tenant scoping in every query, object-level authorization, input validation, idempotency for mutations, audit trail, no secrets in logs, no `.env` printing.
- **Privacy:** tool outputs and assistant context contain only the caller's organization; no cross-tenant cache keys.
- **Reliability:** deterministic fallback when ML/Ollama/OCR fails; bounded timeouts and result limits; explicit error states; no partial writes that bypass idempotency.
- **Performance:** list endpoints must be bounded and paginated; forecast batch runs off the request path where possible; scanner resolve should be lightweight and indexed by `(organizationId, type, identifier)`.
- **Accessibility / responsive UX:** reuses existing CSS/design system; keyboard-operable scanner fallback/manual entry; visible focus and error labels; mobile-first `/scan`.
- **Observability:** request IDs already propagate via middleware; new audit actions and run metadata must include org, actor, timestamp and outcome.
- **Local AI constraints:** Ollama only; single concurrent LLM request by default; conservative memory budget for PostgreSQL + Node + browser + Ollama under 16 GB; document actual measured CPU/GPU latency rather than assuming.

---

## 10. Release acceptance gates (Definition of Done for later implementation)

A phase is not "done" until:

1. Its APIs/schemas are additive, tenant-scoped, permission-guarded and documented in OpenAPI.
2. Backend unit/integration tests, route audit/security matrix and contract tests cover the new surfaces.
3. No existing workflow behaviour, approvals, SoD, idempotency or audit semantics regress.
4. Forecast/ML phases include stored reproducible backtest evidence; no ML adoption without passing the approved acceptance rule.
5. UI has loading, empty, error, unauthorized and demo-data states.
6. Security tests cover 401/403, cross-tenant access, forged/malformed QR, duplicate invoices, prompt injection/tool misuse, Ollama unavailable and forecast fallback.
7. Operations documentation and open decisions are updated.

---

## 11. Related decisions

All unresolved product decisions — demand definition, minimum history threshold, ML acceptance rule, zero-demand handling, permission reuse/new codes, demo storage model, invoice scope/fields, QR payload/label printing, Ollama model candidates, alert channels — are tracked in [11-open-decisions.md](11-open-decisions.md) and must not be silently assumed during implementation.
