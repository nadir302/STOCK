# 10 — Implementation Roadmap

**Status:** PROPOSED phased plan with a verified `PARTIALLY_IMPLEMENTED` policy-neutral Phase 1 subset (forecast readiness/data-quality endpoint, pure baseline/backtest helpers, deterministic fixture tests, `/ai` readiness view). **No demand policy was approved, no forecast tables/migration were created, and numeric forecasts/risk/reorder/anomalies/ML/assistant remain unimplemented.** Files/APIs/tests still labelled `PROPOSED` below require approval; implemented items are explicitly marked with repository evidence.
**Companion documents:** [Repository audit](01-repository-audit.md) · [Product specification](02-product-specification.md) · [AI architecture](03-ai-intelligence-architecture.md) · [Database & API](07-database-and-api-design.md) · [Security & testing](09-security-and-testing.md) · [Open decisions](11-open-decisions.md)

---

## 1. Planning assumptions and constraints

- Repository baseline at audit: branch `backend-finish`, HEAD `ca630a4cfabd0c94181275e9e1f9bb8eb408c47d`; NestJS API + Prisma/PostgreSQL, React web app, 24 migrations, no AI/QR/invoice/forecast/anomaly features. Actual effort/calendar estimates are `UNKNOWN` until team capacity and owner decisions are known; complexity ratings below are relative (`S`/`M`/`L`/`XL`), not time promises.
- No owner has approved any demand/ML/risk policy or full implementation phase. Decisions marked in [11-open-decisions.md](11-open-decisions.md) remain `OPEN`/`BLOCKED`; only policy-neutral prerequisites (readiness diagnostics, pure deterministic helpers, fixtures/tests, honest readiness UI) were implemented behind the unapproved-policy boundary.
- `stockflow_runtime` stays non-superuser/read-only on business tables; writes use reviewed `SECURITY DEFINER` functions or a narrowly scoped role/worker as designed in [07](07-database-and-api-design.md). No historical migration is edited.
- No cloud AI, no LLM SQL/DB access, no RAG/vector DB in this roadmap. Ollama is local-only and optional; baseline features must work with Ollama stopped.
- Demo data is never inserted into core ERP tables. Any demo UI is blocked if isolation cannot be guaranteed.
- Every phase includes tests and OpenAPI updates; existing workflow/security tests must keep passing. No phase auto-posts stock, accounting, payments or POs.

---

## 2. Phase overview

| Phase | Name | Priority | Complexity | Depends on | Primary outcome |
|---|---|---|---|---|---|
| 0 | Decisions, foundations and preparation | P0 (gate) | S–M | None | Owner decisions approved; implementation plan/test DB/OpenAPI baseline confirmed; reuse map confirmed |
| 1 | Demand forecast, stock risk and reorder suggestions | P0 (top priority) | L | Phase 0 | Deterministic 7-day forecast per product×warehouse, 4×7 backtest, statuses/fallback, risk indicators, suggestions-only reorder, frontend screens |
| 2 | QR stock management | P1 | M | Phase 0; Phase 1 not strictly required | Scan resolve API, `/scan` UX, labels, guided existing workflows, security tests |
| 3 | Supplier invoice intelligence | P2 | XL | Phase 0 (Phase 1/2 independent) | Local upload/extraction/OCR/optional Ollama fallback, 3-way match, human validation, audit |
| 4 | Optional LightGBM forecasting | P2 | L | Phase 1 + owner approval | Offline Python CLI candidate, backtest comparison, per-series adoption only if rule passes |
| 5 | Local Ollama AI assistant | P3 | L–XL | Phase 0; benefits from Phase 1 (forecast/risk tools); Phase 3 optional for invoice tools | Whitelisted read-only tool assistant, local Ollama, chat UI, security/fallback |
| 6 | Anomaly detection, smart alerts, data quality and unified traceability | P3 | L | Phase 1 (risk rules), Phase 2 optional, Phase 3/5 optional links | Deterministic anomalies, alert rules/feed, data-quality checks, traceability UI extensions |

Recommended delivery order: **Phase 0 → Phase 1 → Phase 2 → Phase 3 → Phase 4 (optional, only if justified) → Phase 5 → Phase 6**. Phases 2/3 may be parallelized by separate teams after Phase 0 if coordination/tests allow; Phase 4 must not delay Phase 1 adoption. Phase 5 assistant can ship before/after Phase 6, but only with tools whose backing features exist.

---

## 3. Phase 0 — Decisions, foundations and preparation

**Goal:** remove blocking ambiguity and prepare safe delivery without writing business features.

**Detailed work (future, requires approval):**

