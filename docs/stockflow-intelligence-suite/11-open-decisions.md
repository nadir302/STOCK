# 11 — Open Decisions

**Status:** Consolidated register of unresolved business/technical decisions for the proposed StockFlow 360 Intelligence Suite. No decision below is approved unless an owner explicitly records approval later.
**Purpose:** each decision lists the question, recommended default (PROPOSED), alternatives, consequences, affected documents and the owner/approver needed. Implementation must not silently assume a default.
**Companion documents:** [Product specification](02-product-specification.md) · [AI architecture](03-ai-intelligence-architecture.md) · [QR](04-qr-stock-management.md) · [Invoice](05-invoice-intelligence.md) · [Assistant](06-ai-assistant.md) · [Database & API](07-database-and-api-design.md) · [Roadmap](10-implementation-roadmap.md)

---

## 1. Decision status overview

| ID | Area | Blocking before | Status |
|---|---|---|---|
| D-01 | Demand definition | Phase 1 implementation starts | OPEN — default proposed |
| D-02 | Minimum history / zero-demand policy | Phase 1 forecast output | OPEN — default proposed |
| D-03 | Backtest windows / ML adoption rule / sparse-demand rule | Phase 1 backtest; Phase 4 adoption | OPEN — default proposed |
| D-04 | Stock risk thresholds & safety stock/review period | Phase 1 risk/reorder full rollout | OPEN — default proposed |
| D-05 | Observed lead-time / open PO / returns semantics | Phase 1 reorder accuracy | OPEN — default proposed |
| D-06 | Scheduler/batch mechanism on Windows | Phase 1 run automation | OPEN — manual trigger proposed first |
| D-07 | Forecast/Python writer DB role vs SQL functions | Phase 1 writes; Phase 4 ML | OPEN — SQL functions default; narrow role only if direct batch writer |
| D-08 | Permission model (reuse `reports.read` vs new `forecasts.read`, `scan.use`, `assistant.use`, invoice codes, alerts codes) | Phase 1+ migration seeding | OPEN — reuse reads; minimal new action codes proposed |
| D-09 | Demo data persistence/isolation approach | Any demo UI/evaluation | OPEN — external/test fixtures only unless dedicated isolated storage approved; in-app demo `BLOCKED` otherwise |
| D-10 | QR payload format/label content & printing side | Phase 2 | OPEN — UUID URI v1; client label generation initially proposed |
| D-11 | QR/PDF/image libraries and barcode decoder dependency | Phase 2/3 | OPEN — native browser + manual/USB first; reviewed minimal libs |
| D-12 | Scan permission, rate limits, audit retention | Phase 2 | OPEN — reuse read perms; modest rate limit; denied-only audit initially |
| D-13 | Guided QR flow scope and missing by-ID GET endpoints | Phase 2 | OPEN — start consult + one/two workflows after verifying existing contracts |
| D-14 | Invoice scope (supplier only vs customer too; PDF vs images) | Phase 3 | OPEN — supplier AP invoices, PDF-first proposed |
| D-15 | Invoice retention, storage, encryption, malware scanning | Phase 3 production | OPEN — local opaque storage, strict access, AV/local scan required before production or owner accepts documented risk |
| D-16 | OCR/PDF tooling and optional Ollama fallback defaults | Phase 3 | OPEN — deterministic text/OCR first; Ollama fallback disabled until benchmarked |
| D-17 | Invoice confidence thresholds, required fields, blocking rules, duplicate override policy | Phase 3 validation flow | OPEN — all low-confidence/duplicate/blocker invoices need human review; override requires permission+reason+audit if enabled |
| D-18 | Matching tolerances, returns/quality treatment, currency/tax handling, SoD uploader vs validator | Phase 3 matching | OPEN — exact flags, no FX conversion, SoD separation recommended |
| D-19 | Assistant permission/model/tool catalogue/persistence/limits | Phase 5 | OPEN — `assistant.use`; 3–4B CPU-first after benchmark; stateless; every tool call audited; conservative limits |
| D-20 | Ollama hardware benchmark, selected model/digest, context/timeout/memory budget, service ops | Phase 5 | OPEN — measure on Ryzen 5/16 GB Windows 10; GPU/VRAM `UNKNOWN`; no unmeasured claims |
| D-21 | RAG/vector database | Not planned | DEFERRED — no corpus/use case; separate approval required |
| D-22 | Alert thresholds, channels, permissions, persistence timing | Phase 6 (or earlier for stock alerts) | OPEN — in-app feed only; no email/push; deterministic rules; permission-aware |
| D-23 | Zero/negative stock & cost-variation anomaly definitions / dismissal workflow | Phase 6 | OPEN — DB constraints usually prevent negative; define anomaly/ack/dismiss policy when implementing |
| D-24 | RLS adoption | Not planned | DEFERRED — no RLS verified; org-filter/service tests mandatory |
| D-25 | Frontend chart/PDF viewer/route naming decisions | Phases 1–3 | OPEN — tables/CSS first; native PDF initially; route names proposed in [08](08-frontend-ux.md) |
| D-26 | Pre-existing admin frontend mismatch (`admin.*` and invite payload) | Not in scope; separate fix | OUT OF SCOPE — documented in audit; do not copy into new UI |

