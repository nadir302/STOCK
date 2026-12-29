# 03 — AI Intelligence Architecture

**Status:** PROPOSED design with a `PARTIALLY_IMPLEMENTED` policy-neutral foundation. Deterministic decimal helpers, coverage/eligibility evaluation, MA-7 / seasonal-naive-J-7 baselines, rolling-origin windows and MAE/WAPE/bias pure functions exist with unit tests (`apps/api/src/forecasts/`); a read-only tenant-scoped readiness/data-quality endpoint and `/ai` view exist. Numeric forecasts (blocked by unapproved D-01/D-02/D-03/D-05), forecast persistence, risk, reorder, anomalies, ML and assistant remain `PROPOSED`/`MISSING`; evidence in [12-feature-status-matrix.md](12-feature-status-matrix.md).
**Scope:** deterministic demand forecasting (top priority), backtesting, stock risk, reorder suggestions, operational anomalies, data quality, alerts and traceability logic.
**Companion documents:** [Product specification](02-product-specification.md) · [Database & API](07-database-and-api-design.md) · [Security & testing](09-security-and-testing.md) · [Open decisions](11-open-decisions.md)

---

## 0. Current implementation evidence (policy-neutral prerequisites; verified 2026-12-28)

No demand policy was approved. The following safe prerequisites were implemented behind an explicit unapproved-policy boundary (`apps/api/src/forecasts/demand-policy.ts`):

| Implemented component | Evidence | Limit / policy boundary |
|---|---|---|
| Fixed-point decimal parsing/formatting/rounding (`NUMERIC(18,6)`) | `apps/api/src/forecasts/decimal.ts`; `baselines.spec.ts` | Pure helpers only |
| Coverage/missing-date metrics, inclusive date spans and eligibility evaluation with explicit `NEEDS_DATA` reasons | `apps/api/src/forecasts/coverage.ts`; `coverage.spec.ts` (25 unit tests across `coverage.spec.ts` and `baselines.spec.ts`) | Tests inject policy approval and thresholds; HTTP path always passes `policyApproved=false` |
| Deterministic MA-7 and seasonal-naive-J-7 baselines with strict no-leakage `date < origin` cutoff and missing-day `NEEDS_DATA` | `apps/api/src/forecasts/baselines.ts`; `baselines.spec.ts` | Pure functions; not exposed as numeric forecast outputs |
| Rolling-origin non-overlapping 7-day windows + MAE/WAPE/bias with explicit nulls for zero actual sum | `apps/api/src/forecasts/backtest.ts`; `baselines.spec.ts` | Pure functions; no persistence/run API yet |
| Read-only tenant-scoped `GET /api/v1/forecasts/readiness` (`AuthGuard`, `PermissionsGuard`, `reports.read`, bounded `limit` 1..200) | `apps/api/src/forecasts/forecasts.controller.ts`, `forecasts.service.ts`, `dto/readiness-query.dto.ts`; `apps/api/test/forecasts-readiness.integration-spec.ts` | Measurement-only definition (`MEASUREMENT_ONLY_V1_UNAPPROVED`, same statuses as `history-check.sql`); always reports `policyStatus: UNAPPROVED`, `numericForecastAvailable: false`, per-series `NEEDS_DATA/DEMAND_POLICY_NOT_APPROVED`; read-only (no DB writes) |
| Deterministic fixed-date test fixtures using existing sales-order SQL function helpers | `apps/api/test/helpers/demand-fixtures.ts`; `forecasts-readiness.integration-spec.ts` | Disposable `stockflow_test` only; covers approved, draft, cancelled-after-approval, missing-date and tenant-isolation scenarios |
| `/ai` readiness view with permission gating and honest unapproved-policy display | `apps/web/src/pages/IntelligencePage.tsx`, `IntelligencePage.test.tsx`, route/nav in `App.tsx`/`AppShell.tsx` | No fake forecasts, no automated actions, no numeric forecast controls |

Verified OpenAPI now includes `GET /api/v1/forecasts/readiness` (165 operations, 92 schemas total). These prerequisites do **not** resolve D-01/D-02/D-03/D-05 and do not establish production readiness.

---

## 1. Architecture principles

1. **Deterministic computations live in NestJS** (or a dedicated internal batch invoked by NestJS) using parameterized read queries and pure functions that can be unit-tested. No LLM computes a forecast, a cost, an anomaly score or a KPI.
2. **Every output is explainable** — each row carries model/baseline version, input window, formula/rule ID, source data coverage, status and fallback reason.
3. **Per-series fallback** — no global switch from baseline to ML; each `Product × Warehouse` series is evaluated independently and either earns ML or falls back.
4. **Read-only by default** — analysis reads existing tables; the only new writes are analysis run/outputs and alerts in proposed, tenant-scoped tables through a narrowly scoped batch writer (see [07](07-database-and-api-design.md)). No ERP business table is mutated.
5. **No misleading forecasts** — `NEEDS_DATA` and `NO_OBSERVED_DEMAND` are first-class statuses.
6. **Demo data is isolated** — synthetic evaluation data never enters `SalesOrderLine`, `StockMovement` or other core tables; see §10.