- Obtain owner approvals for Phase 1 decisions in [11-open-decisions.md](11-open-decisions.md): demand definition, minimum history/ML rule, permissions model, risk/reorder thresholds/safety-stock assumptions, scheduler choice, writer role/function approach, demo-data policy (keep blocked/external unless separate demo dataset approved).
- Confirm working branch/PR process, backup/restore of test DB, local `.env` protection (never read/print secrets in tickets/logs), test DB availability, Node/Prisma/React tooling and Windows operational constraints.
- Confirm reuse map and conventions from [07](07-database-and-api-design.md): existing guards, DTO/idempotency/audit patterns, report query style, OpenAPI generator, migration tooling.
- Baseline measurements on a safe test environment (not production): data volume/coverage per org for demand series, percentage of `requestedDate` nulls, status distributions, existing `minStockLevel`/`maxStockLevel` population, expired lots, etc. A verified read-only run on disposable `stockflow_test` measured demand-history metrics only (1 dated series, 75/76 confirmed lines missing `requestedDate`, 0/1 series ≥28/≥90 days; see [01 §11](01-repository-audit.md)); production data volume/coverage remains `UNKNOWN`. Other baseline metrics still require an authorized future measurement.
- Security/ops prerequisites documented: Ollama/OCR not needed for Phase 1; no new dependencies if baseline-only TS/tables suffice (Prisma migration for new tables only).

**Deliverables:** approved decision record; test-env confirmation; updated backlog; baseline data-quality findings (no production data export).

**Acceptance:** sign-off on Phase 1 scope/decisions; no unresolved blocker for forecast tables/API/permissions; test strategy approved.

**Risks:** decision delays; test data unavailable; permission naming churn. **Complexity:** S–M.

---

## 4. Phase 1 — Demand Forecast, Stock Risk and Reorder (detailed)

**Goal:** deliver the top-priority trustworthy deterministic forecast and advisory intelligence with full evidence and no automation.

**Scope:** product×warehouse 7-day forecast, deterministic baselines (MA-7, seasonal naive J-7), 4 windows × 7 days rolling-origin backtest, WAPE/MAE/bias, coverage/status/fallback metadata, stock risk indicators (shortage, forward shortage, overstock, slow-moving, dead stock, expiring lots, repeated shortages, abnormal variation as feasible), suggestions-only reorder recommendations, three frontend screens (Demand Forecast, Stock Risk, Reorder Recommendations) plus AI Center entry card, read/trigger APIs, additive migration for forecast tables, tests. No ML, no Ollama, no automatic writes to ERP tables.

### 4.1 Proposed files to create/modify (remaining proposals; implemented subset listed first)

**Implemented policy-neutral subset (verified 2026-12-28; no migration):**

- `apps/api/src/forecasts/decimal.ts`, `demand-policy.ts`, `coverage.ts`, `baselines.ts`, `backtest.ts` — fixed-point decimals, explicit unapproved-policy boundary + proposed thresholds constant, coverage/missing-date/eligibility evaluation, MA-7 / seasonal-naive-J-7 baselines, rolling-origin windows and MAE/WAPE/bias metrics.
- `apps/api/src/forecasts/forecasts.module.ts`, `forecasts.controller.ts`, `forecasts.service.ts`, `dto/readiness-query.dto.ts` — read-only tenant-scoped `GET /api/v1/forecasts/readiness` using `AuthGuard`/`PermissionsGuard`/`reports.read` and existing `PrismaService` patterns; registered in `apps/api/src/app.module.ts`.
- `apps/api/src/forecasts/coverage.spec.ts`, `baselines.spec.ts` — 25 unit tests (baseline/boundary/no-leakage/metrics/zero-actual/missing-day/policy boundary).
- `apps/api/test/helpers/demand-fixtures.ts`, `apps/api/test/forecasts-readiness.integration-spec.ts` — deterministic fixed-date fixtures through existing sales-order SQL helpers and 4 integration tests (401/403, tenant isolation, measurement facts, bounded limit/truncation, no DB writes).
- `docs/api/openapi.json` regenerated; `apps/api/test/openapi-contract.integration-spec.ts` and `s1-security-route-audit.integration-spec.ts` updated to include `ForecastsController`.
- `apps/web/src/pages/IntelligencePage.tsx`, `IntelligencePage.test.tsx`; route `/ai` in `apps/web/src/app/App.tsx`; nav permission in `AppShell.tsx` — permission-gated readiness/data-quality view that explicitly displays the unapproved policy and no fabricated forecasts.

**Still PROPOSED (not implemented):** forecast persistence tables/migration/SQL functions, demand-definition extraction contract, run/backtest endpoints and trigger, intelligence stock-risk/reorder services/controller, separate AiCenter/Forecasts/StockRisk/Reorder pages, risk/reorder tests and e2e.

Backend (`apps/api`):

