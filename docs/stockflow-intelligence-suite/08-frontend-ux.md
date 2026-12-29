# 08 — Frontend UX Specification

**Status:** PROPOSED with a `PARTIALLY_IMPLEMENTED` `/ai` readiness/data-quality view (`IntelligencePage.tsx`, permission-gated by `reports.read`; shows open decisions, unapproved policy boundary and measurement-only facts; no fabricated forecasts). The former `/ai` → `ModulePage` placeholder (`apps/web/src/app/App.tsx`) was replaced by the readiness view. `/scan`, invoice, forecast, risk, reorder, assistant conversation, alerts and unified traceability screens remain `MISSING`; remaining specifications below are `PROPOSED`.
**Scope:** navigation, 10 proposed screens, shared UX patterns, responsive/accessibility requirements, loading/empty/error/forbidden states, audit visibility and real-vs-demo indicators.
**Companion documents:** [Product specification](02-product-specification.md) · [Database & API](07-database-and-api-design.md) · [Security & testing](09-security-and-testing.md)

---

## 1. Verified frontend baseline

`VERIFIED` in [01-repository-audit.md](01-repository-audit.md):

- React `^19.2.0`, React Router `^7.9.4`, TanStack Query `^5.90.5`, `lucide-react`, Vite `^7.1.10`, TypeScript; tests with Vitest/Testing Library/Playwright/axe-core.
- No chart, QR, camera-scanner, PDF viewer, upload or AI library is installed.
- Routing is declared in `apps/web/src/app/App.tsx`; protected routes render inside `AppShell` (`apps/web/src/layouts/AppShell.tsx`) with permission-filtered sidebar items. The implemented `/ai` route renders `IntelligencePage` (`apps/web/src/pages/IntelligencePage.tsx`) with a `reports.read` nav gate; it loads `/api/v1/forecasts/readiness`, displays open decisions and the `UNAPPROVED`/`NEEDS_DATA` boundary, and explicitly states that no numeric forecasts or automated actions are produced. Loading/error/permission/empty states are handled; `IntelligencePage.test.tsx` covers permission gating and honest policy display.
- `AuthProvider` (`apps/web/src/lib/auth.tsx`) exposes `hasPermission` / `hasAnyPermission` based on effective permission codes from `/api/v1/auth/me`.
- `api` wrapper (`apps/web/src/lib/api.ts`) attaches Bearer token, auto-generates `Idempotency-Key` on mutations, clears session on 401, throws normalized `ApiError(status, code, message, details, requestId)`; supports timeout/abort via `AbortSignal` on `api.get` (and request options).
- Design system: CSS classes `page`, `page-header`, `page-title`, `page-subtitle`, `card`, `card-pad`, `btn` variants, `badge` variants, `alert`, `table`, `table-wrap`, `empty-state`, `skeleton`, `field`, `input`, `mono`, `muted`, `secondary`; theme tokens support light/dark. `ReportsPage.tsx` demonstrates query-on-demand, skeleton/error/empty/table patterns; `LookupSelect` exists as a reusable lookup component.
- Known pre-existing frontend/backend admin mismatch (`admin.*` codes vs backend `users.read/manage`, `roles.read/manage`, invite payload `{email, roleId}` vs `{email, displayName}`) is out of scope and must not be copied into new navigation or permission checks.

---

## 2. Navigation and routes (PROPOSED)

Unless noted, use backend-verified permission codes for UI gating; server remains authority. New routes are **PROPOSED** and absent from `App.tsx` today.

