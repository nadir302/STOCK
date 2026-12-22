# Business Decisions Required (StockFlow 360 Backend)

Status: **DECISIONS RESOLVED FOR THIS SCOPE (per user instruction, 2026-12-22).** D1-A+D2-A, E1-A+E2-A+E3-A, H1-A+H2-A, I1-A+I2-A approved and applied where implementation was required. G1-A platform org creation remains **DEFERRED/BLOCKED** (no platform identity/auth model) — not implemented.

Repository baseline (verified): `backend-finish` @ `d486b521f6a4f692d691629552cc8e8405e5cf76` before this implementation pass.

## D — CUSTOMER RETURN DISPOSITION (APPROVED: D1-A + D2-A)

**Current/approved behavior (verified):** `create_customer_return_disposition` / `approve_customer_return_disposition` (`20261221240000_d_return_disposition`) allow disposition only for POSTED customer returns with QUARANTINED lines, full line quantity, one disposition per line. Approval is atomic, idempotent (`return_disposition.create/approve`), tenant-scoped, permissioned (`returns.manage_customer_return`), SoD-enforced, audited. RESTOCK => `QUARANTINE_RELEASE` (QUARANTINED->ON_HAND). SCRAP => `SCRAP`. RETURN_TO_SUPPLIER => inventory-side `SUPPLIER_RETURN` movement only (no `SupplierReturn` document). Approved dispositions are immutable; no cancel/reopen.

**Decision:** D1-A + D2-A approved. No automatic SupplierReturn document. No partial/multiple dispositions. No cancel/reopen of approved disposition. Corrections only via future explicit compensating workflow if/when inventory reversal semantics are formally defined.

**Implementation impact:** No code/schema change required (existing implementation matches). Regression coverage already present (`d-return-disposition.integration-spec.ts`).

**Still blocked / future:** SupplierReturn procurement document linkage, partial/multiple dispositions, compensating reversal workflow.

## E — GOODS RECEIPT QUALITY INSPECTION (APPROVED: E1-A + E2-A + E3-A)

**Current/approved behavior (verified):** One inspection per POSTED GRN with QUARANTINED lines; one `InspectionItem` per quarantined GRN line, full quantity; record decision once; approval executes movements atomically. PASSED=>QUARANTINE_RELEASE, FAILED+SCRAP=>SCRAP, FAILED+RETURN_TO_SUPPLIER=>inventory-side SUPPLIER_RETURN, QUARANTINED=>no release. SoD (approver != creator/recorder), tenant-scoped, permissioned, idempotent, audited. Terminal after approval.

**Decision:** E1-A + E2-A + E3-A approved. No partial/sampling/AQL. No CAPA/NCR subsystem. No reopen. No automatic SupplierReturn document. No automatic cross-domain quality gates.

**Implementation impact:** No code/schema change required (existing implementation matches). Regression coverage already present (`e-quality-inspection.integration-spec.ts`).

**Still blocked / future:** sampling/partial inspection, NCR/CAPA module, reopen/reinspect policy, SupplierReturn linkage, quality gates for returns/manufacturing.

## G — ORGANIZATION ADMINISTRATION (APPROVED: G1-A deferred)

**Current/approved behavior (verified):** Tenant-scoped admin only (`admin_*` DB functions, `/admin/*` routes): user/invitation/role/permission/assignment/audit, last-ORG_ADMIN protection. `PlatformAdmin` table exists in schema but no platform auth/session/authorization/provisioning flow.

**Decision:** G1-A selected as future architecture, but implementation is **DEFERRED/BLOCKED**. Do not implement platform-wide org creation now.

**Required future architecture (not implemented):** separate platform principal, dedicated platform auth/session claims, explicit PLATFORM_ADMIN authorization, dedicated `/platform/*` routes, audited provisioning functions, atomic org creation + initial ORG_ADMIN bootstrap, MFA/security controls, recovery/bootstrap policy.

