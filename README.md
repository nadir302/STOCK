# StockFlow 360

Enterprise inventory, manufacturing, and supply chain management platform.

**Current milestone: DB-6 - Manufacturing (BOMs, production orders, component/output lot-serial posting via DB-3 `post_production`, atomic production-order reversal, audit/idempotency/permissions/guards). DB-5b returns, DB-5a sales outbound, DB-4 purchasing/inbound, DB-3b adjustments/counts and DB-3a inventory ledger retained.**

DB-0 established the workspace, local PostgreSQL, Prisma migration harness, and database-backed health check. DB-1 adds the tenant and access foundation: organizations, settings, sites, departments, users, roles, a global permission catalog, platform administrators, an append-only audit log with a flat-allow-list `AuditService`, a non-owner runtime database role, and the `AccessService` authentication/effective-permissions policy. DB-2 adds the catalog and warehouse foundation: tenant-owned units of measure, hierarchical product categories, products (`productType`, independent lot/serial tracking flags, stock-level hints, specifications) with SKU immutability and stock-evidence identity locking, warehouses/sites with auto-created `DEFAULT` zones, typed storage locations with same-zone parent hierarchies, and lot/serial registries with per-product uniqueness. DB-3a adds the inventory ledger core (balances/movements/reservations/idempotency, reviewed SECURITY DEFINER posting functions, runtime-execute-only public mutation/query surface, reconciliation views/helpers, and DEF-14..18/serial/A4 rules). DB-3b adds adjustments, inventory counts, and transfer discrepancy resolution (reviewed SECURITY DEFINER functions, SoD, D25/count-variance invariants, runtime SELECT-only on new tables, no runtime DML). DB-4 adds purchasing/inbound, DB-5a sales outbound, DB-5b customer/supplier returns, and DB-6 manufacturing (BOMs/production orders posting through DB-3 with runtime SELECT-only tables and reviewed definer functions). No HTTP inventory/auth endpoints yet.

## Verified toolchain

Pinned versions are exact. This combination was compiled and tested on Node 24.14.1.

| Component | Version |
|---|---|
| Node.js | 24.14.1 (`.nvmrc`) |
| pnpm | 11.8.0 |
| NestJS | 12.7.0 |
| TypeScript | 6.0.3 |
| Jest / ts-jest | 30.5.2 / 29.4.15 |
| Prisma CLI / Client | 7.10.1 |
| `@prisma/adapter-pg` / `pg` | 7.10.1 / 8.23.1 |
| `@node-rs/argon2` | 2.2.2 |
| PostgreSQL (Docker) | `postgres:18.7-alpine` |

TypeScript 7.0.2 was tested and rejected: Nest CLI 12 and ts-jest cannot use its compiler API, and ts-jest declares `typescript <7`. See [ADR-0001](docs/adr/0001-toolchain-compatibility.md).

## Workspace layout

```text
apps/
  api/                  NestJS API, Prisma schema, migrations, scripts and tests
    prisma/               Schema and reviewed migrations (DB-0 baseline, DB-1 access, DB-2 catalog/warehouse, DB-3a inventory ledger core, DB-3b adjustments/counts, DB-4 purchasing, DB-5a sales outbound, DB-5b returns, DB-6 manufacturing)
    scripts/              Runtime role bootstrap and isolated test DB preparation
    src/access/           Password hashing and AccessService policy
    src/audit/            AuditService append helper and flat metadata allow-list
    test/                 Integration tests against real PostgreSQL
  web/                  Placeholder only; Next.js is initialized in a later phase
docs/
  adr/                  Architecture Decision Records
  database/             Database design documents
  engineering-rules/    Binding coding rules (tenant-scoped writes)
  investigations/       Dependency/behavior investigations
  testing/              Executed test reports and traceability matrix
  backlog-deferred-tests.md  Deferred DB-1 tests with target phases
  deployment-notes.md   Deploy order, runtime role prerequisite, migration grant rule
compose.yaml            Local PostgreSQL 18.7
pnpm-workspace.yaml     Workspace and pnpm build-script policy
```

## Database roles and configuration

DB-1 separates schema ownership from API runtime access:

- **Owner/migration role** (`stockflow` in local Compose): owns all tables and runs Prisma migrations via `DEV_MIGRATION_DATABASE_URL` for the local development database (and `TEST_MIGRATION_DATABASE_URL` for tests).
- **Runtime role** (`stockflow_runtime`): non-owner login role with no superuser/createdb/createrole/replication/bypass-RLS attributes and no privileges on `_prisma_migrations`. The API connects as this role via `DATABASE_URL`; integration tests use `TEST_DATABASE_URL`.

`.env` is ignored by Git and is the single local environment file for Docker Compose, the API, scripts, and Prisma. Existing process environment variables take precedence over `.env`, so production does not depend on a file. Passwords must be letters and digits only, or URL-encoded inside connection strings.

## Local setup

Prerequisites: Node 24.14.1, pnpm 11.8.0, and Docker with Compose v2.

```powershell
Copy-Item .env.example .env
# Edit .env:
# - set POSTGRES_PASSWORD (owner)
# - set RUNTIME_DB_PASSWORD (different password)
# - fill the four connection URLs consistently
pnpm install
pnpm db:up
pnpm db:bootstrap-roles   # creates/updates stockflow_runtime as the owner role
pnpm db:migrate           # applies migrations as the owner role
pnpm prisma:generate
```

`db:bootstrap-roles` is an explicit owner/migration-role task and must run before the first migration because the reviewed migration grants table privileges to `stockflow_runtime`. Every future migration must also `GRANT`/`REVOKE` explicitly for `stockflow_runtime`; see [deployment notes](docs/deployment-notes.md). `pnpm test:integration` never bootstraps roles against the development database; it recreates the isolated `stockflow_test` database (database name must end in `_test`) from `template0`, generates the Prisma client, and applies all migrations as the test owner role.

Default local ports:

| Service | Port |
|---|---|
| API | 3000 |
| PostgreSQL | 5433 on the host, mapped to 5432 in the container |

Port 5433 is the default in `.env.example` to avoid clashing with a PostgreSQL server already using 5432.

## Running and verifying

```powershell
pnpm verify                      # Prisma validate, typecheck, unit, integration, build
pnpm --filter @stockflow/api start:dev
pnpm --filter @stockflow/api start:prod   # after pnpm build
```

Health check:

```http
GET http://localhost:3000/api/v1/health
```

Successful response (`200`):

```json
{
  "status": "ok",
  "database": "up",
  "checkedAt": "2026-12-15T19:09:50.659Z"
}
```

If the database query fails, the endpoint returns `503` with `status: "error"` and `database: "down"` and does not expose connection details.

## Root scripts

| Script | Purpose |
|---|---|
| `pnpm db:up` | Start PostgreSQL and wait for its health check |
| `pnpm db:down` | Stop and remove containers; keeps the named data volume |
| `pnpm db:logs` | Follow PostgreSQL logs |
| `pnpm db:ps` | Show Compose service status |
| `pnpm db:bootstrap-roles` | Create/update the non-owner runtime role and grant database `CONNECT` using `DEV_MIGRATION_DATABASE_URL` (explicit owner task) |
| `pnpm prisma:validate` | Validate the Prisma schema |
| `pnpm prisma:generate` | Generate the Prisma client into the ignored `apps/api/src/generated/` folder |
| `pnpm db:migrate` | Apply pending migrations with `prisma migrate deploy` as the owner role using `DEV_MIGRATION_DATABASE_URL` |
| `pnpm db:status` | Show migration status |
| `pnpm typecheck` | Generate client and run `tsc --noEmit` |
| `pnpm test` | Run unit tests with Jest |
| `pnpm test:integration` | Recreate `stockflow_test`, migrate as test owner, and run integration tests without bootstrapping development roles |
| `pnpm build` | Build the API |
| `pnpm verify` | Run the full verification sequence |

`db:down` does not use `-v`. The local data volume `stockflow360_postgres_data` survives a normal stop. Removing the volume deletes local database data and requires an explicit destructive command.

## DB-1 access model

