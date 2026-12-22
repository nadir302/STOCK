# TESTING AND VALIDATION REPORT (backend-finish)

## Final validation (Phase B) - 2026-12-21

**Branch:** `backend-finish` (no push)  
**HEAD at validation:** `6056291` (`fix(validation): stabilize unit command and green full integration suite`)  
**DB used:** `stockflow_test` only. DB name verified before every DB-touching command (prepare/migrate/test) by printing `TEST_MIGRATION_DATABASE_URL` / `TEST_DATABASE_URL` pathname => `stockflow_test`.

## Commands and real results

| Step | Command (apps/api unless noted) | Result |
|---|---|---|
| DB identity check | `node -e "...print TEST_*_DATABASE_URL pathname..."` | `stockflow_test` |
| Prisma generate / migrate deploy (via prepare) | `node scripts/prepare-test-db.mjs` | PASS - recreated `stockflow_test`, applied 19 migrations (through `20261221230000_i_fix_record_goods_receipt_line_overload`) |
| TypeScript | `node ./node_modules/typescript/bin/tsc --noEmit -p ./tsconfig.json` | PASS (exit 0) |
| Unit tests | `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand` (default `jest.config.cjs`, `src/**/*.spec.ts`) | PASS - 4 suites, 24 tests, exit 0 |
| Full integration suite (fresh DB) | `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --testTimeout=60000` | PASS - 51 suites, 378 tests, exit 0 (431.093 s) |
| Security matrix (included in full suite) | `s2-runtime-security-matrix.integration-spec.ts` | PASS (5/5, 141 routes) |
| OpenAPI contract (included in full suite) | `openapi-contract.integration-spec.ts` | PASS (3/3, 141 operations / 73 schemas) |
| Route security audit (included in full suite) | `s1-security-route-audit.integration-spec.ts` | PASS |

## Unit test configuration (resolved)
- `jest.unit.config.cjs` does not exist in the repository.
- Actual unit config: `apps/api/jest.config.cjs` (`testRegex: src/.*\.spec\.ts$`, ESM ts-jest).
- Actual command: `pnpm test` (runs prisma generate + jest --runInBand) or `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand`.
- Unit suites: `src/access/password.spec.ts`, `src/common/db-error.spec.ts`, `src/config/env.spec.ts`, `src/health/health.service.spec.ts`.

## Failures found and fixed during this stabilization
1. **GRN overload ambiguity (real regression, I costing):** adding 13-arg `record_goods_receipt_line` left legacy 12-arg overload; Postgres reported "function is not unique". Fixed by additive migration `20261221230000_i_fix_record_goods_receipt_line_overload` (drops legacy 12-arg; 13-arg default remains). Evidence: db4-purchasing/def32-grn-reversal PASS.
2. **Audit metadata/DB parity:** added missing keys (`lineCount`, `reason`, `receivedQuantity`, `transferOrderId`, `transferOrderLineId`) to TS allow-list to match DB allow-list. Evidence: db4-purchasing parity test PASS.
3. **OpenAPI generator path bug:** generator could not distinguish two `@Controller` classes in one file; invitation accept emitted as `/api/v1/admin/accept`. Fixed by splitting `InvitationAcceptController` into `admin/invitation-accept.controller.ts` (`@Controller('admin/invitations')` + `@Post('accept')`). OpenAPI regenerated (141 ops). No manual JSON patch required after generation.
4. **OpenAPI contract test brittleness:** updated to include new controllers and accept inline typed request-body schemas (still requires typed object / $ref). Not a contract weakening.
5. **Brittle permission/schema-count expectations:** `db1-schema-and-integrity` and `db2-catalog-warehouse` updated for legitimate additive schema/permission evolution (ProductCost, StockMovementCost, TransferOrder/Line, UserInvitation, `reports.read`). No privilege widening.
6. **Cross-tenant expectation drift:** `s1-supply-chain-dto-validation` expected 400 for cross-tenant access; hardened DB-error mapping correctly returns uniform 404 `RESOURCE_NOT_FOUND` (no existence leak). Test updated to 404; cascading failure resolved.

## Not run / not proven
- No end-to-end manual smoke beyond automated tests.
- No load/performance/security penetration tests.
- No CI/fresh-deploy/backup-restore drill.
- Full suite was green on this run; this is not a production-readiness claim.

