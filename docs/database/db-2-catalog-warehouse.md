# DB-2 Database Design - Catalog and Warehouse

- **Milestone:** DB-2 - Catalog and Warehouse
- **Date:** 2026-12-16
- **Database:** PostgreSQL 18.7 (Docker image `postgres:18.7-alpine`)
- **ORM:** Prisma 7.10.1 with `@prisma/adapter-pg`
- **Migration:** `20261215230000_db2_catalog_warehouse`
- **Status:** Implemented and verified (see [DB-2 test report](../testing/db-2-test-report.md) and [traceability matrix](../testing/db-2-traceability-matrix.md)). DB-3 was not started.

## Scope

DB-2 adds the tenant-owned catalog and warehouse foundation: units of measure, hierarchical product categories, products with tracking flags and stock-level hints, warehouses/zones/storage locations, and lot/serial registries. It contains **no inventory balances, stock movements, receipts, picks, purchasing, sales, or manufacturing tables**. No HTTP controllers/guards are added in DB-2; services and request-layer enforcement belong to the DB-2 API phase, while database invariants are proven here.

All tenant writes follow ADR-0004: explicit scalar composite keys, `organizationId` only from authenticated context, no nested `connect`/`create`/`update`/`connectOrCreate`/`upsert` on tenant relations. Generated-client composite relations are exercised on reads.

## Entities and relationships

```text
Organization 1 ┬─ * UnitOfMeasure
Organization 1 ┬─ * ProductCategory (optional self-parent, same organization)
Organization 1 ┬─ * Product ── category (optional) ──> ProductCategory
                          └── base unit (required) ──> UnitOfMeasure
                          ├── * ProductLot
                          └── * ProductSerial ── optional same-product ──> ProductLot
Organization 1 ┬─ * Site 1 ┬─ * Warehouse 1 ┬─ * WarehouseZone 1 ┬─ * StorageLocation
                                                                    └── optional self-parent
                                                                        (same org + warehouse + zone)
```

| Table | Tenant / scope keys | Notes |
|---|---|---|
| `UnitOfMeasure` | `organizationId` | Tenant-owned UOM list. Unique `(organizationId, code)`; canonical uppercase code. No conversion factors in DB-2 (deferred). |
| `ProductCategory` | `organizationId`, optional `parentCategoryId` | Hierarchical. Parent composite FK `(organizationId, parentCategoryId) -> (organizationId, id)`. Unique code per organization. Cycle-safe. |
| `Product` | `organizationId`, optional `categoryId`, required `baseUnitId` | `productType` enum, `trackLots`/`trackSerials` independent flags, `minStockLevel`/`maxStockLevel` `Decimal(18,6)` nullable hint levels, `specifications` nullable `jsonb` object ≤ 4,096 bytes, `ACTIVE`/`INACTIVE` status. `sku` canonical uppercase, unique per organization, immutable after creation. |
| `Warehouse` | `organizationId`, `siteId` | Unique code per organization. Belongs to one site of the same tenant. A `DEFAULT` zone is auto-created by trigger on insert. |
| `WarehouseZone` | `organizationId`, `warehouseId` | Unique `(organizationId, warehouseId, code)`. Required parent of every location; provisioning guarantees a `DEFAULT` zone. |
| `StorageLocation` | `organizationId`, `warehouseId`, required `warehouseZoneId`, optional `parentLocationId` | `locationType` enum (`STORAGE`, `RECEIVING`, `STAGING`, `DISPATCH`). Code unique per warehouse. Parent must share organization + warehouse + zone. Quarantine is **not** a location type; it remains a future quantity concept (`quantityQuarantined`) in DB-3 inventory. `ACTIVE`/`INACTIVE` status. |
| `ProductLot` | `organizationId`, `productId` | `lotNumber` trimmed non-empty; unique `(organizationId, productId, lotNumber)`. `supplierLotNumber` nullable, trimmed, **non-unique**. `manufacturedAt`/`expiresAt` are `DATE`; `manufacturedAt <= expiresAt` enforced when both present. Per-product mandatory expiry is deferred. |
| `ProductSerial` | `organizationId`, `productId`, optional `lotId` | `serialNumber` trimmed non-empty; unique `(organizationId, productId, serialNumber)`. Optional lot must belong to the **same product** (composite FK). No status column in DB-2 (lifecycle deferred to DB-3, see backlog DEF-16). |

Composite unique keys exist for every FK target, e.g. `(organizationId, id)` on each tenant table, `(organizationId, warehouseId, id)` on zones, `(organizationId, warehouseId, warehouseZoneId, id)` on locations, and `(organizationId, productId, id)` on lots. All FKs are `ON DELETE RESTRICT`; there is no cascade in DB-2.

## Approved decisions applied