- Tenant identities are `AppUser` rows scoped to one `Organization`; emails are canonical lowercase/trimmed and unique per organization.
- Platform operators are separate global `PlatformAdmin` identities and cannot hold tenant roles. See [ADR-0003](docs/adr/0003-role-model-platform-admin-org-admin.md).
- Each organization has an `ORG_ADMIN` system role that automatically receives every permission in the global catalog; new permissions are propagated to all existing `ORG_ADMIN` roles. The last active `ORG_ADMIN` cannot be deactivated, suspended, deleted, or have the role removed.
- Tenants can create custom roles and assign catalog permissions. Permissions are seeded for access management only.
- Departments belong to one site with an optional same-site parent hierarchy; cycles are prevented in the database, including under concurrent parent changes.
- `AuditLog` is append-only through both runtime privileges and database triggers, with metadata shape/size/secret-key checks at the top level only. `AuditService` enforces a flat top-level allow-list and rejects nested metadata such as `{"user":{"password":"x"}}`; direct SQL nested metadata is intentionally documented as a DB boundary limitation.
- All writes to tenant-owned tables use explicit scalar composite keys, with `organizationId` taken only from authenticated context. Nested `connect`/`create`/`update` on tenant relations is forbidden in write payloads; relations are allowed for reads. See [ADR-0004](docs/adr/0004-tenant-scoped-writes-scalar-composite-keys.md) and the [tenant-scoped writes rule](docs/engineering-rules/tenant-scoped-writes.md); unsafe and safe patterns are demonstrated against real PostgreSQL.
- `AccessService` authenticates active users in active organizations with Argon2id passwords and 5-attempt/15-minute lockout, returning effective permissions; inactive/suspended accounts or organizations are denied.
- All access tables and constraints are live in PostgreSQL and verified against a real database. There is no HTTP auth/session/JWT endpoint or guard layer yet.
- Final verification: `pnpm verify` passed — Prisma validate, typecheck, 12 unit tests, 79 integration tests across 10 suites on a freshly recreated test database, and build. Deferred tests are tracked with target phases in [docs/backlog-deferred-tests.md](docs/backlog-deferred-tests.md).

## DB-2 catalog and warehouse model

- Tenant-owned `UnitOfMeasure` list (no conversions yet); hierarchical `ProductCategory`; optional `Product.categoryId` with required `baseUnitId`.
- `Product.productType` (`RAW_MATERIAL`, `SEMI_FINISHED`, `FINISHED_GOOD`, `PACKAGING`, `SPARE_PART`, `CONSUMABLE`), independent `trackLots`/`trackSerials`, nullable `Decimal(18,6)` `minStockLevel`/`maxStockLevel` hints, nullable `specifications` JSON object (≤ 4,096 bytes).
- `Product.sku` is canonical uppercase, unique per organization, and immutable after creation. `baseUnitId`, tracking flags, and `productType` lock once stock evidence (a lot or serial row) exists — serialized by a per-product advisory lock and proven under concurrency on two connections.
- `Warehouse` belongs to a same-tenant `Site`; inserting a warehouse auto-creates a `DEFAULT` zone (trigger), so the required `StorageLocation.warehouseZoneId` always resolves. `locationType` is `STORAGE`/`RECEIVING`/`STAGING`/`DISPATCH`; quarantine remains a future quantity, not a location type. Location parents must share organization + warehouse + zone; category/location cycles are rejected in the database.
- `ProductLot` is unique per `(organizationId, productId, lotNumber)`; `supplierLotNumber` is nullable and non-unique; `manufacturedAt <= expiresAt` when both present. `ProductSerial` is unique per `(organizationId, productId, serialNumber)` with an optional same-product lot. Runtime has no `DELETE` on lots/serials, column-limited lot metadata `UPDATE`, and no serial `UPDATE` (status lifecycle is a mandatory DB-3 item, DEF-16).
- New permissions: `products.read`, `products.manage`, `warehouses.read`, `warehouses.manage` (15-code catalog), auto-granted to `ORG_ADMIN` roles.
- All DB-2 trigger helpers are `SECURITY INVOKER`: runtime needs `SELECT` on trigger-read tables (DEF-17 for future migrations). See [DB-2 design](docs/database/db-2-catalog-warehouse.md), [test report](docs/testing/db-2-test-report.md), and [traceability matrix](docs/testing/db-2-traceability-matrix.md).
- Final DB-2 verification: `pnpm verify` passed — 12 unit tests, 79 integration tests across 10 suites, build. Pre-flight `pnpm verify` on the DB-1 baseline (`ab9ff63`) also passed before implementation began.