| Route (PROPOSED) | Screen | Sidebar label / section | UI visibility gate (proposal) |
|---|---|---|---|
| `/ai` | AI Center hub | Intelligence → AI Center | any of `reports.read`, `invoices.read`, `assistant.use` (or just authenticated if hub only shows permitted cards; prefer permission-aware cards) |
| `/ai/forecasts` | Demand Forecast | Demand Forecast | `reports.read` (or `forecasts.read` if approved) |
| `/ai/risk` | Stock Risk | Stock Risk | `reports.read` (or `forecasts.read`) |
| `/ai/reorder` | Reorder Recommendations | Reorder | `reports.read` (or `forecasts.read`); optional `purchasing.read` for supplier/PO links |
| `/scan` | QR Scanner | Scanner (mobile-friendly top-level shortcut) | any of `inventory.read`, `products.read`, `warehouses.read` (or `scan.use` if approved) |
| `/invoices` | Invoice Management | Invoices / Finance | `invoices.read` |
| `/invoices/:id` | Invoice Validation | (child of Invoices) | `invoices.read`; actions gated by `invoices.manage` / `invoices.validate` |
| `/ai/assistant` | AI Assistant | Assistant | `assistant.use` |
| `/ai/alerts` (or `/alerts`) | Anomalies and Alerts | Alerts | `alerts.read` (or module permissions; show only permitted alert types) |
| `/ai/traceability` (or `/traceability`) | Traceability | Traceability | `inventory.read` (plus document-specific read permissions as needed) |

Navigation rules:

- Add a permission-filtered **Intelligence** nav section and a **Scanner** shortcut visible on desktop and mobile; do not show links to routes the user cannot use. Do not reuse broken `admin.*` codes.
- The `/ai` route is currently the implemented read-only readiness/data-quality view, not the full AI Center hub. Remaining hub cards/links and forecasts/risk/reorder screens stay `PROPOSED` until their backing features exist; never add fake cards or fabricated data.
- Deep-link state: scanner/guided flows may use query params (e.g. `?productId=...&warehouseId=...`) to prefill existing screens, but sensitive data never goes in URL/QR; IDs only; server re-validates everything.
- On 401: `api` wrapper clears session and route guard redirects to `/login` (existing behaviour). On 403: render an access-denied state, not a blank page.
- Unknown route → existing `NotFoundPage`.

---

## 3. Shared UX patterns

### 3.1 States

Every data screen must implement:

- **Loading:** skeletons or subtle loading text using existing `.skeleton`; do not show stale values as current; preserve filters if possible.
- **Empty:** `.empty-state` with specific explanation (e.g. "No forecast run available yet", "No invoices yet", "No alerts match filters") and primary next action only if user has permission.
- **NEEDS_DATA / no-run state:** distinct from empty/error; explain what data is missing and link to relevant report/data screen. Never render a numeric 0 for `NEEDS_DATA`.
- **Error:** `.alert-danger` with friendly message and `ApiError.requestId` where available; retry button; distinguish network errors (`status=0`), 403, 404, 5xx, Ollama unavailable (503), timeout (504), busy (429).
- **Forbidden:** clear "You do not have permission" panel; hide prohibited actions; do not leak whether a cross-tenant entity exists (show not-found for 404).
- **Partial/fallback:** forecast status badges (`OK`, `BASELINE_FALLBACK`, `NEEDS_DATA`, `NO_OBSERVED_DEMAND`), warning banners for partial data, `fallbackReason` tooltip/expander.

### 3.2 Demo-data indicator

- If any response carries `isDemo=true` or `dataSource='DEMO_SYNTHETIC_V1'`, show a persistent prominent **DEMO DATA** banner at top of screen and a DEMO badge on affected rows/cards. Never mix demo rows with real rows without separation; default filters exclude demo unless explicitly in demo mode. Demo mode is blocked if isolation can't be guaranteed.

### 3.3 Formatting and evidence

- Respect `OrganizationSettings` timezone/currency/locale where API returns metadata; display dates with explicit timezone/date-only labels for forecast dates; quantities with unit and consistent decimal formatting (server sends decimal strings).
- Show formulas/rules via expandable "Why this result?" panels: source fields, window, threshold, computedAt, rule version, fallback reason, evidence links.
- Use status badges with text (not color alone) and accessible contrast; support dark/light themes.

### 3.4 Responsive and accessibility

