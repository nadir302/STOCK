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

## Honest status
- **PASS:** TypeScript, unit tests, prepare/migrate on stockflow_test (19 migrations), full integration suite (51/378), security matrix (141 routes), OpenAPI contract/route coverage, targeted regressions.
- **BLOCKED / NOT IMPLEMENTED:** D returns inspection/disposition (DB-5c), E quality inspection, H transportation/delivery, platform-wide org creation. See KNOWN_LIMITATIONS and MASTER_BACKEND_COMPLETION_REPORT.
