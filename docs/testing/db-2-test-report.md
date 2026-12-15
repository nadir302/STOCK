# DB-2 Test Report

- **Date:** 2026-12-16
- **Host:** Windows, Node.js 24.14.1, pnpm 11.8.0
- **Database:** PostgreSQL 18.7 in Docker, host port 5433 (`stockflow` dev DB, freshly recreated `stockflow_test` per integration run)
- **Owner/migration role:** `stockflow`; **runtime role:** `stockflow_runtime`
- **Pre-flight:** `pnpm verify` was run once before DB-2 implementation and passed (Prisma validate, typecheck, 3 unit suites / 12 tests, 8 integration suites / 54 tests, build). It confirmed the DB-1 baseline at `ab9ff63` was green before any DB-2 change.
- **Final result:** `pnpm verify` passed, exit 0 — Prisma validate, typecheck, **12 unit tests**, **79 integration tests across 10 suites** on a freshly recreated/migrated test database, and API build. DB-3 was not started.

## 1. Final verification (`pnpm verify`)

| Stage | Result |
|---|---|
| Prisma validate | Passed |
| Typecheck | Passed, exit 0 |
| Unit tests | **3 suites passed, 12 tests passed** |
| Integration tests | **10 suites passed, 79 tests passed, 0 failed** (fresh `stockflow_test`, all 3 migrations applied as owner, tests as `stockflow_runtime`) |
| Build | Passed, exit 0 |
| Consolidated | **Passed, exit 0** |

Integration harness in the final run: `db:bootstrap-roles` (runtime role alter, non-owner attributes), `prepare-test-db.mjs` recreated `stockflow_test` from `template0`, `prisma migrate deploy` applied `20261215000000_db0_baseline`, `20261215193950_db1_organization_access`, and `20261215230000_db2_catalog_warehouse` ("All migrations have been successfully applied"). The known non-fatal `pg` DeprecationWarning from `@prisma/adapter-pg` appears twice in the final log (relation-loading plans); no test failed because of it. See [investigation](../investigations/pg-adapter-deprecation-warning.md).

The dev database `stockflow` was also migrated to DB-2 with `pnpm db:migrate` ("All migrations have been successfully applied").

## 2. Integration suites (79 tests)

| Suite | Tests | Coverage summary |
|---|---:|---|
| `test/db0.integration-spec.ts` | 3 | Unchanged DB-0 harness. |
| `test/db1-schema-and-integrity.integration-spec.ts` | 24 | Updated expectations: 19 application tables (DB-2 tables included), DB-2 migration recorded, 15-code permission catalog including `products.*`/`warehouses.*`. |
| `test/db1-privileges-and-audit.integration-spec.ts` | 4 | Updated privilege matrix for the 8 DB-2 tables (`ProductLot` table-level `SELECT, INSERT` — column grants verified separately). |
| `test/db1-org-admin-and-hierarchy.integration-spec.ts` | 9 | Unchanged behavior; catalog-completeness assertions now span all 15 permissions. |
| `test/db1-prisma-relations.integration-spec.ts` | 2 | Unchanged. |
| `test/db1-access-service.integration-spec.ts` | 8 | Unchanged. |
| `test/db1-audit-service.integration-spec.ts` | 2 | Unchanged. |
| `test/db1-tenant-write-patterns.integration-spec.ts` | 2 | Unchanged. |
| `test/db2-catalog-warehouse.integration-spec.ts` | 17 | DB-2 migration recorded; new permissions seeded + granted to new `ORG_ADMIN`; DEFAULT zone auto-creation (code, singularity, usability, per-warehouse); org-scoped uniqueness for UOM/category/SKU + canonical SKU check; stock-level/specifications CHECKs with stored-value round-trip; cross-tenant product category/base-unit FKs; cross-tenant/cross-warehouse site/zone/parent FKs; category cycle (multi-step, self, cross-tenant); location cycle + all four `locationType` values; lot uniqueness scope, supplier-lot nullability/duplication, date order (equal allowed, inverted rejected), blank lot number, cross-tenant product; serial uniqueness scope, same-product lot link, cross-product lot rejection, lot-less serial; identity changes allowed before evidence; SKU/tenant immutability (`55000`) always; identity lock after lot evidence (`23514 product_stock_evidence_locked`) with name still editable; identity lock after serial evidence; `23001` delete restrictions across the whole DB-2 chain + unreferenced UOM deletable; generated-Prisma scalar creates + composite relation reads (product/baseUnit/category, warehouse/zones incl. DEFAULT, location parent/zone/warehouse, lot/product, serial/lot/product), Prisma productType rejection after evidence with stored value unchanged, cross-tenant scalar create `P2003` with zero rows; INACTIVE statuses stored. |
| `test/db2-privileges-and-stock-evidence.integration-spec.ts` | 8 | Exact table-privilege matrix for DB-2 tables; `ProductLot` column grants exactly `{supplierLotNumber, manufacturedAt, expiresAt, updatedAt}` (allowed) vs identity columns denied, with real runtime `UPDATE` success (metadata) and `42501` failures (`lotNumber`, `productId`, `DELETE`, `TRUNCATE`); `ProductSerial` runtime `UPDATE`/`DELETE`/`TRUNCATE` denied `42501`; all 6 new functions `prosecdef = false` (SECURITY INVOKER), no PUBLIC ACL entry, runtime `EXECUTE` only on the evidence helper, trigger functions not directly callable (`42501`); helper returns correct true/false as runtime; owner still blocked by the stock-identity guard; DEFAULT-zone creation works as runtime through the invoker trigger; **concurrency race** — lot insert and product identity change on two dedicated connections, adverse-lock wait proven in `pg_locks`, lot commits first, identity change rejected `23514` with `stock evidence`, final state exactly one lot and unchanged product identity. |