| File (PROPOSED) | Purpose |
|---|---|
| `prisma/schema.prisma` (modify, additive) | Add `ForecastRun`, `ForecastPoint`, `ForecastEvaluation`, `ForecastEvaluationPoint` models + enums (`ForecastStatus`, `ForecastMethod`, `ForecastRunStatus` etc.) aligned with raw migration |
| `prisma/migrations/<timestamp>_forecast_intelligence/migration.sql` (new) | Additive tables/constraints/indexes/checks/FKs; `GRANT SELECT` on forecast tables to `stockflow_runtime`; reviewed `SECURITY DEFINER` functions for run creation/completion/point import with `GRANT EXECUTE`; no changes to core tables or existing functions |
| `src/forecasts/forecasts.module.ts` (new) | NestJS module registration in `AppModule` |
| `src/forecasts/forecasts.controller.ts` (new) | Proposed GET `/forecasts`, `/forecasts/runs`, `/forecasts/runs/:runId`, `/forecasts/backtests`; POST `/forecasts/runs`; existing `AuthGuard`/`PermissionsGuard` + `@Permissions`; strict DTOs |
| `src/forecasts/forecasts.service.ts` (new) | Read queries, run orchestration (bounded/transactional via SQL function), latest completed run selection, response metadata (`definitionVersion`, `generatedAt`) |
| `src/forecasts/demand-definition.ts` (new) | Approved demand extraction contract (`DEMAND_DEF_V1`), org timezone bucketing, coverage calculations, zero/incomplete handling |
| `src/forecasts/baselines.ts` (new) | Pure MA-7 and seasonal naive J-7 functions, clipping, decimal handling |
| `src/forecasts/backtest.ts` (new) | Rolling-origin 4×7 evaluation, WAPE/MAE/bias (null for zero actuals), no-leakage window slicing, per-window results |
| `src/forecasts/forecasts.dto.ts` (new) | Strict query/body validators, UUID/date parsing, limits 1..500 |
| `src/intelligence/intelligence.module.ts` (new) | Stock risk/reorder/anomaly/data-quality read services (Phase 1 risk/reorder; others can be stubbed later or added in Phase 6) |
| `src/intelligence/stock-risk.service.ts` (new) | Indicator computations reusing/refactoring existing `ReportsService` query helpers where semantics match (low stock, expiring lots, valuation/transfer discrepancies); formula/inputs/evidence output |
| `src/intelligence/reorder.service.ts` (new) | Observed lead-time calculation from PO/GRN timestamps, open PO qty, forecast/baseline demand, formula/evidence output; suggestions only |
| `src/intelligence/intelligence.controller.ts` (new) | Proposed GET `/intelligence/stock-risk`, `/intelligence/reorder-suggestions` (reuse `reports.read` initially per decision) |
| `src/reports/reports.service.ts` (modify only if extracting shared query helpers; optional) | Reuse/avoid duplicate formulas; preserve existing report behavior/contracts if touched |
| `src/app.module.ts` (modify) | Import new modules |
| `scripts/generate-openapi.mjs` + `docs/api/openapi.json` (regenerate) | Document new endpoints/DTOs; update OpenAPI contract test expectations |

Frontend (`apps/web`):

| File (PROPOSED) | Purpose |
|---|---|
| `src/app/App.tsx` (modify) | Routes `/ai/forecasts`, `/ai/risk`, `/ai/reorder` inside protected `AppShell`; replace `/ai` with AI Center hub showing permitted cards (or keep placeholder for unshipped screens) |
| `src/layouts/AppShell.tsx` (modify) | Permission-filtered Intelligence nav entries using verified permission codes (not `admin.*`) |
| `src/pages/AiCenterPage.tsx` (new) | Hub cards filtered by permissions, planned labels for not-yet-shipped modules |
| `src/pages/ForecastsPage.tsx` (new) | Filters, KPIs/status counts, forecast table/detail, backtest panel, run trigger (permission-gated, confirm, loading/pending), loading/empty/error/forbidden/`NEEDS_DATA` states, DEMO banner support if ever relevant |
| `src/pages/StockRiskPage.tsx` (new) | Indicator tabs/filters, formula/evidence expanders, links to existing reports/inventory |
| `src/pages/ReorderPage.tsx` (new) | Suggestions table/formula/lead-time evidence, "suggestions only" banner, permission-gated procurement link |
| `src/lib/queries.ts` or feature hooks (new/modify) | TanStack Query hooks/cache keys scoped per org/user; no cross-tenant cache reuse |
| `src/types/intelligence.ts` (new) | API response types (decimal strings, statuses, metadata) |
| Existing CSS (`src/styles/*`, modify only if needed) | Reuse existing classes; add minimal table/expander/badge styles without new framework |

Tests (future, proposed; new files follow existing naming/locations; no execution now):

| Area | Proposed test file(s) | Coverage |
|---|---|---|
| API unit | `src/forecasts/*.spec.ts` | Demand extraction rules (pure helpers), baselines, backtest windows/metrics/zero actuals/clipping, coverage statuses, lead-time/median/reorder formulas |
| API integration | `test/forecasts.intelligence.integration-spec.ts` (new) | 401/403; org isolation two orgs; strict DTO; idempotent run trigger; run status/points/backtest persistence via SQL functions; `NEEDS_DATA`/`NO_OBSERVED_DEMAND`; no-leakage; no core ERP writes; runtime role grants; audit events |
| OpenAPI contract | Existing `test/openapi-contract.integration-spec.ts` (updated) | New endpoints/schemas included; no existing operation removed |
| Web component | `src/pages/*Forecasts*.test.tsx`, `StockRisk*.test.tsx`, `Reorder*.test.tsx` (new) | States, permission gating, NEEDS_DATA/undefined WAPE rendering, formula evidence expander, error/forbidden, no auto-PO affordance |
| E2E | `e2e/intelligence.spec.ts` (new, Playwright) | Manager logs in on test env, views forecast statuses/backtest, triggers run (or mocked endpoint if UI contract test), sees risk/reorder evidence, cannot access without permission; (real run needs approved test DB in future) |

### 4.2 APIs and permissions for Phase 1

