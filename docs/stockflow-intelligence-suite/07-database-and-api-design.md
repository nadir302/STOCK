# 07 — Database and API Design

**Status:** ALL new tables, enums, endpoints, DTOs, permissions and SQL functions in this document are **PROPOSED** unless explicitly marked `VERIFIED` (existing). Nothing here was migrated or implemented.
**Purpose:** specify additive database/API contracts that fit the verified StockFlow 360 architecture without weakening tenant isolation, RBAC, idempotency, audit or the read-only runtime role.
**Companion documents:** [Repository audit](01-repository-audit.md) · [AI intelligence](03-ai-intelligence-architecture.md) · [QR](04-qr-stock-management.md) · [Invoice](05-invoice-intelligence.md) · [Assistant](06-ai-assistant.md) · [Roadmap](10-implementation-roadmap.md)

---

## 1. Verified patterns to follow (do not reinvent)

| Concern | Verified existing pattern | Evidence |
|---|---|---|
| IDs | UUID primary keys, `@default(dbgenerated("gen_random_uuid()"))` / `gen_random_uuid()` | `apps/api/prisma/schema.prisma` |
| Tenant isolation | Every business table has `organizationId UUID NOT NULL`; composite FKs use `(organizationId, id)` / `@@unique([organizationId, id])`; queries filter `user.organizationId::uuid` | schema + `apps/api/src/reports/reports.service.ts` |
| Constraints | `NUMERIC(18,6)` for quantities/prices; `TIMESTAMPTZ(6)` timestamps; `CREATE TABLE IF NOT EXISTS` and guarded DDL in additive migrations | migrations e.g. `20261221220000_i_weighted_average_costing` |
| API surface | Global prefix `api/v1`; existing modules use `GET`/`POST` (no PATCH/PUT/DELETE in current OpenAPI operations); controller-level `@UseGuards(AuthGuard, PermissionsGuard)` + `@Permissions('...')`; strict write DTO pipes | `apps/api/src/configure-app.ts`, controllers, `docs/api/openapi.json` |
| Errors/validation | Global `ValidationPipe`, `GlobalExceptionFilter`, strict `new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })` on write handlers, bounded query params | `configure-app.ts`, `supply-chain.controller.ts`, `reports.service.ts` |
| Idempotency | Frontend auto `Idempotency-Key` on mutations; middleware rejects key in body; SQL functions use `inventory_idempotency_claim` / `inventory_idempotency_complete`; `IdempotencyRecord` PK `(organizationId, operation, idempotencyKey)` | `apps/web/src/lib/api.ts`, `apps/api/src/common/*`, migrations |
| Audit | `AuditLog` (org, actor, action, targetType/targetId, outcome, requestId, metadata JSONB) written via `append_inventory_audit` pattern inside SQL functions | schema, migrations e.g. `20261221210000_g_tenant_org_admin` |
| DB roles | App connects as `stockflow_runtime` (asserted non-superuser, NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS); read via `GRANT SELECT`; writes through reviewed `SECURITY DEFINER` functions with `GRANT EXECUTE` | `apps/api/src/configure-app.ts`, `apps/api/scripts/bootstrap-db-roles.mjs`, migrations |
| Read-only query/report style | Parameterized `Prisma.sql`/`$queryRaw`, org filter, limit clamped to bounded max, `reports.read` permission | `apps/api/src/reports/reports.controller.ts`, `reports.service.ts` |
| OpenAPI generation | Existing generator script `apps/api/scripts/generate-openapi.mjs` and contract `docs/api/openapi.json`; new controllers/DTOs must be included and contract-checked | `apps/api/package.json` scripts, `apps/api/test/openapi-contract.integration-spec.ts` |
| Costing tables | `ProductCost` and `StockMovementCost` exist only in SQL migrations (no Prisma models); `StockMovementCost` is append-only via trigger | migration `20261221223000_i_production_consumption_costing` |
| Frontend | React 19, React Router 7, TanStack Query 5, `api` wrapper (auto Idempotency-Key, 401 clear, `ApiError`), CSS design system; no chart/QR/AI libraries | `apps/web/package.json`, `apps/web/src/lib/api.ts`, `styles/` |
| Background work | No queue/cron framework exists; only `setInterval` in `SessionRevocationCleanupService` | `apps/api/src/auth/session-revocation-cleanup.service.ts`, `package.json` |

---

## 2. Proposed database tables (PROPOSED)