---

## 2. Detailed decision records

### D-01 — Demand definition

- **Question:** What exactly counts as daily demand per product × warehouse for forecasting and backtesting?
- **Recommended default:** (PROPOSED, see [02](02-product-specification.md) §6 and [03](03-ai-intelligence-architecture.md) §3) quantity = `SalesOrderLine.orderedQuantity` for order statuses `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`; demand date = `COALESCE(requestedDate, createdAt)` converted to `OrganizationSettings.timezone`; warehouse = `SalesOrderLine.sourceWarehouseId`; exclude `DRAFT`, `PENDING_APPROVAL`, `CANCELLED`; do not deduct customer returns; product scope `ACTIVE` by default.
- **Alternatives:** use shipped quantity from posted `SalesShipmentLine` (fulfilled demand); use net demand minus `CustomerReturnLine`; use `createdAt`/`approvedAt` as demand date; count `PENDING_APPROVAL` orders; allocate by shipment warehouse instead of source warehouse.
- **Consequences:** ordered qty captures committed demand earlier but may include orders later cancelled after status change historical issues; shipped qty reflects fulfilment but lags/understates unmet demand; requestedDate is nullable/future/backdated so fallback matters; excluding cancellations retroactively can create survivorship bias in backtests; customer returns are technically joinable back to the original order/product/warehouse but netting and date attribution are undecided (`13-demand-policy-and-fixture-review.md` §3.3). Must be displayed in forecast metadata (`definitionVersion`) and documented in backtest limitations.
- **Evidence note:** The audited read-only [history-check.sql](history-check.sql) measures `requestedDate` only, with no `createdAt` fallback; this conflicts with the proposed default above and is not reconciled or approved. `SalesOrderStatus.CLOSED` is included in the script but has no public transition (DEF-25). See [13-demand-policy-and-fixture-review.md](13-demand-policy-and-fixture-review.md) for the option comparison and fixture acceptance criteria. The implemented readiness endpoint (`GET /api/v1/forecasts/readiness`, `apps/api/src/forecasts/forecasts.service.ts`) uses the same measurement-only status/date facts labelled `MEASUREMENT_ONLY_V1_UNAPPROVED` and forces `NEEDS_DATA`/`DEMAND_POLICY_NOT_APPROVED`; it does not approve or apply any option above.
- **Affected documents:** 02, 03, 07 (metadata/fields), 08 (explanation/UI), 09 (tests), 10 (Phase 1), 13 (policy/fixture review).
- **Owner approval:** Product Owner with Operations/Finance; technical confirmation by Backend Lead.

### D-02 — Minimum history, viable coverage and zero-demand policy

- **Question:** What is the minimum continuous history for any numeric forecast, and how should genuinely zero demand differ from missing/incomplete coverage?
- **Recommended default:** (PROPOSED) any numeric forecast requires ≥ **28 consecutive days** ending at origin with ≥4 complete weekly cycles; ML eligibility requires ≥ **90 continuous days** plus 4 complete windows; with complete coverage of at least **28 consecutive days**, an `ACTIVE` product, and zero total demand → `NO_OBSERVED_DEMAND` with explicit 0 label; otherwise fewer than 28 consecutive days, incomplete coverage, inactive product, or missing warehouse/unit → `NEEDS_DATA` with reasons; never show fabricated zero for missing data. The 90-day threshold applies only to ML eligibility and does not apply to `NO_OBSERVED_DEMAND`.
- **Alternatives:** stricter 90-day minimum for all numeric forecasts; lower 14-day minimum for pilot; treat all zero-sales days within org history as zero regardless of product lifecycle; hide zero-demand series entirely.
- **Consequences:** higher thresholds reduce misleading sparse-series forecasts but produce more `NEEDS_DATA` results; lower thresholds generate more numbers with weaker reliability; zero-demand handling affects inventory investment decisions; must store `dataCoverage`/`fallbackReason` and surface in UI.
- **Affected:** 02, 03, 07, 08, 09, 10.
- **Owner:** Product Owner + Data/Analytics Lead.

### D-03 — Backtest protocol, ML adoption rule and sparse-demand handling

