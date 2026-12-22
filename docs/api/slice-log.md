
## 2026-12-20 — Resumed execution (backend-finish)

### Baseline (verified, stockflow_test only)
- TEST_MIGRATION_DATABASE_URL dbname=stockflow_test
- TEST_DATABASE_URL dbname=stockflow_test
- `node ./node_modules/prisma/build/index.js generate` (apps/api): PASS
- `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json` (apps/api): PASS
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand` (apps/api): PASS (3 suites, 11 tests)
- `node scripts/prepare-test-db.mjs` (apps/api): PASS (recreated stockflow_test, 12 migrations applied)
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=15000` (apps/api): PASS (27 suites, 251 tests, 0 failures, 248.45s)

### S1 — Contract hardening (partial, committed)
- Commit: `e68b5ee` feat(s1): harden API contracts (requestId, errors, pagination envelope)
- Commit: `1353efd` feat(s1): return pagination envelope for manufacturing and supply-chain lists
- Commit: `bd2bd1a` test(s1): cover unknown-route 404 envelope
- Changes: server-generated requestId only (ignore client X-Request-Id); db-error constraint-name fallback mapping; db-error unit spec; inventory+manufacturing+supply-chain list endpoints return `{items,nextCursor}`; contract integration test (401 envelope/requestId, client X-Request-Id ignored, 404 missing/cross-tenant no-leak, idempotency key required/invalid/payload mismatch, pagination bounds/cursor validation, unknown route 404 envelope); backend-api/supply-chain tests updated for envelope.
- Evidence:
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/contract-api.integration-spec.ts --testTimeout=15000`: PASS (1 suite, 8 tests)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/backend-api.integration-spec.ts test/backend-supply-chain.integration-spec.ts test/contract-api.integration-spec.ts --testTimeout=15000`: PASS (3 suites, 34 tests)
  - Full suite after S1(e68b5ee): 28 suites, 256 PASS, 2 FAIL (db4-purchasing 15s timeouts at 551.611s total; not regression) — `test/db4-purchasing.integration-spec.ts` rerun alone with `--testTimeout=30000`: PASS (1 suite, 15 tests)
  - Full suite NOT rerun after envelope follow-up commits (covered by targeted specs). 
- Remaining S1 gaps (NOT DONE): DTO whitelist/validation audit across all endpoints (many controllers still accept `any`; services validate); catalog/warehouse list endpoints still return raw arrays (not paginated envelope); OpenAPI contract alignment not produced; idempotency coverage not exhaustively tested across every domain POST (enforced by decorator where present).

### S2 — Security matrix (committed)
- Commit: `123d51a` test(s2): add security matrix integration coverage
- Coverage: 401 unauthenticated (representative endpoints), 403 missing permission, cross-tenant 404 no-leak + list isolation, invalid UUID 400, invalid DTO payload 400/no sensitive leak, auth response excludes passwordHash.
- Evidence:
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/security-matrix.integration-spec.ts --testTimeout=15000`: PASS (1 suite, 11 tests)
- Remaining S2 gaps (NOT DONE): exhaustive per-endpoint 401/403 matrix, resource ownership checks for every resource type, full DTO validation matrix, OpenAPI/security doc alignment.

### Blockers / notes
- `wip-unauthorized` (org-admin + warehouse-transfers) kept isolated; not merged.
- Previous-session claimed code fixes on backend-finish were not present in actual working tree at resume; actual repo state used.
- No full-suite rerun after S1 follow-up commits / S2 test commit (targeted specs passed). Full baseline before S1: 27/251 PASS.

### S3 — E2E chain (NOT COMPLETE)
- Attempted: `test/s3-e2e-chain.integration-spec.ts` (Purchase->Receipt->Production->Sale->Customer Return).
- Result: NOT COMMITTED / REMOVED. Failed during authoring due to payload shape mismatch (sales order creation expects inline lines/soNumber/sourceWarehouseId/sourceStorageLocationId; approve requires separate approver in some flows). No fabricated pass.
- Existing coverage present but not the exact single-chain S3 scenario: `backend-workflows.integration-spec.ts` (manufacturing post/reversal/idempotency/cross-tenant) and `backend-supply-chain.integration-spec.ts` (purchase/sales/returns workflows) PASS in baseline/targeted runs.
- Next: build S3 using confirmed shapes from backend-supply-chain helpers (approvedSo/postGrn/postShipment/receive+post customer return) and run on stockflow_test.

### Next execution checkpoint
- Complete S3 E2E test using confirmed API shapes; run it; then run affected integration specs.
- Finish S1 gaps (DTO whitelist audit for high-risk endpoints; OpenAPI alignment note/spec; catalog/warehouse pagination decision).
- Proceed S2 hardening gaps, then S4/S5 authorized modules.
- Before any further commit: run targeted tests + tsc; do not claim full green without output.

### S3 — E2E chain (committed)
- Commit: `44906cc` test(s3): add purchase-receipt-production-sale-return E2E chain
- File: `apps/api/test/s3-e2e-chain.integration-spec.ts`
- Flow (HTTP, stockflow_test): PO create/line/submit/approve -> GRN create/line/submit/post -> BOM/activate/MO/component/post -> SO (inline lines)/submit/approve -> shipment create/line/submit/post -> customer return create/line/submit/post.
- DB assertions after each major step: PO APPROVED, GRN POSTED + movement linked, balances after receipt (10), after production (RM 6 / FG 2), SO APPROVED, shipment POSTED + movement linked + balance (FG 1), customer return POSTED + movement linked + balance restored (FG 2), movement refs include PURCHASE_RECEIPT/SALES_SHIPMENT/CUSTOMER_RETURN.
- Evidence:
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s3-e2e-chain.integration-spec.ts --testTimeout=30000`: PASS (1 suite, 1 test)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s3-e2e-chain.integration-spec.ts test/backend-supply-chain.integration-spec.ts test/backend-workflows.integration-spec.ts --testTimeout=30000`: PASS (3 suites, 25 tests)

### S5 — Lot genealogy (committed, minimal)
- Commit: `8820caa` feat(s5): add lot genealogy read endpoint
- Files: `apps/api/src/inventory/inventory.controller.ts`, `apps/api/src/inventory/inventory.service.ts`, `apps/api/test/s5-lot-genealogy.integration-spec.ts`
- Added tenant-scoped `GET /api/v1/inventory/lots/:lotId/genealogy` using existing lot/movement primitives (no schema change). Returns lot + upstream/downstream movements and linked receipt/shipment/return/production-component lines.
- Evidence:
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s5-lot-genealogy.integration-spec.ts --testTimeout=30000`: PASS (1 suite, 1 test)