Proposed module names (all `PROPOSED`): `forecasts/`, `intelligence/` (or split `stock-risk/`, `reorder/`), `anomaly-detection/`, `smart-alerts/`, `data-quality/`. Reuse-or-Justify analysis for each is in [07](07-database-and-api-design.md).

---

## 2. Verified input data and limitations

### 2.1 Demand-related fields (VERIFIED in `apps/api/prisma/schema.prisma` and migrations)

| Entity | Relevant fields | Notes |
|---|---|---|
| `SalesOrder` | `organizationId`, `status`, `createdAt`, `approvedAt`, `submittedAt`, `cancelledAt` | Status enum: `DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`, `CANCELLED` |
| `SalesOrderLine` | `productId`, `baseUnitId`, `orderedQuantity`, `shippedQuantity`, `requestedDate` (nullable `Date`), `sourceWarehouseId`, `sourceStorageLocationId`, `unitPrice`, `currencyCode` | Core demand source |
| `SalesShipment` / `SalesShipmentLine` | `status` (`DRAFT`/`POSTED`/`REVERSED`), `postedAt`, `shippedQuantity`, `salesOrderLineId`, `lotId`, `movementId` | Alternative shipped-demand view |
| `CustomerReturn` / `CustomerReturnLine` | `status`, `returnedQuantity`, `salesShipmentLineId`, `postedAt` | Available but not deducted by default |
| `StockMovement` | `movementType`, `quantity`, `productId`, `sourceWarehouseId`, `destinationWarehouseId`, `occurredAt`, `createdAt`, `businessReferenceType/Id` | Outbound/usage/transfer/adjustment evidence |
| `Product` | `status` (`ACTIVE`/`INACTIVE`), `baseUnitId`, `minStockLevel`, `maxStockLevel`, `trackLots`, `trackSerials` | Unit/base-unit consistency matters |
| `OrganizationSettings` | `timezone`, `currencyCode`, `locale` | Daily bucketing uses `timezone`; defaults `UTC`, `USD`, `en` |

Verified gaps and traps:

- `SalesOrderLine.requestedDate` is nullable; a fallback date policy is mandatory.
- `SalesOrderLine` has no direct line-level promised ship date other than `requestedDate`.
- No `Supplier` lead-time field exists; only `PurchaseOrderLine.expectedDate` and timestamps (`PurchaseOrder.approvedAt/submittedAt/createdAt`, `GoodsReceipt.postedAt`) can support *observed* lead time.
- `ProductCost` and `StockMovementCost` exist in SQL migrations without Prisma models (`VERIFIED`).
- No verified production dataset exists in the repository; production per-tenant volume/coverage remains `UNKNOWN`. A later verified read-only run of `history-check.sql` against disposable local `stockflow_test` measured only test-fixture data: 76 confirmed-order lines, 75 (98.68%) missing `requestedDate`, 1 dated series with a 1-day calendar span, and 0/1 series reaching ≥28 or ≥90 days; see [01-repository-audit.md](01-repository-audit.md) §9–§11. This is not production evidence.
- Existing `ReportsService.lowStock` already computes aggregate available quantity from `StockBalance`. It reports current state only; no history table for `StockBalance` snapshots exists (VERIFIED absence of a snapshot model).

### 2.2 Existing read-only patterns to reuse

- `GET /api/v1/reports/*` (9 endpoints) — `AuthGuard` + `PermissionsGuard` + `@Permissions('reports.read')`, org filter via token, `Prisma.sql` parameterized queries, `limit` bounds (1..500 or 1..1000). See `apps/api/src/reports/reports.controller.ts` and `reports.service.ts`.
- `GET /api/v1/inventory/balances`, `/movements`, `/reservations` for current stock evidence.
- Existing genealogy/traceability endpoints in `apps/api/src/inventory/inventory.controller.ts`.

New intelligence endpoints should follow the same guard/permission/org-filter/serialization patterns and extend, not duplicate, existing report queries where semantics match.

---

## 3. Demand definition (PROPOSED default, owner approval required)

The choice of what counts as demand is a business decision and is **BLOCKED pending approval** in [11-open-decisions.md](11-open-decisions.md). Recommended default to be evaluated in Phase 1:

| Dimension | Proposed default | Alternatives / rationale |
|---|---|---|
| Quantity | `SalesOrderLine.orderedQuantity` | `shippedQuantity` (fulfilled demand) — avoids stockout distortion but lags orders; could be second baseline comparison |
| Eligible order statuses | `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED` | Include `PENDING_APPROVAL`? Excluded as not yet committed; exclude `DRAFT`, `CANCELLED` |
| Order date | `COALESCE(requestedDate, createdAt::date)` in `OrganizationSettings.timezone` | `approvedAt` (commitment date) or `createdAt` only; requestedDate may be future/backdated |
| Warehouse | `SalesOrderLine.sourceWarehouseId` | Transfer/shipment warehouse differs if split shipments occur |
| Cancelled orders | Excluded entirely (status filter) | If cancelled after partial shipment, order becomes `CANCELLED`? verify transitions in implementation before relying on status alone |
| Partial shipments | Still counted once as ordered demand for eligible orders | Do not use cumulative `shippedQuantity` for demand |
| Customer returns | Not deducted by default (gross demand) | Net demand variant possible; returns link to shipment lines and may not map cleanly back to order warehouse/date |
| Product scope | `Product.status = 'ACTIVE'` for default lists | Include inactive with flag; never silently mix archived products in active KPIs |
| Zero/negative | Quantities must be non-negative in source; aggregate per day = sum of line quantities | Negative adjustments are not demand |

**Required metadata for every extracted series:** `organizationId`, `productId`, `warehouseId`, `date`, `quantity`, `sourceRowCount`, extraction date range, definition version (`DEMAND_DEF_V1_PROPOSED`), and timezone.

**Backtest integrity:** Use only order rows whose demand date is **strictly before** each evaluation window origin; do not filter by current order status retroactively beyond the approved definition (survivorship risk if cancelled orders are removed after the fact — document this limitation).

---

## 4. Forecasting model architecture

### 4.1 Series and horizon

- Series key: `(organizationId, productId, warehouseId)`.
- Forecast horizon: **7 daily buckets** (`D+1` to `D+7`) in organization timezone.
- Forecast output is per day, plus optional 7-day total; all quantities are in the product's `baseUnitId` (existing lines store `baseUnitId`; validate unit consistency at extraction).
- Nullable/missing history: do not treat missing days as zero unless the demand definition and data coverage confirm no orders; distinguish "no order that day" from "data unavailable/missing" using coverage metadata. For existing ERP data, days with no orders inside a continuous data period are normally zero demand; days beyond the first/last order or with missing organization history are coverage gaps.

### 4.2 Data coverage and statuses

Proposed default thresholds (**PROPOSED**, pending Product Owner approval — [11](11-open-decisions.md)):

- **Minimum continuous coverage for any numeric forecast:** 28 consecutive days ending at the forecast origin, covering at least 4 complete weekly cycles. Below this → `NEEDS_DATA`.
- **Minimum for ML evaluation/adoption:** 90 continuous days including the evaluation period, plus at least 4 complete rolling-origin windows of 7 days. Below this → ML not eligible; deterministic baseline only if the 28-day minimum is met.
- **Complete history with no observed demand:** if coverage is complete for at least **28 consecutive days** ending at the forecast origin, the product is `ACTIVE`, and total demand over that period is zero, return status `NO_OBSERVED_DEMAND` with numeric forecast 0, visibly labelled as "no observed demand" and excluded from ML. If coverage is shorter than 28 consecutive days, incomplete, or the product is inactive, return `NEEDS_DATA` with a reason. The 90-day threshold applies only to ML eligibility (see §4.6), not to this rule.
- **Continuous coverage** means the extraction query covers the entire date range with no known data gaps (for existing ERP tables, this is assumed if the organization existed and orders can exist; data availability must be stated, not assumed). Missing `baseUnitId`/invalid warehouse rows are excluded and reported as data-quality issues.
- **Data-readiness measurement status:** `history-check.sql` (see [01-repository-audit.md](01-repository-audit.md) §9–§11) measures confirmed-order `requestedDate` span, distinct days with demand, calendar days without demand, rows missing `requestedDate`, and 28/90-day series counts/percentages. A verified read-only run on disposable `stockflow_test` observed test-fixture data only: 76 confirmed lines, 75 (98.68%) missing `requestedDate`, 1 dated series with a 1-day span, and 0/1 series at ≥28 or ≥90 days (0.00%). Production coverage remains `UNKNOWN`; neither production readiness nor 90-day ML eligibility is established by test-fixture data. An inclusive first-to-last demand span is not proof of complete source coverage; days without demand may be genuine zero demand or missing data and must not be filled.

Proposed statuses:

| Status | Meaning |
|---|---|
| `OK` | Numeric forecast produced normally (baseline or eligible ML) |
| `BASELINE_FALLBACK` | Numeric baseline produced because ML was ineligible, failed or underperformed; reason set |
| `NEEDS_DATA` | No reliable numeric forecast; reason set (for example `INSUFFICIENT_COVERAGE`, `MISSING_WAREHOUSE`, `MISSING_UNIT`) |
| `NO_OBSERVED_DEMAND` | Complete history confirms zero demand; numeric 0 with explicit label |