## DB-3a inventory ledger core

- Tenant-owned ledger tables: `StockBalance` (per product/warehouse/location/lot key, onHand/reserved/quarantined with non-negative and reserved/quarantined<=onHand CHECKs), `StockMovement` (append-only, server `occurredAt`, idempotency/operation/leg linkage), `StockMovementSerial`, `StockReservation`, `StockReservationEvent` (append-only, signed deltas), and `IdempotencyRecord`.
- All DB-3a stock mutations go through reviewed PostgreSQL `SECURITY DEFINER` functions with pinned `search_path`. Runtime has `EXECUTE` only on the approved public surface: `post_stock_movement`, `post_production`, `reverse_stock_movement`, `reverse_transfer_group`, `create_stock_reservation`, `consume_stock_reservation`, `release_stock_reservation`, `expire_stock_reservations`, `stock_reservation_invariant_violations`, `reconcile_stock_balances`, and `product_has_stock_evidence`. Runtime has no direct DML on DB-3a ledger tables; helper/trigger functions are owner-only.
- DEF-14..18 enforced: product identity/SKU locked once stock evidence exists (advisory-locked, concurrency-proven); inactive products/destinations reject increasing deltas (reversals exempt, issue from inactive source allowed); serial status transitions enforced (RECEIVED default, append-only transition history via movement links, runtime update denied); runtime SELECT on trigger/helper-read tables preserved (DEF-17); warehouse/storage-location placement locked after any balance row exists.
- A6 serial transit: `TRANSFER_OUT` moves serial to `IN_TRANSIT` (no destination balance), `TRANSFER_IN` moves to `IN_STOCK`, cancel dispatch reversal restores `IN_STOCK`. `PRODUCTION_CONSUMPTION` is treated as `ISSUE` for serial transitions (`IN_STOCK`/`RETURNED` -> `ISSUED`).
- A4: lot-tracked receipt supports a lot inserted in the same transaction before posting; failed posting leaves no movement/balance/idempotency side effects.
- `expire_stock_reservations` is idempotent by stored response; each sweep run must use a fresh idempotency key (same key returns stored count and does not rescan).
- DB-3a final verification: `pnpm verify` passed - 12 unit tests, 107 integration tests across 14 suites on a freshly recreated test database (all 4 migrations applied as owner, tests as `stockflow_runtime`), and build. See [DB-3a design](docs/database/db-3-design-proposal.md), [test report](docs/testing/db-3a-test-report.md), and [traceability matrix](docs/testing/db-3a-traceability-matrix.md).

## DB-5a sales outbound

- New tenant-owned documents: `Customer` (soft `ACTIVE`/`INACTIVE`), `SalesOrder` (`DRAFT`/`PENDING_APPROVAL`/`APPROVED`/`PARTIALLY_SHIPPED`/`SHIPPED`/`CLOSED`/`CANCELLED`, reject returns to `DRAFT`), `SalesOrderLine`, `SalesOrderLineReservation` (1:1 join to DB-3 `StockReservation`), `SalesShipment` (`DRAFT`/`POSTED`/`REVERSED`), `SalesShipmentLine`, `SalesShipmentLineSerial`.
- All sales mutations go through reviewed `SECURITY DEFINER` functions with pinned `search_path`; runtime has `SELECT` only on the new tables and `EXECUTE` only on the public sales surface. No HTTP sales endpoints yet.
- Reservations reuse DB-3 `StockReservation` (`businessReferenceType='SALES_ORDER'`), consumed only through DB-3 `consume_stock_reservation`; cancel requires no posted shipment and no ACTIVE reservation (release explicitly first); shipment reversal restores on-hand but never unconsumes (DB-3 D21 mirror).
- `post_sales_shipment` posts `ISSUE` movements through the DB-3 ledger boundary; over-shipment is guarded per line (`so_over_shipment`, tolerance default 0); source state is `ON_HAND` only. `so` advisory lock class is ordinal 10 after `po` (9).
- New permissions: `sales.read`, `sales.manage_customer`, `sales.create_order`, `sales.approve_order`, `sales.ship`, `sales.cancel_order` (seeded to `ORG_ADMIN` only).
- Final DB-5a verification: `pnpm verify` passed - Prisma validate, typecheck, 12 unit tests, 154 integration tests across 20 suites on a freshly recreated test database (7 migrations applied as owner, tests as `stockflow_runtime`), and build. See [DB-5 design proposal](docs/database/db-5-design-proposal.md), [test report](docs/testing/db-5a-test-report.md), and [traceability matrix](docs/testing/db-5a-traceability-matrix.md).

