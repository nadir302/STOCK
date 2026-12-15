# DB-1 Test Report

- **Date:** 2026-12-15 (final follow-up verification run)
- **Host:** Windows, Node.js 24.14.1, pnpm 11.8.0
- **Database:** PostgreSQL 18.7 in Docker, host port 5433, healthy (`stockflow` dev DB and freshly recreated `stockflow_test` per integration run)
- **Owner/migration role:** `stockflow` (local superuser owner)
- **Runtime role:** `stockflow_runtime` (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, non-owner)
- **Final result:** `pnpm verify` passed, exit 0 — Prisma validate, typecheck, **12 unit tests**, **54 integration tests across 8 suites** on a freshly recreated/migrated test database, and API build.

## 1. Final verification (`pnpm verify`)

| Stage | Command | Result |
|---|---|---|
| Prisma validate | `pnpm prisma:validate` | Passed |
| Typecheck | `pnpm typecheck` (`prisma generate && tsc --noEmit -p tsconfig.json`) | Passed, exit 0 |
| Unit tests | `pnpm test` | **3 suites passed, 12 tests passed, 0 failed** |
| Integration tests | `pnpm test:integration` | **8 suites passed, 54 tests passed, 0 failed** |
| Build | `pnpm build` (`prisma generate && nest build`) | Passed, exit 0 |
| Consolidated | `pnpm verify` | **Passed, exit 0** |

Integration harness in the final run:

- `db:bootstrap-roles`: runtime role ready with non-owner/non-superuser attributes.
- `prepare-test-db.mjs`: recreated `stockflow_test` owned by `stockflow` from `template0`, granted `stockflow_runtime` `CONNECT`.
- `prisma migrate deploy` as owner: applied `20261215000000_db0_baseline` and `20261215193950_db1_organization_access`; "All migrations have been successfully applied."
- Integration tests connected as `stockflow_runtime`; migrations history read via owner pool.
- Final log contains the known non-fatal `pg` deprecation warning from `@prisma/adapter-pg` (see section 5); no test or build failed.

### Unit tests: 12 passed

- `apps/api/src/config/env.spec.ts` (8 tests): environment validation.
- `apps/api/src/health/health.service.spec.ts` (2 tests): health behavior.
- `apps/api/src/access/password.spec.ts` (2 tests): Argon2id PHC hash prefix/verification and malformed/non-Argon2id rejection.

### Integration tests: 54 passed across 8 suites