**Implementation impact:** None in this pass (by decision). No fake platform auth/bypass added.

**Blocked:** platform identity/auth model, MFA/bootstrap/recovery policy, platform provisioning endpoints.

## H — TRANSPORTATION / DELIVERY (APPROVED: H1-A + H2-A)

**Current/approved behavior (verified):** 1:1 `DeliveryShipment` per existing POSTED same-tenant `SalesShipment`; lifecycle DRAFT->IN_TRANSIT->DELIVERED with IN_TRANSIT<->EXCEPTION (OPEN/RESOLVED, one open) and DRAFT->CANCELLED only; dispatch requires ACTIVE vehicle+driver; proof requires recipientName+deliveredAt (immutable); append-only ShipmentEvent; idempotent/audited/permissioned DB functions.

**Decision:** H1-A + H2-A approved. Cancel only while DRAFT. No post-dispatch cancellation. Post-dispatch failures use EXCEPTION workflow; no automatic inventory reversal/return-to-stock. No partial delivery/multi-leg. No mandatory signature capture/document storage; keep existing proof model (recipientName, deliveredAt, optional proofReference). GPS/route optimization/carrier integrations deferred.

**Implementation impact:** No code/schema change required (existing implementation matches). Regression coverage already present (`h-transportation-delivery.integration-spec.ts`).

**Still blocked / future:** post-dispatch cancel/return-to-stock policy, partial/multi-leg delivery, POD evidence expansion, carrier/GPS integrations.

## I — INVENTORY COSTING / FINANCE (APPROVED: I1-A + I2-A)

**Previous behavior:** production consumption stamped zero when ProductCost row was missing (explicit assumption).

**Approved behavior (implemented):** Before production consumption posting, DB-authoritative `post_production_order` verifies a valid ProductCost basis exists for each consumed component. Missing ProductCost row or null/negative averageCost => reject with `CONFLICT` / `production_cost_basis_missing` (`Product cost basis is required before production consumption`). Legitimate zero averageCost is allowed only when a ProductCost row exists with `averageCost >= 0`. On rejection: no stock movement, no stock decrement, no StockMovementCost row, no production status change, no partial audit/costing side effects (transaction rollback). Weighted-average GRN costing unchanged. FIFO/landed cost/COGS/subledger deferred.

**Implementation impact (additive):**
- Migration: `apps/api/prisma/migrations/20261222110000_i_missing_cost_basis_guard/migration.sql` (replaces `post_production_order` with pre-posting cost-basis guard; preserves security definer/search_path/grants/idempotency/audit behavior).
- Error mapping: `apps/api/src/common/db-error.ts` maps `production_cost_basis_missing/invalid` to 409 CONFLICT.
- Tests: `apps/api/test/i-missing-cost-basis.integration-spec.ts` (5 PASS) + regression updates in `backend-api`, `backend-workflows`, `s3-e2e-chain`, `s1-manufacturing-dto-validation`, `db6-manufacturing` to provide valid cost basis.
- Docs: `docs/backend/assumptions.md` updated.

**Still blocked / future:** cost adjustments, landed cost, COGS posting, finance subledger/journals, FIFO; finance policy for standard/fallback costing configuration (if ever desired).

## Independent tasks completed in this pass

- Verified baseline on `backend-finish` at `d486b52` (clean, expected identity).
- Implemented approved I1-A missing-cost precondition in DB-authoritative production posting path (additive migration) + deterministic API error mapping.
- Added/updated regression tests for missing/invalid/zero cost, no side effects, idempotency, cross-tenant. Updated existing production tests that previously relied on uncosted consumption.
- Verified D/E/H/G against approved decisions; no speculative code changes.

## Tasks still blocked

- G1 platform auth/org provisioning (explicitly deferred).
- D/E/H future-scope items listed above.
- I2 finance scope (FIFO/landed/COGS/subledger/adjustments).