- Reuse CSS design system and `AppShell`; `.table-wrap` horizontal scrolling for wide tables; cards stack on narrow widths; filters wrap; sticky action bars not obscuring content.
- Touch targets adequate for mobile scanner; camera preview respects aspect ratio and doesn't overlap controls.
- Keyboard navigation for tabs/filters/buttons/modals; visible focus; semantic headings/tables/labels; ARIA live regions for scan results and async status; respect reduced-motion.
- Playwright/axe checks to be added for new screens (tests not executed in this mission).

### 3.5 API client usage

- Use TanStack Query keys including org/permission-resolved filters; don't cache cross-user sensitive responses; rely on query cancellation/AbortSignal where supported; use existing `api.get/post` (auto idempotency on POST) rather than ad-hoc fetch.
- Never infer authorization solely from hidden buttons; still handle 403.
- No client-side secrets or direct Ollama calls.

---

## 4. Screen specifications

### 4.1 AI Center (hub)

- **Purpose:** entry point summarizing availability of Intelligence capabilities and guiding users to permitted screens; replaces the placeholder when features exist.
- **Roles:** all authenticated users with at least one Intelligence permission; cards filtered by permission.
- **Permissions:** none strictly required beyond auth for the page; each card/section checks its own permission (`reports.read`, `invoices.read`, `assistant.use`, `alerts.read`).
- **Data sources:** none needed beyond `/api/v1/auth/me` permissions; optionally latest forecast run summary and alert count if authorized (bounded). Do not show fake metrics.
- **Actions:** navigate to Demand Forecast, Stock Risk, Reorder, Scanner, Invoice Management, Assistant, Anomalies/Alerts, Traceability; show "planned/not operational" labels for unshipped modules; link to existing Reports.
- **Loading/empty/error:** static shell loads immediately; any summary cards handle loading/error independently; if no modules available show explanation.
- **Responsive:** responsive grid of cards; single column mobile.
- **Audit:** read-only navigation; no audit writes.
- **Demo:** if a card previews demo data, mark DEMO; default hub uses no data.

### 4.2 Demand Forecast

- **Purpose:** view 7-day forecast per product × warehouse, statuses, coverage, baselines and backtest evidence.
- **Roles:** Inventory Manager, Planner, Buyer, Sales/Service, Analyst; read-only.
- **Permissions:** `reports.read` (or `forecasts.read` if approved); trigger-run button additionally `forecasts.run`.
- **Data sources (PROPOSED APIs):** `GET /api/v1/forecasts`, `GET /api/v1/forecasts/runs`, `GET /api/v1/forecasts/runs/:id`, `GET /api/v1/forecasts/backtests`; filter lookups can reuse existing products/warehouses read endpoints (`products.read`, `warehouses.read`).
- **Layout:** header with run selector/status/definition version/timezone + "Run forecast" (permission-gated, confirm dialog, idempotent POST, shows queued/running feedback and prevents double triggers); filters product/warehouse/date/status; KPI summary (series counts by status, pooled WAPE/MAE/bias with null handling and window count); table of series/day rows with forecast quantity, status badge, method, coverage; expandable per-series 7-day detail and "Why this result?"; backtest panel showing 4 windows per model vs baseline, adoption/fallback decision, explicit `WAPE undefined` when `Σactual=0`; no chart dependency required (tables + simple CSS bars optional later).
- **Actions:** filter, inspect evidence, trigger run if permitted, export? Export not verified/proposed unless added server-side (do not fabricate; could use client table copy later); no PO/stock writes.
- **States:** no completed run → empty state explaining how run is created and who can trigger; all `NEEDS_DATA` → honest warning; failed run → show error/reason and run history; partial completion banner.
- **Responsive:** filters wrap; KPIs stack; table scrolls; series detail expands full-width on mobile.
- **Audit:** triggering run must be audited server-side (actor/org/runId) and button disabled while pending; views read-only.
- **Demo:** DEMO banner/badge if run `isDemo`; demo excluded from real KPI view unless explicitly selected.

### 4.3 Stock Risk