| Suite | Tests | Coverage summary |
|---|---:|---|
| `test/db0.integration-spec.ts` | 3 | Runtime health check over real PostgreSQL; DB-0 baseline migration recorded (owner read); failed Prisma transaction rolls back completely. |
| `test/db1-schema-and-integrity.integration-spec.ts` | 24 | Non-owner runtime connection; all 11 application tables plus owner-only `_prisma_migrations`; both migrations recorded; reviewed catalog without duplicates and duplicate code rejected; cross-organization `UserRole` insert/update and `RolePermission` rejected; same permission in both orgs allowed; Department cross-tenant/cross-site site/parent rejected, same-site parent allowed; self-parent and multi-step cycles rejected; AuditLog cross-tenant actor and every invalid actor combination rejected, valid USER/PLATFORM_ADMIN/SYSTEM rows accepted; metadata shape/size/forbidden top-level keys/blank action/target rejected; orphan FKs and atomic no-partial-data assertion; org-scoped uniqueness for sites/departments/roles/emails; canonical email/slug/code/name checks and Argon2id/invited/active password invariants; currency `^[A-Z]{3}$`, locale `en`/`fr`/`ar`, non-blank timezone; deletion `RESTRICT` for organizations with sites/users/roles/audit rows, sites with departments, parents with children, assigned roles, permissions in use, audit-referenced users/platform admins; empty organization settings cascade; deactivated user row retained; PlatformAdmin cannot be assigned tenant role; platform permissions absent from catalog; platform audit event actor reference. |
| `test/db1-privileges-and-audit.integration-spec.ts` | 4 | Separate non-owner runtime role attributes/ownership/schema privileges; exact reviewed table privilege matrix including no privileges on `_prisma_migrations`; runtime denied writes to read-only/forbidden tables, DDL, TRUNCATE; append-only enforced by runtime privileges (`42501`) and owner triggers (`55000`, message `append-only`) for UPDATE/DELETE/TRUNCATE with inserts continuing afterward. |
| `test/db1-org-admin-and-hierarchy.integration-spec.ts` | 9 | New and existing `ORG_ADMIN` roles always hold every catalog permission (including newly inserted permission tested in rolled-back owner transaction); `ORG_ADMIN` grants protected; system roles protected from delete/code/flag/organization changes and custom promotion; last ACTIVE `ORG_ADMIN` protected from suspend/deactivate/role removal/reassignment; concurrent deactivation of two admins and concurrent role removals allow exactly one commit; dedicated-connection cycle race rejects one parent change and leaves acyclic hierarchy. |
| `test/db1-prisma-relations.integration-spec.ts` | 2 | Real generated Prisma client scalar creates and composite relation reads (`include`) for Department parent/children/reparent and AuditLog actor relations USER/PLATFORM_ADMIN/SYSTEM; cross-tenant scalar creates rejected with no row. (Writes use explicit scalar keys per ADR-0004.) |
| `test/db1-access-service.integration-spec.ts` | 8 | Active user/active org authentication and effective permissions; generic failure and failed-attempt counter; per-org email/permission scoping; suspended-org denial and restoration; INVITED/SUSPENDED/DEACTIVATED denial; 5-attempt lockout and expiry; PlatformAdmin tenant-path rejection; transactional scalar provisioning of organization + settings + `ORG_ADMIN` with full grants. |
| `test/db1-audit-service.integration-spec.ts` | 2 | Service allow-list rejects nested `{"user":{"password":"x"}}`, nested/allowed-key containers, arrays of objects, unknown keys, non-objects, forbidden top-level keys, and oversized metadata with no rows written; direct SQL nested metadata succeeds proving DB top-level-only check; top-level `password` still DB-rejected; flat allow-listed metadata accepted; explicit scalar actor appends for USER, PLATFORM_ADMIN, SYSTEM. |
| `test/db1-tenant-write-patterns.integration-spec.ts` | 2 | ADR-0004 proof with real generated client: unsafe nested connects move Department and AuditLog writes to the connected relation's tenant (department B, actor user B); safe scalar writes keep authenticated org A and cross-tenant scalar `parentDepartmentId`/`actorUserId` are rejected as Prisma `P2003`/PostgreSQL FK violation with zero persisted rows; organization-scoped read hides other tenant's row. |

## 2. Follow-up items 1–7 results