### S4 — Status
- NOT STARTED as a separate implementation slice. Core procurement/manufacturing/sales workflows already exist and were exercised/passing in S3 + existing supply-chain/workflows integration suites (PASS). No new S4 code changes committed.

### Final checkpoint
- Branch: `backend-finish` (no push). Commits this session: e68b5ee, 1353efd, bd2bd1a, 123d51a, 44906cc, a63972b, 8820caa.
- DB used: stockflow_test only (verified by dbname before prepare/migration commands).
- Full suite last full run: 28 suites / 256 PASS / 2 FAIL (db4-purchasing 15s timeouts, 551.611s) — db4 isolated rerun PASS (15/15). Not re-run after later commits.
- Remaining gaps: S1 DTO whitelist/validation audit across all endpoints; catalog/warehouse pagination decision; OpenAPI machine-readable spec; exhaustive idempotency matrix tests. S2 exhaustive per-endpoint 401/403/resource-ownership/DTO matrix. S4 formal gap closure. S5 deeper bidirectional genealogy (production output lot linkage) and more scenarios. Org Admin / Warehouse Transfers remain isolated on wip-unauthorized.

### Phase 0 — Fresh full-suite baseline (2026-12-21, verified)
- Branch/HEAD: backend-finish @ 8820caa (commits e68b5ee..8820caa present). git status: only ?? docs/api/slice-log.md.
- DB targets (names only): TEST_MIGRATION_DATABASE_URL dbname=stockflow_test; TEST_DATABASE_URL dbname=stockflow_test.
- Command: `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=15000` (apps/api)
- Exit code: 1
- Result: 31 suites total, 30 passed, 1 failed. 272 tests total, 271 passed, 1 failed.
- Duration reported: 50708.073 s (pathological; environment stall/hang suspected).
- Failure: `test/db1-schema-and-integrity.integration-spec.ts` > "DB-1 schema, catalog and relational integrity (integration) › migrated schema and seeded permission catalog › creates all DB-1 tables alongside the Prisma migrations table" — timeout 15000ms. Suite reported as 39620.003s in same run.
- Isolated reproduction (same stockflow_test, same config): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/db1-schema-and-integrity.integration-spec.ts --testTimeout=15000` => PASS (1 suite, 24 tests, 4.283s). Exit code 0.
- Classification: NOT a confirmed code regression. Evidence indicates environment stall/hang during full-suite run (pathological total duration). Not dismissed as flake without evidence; isolated reproduction passed. Full suite not re-run (would be second full suite) — baseline recorded as-is.
- No code changes, no staging, no commits during Phase 0.

### Phase 1A — Slice 1 (committed)
- Commit: `d3b1335` feat(s1): wire catalog/warehouse DTO validation
- Files: `apps/api/src/catalog/catalog.controller.ts`, `apps/api/src/warehouses/warehouses.controller.ts`, `apps/api/src/warehouses/warehouses.service.ts`, `apps/api/src/warehouses/dto/create-warehouse.dto.ts`, `apps/api/src/warehouses/dto/create-location.dto.ts`, `apps/api/test/s1-dto-validation.integration-spec.ts`
- Changes: wired existing DTOs for POST /units,/categories,/products,/warehouses,/locations; route-level ValidationPipe(whitelist+forbidNonWhitelisted+transform); unknown props rejected; valid payloads preserved.
- Evidence-based mismatch fixed: Warehouse schema has no `type` field (service previously sent `type` -> Prisma INTERNAL_ERROR). Removed unsupported `type` from DTO/service. LocationType enum is STORAGE/RECEIVING/STAGING/DISPATCH (not PICKING); fixed service default to STORAGE and DTO enum validation.
- Evidence (stockflow_test):
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s1-dto-validation.integration-spec.ts test/db2-catalog-warehouse.integration-spec.ts test/contract-api.integration-spec.ts --testTimeout=15000`: PASS (3 suites, 40 tests)
- Untracked preserved: docs/api/phase1a-validation-audit.md, docs/api/slice-log.md.

