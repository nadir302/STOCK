# IDEMPOTENCY AUDIT (final snapshot)

**Date:** 2026-12-22  | **Branch:** backend-finish

## Contract
- Mutating business endpoints require `Idempotency-Key` header (no random fallback; no body-key source).
- DB-backed idempotency (`IdempotencyRecord`) with atomic claim/complete, payload hash, actor binding, operation allow-list check constraint.
- Same key + same payload => replay same result. Same key + different payload => conflict (`IDEMPOTENCY_PAYLOAD_MISMATCH`). Different actor => conflict (`IDEMPOTENCY_ACTOR_MISMATCH`).

## Coverage
- All mutating endpoints in runtime security matrix exercise missing/invalid idempotency behavior where applicable.
- New operations added to `IdempotencyRecord_operation_check` in same migrations as new functions (transfers, admin, costing-related GRN/post flows as applicable, Slice D return dispositions, Slice E quality inspection).
- Slice E operations added: `quality_inspection.create`, `quality_inspection.record_item`, `quality_inspection.approve` (constraint total 104; prior baseline preserved). Deterministic constraint/message fallback maps idempotency payload/actor mismatches and quality guards even when the PG adapter omits the constraint field.
- Transfer dispatch uses per-line deterministic idempotency keys derived from order-level key for TRANSFER_OUT/IN legs.
- Production posting uses deterministic per-leg/per-consumption keys inside DB function.
- Slice E approval uses deterministic per-item leg numbers (`inventory_apply_movement` legNo) inside the approval transaction; replay returns the same inspection/item ids and does not create extra movements or audit rows.

## Evidence
- Full integration suite PASS (54 suites / 870 tests, current baseline) including idempotency contract/property tests (`p1b-idempotency-contract`, `p1b-concurrency-idempotency`, defect regression tests), `e-quality-inspection.integration-spec.ts`, and `h-transportation-delivery.integration-spec.ts` (replay/conflict for create/dispatch/exception/resolve/confirm/cancel paths where exercised).
- `contract-api.integration-spec.ts` PASS.
- `openapi-contract.integration-spec.ts` + `s1-security-route-audit.integration-spec.ts`: PASS (2 suites / 5 tests).

## Gaps / limits
- No idempotency record retention/cleanup policy defined.
- No distributed load test for idempotency races beyond integration/property coverage.

## Slice H additions (transportation / delivery)
- New idempotency operations (10, total 114): `vehicle.create`, `vehicle.update`, `driver.create`, `driver.update`, `delivery_shipment.create`, `delivery_shipment.dispatch`, `delivery_shipment.report_exception`, `delivery_shipment.resolve_exception`, `delivery_shipment.confirm_delivery`, `delivery_shipment.cancel`.
- All mutating H routes require `Idempotency-Key`; DB claim/complete/replay/conflict semantics unchanged.
- `IdempotencyRecord_operation_check` rebuilt additively from latest E baseline (104) plus H ops.