Implemented eligibility reasons (`apps/api/src/forecasts/coverage.ts`): `DEMAND_POLICY_NOT_APPROVED`, `PRODUCT_INACTIVE`, `MISSING_BASE_UNIT`, `MISSING_WAREHOUSE`, `INCOMPLETE_SOURCE_COVERAGE`, `INSUFFICIENT_COVERAGE`. The readiness endpoint returns measurement-only facts and per-series `NEEDS_DATA` while the policy is unapproved; proposed thresholds (28/90 days, 4 windows) remain labelled `PROPOSED_UNAPPROVED` in `demand-policy.ts` and are injected explicitly in unit tests.

Also store `dataCoverage`: `{ requestedDays, observedDays, firstDemandDate, lastDemandDate, nonzeroDays, totalQuantity }`, `fallbackReason`, `method` (`MA7`, `SEASONAL_NAIVE_7`, `LIGHTGBM_V1`, ...), `definitionVersion`, `generatedAt`.

### 4.3 Deterministic baselines (Phase 1)

1. **Moving average 7 days (MA-7)**  
   `ŷ_{t+h} = mean(y_{t-6..t}) = (1/7) * Σ_{i=0..6} y_{t-i}` for each horizon day `h = 1..7` (constant across horizon). Requires 7 days; production numeric output still requires the 28-day coverage threshold. Use `Decimal`/fixed-point or documented rounding (base unit quantities may have 6 decimals; output rounded consistently, never floating-point drift in stored values).
2. **Seasonal naive J-7 (weekly naive)**  
   `ŷ_{t+h} = y_{t+h-7}` (the value from the same weekday one week earlier); requires at least 7 prior days and a known value at lag 7. If the lag day falls outside coverage → `NEEDS_DATA` or fall back to MA-7 with reason recorded (never silently zero).
3. Optional simple **deterministic champion rule** (PROPOSED): evaluate both baselines during backtesting and pick the deterministic champion per series using pre-declared choice (for example seasonal naive if enough weekly history and non-zero variance, else MA-7); the same rule and parameters must be used for ML comparison. No hand-picked per-window model.

All calculations use only data with `date < origin`. Predictions are clipped at zero (`max(0, ŷ)`); document clipping and do not clip actuals.

### 4.4 Backtesting protocol (reproducible, time-aware, no leakage)

- **Rolling origin:** four evaluation windows of 7 days (`W1..W4`), non-overlapping, ending at the forecast origin. For each window `k`, the model is fit only on data before that window's origin; features/lags use only prior data.
- Example: with origin `T`, windows are `[T-27..T-21]`, `[T-20..T-14]`, `[T-13..T-7]`, `[T-6..T]`; the training data for window `k` ends at `origin_k - 1 day`.
- Produce forecasts for each day of each window; compare to actual demand extracted with the same definition.
- Store per-series, per-window, per-day actual/forecast, model version, parameters, origin, and aggregate metrics in `ForecastBacktest`/result tables (proposed in [07](07-database-and-api-design.md)).
- **Determinism:** fixed seeds for any ML; deterministic baselines; store code/version, feature set version, hyperparameters, data extraction run ID.
- **Leakage checks:** tests must assert that changing future data (after origin) does not change past backtest predictions and that future rows are never joined into features.

### 4.5 Metrics

For actuals `A_i` and forecasts `F_i` over `N` evaluated days (per window and pooled):

- **WAPE** = `Σ |A_i − F_i| / Σ |A_i|`. If `Σ A_i = 0`, WAPE is undefined; return `null` and report MAE plus an explicit zero-actual note (do not divide by zero or fabricate 0%).
- **MAE** = `(1/N) Σ |A_i − F_i|`.
- **Bias** = `Σ (F_i − A_i) / Σ A_i` (positive = over-forecast), undefined when `Σ A_i = 0`; also report raw signed error sum for transparency.
- Report per-series and pooled metrics; mask/skip windows with zero actuals in relative metrics, disclose count.
- No metric may be computed on in-sample fitted data.

### 4.6 ML adoption rule (PROPOSED default)

LightGBM is optional (`Phase 4`), trained offline in a Python CLI under `services/forecast/` (no public FastAPI), executed by a batch runner, with results imported into the NestJS-governed storage. It is accepted only if:

1. The series has ≥ 90 continuous days of usable demand history and 4 complete 7-day backtest windows; and
2. For the pooled 4-window evaluation, relative WAPE improvement vs the best deterministic baseline is **≥ 10%**; and
3. The improvement is consistent: proposed guard **at least 3 of 4 windows show improvement** and no window degrades catastrophically (exact guard to confirm; e.g. relative WAPE degradation > 10% in any window blocks adoption for that series).

