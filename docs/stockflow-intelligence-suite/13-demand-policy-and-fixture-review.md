# 13 - Demand Policy and Fixture Review

**Status:** Evidence-based review. No policy below is approved. Policy-neutral deterministic fixture helpers/tests were later added using existing approved mechanisms (`apps/api/test/helpers/demand-fixtures.ts`, `apps/api/test/forecasts-readiness.integration-spec.ts`) and the read-only readiness endpoint (`GET /api/v1/forecasts/readiness`) stays `NEEDS_DATA`/`UNAPPROVED`; no schema, demand-policy, production-data or historical-migration change was made.
**Scope:** Repository evidence on how confirmed sales demand is currently represented and measured, the open demand-date/cancellation/returns/quantity policy choices, workflow implications, and acceptance criteria for future deterministic, date-complete test fixtures.
**Production data/readiness:** `UNKNOWN`. The only measured numbers available are from disposable local test fixtures; they are not representative production evidence.
**Related:** [11-open-decisions.md](11-open-decisions.md) (D-01, D-02, D-05) · [02-product-specification.md](02-product-specification.md) §6 · [03-ai-intelligence-architecture.md](03-ai-intelligence-architecture.md) §2-§3 · [01-repository-audit.md](01-repository-audit.md) §9-§11 · [12-feature-status-matrix.md](12-feature-status-matrix.md) · [history-check.sql](history-check.sql)

---

## 1. Evidence summary

### 1.1 Verified repository facts