- **Question:** When may LightGBM replace deterministic baselines per series, and how are sparse/intermittent series handled?
- **Recommended default:** (PROPOSED) 4 non-overlapping rolling-origin windows × 7 days, no leakage; metrics WAPE/MAE/bias (WAPE/bias null if actual sum = 0); ML eligible only with ≥90 continuous days and 4 complete windows; adopt per series only if pooled relative WAPE improvement vs best deterministic baseline is **≥10%** and consistent across windows (proposed guard: improvement in ≥3 of 4 windows and no window degradation >10% relative); otherwise deterministic baseline/fallback with reason. Sparse series below an approved nonzero-demand-day ratio (e.g. <20% nonzero days) stay baseline-only or `NEEDS_DATA` until benchmarked.
- **Alternatives:** any pooled WAPE improvement >0; require improvement in all 4 windows; global model selection; allow ML on shorter history; use different holdout horizon (e.g. 14 days).
- **Consequences:** ≥10% guard reduces risk of overfitting/noise but may reject marginal ML benefits; consistency guard can block models that help on average but hurt one window; sparse rule avoids overconfident ML on intermittent demand; Phase 4 may be cancelled if no series pass.
- **Affected:** 02, 03, 07 (evaluation tables), 08 (backtest panel), 09 (tests), 10 (Phase 4).
- **Owner:** Product Owner + Data/Analytics Lead (technical sign-off).

### D-04 — Stock risk thresholds, safety stock and review period

- **Question:** Which risk thresholds/safety-stock/review-period inputs are approved, especially where schema fields are absent?
- **Recommended default:** (PROPOSED) shortage uses existing `Product.minStockLevel` when set; forward stockout from forecast only when numeric status; overstock uses `maxStockLevel` when set or days-of-supply > 60 days (configurable); slow-moving 60 days no outbound, dead stock 180 days (configurable); repeated-shortage and abnormal-variation thresholds configurable per org/pilot; `safetyStock = 0` initially unless owner configures via existing min level or a future additive field/decision; review period default 7 days configurable. No threshold is hard-coded as business truth; all displayed with rule/formula.
- **Alternatives:** add `Supplier.leadTimeDays`, `Product.safetyStock`, `Product.reviewPeriodDays` columns via additive migration (needs owner approval and migration); derive safety stock statistically from demand variability/service level; use fixed 30-day slow-moving; disable risk indicators until configured.
- **Consequences:** missing min/max levels produce fewer actionable alerts/`UNKNOWN`; statistical safety stock needs more data/parameters; 0 safety stock may under-protect during lead-time variability; adding columns expands migration scope.
- **Affected:** 02, 03, 07 (possible future columns/rules), 08, 09.
- **Owner:** Operations/Inventory Director with Product Owner.

### D-05 — Observed lead time, open PO and returns matching semantics

- **Question:** How is supplier lead time derived, and which PO/receipt/return quantities define open supply and net receipts?
- **Recommended default:** (PROPOSED, [03](03-ai-intelligence-architecture.md) §6) observed lead time = median `GoodsReceipt.postedAt − PurchaseOrder.approvedAt` (fallback `submittedAt`/`createdAt`) over posted receipts linked to non-cancelled POs within 180 days; require ≥3 observations at product/supplier or supplier level else `UNKNOWN` and explicit assumption; open PO quantity = non-cancelled `APPROVED`/`PARTIALLY_RECEIVED` POs `max(0, ordered − received − returned)` per product/destination warehouse (verify `returnedQuantity` behavior in implementation); safety stock default 0; review period configurable (default 7 days); committed open sales orders may be shown separately to avoid double counting with forecast.
- **Alternatives:** use `PurchaseOrderLine.expectedDate − approvedAt` as promised lead time (measures supplier promise, not actual); add supplier lead-time master field (requires migration/decision); use mean after outlier trimming; include draft/pending POs.
- **Consequences:** actual lead time may be skewed by partial receipts/payment/warehouse backlog; low observation counts yield `UNKNOWN` suggestions; open PO formulas depend on exact return/reversal semantics; no lead-time field means no manually maintained promise until decided.
- **Affected:** 03, 07 (response metadata), 08, 09.
- **Owner:** Procurement Lead + Product Owner.

### D-06 — Scheduler/batch execution on Windows

- **Question:** How are forecast runs, invoice extraction jobs and alert evaluations triggered in the target local/Windows environment?
- **Recommended default:** (PROPOSED) Phase 1 allows manual API trigger (`POST /forecasts/runs`) and an approved external local scheduler (Windows Task Scheduler or server cron equivalent) invoking a bounded script; no new queue framework until needs justify it; idempotent `runKey` prevents duplicate runs. If external worker required, use a minimal CLI/HTTP trigger to authenticated internal endpoint (no public bind).
- **Alternatives:** NestJS `@nestjs/schedule` in-process cron (new dependency; single instance only); BullMQ/Redis queue (new infrastructure dependency); no scheduling (manual only initially).
- **Consequences:** external scheduler has ops/monitoring burden and credential handling risk; in-process cron adds dependency and duplicates if multi-instance; queue adds infrastructure but robust retries. Must not store secrets in task command lines/logs.
- **Affected:** 03, 05, 07, 10.
- **Owner:** Tech Lead/Operations with Security review.