If not met, the series falls back to deterministic baseline with `fallbackReason = 'ML_NOT_ELIGIBLE' | 'ML_UNDERPERFORMED' | 'ML_ERROR'`. No global model is used to override per-series status. The exact rule is an open decision in [11](11-open-decisions.md).

Additional ML guardrails:

- No LightGBM features derived from future data, customer identity, free-text notes or unauthorized data.
- Feature list kept small and documented (lags, rolling means, day-of-week, product/warehouse IDs encoded or grouped, open order signals only if proven available before origin).
- Model artifact version and Python dependency lock recorded; no network access during training/inference; reproducible offline.
- If Python runtime/env is unavailable, baseline-only operation must still work.
- If a single series is intermittent/sparse (many zero days), a deterministic baseline or `NEEDS_DATA` may be safer; use an explicit sparse-demand rule (open decision; for example nonzero-demand days below a threshold → baseline-only or `NEEDS_DATA`).

### 4.7 Forecast runtime architecture (PROPOSED)

- **Implemented foundation (read-only, no Python):** `forecasts/` module currently exposes only `GET /api/v1/forecasts/readiness` with tenant-scoped SQL measurement diagnostics; pure baseline/backtest helpers are unit-tested but not wired to numeric output because demand policy is unapproved. No forecast-run tables, writes or scheduler exist.
- **Phase 1 (no Python, remaining):** a user-triggered or externally scheduled batch job writes proposed `ForecastRun` + `ForecastPoint` rows using an approved demand definition. No scheduler exists today; scheduling mechanism is an open decision (external Task Scheduler/cron vs NestJS scheduler). A synchronous read-only "preview" endpoint could compute on demand only for bounded scope (for example one series) without writing; full-org runs are stored.
- **Phase 4 (optional):** NestJS orchestrates a local CLI process (`services/forecast/`) reading a local export file or internal queue (no public API), then validates and imports outputs; failure falls back to baseline.
- **Writer role:** `stockflow_runtime` remains read-only on tables; a narrowly scoped `stockflow_forecast_writer` (PROPOSED) gets only the grants needed for forecast run/result tables (and no access to core ERP tables beyond SELECT if it reads directly). See [07](07-database-and-api-design.md).
- **Idempotency:** if runs are triggered by an endpoint, require `Idempotency-Key`; internal batch uses a unique `(organizationId, runKey)` or equivalent to prevent duplicate active runs.

---

## 5. Stock risk indicators

Each indicator returns: `ruleId`, `ruleVersion`, `organizationId`, `productId`, `warehouseId` (when applicable), `severity`, `observedValue`, `threshold`, `inputs` (quantities/timestamps), `formula`, `computedAt`, `evidenceRefs`. Current stock formula reuses verified definition:

`availableQuantity = onHandQuantity − reservedQuantity − quarantinedQuantity` (`StockBalance`; existing `ReportsService.lowStock`).