| Topic | Evidence |
|---|---|
| `requestedDate` schema | `SalesOrderLine.requestedDate` is nullable `DATE` (`apps/api/prisma/schema.prisma`; `apps/api/prisma/migrations/20261216195031_db5a_sales_outbound/migration.sql:72`). |
| `requestedDate` API input | Optional/nullable in both create-order line and add-line DTOs with only `@IsOptional @IsString @MaxLength(64)` (`apps/api/src/operations/dto/sales-order.dto.ts`). No date-format, calendar-validity, past/future or range validation exists. |
| `requestedDate` persistence | `create_sales_order` requires only `productId`, `orderedQuantity`, `sourceWarehouseId`, `sourceStorageLocationId` and inserts `(v_line->>'requestedDate')::date` (`migration.sql:749-783`). `add_sales_order_line` has `p_requested_date date DEFAULT NULL` (`20261222130000_j_add_sales_order_line/migration.sql:84,120-123`). Service passes `optionalString(body?.requestedDate, ..., 64) ?? null` (`apps/api/src/operations/supply-chain.service.ts:173,179`). |
| Business meaning of `requestedDate` | Not defined in application code or tests beyond a nullable `SalesOrderLine` date in `docs/database/db-5-design-proposal.md`. `03-ai-intelligence-architecture.md` notes there is no other line-level promised ship date. Whether it means customer-requested delivery date, promised ship date or another date is not verified. |
| UI and test coverage | No `requestedDate` references exist in `apps/web/src`; web e2e sales-order payloads omit it. Backend tests generally omit it; one DTO validation test explicitly supplies `'2027-01-15'`. |
| Fixture helper support | `SalesOrderLineInput.requestedDate?: string \| null` exists in `apps/api/test/helpers/inventory.ts:559-570`; `createSalesOrder` spreads each line into the JSON payload (`inventory.ts:582-591`) and `addSalesOrderLine` passes `requestedDate ?? null` (`inventory.ts:593-596`). Helpers can carry a date today, but existing call sites generally do not set it and there is no date-complete fixture scenario. |
| Approved fixture mechanisms | `docs/testing/SAFE_TEST_FIXTURE_ARCHITECTURE.md` identifies existing backend integration helpers/SQL-function flows as the fixture source of truth; `apps/api/scripts/seed-e2e-fixtures.mjs` creates isolated org/user/auth fixtures only, not sales orders. `prepare-test-db.mjs` is destructive test-database preparation and was not run. |
| Demand measurement script | `history-check.sql` (SHA-256 `BA9D500BA7CF3988AE265F7871558C24C8D419DAC30DF680E8EDA1B794DB44B2`) uses `SalesOrderLine.orderedQuantity` for current statuses `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`; excludes `DRAFT`, `PENDING_APPROVAL`, `CANCELLED`; dates only by non-null `requestedDate`; groups by `organizationId x productId x sourceWarehouseId`; counts missing-date rows separately. It runs in `BEGIN TRANSACTION READ ONLY; ... ROLLBACK;`. |
| Blueprint default discrepancy | The proposed D-01 default in `11-open-decisions.md` and `02-product-specification.md` §6 uses `COALESCE(requestedDate, createdAt)` converted to `OrganizationSettings.timezone`. `history-check.sql` does not apply this fallback and measures `requestedDate` only. Both are documented facts; the discrepancy is unapproved and unreconciled. |
| Status history | No dedicated sales-order status-history table exists. `AuditLog` records some workflow actions (e.g. `sales.order.cancelled`) with `occurredAt`, but it is not an approved demand-timeline source and reconstructing prior statuses from it is not verified. |
| Cancellation rules | SQL guards allow `APPROVED -> CANCELLED`, and `cancel_sales_order` rejects any `POSTED` shipment or `ACTIVE` reservation while setting `cancelledAt`/`cancelledByUserId`. `PARTIALLY_SHIPPED` cannot be cancelled; reversing a shipment can return an order to `APPROVED` (`db5a` migration). |
| `CLOSED` reachability | `SalesOrderStatus` includes `CLOSED` and `history-check.sql` includes it as confirmed demand, but no public operation sets `CLOSED`; it is recorded as deferred gap DEF-25 in `docs/backlog-deferred-tests.md`. Including it in demand is defensible only if it can occur or via future administrative closure. |
| Shipment quantities | `post_sales_shipment` increments cumulative `SalesOrderLine.shippedQuantity` and enforces `shippedQuantity <= orderedQuantity + overShipmentTolerance`; `reverse_sales_shipment` decrements with `GREATEST(0, ...)`, restores stock and recomputes status. `sales_recompute_order_status` sets `SHIPPED` when every line has `shippedQuantity >= orderedQuantity`, `PARTIALLY_SHIPPED` when any shipped quantity > 0, else `APPROVED`; it skips `CANCELLED`/`CLOSED`. Original `orderedQuantity` is never reduced by shipments; partial shipments therefore are not double-counted under the ordered-quantity definition. |
| Customer returns | Posting requires a non-cancelled sales order and a `POSTED` shipment, caps cumulative returned quantity at shipped quantity, creates inbound stock, and does not alter `SalesOrderLine.shippedQuantity` or `SalesOrder.status`. Return reversal is terminal. Returns are technically joinable to the original order/product/warehouse through `CustomerReturn -> CustomerReturnLine -> SalesShipmentLine -> SalesOrderLine`; the blueprint statement that returns "may not map cleanly" needs qualification. |

### 1.2 Measured test-fixture evidence (not production)

From the earlier verified read-only execution against disposable local `stockflow_test` (`01-repository-audit.md` §11):

| Metric | Value |
|---|---|
| Confirmed-order lines | 76 |
| Lines missing `requestedDate` | 75 (98.68%) |
| Lines with `requestedDate` | 1 |
| Dated series | 1 |
| Calendar span of the dated series | 1 day |
| Days with demand / without demand | 1 / 0 |
| Total ordered quantity (dated) | 3 |
| Series >= 28 days / >= 90 days | 0/1 (0.00%) / 0/1 (0.00%) |

These figures show the current test fixtures are not date-complete and cannot establish production 28-day or 90-day readiness. Production readiness remains `UNKNOWN`.

---

## 2. Demand-date policy options (D-01)

The options below are alternatives for owner decision. They are not ranked as an approval, and the safest implementation sequence is to decide the policy before changing API validation, SQL functions, measurements or fixtures.

### Option A - Require `requestedDate` at order creation