- **Implemented:** `GET /api/v1/forecasts/readiness` (`reports.read`, bounded `limit` 1..200) — read-only measurement-only data-quality/coverage/eligibility diagnostics; always `NEEDS_DATA`/`UNAPPROVED` while policy is unapproved; no numeric forecast output.
- **Proposed (absent from current OpenAPI):** `GET /api/v1/forecasts`, `GET /api/v1/forecasts/runs`, `GET /api/v1/forecasts/runs/:runId`, `GET /api/v1/forecasts/backtests`, `POST /api/v1/forecasts/runs` (trigger, `Idempotency-Key`, proposed `forecasts.run`).
- **Proposed (absent):** `GET /api/v1/intelligence/stock-risk`, `GET /api/v1/intelligence/reorder-suggestions` (reuse `reports.read` unless owner chooses `forecasts.read`).
- All remaining schemas/endpoints detailed in [07](07-database-and-api-design.md).

### 4.3 Phase 1 acceptance criteria

**Verified policy-neutral progress (does not complete Phase 1):**

- [x] Deterministic decimal-safe MA-7 and seasonal-naive-J-7 pure functions implement strict `date < origin` no-leakage cutoff and return `NEEDS_DATA` with missing dates instead of inventing zeros (`baselines.ts`, `baselines.spec.ts`).
- [x] Coverage/missing-date/eligibility evaluation implements `NEEDS_DATA` reasons (`DEMAND_POLICY_NOT_APPROVED`, `PRODUCT_INACTIVE`, `MISSING_BASE_UNIT`, `MISSING_WAREHOUSE`, `INCOMPLETE_SOURCE_COVERAGE`, `INSUFFICIENT_COVERAGE`) and `NO_OBSERVED_DEMAND` only with complete coverage/threshold/zero demand under explicit injected policy+thresholds (`coverage.ts`, `coverage.spec.ts`).
- [x] Rolling-origin 4×7 windows and MAE/WAPE/bias with explicit `null` for zero/empty actuals implemented and unit-tested; no persistence yet (`backtest.ts`, `baselines.spec.ts`).
- [x] `GET /api/v1/forecasts/readiness` verifies 401/403, tenant isolation, bounded limit/truncation, measurement-only facts, missing-`requestedDate` health, explicit `NEEDS_DATA`/`UNAPPROVED` policy boundary, and read-only behavior (`forecasts-readiness.integration-spec.ts`).
- [x] Deterministic fixed-date fixture helper uses existing approved sales-order function helpers; covers approved/draft/cancelled-after-approval/missing-date/tenant scenarios (`test/helpers/demand-fixtures.ts`).
- [x] `/ai` readiness view handles permission-denied/loading/error/data states, shows open decisions and no fabricated forecasts (`IntelligencePage.tsx`, `IntelligencePage.test.tsx`).
- [x] OpenAPI regenerated (142 paths / 165 operations / 92 schemas) and contract + route-security metadata tests updated and passing.

**Remaining acceptance criteria (blocked/unmet until owner approval and further work):**

- [ ] Owner-approved demand definition implemented and displayed in metadata/UI; coverage/status logic distinguishes `OK`, `BASELINE_FALLBACK`, `NEEDS_DATA`, `NO_OBSERVED_DEMAND`.
- [ ] Forecast horizon exactly 7 days per product×warehouse with stored run/points; deterministic baselines only; decimal-safe values; no fake zeros for missing data.
- [ ] Backtest 4 windows × 7 days with no leakage, WAPE/MAE/bias per window/pooled and explicit undefined handling when actuals sum to 0; reproducible evidence.
- [ ] Risk indicators include formulas/inputs/timestamps and reuse/extend existing report semantics where possible (available = onHand − reserved − quarantined; expiring/report limitations documented).
- [ ] Reorder suggestions include available, open PO, observed lead time (or `UNKNOWN` + count), demand over lead time/review, suggested qty, formula/evidence; no PO/stock write occurs; automated tests assert zero core ERP mutations.
- [ ] Tenant isolation/401/403/strict validation/idempotency/audit tests pass; `stockflow_runtime` cannot write core tables; new tables additive and least-privilege grants verified on test DB.
- [ ] Frontend screens handle loading/empty/error/forbidden/NEEDS_DATA and show evidence; responsive/accessibility checks; no chart/framework dependency required.
- [ ] OpenAPI regenerated and contract tests updated; existing regression suites pass in future approved test run.
- [ ] Operations notes: how to trigger run (manual vs external scheduler per decision), backup/reporting, known limitations.

**Key risks (Phase 1):** demand-definition ambiguity (cancellations/returns/requestedDate); sparse/intermittent demand false confidence; existing data quality/coverage unknown; status filter survivorship in backtests; runtime roles/grants migration complexity; lack of scheduler on Windows. **Mitigations:** owner decision + data profiling; per-series fallback/NEEDS_DATA; no-leakage tests; reviewed SQL functions; start manual trigger.

---

## 5. Phase 2 — QR Stock Management (detailed)

**Goal:** mobile-friendly scan/identify/consult + guided navigation into existing authorized workflows; labels; no new authority from QR.

**Scope:** payload spec/labels (generation approach decision), `/scan` page (camera/USB/manual/paste), read-only `POST /api/v1/scan/resolve`, optional label endpoint or client-side generation after dependency review, guided prefill links to existing receipt/issue/transfer/count workflows, security tests. No automatic stock movements.