**Current state (verified 2026-12-28):** none of the proposed tables below exist and no migration was created in the policy-neutral readiness pass; the implemented readiness endpoint queries existing sales-order/product/warehouse/settings tables read-only. All new tables below require a **new additive migration** (or one migration per phase) and must never edit historical migrations (24 verified historical migrations). Naming follows existing PascalCase Prisma model/table style. Unless stated otherwise: `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `organizationId UUID NOT NULL REFERENCES "Organization"("id") ON DELETE RESTRICT`, timestamps `createdAt`/`updatedAt TIMESTAMPTZ(6)`, and `@@unique([organizationId, id])` for composite references.

### 2.1 Forecast tables (Phase 1; optional ML in Phase 4)

| Table (PROPOSED) | Purpose and key fields | Constraints / indexes | Reuse assessment |
|---|---|---|---|
| `ForecastRun` | One batch/run: `id`, `organizationId`, `runKey` (idempotency/run reference), `definitionVersion`, `horizonDays` (7), `originDate` (DATE), `timezone`, `status` (`PENDING`/`RUNNING`/`COMPLETED`/`FAILED`/`PARTIAL`), `trigger` (`MANUAL`/`SCHEDULED`/`API`), `startedAt`, `completedAt`, `createdByUserId` nullable (system runs), `parameters JSONB`, `summary JSONB`, `errorCode`, `errorMessage` (sanitized), `isDemo BOOLEAN DEFAULT false`, `dataSource TEXT DEFAULT 'ERP'`, timestamps | `UNIQUE (organizationId, runKey)`; indexes `(organizationId, status, createdAt DESC)`, `(organizationId, originDate DESC)` | No existing run/result table exists; `AuditLog` is event history, not queryable forecast state |
| `ForecastPoint` | Output per series/day: `id`, `organizationId`, `runId`, `productId`, `warehouseId`, `forecastDate` (DATE), `horizonDay` (1..7), `forecastQuantity NUMERIC(18,6)`, `status` (`OK`/`BASELINE_FALLBACK`/`NEEDS_DATA`/`NO_OBSERVED_DEMAND`), `method` (`MA7`/`SEASONAL_NAIVE_7`/`LIGHTGBM_V1`), `fallbackReason`, `dataCoverage JSONB`, `explanation JSONB`, `isDemo`, `dataSource`, `createdAt` | `UNIQUE (organizationId, runId, productId, warehouseId, forecastDate)`; FK `(organizationId, runId)` → `ForecastRun`; FKs `(organizationId, productId)` → `Product`, `(organizationId, warehouseId)` → `Warehouse`; indexes `(organizationId, productId, warehouseId, forecastDate)`, `(organizationId, runId, forecastDate)`; `CHECK (horizonDay BETWEEN 1 AND 7)`, `CHECK (forecastQuantity >= 0)` | Reuses `Product`/`Warehouse` identifiers; no existing forecast storage |
| `ForecastEvaluation` | Backtest metrics per run/model/series/window: `id`, `organizationId`, `runId` (nullable for standalone backtest), `model` (`MA7`/`SEASONAL_NAIVE_7`/`LIGHTGBM_V1`), `windowNo` (1..4), `productId`, `warehouseId`, `originDate`, `windowStart`, `windowEnd`, `wape NUMERIC(18,6) NULL`, `mae NUMERIC(18,6)`, `bias NUMERIC(18,6) NULL`, `actualSum NUMERIC(18,6)`, `forecastSum NUMERIC(18,6)`, `sampleDays INT`, `metrics JSONB`, `createdAt` | `UNIQUE (organizationId, runId, model, windowNo, productId, warehouseId)`; indexes `(organizationId, runId, model)`, `(organizationId, productId, warehouseId, originDate)`; nullable WAPE/bias for zero-actual windows | New; no historical forecast/backtest data exists |
| `ForecastEvaluationPoint` | Daily evidence: `id`, `organizationId`, `evaluationId`, `forecastDate`, `actualQuantity NUMERIC(18,6)`, `forecastQuantity NUMERIC(18,6)` | `UNIQUE (organizationId, evaluationId, forecastDate)`; FK `(organizationId, evaluationId)` → `ForecastEvaluation`; `CHECK (actualQuantity >= 0 AND forecastQuantity >= 0)` | New; supports reproducibility and no-leakage audits |

Note: No table is proposed for stock risk/reorder outputs in Phase 1 — compute them read-only on request from existing + forecast tables (avoid stale duplicated state). If acceptance feedback tracking is later approved, add optional `ReorderFeedback`/`RiskDismissal` tables in a later additive migration; not required for the initial blueprint.

### 2.2 Invoice tables (Phase 3)

All are new; no invoice model exists (`MISSING`). `SupplierInvoice` is a real business record (not demo). Demo invoices must not be seeded here.

| Table (PROPOSED) | Purpose and key fields | Constraints / indexes |
|---|---|---|
| `SupplierInvoice` | Header + file metadata + workflow state: `id`, `organizationId`, `supplierId` nullable FK (in case supplier unresolved at extraction), `supplierNameExtracted`, `invoiceNumber` nullable (extracted), `normalizedInvoiceNumber` nullable, `invoiceDate DATE`, `dueDate DATE`, `currencyCode CHAR(3)`, `subtotal NUMERIC(18,6)`, `taxTotal NUMERIC(18,6)`, `total NUMERIC(18,6)`, `status` enum `InvoiceStatus` (`DRAFT`/`EXTRACTION_PENDING`/`NEEDS_REVIEW`/`VALIDATED`/`REJECTED`), `extractionStatus`, `fileStorageKey`, `originalFilename`, `fileSha256 CHAR(64)`, `mimeType`, `fileSizeBytes BIGINT`, `pageCount INT`, `uploadedByUserId`, `validatedByUserId`, `validatedAt`, `rejectionReason`, `purchaseOrderId` nullable (reviewer-selected PO), timestamps | `UNIQUE (organizationId, id)`; FKs `(organizationId, supplierId)` → `Supplier` (`ON DELETE RESTRICT`), `(organizationId, purchaseOrderId)` → `PurchaseOrder`; indexes `(organizationId, status)`, `(organizationId, supplierId, normalizedInvoiceNumber)`, `(organizationId, fileSha256)`, `(organizationId, invoiceDate)`; `CHECK (total >= 0)` etc. **Do not** put unique constraint on `fileSha256` or `(supplierId, normalizedInvoiceNumber)` because duplicates must be stored and flagged for review; application/service detects duplicates |
| `SupplierInvoiceLine` | Extracted/corrected line: `id`, `organizationId`, `invoiceId`, `lineNo`, `productId` nullable FK (match to existing product), `extractedProductReference`, `description`, `quantity NUMERIC(18,6)`, `unitText`, `baseUnitId` nullable, `unitPrice NUMERIC(18,6)`, `discountAmount NUMERIC(18,6)`, `taxRate NUMERIC(9,4)`, `taxAmount NUMERIC(18,6)`, `lineTotal NUMERIC(18,6)`, `matchStatus`/`matchNotes`, timestamps | `UNIQUE (organizationId, invoiceId, lineNo)`; FK `(organizationId, invoiceId)` → `SupplierInvoice` `ON DELETE CASCADE` (child data); index `(organizationId, productId)`; check non-negative quantities except explicit credit handling (out of scope or flag) |
| `InvoiceExtraction` | One extraction attempt/evidence: `id`, `organizationId`, `invoiceId`, `attemptNo`, `status` (`RUNNING`/`SUCCEEDED`/`PARTIAL`/`FAILED`), `extractorVersion`, `ocrEngine`, `ollamaModel` nullable, `extractedData JSONB`, `fieldEvidence JSONB`, `warnings JSONB`, `errorCode`, `startedAt`, `completedAt`, `createdAt` | `UNIQUE (organizationId, invoiceId, attemptNo)`; FK to `SupplierInvoice`; index `(organizationId, invoiceId, createdAt)`; do not store raw full text in logs/audit; if raw text storage is needed, decide retention/encryption (open decision) |
| `InvoiceMatchRun` | Matching attempt metadata: `id`, `organizationId`, `invoiceId`, `purchaseOrderId` nullable, `rulesVersion`, `createdByUserId` nullable, `createdAt`, `summary JSONB` | FK invoice/PO; index `(organizationId, invoiceId, createdAt)` |
| `InvoiceMatchFinding` | Finding: `id`, `organizationId`, `invoiceId`, `matchRunId`, `severity` (`INFO`/`WARNING`/`BLOCKER`), `code` (e.g. `OVER_INVOICING`), `message`, `expectedValue TEXT`, `observedValue TEXT`, `tolerance TEXT`, `evidence JSONB`, `createdAt` | FK invoice/matchRun; indexes `(organizationId, invoiceId, severity)`, `(organizationId, code)` |

Enums proposed: `InvoiceStatus`, `InvoiceExtractionStatus`, `InvoiceFindingSeverity`. File bytes live outside PostgreSQL (local storage) or in a separately reviewed design; storage path/key columns only. Any separate file table is unnecessary unless multiple files per invoice are required later.

### 2.3 Alerting tables (Phase 6; may be introduced earlier for stock alerts)

| Table (PROPOSED) | Purpose and key fields | Constraints / indexes |
|---|---|---|
| `AlertRule` | Per-org rule config: `id`, `organizationId`, `code` (allow-listed rule type, e.g. `STOCK_SHORTAGE`), `name`, `enabled BOOLEAN`, `severity`, `thresholds JSONB`, `requiredPermission TEXT` nullable (extra permission filter), `createdByUserId`, `updatedByUserId`, timestamps | `UNIQUE (organizationId, id)`; index `(organizationId, enabled)`; optional unique `(organizationId, code)` if one rule per type is chosen (open decision); validation of threshold schema in service |
| `Alert` | Instance: `id`, `organizationId`, `ruleId` nullable, `type`, `severity`, `status` (`OPEN`/`ACKNOWLEDGED`/`DISMISSED`/`RESOLVED`), `entityType`, `entityId`, `title`, `message`, `evidence JSONB`, `dedupeKey`, `firstSeenAt`, `lastSeenAt`, `acknowledgedByUserId`, `acknowledgedAt`, `dismissedByUserId`, `dismissedAt`, `dismissReason`, `resolvedAt`, timestamps | FK rule (nullable `ON DELETE SET NULL`? preserve history; use restrict/no delete of rules with alerts), indexes `(organizationId, status, severity, lastSeenAt DESC)`, `(organizationId, entityType, entityId)`; optional partial unique `(organizationId, ruleId, dedupeKey) WHERE status IN ('OPEN','ACKNOWLEDGED')` to prevent spam (PostgreSQL partial index; verify with migration tooling) |

Alerts are filtered by permission at query time and never embed data fields the caller cannot read. Dismissal/ack actions are audited.

### 2.4 Assistant tables (optional, only if persistence approved)

| Table (PROPOSED, optional) | Purpose and key fields | Notes |
|---|---|---|
| `AssistantConversation` | `id`, `organizationId`, `userId`, `title`, `createdAt`, `updatedAt` | Scoped to a single user in the org; no cross-user sharing unless designed later |
| `AssistantMessage` | `id`, `organizationId`, `conversationId`, `role` (`USER`/`ASSISTANT`/`TOOL`), `content TEXT`, `sources JSONB`, `modelName`, `modelDigest`, `createdAt` | Size-bounded; retention/deletion policy required; avoid storing secrets; raw tool results only if needed |

First increment recommendation: **stateless chat** (no conversation tables); audit only via `AuditLog` (tool calls/responses metadata). Persistence requires separate approval (open decision). Tool audit uses existing `AuditLog` (or an additive bounded audit table if `AuditLog` volume/retention requires separation); do not log full sensitive prompt/result content by default.

### 2.5 QR and scan tables

No new business table is required for the basic QR flow:

- Labels are generated on demand from verified entity IDs; no label registry table required.
- Scan resolution is read-only and queries existing tables. Audit can use existing `AuditLog` (`scan.resolve.*`) with bounded metadata; if high-volume telemetry is needed, add a bounded/retained `ScanEvent` table only after a retention decision (optional `PROPOSED`, not in initial schema).
- Demo labels are not generated from core tables; demo mode must use separate dataset/table design (see §7).

### 2.6 Demo data storage policy (mandatory)

- Safest strategy: **never store synthetic demo business records in core ERP tables** (`SalesOrder`, `SalesOrderLine`, `StockMovement`, `StockBalance`, `GoodsReceipt`, `SupplierInvoice`, etc.).
- For forecast demos/evaluation, use either synthetic fixtures outside the ERP database (tests) or a separate schema/table set dedicated to demo data, carrying `isDemo=true`, `dataSource='DEMO_SYNTHETIC_V1'` and `demoRunId`, with no joins into real reports/KPIs; APIs expose demo endpoints/metadata explicitly and UI displays a persistent DEMO badge.
- Proposed analysis tables include `isDemo`/`dataSource` as defense-in-depth; production defaults are `false`/`'ERP'`. Real KPIs must filter them out if any demo row ever exists.
- If an in-app demo UI cannot guarantee isolation with the chosen storage, mark demo mode `BLOCKED` and keep synthetic data in test fixtures only.

### 2.7 Per-table retention, audit, permissions, grants and security (PROPOSED)

All retention periods below are **PROPOSED** and remain subject to the owner decisions in [11-open-decisions.md](11-open-decisions.md) (notably D-09, D-12, D-15, D-19, D-22). No automatic purge job is introduced in the initial phases. `stockflow_runtime` receives `SELECT` only where a read API needs it; writes occur through reviewed `SECURITY DEFINER` functions granted `EXECUTE` (or the approved narrow writer role in §6.2), never through widened table grants.

| Table (PROPOSED) | Retention | Audit requirement | Permission | SQL grants | Security / tenant controls |
|---|---|---|---|---|---|
| `ForecastRun` | Keep while historical runs are useful for traceability/backtests; no automatic purge until retention approved; demo runs removable by `demoRunId` | Run trigger/start/complete/failure and fallback decisions recorded in run metadata; mutations audited via existing `AuditLog` pattern | `forecasts.run` to trigger; `reports.read` (or approved `forecasts.read`) to read | `SELECT` to `stockflow_runtime`; writes via forecast SQL functions / approved writer, `EXECUTE` only | Every row has `organizationId`; org from token only; bounded pagination; `isDemo`/`dataSource` metadata; sanitized error fields |
| `ForecastPoint` | Same as owning `ForecastRun`; removed when a demo run is removed | Stored `method`, `status`, `fallbackReason`, `dataCoverage`, `explanation`, run/definition version and timestamp provide per-output evidence | Read via forecast read permission; no direct client write | `SELECT` to `stockflow_runtime`; batch writes via SQL function / approved writer | Composite FK to org-scoped run/product/warehouse; one row per series/day; non-negative quantity check; excluded from real KPIs when `isDemo=true` |
| `ForecastEvaluation` | Same as `ForecastRun` (or approved standalone-backtest retention) | Stores model, window number/origin/window dates, metrics and sample counts for reproducible comparison | Read via forecast read permission; no direct client write | `SELECT` to `stockflow_runtime`; writes via backtest SQL function / approved writer | Org-scoped composite FKs; nullable `wape`/`bias` for zero-actual windows; no cross-org series joins |
| `ForecastEvaluationPoint` | Same as owning `ForecastEvaluation` | Daily actual vs forecast evidence for no-leakage/reproducibility audits | Read via forecast read permission; no direct client write | `SELECT` to `stockflow_runtime`; writes via evaluator SQL function / approved writer | Composite FK to org-scoped evaluation; non-negative quantity checks; bounded read size |
| `SupplierInvoice` | Retention/deletion/archival policy pending D-15 (Finance/legal/privacy approval); no purge until approved | Upload, extraction state changes, validation/rejection, corrections and overrides audited with actor/org/request ID; no raw sensitive content in audit | `invoices.read` list/view; `invoices.manage` upload/edit/retry; `invoices.validate` validate/reject | `SELECT` to `stockflow_runtime`; writes via invoice SQL functions; file bytes in restricted local storage | Org scope on every row; composite FKs to `Supplier`/`PurchaseOrder`; duplicate invoices stored and flagged, never unique-rejected; strict file-type/size validation; no posting/payment/stock writes |
| `SupplierInvoiceLine` | Follows owning `SupplierInvoice`; cascade on invoice purge only after approved retention process | Corrections stored with before/after values/actor in audit; extracted vs corrected values retained for evidence | Read via `invoices.read`; edit via `invoices.manage`; no independent write endpoint | `SELECT` to `stockflow_runtime`; writes via invoice SQL functions parent-authorized | Composite FK to org-scoped invoice; line number unique per invoice; exact decimal arithmetic; no cross-org product reference |
| `InvoiceExtraction` | Pending D-15; raw extracted text storage/retention/encryption explicitly decided before production | Each attempt/outcome/error/source-evidence reference recorded; audit metadata bounded, no secrets | Read via `invoices.read`; trigger/retry via `invoices.manage` | `SELECT` to `stockflow_runtime`; writes via extraction SQL functions/worker pattern | Org-scoped FK to invoice; no raw full text in logs/audit; attempt number unique; errors sanitized |
| `InvoiceMatchRun` | Pending D-15; follows invoice retention | Match run creator/time, rules version and summary recorded; audited | Read via `invoices.read`; run via `invoices.manage` | `SELECT` to `stockflow_runtime`; writes via match SQL functions | Org-scoped FKs to invoice/PO; no mutation of PO/GRN; bounded evidence |
| `InvoiceMatchFinding` | Follows owning match run/invoice; finding history retained while invoice exists | Findings/evidence preserved with match run version; validation decision references blocking findings | Read via `invoices.read`; no direct client write | `SELECT` to `stockflow_runtime`; writes via match SQL functions | Org-scoped FK; evidence JSON bounded; no personal/customer data required; permission-filtered response |
| `AlertRule` | Pending D-22; retain configuration history or soft-disable; no purge until approved | Rule create/update/disable audited with actor/org/before-after thresholds | `alerts.configure` for writes; `alerts.read` (or approved read) for list | `SELECT` to `stockflow_runtime`; writes via alert SQL functions | Org-scoped unique code per chosen policy; threshold schema validation in service; no data embedded from restricted modules |
| `Alert` | Pending D-22; bounded feed retention/dedupe window to be decided | Acknowledge/dismiss/resolve and reason audited; rule/rules version and evidence stored | `alerts.read` view; `alerts.manage` acknowledge/dismiss/resolve | `SELECT` to `stockflow_runtime`; writes via alert SQL functions | Org-scoped indexes; permission-aware filtering at query time; dedupe prevents spam; evidence contains only fields caller may see |
| `AssistantConversation` (optional) | **Not created initially** (stateless default per D-19); if approved, user/org deletion and retention policy required | Conversation create/delete audited; no secrets/prompts retained by default | `assistant.use` for own conversations; no cross-user visibility | `SELECT` to `stockflow_runtime`; writes via assistant SQL functions if approved | Per-user + org scope; size limits; deletion honored; not accessible to other users/admins without explicit policy |
| `AssistantMessage` (optional) | **Not created initially**; if approved, bounded retention and deletion with conversation | Tool calls/denials/outcomes audited via `AuditLog` bounded metadata; avoid full sensitive content by default | Read only own conversation via `assistant.use` | `SELECT` to `stockflow_runtime`; writes via assistant SQL functions if approved | Org/user scope; bounded content/size; no raw tool dumps/secrets; model/tool sources stored for traceability |

QR/scan has no new table in the initial design (§2.5); any future `ScanEvent` table would require the same per-table retention, audit, permission, grant and org-scoping review before approval. Demo data never uses the core ERP tables or `SupplierInvoice`; any dedicated demo storage requires the isolation controls in §2.6 and D-09.

---

## 3. Proposed API endpoints (ALL PROPOSED unless marked VERIFIED)

All endpoints inherit `api/v1` global prefix. Use existing NestJS guards, permission decorators, strict DTO validation (`whitelist: true, forbidNonWhitelisted: true`), bounded query validators, org scope from `RequestUser`, and error envelope from `GlobalExceptionFilter` (`{ error: { code, message, requestId, details? } }`). Mutations require `Idempotency-Key` per existing middleware patterns.

### 3.1 Forecasts, risk, reorder, anomalies, data quality (PARTIALLY_IMPLEMENTED)

**Implemented (verified 2026-12-28):** `GET /api/v1/forecasts/readiness` — `AuthGuard` + `PermissionsGuard` + `@Permissions('reports.read')`, tenant from token, query DTO `limit` optional integer 1..200 (default 100), no `organizationId` input, read-only, OpenAPI tag `forecasts`. Response contains `meta` (`policyStatus: 'UNAPPROVED'`, `definitionVersion: 'UNAPPROVED'`, `measurementDefinitionVersion`, `advisoryOnly: true`, org timezone, open decisions), `policyBoundary` (`approved: false`, `numericForecastAvailable: false`, reason `DEMAND_POLICY_NOT_APPROVED`), `summary` (line counts, missing-`requestedDate` count/percent, bounded series count/truncation flag, eligibility `NEEDS_DATA`), `statusBreakdown`, `issues` and `series` rows with measurement-only facts and per-series `NEEDS_DATA` eligibility. Implementation: `apps/api/src/forecasts/forecasts.{controller,service}.ts`, `dto/readiness-query.dto.ts`. Integration evidence: `apps/api/test/forecasts-readiness.integration-spec.ts` (401/403, tenant isolation, bounded limit/truncation, no writes, deterministic fixtures). No new table or migration was added; all other endpoints below remain `PROPOSED`.

| Method & path | Permission (recommended) | Request / query (DTO) | Response / notes |
|---|---|---|---|
| `GET /api/v1/forecasts/readiness` (**IMPLEMENTED**, measurement-only) | `reports.read` | `limit?` integer 1..200 | Data-quality/missing-date/coverage summary + status breakdown + bounded series readiness; always `NEEDS_DATA`/`UNAPPROVED` until demand policy approved; no numeric forecast |
| `GET /api/v1/forecasts` | reuse `reports.read` (open decision: optional `forecasts.read`) | `productId?`, `warehouseId?`, `from?`, `to?`, `runId?`, `status?`, `limit` (1..500), `cursor?` | Latest completed run by default; rows with `status`, `fallbackReason`, `dataCoverage`, method, `isDemo`; metadata `{ runId, generatedAt, definitionVersion }` |
| `GET /api/v1/forecasts/runs` | `reports.read` | `limit`, `cursor?`, `status?` | Run history (bounded) |
| `GET /api/v1/forecasts/runs/:runId` | `reports.read` | UUID param | Run summary + bounded sample points; 404 outside org |
| `POST /api/v1/forecasts/runs` | new `forecasts.run` (or `reports.manage` if approved — open decision) | `{ originDate? }` strict DTO; `Idempotency-Key` required | Trigger/queue run; 202 with run ID/status or 200 if synchronous small scope; business writes via reviewed SQL function/worker; no arbitrary org/product scope from body without validation |
| `GET /api/v1/forecasts/backtests` | `reports.read` | `runId?`, `productId?`, `warehouseId?`, `model?`, `limit` | Metrics per window; pooled summary; explicit nulls for undefined WAPE/bias |
| `GET /api/v1/intelligence/stock-risk` | reuse `reports.read` | `warehouseId?`, `productId?`, `type?` (allow-list), `severity?`, `limit` 1..500 | Computed rows with ruleId/formula/inputs/computedAt; no persistence required |
| `GET /api/v1/intelligence/reorder-suggestions` | reuse `reports.read` | `warehouseId?`, `productId?`, `limit` 1..200 | Suggestions + formula/evidence/observed lead-time; no write |
| `GET /api/v1/intelligence/anomalies` | reuse `reports.read` | `productId?`, `warehouseId?`, `type?`, `from?`, `to?`, `limit` | Deterministic anomaly findings with evidence |
| `GET /api/v1/intelligence/data-quality` | reuse `reports.read` | `type?`, `limit` | Data-quality issues with severity/explanation. **Current partial implementation:** demand data-quality diagnostics are exposed at `GET /api/v1/forecasts/readiness` above; the broader `/intelligence/data-quality` surface remains PROPOSED |
| `GET /api/v1/intelligence/traceability/:entityType/:entityId` | reuse `inventory.read`; underlying data permission rules apply | allow-listed `entityType` | Optional composed traceability view over existing genealogy endpoints; if not built, UI composes existing endpoints directly |

No endpoint accepts `organizationId`; IDs are UUID-validated. Read endpoints are GET (no side effects); `POST /forecasts/runs` is the only write and must be idempotent, permission-gated, audited and bounded.

### 3.2 QR / scan endpoints (PROPOSED)

| Method & path | Permission | Request / response | Notes |
|---|---|---|---|
| `POST /api/v1/scan/resolve` | reuse existing read permissions (or new `scan.use` — open) | Body exactly one of `payload` or `manual` (strict DTO). Response as in [04](04-qr-stock-management.md) §6; org from token; permission-filtered projection/actions | Read-only; uniform 404 for out-of-org IDs; bounded rate limit; audit denied/suspicious attempts |
| `POST /api/v1/scan/labels` (optional Phase 2) | caller must have entity read permission(s) | `{ entityType, entityIds[] }` bounded; returns PNG/SVG/PDF/URL or generates client-side | Stateless; no core writes; optional audit; no secrets; bounded batch |
| Optional additive detail reads: `GET /api/v1/purchase-orders/:id`, `GET /api/v1/goods-receipts/:id`, `GET /api/v1/sales-orders/:id`, `GET /api/v1/sales-shipments/:id` | existing module read permissions (`purchasing.read`, `sales.read`, etc.) | UUID param | **Only if needed** by guided workflows; currently missing by-ID GET for these resources (verify in implementation). Each must be minimal, org-scoped, OpenAPI-documented; avoid adding if existing list/filter contracts suffice |

### 3.3 Supplier invoice endpoints (PROPOSED, Phase 3)

| Method & path | Permission | Request / response | Notes |
|---|---|---|---|
| `POST /api/v1/supplier-invoices` | `invoices.manage` | `multipart/form-data` file; strict type/size validation; `Idempotency-Key` | Stores file + `SupplierInvoice(DRAFT)`; returns invoice summary; rejects invalid files; no ERP writes |
| `GET /api/v1/supplier-invoices` | `invoices.read` | `status?`, `supplierId?`, `severity?`, `limit`, `cursor?` | Org-scoped list with findings summary |
| `GET /api/v1/supplier-invoices/:id` | `invoices.read` | UUID | Header, lines, extraction evidence/confidence, findings, audit summary |
| `GET /api/v1/supplier-invoices/:id/file` | `invoices.read` | UUID | Streams PDF from local storage only after org/auth check; safe headers; no path traversal; audit optional |
| `POST /api/v1/supplier-invoices/:id/extract` | `invoices.manage` | `{}` + `Idempotency-Key` | Retry extraction (allowed from `NEEDS_REVIEW`/failed attempts); returns updated extraction status; never validates invoice |
| `POST /api/v1/supplier-invoices/:id/update` | `invoices.manage` | Strict correction DTO (header fields, lines, PO selection); `Idempotency-Key` | Saves reviewer corrections with audit field history; does not validate |
| `POST /api/v1/supplier-invoices/:id/match` | `invoices.manage` | `{ purchaseOrderId?: uuid }` + `Idempotency-Key` | Re-run matching against selected/derived PO; stores match run/findings; no ERP mutation |
| `POST /api/v1/supplier-invoices/:id/validate` | `invoices.validate` | `{ overrideReason? }` strict DTO + `Idempotency-Key` | Human-only transition to `VALIDATED`; reject if required fields/blockers unresolved; audit; no posting/payment/stock |
| `POST /api/v1/supplier-invoices/:id/reject` | `invoices.validate` | `{ reason: string }` required + `Idempotency-Key` | Human-only transition to `REJECTED`; audit |

All invoice endpoints use `AuthGuard` + `PermissionsGuard`, reject client-supplied org IDs, use strict validation, and never expose another tenant's file/metadata. File download sets `Content-Disposition: attachment` or safe inline with `X-Content-Type-Options: nosniff`.

### 3.4 Assistant endpoints (PROPOSED, Phase 5)

| Method & path | Permission | Request / response | Notes |
|---|---|---|---|
| `POST /api/v1/assistant/chat` | new `assistant.use` (open) | `{ message: string(max), conversationId?: uuid }`; response `{ answer, sources[], toolCalls[], status, requestId }` | Auth/org; server-side tool whitelist; local Ollama only; audit tool calls; bounded concurrency/timeouts; 503/504/429 structured errors |
| `GET /api/v1/assistant/tools` (optional) | `assistant.use` | — | Permission-filtered safe tool list for UI hints; no internal schema/secrets |

No endpoint accepts SQL, model name, organization ID or arbitrary HTTP URL from the client. Model configuration is server-side only (environment/config, never client override).

### 3.5 Alert endpoints (PROPOSED, Phase 6 or earlier for stock alerts)

| Method & path | Permission | Request / response | Notes |
|---|---|---|---|
| `GET /api/v1/alerts` | `alerts.read` (proposed; response also filtered by underlying data permissions) | `status?`, `severity?`, `type?`, `limit`, `cursor?` | Org-scoped, permission-aware |
| `POST /api/v1/alerts/:id/acknowledge` | `alerts.manage` | `{}` + `Idempotency-Key` | Audit; state check |
| `POST /api/v1/alerts/:id/dismiss` | `alerts.manage` | `{ reason: string }` required + `Idempotency-Key` | Audit; suppression/dedupe implications |
| `GET /api/v1/alert-rules` | `alerts.read` | bounded list | Org-scoped |
| `POST /api/v1/alert-rules` | `alerts.configure` (proposed) | `{ code, name, enabled, severity, thresholds, requiredPermission? }` strict DTO + `Idempotency-Key` | Allow-listed rule codes/threshold schema; audit |
| `POST /api/v1/alert-rules/:id/update` | `alerts.configure` | update DTO + `Idempotency-Key` | Audit; no arbitrary SQL/permission strings |

Follow the repository's action-style POST convention (for example `/roles/:id/update`, `/inventory/adjustments/approve`) instead of introducing PATCH/DELETE first.

---

## 4. DTO and validation rules (summary)

| DTO / parameter | Rules |
|---|---|
| UUID params/queries | Validate UUID format (`class-validator`/existing helpers); reject non-UUID; org scope applied server-side |
| Pagination | `limit` integer clamped with min/max (follow existing `optInt` style in `ReportsService`, e.g. 1..500); cursor/keyset preferred for large tables |
| `payload` / `manual` (scan) | Exactly one present; `payload` string ≤ 512 chars, parsed server-side; manual `entityType` allow-list; code ≤ 100 chars; no `organizationId` field allowed (reject unknown fields) |
| Forecast run trigger | Strict DTO `{ originDate?: ISO date }`; permission `forecasts.run`; `Idempotency-Key` required; no body-supplied org/user |
| Invoice upload | Multipart file size/MIME/magic check; strict field allow-list; no org field; idempotency header; original filename sanitized/length bounded |
| Invoice corrections | Strict nested DTO with arrays bounded (max lines), decimals as strings validated to `NUMERIC(18,6)` scale, ISO dates, currency `^[A-Z]{3}$`, reason/override fields bounded; unknown fields rejected |
| Invoice validate/reject | `reason` strings bounded/length validated; server re-checks state and blockers; role/permission enforced by guard and SQL/service logic |
| Assistant chat | `message` non-empty ≤ 4,000 chars proposed; `conversationId` UUID optional; reject extra fields; rate limited |
| Alert rules | `code` allow-list; `thresholds` validated by per-code schema (no arbitrary JSON accepted blindly); `requiredPermission` allow-listed permission codes or omitted (or derive from rule code server-side; safer) |

Response conventions:

- Use exact decimal strings for quantities/money (existing reports return `::text` decimals); do not send JS floats for money.
- Include `requestId` via existing middleware/error envelope; timestamps ISO-8601 UTC; forecast dates DATE + organization timezone in metadata.
- Include `status`/`fallbackReason`/`meta` and `isDemo`/`dataSource` where relevant.

---

## 5. Proposed permissions

Existing permissions are seeded by migrations and enforced with `@Permissions(...)`. Recommendations:

| Permission (PROPOSED unless marked) | Scope | Reuse rationale / notes |
|---|---|---|
| `reports.read` (`VERIFIED` existing) | Reuse for read-only forecast/risk/reorder/anomaly/data-quality endpoints initially | Avoids new permission bureaucracy; Product Owner may later split to `forecasts.read` (open decision). Underlying query restrictions still apply |
| `forecasts.run` (PROPOSED) | Trigger forecast/backtest run | New write-like action; not covered by `reports.read`; must be explicitly granted; idempotent/audited |
| `inventory.read`, `products.read`, `warehouses.read`, `purchasing.read`, `sales.read`, `quality.read`, `reports.read` (`VERIFIED`) | Scan resolution and guided workflow reads | Reuse existing permission checks for response projection and actions; optional `scan.use` (open) only if explicit scan control is required |
| `invoices.read` (PROPOSED) | List/view/download supplier invoices, extraction evidence, findings | New domain; no existing permission fits except generic `purchasing.read`, which is too broad for document access; least privilege favors new codes |
| `invoices.manage` (PROPOSED) | Upload, edit corrections, retry extraction, re-run matching | Controls document/data mutation; no ERP posting/payment |
| `invoices.validate` (PROPOSED) | Validate/reject invoice | Separate human decision permission; supports SoD vs uploader if configured |
| `assistant.use` (PROPOSED) | Ask assistant / call whitelisted tools | Explicit opt-in capability; tool handlers still require underlying permissions (`reports.read`, `inventory.read`, etc.) |
| `alerts.read` (PROPOSED) | View alerts | Response filtered by underlying data permissions; alternatively reuse module read permissions and filter; proposed explicit code |
| `alerts.manage` (PROPOSED) | Acknowledge/dismiss alerts | No data mutation beyond alert state |
| `alerts.configure` (PROPOSED) | Create/update alert rules | Admin-level configuration; could reuse `roles.manage`? Not semantically appropriate; new code recommended |

Seeding/rules:

- New permissions are inserted via a new additive migration following the existing `INSERT INTO "Permission"` style (existing migrations seed codes such as `reports.read`). Do not grant new permissions automatically to system roles unless explicitly decided; admins can assign them via existing role management UI/API (`admin.controller.ts`), which itself has verified frontend mismatches to fix separately (out of scope here).
- Any new permission code must be documented in [12-feature-status-matrix.md](12-feature-status-matrix.md) and covered by 401/403 tests.
- No new guard class is proposed: reuse `AuthGuard` + `PermissionsGuard` and existing `RequestUser`/`@CurrentUser()` pattern.

---

## 6. SQL grants and DB role strategy (PROPOSED)

### 6.1 Baseline (VERIFIED)

- `stockflow_runtime` is asserted at startup (`configure-app.ts`): must equal configured runtime role and must not be superuser.
- Bootstrap script creates/updates role with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` and only `CONNECT` on DB; table/function privileges come from reviewed migrations (for example `GRANT SELECT ON TABLE public."ProductCost" TO stockflow_runtime;`, `GRANT SELECT ON TABLE public."StockMovementCost" TO stockflow_runtime;`).
- Business writes are performed through reviewed `SECURITY DEFINER` functions owned by migration/owner role, called from SQL with permission/idempotency/audit checks; runtime role gets `SELECT` on tables and `EXECUTE` on approved functions.