### D-07 — Forecast writer DB role vs SQL functions

- **Question:** How should NestJS/Python batch components write forecast/invoice/alert data while preserving `stockflow_runtime` read-only constraints?
- **Recommended default:** (PROPOSED) use reviewed `SECURITY DEFINER` SQL functions owned by migration role with explicit org/state/idempotency/audit checks and `GRANT EXECUTE` to `stockflow_runtime`; no direct INSERT/UPDATE grants to `stockflow_runtime`. Add narrow `stockflow_forecast_writer` only if an external Python CLI must write directly and cannot call the import function; that role gets least-privilege INSERT/UPDATE only on forecast tables and separate secret.
- **Alternatives:** grant table writes directly to runtime role (rejected — weakens verified security model); create a general app writer role (broader risk); have Python call an internal authenticated NestJS import endpoint (adds service/credential complexity but avoids new DB role).
- **Consequences:** defining/auditing SQL functions takes effort; direct writer role adds credential/rotation/ops burden and another privilege surface. Must preserve runtime role assertion and verify grants in tests.
- **Affected:** 03, 05, 07, 09, 10.
- **Owner:** Backend Lead + Security/DBA.

### D-08 — Permission model for new capabilities

- **Question:** Should new read capabilities reuse existing read permissions or introduce new codes, and which new action permissions are required?
- **Recommended default:** (PROPOSED) reuse `reports.read` for Phase 1 read-only forecast/risk/reorder/anomaly/data-quality endpoints; add only `forecasts.run` (trigger), `invoices.read`, `invoices.manage`, `invoices.validate` (with uploader/validator SoD option), `assistant.use`, `alerts.read`, `alerts.manage`, `alerts.configure`; reuse existing module read perms (`inventory.read`, `products.read`, `warehouses.read`, etc.) for scan resolve/actions instead of `scan.use` by default; optionally split `forecasts.read`/`scan.use` later.
- **Alternatives:** introduce `forecasts.read` and `scan.use` immediately; reuse broad `purchasing.read`/`purchasing.manage` for invoices (less least-privilege); one generic `intelligence.read`; derive all from existing roles.
- **Consequences:** fewer new codes reduce admin burden but make fine-grained separation harder; new codes need permission-seeding migration and explicit role assignment (not auto-granted without decision); clients/nav must use exact verified codes.
- **Affected:** 02, 04, 05, 06, 07, 08, 09, 10.
- **Owner:** Product Owner + Security/Admin.

### D-09 — Demo data storage and isolation approach

- **Question:** How should synthetic demo data be stored/shown so it never contaminates real ERP records, KPIs or reports?
- **Recommended default:** (PROPOSED) no synthetic rows in core ERP tables (`SalesOrder*`, `StockMovement`, `StockBalance`, `GoodsReceipt`, `PurchaseOrder`, `SupplierInvoice`, etc.); keep synthetic evaluation data in test fixtures/external datasets only unless a separately isolated demo dataset/schema with `isDemo=true`, `dataSource='DEMO_SYNTHETIC_V1'`, `demoRunId` is designed/reviewed; APIs include metadata; UI shows persistent DEMO banner/badge; real KPI queries exclude demo; per-run deletion; if in-app demo cannot guarantee isolation, mark demo capability `BLOCKED` and omit it.
- **Alternatives:** dedicated demo schema/tables in same DB (needs migrations/grants and join safeguards); separate local demo database; client-side-only synthetic fixtures for UX demo with explicit non-production label (no backend claims); no demo capability.
- **Consequences:** strict isolation limits convenient "demo tenant" mixed into core ERP data; separate dataset requires extra plumbing but protects real decisions/audits; any compromise violating core-table separation is unacceptable.
- **Affected:** all docs, especially 02, 03, 07, 08, 09.
- **Owner:** Product Owner + Tech Lead + Security.

### D-10 — QR payload, labels and printing

- **Question:** What exact QR payload format and printed label contents should be implemented?
- **Recommended default:** (PROPOSED, [04](04-qr-stock-management.md) §3–4) canonical URI `stockflow://scan/v1/<entityType>/<entityId>` (allow-listed types, UUID IDs, no org/token/quantity/price); display hints optional and untrusted; labels show human code/name + QR; initial label types product, lot, serial, warehouse, location, supported documents; no secrets/PII; manual entry supports typed business codes with ambiguity handling.
- **Alternatives:** payload using business code instead of UUID (human-friendly but codes can change/reuse? uniqueness scoped); JSON payload (larger, parsing complexity); URL deep link to web host (binds deployment origin, may leak host in label; still requires auth); signed payload (unnecessary complexity since server re-authorizes).
- **Consequences:** UUID payloads are stable but not human-typable (manual entry path needed); business-code payloads are friendlier but may resolve ambiguously (lot/serial/product scoping); label content affects printing size and privacy.
- **Affected:** 04, 07 (scan endpoint), 08 (scanner/labels), 09.
- **Owner:** Operations/Warehouse Lead + Product Owner.