### 5.1 Proposed files (future/PROPOSED)

Backend (`apps/api`):

| File (PROPOSED) | Purpose |
|---|---|
| `src/scan/scan.module.ts` (new) | Module registration |
| `src/scan/scan.controller.ts` (new) | `POST /scan/resolve` (read-only; `AuthGuard`/`PermissionsGuard`; strict DTO); optional label generation endpoint only if server-side chosen |
| `src/scan/scan.service.ts` (new) | Parse/validate `stockflow://scan/v1/...`; resolve allow-listed entity types within token org; business-code manual resolution/ambiguity; permission-filtered context/actions; stock summary using existing available formula |
| `src/scan/scan.dto.ts` (new) | Strict one-of `payload`/`manual`, UUID/allow-listed types, length bounds, reject org ID/unknown fields |
| `src/scan/scan.spec.ts` + `test/scan.integration-spec.ts` (new) | Parser/unit + integration security matrix (two orgs, 401/403, malformed/forged/org spoof, no writes, permission-filtered actions) |
| `src/inventory/inventory.controller.ts` / related (modify only if adding missing detail reads) | Only if guided flow truly requires additive `GET /:id`/lookup endpoints; otherwise reuse existing list/detail contracts; label as separate approved API additions |
| Optional migration (only if approved label/event audit table/rate-limiter storage needed) | Prefer no new table; `AuditLog` for denied/suspicious events if retention approved; do not add demo/core writes |
| `docs/api/openapi.json` (regenerate) | Document scan endpoint(s) |

Frontend (`apps/web`):

| File (PROPOSED) | Purpose |
|---|---|
| `src/pages/ScanPage.tsx` (new) | Mobile-first scanner: camera (`getUserMedia`/`BarcodeDetector`, optional reviewed decode lib only if approved), USB keyboard-wedge capture (focus safety), manual entry, paste; result card; actions permission-filtered; debounce/abort; explicit loading/empty/error/forbidden/unsupported/permission-denied states |
| `src/lib/scanPayload.ts` (new) | Client parser only extracts raw payload/validates visible format hint before sending; no authorization logic |
| `src/components/ScanResultCard.tsx` (new) | Entity context, stock summary, warnings, allowed action links |
| `src/app/App.tsx`, `src/layouts/AppShell.tsx` (modify) | `/scan` route and mobile-visible nav shortcut gated by verified read permission(s) (or `scan.use` per decision) |
| Guided-flow prefill changes in existing pages (modify only as needed; e.g. procurement receipt, inventory movement/count, transfers, sales shipment) | Accept validated query params/state to prefill lines; still use existing forms, approvals, idempotency; no auto-submit; preserve existing behavior |
| Label generation/printing component (new, only if approved) | Render QR from allow-listed canonical payload; print layout; client-side lib vs server endpoint per decision |
| Tests: `ScanPage*.test.tsx`, `e2e/scan.spec.ts` (new) | States, manual/USB fallback, debounce, permission-gated actions, mobile viewport/accessibility, no auto-post; Playwright with test env/auth |

### 5.2 APIs, dependencies and acceptance

- New endpoints (PROPOSED): `POST /api/v1/scan/resolve` (required); optional `POST /api/v1/scan/labels` (or client-side lib). Might need additive `GET /:id` read endpoints for documents if existing contracts insufficient — must be verified and only added with same guards/org/OpenAPI/tests.
- Dependency review required for any QR encode/decode/camera/PDF-label library; prefer browser-native/manual path and minimal reviewed library; all local/offline, no external QR image service. No new DB table by default.
- Acceptance:
  - [ ] Payload spec versioned/allow-listed; no organization ID/secrets in payloads; server ignores/rejects client org fields.
  - [ ] `/scan` works via camera where supported, USB keyboard wedge, and manual entry with documented fallbacks; permission-denied/unsupported/damaged/ambiguous/not-found states handled without leaking cross-tenant existence.
  - [ ] Resolve strictly read-only within token org; permission-filtered context/actions; uniform 404 for out-of-org; rate-limit decision applied; denied/suspicious events audited per decision.
  - [ ] Every guided action navigates/prefills an existing workflow; existing RBAC/approvals/SoD/`Idempotency-Key`/audit remain enforced; tests prove scanning alone creates no movement/document.
  - [ ] Labels show human-readable code/name and valid QR for supported entities; generation permission-checked/bounded; no secrets.
  - [ ] Accessibility/responsive/Playwright tests; OpenAPI updated; existing regression suites pass in future approved test run.

**Key risks:** browser camera compatibility/permissions; QR library licensing/bundle; ambiguity of manual lot/serial codes; missing detail GET endpoints causing extra additive API scope; guided prefill touching existing pages could regress workflows (keep changes minimal and covered by existing tests). **Complexity:** M.

---

## 6. Phases 3–6 — Summaries (PROPOSED; not detailed file plans)

### Phase 3 — Supplier Invoice Intelligence (P2, XL)