1. Categories hierarchical; `Product.categoryId` nullable — implemented.
2. Lot/serial uniqueness per `(organizationId, productId)` — implemented.
3. `supplierLotNumber` nullable, non-unique — implemented.
4. Storage-location parent restricted to same warehouse **and** zone — implemented via composite FK + cycle trigger.
5. Tracking flags + `baseUnitId` immutable once stock evidence exists — implemented (below). `productType` is also locked the same way (amendment A decision, below).
6. Lot/serial runtime grants as proposed — implemented (below).
7. Permission codes `products.read/manage`, `warehouses.read/manage` (not `catalog.*`) — implemented; module column matches code prefix.
8. Per-product mandatory expiry policy deferred — `manufacturedAt`/`expiresAt` stay nullable with DB date-order check only.
9. **Amendment A:** `productType`, `Decimal(18,6)` nullable `minStockLevel`/`maxStockLevel` with `>= 0` and `min <= max` CHECKs, and nullable `specifications jsonb` object ≤ 4,096 bytes — implemented.
10. **Amendment B:** `StorageLocation.locationType` enum added; quarantine stays a quantity, not a location type — implemented.
11. **Amendment C:** `warehouseZoneId` required; warehouse provisioning creates a `DEFAULT` zone in the same transaction (trigger) and is tested — implemented.
12. **Amendment D:** `Product.sku` immutable after creation; `Warehouse.siteId` and `StorageLocation` warehouse/zone immutability with stock evidence is a mandatory DB-3 item (DEF-14/DEF-18), because DB-2 has no inventory rows to define "stock at a location" yet — implemented as documented deferral with DB-3 exit criteria.
13. **Amendment E:** mandatory DB-3 exit criteria written to the backlog (DEF-14…DEF-18) — implemented.
14. **Amendment F:** all DB-2 helper/trigger functions are `SECURITY INVOKER` — confirmed and tested (below).

### Amendment A decision: is `productType` immutable once stock evidence exists?

**Recommendation adopted: yes.** `productType` selects which downstream flows (BOM eligibility, purchasing item class, costing treatment) a product may enter. Changing it after lots/serials exist would silently reinterpret already-received stock. It is therefore locked by the same stock-evidence guard as `baseUnitId`, `trackLots`, and `trackSerials`. Before any lot/serial exists it remains editable.

### Stock evidence (DB-2 definition)

`public."product_has_stock_evidence"(organizationId, productId)` returns true when a `ProductLot` or `ProductSerial` row exists for the product. DB-2 has no other stock-bearing tables, so this is a complete definition for DB-2 — and an explicitly incomplete one for DB-3 (see DEF-14).

Concurrency: lot/serial inserts take the per-product advisory lock (`hashtextextended('product:' || organizationId || ':' || productId, 0)`) in a `BEFORE INSERT` trigger. The product guard takes the same lock before checking evidence. The two therefore serialize: either the identity change commits first (no evidence yet) or the lot/serial commits first and the identity change is then rejected with SQLSTATE `23514` / constraint `product_stock_evidence_locked`. This is proven with two dedicated connections in the privileges spec.

`Warehouse.siteId` and `StorageLocation.warehouseId`/`warehouseZoneId` are **not** locked in DB-2: there are no inventory movements to reinterpret yet, and locking them without evidence would be speculative. DB-3 must lock them once location-level stock rows exist (DEF-18).

## Custom SQL summary

The Prisma-generated portion of the migration was produced with `prisma migrate diff --from-config-datasource --to-schema` (the DB-1 migration references `_prisma_migrations`, which breaks `migrate dev` shadow replay — same constraint as DB-1). Reviewed custom SQL was appended after the `DB-2 custom SQL` marker in `apps/api/prisma/migrations/20261215230000_db2_catalog_warehouse/migration.sql`. It contains:

1. **Functions** (all `SECURITY INVOKER`, `SET search_path = pg_catalog, public`):
   - `product_has_stock_evidence(uuid, uuid)` — volatile SQL helper; the only new function with runtime `EXECUTE`.
   - `lock_product_for_stock_evidence()` — `BEFORE INSERT` on lots/serials; takes the per-product advisory lock.
   - `protect_product_stock_identity()` — `BEFORE UPDATE OF organizationId, sku, baseUnitId, trackLots, trackSerials, productType` on `Product`. SKU and tenant changes raise `55000`; identity changes with evidence raise `23514`.
   - `prevent_product_category_cycle()` — advisory lock `product_category:<organizationId>`, ancestor walk, `23514` on cycle. Fires on insert/update of `id`/`organizationId`/`parentCategoryId`.
   - `prevent_storage_location_cycle()` — advisory lock scoped to organization+warehouse+zone, ancestor walk, `23514` on cycle.
   - `create_default_warehouse_zone()` — `AFTER INSERT` on `Warehouse`; inserts zone `DEFAULT` / "Default Zone".