- **Purpose:** inspect current and projected stock risks with transparent formulas/evidence.
- **Roles:** Inventory Manager, Warehouse Operator (read), Planner, Analyst.
- **Permissions:** `reports.read` (or `forecasts.read`); contextual links require respective read permissions.
- **Data sources:** `GET /api/v1/intelligence/stock-risk`, plus existing reports (`low-stock`, `expiring-lots`, `transfer-discrepancies`) where linked.
- **Layout:** filter by warehouse/product/risk type/severity; summary cards by indicator; table with product/SKU, warehouse, indicator, severity, observed vs threshold, available/on-hand/reserved/quarantined, formula/inputs expander, computedAt; indicator selector tabs (shortage, overstock, slow-moving, dead stock, expiring lots, repeated shortages, abnormal variation). For shortage risk dependent on forecast, show forecast status; `NEEDS_DATA` suppresses forward claim.
- **Actions:** filter, inspect, deep-link to existing Inventory/Reports/Product pages; no automatic adjustments/POs.
- **States:** no thresholds configured → explain `minStockLevel`/`maxStockLevel` missing; no results → empty; unknown lead time/forecast shown as `UNKNOWN`, not zero.
- **Responsive:** cards stack; table scrolls; filter panel collapses.
- **Audit:** read-only; dismiss/acknowledge only if alert integration later adds it.
- **Demo:** DEMO banner for demo dataset; never mix.

### 4.4 Reorder Recommendations

- **Purpose:** review suggested replenishment quantities with formula/evidence and navigate to existing procurement workflow.
- **Roles:** Buyer/Planner, Inventory Manager, Analyst (read); PO creation only via existing Procurement screen for users with `purchasing.create_po`.
- **Permissions:** `reports.read` (or `forecasts.read`); PO deep link visible only with `purchasing.read` and action only with `purchasing.create_po`.
- **Data sources:** `GET /api/v1/intelligence/reorder-suggestions`; existing suppliers/PO list APIs only if shown and permitted.
- **Layout:** filters warehouse/product; table columns product, warehouse, available, open PO qty, observed lead time (with observation count or `UNKNOWN`), expected demand over lead+review, suggested qty, formula/evidence expander, warnings (`NEEDS_DATA`, missing lead time, no supplier); banner "Suggestions only — no purchase order is created automatically."
- **Actions:** inspect evidence; navigate to `/procurement` prefilled with product/warehouse where supported (existing UI may require user entry if prefill not available; do not fake prefill); no auto-create.
- **States:** missing supplier/lead time → clear data-quality warnings; insufficient forecast → `NEEDS_DATA`/blocked suggestion; empty state.
- **Responsive:** sticky/comparison-friendly scroll table; mobile cards optional.
- **Audit:** read-only; procurement write audit remains existing; no auto writes.
- **Demo:** DEMO banner if demo rows.

### 4.5 QR Scanner

- **Purpose:** scan/enter a label and show authorized stock context; guide to existing workflows.
- **Roles:** Warehouse Operator, Inventory Manager, Receiver/Shipper, Counters; read-only consultation for other authorized users.
- **Permissions:** reuse read permissions for resolve/consultation; actions shown only with required existing permissions (e.g. `purchasing.receive_po`, `sales.ship`, `inventory.create_movement`, `inventory.count`). Optional `scan.use` if approved.
- **Data sources:** `POST /api/v1/scan/resolve`; optional `POST /api/v1/scan/labels` if implemented; actions link to existing screens/endpoints.
- **Layout:** mobile-first single column; large camera preview with start/stop and permission status; mode switch (Camera / USB scanner / Manual entry / Paste link); manual entity type + code inputs; quick help for damaged labels; result card: entity type/code/name, product/warehouse/location/lot/serial context, stock summary (available/on-hand/reserved/quarantined, unit, asOf), warnings (expired lot), allowed action buttons; "Scan again" prominent; optional recent scans list in memory only (not persisted by default).
- **Actions:** resolve, copy code?, open action; guided flows only prefill/navigate, never auto-post; re-scan; manual retry; no label generation unless permission and API exist.
- **States:** loading; camera permission denied (instructions + manual/USB fallback); unsupported browser/no camera (manual/USB); malformed/unsupported QR; not found/forbidden; duplicate scan debounce/ignore; network error retry; expired lot warning; entity inactive warning.
- **Responsive:** designed for phone camera and tablet; desktop layout centered with larger manual input; safe-area/insets; no tiny controls.
- **Audit:** server audits denied/suspicious resolves and any guided write stays in existing audit; UI never claims a stock movement was made from scanning.
- **Demo:** demo mode must not expose demo labels in real scanner; if demo scanner exists, display persistent DEMO banner and never resolve to real ERP records.