### Phase 1A — Slice 2 (committed)
- Commit: `bf2c547` feat(s1): validate supply-chain list query params
- Files: `apps/api/src/operations/dto/list-supply-chain.query.ts`, `apps/api/src/operations/supply-chain.controller.ts`, `apps/api/test/s1-supply-chain-query-validation.integration-spec.ts`
- Endpoints: GET /suppliers,/purchase-orders,/goods-receipts,/customers,/sales-orders,/sales-shipments,/customer-returns,/supplier-returns
- Changes: typed ListSupplyChainQuery (cursor UUID, limit int 1..200); route-level ValidationPipe(whitelist+forbidNonWhitelisted+transform); unknown query params rejected.
- Evidence (stockflow_test):
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s1-supply-chain-query-validation.integration-spec.ts test/backend-supply-chain.integration-spec.ts test/contract-api.integration-spec.ts --testTimeout=15000`: PASS (3 suites, 40 tests)

### Phase 1A — Slice 3 (committed)
- Commit: `04c0d58` feat(s1): validate inventory write DTOs
- Endpoints: POST /api/v1/inventory/movements/post, /inventory/reservations, /inventory/reservations/consume, /inventory/reservations/release
- Files: `apps/api/src/inventory/inventory.controller.ts`, `apps/api/src/inventory/dto/post-movement.dto.ts`, `apps/api/src/inventory/dto/create-reservation.dto.ts`, `apps/api/src/inventory/dto/consume-reservation.dto.ts`, `apps/api/src/inventory/dto/release-reservation.dto.ts`, `apps/api/test/s1-inventory-dto-validation.integration-spec.ts`
- Decimal decision: quantities validated as decimal strings (`^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$`) — positive, no exponent, no JS float conversion, max 12 int + 6 frac digits (Decimal(18,6)). Existing string payloads preserved; numeric JSON quantities would now be rejected (safer for precision).
- Evidence (stockflow_test):
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s1-inventory-dto-validation.integration-spec.ts test/backend-api.integration-spec.ts test/contract-api.integration-spec.ts --testTimeout=15000: PASS (3 suites, 29 tests)

### Phase 1A — Slice 4 (committed)
- Commit: `cc5e61c` feat(s1): validate manufacturing write DTOs
- Endpoints (7): POST /api/v1/manufacturing/boms, /boms/lines, /boms/activate, /orders, /orders/components, /orders/post, /orders/reverse
- Files: `apps/api/src/operations/manufacturing.controller.ts`, `apps/api/src/operations/manufacturing/dto/create-bom.dto.ts`, `add-bom-line.dto.ts`, `activate-bom.dto.ts`, `create-production-order.dto.ts`, `record-production-component.dto.ts`, `production-order-id.dto.ts`, `apps/api/test/s1-manufacturing-dto-validation.integration-spec.ts`
- Decimal decision: quantities as decimal strings (`^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$`) positive, no exponent/float conversion, max 12 int + 6 frac (Decimal(18,6)). lineNo optional int 1..100000.
- Test note: initial test draft failed due to test-design (component qty mismatched BOM requirement -> DB BAD_REQUEST; one-active-BOM-per-product constraint). Fixed test only; no code/DTO change needed.
- Evidence (stockflow_test; no DB prepare/migration run):
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS (exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests, exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s1-manufacturing-dto-validation.integration-spec.ts test/db6-manufacturing.integration-spec.ts test/backend-workflows.integration-spec.ts test/contract-api.integration-spec.ts test/security-matrix.integration-spec.ts --testTimeout=15000`: PASS (5 suites, 43 tests, exit 0)