### 6.2 Proposed strategy (minimal roles, no weakening)

1. **Read access for new tables:** new additive migration grants `SELECT` on proposed read-facing tables to `stockflow_runtime` only where the app needs to read them via Prisma/raw SQL:
   - `ForecastRun`, `ForecastPoint`, `ForecastEvaluation`, `ForecastEvaluationPoint` (SELECT to `stockflow_runtime` for read APIs; writes NOT granted);
   - `AlertRule`, `Alert` (SELECT; writes via functions/role);
   - `SupplierInvoice*`, `InvoiceExtraction`, `InvoiceMatchRun`, `InvoiceMatchFinding` (SELECT; writes via functions/worker role);
   - optional assistant conversation tables (SELECT, if approved);
   - **never** grant `INSERT/UPDATE/DELETE` on core ERP tables to `stockflow_runtime`; do not widen existing grants.
2. **Writes (recommended first pattern): reviewed `SECURITY DEFINER` SQL functions** owned by migration role, with explicit org/permission checks, idempotency claims where applicable, and `append_inventory_audit`; then `GRANT EXECUTE` to `stockflow_runtime` only on the new functions. This matches existing write-path patterns and avoids new connection pools/roles for NestJS.
   - Example proposed functions (names illustrative, `PROPOSED`): `forecast_run_create/complete`, `forecast_point_insert_batch` (or import function), `supplier_invoice_create/mark_review/validate/reject/update`, `alert_ack/dismiss`, `alert_rule_upsert`; each validates caller/org and state transitions. Functions must use `SET search_path = pg_catalog, public` like existing functions; never dynamic SQL built from user input.