| Indicator | Source fields | Proposed rule/formula | Business meaning | Required data / limitations | KPI |
|---|---|---|---|---|---|
| Stock shortage | `Product.minStockLevel`, `StockBalance` sums by product (optionally warehouse) | `available < minStockLevel` (extends existing low-stock report); proposed shortage coverage `available / avgDailyDemand7` when avg > 0; if no demand history → `UNKNOWN` | Not enough free stock vs configured minimum | Requires `minStockLevel` set; no min level → cannot evaluate; aggregate across locations | Share of active products below min; traceability % |
| Stockout risk (forward) | `availableQuantity`, forecast or deterministic baseline demand | `projectedAvailable_d = available − Σ forecast_{1..d}`; shortage when `< minStockLevel` (or `< 0` for stockout) | Expected stock breach within horizon | Requires valid forecast status `OK`/`BASELINE_FALLBACK`/`NO_OBSERVED_DEMAND`; `NEEDS_DATA` yields no forward claim | Precision of alerts in pilot |
| Overstock | `Product.maxStockLevel`, `StockBalance.onHandQuantity`, optional demand | `onHand > maxStockLevel` (when max set); proposed days-of-supply = `onHand / avgDailyDemand7` > configurable threshold (default propose 60 days, configurable; open decision) | Excess capital tied in stock | Max level usually null; days-of-supply needs valid demand and ignores seasonality | Overstock count/value; false-positive dismissals |
| Slow-moving | `StockMovement` (`movementType`, product, source/destination warehouse, `occurredAt`), `StockBalance.onHandQuantity` | On-hand > 0 and no outbound stock movement in last N days; proposed N = 60 (configurable, open decision). Outbound evidence: posted shipment lines (`SalesShipment.status = POSTED`) and/or movement types representing outbound (for example `ISSUE`, `TRANSFER_OUT`, `PRODUCTION_CONSUMPTION`, `SCRAP`, `SUPPLIER_RETURN` — confirm exact list) | Capital tied in items not leaving stock | Movement semantics must be agreed; transfers between warehouses are not true consumption; no historical balance snapshots | Slow-moving SKU count/value trend |
| Dead stock | Same as slow-moving + longer window | On-hand > 0 and no outbound movement in last N days; proposed N = 180 (configurable) | No recent demand/usage; candidate for write-off/review | Same limitations; new products may be falsely flagged → exclude/flag products created within window | Dead-stock value; false-positive rate |
| Expiring lots | `ProductLot.expiresAt`, `StockBalance.onHandQuantity` by lot, `OrganizationSettings.timezone` | `expiresAt <= today + N days` (extends `GET /api/v1/reports/expiring-lots`; existing report selects lots but does not require positive stock — proposed risk query adds remaining stock > 0) | Perishable stock at risk | Requires lot tracking and `expiresAt` populated; DB `CURRENT_DATE` vs org timezone must be aligned; expired lots may still sit in stock | Expiring quantity/value in window; % lots with expiry |
| Repeated shortages | `SalesOrderLine`/`SalesShipmentLine` history, `StockMovement`/`StockReservation`, current `minStockLevel` | Proposed: count of distinct days/periods in window where available < min or unfulfilled demand/backorder signal exists; alert when count ≥ threshold. Historical available stock must be reconstructed or approximated; no stock snapshot table exists | Recurring availability problems | Reconstruction from movements can be expensive/approximate; cancelled/unshipped orders complicate; mark evidence confidence | Repeat-shortage SKUs; recurrence rate |
| Abnormal stock variation | `StockMovement` (`quantity`, `movementType`, timestamps) and `StockBalance` deltas | Compare period net movement quantity to rolling baseline (mean/median or fixed % threshold, configurable); for example `|netΔ| > max(absoluteMin, k × trailing median)` or change > X% (default proposed; exact rule open) | Detect unusually large/adjusted stock changes | Seasonality/promotions cause false positives; no stock snapshots; use signed movements carefully (transfers net out) | Anomaly precision; dismissal rate |

**Notes:**

- Existing `GET /api/v1/reports/expiring-lots` uses `CURRENT_DATE` and does not join `StockBalance`; a new risk query should reuse its semantics but add stock-positive filtering and timezone discipline.
- `StockBalance` has non-negative CHECK constraints (`onHandQuantity >= 0`, `reservedQuantity >= 0`, `quarantinedQuantity >= 0`, `reserved + quarantined <= onHand` — VERIFIED in migration), so "negative stock" should not occur in valid balances; negative-stock anomaly rules check for ledger/balance inconsistency or data corruption rather than normal operations.
- Do not invent thresholds; all defaults above are **PROPOSED** and listed in [11](11-open-decisions.md).

---

## 6. Reorder recommendations (suggestions only)

**Proposed formula (default, owner approval required):**

- `observedLeadTimeDays` per supplier/product = median (or mean after outlier review) of `GoodsReceipt.postedAt − PurchaseOrder.approvedAt` (fallback `submittedAt`/`createdAt` if approvedAt missing) for posted receipts linked to eligible POs in the last 180 days; use per product/supplier when at least 3 observations exist, else supplier-level if ≥ 3, else fallback configured default or `UNKNOWN` (do not invent).
- `openPoQuantity` = Σ over non-cancelled POs with status in `APPROVED`, `PARTIALLY_RECEIVED` of `max(0, orderedQuantity − receivedQuantity − returnedQuantity)` per product/destination warehouse (verify `returnedQuantity` semantics in implementation).
- `committedDemand` = optional open `SalesOrderLine` quantity not yet shipped for eligible statuses (if used, document; avoid double counting with forecast).
- `expectedDemandLeadTime` = sum of daily forecast for lead-time horizon; if forecast status is not numeric (`NEEDS_DATA`) → do not fabricate demand; mark suggestion `BLOCKED`/`NEEDS_DATA` or use explicit min/max stock rule only.
- `reorderPoint` = `expectedDemandLeadTime + safetyStock`; `safetyStock` is not a field today — proposed default: `0` unless `Product.minStockLevel` is used as a floor; any safety-stock configuration is a future decision.
- `suggestedQty` = `max(0, expectedDemandOverLeadTimePlusReviewPeriod + safetyStock − availableQuantity − openPoQuantity)`, respecting `minStockLevel`/`maxStockLevel` bounds when present.
- Warehouse scope: product × destination warehouse. Supplier scope: use preferred/existing supplier from PO history if determinable; otherwise show product-level suggestion without inventing a supplier.

Output includes all inputs, formula, lead-time observation count, data timestamps and a deep link to existing procurement UI (no automatic PO creation). `POST` endpoints that would create draft POs are explicitly out of scope for this suite unless separately approved.