### Phase 1A — Slice 5 (committed)
- Commit: `20b39ac` feat(s1): validate supplier and purchase order DTOs
- Endpoints (5): POST /api/v1/suppliers, /purchase-orders, /purchase-orders/submit, /purchase-orders/approve, /purchase-orders/lines
- Files: `apps/api/src/operations/supply-chain.controller.ts`, `apps/api/src/operations/dto/create-supplier.dto.ts`, `create-purchase-order.dto.ts`, `purchase-order-id.dto.ts`, `add-purchase-order-line.dto.ts`, `apps/api/test/s1-procurement-dto-validation.integration-spec.ts`
- Decimal decision: orderedQuantity > 0; overReceiptTolerance >= 0 optional (service default '0' preserved); unitPrice >= 0 optional. Decimal strings only, no exponent/float, max 12 int + 6 frac (Decimal(18,6)). expectedDate kept as optional string (max 64) to match existing contract (DB casts ::date).
- No payload enums on these endpoints; N/A.
- Test note: initial test used same user for submit+approve -> DB/business 400 (not DTO). Fixed test to use separate approver user (matches existing backend-supply-chain pattern); no code change.
- Evidence (stockflow_test; no DB prepare/migration run):
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS (exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests, exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand test/s1-procurement-dto-validation.integration-spec.ts test/backend-supply-chain.integration-spec.ts test/db4-purchasing.integration-spec.ts test/contract-api.integration-spec.ts test/security-matrix.integration-spec.ts --testTimeout=15000`: PASS (5 suites, 59 tests, exit 0)

### Phase 1A - Slice 6 (committed)
- Commit: `cae663f` feat(s1): validate remaining supply-chain write DTOs
- Endpoints (24): POST /api/v1/goods-receipts, /goods-receipts/lines, /goods-receipts/submit, /goods-receipts/post, /goods-receipts/reverse; /customers, /sales-orders, /sales-orders/submit, /sales-orders/approve; /sales-shipments, /sales-shipments/lines, /sales-shipments/submit, /sales-shipments/post, /sales-shipments/reverse; /customer-returns, /customer-returns/lines, /customer-returns/submit, /customer-returns/post, /customer-returns/reverse; /supplier-returns, /supplier-returns/lines, /supplier-returns/submit, /supplier-returns/post, /supplier-returns/reverse
- Files: `apps/api/src/operations/supply-chain.controller.ts`, `apps/api/src/operations/dto/goods-receipt.dto.ts`, `customer.dto.ts`, `sales-order.dto.ts`, `sales-shipment.dto.ts`, `customer-return.dto.ts`, `supplier-return.dto.ts`, `apps/api/test/s1-supply-chain-dto-validation.integration-spec.ts`
- Notes: all supply-chain controller write routes now typed; shipment submit/post/reverse DTO preserves both `shipmentId` and `salesShipmentId` aliases; nested sales order lines validated (1..500, decimal strings, UUIDs); service defaults preserved.
- Evidence (stockflow_test; no DB prepare/migration run):
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json`: PASS (exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`: PASS (4 suites, 24 tests, exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=30000 test/s1-supply-chain-dto-validation.integration-spec.ts`: PASS (1 suite, 8 tests, exit 0)
  - `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=30000 test/backend-supply-chain.integration-spec.ts test/s1-procurement-dto-validation.integration-spec.ts test/s1-supply-chain-dto-validation.integration-spec.ts`: PASS (3 suites, 33 tests, exit 0)

### Phase 1B - OpenAPI contract (committed)
- Commit: `2bb0b12` feat(s1): add machine-readable OpenAPI contract and drift test
- Files: `apps/api/scripts/generate-openapi.mjs`, `apps/api/package.json`, `docs/api/openapi.json`, `docs/api/openapi-contract.md`, `apps/api/test/openapi-contract.integration-spec.ts`
- Evidence: generator deterministic source parse (73 ops / 47 DTO schemas at that commit); drift test compares exact path+method against Nest controller metadata; tsc PASS; openapi-contract PASS.

### Phase 1C - Idempotency contract test (committed)
- Commit: `123a000` test(s1): add API idempotency contract integration coverage
- Files: `apps/api/test/s1-idempotency.integration-spec.ts`
- Coverage: replay, payload mismatch, actor mismatch, operation namespace, header validation + body-field rejection, failed-validation key recovery.
- Evidence (stockflow_test): tsc PASS; unit 4 suites / 24 tests PASS; new suite 1 suite / 3 tests PASS (11.08s with `--testTimeout=30000`).

### Phase 1D - Route security audit (committed)
- Commit: `9b33e73` test(s1): audit route auth guards and permission catalog coverage
- Files: `apps/api/test/s1-security-route-audit.integration-spec.ts`
- Coverage: public allowlist exactly `GET /health` + `POST /auth/login`; `GET /auth/me` + `POST /auth/logout` auth-only; all business routes have `AuthGuard` + `PermissionsGuard` + permission present in DB catalog.
- Evidence: 1 suite / 2 tests PASS; tsc exit 0; 73 routes audited at that commit.

### S5 - Serial + document traceability (committed)
- Commit: `59fd1a3` feat(s5): add serial and document bidirectional traceability endpoints
- Files: `apps/api/src/inventory/inventory.controller.ts`, `apps/api/src/inventory/inventory.service.ts`, `apps/api/test/s5-serial-document-traceability.integration-spec.ts`, `docs/api/openapi.json`, `docs/api/openapi-contract.md`
- Endpoints: `GET /inventory/serials/:serialId/genealogy`; `GET /inventory/traceability/:documentType/:documentId` (`goods-receipt|sales-shipment|customer-return|supplier-return|production-order`). Read-only, tenant-scoped, no migration.
- Evidence (stockflow_test): tsc PASS; new suite 1 suite / 2 tests PASS (14.59s, login throttle env override/restore); OpenAPI regenerated; drift test 3/3 PASS.

### S4 - Lifecycle closure endpoints (committed)
- Commit: `565a325` feat(s4): expose lifecycle closure commands for PO, SO, BOM and inventory
- Files: `apps/api/src/operations/supply-chain.{controller,service}.ts`, `apps/api/src/operations/manufacturing.{controller,service}.ts`, `apps/api/src/operations/manufacturing/dto/archive-bom.dto.ts`, `apps/api/src/inventory/inventory.{controller,service}.ts`, `apps/api/src/inventory/dto/reverse-movement.dto.ts`, `apps/api/test/s4-lifecycle-closure.integration-spec.ts`, `docs/api/openapi.json`, `docs/api/openapi-contract.md`
- Endpoints (8): `POST /purchase-orders/reject`, `POST /purchase-orders/cancel`, `POST /sales-orders/reject`, `POST /sales-orders/cancel`, `POST /manufacturing/boms/archive`, `POST /inventory/movements/reverse`, `POST /inventory/transfer-groups/reverse`, `POST /inventory/reservations/expire`. Existing DB functions + P1B allow-list; no schema change.
- Test-design fix: initial s4 draft submitted a rejected PO for payload-mismatch test without resubmitting -> 400; corrected test ordering only (no code change). Removed an unused optional actor-mismatch branch in SO test; BOM archive actor mismatch covered with 409 `IDEMPOTENCY_ACTOR_MISMATCH`.
- Evidence (stockflow_test): tsc PASS (exit 0); unit 4 suites / 24 tests PASS (exit 0, 5.27s); s4-lifecycle-closure 1 suite / 4 tests PASS (20.77s); openapi-contract + s1-security-route-audit 2 suites / 5 tests PASS; regression 6 suites / 53 tests PASS; OpenAPI regenerated 81 operations / 50 DTO schemas; route audit now 81 routes.

### Pre-final full integration baseline (2026-12-21)
- Command (apps/api): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=30000`
- Result: 41 suites passed / 41 total; 343 tests passed / 343 total; 370.255 s; exit code 0 (pre-S4 slice). Runtime uses `stockflow_test` only.

### Post-S4 full integration suite (2026-12-21) - INVALIDATED by environment
- Command (apps/api, stockflow_test verified): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=30000 --verbose`
- Result: 33 suites / 311 tests passed before failure; then `db3b-adjustments.integration-spec.ts` received Postgres `57P01 terminating connection due to administrator command` on `stockflow_test`; 8 subsequent suites failed only with missing-relation/missing-database symptoms. Exit code 1. Not a code regression.
- Recovery: verified `TEST_MIGRATION_DATABASE_URL`/`TEST_DATABASE_URL` dbname=`stockflow_test`; ran `node scripts/prepare-test-db.mjs` (recreated `stockflow_test`, applied all 12 migrations). Re-ran 9 affected suites: **9 suites / 42 tests PASS** (exit 0).
- Evidence status: pre-S4 full suite PASS (41/343, 370.26s, exit 0) + post-S4 targeted/regression PASS + restored-suite PASS; no clean post-S4 full-suite completion due to external DB interference.

### Slice A - Exhaustive runtime security matrix (committed)
- Commit: `71ba8ba` feat(s2): add exhaustive runtime security matrix for all 81 routes
- Files: `apps/api/test/s2-runtime-security-matrix.integration-spec.ts`, `apps/api/src/common/db-error.ts`, `apps/api/src/catalog/catalog.service.ts`, `apps/api/src/warehouses/warehouses.service.ts`
- Coverage: table-driven runtime matrix derived from Nest metadata covers every registered route exactly once (81 routes at time of commit): 401 unauthenticated (all non-public), 403 missing-permission (all permission-gated), cross-tenant 404/list-isolation for every applicable resource/list route, plus PO/SO SoD self-approve/reject checks.
- Fixes discovered by matrix: DB error mapping now returns uniform `RESOURCE_NOT_FOUND` (404) for tenant-scoped "not found in organization" / `*_not_found` DB errors (23514/P0001 and 23503 message case) to prevent cross-tenant 400 leaks; added explicit tenant ownership checks for `createProduct` baseUnit/category and `createWarehouse` site.
- Evidence (stockflow_test, DB name verified): `tsc --noEmit` PASS (exit 0); `s2-runtime-security-matrix.integration-spec.ts` 1 suite / 5 tests PASS (20.5s); regression `s1-security-route-audit + security-matrix + s4-lifecycle-closure + contract-api` 4 suites / 25 tests PASS.

### Slice B - DB-3b adjustments/counts/discrepancies HTTP workflow (uncommitted -> this commit)
- Endpoints (15): POST `/api/v1/inventory/adjustments`, `/adjustments/submit`, `/adjustments/approve`, `/adjustments/reject`, `/adjustments/post`, `/inventory/counts`, `/counts/lines`, `/counts/lines/record`, `/counts/submit`, `/counts/approve`, `/counts/post`, `/inventory/transfer-discrepancies`, `/transfer-discrepancies/approve`, `/transfer-discrepancies/cancel`, `/transfer-discrepancies/resolve`.
- Files: `apps/api/src/inventory/dto/adjustments-counts.dto.ts`, `apps/api/src/inventory/inventory.controller.ts`, `apps/api/src/inventory/inventory.service.ts`, `apps/api/src/common/db-error.ts` (23503 composite-FK org-scoped constraint-index mapping + transfer-group existence guard), `apps/api/test/s4-db3b-http.integration-spec.ts`, `apps/api/test/s2-runtime-security-matrix.integration-spec.ts` (new routes added), `docs/api/openapi.json`.
- Design: exposes existing DB-3b SECURITY DEFINER functions only (no schema change). Route permissions align with DB function permission assertions (`inventory.adjust`, `inventory.approve_adjustment`, `inventory.count`, `inventory.create_movement`). DTOs use decimal strings (no float/exponent), explicit enums, route-level ValidationPipe, idempotency-key header only.
- Evidence (stockflow_test, DB name verified): `tsc --noEmit` PASS (exit 0); `s4-db3b-http.integration-spec.ts` 1 suite / 3 tests PASS (11.3s) covering adjustment create/submit/approve/post happy path + SoD + idempotent replay; count create/line/record/submit/approve/post; discrepancy create/approve/resolve(WRITE_OFF with note) + cancel-after-residue-cleared + missing-idempotency-key 400. `openapi-contract + s1-security-route-audit` 2 suites / 5 tests PASS. OpenAPI regenerated (96 operations / 59 schemas).

### Slice C - Catalog & warehouse mutations/pagination (partial, this commit)
- Endpoints added (5): POST `/api/v1/units/:id/update`, `/categories/:id/update`, `/products/:id/update`, `/warehouses/:id/update`, `/locations/:id/update` (idempotent, permission-gated, strict DTO validation).
- Also: list endpoints accept optional `q`/`status`/`cursor`/`limit`; when cursor/limit provided returns `{items,nextCursor}` envelope (cursor-paginated); when omitted preserves existing raw-array response (compat).
- Guards: SKU immutability enforced (409 CONFLICT); product tracking flags locked once stock exists (balance/movement evidence -> 409). Category/zone/parent/location tenant ownership checks return uniform 404.
- Not completed in C: explicit archive endpoints, warehouse-zone CRUD endpoints, full search index, and dedicated C integration test suite (matrix + route audit + OpenAPI contract pass).
- Evidence (stockflow_test DB name verified earlier): `tsc --noEmit` PASS; `s2-runtime-security-matrix.integration-spec.ts` 1 suite / 5 tests PASS (covers 101 routes incl. 5 new); OpenAPI regenerated (101 ops / 64 schemas).

### Slice C - completion pass (this session)
- Added explicit archive endpoints: POST `/api/v1/products/:id/archive`, `/warehouses/:id/archive`, `/locations/:id/archive` (idempotent, 409 when already inactive/archived). Note: schema status enums are ACTIVE/INACTIVE (no ARCHIVED value); archive maps to INACTIVE.
- Added WarehouseZone CRUD: GET/POST `/api/v1/warehouse-zones`, POST `/api/v1/warehouse-zones/:id/update` (tenant-scoped, idempotent, validated).
- Added additive migration `20261221190000_s4c_catalog_warehouse_ops` extending `IdempotencyRecord_operation_check` for new operations.
- Added dedicated integration test `s4c-catalog-warehouse-mutations.integration-spec.ts`.
- Evidence (stockflow_test, db name verified): prepare-test-db applied 13 migrations incl. new; `tsc --noEmit` PASS; `s4c-catalog-warehouse-mutations.integration-spec.ts` 1 suite / 5 tests PASS; OpenAPI regenerated (107 ops / 66 schemas).

### Slice J - partial (reports, read-only)
- Added `reports.read` permission (additive migration `20261221193000_reports_read_permission`, granted to ORG_ADMIN).
- Added read-only tenant-scoped report endpoints (GET, `reports.read`): low-stock, stock-by-warehouse-lot, movement-history, supplier-performance, production-consumption-variance, transfer-discrepancies, returns-summary, expiring-lots.
- Read-only SQL queries scoped by `organizationId`; no protected-table writes.
- Runtime security matrix updated for 8 report routes.
- Evidence (stockflow_test, db name verified): prepare-test-db PASS (14 migrations); tsc PASS; `s4j-reports.integration-spec.ts` 1/3 PASS; `s2-runtime-security-matrix.integration-spec.ts` 1/5 PASS (115 routes); `s1-security-route-audit.integration-spec.ts` PASS; `contract-api.integration-spec.ts` PASS; OpenAPI regenerated (115 ops / 66 schemas).
- Not implemented: F (TransferOrder workflow), G (tenant-scoped org admin), I (operational costing/valuation). Blocked by design: D (returns inspection/disposition), E (quality inspection), H (transportation/delivery), platform-wide org creation.

### Slice F - TransferOrder workflow (this session, completed)
- Additive migration `20261221200000_f_transfer_orders`: TransferOrder/TransferOrderLine tables + TransferOrderStatus enum; DB functions (SECURITY DEFINER, search_path pinned, REVOKE PUBLIC/GRANT stockflow_runtime, in-DB permission+tenant checks, idempotency claim/complete) for create/add-line/approve/cancel/dispatch/receive.
- Lifecycle: DRAFT -> APPROVED -> IN_TRANSIT -> PARTIALLY_RECEIVED/RECEIVED; CANCELLED only before dispatch (DRAFT/APPROVED). SoD: creator cannot approve/dispatch.
- Dispatch: atomic, per-line transferGroupId, per-line deterministic idempotency keys; posts TRANSFER_OUT (source) + TRANSFER_IN (destination) via `post_stock_movement`.
- Receipt: partial receipts allowed, no over-receipt (409/CONFLICT), optional discrepancy creation (existing TransferDiscrepancy).
- API: GET/POST /api/v1/transfer-orders, GET /:id, POST /:id/lines, /:id/approve, /:id/dispatch, /:id/receive, /:id/cancel (idempotent mutating endpoints).
- Security: inventory.read/inventory.create_movement, tenant-scoped 404, idempotency required/mismatch handled.
- Evidence (stockflow_test, db name verified): prepare-test-db PASS (15 migrations); tsc PASS; f-transfer-orders 1/3 PASS; f-transfer-orders-extended 1/7 PASS; s2-runtime-security-matrix 1/5 PASS (123 routes); s1-security-route-audit PASS; contract-api PASS. OpenAPI regenerated (123 ops / 71 schemas).
- Known limitation: dispatch/receipt operate on non-serial lines (post_stock_movement enforces serial rules); no dedicated transfer-order serial selection surface added.

### Slice G - Tenant org admin (this session, in progress/complete)
- Additive migration `20261221210000_g_tenant_org_admin`: UserInvitation table; idempotency op check extended for admin ops; DB functions (SECURITY DEFINER, search_path pinned, REVOKE PUBLIC/GRANT stockflow_runtime, in-DB permission+tenant checks, idempotency claim/complete) for invite/revoke/accept, deactivate/reactivate, create/update/delete role, grant/revoke permission, assign/remove role; last-ORG_ADMIN protection.
- API: /api/v1/admin/users (list/get), invite, invitations list/revoke, accept (public), deactivate/reactivate, roles CRUD (custom roles only; system roles immutable), grant/revoke permission, assign/remove role, tenant-scoped audit-log read.
- Security: users.read/users.manage/roles.read/roles.manage guards; tenant-scoped 404; idempotency on mutating endpoints; public invitation accept (token-hash, tenant-scoped).
- Evidence (stockflow_test, db name verified): prepare-test-db PASS (16 migrations); tsc PASS; g-admin-smoke 1/3 PASS; targeted batch PASS (4 suites / 18 tests, exit 0) including s2-runtime-security-matrix (140 routes), s1-security-route-audit, contract-api. OpenAPI regenerated (140 ops).
- Known limitations: platform-wide org creation remains BLOCKED (no platform auth). Invitation acceptance uses invitedByUserId as idempotency actor (no authenticated actor; NOT NULL actor constraint preserved).

### Slice I - Weighted-average costing (partial)
- Additive migration `20261221220000_i_weighted_average_costing`: ProductCost table (org,product,avg/last/totalQty/totalValue), GoodsReceiptLine.unitCost, StockMovement.unitCost/totalCost columns.
- record_goods_receipt_line accepts optional unitCost (backward compatible); post_goods_receipt computes weighted average and stamps movement cost atomically (FOR UPDATE on ProductCost). Existing no-cost behavior preserved.
- Valuation endpoint: GET /api/v1/reports/inventory-valuation (reports.read, tenant-scoped) = onHandQuantity * averageCost.
- Evidence (stockflow_test, db name verified): prepare-test-db PASS (17 migrations); tsc PASS; i-costing-smoke 1/1 PASS; targeted batch PASS (4 suites / 16 tests, exit 0) incl. matrix (141 routes), route-audit, contract-api. OpenAPI regenerated (141 ops).
- LIMITATION: production consumption costing not yet stamped in DB6 production posting function (requires safe CREATE OR REPLACE of post_production_order). FIFO not implemented (by design).

### Slice I - Production consumption costing (completion)
- Additive migration `20261221223000_i_production_consumption_costing`: StockMovementCost sidecar table (append-only, org-scoped) + CREATE OR REPLACE post_production_order to stamp weighted-average consumption cost at posting time.
- For each consumption movement: reads ProductCost (FOR UPDATE), stamps unitCost=averageCost (0 if no ProductCost row exists) and totalCost=qty*unitCost into StockMovementCost; decrements ProductCost totalQty/totalValue when cost basis exists (average unchanged). Atomic in same tx.
- Evidence (stockflow_test, db name verified): prepare-test-db PASS (18 migrations); tsc PASS; i-production-costing 1/1 PASS; targeted batch PASS (5 suites / 17 tests, exit 0) incl. i-costing-smoke, matrix (141 routes), route-audit, contract-api.
- Explicit assumption: missing ProductCost row => consumption cost stamped as 0 (no cost basis). This is documented; not treated as inferred business policy beyond explicit fallback.

### Stabilization - Unit config, integration drift, OpenAPI generator (Phase B)
- Unit tests: no `jest.unit.config.cjs` in repo; actual unit command is `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand` (default `jest.config.cjs`, `src/**/*.spec.ts`). Result: 4 suites / 24 tests PASS (exit 0).
- Fixed brittle integration expectations updated for legitimate schema/permission evolution: `db1-schema-and-integrity` (added ProductCost/StockMovementCost/TransferOrder/TransferOrderLine/UserInvitation tables; added `reports.read` to expected permission catalog), `db2-catalog-warehouse` (permission catalog count 39->40 for `reports.read`). No privilege widening.
- Fixed `s1-supply-chain-dto-validation` cross-tenant expectations from 400 to 404 to match hardened uniform-not-found contract (no existence leak); cascading customer-return-line failure resolved.
- Fixed OpenAPI generator path issue: split `InvitationAcceptController` into its own file (`admin/invitation-accept.controller.ts`, `@Controller('admin/invitations')` + `@Post('accept')`) so generator emits `/api/v1/admin/invitations/accept` without manual JSON patch. Regenerated `docs/api/openapi.json` (141 ops, 73 schemas). OpenAPI contract test updated to include new controllers and accept inline typed request-body schemas (still requires typed object / $ref).
- Evidence (stockflow_test, DB name verified before each DB-touching command): prepare-test-db PASS (19 migrations). Full integration suite PASS: 51 suites / 378 tests, exit 0. TSC PASS. Unit PASS 4/24.

### Slice D - Customer return inspection/disposition (minimum baseline)
- Additive migration `20261221240000_d_return_disposition`: `CustomerReturnDisposition` table + enums (RESTOCK/SCRAP/RETURN_TO_SUPPLIER; PENDING/APPROVED), immutability trigger, SoD (inspector!=approver), tenant-scoped DB functions `create_customer_return_disposition` / `approve_customer_return_disposition` (SECURITY DEFINER, pinned search_path, REVOKE/GRANT runtime), idempotency operations `return_disposition.create`/`return_disposition.approve`, audit allow-list extension.
- Baseline enforced: disposition only for POSTED customer return lines with destinationState=QUARANTINED (no auto-available). RESTOCK approval atomically posts QUARANTINE_RELEASE (quarantined->on_hand, same location). SCRAP posts SCRAP from QUARANTINED. RETURN_TO_SUPPLIER posts SUPPLIER_RETURN movement from QUARANTINED (inventory-side effect only; no SupplierReturn document created - documented assumption).
- API: POST /api/v1/customer-returns/dispositions, POST /api/v1/customer-returns/dispositions/approve (returns.manage_customer_return, idempotent, route-level validation). OpenAPI regenerated (143 ops, 73 schemas).
- Tests: `test/d-return-disposition.integration-spec.ts` (6 PASS) covers RESTOCK release, SoD, non-quarantined rejection, not-posted rejection, SCRAP, RETURN_TO_SUPPLIER.
- Regression fix during gate: initial D migration overwrote idempotency operation CHECK and audit allow-list with stale (DB5b-era) lists, dropping S4C/F/G ops and F/DB6 audit keys; fixed in migration before commit and verified by full suite.
- Evidence (stockflow_test, DB name verified before DB-touching commands): prepare-test-db PASS (20 migrations). tsc PASS. d-return-disposition 6/6 PASS. s1-dto-validation 15/15 PASS. OpenAPI contract 3/3 PASS. route-audit 2/2 PASS. Full integration suite PASS: 52 suites / 798 tests, exit 0 (429.231s).

### Slice E - Goods receipt quality inspection (minimum authorized baseline)
- Additive migration `20261221250000_e_goods_receipt_quality_inspection`: `QualityInspection` / `InspectionItem` tables, enums `QualityInspectionStatus` (`PENDING`/`PASSED`/`FAILED`/`QUARANTINED`) + item status/disposition enums, immutability/SoD/state triggers, `SECURITY DEFINER` functions with pinned `search_path = pg_catalog, public` and in-DB permission/tenant checks: `create_quality_inspection`, `record_inspection_item`, `approve_quality_inspection`. `REVOKE ALL FROM PUBLIC`; runtime receives only `SELECT` on the two protected tables plus execute on the three functions.
- Permissions seeded (granted to `ORG_ADMIN`): `quality.read`, `quality.inspect`, `quality.approve`.
- Idempotency ops added to `IdempotencyRecord_operation_check`: `quality_inspection.create`, `quality_inspection.record_item`, `quality_inspection.approve` (total 104; prior Slice D baseline 101 preserved). Audit allow-list keys added: `qualityInspectionId`, `inspectionItemId`, `recordedByUserId` (total 61; prior baseline 58 preserved).
- API (strict route-level ValidationPipe DTOs, decimal/string validation not applicable to UUID/enums/notes): `GET /api/v1/quality-inspections` (`quality.read`), `POST /api/v1/quality-inspections` (`quality.inspect`, idempotent, op `quality_inspection.create`), `POST /api/v1/quality-inspections/items` (`quality.inspect`, idempotent, op `quality_inspection.record_item`), `POST /api/v1/quality-inspections/approve` (`quality.approve`, idempotent, op `quality_inspection.approve`).
- Baseline enforced: one inspection per POSTED goods receipt with QUARANTINED lines; one item per quarantine line (full quantity); item decisions `PENDING -> PASSED | FAILED | QUARANTINED`; `FAILED` requires `SCRAP` or `RETURN_TO_SUPPLIER`; recording never moves stock; approval requires approver != creator and != every item recorder; approval atomically executes `QUARANTINE_RELEASE` (PASSED, `businessReferenceType` `QUALITY_INSPECTION_PASS`), `SCRAP` (`QUALITY_INSPECTION_SCRAP`), or inventory-side `SUPPLIER_RETURN` (`QUALITY_INSPECTION_RETURN_TO_SUPPLIER`) with no SupplierReturn document (explicit assumption); QUARANTINED items have no movement; final status FAILED > QUARANTINED > PASSED.
- Audit events: `quality.inspection.created`, `quality.inspection.item_recorded`, `quality.inspection.item_executed`, `quality.inspection.approved`.
- Tests: `test/e-quality-inspection.integration-spec.ts` (8 PASS) covers direct DB functions + API: quarantine release only at approval, dispositions/final precedence, QUARANTINED-only result, guards/idempotency/SoD/tenant isolation, permissions/protected-table privileges, deterministic stock-conflict error mapping, lot/serial preservation, DTO validation, idempotent replay/conflict, cross-tenant 404 and list isolation.
- Runtime matrix updated with 4 E routes and quality permission fixture; OpenAPI regenerated to 147 operations / 76 DTO schemas.
- Evidence (stockflow_test, DB identity verified before every DB-touching command): prepare-test-db PASS (21 migrations); prisma generate PASS; tsc PASS; focused E 8/8 PASS; OpenAPI contract + route audit 2 suites / 5 tests PASS; runtime security matrix 1 suite / 431 tests PASS (`routes:147`, `INTERNAL_ERROR count: 0`); full integration suite PASS 53 suites / 818 tests (437.527 s); unit 4 suites / 24 tests PASS.
- Gate failure fixed: broad quality message fallback on generic `Stock balance delta would violate invariants` mis-mapped sales shipment insufficient stock to 409; removed generic fallback and wrapped E movement call to re-raise quality-specific markers, with regression test; `db2-catalog-warehouse` catalog count updated 40->43 for additive quality permissions.
- Not implemented (outside minimum / policy needed): inspection plans/sampling, CAPA/non-conformance, partial quantity/line disposition, reopen/re-inspection, dedicated SupplierReturn document, returns/manufacturing inspection gating.

### Slice H - Transportation and Delivery (minimum authorized baseline)
- Additive migration `20261221260000_h_transportation_delivery`: `Vehicle`, `Driver`, `DeliveryShipment`, `DeliveryProof`, `DeliveryException` (OPEN/RESOLVED, one OPEN per shipment partial unique index), and append-only `ShipmentEvent` tables/enums/triggers. Tenant-scoped `SECURITY DEFINER` functions with pinned `search_path = pg_catalog, public` and in-DB permission/tenant/state checks: `create_vehicle`, `update_vehicle`, `create_driver`, `update_driver`, `create_delivery_shipment`, `dispatch_delivery_shipment`, `report_delivery_exception`, `resolve_delivery_exception`, `confirm_delivery_shipment`, `cancel_delivery_shipment`. `REVOKE ALL FROM PUBLIC`; runtime receives only `SELECT` on protected tables plus execute on functions.
- Permissions seeded (granted to `ORG_ADMIN`): `transportation.read`, `transportation.manage_fleet`, `transportation.manage_shipment`, `transportation.confirm_delivery` (catalog total 47).
- Idempotency ops added to `IdempotencyRecord_operation_check`: `vehicle.create`, `vehicle.update`, `driver.create`, `driver.update`, `delivery_shipment.create`, `delivery_shipment.dispatch`, `delivery_shipment.report_exception`, `delivery_shipment.resolve_exception`, `delivery_shipment.confirm_delivery`, `delivery_shipment.cancel` (total 114; prior E baseline 104 preserved). Audit allow-list keys added: `vehicleId`, `driverId`, `shipmentId`, `shipmentEventId`, `deliveryProofId`, `deliveryExceptionId`, `recipientName`, `deliveredAt`, `eventType`, `proofReference` (total 71; prior E baseline 61 preserved).
- API (route-level strict ValidationPipe DTOs): `GET/POST /api/v1/transportation/vehicles`, `GET/POST /api/v1/transportation/vehicles/:id/update`, `GET/POST /api/v1/transportation/drivers`, `GET/POST /api/v1/transportation/drivers/:id/update`, `GET/POST /api/v1/transportation/shipments`, `GET /api/v1/transportation/shipments/:id`, `POST /api/v1/transportation/shipments/:id/dispatch`, `POST .../report-exception`, `POST .../resolve-exception`, `POST .../confirm-delivery`, `POST .../cancel` (16 routes; OpenAPI 163 operations / 88 DTO schemas).
- Baseline enforced: one `DeliveryShipment` per same-tenant POSTED `SalesShipment`; unposted/cross-tenant source rejected (404/not-found for cross-tenant); lifecycle `DRAFT -> IN_TRANSIT -> DELIVERED`, `IN_TRANSIT <-> EXCEPTION`, `DRAFT -> CANCELLED` only (no post-dispatch cancellation policy invented); dispatch requires ACTIVE vehicle+driver; delivery confirmation requires `recipientName` + `deliveredAt` and stores immutable `DeliveryProof`; exceptions OPEN/RESOLVED with auditable transitions and one-open-per-shipment guard; append-only `ShipmentEvent` history.
- Audit events: `transportation.vehicle.created/updated`, `transportation.driver.created/updated`, `transportation.shipment.created/dispatched/exception_reported/exception_resolved/delivered/cancelled`.
- Tests: `test/h-transportation-delivery.integration-spec.ts` (4 PASS) covers happy lifecycle + exception/resolve/proof + audit/events, unposted/cross-tenant rejection + permission/idempotency replay/conflict, cancel-from-DRAFT/proof validation, API idempotency/DTO validation/cross-tenant 404.
- Regression fixed during gate: transportation DTO used missing `PaginationQueryDto` import and wrong pagination helper shape (adapted to existing `parseCursorPagination/applyCursorPagination` API); OpenAPI generator regex swallowed empty `extends` DTO classes (rewrote DTOs as explicit classes) and emitted missing `FleetStatusDto` refs (inlined literal union types); contract path assertions corrected to `:id` style.
- Not implemented (outside minimum / policy needed): route optimization, GPS tracking, carrier integrations, POD signature capture, partial delivery quantities, multi-leg handoff, post-dispatch cancellation/return-to-stock policy.

### I1-A - Missing cost basis guard (approved decision)
- Additive migration `20261222110000_i_missing_cost_basis_guard`: replaces `post_production_order` to require valid ProductCost basis for each consumed component before posting movements.
- Policy (approved I1-A): missing ProductCost row OR null/negative averageCost => reject with `production_cost_basis_missing` (409 CONFLICT, mapped in `db-error.ts`). Legitimate zero averageCost is allowed when ProductCost row exists with averageCost >= 0.
- No movement/stock/cost/audit/production-status side effects on rejection (guard is before `post_production()` and transactional).
- Regression: `i-missing-cost-basis.integration-spec.ts` (5 PASS). Updated existing production tests to provide valid cost basis where they previously relied on uncosted consumption.
- Finance scope deferred (I2-A): no FIFO/landed cost/COGS/subledger.
