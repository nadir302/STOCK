# Business Decisions Required (StockFlow 360 Backend)

Status: **NOT APPROVED**. These are decision proposals only. No speculative business rule was implemented in code. Historical migrations and verified behavior remain unchanged.

Repository baseline (verified): `backend-finish` @ `239857c0d698b34768eb9afe706d2654d81a9415` (clean).

## D1 — Customer return disposition policy (returns / inventory / supplier linkage)

**Current behavior (verified):** `create_customer_return_disposition` / `approve_customer_return_disposition` (`20261221240000_d_return_disposition`) allow disposition only for POSTED customer returns with QUARANTINED lines, full line quantity, one disposition per line. Approval is atomic, idempotent (`return_disposition.create/approve`), tenant-scoped, permissioned (`returns.manage_customer_return`), SoD-enforced, audited. RESTOCK => `QUARANTINE_RELEASE` (QUARANTINED->ON_HAND). SCRAP => `SCRAP`. RETURN_TO_SUPPLIER => inventory-side `SUPPLIER_RETURN` movement only (no `SupplierReturn` document).

**Missing behavior:** SupplierReturn document linkage; partial quantity disposition; multiple dispositions per line; cancel/reopen/reverse disposition.

**Options:**
- D1-A (recommended safe default): Keep inventory-only RETURN_TO_SUPPLIER movement; do **not** auto-create SupplierReturn. Add explicit `supplierReturnId` linkage only when a user creates a SupplierReturn separately (future). Keep one disposition per line, full quantity, immutable after approval.
- D1-B: Auto-create SupplierReturn draft/document on RETURN_TO_SUPPLIER approval. Requires supplier/PO linkage rules and document ownership semantics.
- D1-C: Allow partial/multiple dispositions by quantity split (new disposition lines/quantities, remaining quantity tracking, concurrency locks).

**Impact:**
- DB: D1-A none. D1-B new FK/columns (`supplierReturnId`), transaction coupling, reversal rules. D1-C new quantity columns/constraints, unique-key redesign (`one per line` -> per line/sequence), movement quantity changes.
- API: D1-B response adds linked document id; D1-C DTO adds quantity/line split fields and list/detail shape changes.
- Permissions: reuse `returns.manage_customer_return`; D1-B may also require purchasing return permissions.
- Idempotency: keep existing ops; D1-C may need new op or payload-shape versioning.
- Audit: add `supplierReturnId` / split quantities / reversal metadata keys.
- Tests: DB function + API + matrix + concurrency + cross-tenant + SoD + idempotency conflict/replay.

**Dependencies:** Customer returns, supplier returns, inventory movements, audit/idempotency allow-lists.
**Authorized now:** No (business decision required). Independent safe work: none beyond existing baseline.

## D2 — Disposition cancellation / reopening

**Current behavior:** Disposition row/approval is immutable (`return_disposition_immutable` trigger); no cancel/reopen.

**Options:**
- D2-A (recommended): No reopen. Corrections via compensating movement/documented reversal workflow (new explicit command), with SoD and audit.
- D2-B: Allow reopen from PENDING only (before approval). Limited value.
- D2-C: Allow reversal after approval with compensating stock movement and status trail.

**Impact:** DB new state machine/audit fields/reversal function; API new endpoint; permissions/idempotency op (`return_disposition.reverse/cancel`); tests for stock reversal, double-reverse, SoD, tenant isolation.
**Dependencies:** D1 quantity model, inventory movement reversal rules.
**Authorized now:** No.

## E1 — Quality inspection scope / partial / sampling

**Current behavior (verified):** One inspection per POSTED GRN with QUARANTINED lines; one `InspectionItem` per quarantined GRN line, full quantity; record decision once; approval executes movements atomically.

**Missing behavior:** Partial quantity inspection, sampling plans, split dispositions.

**Options:**
- E1-A (recommended default): Keep full-line inspection for now; add explicit "inspection quantity == received quantity" invariant in docs/UI contract.
- E1-B: Partial/split inspection lines by quantity. Requires line quantity model, remaining quantity, multiple items per GRN line, movement qty = approved qty.
- E1-C: Sampling plans (AQL/sample size). Requires new master data and policy engine.

**Impact:** D1-B/C style DB redesign (`InspectionItem` uniqueness/quantity fields), API DTO changes, idempotency payload changes, audit keys, heavy tests. C is a new module.
**Dependencies:** GRN lines, inventory movements, product/lot/serial rules.
**Authorized now:** No.

## E2 — Quality non-conformance / CAPA / reopen

**Current behavior:** No NCR/CAPA model; decided items immutable before approval; approval terminal.

**Options:**
- E2-A (recommended): Keep terminal approval; add NCR/CAPA as a separate future module with links to inspection IDs.
- E2-B: Allow reopen/re-record before approval only.
- E2-C: Full CAPA workflow (NCR, root cause, corrective/preventive actions, verification, closure).

**Impact:** E2-A none now. E2-B DB trigger/state changes + audit/idempotency. E2-C new tables/functions/APIs/permissions/audit keys.
**Dependencies:** Quality inspection, users/roles, audit.
**Authorized now:** No.

## E3 — Quality linkage / gates

**Current behavior:** RETURN_TO_SUPPLIER is inventory-side only; no quality gates for returns/manufacturing.

**Options:**
- E3-A (recommended): Keep inventory-side RETURN_TO_SUPPLIER; no automatic gates. Document manual process.
- E3-B: Block customer-return restock or manufacturing consumption based on quality status (policy-driven). Requires explicit gate rules per product/process.

**Impact:** B affects inventory/manufacturing/returns DB functions and APIs; high regression risk.
**Dependencies:** D1, manufacturing/returns workflows.
**Authorized now:** No.