### D-11 — Frontend QR/label/PDF/scanner libraries

- **Question:** Which new frontend libraries (QR generation/decoding, camera scanning, PDF viewing) are approved given currently none are installed?
- **Recommended default:** (PROPOSED) Phase 2 use browser-native `getUserMedia` + `BarcodeDetector` where available, USB keyboard wedge, manual entry, and paste first; add a single reviewed minimal local QR generation lib (or server-side generation) only if needed; Phase 3 start with native browser PDF display/download and add local PDF.js-style viewer only if native viewer is inadequate. No external QR/PDF online services; no chart lib for Phase 1 tables.
- **Alternatives:** add `@zxing/browser`/QRCode lib upfront; add PDF.js viewer upfront; server-side QR/PDF generation (one backend lib, consistent output); chart library in Phase 1.
- **Consequences:** browser-native APIs not supported everywhere (fallback essential); adding libs needs license/offline/bundle/security review; server generation centralizes output but adds backend dependency; charts are nice-to-have not required for honest data.
- **Affected:** 04, 05, 07, 08, 10.
- **Owner:** Frontend Lead + Tech Lead.

### D-12 — Scan permission, rate limits, audit retention

- **Question:** What permission governs scan resolve, what rate limit applies, and which scan events are audited/retained?
- **Recommended default:** (PROPOSED) reuse existing read permissions and permission-filtered action projection (no `scan.use` initially per D-08); lightweight per-user/IP rate limit (proposed 30–60 req/min, configurable); audit denied/cross-tenant/suspicious attempts plus optional aggregate telemetry, avoid logging every successful read indefinitely; choose retention period with privacy/ops review.
- **Alternatives:** new `scan.use`; no rate limit initially; audit every resolve; store detailed `ScanEvent` table (requires retention design).
- **Consequences:** no rate limit risks enumeration/DoS; excessive audit can bloat `AuditLog`; auditing only denials reduces forensic visibility of usage; retention must be defined before storing high-volume events.
- **Affected:** 04, 07, 09.
- **Owner:** Security Lead + Operations.

### D-13 — Guided QR workflow scope and missing detail endpoints

- **Question:** Which guided workflows ship in Phase 2, and how do we handle operational documents lacking verified `GET /:id` endpoints?
- **Recommended default:** (PROPOSED) start with read-only stock consultation + one/two highest-value guided flows after contract verification; use existing list/filter endpoints or minimal additive `GET /:id` read endpoints (same guards/org/OpenAPI/tests) only if necessary; never fake missing detail contracts; all writes remain in existing workflows.
- **Alternatives:** add all guided flows at once (larger regression risk); deep-link only without prefill; add broad detail DTOs returning excessive data.
- **Consequences:** fewer initial flows may require manual entry; additive read endpoints expand API/security surface; poor prefill reduces scanner value.
- **Affected:** 04, 07, 08, 10.
- **Owner:** Operations Lead + Backend Lead.

### D-14 — Invoice scope and accepted formats

- **Question:** Are invoices limited to supplier accounts payable, and which upload formats are allowed?
- **Recommended default:** (PROPOSED) supplier invoices only, PDF-first (digital PDF + scanned PDF via OCR); images only if owner explicitly requires and storage/OCR impact accepted; customer invoices (AR) out of scope. Bound size/pages to be confirmed (proposal ≤20 MB proposed, page limit TBD).
- **Alternatives:** support customer invoices too (requires customer master/sales matching); accept images directly; accept e-invoice XML/UBL (new parser scope); allow other formats later.
- **Consequences:** PDF-first covers most AP docs; scanned images embedded in PDFs handled by OCR; direct image upload adds attack/format surface; AR scope would need separate design/matching.
- **Affected:** 02, 05, 07, 08, 10.
- **Owner:** Finance/AP Lead + Product Owner.

### D-15 — Invoice storage, retention and malware scanning

- **Question:** Where/how are invoice files stored, for how long, who can access/delete them, and is antivirus scanning required before production?
- **Recommended default:** (PROPOSED) local opaque storage outside web root (per-org directory/key), OS permissions restricted, generated filenames, SHA-256 hash, strict auth/org checks on streaming; define retention/deletion policy with Finance/legal/privacy; local malware scanning (or documented compensating control) required before production — no AV exists today so this is a release gate unless risk formally accepted; no raw sensitive text in logs/audit; consider encryption at rest.
- **Alternatives:** store in PostgreSQL bytea (transactional/backup simpler, DB size/performance/encryption implications); object storage local server; shorter retention with archival export; accept risk without AV for local single-user closed network (must be explicit documented security acceptance).
- **Consequences:** filesystem backups/restore/permissions must be managed; DB storage increases DB volume and requires grant/storage rework; privacy obligations for bank details/personal data; AV gap is a real production risk for untrusted uploads.
- **Affected:** 05, 07, 09, 10.
- **Owner:** Security Lead + Finance/AP + Operations.