3. **Optional narrow batch writer role (only if Python CLI or external worker writes directly):** `stockflow_forecast_writer` (or per-purpose role) with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, `CONNECT`, `USAGE` on schema, and only `INSERT/UPDATE` on the forecast tables needed (no SELECT on unrelated business tables unless strictly necessary, and never write on ERP tables). Must not replace `stockflow_runtime`; separate connection string/secret, rotated, least privilege. If such a role is introduced, document/validate grants in integration tests and keep `stockflow_runtime` unchanged.
4. **File storage:** no DB superuser; files stored locally with OS-level permissions; path not served statically; metadata access via API. If bytea in DB is chosen instead, revisit grants/storage limits with security review.
5. **No table owner/superuser for app:** migrations run as owner/migration role (existing tooling); app runtime never uses owner credentials. New migrations must be additive, idempotent where practical (`IF NOT EXISTS`), and preserve historical migrations untouched.
6. **RLS note:** no row-level security policies were verified in migrations; tenant isolation is application/SQL-function/org-filter based. Do not claim RLS exists. Adding RLS would be a separate architecture change and is not required by this blueprint; tests must cover cross-tenant access.

---

## 7. Reuse-or-Justify table

Required deliverable: every proposed module, service, guard, permission, endpoint group, table or migration must state what was inspected, whether reuse works, why not if new, smallest incremental alternative, and risks.