### 4.6 Invoice Management

- **Purpose:** list/search supplier invoices, upload new PDFs, see states/findings, open validation screen.
- **Roles:** AP/Finance Reviewer, Buyer (read?), Controller; actions per permissions.
- **Permissions:** `invoices.read` to view; upload/edit/extract/match require `invoices.manage`; validate/reject on detail screen require `invoices.validate`.
- **Data sources:** `GET /api/v1/supplier-invoices`; upload `POST /api/v1/supplier-invoices`; supplier lookup via existing suppliers API if permitted (or server list); `GET /:id` on navigation.
- **Layout:** header + upload button (permission-gated; accept PDF/image per approved scope, client+server validation, max size hint, progress, retry on network error); filters state/supplier/date/discrepancy severity; table: invoice number/supplier, date, currency, total, state badge, extraction status, blockers count, uploaded timestamp, actions "View"/"Review"; empty state with upload CTA if permitted; note "No automatic posting or payment."
- **Actions:** upload (idempotent, no duplicate double-submit), filter, navigate to validation screen; no delete unless later defined; no direct validate in list.
- **States:** extraction pending shows polling/refresh affordance (no real-time websocket assumed); failed/needs review badge; 403; upload validation errors (file type/size/duplicate) displayed clearly; loading skeleton.
- **Responsive:** table scrolls; upload area stacks; mobile-friendly buttons.
- **Audit:** upload and extraction triggers audited server-side; UI shows uploader/date when returned.
- **Demo:** demo invoices must not be in real invoice tables; if demo UI exists, DEMO banner and separate dataset.

### 4.7 Invoice Validation

- **Purpose:** side-by-side document viewer, extracted fields/confidence, corrections, PO/GRN matching findings, accept/reject with audit history.
- **Roles:** AP/Finance Reviewer, Controller; separations if SoD approved.
- **Permissions:** `invoices.read` to view; `invoices.manage` for corrections/PO selection/re-extract/re-match; `invoices.validate` for validate/reject.
- **Data sources:** `GET /api/v1/supplier-invoices/:id`, `/file`, `POST /:id/extract`, `/:id/update`, `/:id/match`, `/:id/validate`, `/:id/reject`; existing supplier/PO/GRN read lookups as authorized (no direct fake endpoints).
- **Layout:** two-pane desktop: PDF viewer (page nav, zoom, fit; download link; handle browser PDF support limitation—embedded viewer/no PDF.js dependency yet; if native embedding insufficient, evaluate local PDF viewer library in Phase 3) + review panel; header with supplier, invoice number, state, extraction status, uploader/date; fields grid with normalized value, raw/evidence link, extractor badge, confidence band/value, editable correction where permitted; lines table with product match/description, qty, unit price, discount, tax, total, matched PO/GRN quantities (ordered/received/invoiced) and findings; findings grouped with severity, code, expected/observed, tolerance, evidence; actions: Save corrections, Re-run extraction (confirm), Select PO/Re-match, Accept/Validate (confirmation; disabled if blockers/unresolved required fields; override only if allowed+reason+permission), Reject (required reason, confirmation); audit timeline; status transition controls only valid transitions; no posting/payment/stock buttons.
- **States:** loading/PDF failed to load (fallback download); extraction pending (poll/refresh, avoid duplicate trigger); partial/low-confidence fields highlighted; duplicate invoice/binder warning prominent; 409 state conflict (stale page → refresh); 403/404; validation errors inline; unsaved changes warning when navigating away.
- **Responsive:** stacked tabs on narrow screens (Document / Fields / Matching / History), full-width PDF controls; tables scroll; touch-friendly controls.
- **Audit:** all corrections, re-extraction, matching runs, validate/reject display in history and are audited server-side with actor/timestamp/reason; UI never auto-validates.
- **Demo:** not applicable for real invoices; if demo invoice review exists, separate flagged dataset/banner.