KPIs: 100% suggestions show formula/evidence; 0 auto-created POs; review acceptance/dismissal tracked in a proposed feedback table (Phase 1 optional) with precision target set after pilot.

---

## 7. Operational anomaly rules

All anomaly rules are deterministic and return evidence. Proposed rules and sources:

| Rule | Source fields | Proposed detection | Limitations / notes |
|---|---|---|---|
| Negative stock / balance inconsistency | `StockBalance` CHECK constraints, `StockMovement` ledger | Flag `onHandQuantity < 0` or `reserved + quarantined > onHandQuantity`; also ledger-vs-balance reconciliation mismatch if available via existing `GET /api/v1/inventory/reconciliation` | CHECK constraints normally prevent negative balances; any hit is data corruption/inconsistency. Reuse existing reconciliation logic where possible |
| Unusual stock movement | `StockMovement` (`movementType`, `quantity`, product, source/destination warehouse, `occurredAt`) | Compare a movement's quantity against robust trailing baseline for same product/warehouse/type (for example median and MAD or fixed multiple threshold; configurable; no hard-coded claim) | New products/low volume cause false positives; transfers/production need context; surface evidence and allow dismissal |
| Abnormal cost variation | `ProductCost.averageCost`, `StockMovementCost.unitCost/totalCost`, `StockMovement.movementType/occurredAt` | Compare current `averageCost` to prior receipt unit costs (or rolling average of movement unit costs) exceeding configurable threshold; flag large jumps | `ProductCost` has no history snapshot; `StockMovementCost` is append-only per movement (VERIFIED). Only historical movement costs can provide trend; state window/observations |
| Over-receipt | `PurchaseOrderLine.orderedQuantity`, `receivedQuantity`, `overReceiptTolerance`; posted `GoodsReceiptLine.receivedQuantity` | Flag cumulative posted received quantity exceeding `orderedQuantity + overReceiptTolerance` (or negative remaining outside tolerance), excluding reversed receipts | Accounting for reversals/returns (`returnedQuantity`) must be confirmed; use existing SQL guard semantics where possible |
| Transfer discrepancy | `TransferDiscrepancy` (`status` OPEN/APPROVED, `quantity`, `resolvedQuantity`, `transferGroupId`) and existing `/reports/transfer-discrepancies` | Flag open/approved discrepancies with remaining `quantity − resolvedQuantity > 0`, aged beyond threshold | Existing report already exposes remaining quantity; anomaly layer adds aging/severity |
| Blocked/expired reservations | `StockReservation` (`status = ACTIVE`, `quantity`, `quantityConsumed`, `expiresAt`) | Flag active reservations with `quantity − quantityConsumed > 0` past `expiresAt` or older than threshold | No "blocked" status exists; "blocked" = stale/expired active reservation holding stock. Do not confuse with workflow status |
| Repeated adjustments | `StockAdjustment` (`status`, `reasonCode`, `quantityDelta`, product/warehouse, timestamps) and `StockMovement` (`ADJUSTMENT`) | Count posted adjustments per product/warehouse/window exceeding threshold (count and/or absolute quantity) | Legitimate cycle counts may trigger; require dismissal/acknowledgement |

Anomaly outputs include `ruleId`, severity, evidence row IDs/timestamps, observed vs threshold and formula. Precision/false-positive rate are measured after human review; no target precision is claimed before pilot data.

---

## 8. Data quality, alerts and traceability

### 8.1 Data quality rules (PROPOSED)

| Rule | Source fields | Output |
|---|---|---|
| Missing/incomplete product data | `Product.sku`, `name`, `baseUnitId`, `productType`, `status`, `minStockLevel`, `maxStockLevel` | Missing SKU/base unit/category/min-max warnings |
| Invalid warehouse/location | `Warehouse.status`, `StorageLocation.status`, `StockBalance` FKs | Inactive warehouse/location references or orphan checks |
| Unit consistency | `SalesOrderLine.baseUnitId`, `SalesShipmentLine` via order line, `StockMovement.baseUnitId`, `Product.baseUnitId` | Lines whose base unit differs from product base unit or mixed units |
| Missing supplier info | `Supplier` fields (taxId, currencyCode, paymentTerms, contact), `PurchaseOrderLine.unitPrice/currencyCode` | Incomplete supplier financial data; missing PO price/currency |
| Insufficient history | Demand extraction coverage | Series count/status `NEEDS_DATA`/`NO_OBSERVED_DEMAND` with reasons |
| Missing lead time | PO/GRN timestamp coverage | Supplier/products with < N observations; never treated as zero |
| Inconsistent stock records | `StockBalance` constraints, ledger reconciliation | Counts/mismatches with evidence |

Each issue has severity, entity reference, explanation and suggested remediation; no implicit data mutation.

### 8.2 Smart alerts (PROPOSED)