### D-16 — OCR/PDF tooling and Ollama fallback for invoices

- **Question:** Which local PDF text/OCR tools are used, and is local Ollama extraction fallback enabled by default?
- **Recommended default:** (PROPOSED) local text extraction library or Poppler `pdftotext` (candidate, evaluate offline licensing/Windows packaging), local Tesseract OCR for scanned pages, deterministic parsing/arithmetic; optional local Ollama fallback **disabled by default** until hardware/model benchmark and field-accuracy tests pass; fallback only proposes fields from bounded text, strict schema-validated, low confidence, human review always.
- **Alternatives:** enable Ollama fallback immediately; use Python-based extraction stack (e.g. PyMuPDF/Tesseract bindings) as CLI; no Ollama fallback ever (deterministic-only); different OCR engine.
- **Consequences:** Tesseract/Poppler Windows packaging and CPU time need testing; lib licensing/security review; Ollama fallback adds server memory/performance pressure on 16 GB machine and injection surface; deterministic-only is simpler/safer but may handle noisy scans worse.
- **Affected:** 05, 06, 07, 09, 10.
- **Owner:** Tech Lead + Finance/AP.

### D-17 — Invoice confidence, required fields, blockers and duplicate override

- **Question:** What confidence thresholds/required fields gate validation, which findings are blockers, and can duplicates be overridden?
- **Recommended default:** (PROPOSED) validation requires human action always; required fields missing or `UNEXTRACTED`/`CONFLICT` force `NEEDS_REVIEW`; exact duplicate `(supplier, normalized invoice number)` or duplicate file hash is a `BLOCKER` by default; blockers prevent `VALIDATED` unless an authorized override permission exists with mandatory reason + audit; low-confidence fields are highlighted and require reviewer confirmation/correction; field confidence scores/bands and blocking policy stored.
- **Alternatives:** allow validation with warnings only; no duplicate override ever; allow override by any `invoices.validate` holder without separate permission; auto-accept high-confidence digital invoices without human review (rejected under current safety principle).
- **Consequences:** strict blockers may slow AP processing; override capability needs careful permission/audit/SoD; auto-validation would increase risk and conflict with human-validation requirement.
- **Affected:** 05, 07, 08, 09, 10.
- **Owner:** Finance Controller + Product Owner.

### D-18 — Three-way matching rules, tolerances, returns/quality, FX/tax and SoD

- **Question:** What exact tolerances and quantity semantics govern matching, and must uploader differ from validator?
- **Recommended default:** (PROPOSED) compare invoice vs PO ordered price/currency and cumulative invoiced vs posted non-reversed GRN received quantity; show gross and net of returns; quantity/price tolerances default zero or very small (e.g. quantity tolerance 0, price absolute/relative tolerance configured by Finance; tax arithmetic tolerance ±0.01 per currency minor unit); currency mismatch is blocker unless exact same currency; no FX conversion (repository has no FX engine); PO lines have no verified tax fields so tax comparison limited to invoice arithmetic/reviewer evidence; quality context shown, default match counts posted received quantities with a quality warning if relevant; recommend SoD: uploader cannot validate own invoice if owner requires (enforce via permission/role policy).
- **Alternatives:** allow percentage quantity tolerance (e.g. 2% over-receipt matching PO `overReceiptTolerance`); count only quality-released receipts; net out supplier returns against received qty; allow FX conversion with manually supplied rate (new feature); allow same user upload/validate.
- **Consequences:** zero tolerance may flag rounding/minor partial deliveries; using `overReceiptTolerance` aligns with existing PO tolerance but must be applied consistently; excluding non-released quality receipts could delay matching; FX/tax gaps must be disclosed; SoD adds staffing constraints for small teams.
- **Affected:** 05, 07, 08, 09, 10.
- **Owner:** Finance Controller + Procurement Lead + Security.

### D-19 — Assistant permission, tool catalogue, persistence and limits