### 4.8 AI Assistant

- **Purpose:** ask organization-scoped questions; view grounded answers with sources/tool usage; clear degraded state when local Ollama unavailable.
- **Roles:** Analyst, Manager, Buyer, Inventory Manager, others with `assistant.use`; tool output still permission-limited.
- **Permissions:** `assistant.use`; tool calls only return data permitted to user. Optional info panel listing permitted tools.
- **Data sources:** `POST /api/v1/assistant/chat`, optional `GET /api/v1/assistant/tools`; no direct Ollama.
- **Layout:** chat column with message history (in-memory session until persistence approved; warn if not persisted), input textarea with character limit/counter, send button disabled while pending/empty, stop/cancel if supported; assistant messages with answer text, source chips (tool name, scope/filter, timestamp), expandable "Tools used" metadata (no chain-of-thought), error banner for `OLLAMA_UNAVAILABLE`/timeout/busy with retry guidance; suggested example questions (grounded, read-only); persistent disclaimer "Assistant is read-only; check sources; local AI may make mistakes." No HTML injection: render plain text/markdown safely with sanitization; code blocks escaped.
- **Actions:** send question (read-only; POST not a business mutation, avoid duplicate sends while pending), retry on transient failure, clear conversation (local only unless persistence exists), navigate to relevant screen from citations if allowed.
- **States:** loading with typing/indicator and request timeout/cancel; unavailable state clear no cloud fallback; busy 429; tool denied message; empty welcome state; excessive output truncated with notice; network error.
- **Responsive:** full-height mobile layout with sticky composer; source chips wrap; keyboard accessible.
- **Audit:** server audits tool calls and response outcome; UI may link to audit page only for users with `audit.read` (note existing nav gate mismatch uses `admin.read_audit_logs` in frontend—fix when touching nav? Out of scope; do not copy wrong code).
- **Demo:** assistant must not query demo data unless explicitly authorized and labeled; any demo tool output shows DEMO badge.

### 4.9 Anomalies and Alerts

- **Purpose:** review deterministic anomalies and alerts, acknowledge/dismiss with reason; configure rules for authorized admins.
- **Roles:** Operations Manager, Inventory Manager, Analyst, Admin for configuration.
- **Permissions:** `alerts.read` (or underlying read perms; filter); acknowledge/dismiss `alerts.manage`; rule config `alerts.configure`.
- **Data sources:** `GET /api/v1/alerts`, `POST /api/v1/alerts/:id/acknowledge`, `POST /api/v1/alerts/:id/dismiss`, `GET/POST /api/v1/alert-rules`, `POST /api/v1/alert-rules/:id/update`; optional `GET /api/v1/intelligence/anomalies` for on-demand anomaly listing.
- **Layout:** tabs Alerts / Anomalies / Rules (based on permissions); filters status/severity/type/date; alert cards/table with title, severity, entity link (only if permitted), rule code, evidence expander, first/last seen, status; actions Acknowledge, Dismiss (required reason), view evidence; Rules tab list rules with enable toggle/form fields driven by allow-listed schema (thresholds, severity, permission filter fixed/derived), save via POST; explain in-app only (no email/push infra verified).
- **States:** no alerts (empty with filter reset), loading/error, 403 for rule management, rule validation errors, optimistic updates only with rollback (or refetch on success for correctness), conflict/409; resolved alerts read-only.
- **Responsive:** card list ideal for mobile; table scroll; rule form stacks.
- **Audit:** acknowledgement/dismissal/rule changes audited server-side; show actor/timestamp from response where available.
- **Demo:** demo alerts never in real alert feed; if demo, DEMO banner.