| Proposed addition | Existing pattern/component inspected | Can reuse? | Why new / extension insufficient | Smallest incremental alternative | Risks / consequences |
|---|---|---|---|---|---|
| NestJS `forecasts/` module & deterministic services | `apps/api/src/reports/` (controller/service/module), `inventory` read endpoints | Partially: reuse guards, org filter, parameterized SQL, response style; new domain logic needed | Reports are fixed GET aggregates returning raw rows; no forecast/backtest/run lifecycle or run persistence | Add `forecasts` module using same guard/query patterns; start with one series-read endpoint; no new guard/framework | More surface to test/OpenAPI; keep queries bounded |
| NestJS `intelligence/` (stock risk/reorder) module | Same reports/inventory patterns; `ReportsService` query formulas | Partially: extend existing report queries where semantics match (low-stock, expiring lots, transfer discrepancies) | Need combined indicators, formulas, evidence, reorder fields, permissions-aware projections; reports lack structured rule metadata/series history | Compute on request in a small service reusing existing query helpers; no new tables Phase 1 | Avoid duplicating formulas: extract shared helpers or call report service logic |
| `anomaly-detection/`, `smart-alerts/` modules | `reports` + `AuditLog` patterns; no scheduler/queue; OrganizationSettings only currency/timezone/locale | Partially: reuse guards/org/audit; no existing alert tables or notification infra | Alerts need persistent state, rules, acknowledgement/dedupe; no equivalent model exists | Deterministic rules computed on demand first; add tables (`AlertRule`, `Alert`) only when acknowledgement persistence required; in-app only | Don't add email/queue infra prematurely; permission-aware filtering complexity |
| `scan/` module + `/scan` page | `inventory` read endpoints; web design system + `api` client | Partially: reuse guards, API client, CSS components; no scanner/QR components exist | No scan resolve/QR parsing/label generation code exists; `/scan` route missing | Minimal `POST /scan/resolve` + simple manual/USB/camera page; stateless labels; no new table | Browser compatibility/permission issues; rate limiting needed |
| `invoice-intelligence/` module + storage | `purchasing`/`supply-chain` data; `configure-app` security middleware; no upload/OCR/storage exists | Partially: reuse Supplier/PO/GRN data, guards, validation, audit/idempotency patterns; new tables/storage/worker needed | No invoice models, file storage, OCR or validation workflow exists; cannot fit in existing PO tables without corrupting domain | Add separate additive invoice tables + local storage + human review UI; no changes to PO/GRN workflows; use existing supplier/PO reads | Largest phase; OCR/storage/security ops burden; retention/privacy decisions |
| `ai-assistant/` module + chat UI | `reports`/`inventory` services as tools; JWT auth; no AI/Ollama deps | Partially: reuse auth/permission/service queries; new orchestration/local Ollama client required | No assistant endpoint, tool catalogue, local LLM runtime or chat UI exists | Stateless endpoint with 5–8 read-only tools over existing services; no conversation tables initially; optional local Ollama only | Hardware/runtime limits; prompt-injection surface; operational support for Ollama |
| New guards/authorization helpers | `AuthGuard`, `PermissionsGuard`, `@Permissions`, `RequestUser`, `requireUser`, `AccessService` | **Yes** — reuse | No need for new guard; existing guards enforce JWT/revocation/permissions; org from token | Apply existing decorators to new controllers; reuse effective-permission check for tool calls | If per-endpoint custom rules needed, add small policy helpers, not a parallel auth system |
| New idempotency/audit utilities | `common/idempotency.ts`, `IdempotencyRecord`, `AuditService`, SQL `inventory_idempotency_claim/complete`, `append_inventory_audit` | **Yes** — reuse patterns | Existing utilities already cover headers/middleware/SQL claims and audit schema | New SQL functions call existing idempotency/audit functions; new controllers use `@IdempotencyKey()` | Avoid divergent idempotency semantics; ensure operations names unique |
| Frontend framework/design system | React 19, Router 7, TanStack Query 5, `api.ts`, CSS classes/tokens, `AppShell`, `ReportsPage`, `LookupSelect` | **Yes** — reuse | No new UI framework needed; new pages plug into existing routes/nav/query/client | Add pages/routes/nav entries with permission checks; reuse `page/card/table/skeleton/alert/empty-state` | Navigation permission mismatches exist (`admin.*` vs backend) — don't copy those codes; new nav uses verified permission codes |
| Charting library | No chart library installed (`apps/web/package.json`) | No existing chart lib; tables/CSS suffice for initial blueprint | Forecast charts are nice-to-have, not required for honest tabular data; avoid dependency for Phase 1 | Start with accessible tables/badges; evaluate a lightweight local chart lib later if approved | Bundle size/a11y; no dependency now |
| QR/PDF/image/OCR libraries | None installed | No | Label/QR generation and OCR/file parsing need libraries or local binaries; defer to Phase 2/3 after dependency/security review | Server-side minimal QR/PDF generation with one reviewed lib; local Tesseract/PDF tool for invoices | Network-free operation and Windows packaging must be validated |
| Python CLI `services/forecast/` | No `services/` directory; Node/NestJS stack only | No existing Python infrastructure | LightGBM is optional Phase 4; only justified if baseline benchmark passes; avoids public FastAPI/new service runtime | Run as offline CLI invoked by batch job reading local export/writing via narrow writer/import function; fallback to deterministic TS baseline if unavailable | Deployment/ops complexity; pin Python deps/model artifacts; no network |
| New DB tables (4 forecast) | Existing schema has no forecast/run/evaluation models; `AuditLog` is not suitable for queryable output | No | Need queryable per-series output/status/history/backtest evidence with indexes/constraints | Minimal 4 tables; risk/reorder computed live without tables; no snapshot table initially | Additive migration + grants + retention; ensure `isDemo` filtering |
| New DB tables (5 invoice + 3 enums) | Existing schema has only Supplier/PO/GRN; no invoice domain | No | Cannot store file metadata/extracted fields/evidence/findings/states without new models | 5 proposal tables; file bytes local storage; no posting/payment tables | Sizeable migration; needs review of constraints/FKs; retention/security |
| New DB tables (`AlertRule`, `Alert`) | No alert config/state exists; `OrganizationSettings` has only currency/timezone/locale | No | Alerts need state/ack/dedupe/rules; no reusable table | Add only when alert acknowledgement is in scope; otherwise compute read-only risk/no persistent alerts | Extra state/retention; permission filtering |
| Optional assistant conversation tables | No chat tables; `AuditLog` exists for audit | Partially: audit reuse works; persistence not reusable | Conversation history needs per-user/org storage, retention; not required if stateless | Keep stateless first; add tables only if Product Owner approves persistence | Privacy/retention obligations if added |
| New permissions (`forecasts.run`, `invoices.read/manage/validate`, `assistant.use`, `alerts.read/manage/configure`) | Existing permission-code seeding migrations + `PermissionsGuard`; reuse `reports.read` etc. for read-only views | Partially: reuse existing codes where semantically valid (`reports.read` for reports/risk reads, module read perms for scan) | New domains/actions (triggering runs, handling invoices, assistant use, alerts config) have no existing permission code; reusing `roles.manage`/`purchasing.read` would over-grant | Add only the minimal codes listed; reuse existing read codes first; defer split `forecasts.read`/`scan.use` | Permission-seeding migration + role assignments/tests; avoid auto-granting all new perms to system roles without decision |
| Additive migrations (forecast, invoice, alert, permission seeds) | 24 historical migrations, additive DDL patterns, grants (`GRANT SELECT ... stockflow_runtime`) | Patterns reusable; historical files immutable | New schema/app state requires new migrations; never edit old ones | One additive migration per phase; include `IF NOT EXISTS`, constraints, grants, functions; update OpenAPI/tests | Migration ordering/owner role; ensure runtime role assertion remains valid; no destructive changes |
| New endpoint groups (forecast/intelligence, scan, invoice, assistant, alerts) | `reports` GET pattern; `supply-chain`/`inventory` POST action patterns; global `api/v1` validator/filter | Partially: reuse structure; new paths/data required | No existing endpoints provide these resources; reports cover only fixed aggregates | Minimal read endpoints first (forecast/risk/reorder); add mutations only with Phase scope; follow GET/POST conventions | OpenAPI count/generation and contract tests must be updated |
| Narrow optional writer role `stockflow_forecast_writer` | `bootstrap-db-roles.mjs` / runtime role model | Runtime role must stay read-only; separate writer only if external batch writes directly | Python CLI/direct batch writer cannot write through `stockflow_runtime` without violating read-only design | Prefer SECURITY DEFINER import function; add writer role only if direct batch connection is unavoidable; grant table-level INSERT only on forecast tables | Secret/connection management; least-privilege review; don't alter `stockflow_runtime` |
| Scheduling/batch mechanism | Only `setInterval` session cleanup; no queue/cron | No existing general scheduler | Forecast/invoice/alert jobs need reliable scheduling/retry/visibility | Start with manual trigger endpoint + local external scheduled script; evaluate NestJS scheduler only if approved | Ops dependency on local scheduler; idempotent run keys prevent duplicates |
| Demo data storage | No demo tables exist; core ERP tables exist with strict constraints/audit | No reuse of core tables allowed | Mandatory policy forbids fake business transactions in core tables | Separate test fixtures/external dataset or dedicated demo schema/tables with `isDemo`/`dataSource`/`demoRunId`; API/UI labeled | Cannot mix with real KPIs; if in-app isolation not built → demo mode blocked |

