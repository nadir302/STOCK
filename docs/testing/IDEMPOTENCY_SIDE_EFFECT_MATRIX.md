# Idempotency / Side-Effect Matrix

## Source (actual evidence)
- Fresh full backend integration (this pass, stockflow_test verified): **55 suites / 875 tests PASS, exit 0** (`pnpm test:integration`).
- Targeted integration (this pass, stockflow_test verified): **4 suites / 494 tests PASS** (`db3b-adjustments`, `db3b-counts`, `db3b-reconciliation-property`, `s2-runtime-security-matrix`).
- Prior runtime API smoke (stockflow_test): product create same key+same payload => same result, no duplicate (count=1); different key+same SKU => 409.
- Real browser E2E (stockflow_test): 24/24 PASS; sampled duplicate/terminal refusals observed (adjustment duplicate post, stock count duplicate post/terminal submit, transfer post-terminal receive/cancel/over-receipt).

## Critical mutation families (contract/implementation present; evidence sampled)
| Family | Examples (OpenAPI) | Evidence | Status |
|---|---|---|---|
| Admin mutations | invite/revoke/deactivate/reactivate/role/permission | admin integration + S2/domain evidence; full suite PASS | PASS (sampled) |
| Catalog/warehouses master data | create/update/archive units/categories/products/warehouses/zones/locations | db2/s2 integration + smoke | PASS (sampled) |
| Inventory movements/reservations | post movement, reserve/consume/release/expire, reverse | db3a/def32 integration + browser E2E | PASS (sampled) |
| Inventory adjustments | create/submit/approve/reject/post | db3b integration + browser E2E negatives | PASS (sampled) |
| Inventory counts | create/add line/record/submit/approve/post | db3b integration + browser E2E negatives | PASS (sampled) |
| Transfer discrepancies/reconciliation | create/approve/cancel/resolve | integration coverage in full suite (domain) | PARTIAL (sampled) |
| Purchasing/GRN | PO submit/approve/reject/cancel, GRN create/lines/submit/post/reverse | db4/def32/backend-api integration | PASS (sampled) |
| Sales/shipments/returns | submit/approve/reject/cancel/post/reverse/disposition | db5a/db5b integration + browser E2E sampled | PASS (sampled) |
| Quality | create/add items/approve | e-quality integration + browser E2E | PASS (sampled) |
| Manufacturing | create BOM/order/components/activate/archive/post/reverse | db6/s1 integration + browser E2E | PASS (sampled) |
| Transfers | create/add line/approve/dispatch/receive/cancel | f-transfer* integration + browser E2E | PASS (sampled) |
| Transportation | create/update/dispatch/exception/resolve/confirm/cancel | h-transportation integration | PASS (sampled) |

## Required case coverage (honest)
| Case | Status | Notes |
|---|---|---|
| Same key + same payload | PARTIAL | Proven for sampled endpoints (e.g. product create smoke; integration suites). Not enumerated per critical mutation. |
| Same key + different payload | PARTIAL/NOT RUN | Not re-certified endpoint-by-endpoint in this pass. |
| Different key + same business operation | PARTIAL | Sampled (product SKU conflict 409). Not exhaustive. |
| Concurrent same-key requests | PARTIAL | db3a-concurrency-property and related suites exist/pass; not re-run as dedicated per-endpoint matrix this pass. |
| Retry after timeout/interrupted response | NOT RUN | No dedicated per-endpoint fault-injection rerun this pass. |
| Duplicate submit/approve/post/dispatch/receive | PASS (sampled) | Integration + browser negatives show refusals/no side effects in sampled flows. |
| No duplicate records/movements/ledger/balance effects | PASS (sampled) | Covered by passing integration invariants and sampled browser balance checks. |

## Gaps / blockers
- Exhaustive per-mutation idempotency matrix for every supported critical endpoint NOT RUN.
- Same-key-different-payload and retry-after-timeout behavior not re-certified endpoint-by-endpoint.
- No new idempotency contracts invented/changed.

## DB safety
- Only `stockflow_test` used for DB-touching operations; DB name verified before runs.