- **Behavior:** New sales-order lines (and any future add-line endpoint) must supply a valid calendar date; missing or malformed dates are rejected.
- **Advantages:** Produces a single, business-meaningful demand date per line; avoids conflating order creation with requested demand; makes future measurements unambiguous if the date definition is documented; exposes bad inputs immediately rather than silently dropping rows later.
- **Costs/risks:** Breaking change for existing API callers and web flows that currently omit the field (web source/e2e payloads and most backend test helpers omit it); requires DTO validation and SQL guard changes, plus decision on date semantics (delivery vs ship date), allowed past/future range and timezone/date-only handling. Legacy rows with `NULL` remain and need a separate policy; does not by itself fix historical cancellations or returns.
- **Measurement impact:** `history-check.sql` can remain date-only for new data, but legacy missing-date rows must still be reported and never filled. If the policy applies only to new orders, a legacy fallback/exclusion rule is still required.

### Option B - Explicit owner-approved fallback to `createdAt`

- **Behavior:** Use `COALESCE(requestedDate, createdAt)` (converted to `OrganizationSettings.timezone`) as the demand date, as proposed in D-01/02.
- **Advantages:** Retains existing orders and the current 75/76 undated fixture lines in the timeline; requires no immediate breaking API change; provides a usable date for historic rows.
- **Costs/risks:** `createdAt` is order-entry time, not requested or promised demand time; backdated/future `requestedDate` and timezone conversion can shift days (and `createdAt` is a timestamp while `requestedDate` is a date-only value); silently changes the meaning of measured history. It conflicts with the current `history-check.sql` date-only measurement, so the script, docs, metadata (`definitionVersion`) and backtests would need an approved, versioned update. It could mask missing-data quality problems rather than fix them.
- **Measurement impact:** Re-running the audited script would no longer measure the same definition; missing-date counts would become a quality indicator, not an exclusion. Production impact remains `UNKNOWN`.

### Option C - Exclude undated lines and return `NEEDS_DATA` where date coverage is missing

- **Behavior:** Keep `requestedDate` as the only demand date; exclude rows without it from dated series and treat insufficient date coverage as `NEEDS_DATA` with explicit reasons (never as zero demand).
- **Advantages:** Avoids fabricating demand dates; preserves the meaning of `requestedDate`; aligns with the current read-only script and the proposed "never show fabricated zero for missing data" rule.
- **Costs/risks:** Under current fixture evidence this drops 75 of 76 lines (98.68%); many real series could become `NEEDS_DATA` until input completion improves. Requires clear UI/API reasons and may reduce perceived forecast coverage; does not resolve legacy data except by exclusion.
- **Measurement impact:** Current script behavior already matches this option for dated aggregates; an explicit coverage/`NEEDS_DATA` contract and reporting of excluded counts would still need to be approved and implemented.

**Open sub-questions for any date option:** Is `requestedDate` a customer-requested delivery date or promised ship date? Are past/future dates accepted, and over what range? Is it date-only in organization timezone? Should `approvedAt` or shipment `postedAt` be considered instead? None of these is defined in the repository today.

---

## 3. Status, cancellation, quantity and returns policy choices

These choices are independent of the date option and must be recorded explicitly in D-01/D-05 rather than inferred from the current script.

### 3.1 Confirmed status filter and survivorship bias

- **Current behavior:** Include only current statuses `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED`, `CLOSED`; exclude `DRAFT`, `PENDING_APPROVAL`, `CANCELLED`.
- **Consequence:** An order that was approved and later cancelled while still `APPROVED` (no posted shipment) disappears from history retroactively. This can create survivorship bias in backtests and demand history. `PARTIALLY_SHIPPED` orders cannot be cancelled until shipments are reversed; a reversed order may return to `APPROVED` and later be cancelled.
- **Owner decision needed:** Is historical demand defined by "currently confirmed" (simple, current-schema compatible) or "ever confirmed as of demand date" (requires a status-history source or verified audit reconstruction)? If the latter, define how cancellation date is determined and whether cancelled-after-confirmation demand is retained, netted or shown separately. Do not assume `AuditLog` is sufficient without verification.
- **`CLOSED` caveat:** `CLOSED` is included in the script but has no public transition (DEF-25). Decide whether to keep it for future/administrative closures or remove it from the confirmed filter until a transition exists; document the answer in the demand definition.