## G1 — Platform authentication and organization provisioning (BLOCKED)

**Current behavior (verified):** Tenant-scoped admin only (`admin_*` DB functions, `/admin/*` routes). No platform identity/auth model; platform-wide org creation absent.

**Missing behavior:** Platform admin authentication, platform authorization, org provisioning/management API.

**Options:**
- G1-A (recommended): Separate platform principal model (`PlatformAdmin` already exists as table) + dedicated auth flow/session claims (`actorType=PLATFORM_ADMIN`), strict platform-only routes (`/platform/*`), audited provisioning function creating Organization + initial ORG_ADMIN invitation/user bootstrap.
- G1-B: Reuse AppUser with special global role. Higher privilege-escalation risk; not recommended.

**Impact:**
- DB: platform session/auth functions, provisioning function, audit actions, maybe new idempotency ops (`platform.create_organization`, `platform.invite_org_admin`).
- API: new auth/controller/module; no tenant orgId in platform routes.
- Permissions: platform permission catalog separate from tenant permissions.
- Security: highest risk; requires MFA/strong controls (out of scope to invent).
- Tests: auth, privilege escalation, tenant isolation, audit, idempotency.
**Dependencies:** Existing `PlatformAdmin` table, auth module, audit/idempotency.
**Authorized now:** **No** (explicitly blocked until real platform identity/auth model is approved). 

## H1 — Post-dispatch cancellation / return-to-stock

**Current behavior (verified):** `cancel_delivery_shipment` allows DRAFT only. Dispatch sets IN_TRANSIT; delivery confirmation requires recipient+deliveredAt; exceptions are OPEN/RESOLVED.

**Missing behavior:** Cancel after dispatch, return-to-stock, failed-delivery reversal.

**Options:**
- H1-A (recommended): Allow cancellation only before dispatch (current). For post-dispatch failure use EXCEPTION -> RESOLVE -> IN_TRANSIT or DELIVERED; no stock reversal.
- H1-B: Add `CANCELLED_AFTER_DISPATCH` state with mandatory return-to-stock decision and inventory movement policy. Requires explicit stock ownership/location rules.
- H1-C: Treat undelivered as customer-return initiation (separate workflow).

**Impact:** DB state machine/trigger/function changes, possible inventory movements, new idempotency ops/audit keys, API endpoints/DTOs, tests for stock and concurrency.
**Dependencies:** Sales shipment/inventory/returns policies.
**Authorized now:** No.

## H2 — Partial delivery / multi-leg / POD evidence

**Current behavior:** 1:1 DeliveryShipment per posted SalesShipment; one proof with recipientName+deliveredAt; no GPS/carrier/signature.

**Options:**
- H2-A (recommended): Keep 1:1 proof-of-delivery baseline; add optional proof metadata fields only if already supported (proofReference exists).
- H2-B: Partial deliveries/multi-leg shipments (new child shipment/leg model, quantities per leg).
- H2-C: Carrier/GPS/signature integrations.

**Impact:** B/C require major schema/API redesign and external integration contracts.
**Dependencies:** Sales shipment lines, inventory, carriers, storage.
**Authorized now:** No.

## I1 — Missing ProductCost on consumption

**Current behavior (verified):** GRN post updates weighted-average ProductCost when unitCost provided. Production consumption stamps `StockMovementCost` using current ProductCost; when no ProductCost row exists, consumption stamps zero unit/total cost and does not decrement ProductCost totals (explicit fallback assumption). Inventory valuation uses onHandQuantity * averageCost (missing row => 0).

**Missing behavior:** Approved finance policy for missing cost basis.

**Options:**
- I1-A (recommended enterprise-safe): Block production posting/consumption costing when required ProductCost is missing; return deterministic business error. Requires backfill/standard-cost setup path.
- I1-B: Allow with explicit configured fallback standard cost (tenant/product-level), audit fallback usage.
- I1-C: Keep zero-cost fallback but mark/report as missing-cost exception (current behavior).

**Impact:**
- DB: A changes post_production_order to raise; B adds fallback source tables/fields; C keeps function but adds reporting/audit metadata.
- API: new error mapping/docs; B needs config endpoints.
- Permissions: B needs costing config permission.
- Audit/idempotency: audit fallback/blocked reason; no new idempotency op unless new endpoint.
- Tests: production posting blocked/fallback cases, valuation/reporting, concurrency.
**Dependencies:** ProductCost, production posting, reports.
**Authorized now:** **No** (would change accounting behavior; requires explicit approval).

## I2 — Cost adjustments / COGS / landed cost

**Current behavior:** Weighted average only; no landed cost, no COGS posting, no cost adjustment workflow.

**Options:**
- I2-A (recommended): Defer; document boundaries.
- I2-B: Add manual cost adjustment with audit/approval/SoD.
- I2-C: Add landed cost allocation and COGS subledger.

**Impact:** B/C major schema/API/finance integration.
**Dependencies:** Accounting policy, procurement, sales, production.
**Authorized now:** No.

## Independent tasks completed now (no business-rule invention)

1. Verified git baseline is clean and matches expected HEAD/branch/identity.
2. Reconciled and expanded `docs/backend/business-decisions-required.md` into implementation-ready decision proposals (D1-D2, E1-E3, G1, H1-H2, I1-I2) with DB/API/permission/idempotency/audit/test/dependency/authorization fields.
3. No code/schema/API behavior changes made (no speculative policy changes).

## Tasks still blocked

- D1-D2, E1-E3, G1, H1-H2, I1-I2: all require explicit business/finance/security approval before implementation.
- No remaining safe backend feature implementation identified that does not risk inventing policy or refactoring stable green paths.
