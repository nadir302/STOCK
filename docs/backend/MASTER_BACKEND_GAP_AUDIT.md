# MASTER BACKEND GAP AUDIT (final snapshot)

**Date:** 2026-12-21  | **Branch:** backend-finish  | **HEAD:** 6056291

## Closed / implemented (with tests)
- DB-0..DB-6 schema + runtime functions/migrations (historical, untouched).
- S1 hardening slices, DTO validation, error/idempotency contract tests, security matrix (141 routes), route audit.
- S4 lifecycle closure, traceability.
- A cross-tenant hardening (uniform 404).
- B DB-3b HTTP endpoints (adjustments/counts/discrepancies).
- C catalog/warehouse mutations + zones + pagination compat.
- F transfer order workflow (DB + API + tests).
- G tenant-scoped org admin (DB + API + tests); no platform org creation.
- I weighted-average costing (GRN + production consumption stamping) + inventory valuation report.
- J read-only reporting endpoints (`reports.read`).

## Partial / limited
- Costing: weighted-average only; no FIFO; production consumption defaults to 0 when no ProductCost basis exists (explicit assumption). Valuation depends on ProductCost rows.
- Reporting: operational/minimal; production-consumption-variance is BOM-vs-actual proxy (not financial). Supplier performance is PO/receipt-count based.
- OpenAPI: generated from source; contract test validates routes/refs/typed bodies.
- Unit test config: default jest.config.cjs; no `jest.unit.config.cjs`.

## Blocked (business decision required)
- D Returns inspection/disposition (DB-5c): inspection stages, disposition codes/transitions, SoD, availability rules.
- E Quality inspection/CAPA: inspection plans, hold/release, nonconformance.
- H Transportation/delivery: scope/fields/authority/workflow.
- Platform-wide organization creation: requires platform auth model (not present).

## Not implemented / operational gaps
- No frontend, no CI/CD, no Docker app image, no observability/alerting, no backup/restore drill, no load/perf tests.
- RLS not adopted (tenant isolation by app/DB-function scoping).
- No idempotency retention/cleanup policy.