### 3.2 Ordered versus shipped quantity

- **Current measurement:** `orderedQuantity` on the line, regardless of shipment progress; partial shipments therefore contribute the full ordered quantity once and are not double-counted. Over-shipment within tolerance is not counted because ordered quantity is used. Reversing a shipment restores status/shipped quantity but does not change `orderedQuantity`; a reversed shipment's demand attribution remains governed by order status and date.
- **Alternative:** Use posted (non-reversed) `SalesShipmentLine.shippedQuantity` for fulfilled demand. This reflects physical outbound but lags committed demand, excludes unshipped/unmet demand and can differ due to over-shipment, reversals and returns.
- **Owner decision needed:** Choose committed demand (`orderedQuantity`) versus fulfilled demand (`shippedQuantity`) or an explicit combination; define handling of over-shipment, reversed shipments and partially shipped orders; ensure backtests state which definition is used.

### 3.3 Customer returns and reversals

- **Verified mapping:** A `CustomerReturn` links to `SalesOrder`; its lines link to `SalesShipmentLine`; shipment lines link to `SalesOrderLine`, so original organization/product/warehouse can be derived. Returns do not alter `shippedQuantity` or order status; return reversal is terminal.
- **Policy choices (D-05/D-01):**
  1. **Gross demand (current default in blueprint/script):** Do not deduct returns; document limitation.
  2. **Net demand at original demand date:** Deduct posted, non-reversed `CustomerReturnLine` quantities by joining back to the original order line/date/warehouse; reversal restores the net quantity if the return is reversed before measurement. Requires care with partial shipments, over-shipment and lines returned after the order date.
  3. **Net demand at return date:** Deduct at return `postedAt` date (or equivalent approved date) rather than original demand date; reflects reverse logistics timing but changes historical series when a later return arrives.
- **Open sub-questions:** Which date attributes a return; whether only `POSTED` non-reversed returns count; how to handle returns tied to over-shipped or partially shipped lines; whether net or gross figures are shown alongside each other. The earlier statement that returns "may not map cleanly" should be corrected to "technically joinable, but date attribution and netting policy are undecided."

### 3.4 Workflow implications of changing policy

| Change area | Current repository state | Required if policy changes (future work only) |
|---|---|---|
| API/DTO validation | `requestedDate` optional string, max length 64, no date validation | Date-format/calendar/range validation and clear error contract if Option A; update OpenAPI/docs and callers. |
| SQL create/add-line | Accepts `NULL`; casts string to date | Enforce non-null/valid date at SQL boundary if Option A; preserve tenant/idempotency behaviour. |
| Web UI/e2e | No `requestedDate` references; e2e sales-order payloads omit it | Add field/validation and update payloads if required or if tests must cover dates. |
| Test helpers/tests | Interface supports `requestedDate`, but call sites mostly omit; helpers pass through JSON without validation | Add explicit dates/date-complete scenarios in existing helpers and integration specs; keep deterministic anchors. |
| Measurement script | Date-only, current status, no fallback, no returns netting | Version and update only after D-01/D-05 approval; preserve read-only transaction, missing-date reporting and privacy constraints; re-audit SQL. |
| Backtests/metadata | Demand definition and fallback proposed but unapproved | Store `definitionVersion` and report date/status/returns definitions and coverage limitations alongside forecasts. |
| Cancellations/history | Current status only; no status-history table | Decide and implement historical capture or explicitly accept/document survivorship bias; verify whether audit data is sufficient before relying on it. |

---

## 4. Required future fixture changes and acceptance criteria

No fixture changes were made in this review. Future work may use only existing approved fixture mechanisms: backend integration helpers such as `createSalesOrder`/`addSalesOrderLine` calling reviewed SQL functions, existing runtime setup helpers, and isolated disposable `_test` database workflows. Do not use destructive `prepare-test-db.mjs`, migrations or shared/development/production/Neon databases for this review, and do not backfill production data.