## 3. Failures encountered during DB-2 development (all fixed, none hidden)

| Run | Failure | Root cause | Fix | Final status |
|---|---|---|---|---|
| `prisma validate` (first DB-2 schema) | Duplicate generated constraint name for the two `StorageLocation` composite FKs sharing `(organizationId, warehouseId, warehouseZoneId)` | Prisma default FK name collision between zone and parent relations | Explicit `map: "StorageLocation_zone_fkey"` / `map: "StorageLocation_parent_fkey"` in schema (migration uses the same names) | Validate passed |
| `prisma migrate dev --create-only` | `P3006/P3018`: DB-1 migration fails on shadow DB (`relation "_prisma_migrations" does not exist`) | Pre-existing DB-1 migration revokes/grants on `_prisma_migrations` before Prisma creates it in the shadow database (documented DB-1 constraint) | Generated the DB-2 migration with `prisma migrate diff --from-config-datasource --to-schema`, reviewed the SQL, appended custom SQL. Fresh-deploy proof remains `migrate deploy` on empty DB in the integration harness | Migration generated and applied cleanly to dev and fresh test DBs |
| Integration run 1 | 16 failed / 63 passed — every `createProduct` insert violated `Product_specifications_valid_check` | Test helper sent the string `'null'` cast to `jsonb` (JSON null, `jsonb_typeof = 'null'`), not SQL NULL, when specifications were omitted | Helper now passes a real SQL `NULL` parameter when specifications are undefined | Pass |
| Integration run 1 | SECURITY INVOKER test failed: ACL string contained `=X/` | Owner's own ACL entry is `stockflow=X/stockflow`, which contains the substring; the PUBLIC check was wrong, not the grants | Assert no ACL entry *starts* with `=` (empty grantee = PUBLIC) | Pass |
| Integration run 1 (probe) | `has_table_privilege('ProductLot','UPDATE')` returned `false` despite column grants | PostgreSQL reports table-level UPDATE only for table grants; column grants are invisible to `has_table_privilege` | DB-1 privileges spec expects `ProductLot: SELECT, INSERT` at table level; DB-2 spec asserts exact columns via `has_column_privilege` and real statements | Pass |
| Integration run 2 | 1 failed / 78 passed — `operator does not exist: text + text` in INACTIVE-count query | Test SQL added three `count(*)::text` values | Sum integer counts, cast the total to text | Pass (final verify run) |

No DB-2 acceptance assertion was weakened to make a run pass: the fixes above were in the schema FK naming, the migration generation method, test SQL/helper bugs, and one incorrect privilege-reporting assumption that was replaced with stricter column-level assertions.

## 4. Concurrency proof (stock-evidence lock)

`db2-privileges-and-stock-evidence.integration-spec.ts` — `serializes a lot insert against a concurrent product identity change...`:

1. Two dedicated `pg.Client` connections as `stockflow_runtime`, distinct `pg_backend_pid()` asserted.
2. Transaction B inserts the product's first lot (takes the per-product advisory lock, uncommitted); transaction A starts `UPDATE Product SET trackLots = true, baseUnitId = ...` (no lot visible yet).
3. Observer polls `pg_locks` and asserts A's backend is waiting on a non-granted advisory lock while B is uncommitted.
4. B commits; A's trigger then runs `product_has_stock_evidence` with a fresh snapshot, sees the lot, and rejects with `23514` / `product_stock_evidence_locked` (message contains `stock evidence`). A rolls back.
5. Final state: `trackLots = false`, original `baseUnitId`, exactly one lot.

## 5. Not executed / deferred in DB-2

- No HTTP products/warehouses API tests (no controllers/guards exist) — DEF-08.
- No INACTIVE-receives-no-stock rule, location-stock immutability, inventory extension of the evidence helper, or serial status lifecycle — mandatory DB-3 exit criteria DEF-14…DEF-18 in the backlog.
- No UOM conversion tests (no conversion model in DB-2).
- No DB-3 schema, migration, code, or tests were started.