- Alert rules are per-organization (configurable thresholds, enabled/disabled, severity, target permission or role).
- Alert types: stock shortage, expiring lots, reorder recommendation, unusual movement, invoice discrepancy, repeated supplier delay.
- **Permission-aware:** an alert rendered in API/UI must be filtered by the caller's permissions and org; notifications must not include fields the recipient cannot read.
- Delivery channels: in-app alert feed/list is the safe first channel (no notification infrastructure exists today; email/push delivery is `MISSING`/deferred). If later added, reuse existing auth/org settings patterns and document queue/scheduler choice.
- Each alert has deterministic rule ID, evidence, status (`OPEN`/`ACKNOWLEDGED`/`DISMISSED`/`RESOLVED` proposed), dismissal reason, and audit trail.
- KPIs: actionable rate, false-positive/dismissal rate, age, delivery success once a delivery channel exists.

### 8.3 Traceability chain

Verified links today:

`Product` → `ProductLot`/`ProductSerial` → `StockMovement` (source/destination warehouse/location/lot) → documents via `businessReferenceType/Id` and FK links (`GoodsReceiptLine`, `SalesShipmentLine`, `CustomerReturnLine`, `SupplierReturnLine`, `ProductionOrderComponent`, etc.) → `DeliveryShipment`/`ShipmentEvent` where transport applies.

Existing endpoints (VERIFIED): `GET /api/v1/inventory/lots/:lotId/genealogy`, `GET /api/v1/inventory/serials/:serialId/genealogy`, `GET /api/v1/inventory/traceability/:documentType/:documentId` under `inventory.read`.

Proposed chain: `Product → Lot/Serial → QR (proposed) → Warehouse/StorageLocation → Movement → Receipt/Shipment/Transfer/Production → Invoice (proposed)`.

Missing/unknown links (explicit):

- **Invoice ↔ receipt/PO** — no invoice tables today; link only after Phase 3 is implemented.
- **QR ↔ entity** — payload spec is proposed; no QR records today.
- **Warehouse transfer discrepancy resolution** links exist through `TransferDiscrepancy.transferGroupId` and movement/discrepancy refs; verify completeness per document type.
- Unified UI is `MISSING`; reuse existing authorization and avoid exposing out-of-scope entities.

---

## 9. Explainability contract

Every intelligence API response (proposed) should include:

- `ruleId`/`model`/`baselineMethod` and version;
- `computedAt` and `sourceDataAsOf`;
- input window/timezone and filters applied;
- source row references or aggregate evidence sufficient to reproduce (IDs or counts, never secrets);
- status and `fallbackReason`;
- org scope from token (never from body/query/QR);
- for demo rows: `isDemo`/`dataSource` labels.

---

## 10. Demo/evaluation data isolation (PROPOSED)

- Never seed synthetic orders, receipts, movements or invoices into core ERP tables.
- Use dedicated proposed tables (for example prefixed `DemoForecastSeries`/`DemoDemandPoint`) or a separate local test dataset, always with `isDemo=true`, `dataSource='DEMO_SYNTHETIC_V1'`, `demoRunId`.
- API results from demo datasets are served only under explicit demo endpoints/flags and carry metadata; UI shows a persistent **DEMO** banner/badge and excludes demo rows from real KPIs by default.
- Deletion by `demoRunId` must remove only demo rows.
- If isolation cannot be guaranteed in the chosen persistence, demo mode is `BLOCKED` and synthetic data stays outside the ERP database (e.g. test fixtures only).

---

## 11. Scheduling and failure behaviour

- Repository has **no queue/cron framework** (VERIFIED; only `SessionRevocationCleanupService` uses `setInterval`).
- Phase 1 may start with a manually triggered run endpoint or an external local scheduler invoking a CLI/script; choice is an open decision.
- Batch failures must be atomic per run or resumable with explicit status; no partial "official" forecast run visible as complete.
- Timeouts: bounded query time and batch duration; large orgs need pagination/keyset extraction and per-series processing.
- If ML/OCR/Ollama is unavailable, deterministic baseline/fallback works independently. Forecast never depends on Ollama.

---

## 12. Open design decisions affecting this document

Tracked in [11-open-decisions.md](11-open-decisions.md):

1. Demand definition and treatment of returns/cancellations/partial shipments.
2. Minimum viable history (28 days proposed) vs ML eligibility (90 days + 4 windows) and zero-demand handling.
3. Exact ML adoption guard (≥10% pooled WAPE improvement + window consistency).
4. Sparse/intermittent demand policy.
5. Safety-stock / review-period assumptions; reorder formula ownership.
6. Risk thresholds (slow-moving 60d, dead 180d, days-of-supply 60d, variation thresholds).
7. Scheduler and forecast writer DB role.
8. Alert channels and retention.
9. Demo data persistence design.