- **Build:** additive invoice/line/extraction/match tables + permissions + local file storage + upload/list/detail/file/extract/update/match/validate/reject endpoints; local PDF text extraction, Tesseract OCR for scans, deterministic parsing/arithmetic, optional local Ollama fallback, confidence/evidence, three-way matching PO↔posted GRN↔invoice, duplicate detection, human validation screen (PDF viewer + fields + findings + audit), list screen.
- **Dependencies:** Phase 0 decisions (scope PDF-only/supplier-only default, storage/retention/AV policy, permissions/SoD, OCR/PDF tooling); existing supplier/PO/GRN data; no dependency on Phase 1/2.
- **Acceptance:** no automatic posting/payment/stock/PO changes; state machine only `DRAFT→EXTRACTION_PENDING→NEEDS_REVIEW→VALIDATED|REJECTED`; duplicate/exact blockers handled; upload/path/type/size and cross-tenant tests; matching/arithmetic/duplicate/prompt-injection tests; audit completeness; extraction accuracy measured on labeled local fixtures (no unmeasured promise); processing bounded and failure-safe; runtime role grants/least privilege verified.
- **Main risks:** largest scope; OCR/storage security/retention/privacy; Windows Tesseract/tool packaging; PDF parser security; matching tolerance/returns/quality nuances; queue/worker architecture absent; reviewer UX complexity. **Complexity:** XL.

### Phase 4 — Optional LightGBM Forecasting (P2, L)

- **Build:** offline Python CLI under `services/forecast/` (no public FastAPI), pinned dependencies/artifacts, feature/version metadata, training/backtest on exported/anonymized local data, output import through reviewed SQL function or narrow writer role; deterministic fallback when Python/ML unavailable; per-series adoption based on approved rule (≈≥10% pooled WAPE improvement across 4×7 windows with sufficient ≥90-day history and consistency guard); results displayed in existing backtest UI.
- **Dependencies:** Phase 1 complete and approved ML adoption rule (see [11](11-open-decisions.md)); sufficient eligible series observed in test/pilot; decision to accept Python/ops overhead and writer mechanism.
- **Acceptance:** no global ML override; no-leakage/reproducibility; adoption/fallback reasons stored; performance/memory measured; no network at train/infer; baseline-only operation still fully functional; security grants verified.
- **Main risks:** weak/erratic improvement on sparse data; ops complexity on Windows; overfitting/leakage; artifact management; may be rejected if backtest doesn't justify it. **Complexity:** L.

### Phase 5 — Local Ollama AI Assistant (P3, L–XL)

- **Build:** assistant module (`POST /assistant/chat` proposed, optional `/tools`), local Ollama client/config (pinned model, localhost binding), whitelisted read-only tools over existing services (product, stock, low-stock, expiring lots, movements, pending POs, supplier performance, transfer discrepancies, traceability; forecast/risk/reorder once available), server-side argument validation/permission/org enforcement, timeouts/single concurrency/limits/max iterations, audit, stateless first (conversation tables only if approved), chat UI with sources/tools/degraded states.
- **Dependencies:** Phase 0 decisions (permissions, model selection after benchmark, tool subset, persistence, timeouts); Phase 1 for forecast/risk/reorder tools (can ship assistant with existing-data tools before Phase 1 if needed); local Ollama installed/pinned by admin; Phase 3 not required (invoice tools only if Phase 3 exists and approved).
- **Acceptance:** local-only enforced/no cloud path; no SQL/DB/arbitrary HTTP/write tools; tool permission/org/argument tests incl. prompt injection/indirect injection/tool misuse/Ollama down/timeout/busy; every tool call audited; benchmark on Ryzen 5/16 GB Windows 10 recorded (latency/RAM/VRAM/quality/JSON reliability) with 3–4B CPU-first candidates and 7–8B only if measured safe; clear degraded UI; sources attached to answers.
- **Main risks:** hardware memory/latency on 16 GB with ERP stack; model tool-call/JSON reliability; prompt injection/indirect injection; operational support of Ollama/model updates; user over-trust (mitigate with source display/disclaimer). **Complexity:** L–XL.

### Phase 6 — Anomaly Detection, Smart Alerts, Data Quality, Unified Traceability (P3, L)

- **Build:** deterministic anomaly rules (negative stock/balance inconsistency, unusual movement, abnormal cost variation using `ProductCost`/`StockMovementCost`, over-receipt tolerance, transfer discrepancy aging, stale/expired reservations, repeated adjustments); data-quality checks (missing SKU/unit/min-max, invalid warehouse/location, unit mismatches, supplier info/PO price gaps, insufficient history/lead time, inconsistent stock ledger); `AlertRule`/`Alert` tables + permission-aware in-app alert feed (no email/push unless separately approved), acknowledge/dismiss with reason/dedupe; rule config API/UI; unified traceability UI composing verified genealogy/traceability APIs with explicit missing links. May ship read-only anomaly/data-quality endpoints earlier if useful, but full alert persistence/rules belongs here.
- **Dependencies:** Phase 1 risk/reorder logic; Phase 0 decisions on alert thresholds/permissions/retention/channels; Phase 2 optional for QR node; Phase 3 for invoice-chain nodes; Phase 5 optional if assistant should query alerts.
- **Acceptance:** evidence/formulas per anomaly; no false negative/auto-mutation; permission-aware filtering tests (no alert data to users lacking underlying permission); dedupe/ack/dismiss audited; no core ERP writes; data-quality explanations actionable; traceability labels unsupported links `MISSING`/`UNKNOWN`, respects document permissions; thresholds configurable/approved; alert precision evaluated in pilot (no invented target).
- **Main risks:** false positives eroding trust; historical stock reconstruction limits; alert flood/dedupe tuning; cost-variation data only partially in Prisma (`ProductCost`/`StockMovementCost` are SQL-only); scope creep into email/push/queue infrastructure; permission filtering complexity. **Complexity:** L.