| Item | Delivered work | Real result |
|---:|---|---|
| 1 | `docs/adr/0004-tenant-scoped-writes-scalar-composite-keys.md`; `docs/engineering-rules/tenant-scoped-writes.md`; `test/db1-tenant-write-patterns.integration-spec.ts` demonstrating unsafe nested connects and safe scalar writes. | **PASS** — both tests pass in final verify. Initial targeted run was **1 failed, 1 passed**: the safe test used `expectDbError` expecting raw SQLSTATE `23503`, but the generated Prisma client wraps the FK violation as `PrismaClientKnownRequestError` code `P2003`. Fixed by asserting `P2003` for generated-client writes while still checking zero rows persisted; raw SQLSTATE tests remain in the integrity spec. Final: 2/2 pass. |
| 2 | `docs/testing/db-1-traceability-matrix.md` maps original items 1–41 and amendments 1–8 to exact test file/test names with results; missing items linked to backlog. | **Complete** — 54/54 integration and 12/12 unit pass; missing items marked `MISSING`: original 30, 32, 33, 39, 40, 41 and amendment 8 (documentation-only, ADR-0003 exists). |
| 3 | Stronger concurrent tests using two dedicated `pg.Client` connections in `test/db1-org-admin-and-hierarchy.integration-spec.ts` for department-cycle creation and deactivation of the only two `ORG_ADMIN` users. | **PASS** — both dedicated-connection tests pass in final verify and in targeted trace run. Each test asserts distinct `pg_backend_pid()` values, begins two transactions, starts both updates before either commits, proves the losing backend is waiting on a non-granted advisory lock in `pg_locks` while the winner is uncommitted, commits winner, then asserts loser rejects (`23514`) with message containing `cycle` or `last active ORG_ADMIN`; final state has one parent link/acyclic hierarchy and exactly one active admin/user. |
| 4 | `apps/api/src/audit/audit-metadata.ts`, `audit.service.ts`, `audit.module.ts`; `test/db1-audit-service.integration-spec.ts`; design/ADR docs note DB top-level-only limitation. | **PASS** — nested `{"user":{"password":"x"}}` rejected by service allow-list with `InvalidAuditMetadataError` and zero rows; direct SQL nested metadata stored (documented limitation: DB CHECK covers top-level keys only); top-level `password` rejected by DB; flat allow-listed metadata accepted. 2/2 tests pass. |
| 5 | `docs/investigations/pg-adapter-deprecation-warning.md` — exact warning, cause, version status, correctness/locking conclusion, recommendation. | **Complete** — warning reproduced from `@prisma/adapter-pg@7.10.1` + `pg@8.23.1` in relation-loading spec; no stable fix (`latest` adapter 7.10.1, `pg` 8.23.1); dev `7.11.0-dev.18` contains `serializeQueries`/`#queryLock` fix but is not adopted; `8.1.0-dev.12` lacks it. Under `pg@8`, concurrent calls are FIFO-queued on one client, so explicit sequential interactive transactions showed no locking/correctness corruption; explicit sequential probe emitted no warning. `pg@9` removal makes this a forward-compatibility risk. Versions unchanged. |
| 6 | `docs/backlog-deferred-tests.md` lists deferred tests with reasons/target phases/exit criteria (platform token items 32–33, HTTP access items 30/39–41, RLS evaluation, platform-admin auth, recursive audit metadata, deployment/CI, upgrades/backup, load, dependency warning, docs-only ADR-0003). | **Complete** |
| 7 | `docs/deployment-notes.md` documents runtime role bootstrap before migrations, fresh deploy order, test DB flow, and explicit `GRANT`/`REVOKE` rule for every future migration. | **Complete** |

## 3. Real failures encountered and corrected

### Earlier DB-1 implementation/tooling failures (historical)

- First `db:bootstrap-roles` failed with `could not determine data type of parameter $1` from `format()` with parameters; fixed with explicit `::text` casts in bootstrap/test-db scripts.
- Typecheck failed when Prisma relation tests mixed scalar tenant keys with nested relation connects; fixed at the time, later superseded by ADR-0004 scalar-write rule and relation-read tests.
- First integration runs had failures corrected in tests: runtime cannot see `_prisma_migrations` (use owner read; test asserts owner sees 12 tables, runtime sees 11 application tables); `char(3)` length error precedes CHECK for too-long currency (use 3-char non-uppercase value); `ON DELETE RESTRICT` reports SQLSTATE `23001`, not `23503` (DELETE expectations corrected; FK insert/update remain `23503`); ORG_ADMIN concurrency test compared grants against only two orgs instead of all existing `ORG_ADMIN` roles; nested-connect relation tests resolved with wrong-tenant rows (database behavior that became ADR-0004); DB-0 migration history read needed owner pool; trace run had non-isolated `UserRole` count (narrowed fixture assertion).
- Earlier final DB-1 run before follow-ups: 6 suites / 49 integration tests passed in `db1-verify-1.log`.

### Follow-up run failures (final state after fixes)

