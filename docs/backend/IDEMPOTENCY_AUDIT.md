# IDEMPOTENCY AUDIT (final snapshot)

**Date:** 2026-12-21  | **Branch:** backend-finish

## Contract
- Mutating business endpoints require `Idempotency-Key` header (no random fallback; no body-key source).
- DB-backed idempotency (`IdempotencyRecord`) with atomic claim/complete, payload hash, actor binding, operation allow-list check constraint.
- Same key + same payload => replay same result. Same key + different payload => conflict (`IDEMPOTENCY_PAYLOAD_MISMATCH`). Different actor => conflict (`IDEMPOTENCY_ACTOR_MISMATCH`).

## Coverage
- All mutating endpoints in runtime security matrix exercise missing/invalid idempotency behavior where applicable.
- New operations added to `IdempotencyRecord_operation_check` in same migrations as new functions (transfers, admin, costing-related GRN/post flows as applicable).
- Transfer dispatch uses per-line deterministic idempotency keys derived from order-level key for TRANSFER_OUT/IN legs.
- Production posting uses deterministic per-leg/per-consumption keys inside DB function.

## Evidence
- Full integration suite PASS (51/378) including idempotency contract/property tests (`p1b-idempotency-contract`, `p1b-concurrency-idempotency`, defect regression tests).
- `contract-api.integration-spec.ts` PASS.

## Gaps / limits
- No idempotency record retention/cleanup policy defined.
- No distributed load test for idempotency races beyond integration/property coverage.