---

## 7. Cross-phase dependencies and priority rationale

```text
Phase 0 (decisions/foundations)
  ├─► Phase 1 Forecast/Risk/Reorder (P0, top priority)
  │      ├─► Phase 4 Optional LightGBM (only if justified)
  │      ├─► Phase 5 assistant tools for forecast/risk/reorder (optional timing)
  │      └─► Phase 6 anomalies/alerts/data quality/traceability
  ├─► Phase 2 QR stock management (P1)
  │      └─► Phase 6 QR node in traceability (optional)
  ├─► Phase 3 Supplier invoice intelligence (P2)
  │      └─► Phase 6 invoice link in traceability; assistant invoice tool (optional)
  └─► Phase 5 Local Ollama assistant (can use existing report/inventory data tools before Phase 1)
```

Priority order follows business value/risk: trustworthy forecasting first (deterministic, cheap, high value), operational QR next (workflow efficiency without new authority), invoice intelligence (largest scope/security burden), optional ML only after evidence, local assistant after governance/catalogue readiness, then anomalies/alerts/traceability as cross-cutting operational maturity.

---

## 8. Reuse-or-Justify table (roadmap-level)

This complements the detailed table in [07-database-and-api-design.md](07-database-and-api-design.md) §7. Every proposed module/service/guard/permission/endpoint/table/migration below is mapped to inspected existing components.

| Proposed item (phase) | Inspected existing alternative | Reuse? | Justification if new | Smallest alternative | Key risk |
|---|---|---|---|---|---|
| `forecasts/` module, controller/service, baselines/backtest files (P1) | `reports` module (`reports.controller.ts`, `reports.service.ts`), `inventory` read endpoints | Guards/query style/org filter/limit patterns reused; forecast domain new | Reports return fixed aggregates; need 7-day per-series status/run/backtest persistence and coverage/fallback logic | Implement within `reports` module only if team strongly prefers fewer modules; still needs new run tables/logic | Mixing large new logic into reports could complicate existing report tests; separate module keeps boundaries clear |
| `intelligence/` risk/reorder services (P1) | `ReportsService` low-stock, expiring-lots, supplier-performance, transfer-discrepancies queries | Formulas/queries reused/extended where semantics match | Need combined indicators, structured rule IDs/formulas/evidence, reorder lead-time/open-PO logic not present | Add methods to `ReportsService` and thin `intelligence` controller; avoid duplicating SQL formulas | Duplicate/divergent formulas if not factored carefully |
| 4 forecast tables + additive migration + SQL write functions (P1) | 24 migrations, `AuditLog`, `IdempotencyRecord`, stock tables; no forecast storage | Existing migration/grant/function/audit/idempotency patterns reused; tables new | No existing table stores per-series forecast points/backtest metrics/status/coverage | Could store JSON outputs in one table initially, but loses per-series query/index/constraints; 4-table design is small and queryable | Migration/grant scope; keep additive and least privilege |
| Reuse `AuthGuard`/`PermissionsGuard`, existing idempotency/audit utilities | Verified existing guards, `common` idempotency, `AuditService`/`append_inventory_audit` | **Yes — reuse, no new guard** | New auth/authz system unnecessary and risky | Apply decorators/middleware to new controllers; call helper patterns in SQL functions | Divergent operation names/idempotency semantics if careless |
| `forecasts.run` permission; propose reusing `reports.read` for reads (P1) | Existing permission seeding migrations + `RolePermission` | Existing read permission reused for initial reads | Triggering runs is a new action not covered by read permission; no existing scheduled/batch permission fits | Could reuse `reports.manage`? Not verified/appropriate; explicit new permission is safer; `forecasts.read` deferred | Permission seeding/role assignment overhead; documented open decision |
| `scan/` module + `/scan` page (P2) | Inventory read services, frontend `api.ts`/design system/AppShell | API client/guards/CSS reused; scanner/QR absent | No scan/QR capability exists | Minimal manual-entry/USB scan page first, camera enhancement after; stateless resolve | Browser/camera compatibility; avoid overbuilding label system |
| Optional QR/label library (P2) | No QR/PDF libs in either package.json | No | QR generation/scanning requires code/library | Use browser-native `BarcodeDetector` where available + manual/USB fallback; add minimal reviewed lib only if needed | Dependency/offline/Windows/license/bundle review |
| `SupplierInvoice*`/extraction/match tables, `invoice-intelligence` module, storage/OCR/parsing (P3) | Supplier/PO/GRN tables and purchasing service; upload/OCR/storage/PDF absent | Existing supplier/PO/GRN reads, guards, validation/audit/idempotency patterns reused | No invoice domain/storage/OCR exists; cannot safely reuse PO tables | Separate additive tables + local storage; defer Ollama fallback/PDF viewer enhancements until core deterministic flow works | Largest security/ops surface; needs retention/AV/worker decisions |
| `invoices.read/manage/validate` permissions (P3) | Existing permission system | Pattern reused | No existing permission semantically fits invoice documents; generic `purchasing.read` too broad for files/validation | Could reuse `purchasing.read`/`purchasing.manage` initially, but least privilege favors new codes; SoD separation needs distinct validate code | Permission assignment/admin UI work; documented open decision |
| Optional Python `services/forecast/` CLI (P4) | No Python/service infra in repo | No | Only needed for optional LightGBM; Phase 1 deterministic TS baseline works without it | Skip Phase 4 entirely if backtests don't justify ML or ops overhead; or implement lightweight local script run outside app | Ops/dependency/model artifact burden; must remain optional |
| `ai-assistant/` module, Ollama client, tool registry, chat page (P5) | Existing services/reports/inventory as tool backends; auth/guards/API client/CSS | Reuse services/auth/UI patterns; no AI/Ollama/chat exists | Need constrained orchestration, local model client, tool allow-list/audit/limits | Start stateless with 5–8 read-only tools over existing services; add forecast/risk tools after P1; no persistence/RAG | Hardware reliability/prompt injection/ops support; keep scope narrow |
| `assistant.use` permission (P5) | Existing permission system | Pattern reused | Explicit opt-in for AI capability; no existing permission fits | Reuse a broad read permission + org setting, but explicit code gives control/audit clarity | Extra admin assignment step; documented open decision |
| `AlertRule`/`Alert` tables, alerts module/UI, rule permissions (P6) | Reports/inventory queries + `AuditLog`; `OrganizationSettings` only currency/timezone/locale | Query/audit/guard patterns reused; alert state/config absent | Persistent alerts need acknowledgement/dedupe/rules/config not available elsewhere | Compute anomalies/data-quality read-only first; add alert tables only when ack/dismiss workflow is in scope; no email/push | Alert spam/retention/permission filtering complexity |
| Additional `GET /:id` detail endpoints if QR-guided flows need them (P2 conditional) | Existing OpenAPI: many operational modules only list/create/actions, transfer/transportation have GET by id | Existing detail endpoints reused where present | Some documents lack verified `GET /:id`; guided screen may need minimal read detail | Use existing list/filter contracts if sufficient; otherwise add minimal additive read endpoints reusing guards/DTO conventions | Extra API surface/contract tests; don't fake existing endpoints |