| Failure observed | Fix | Final status |
|---|---|---|
| `db1-tenant-write-patterns` safe test: expected SQLSTATE `23503`, received Prisma `P2003` wrapper. | Added `expectPrismaForeignKeyViolation` asserting `Prisma.PrismaClientKnownRequestError` code `P2003` for generated-client writes; retained zero-row queries. | 2/2 pass |
| Extended organization-deletion test expected `AuditLog_organizationId_fkey`, received `AppUser_organizationId_fkey` because fixture org had a user. | Changed audit-only organization fixture to a SYSTEM audit event (no `AppUser`), so only the AuditLog -> Organization FK can block deletion. | 24/24 schema tests pass |
| ADR-0004 alignment required changing existing generated-client tests that used nested `connect`/`create` as normal writes. | Rewrote `db1-prisma-relations` to scalar creates + relation `include` reads; rewrote `db1-access-service` provisioning test to explicit scalar creates in one transaction; kept unsafe nested connect only in `db1-tenant-write-patterns` demonstration. | Pass |
| Assertions accidentally left unused `expectDbError` import in tenant-write spec. | Removed unused import; typecheck passed. | Pass |

## 4. Concurrency proof detail (item 3)

The two race tests use a shared helper in `test/db1-org-admin-and-hierarchy.integration-spec.ts`:

1. Opens two dedicated `pg.Client` connections as the runtime role and records each `pg_backend_pid()`; asserts the PIDs differ.
2. Runs `BEGIN` on both. Starts both UPDATE statements without awaiting sequentially (`Promise` per side).
3. Waits until one side's uncommitted UPDATE has completed while the other has not settled.
4. Polls `pg_locks`/`pg_stat_activity` as observer and asserts the losing backend has an ungranted advisory lock (`locktype = 'advisory'`, `granted = false`), proving true overlap/blocking rather than accidental sequential execution.
5. Commits the winner; awaits both outcomes. Asserts winner fulfilled, loser rejected with SQLSTATE `23514`; rolls back if needed; closes both clients.

- **Department cycle race:** A sets A.parent = B; B sets B.parent = A concurrently. Final rows have exactly one parent link; walking the link visits both departments with no repeat and no cycle.
- **Last `ORG_ADMIN` race:** A deactivates admin A; B deactivates admin B concurrently. Final state: winner `DEACTIVATED`, blocked admin still `ACTIVE`, exactly one active `ORG_ADMIN`, one active user, one deactivated user.

Both passed in the final fresh verification. The test assertions prove the lock-wait condition without needing to print dynamic PIDs (no PIDs fabricated).

## 5. `pg` DeprecationWarning observed in final run

Exact warning present once in the final integration log:

```text
DeprecationWarning: Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0. Use async/await or an external async flow control mechanism instead.
```

- Source: `@prisma/adapter-pg@7.10.1` `PgQueryable.performIO`/`PgTransaction.queryRaw` calls `pg@8.23.1` `Client.query` without serialization; Prisma query-plan `join` uses `Promise.all` for relation child branches (triggered in `db1-prisma-relations` relation loading and when includes load multiple branches).
- Current behavior: `pg@8.23.1` still queues queries FIFO on the single `pg.Client`; no wire-level interleaving, transaction connection switch, or lock correctness change observed. Explicit sequential interactive transaction probe emitted no warning. Still a forward-compatibility risk for `pg@9`.
- Fix status: no stable patched release; dev `@prisma/adapter-pg@7.11.0-dev.18` adds `serializeQueries`/`#queryLock` (pool adapter disabled, transaction/client enabled) plus closed-transaction guards; `8.1.0-dev.12` lacks it. Not upgraded without approval.
- Full investigation: [pg adapter deprecation warning investigation](../investigations/pg-adapter-deprecation-warning.md).

## 6. Not executed / deferred in DB-1

These are intentionally not tested yet and are listed with target phases in [docs/backlog-deferred-tests.md](../backlog-deferred-tests.md):

- No HTTP auth, JWT/session/token, cookie, guard, or request-context tests (no HTTP auth layer). Acceptance items 30, 32, 33, 39, 40, 41 remain `MISSING` and are tracked as DEF-01 through DEF-05 in the backlog.
- No platform-admin authentication/login/session service tests (database separation and tenant-path rejection are covered).
- No RLS policy tests; RLS evaluation is deferred to pre-production tenant-isolation hardening.
- No recursive/nested audit metadata DB check; service allow-list tested and DB top-level limitation documented.
- No load/performance, backup/restore, CI/deployment pipeline tests.
- No DB-2 catalog/warehouse schema, migration, code, or tests were started.