## DB-5b returns

- New tenant-owned documents: `CustomerReturn`/`CustomerReturnLine`/`CustomerReturnLineSerial`, `SupplierReturn`/`SupplierReturnLine`/`SupplierReturnLineSerial` (`DRAFT`/`POSTED`/`REVERSED`), plus `PurchaseOrderLine.returnedQuantity` projection.
- All return mutations go through reviewed `SECURITY DEFINER` functions with pinned `search_path`; runtime has `SELECT` only on the 6 new tables and `EXECUTE` only on the 10 public return functions. No HTTP returns endpoints yet.
- Customer returns reference a POSTED `SalesShipmentLine` of the same org/SO, post `CUSTOMER_RETURN` movements to the SO line source warehouse/location (destination `ON_HAND` or `QUARANTINED`), enforce `return_exceeds_shipped` over POSTED returns, and move shipped serials to `RETURNED`. Net guard is computed dynamically (no shipment-line projection column).
- Supplier returns reference a `PurchaseOrderLine` (and optionally a POSTED `GoodsReceiptLine` for traceability), post `SUPPLIER_RETURN` movements from ON_HAND/QUARANTINED stock, enforce `return_exceeds_received` using `PurchaseOrderLine.returnedQuantity`, maintain that projection in the wrapper, leave PO status unchanged, and move serials to `RETURNED_TO_SUPPLIER` (D21: projection lives on PO line only).
- Reversals (`reverse_customer_return`, `reverse_supplier_return`) are atomic via the DB-3 reversal path, restore balances/serials and (supplier) decrement `returnedQuantity` with `GREATEST(0, ...)`; no reversal-of-reversal; only POSTED->REVERSED. Posted/reversed documents are immutable (`return_immutable`). Lock ordering: `so` (10) for customer returns, `po` (9) for supplier returns, before DB-3 balance locks.
- New permissions (ORG_ADMIN only): `returns.read`, `returns.manage_customer_return`, `returns.manage_supplier_return`. Audit actions: 8 `returns.*` actions + 4 allow-listed keys. `submit_*_return` is audit-only (DEF-24 pattern).
- Final DB-5b verification: `pnpm verify` passed - Prisma validate, typecheck, 12 unit tests, 170 integration tests across 21 suites on a freshly recreated test database (8 migrations applied as owner, tests as `stockflow_runtime`), and build. See [DB-5b test report](docs/testing/db-5b-test-report.md) and [traceability matrix](docs/testing/db-5b-traceability-matrix.md).

## ESM and Jest notes

NestJS 12 is ESM-only. The API therefore uses `"type": "module"`, `NodeNext` module resolution, and `.js` extensions in relative imports. Jest runs through `--experimental-vm-modules`; Node prints an `ExperimentalWarning` during tests, which is expected. `jest` is not a global under ESM; import it from `@jest/globals` if a test needs it.

Prisma 8 is currently published as a release candidate. Do not accept its update prompt; the project is pinned and tested on Prisma 7.10.1.

## Documentation

