# MASTER BACKEND GAP AUDIT (final snapshot)

**Date:** 2026-12-22  | **Branch:** backend-finish  | **Base HEAD:** c0020a2 + Slice E changes

## Closed / implemented (with tests)
- DB-0..DB-6 schema + runtime functions/migrations (historical, untouched).
- S1 hardening slices, DTO validation, error/idempotency contract tests, security matrix (163 routes, current baseline), route audit.
- S4 lifecycle closure, traceability.
- A cross-tenant hardening (uniform 404).
- B DB-3b HTTP endpoints (adjustments/counts/discrepancies).
- C catalog/warehouse mutations + zones + pagination compat.
- D customer return inspection/disposition minimum baseline (customer return lines; RESTOCK/SCRAP/RETURN_TO_SUPPLIER; SoD; idempotent API; tests).
- E goods receipt quality inspection minimum authorized baseline (QualityInspection/InspectionItem; PENDING/PASSED/FAILED/QUARANTINED; QUARANTINE_RELEASE on PASSED; SCRAP/SUPPLIER_RETURN on FAILED; SoD; idempotent API; 8 tests).
- F transfer order workflow (DB + API + tests).
- G tenant-scoped org admin (DB + API + tests); no platform org creation.
- I weighted-average costing (GRN + production consumption stamping) + inventory valuation report.
- J read-only reporting endpoints (`reports.read`).

## Partial / limited
- Costing: weighted-average only; no FIFO; production consumption defaults to 0 when no ProductCost basis exists (explicit assumption). Valuation depends on ProductCost rows.
- Reporting: operational/minimal; production-consumption-variance is BOM-vs-actual proxy (not financial). Supplier performance is PO/receipt-count based.
- Returns disposition (D): customer return lines only; full-line qty, no partial/cancellation/reopen; RETURN_TO_SUPPLIER is inventory movement only (no SupplierReturn document).
- Quality inspection (E): goods receipts only; one inspection per receipt; one item per QUARANTINED line (full quantity); no inspection plans/sampling, CAPA/non-conformance, partial/reopen, dedicated SupplierReturn document, or return/manufacturing inspection gating. Permissions/SoD limited to documented baseline.
- OpenAPI: generated from source (147 operations / 76 schemas); contract test validates routes/refs/typed bodies.
- Unit test config: default jest.config.cjs; no `jest.unit.config.cjs`.

## Blocked (business decision required)
- H Transportation/delivery: scope/fields/authority/workflow.
- Platform-wide organization creation: requires platform auth model (not present).
- D/E policy extensions beyond authorized minimum baseline (inspection stages/plans, CAPA, partial/reopen, supplier-return document integration): owner decisions required.

## Not implemented / operational gaps
- No frontend, no CI/CD, no Docker app image, no observability/alerting, no backup/restore drill, no load/perf tests.
- RLS not adopted (tenant isolation by app/DB-function scoping).
- No idempotency retention/cleanup policy.

## Slice H update (2026-12-22, transportation / delivery minimum baseline)
- Implemented: tenant-scoped Vehicle/Driver master records; DeliveryShipment 1:1 to existing POSTED same-tenant SalesShipment; lifecycle DRAFT->IN_TRANSIT->DELIVERED with IN_TRANSIT<->EXCEPTION (OPEN/RESOLVED) and DRAFT-only cancel; DeliveryProof (recipientName+deliveredAt); append-only ShipmentEvent; DB functions with permission/tenant/state/idempotency/audit; 16 API routes; 4 permissions; 10 idempotency ops; 10 audit keys.
- Evidence (stockflow_test, DB name verified before every DB-touching command): prepare-test-db PASS (22 migrations incl. 20261221260000_h_transportation_delivery); prisma generate PASS; tsc PASS; h-transportation-delivery 4/4 PASS; OpenAPI regenerated 163 ops/88 schemas; openapi-contract 3/3 PASS; route-audit 2/2 PASS; runtime matrix 163 routes / 479 tests PASS, INTERNAL_ERROR count 0; unit 4 suites/24 tests PASS; full integration suite PASS 54 suites / 870 tests (484.082s, `--testTimeout=30000` rerun after pre-existing 5s-default-timeout flake in `db3b-reconciliation-property.integration-spec.ts` 200-op case; same test passed 4/4 isolated with 30s timeout; no H regression).
- Remaining gaps (H): no GPS/carrier/route optimization/POD signature/partial delivery/multi-leg/post-dispatch cancellation policy. Broader program gaps unchanged (platform org creation, frontend/CI/Docker/observability/perf/backup, etc.).

## I1-A update (2026-12-22, missing cost basis guard - approved)
- Approved decisions applied for documentation: D1-A+D2-A, E1-A+E2-A+E3-A, H1-A+H2-A, I1-A+I2-A. G1-A deferred (no platform auth model).
- I1-A implemented (additive): `20261222110000_i_missing_cost_basis_guard` replaces `post_production_order` to block production consumption when ProductCost basis is missing/invalid (null/negative). Legitimate zero averageCost allowed when ProductCost row exists. No partial movement/stock/cost/production-status side effects.
- Error mapping: `production_cost_basis_missing/invalid` -> 409 CONFLICT (`db-error.ts`).
- Regression tests: `i-missing-cost-basis.integration-spec.ts` (5 PASS). Existing production tests updated to provide valid cost basis.
- Validation (stockflow_test verified): prepare-test-db PASS (23 migrations), prisma generate PASS, tsc PASS, OpenAPI 163/88 PASS, contract 3 PASS, route-audit 2 PASS, matrix 163 routes / 479 tests / INTERNAL_ERROR 0 PASS, full integration 55 suites / 875 tests PASS (259.823s, `--testTimeout=30000`), exit 0.
- Remaining I gaps: FIFO/landed cost/COGS/subledger/cost adjustments still deferred (I2-A). G platform provisioning still blocked.