- **Question:** What tools can users access in the first assistant release, is chat persisted, and what exact limits apply?
- **Recommended default:** (PROPOSED, [06](06-ai-assistant.md)) `assistant.use` permission required; stateless chat initially (no conversation tables unless approved); tool catalogue limited to whitelisted read-only tools over existing data (product, stock balance, low stock, expiring lots, recent movements, pending POs, supplier performance aggregates, transfer discrepancies, traceability) plus forecast/risk/reorder tools once Phase 1 exists; max 3 tool iterations; proposed bounds to validate: 4,000-char input, ~600–800 output tokens, ≤50 rows/~8 KB per tool result, timeouts connect 5 s/generation 60 s/total 90 s; audit every tool call/denial/response outcome with bounded metadata; no RAG.
- **Alternatives:** persist conversations (privacy/retention needed); add write/draft tools (rejected for read-only phase); include cost/invoice tools earlier only with permissions; different limits after benchmark; disable assistant until Phase 1 tools exist.
- **Consequences:** stateless chat lacks history continuity; strict bounds/iterations may limit complex questions; broad tool catalogue increases injection/leakage surface; audit volume grows with every tool call; model quality unknown until benchmark.
- **Affected:** 06, 07, 08, 09, 10.
- **Owner:** Product Owner + Security Lead + Tech Lead.

### D-20 — Ollama hardware benchmark and runtime operations

- **Question:** Which local model/digest is approved after benchmarking on the target machine, and how is Ollama operated safely under 16 GB?
- **Recommended default:** (PROPOSED, [06](06-ai-assistant.md) §3) benchmark on actual Windows 10 / AMD Ryzen 5 / 16 GB machine with PostgreSQL+NestJS+browser running; CPU-first 3B–4B Q4 candidates preferred; 7B–8B Q4 only benchmark candidates and adopt only if measured safe; record exact CPU/RAM/GPU/VRAM (GPU model/VRAM currently `UNKNOWN`), model tag+digest, context size, keep-alive/unload, latency, peak RAM/VRAM, tool/JSON reliability, injection resistance; single concurrent request default with bounded busy response; Ollama bound to 127.0.0.1:11434; no cloud fallback; model provisioning/update controlled by admin, no auto cloud download at request time; require measured headroom (~≥4 GB free physical RAM proposed) and reserved budget for OS/DB/Node/browser.
- **Alternatives:** default to 7B–8B if GPU offload works; default to 3B–4B permanently even if 7B passes; run Ollama as separate Windows service vs manual start; disable Ollama and use deterministic-only UI if benchmark fails.
- **Consequences:** unmeasured choices risk swapping/thrashing/freezing ERP; GPU details unknown so cannot predict speed; pinning model digest requires update process; local model download at install requires network once (document offline runtime); if no model passes safety/quality, assistant may ship limited/disabled.
- **Affected:** 06, 08, 09, 10.
- **Owner:** Tech Lead/Operations + Product Owner.

### D-21 — RAG and vector database (deferred)

- **Question:** Should any future assistant use retrieval-augmented generation over documents/policies with local embeddings?
- **Recommended default:** (PROPOSED) **defer** — no document corpus, no vector DB/pgvector extension verified, and structured ERP tools answer operational questions more reliably; no RAG in Phases 1–6. Future proposal requires corpus inventory/data-classification, access-control filtering per document, retention, local embeddings/model, benchmark, security review and separate approval.
- **Alternatives:** add RAG for SOP/policy documents in a later phase.
- **Consequences:** without RAG assistant cannot answer free-form policy/document questions; adding it expands injection/data-leakage surface and storage/embedding costs.
- **Affected:** 02, 06, 07.
- **Owner:** Product Owner + Security.

### D-22 — Alerts rules, channels, permissions and persistence timing

- **Question:** Which alert rules/recipients/channels ship, when are alert tables persisted, and how are false positives handled?
- **Recommended default:** (PROPOSED, [03](03-ai-intelligence-architecture.md) §8, [07](07-database-and-api-design.md) §2.3) deterministic rules with configurable thresholds; in-app alert feed only (no email/push infrastructure exists today); permission-aware query-time filtering plus optional `alerts.read`; acknowledge/dismiss with required reason and dedupe keys; `AlertRule`/`Alert` tables added when acknowledgement persistence is needed (may introduce earlier than Phase 6 for stock alerts if approved); rule config `alerts.configure`; no unbounded duplicate alerts; measure precision/dismissal rate after pilot; email/push requires separate channel/queue/retention design and approval.
- **Alternatives:** read-only computed alerts without tables initially; add email/push; global fixed thresholds vs per-org; dismiss without reason.
- **Consequences:** in-app only means users must visit the screen; persistent tables add state/retention; email/push adds infra/privacy/permission delivery complexity; required reasons improve learning but add friction.
- **Affected:** 03, 07, 08, 09, 10.
- **Owner:** Operations Lead + Product Owner.

### D-23 — Anomaly definitions and dismissal workflow