---

## 9. Definition of Done for each future phase

- [ ] Owner decisions for the phase approved/recorded in [11-open-decisions.md](11-open-decisions.md) (or updated decision log).
- [ ] Additive migration(s) reviewed: constraints, composite org FKs, indexes, grants to `stockflow_runtime` (SELECT only where needed), reviewed `SECURITY DEFINER` functions (or approved narrow role), no historical migration edits, no core ERP table schema/data mutation beyond what is explicitly approved.
- [ ] APIs implemented with existing guards/guards/permissions/strict DTOs/idempotency/audit/error envelope; OpenAPI regenerated and contract tests updated; all new APIs/schemas documented.
- [ ] Backend unit/integration/security tests cover matrix in [09-security-and-testing.md](09-security-and-testing.md) relevant to phase; existing suites pass in a future approved test run (not executed in this doc mission).
- [ ] Frontend screens/states/responsive/accessibility/audit/demo indicators implemented per [08-frontend-ux.md](08-frontend-ux.md); permission codes verified; no fake data.
- [ ] No automatic stock/accounting/payment/PO writes; tests assert non-automation; demo isolation guaranteed or feature marked `BLOCKED`.
- [ ] ML/Ollama/OCR failure fallbacks tested; local-only constraints verified; no cloud/network hidden path.
- [ ] Performance/reliability measured where relevant (no unmeasured claims); operational runbook/retention/backup notes updated; residual `UNKNOWN` items documented.

---

## 10. Deliverables status (updated after policy-neutral implementation pass)

| Item | Status |
|---|---|
| Complete 13-document blueprint in `docs/stockflow-intelligence-suite/` | Delivered and updated with real implementation evidence |
| Code/schema/migration/test changes | Policy-neutral foundation implemented: `apps/api/src/forecasts/*` (+2 unit specs), `test/helpers/demand-fixtures.ts`, `test/forecasts-readiness.integration-spec.ts`, `apps/web/src/pages/IntelligencePage.tsx` (+test), route/nav wiring, controller-list test updates, regenerated `docs/api/openapi.json`. **No schema/migration/historical-migration change; no policy approval.** |
| Test execution (2026-12-28) | Passed: API unit `pnpm test` (49 tests), API `pnpm typecheck`; web `pnpm test` (12 tests), web `pnpm build`; targeted integration via `jest.integration.config.cjs` directly (not `prepare-test-db.mjs`): `forecasts-readiness` (4 tests), `openapi-contract` (3 tests), `s1-security-route-audit` + `s4j-reports` (5 tests). Both test URLs verified as localhost:5433 `stockflow_test` before DB access; credentials not printed. |
| Implementation phases 0-6 | Phase 1 `PARTIALLY_IMPLEMENTED` (policy-neutral prerequisites only); owner decisions D-01/D-02/D-03/D-05 and full phases 0-6 remain `PROPOSED`/`BLOCKED` |