2. **CHECK constraints**: canonical codes/SKU (`^[A-Z0-9][A-Z0-9._-]*$` for SKU, uppercase-trimmed), non-blank names, stock levels `>= 0` and `min <= max`, specifications object ≤ 4,096 bytes, no self-parent for categories/locations, trimmed non-empty lot/serial numbers, lot date order.
3. **Triggers**: the six listed above.
4. **Seed data**: `products.read`, `products.manage`, `warehouses.read`, `warehouses.manage`. The DB-1 `Permission` trigger grants them to every existing `ORG_ADMIN` role; newly provisioned `ORG_ADMIN` roles receive the full catalog automatically.
5. **Runtime grants**: below.

### SECURITY INVOKER: what it implies (amendment F)

Every DB-2 function declares `SECURITY INVOKER` (the PostgreSQL default; verified via `pg_proc.prosecdef = false` in tests). Trigger/helper SQL therefore runs with the privileges of the **statement-executing role**, not the function owner:

- Runtime needs `SELECT` on every table a trigger reads (e.g. `ProductLot`/`ProductSerial` for the evidence helper, `ProductCategory`/`StorageLocation` for cycle walks) and `INSERT` on `WarehouseZone` for the DEFAULT-zone trigger. Those grants exist in DB-2.
- Runtime needs `EXECUTE` only on `product_has_stock_evidence`, which the product trigger calls as the invoking role. Trigger functions themselves need no runtime `EXECUTE` (PostgreSQL does not require it to fire triggers), and their default `PUBLIC` execute was revoked.
- **Future-table rule (DEF-17):** any new table read by a trigger helper must grant runtime `SELECT` in the same migration, or runtime writes will fail with `42501` inside the trigger even though the tables look correctly granted. Conversely, never mark these helpers `SECURITY DEFINER` to dodge grants: that would let runtime bypass tenant-table privileges through trigger side effects.

## Runtime role privilege matrix (DB-2 additions)

| Object | Privileges for `stockflow_runtime` |
|---|---|
| `UnitOfMeasure`, `ProductCategory`, `Product`, `Warehouse`, `WarehouseZone`, `StorageLocation` | `SELECT, INSERT, UPDATE, DELETE` (FK `RESTRICT` blocks referenced deletes) |
| `ProductLot` | `SELECT, INSERT`; column-level `UPDATE` on `supplierLotNumber`, `manufacturedAt`, `expiresAt`, `updatedAt` only. No `DELETE`. |
| `ProductSerial` | `SELECT, INSERT` only. No `UPDATE`, no `DELETE` (a future status lifecycle needs a reviewed grant change — DEF-16). |
| `product_has_stock_evidence(uuid, uuid)` | `EXECUTE` (PUBLIC revoked) |
| DB-2 trigger functions (5) | no runtime `EXECUTE` (PUBLIC revoked); triggers still fire |

Verified quirk: `has_table_privilege(.., 'ProductLot', 'UPDATE')` is **false** with column-only grants; column grants are asserted with `has_column_privilege` in the DB-2 privileges spec and exercised with real `UPDATE` statements (metadata succeeds, `lotNumber`/`productId` denied `42501`).

## Prisma vs custom SQL

- **Prisma-generated:** enums, tables, indexes, composite FKs/uniques.
- **Custom SQL (this migration):** all functions, CHECKs, triggers, permission seeds, grants/revokes.
- The DB-1 migration still cannot be replayed through `migrate dev`'s shadow database (it revokes/grants on `_prisma_migrations` before Prisma creates it there). Fresh-environment proof is `prisma migrate deploy` on an empty database, which the integration harness runs on every test execution.

## Deliberately not in DB-2

- No inventory balances/movements/receipts/assistant quantities; no UOM conversions.
- No `ProductSerial` status lifecycle (DEF-16); no INACTIVE-receives-no-stock rule (DEF-15) — statuses are stored only.
- No `Warehouse.siteId` / location warehouse-zone immutability with location stock (DEF-18); no mandatory-expiry policy (decision 8).
- No HTTP products/warehouses APIs, guards, provisioning service, or `DEFAULT`-zone service logic (trigger only). Request-layer tenant isolation is DEF-08.
- No DB-3 work.

## Related documents

- [ADR-0004 - Tenant-scoped writes use scalar composite keys](../adr/0004-tenant-scoped-writes-scalar-composite-keys.md)
- [DB-1 design](db-1-organization-access.md)
- [DB-2 test report](../testing/db-2-test-report.md)
- [DB-2 traceability matrix](../testing/db-2-traceability-matrix.md)
- [Deferred test backlog](../backlog-deferred-tests.md)
- [Deployment notes](../deployment-notes.md)