- **Question:** What exact rules/thresholds define anomalies (especially cost variation and negative stock) and who may dismiss them?
- **Recommended default:** (PROPOSED) use robust, configurable rules with evidence; negative stock/balance inconsistency is a data-integrity signal (DB CHECKs should normally prevent it); cost variation compares `ProductCost.averageCost` and/or append-only `StockMovementCost` against prior receipt costs with configurable threshold; over-receipt compares posted cumulative receipts to ordered + `overReceiptTolerance` excluding reversed receipts; stale reservations = `ACTIVE` with remaining qty >0 past `expiresAt`; repeated adjustments thresholds configurable; dismissal requires `alerts.manage` (or approved role), reason and audit; precision tracked.
- **Alternatives:** fixed percentage thresholds; include all adjustments regardless of cycle count; integrate with external ERP/e-mail approvals; auto-resolve alerts on state change.
- **Consequences:** configurable rules need admin UI/validation; cost fields are SQL-only (`ProductCost`/`StockMovementCost`) and may lack full history; false positives can overwhelm users; auto-resolve must be deterministic and audited if added.
- **Affected:** 03, 07, 08, 09, 10.
- **Owner:** Operations/Finance Lead + Product Owner.

### D-24 — Row-level security (RLS)

- **Question:** Should PostgreSQL RLS be introduced for tenant isolation?
- **Recommended default:** (PROPOSED) **defer**; existing isolation via token-derived org filters, composite FKs and reviewed SQL functions remains mandatory and must be covered by two-org security tests. RLS would be a separate architecture change affecting all tables/functions/roles/connection context and must be designed/migrated/tested separately.
- **Alternatives:** enable RLS with session org setting on all tables; partial RLS on new tables only (inconsistent policy complexity).
- **Consequences:** without RLS, a missed org filter in new code is a tenant-leak risk; mitigations are strict code patterns, parameterized queries, code review and mandatory cross-tenant tests. RLS adds defense-in-depth but risks breaking existing `SECURITY DEFINER` functions/runtime role if not carefully designed.
- **Affected:** 07, 09.
- **Owner:** Security Lead + DBA/Backend Lead.

### D-25 — Frontend chart/PDF viewer/route finalization

- **Question:** Which optional frontend dependencies/route structure are approved?
- **Recommended default:** (PROPOSED, [08](08-frontend-ux.md)) tables/CSS-first Phase 1 (no chart library yet); native browser PDF embed/download initially in Phase 3, with local PDF viewer library only if usability/accessibility testing requires; routes `/ai`, `/ai/forecasts`, `/ai/risk`, `/ai/reorder`, `/scan`, `/invoices`, `/invoices/:id`, `/ai/assistant`, `/ai/alerts`, `/ai/traceability` as proposed, subject to UI review; fix known admin nav mismatch only in separate approved change.
- **Alternatives:** add chart lib in Phase 1; choose `/alerts` and `/traceability` top-level routes; add PDF.js immediately; different hub/nav grouping.
- **Consequences:** tables are accessible/simple but less visual; PDF native viewer varies by browser; route names affect links/bookmarks and tests; dependency additions need review.
- **Affected:** 08, 10.
- **Owner:** Product Owner + Frontend Lead.

### D-26 — Existing admin frontend/backend mismatch (out of scope)

- **Question:** Should the verified `admin.*` permission mismatch and invite payload mismatch in the existing frontend admin pages be fixed?
- **Recommended default:** (PROPOSED) Out of scope for the Intelligence Suite blueprint; do not copy those codes into new navigation/features. Create a separate approved fix task (VERIFIED: backend uses `users.read/manage`, `roles.read/manage` in `apps/api/src/admin/admin.controller.ts`; frontend `apps/web/src/pages/AdminUsersPage.tsx` sends `{email, roleId}` whereas the backend invite DTO/service expects `{email, displayName}`; frontend nav/guards in `apps/web/src/layouts/AppShell.tsx` use older `admin.*` codes — see [01](01-repository-audit.md) §4.1).
- **Alternatives:** fix bundled with Phase 0/1 (would expand scope and touch unrelated area).
- **Consequences:** existing admin UI issues remain until separately fixed; new features must avoid relying on the broken codes.
- **Affected:** 01 (evidence), 08 (warning).
- **Owner:** Product Owner + Frontend/Backend Leads.

---

## 3. Approval record (to be completed by owner)

| Decision | Approved option/default | Approver | Date | Notes/conditions |
|---|---|---|---|---|
| D-01 | | | | |
| D-02 | | | | |
| D-03 | | | | |
| D-04 | | | | |
| D-05 | | | | |
| D-06 | | | | |
| D-07 | | | | |
| D-08 | | | | |
| D-09 | | | | |
| D-10 | | | | |
| D-11 | | | | |
| D-12 | | | | |
| D-13 | | | | |
| D-14 | | | | |
| D-15 | | | | |
| D-16 | | | | |
| D-17 | | | | |
| D-18 | | | | |
| D-19 | | | | |
| D-20 | | | | |
| D-21 | | | | |
| D-22 | | | | |
| D-23 | | | | |
| D-24 | | | | |
| D-25 | | | | |
| D-26 | | | | |

**Unapproved decisions must not be treated as implemented or silently resolved in code or later documentation.**
