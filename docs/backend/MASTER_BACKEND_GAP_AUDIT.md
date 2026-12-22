# MASTER BACKEND GAP AUDIT (final snapshot)

**Date:** 2026-12-22  | **Branch:** backend-finish  | **Base HEAD:** c0020a2 + Slice E changes

## Closed / implemented (with tests)
- DB-0..DB-6 schema + runtime functions/migrations (historical, untouched).
- S1 hardening slices, DTO validation, error/idempotency contract tests, security matrix (147 routes), route audit.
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