---

## 8. Migration and verification checklist for future implementation

1. New migration(s) additive only; never edit historical migration files; re-run owner migration tooling in a later approved implementation phase (not part of this doc mission).
2. Add enums/tables/constraints/indexes/FKs `(organizationId, ...)`; add `SELECT` grants to `stockflow_runtime`; add reviewed SQL functions and minimal `EXECUTE` grants; optionally narrow writer role with explicit attributes.
3. Update Prisma schema only for new models (or use raw SQL consistently for SQL-only tables if preferred — decide per table); generate client; keep `ProductCost` exception documented.
4. Generate/update `docs/api/openapi.json` with new DTOs/endpoints; ensure OpenAPI contract tests reflect the new count (current baseline 141 paths / 164 operations / 91 schemas — VERIFIED at audit, not a target).
5. Add unit/integration tests: tenant isolation, 401/403, idempotency, state transitions, no-leakage backtest, fallback statuses, invoice duplicate/matching, scan malformed/cross-tenant, assistant tool policy, no automatic business writes.
6. Verify `stockflow_runtime` remains non-superuser and cannot write core ERP tables directly; test DB only on approved test database during future missions.
7. Update runbook/operational docs for local file storage, Ollama, OCR, scheduler, backups/retention.

---

## 9. Open technical decisions

- Reuse `reports.read` vs add `forecasts.read`; new `forecasts.run` scope; scan permission reuse vs `scan.use`.
- Whether alert tables ship in Phase 1 (stock alerts) or Phase 6; alert rule uniqueness semantics/dedupe partial index.
- Invoice file storage: local filesystem vs DB bytea; extraction worker architecture and role; retention/encryption/malware scanning.
- Assistant conversation persistence vs stateless; audit table vs `AuditLog` for high-volume tool calls.
- Forecast scheduler mechanism; whether Python CLI writes via SQL function or narrow writer role; model artifact storage.
- Additive `GET /:id` endpoints needed for guided QR workflows.
- Prisma model vs raw SQL for each proposed table; maintain consistency with existing schema style.
- RLS remains out of scope unless separately approved; tenant isolation relies on existing service/function/org-filter patterns and tests.

See [11-open-decisions.md](11-open-decisions.md) for the canonical list with recommended defaults and owners.