### 4.10 Traceability

- **Purpose:** follow product → lot/serial → warehouse/location → movement → source documents → (future invoice) with clear gaps.
- **Roles:** Quality, Inventory Manager, Auditor, Analyst, Warehouse Operator (read).
- **Permissions:** `inventory.read` for existing genealogy/traceability endpoints; proposed invoice links only with `invoices.read`; document links only with corresponding read permission.
- **Data sources:** existing `GET /api/v1/inventory/lots/:lotId/genealogy`, `GET /api/v1/inventory/serials/:serialId/genealogy`, `GET /api/v1/inventory/traceability/:documentType/:documentId`, inventory balances/movements as needed; optional composed `GET /api/v1/intelligence/traceability/...` (PROPOSED); invoice links once Phase 3 exists (PROPOSED).
- **Layout:** search/select entity by lot/serial/document/product; chain/breadcrumb visual (accessible list/tree fallback, not color-only) showing nodes (Product, Lot/Serial, QR? [future], Warehouse/Location, Movement, Receipt/Shipment/Transfer/Production, Invoice? [future]) with statuses/timestamps/quantities/units; evidence links to detail pages; explicit `MISSING LINK`/`UNSUPPORTED` labels where no table/relation exists (e.g. invoice link absent now); filters date/warehouse; node detail panel with source fields.
- **Actions:** navigate chain; open source document screens only where routes exist and user permitted; no mutations.
- **States:** no selector chosen → instructional empty state; not found/out-of-org → safe not-found; partial chain warnings; loading with skeleton; 403.
- **Responsive:** vertical timeline/tree on mobile; horizontal or list on desktop; accessible keyboard focus.
- **Audit:** read-only; no write audit; may show audit context if linked.
- **Demo:** demo traceability isolated and labeled DEMO; never mix demo and real graph nodes.

---

## 5. Frontend implementation guardrails

1. Reuse `AppShell`, `api`, `useAuth`, TanStack Query, CSS design system; do not add a UI framework or charting/QR/PDF library until the relevant phase is approved and dependency reviewed.
2. All new nav and action checks use verified permission codes; fix existing admin nav mismatch only in a separately approved change (out of scope of this blueprint).
3. Never implement client-side mock business data pretending to be real; if backend endpoint not yet available, show "Not available yet" state or keep route behind planned placeholder.
4. UI must make fallback/uncertainty obvious: `NEEDS_DATA`, `NO_OBSERVED_DEMAND`, low confidence, `UNKNOWN` lead times, audit-lacking links.
5. No automatic mutations from screens whose purpose is read/advice (forecast/risk/reorder/scan resolve/traceability). Invoice validation mutates only invoice workflow state (new tables) after explicit human action; guided stock workflows call existing authorized endpoints.
6. Every screen with data must handle 401/403/404/network/5xx and include aria labels/focus states; new screens should have Vitest tests and Playwright/axe coverage in future phases.
7. Demo isolation: any demo API response must render DEMO banners/badges and never merge with real KPIs; demo capability is omitted if backend isolation is not proven.
8. Avoid exposing request IDs/secrets in UI beyond safe `requestId` for support; never display tokens or `.env`.

---

## 6. Open UX decisions

- Whether read-only forecast/risk screens reuse existing `reports.read` or get new `forecasts.read` permission in nav/UI.
- Final route names/nav grouping (Intelligence vs separate Finance/Scan sections) and mobile bottom nav vs existing sidebar drawer.
- Charting: table-only Phase 1 vs approved lightweight library later.
- PDF viewer implementation for Invoice Validation (native browser embed vs local PDF.js library; accessibility/offline considerations).
- Conversation persistence and retention UI (stateless first).
- Alert rule editor complexity (JSON thresholds vs guided forms per rule code).
- Whether AI Center hub shows live summaries (requires endpoints/permissions) or static capability cards initially.

All unresolved items are consolidated in [11-open-decisions.md](11-open-decisions.md).