When authorized, fixtures should be updated to satisfy all of the following acceptance criteria:

1. **Deterministic dates:** Use fixed calendar dates (or an explicit deterministic anchor), never `Date.now()`/wall-clock-dependent demand dates, so repeated runs produce identical measurements.
2. **Explicit date coverage:** Each confirmed line has an explicit `requestedDate` except dedicated missing-date negative cases; missing-date rows are asserted separately and excluded from dated aggregates.
3. **Complete series coverage:** Include at least one organization/product/warehouse series with an exact, continuous requested-date range covering zero-demand days (days with no orders) as well as demand days; assert calendar span, distinct demand days and days without demand independently.
4. **Threshold boundaries:** Exercise 27, 28, 29, 90 and 91 consecutive calendar days so `NO_OBSERVED_DEMAND` (28-day complete coverage), `NEEDS_DATA` and ML eligibility (90-day) boundaries are tested without conflating them.
5. **Multi-series isolation:** Include multiple organizations, products and source warehouses, including a warehouse with no demand, to verify grouping and tenant isolation.
6. **Status lifecycle cases:** Create orders in `DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `PARTIALLY_SHIPPED`, `SHIPPED` and, where a supported transition exists, `CLOSED`; include an order confirmed then cancelled while `APPROVED` to demonstrate/verify the cancellation-survivorship behavior. Do not invent an unsupported `CLOSED` transition; document if unreachable.
7. **Quantity/shipment cases:** Include partial shipments, shipment reversal, over-shipment within tolerance and reversal back to lower shipped quantity; assert ordered quantity is counted once and shipped/ordered differences are explicit.
8. **Return cases:** Include posted customer return and return reversal (and cancelled/unposted where valid), asserting whether returns are gross or netted once that policy is decided and that return posting does not mutate order status/shipped quantity.
9. **Date edge cases:** Include backdated and future `requestedDate` values and an organization timezone differing from UTC only if the approved policy includes timezone conversion; otherwise assert date-only semantics. Include malformed/null dates in negative tests only.
10. **Expected-result assertions:** Each fixture scenario asserts exact aggregate counts/quantities for `history-check.sql` (or its approved successor), including missing-date count/percentage and 28/90-day thresholds, with reruns deterministic.
11. **Isolation and labeling:** Fixture runs use only disposable test databases with read-only measurement verification where queried; outputs and documentation label the data as test-fixture evidence, never production evidence.

---

## 5. Risks and recommended owner decisions

| Decision | Owner | Risk if left open |
|---|---|---|
| D-01 date source and fallback (Option A/B/C; meaning and range of `requestedDate`) | Product Owner + Operations; Backend Lead confirmation | Silent fallback mixes entry date with demand date; required-date change breaks existing callers; excluding dates leaves most current fixture lines out and creates `NEEDS_DATA`. |
| Confirmed-status history and cancellation treatment (including `CLOSED` reachability) | Product Owner + Finance/Operations | Current-status filtering retroactively removes cancelled demand and creates backtest survivorship bias; including unreachable `CLOSED` confuses definition. |
| Ordered versus shipped quantity and over-shipment/reversal treatment | Product Owner + Operations/Finance | Forecasts may measure committed demand or fulfilled demand inconsistently; over-shipment and reversals can distort series. |
| Customer-return netting and date attribution (D-05) | Product Owner + Finance | Gross demand overstates true demand after returns; netting at the wrong date distorts historical and future periods. |
| Representative production data source and measurement authorization | Data/Analytics Lead + Product Owner | Test fixtures cannot validate production coverage; 28/90-day readiness remains `UNKNOWN` and ML adoption cannot be justified. |

**Recommended next step (not a policy approval):** Have the Product Owner/Operations and Backend Lead review this document and explicitly record D-01 (date source/fallback and lifecycle/returns/quantity choices) before any implementation. Then, separately authorize fixture updates under the approved fixture workflow and run deterministic validation on disposable test data. Production data-volume/coverage assessment requires a separate approved, isolated read-only measurement; until then production readiness remains `UNKNOWN`.