## Honest status (historical Phase B checkpoint)
- **PASS:** TypeScript, unit tests, prepare/migrate on stockflow_test (19 migrations), full integration suite (51/378), security matrix (141 routes), OpenAPI contract/route coverage, targeted regressions.
- **BLOCKED / NOT IMPLEMENTED (at that checkpoint):** D returns inspection/disposition (DB-5c), E quality inspection, H transportation/delivery, platform-wide org creation. See KNOWN_LIMITATIONS and MASTER_BACKEND_COMPLETION_REPORT.

## Slice E validation (2026-12-22)

**Branch:** `backend-finish` (no push)  
**HEAD at validation:** `c0020a2` (Slice D commit) + Slice E working changes  
**DB used:** disposable local `stockflow_test` only. Before every DB-touching command, `.env` was loaded via dotenv and `TEST_MIGRATION_DATABASE_URL` / `TEST_DATABASE_URL` pathnames were printed as `stockflow_test` (no URLs/secrets printed).

| Step | Command (apps/api unless noted) | Result |
|---|---|---|
| Prisma generate | `node node_modules/prisma/build/index.js generate` | PASS - Prisma Client 7.10.1 |
| DB reset + migrations | `node scripts/prepare-test-db.mjs` after DB identity check | PASS - recreated `stockflow_test`, applied 21 migrations incl. `20261221250000_e_goods_receipt_quality_inspection` |
| TypeScript | `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | PASS (exit 0) |
| Focused Slice E tests | `jest --config ./jest.integration.config.cjs --runInBand --testTimeout=60000 test/e-quality-inspection.integration-spec.ts` | PASS - 1 suite / 8 tests (19.08 s) |
| Unit tests | `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand` | PASS - 4 suites / 24 tests (5.977 s) |
| OpenAPI regeneration | `node scripts/generate-openapi.mjs` | PASS - 147 operations / 76 DTO schemas, no manual JSON edit |
| OpenAPI contract + route audit | `jest ... test/openapi-contract.integration-spec.ts test/s1-security-route-audit.integration-spec.ts` | PASS - 2 suites / 5 tests (8.551 s) |
| Runtime security matrix | `jest ... --testTimeout=30000 test/s2-runtime-security-matrix.integration-spec.ts --verbose` | PASS - 1 suite / 431 tests (30.112 s); `SECURITY_MATRIX_COUNTS {"routes":147,"cases":147,"tests401":144,"tests403":142,"testsCrossTenant":142}`; `INTERNAL_ERROR count: 0` |
| Full integration suite | `jest --config ./jest.integration.config.cjs --runInBand --testTimeout=60000` (fresh DB) | PASS - 53 suites / 818 tests, exit 0 (437.527 s) |

### DB allow-list / privilege evidence
- Seeded permission catalog: 43 permissions (adds `quality.read`, `quality.inspect`, `quality.approve`, granted to `ORG_ADMIN`).
- `IdempotencyRecord_operation_check`: 104 operations; E adds only `quality_inspection.create`, `quality_inspection.record_item`, `quality_inspection.approve` on top of the Slice D baseline (101).
- Audit metadata allow-list: 61 keys; E adds only `qualityInspectionId`, `inspectionItemId`, `recordedByUserId` on top of the Slice D baseline (58).
- `QualityInspection` / `InspectionItem`: `REVOKE ALL FROM PUBLIC`; runtime role has `SELECT` only; writes occur only through `SECURITY DEFINER` functions with pinned `search_path = pg_catalog, public` and in-DB permission/tenant/SoD checks.
- DB function audit events verified in focused tests: `quality.inspection.created`, `quality.inspection.item_recorded`, `quality.inspection.item_executed`, `quality.inspection.approved`.

### Failures found and fixed during Slice E gate
1. **Broad message-fallback regression:** initial `db-error.ts` quality fallback matched the generic engine message `Stock balance delta would violate invariants`, mis-mapping sales shipment insufficient-stock responses from 400 to 409. Fixed by removing the generic rule and wrapping the quality approval movement call in the new E migration to re-raise engine movement failures with quality-specific messages/constraints (`quality_inspection_insufficient_stock` / `quality_inspection_stock_not_found`). Added focused test coverage for the deterministic adapter fallback (quality error => 409, generic inventory message still => 400). Sales shipment tests restored to PASS in the full suite.
2. **Stale permission-count assertion:** `db2-catalog-warehouse.integration-spec.ts` expected 40 seeded permissions; updated to 43 with assertions for the three additive quality permissions (no privilege widening beyond ORG_ADMIN seed).

### Slice E status
- **IMPLEMENTED (minimum authorized baseline):** Goods Receipt quality inspection for POSTED receipts with QUARANTINED lines; states `PENDING`/`PASSED`/`FAILED`/`QUARANTINED`; approval atomically executes `QUARANTINE_RELEASE` for PASSED, `SCRAP`/`SUPPLIER_RETURN` for FAILED dispositions, no movement for QUARANTINED; SoD (inspector/recorder != approver); tenant-isolated API and DB functions; idempotent replay/conflict; audit rows.
- **NOT IMPLEMENTED (outside authorized minimum / policy decisions pending):** inspection plans/sampling, CAPA/non-conformance lifecycle, partial-line or partial-quantity disposition, re-inspection/approval reopening, dedicated `SupplierReturn` document creation for `RETURN_TO_SUPPLIER`, H transportation/delivery, platform-wide organization creation. Not production-ready.

## Slice H — Transportation and Delivery (2026-12-22, `backend-finish`)

### DB identity (verified before every DB-touching command)
- `node -e "require('dotenv').config({path:'../../.env',quiet:true}); ..."` printed:
  - `TEST_MIGRATION_DATABASE_URL path=/stockflow_test`
  - `TEST_DATABASE_URL path=/stockflow_test`
- Verified before: `prepare-test-db`, focused H jest run, route-audit/matrix/contract runs (DB-touching where applicable), full integration suite run, full integration suite rerun, isolated property-test rerun.

### Migration / schema
- Additive migration: `apps/api/prisma/migrations/20261221260000_h_transportation_delivery/migration.sql` (22 migrations total).
- Adds `Vehicle`, `Driver`, `DeliveryShipment`, `DeliveryProof`, `DeliveryException` (OPEN/RESOLVED, one OPEN per shipment partial unique index), append-only `ShipmentEvent`; enums/status/transition guards; tenant composite FKs/uniques/indexes.
- Idempotency allow-list rebuilt additively from Slice E baseline (104) + 10 H ops = 114: `vehicle.create/update`, `driver.create/update`, `delivery_shipment.create/dispatch/report_exception/resolve_exception/confirm_delivery/cancel`.
- Audit allow-list rebuilt additively from Slice E baseline (61) + 10 H keys = 71: `vehicleId, driverId, shipmentId, shipmentEventId, deliveryProofId, deliveryExceptionId, recipientName, deliveredAt, eventType, proofReference` (SQL function + `src/audit/audit-metadata.ts` kept in sync).
- Permissions seeded/granted to `ORG_ADMIN`: `transportation.read`, `transportation.manage_fleet`, `transportation.manage_shipment`, `transportation.confirm_delivery` (catalog total 47).
- DB functions (SECURITY DEFINER, `SET search_path = pg_catalog, public`, in-DB permission/tenant/state checks, idempotency claim/complete, audit): `create_vehicle`, `update_vehicle`, `create_driver`, `update_driver`, `create_delivery_shipment`, `dispatch_delivery_shipment`, `report_delivery_exception`, `resolve_delivery_exception`, `confirm_delivery_shipment`, `cancel_delivery_shipment`. REVOKE ALL FROM PUBLIC on tables/functions; runtime gets SELECT on protected tables + EXECUTE on functions only.

### Commands / results (real)
- `node scripts/prepare-test-db.mjs` (apps/api, DB verified): PASS (22 migrations applied, incl. H).
- `node node_modules/prisma/build/index.js generate` (apps/api): PASS.
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` (apps/api): PASS (exit 0).
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/h-transportation-delivery.integration-spec.ts` (DB verified): PASS — 1 suite, 4 tests.
- `node scripts/generate-openapi.mjs` (apps/api): PASS — OpenAPI written (163 operations, 88 DTO schemas).
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/openapi-contract.integration-spec.ts` : PASS — 1 suite, 3 tests.
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/s1-security-route-audit.integration-spec.ts` (DB verified): PASS — 1 suite, 2 tests.
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/s2-runtime-security-matrix.integration-spec.ts` (DB verified): PASS — 1 suite, 479 tests. `SECURITY_MATRIX_COUNTS {"routes":163,"cases":163,"tests401":160,"tests403":158,"testsCrossTenant":158}`. `INTERNAL_ERROR count: 0`.
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand` (apps/api, unit config default): PASS — 4 suites, 24 tests.
- Full integration suite (DB verified): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand` → FAIL 1 / PASS 53 suites, 869 passed / 1 failed / 870 total (468.341s). Sole failure: pre-existing timeout sensitivity `db3b-reconciliation-property.integration-spec.ts` "mixed-operation property run (200 ops)" exceeded Jest default 5s timeout (not an H regression).
- Isolated confirmation (DB verified): same property test with `--testTimeout=30000` PASS — 1 suite, 4 tests (8.215s).
- Full integration suite rerun (DB verified): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --testTimeout=30000` → PASS — 54 suites, 870 tests (484.082s).

### Fixes during gate
- TypeScript: replaced generic tagged-template `$queryRaw<Array<{id:string}>>` usage with cast form compatible with local TS config; fixed pagination helper usage to existing `parseCursorPagination/applyCursorPagination(items, limit, cursor, getId)` API.
- OpenAPI: generator regex swallowed empty `extends` DTO classes (missed `CreateDriverDto`/`ListShipmentsQueryDto`) and emitted missing `FleetStatusDto` refs (type alias). Rewrote DTOs as explicit classes and inlined literal union status types; regenerated OpenAPI.
- Contract test path style aligned to generator output (`:id` segments).
- H integration test fixed to use actual helpers/signatures (`createActor` from inventory helpers, manual login, correct `SalesOrderLineInput` fields, `AuditLog.occurredAt`).

### Not run
- No push/deploy/merge. No DB-destructive reset outside `prepare-test-db` against verified `stockflow_test`.

## I1-A — Missing cost basis guard (approved decision) (2026-12-22, `backend-finish`)

### DB identity (verified before every DB-touching command)
- `node -e "require('dotenv').config({path:'../../.env',quiet:true}); ..."` printed:
  - `TEST_MIGRATION_DATABASE_URL path=/stockflow_test`
  - `TEST_DATABASE_URL path=/stockflow_test`
- Verified before: `prepare-test-db`, focused I1-A tests, targeted regression suites, db6-manufacturing, openapi-contract, route-audit, runtime security matrix, full integration suite.

### Implementation (approved I1-A + I2-A deferred)
- Additive migration: `apps/api/prisma/migrations/20261222110000_i_missing_cost_basis_guard/migration.sql` (23 migrations total).
- Replaces `post_production_order` (DB-authoritative) to require valid ProductCost basis for each consumed component before calling `post_production()`: missing row OR null/negative `averageCost` => RAISE `23514` / constraint `production_cost_basis_missing`. Legitimate zero averageCost is allowed when ProductCost row exists with `averageCost >= 0`.
- On rejection: no production movement, no stock decrement, no StockMovementCost row, no production status/audit side effects (transaction rollback). Weighted-average costing/GRN behavior unchanged.
- Error mapping: `apps/api/src/common/db-error.ts` maps `production_cost_basis_missing/invalid` to 409 `CONFLICT` (deterministic message).
- No API routes/permissions/idempotency ops/audit keys changed.

### Commands / results (real)
- `node scripts/prepare-test-db.mjs` (DB verified): PASS (23 migrations applied).
- `node node_modules/prisma/build/index.js generate`: PASS.
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`: PASS (exit 0).
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/i-missing-cost-basis.integration-spec.ts --forceExit` (DB verified): PASS — 1 suite, 5 tests.
- Targeted regressions (DB verified): `--runTestsByPath test/i-production-costing.integration-spec.ts test/i-costing-smoke.integration-spec.ts test/backend-api.integration-spec.ts test/backend-workflows.integration-spec.ts test/s3-e2e-chain.integration-spec.ts test/s1-manufacturing-dto-validation.integration-spec.ts test/i-missing-cost-basis.integration-spec.ts` PASS — 7 suites, 26 tests.
- `test/db6-manufacturing.integration-spec.ts` (DB verified): PASS — 1 suite, 13 tests.
- `node scripts/generate-openapi.mjs`: PASS — 163 operations, 88 DTO schemas (unchanged).
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/openapi-contract.integration-spec.ts` (DB verified): PASS — 1 suite, 3 tests.
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/s1-security-route-audit.integration-spec.ts` (DB verified): PASS — 1 suite, 2 tests.
- `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --runTestsByPath test/s2-runtime-security-matrix.integration-spec.ts` (DB verified): PASS — 1 suite, 479 tests. `SECURITY_MATRIX_COUNTS {"routes":163,"cases":163,"tests401":160,"tests403":158,"testsCrossTenant":158}`. `INTERNAL_ERROR count: 0`.
- Full integration suite (DB verified): `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config jest.integration.config.cjs --runInBand --testTimeout=30000` → PASS — 55 suites, 875 tests (259.823 s). Exit 0.

### Decisions applied / preserved
- D1-A+D2-A, E1-A+E2-A+E3-A, H1-A+H2-A verified as matching existing implementation (no code changes). G1-A deferred/blocked (no platform auth). I1-A implemented; I2-A deferred.

## 2026-12-22 baseline (backend-finish, pre-Item 1) 

### DB identity (verified before every DB-touching command)
- `TEST_MIGRATION_DATABASE_URL dbname=stockflow_test`
- `TEST_DATABASE_URL dbname=stockflow_test`
- Verified before: prepare-test-db, unit/integration runs, Playwright E2E (seed script also enforces stockflow_test).

### Commands / results (real)
- `npx prisma generate` (apps/api): EXIT 0 (Prisma Client 7.10.1 generated).
- `npx tsc --noEmit -p tsconfig.json` (apps/api): EXIT 0.
- `node scripts/prepare-test-db.mjs` (apps/api, DB verified): EXIT 0 (23 migrations applied to test database).
- `pnpm test` (apps/api unit): EXIT 0 — 4 suites passed, 24 tests passed (6.286 s).
- `pnpm test:integration -- --testTimeout=60000` (apps/api, DB verified): EXIT 0 — 55 suites passed / 55 total, 875 tests passed / 875 total, 0 failed (483.479 s).
- `npx tsc --noEmit -p tsconfig.app.json` (apps/web): EXIT 0.
- `npx eslint src` (apps/web): EXIT 0.
- `npx vitest run` (apps/web): EXIT 0 — 5 files passed, 10 tests passed (8.69 s).
- `npx vite build` (apps/web): EXIT 0 (built in 13.23 s).
- `npx playwright test --reporter=line --timeout=120000` (apps/web, E2E_BACKEND=1, E2E_BASE_URL=http://localhost:5174, API started against stockflow_test only, DB name verified): EXIT 0 — 24 passed (1.7m).

### Baseline status
- Baseline green. No HARD STOP.

## 2026-12-23 Item 1a - add sales order line (backend-finish)

### DB identity (verified before every DB-touching command)
- `TEST_MIGRATION_DATABASE_URL dbname=stockflow_test`
- `TEST_DATABASE_URL dbname=stockflow_test`

### Implementation
- Additive migration: `apps/api/prisma/migrations/20261222130000_j_add_sales_order_line/migration.sql` (after 20261222110000).
- Preflight abort on legacy unsupported IdempotencyRecord operations; idempotency allow-list extended with `add_sales_order_line` in same migration.
- DB function `public."add_sales_order_line"`: DRAFT-only, tenant-scoped, in-DB permission `sales.create_order`, idempotency claim/complete, product/source-location validation, audit `sales.order.line_added`, SECURITY DEFINER `search_path=pg_catalog,public`, REVOKE ALL FROM PUBLIC, GRANT EXECUTE to `stockflow_runtime` only. Rule derived from existing PO-line behavior.
- API: DTO `AddSalesOrderLineDto`; service `addSalesOrderLine`; controller `POST /api/v1/sales-orders/lines` (permission `sales.create_order`, Idempotency-Key, ValidationPipe). OpenAPI regenerated (164 ops, 89 DTO schemas).

### Commands / results (real)
- `npx prisma generate` (apps/api): EXIT 0.
- `npx tsc --noEmit -p tsconfig.json` (apps/api): EXIT 0.
- `node scripts/prepare-test-db.mjs` (apps/api, DB verified): EXIT 0 (24 migrations applied).
- Focused: `node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.integration.config.cjs --runInBand --runTestsByPath test/j-sales-order-line.integration-spec.ts --testTimeout=60000` (DB verified): EXIT 0 — 1 suite, 5 tests PASS.
- `pnpm build` (apps/api): EXIT 0.
- `node scripts/generate-openapi.mjs`: EXIT 0 — 164 operations, 89 DTO schemas.
- `openapi-contract.integration-spec.ts` (DB verified): EXIT 0 — 1 suite, 3 tests.
- `s1-security-route-audit.integration-spec.ts` (DB verified): EXIT 0 — 1 suite, 2 tests.
- `s2-runtime-security-matrix.integration-spec.ts` (DB verified): EXIT 0 — 1 suite, 482 tests. `INTERNAL_ERROR count: 0` (route/case parity maintained).
- Full integration: `pnpm test:integration -- --testTimeout=60000` (DB verified): EXIT 0 — 56 suites passed / 56 total, 883 tests passed / 883 total (618.989 s). Higher than baseline (55/875).
- Web (no web code change): tsc EXIT 0, eslint EXIT 0, vitest EXIT 0 (5 files/10 tests), build EXIT 0.
- Playwright (E2E_BACKEND=1, stockflow_test, DB verified): EXIT 0 — 24 passed (2.0m).

### Notes
- Item 1b (read endpoints for inventory counts/adjustments/discrepancies + frontend URL-persisted-status removal) NOT DONE in this item.