- [ADR-0001 — Toolchain compatibility and ESM](docs/adr/0001-toolchain-compatibility.md)
- [ADR-0002 — Local PostgreSQL and migration harness](docs/adr/0002-local-postgres-and-migration-harness.md)
- [ADR-0003 - Platform Admin and tenant role model](docs/adr/0003-role-model-platform-admin-org-admin.md)
- [ADR-0004 - Tenant-scoped writes use scalar composite keys](docs/adr/0004-tenant-scoped-writes-scalar-composite-keys.md)
- [Engineering rule - Tenant-scoped writes](docs/engineering-rules/tenant-scoped-writes.md)
- [DB-0 database baseline](docs/database/db-0-baseline.md)
- [DB-0 test report](docs/testing/db-0-test-report.md)
- [DB-1 Organization and Access design](docs/database/db-1-organization-access.md)
- [DB-1 test report](docs/testing/db-1-test-report.md)
- [DB-1 traceability matrix](docs/testing/db-1-traceability-matrix.md)
- [DB-2 Catalog and Warehouse design](docs/database/db-2-catalog-warehouse.md)
- [DB-2 test report](docs/testing/db-2-test-report.md)
- [DB-2 traceability matrix](docs/testing/db-2-traceability-matrix.md)
- [DB-3 design proposal](docs/database/db-3-design-proposal.md)
- [DB-3a test report](docs/testing/db-3a-test-report.md)
- [DB-3a traceability matrix](docs/testing/db-3a-traceability-matrix.md)
- [DB-5b test report](docs/testing/db-5b-test-report.md)
- [DB-5b traceability matrix](docs/testing/db-5b-traceability-matrix.md)
- [Deferred test backlog](docs/backlog-deferred-tests.md)
- [Deployment notes](docs/deployment-notes.md)
- [Investigation - pg adapter DeprecationWarning](docs/investigations/pg-adapter-deprecation-warning.md)

## Current limitations

- DB-3a/DB-3b/DB-4/DB-5a/DB-5b are DB-only (no HTTP controllers/guards for inventory, purchasing, sales, or returns). `expire_stock_reservations` same-key retry returns the stored count and does not rescan (by design; sweep schedulers must use a fresh idempotency key per run).
- No HTTP authentication controller, JWT/session/token issuance, cookie handling, or authorization guard. `AccessService` is an injectable policy service only.
- No HTTP authentication controller, JWT/session/token issuance, cookie handling, or authorization guard. `AccessService` is an injectable policy service only.
- No platform-admin authentication/API flow yet; platform-admin behavior is covered at the database/service separation level.
- No RLS policies; tenant integrity relies on composite keys/foreign keys, scoped queries, and future request-layer guards.
- `apps/web` is an empty workspace placeholder; Next.js is not initialized.
- No CI pipeline, deployment configuration, backup automation, or observability stack is configured yet.
- Prisma's relation-loading query plans through `@prisma/adapter-pg` emit a non-fatal `pg` deprecation warning (`client.query()` while a query is already executing) from the adapter itself; it does not fail tests or requests. Under pinned `pg@8.23.1` the calls remain FIFO-queued on one connection; no stable adapter fix exists yet (dev `7.11.0-dev.18` has serialization), and `pg@9` would remove the queue. See [investigation](docs/investigations/pg-adapter-deprecation-warning.md).


## DB-3b adjustments, counts, transfer discrepancies

- Migration: `apps/api/prisma/migrations/20261216134318_db3b_adjustments_counts_discrepancies/migration.sql` (additive over DB-3a).
- Public runtime EXECUTE (no PUBLIC grants): adjustment create/submit/approve/reject/post; count create/add-line/record/submit/approve/post; discrepancy create/decide/cancel/resolve. Internal helpers/guards are not runtime-executable.
- Runtime has `SELECT` only on `StockAdjustment`, `InventoryCount`, `InventoryCountLine`, `TransferDiscrepancy`; no runtime table DML.
- Invariants: D25 (`adjustment_below_reserved` / `adjustment_below_quarantined`) after lock/before UPDATE; count variance `counted - (snapshot + effects in (snapshotAt,countedAt])`; post-posting invariant `balance = counted + effects after countedAt` excluding own adjustments; SoD for approvals; reversal exclusion for adjustment/countLine/discrepancy-linked movements.
