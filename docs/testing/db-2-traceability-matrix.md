# DB-2 Acceptance Traceability Matrix

- **Date:** 2026-12-16
- **Final verification command:** `pnpm verify` (Prisma validate, typecheck, unit, fresh integration database, build)
- **Final verification result:** exit 0. Unit `3 suites / 12 tests passed`; integration `10 suites / 79 tests passed` (fresh `stockflow_test` recreated and migrated as owner through DB-2, tests connected as `stockflow_runtime`); build passed.
- **Meaning of results:** `PASS` = listed test(s) passed in the final run. `DEFERRED` = intentionally not implemented in DB-2, tracked as a mandatory DB-3 exit criterion in the [deferred test backlog](../backlog-deferred-tests.md).
- **Test files:** under `apps/api/test/`. Test names are quoted exactly as they appear in source.

## Approved design decisions (items 1–9)

| # | Decision | Test file and test name(s) | Result |
|---:|---|---|---|
| 1 | Categories hierarchical | `db2-catalog-warehouse.integration-spec.ts`: `prevents product category cycles while allowing a valid hierarchy` | PASS |
| 2 | Lot/serial uniqueness per `(organizationId, productId)` | `db2-catalog-warehouse.integration-spec.ts`: `enforces lot uniqueness scope, supplier lot rules, and date order`; `enforces serial uniqueness scope and same-product lot linkage` | PASS |
| 3 | `supplierLotNumber` nullable, non-unique | `db2-catalog-warehouse.integration-spec.ts`: `enforces lot uniqueness scope, supplier lot rules, and date order` (duplicate supplier numbers accepted, null supplier number accepted) | PASS |
| 4 | `Product.categoryId` nullable | `db2-catalog-warehouse.integration-spec.ts`: fixtures throughout create products with and without categories; `creates DB-2 rows with scalar keys and reads composite relations...` reads a categorized product | PASS |
| 5 | StorageLocation parent in same warehouse + zone | `db2-catalog-warehouse.integration-spec.ts`: `rejects cross-tenant and cross-warehouse warehouse, zone, and location references` (cross-zone parent `23503`); `prevents storage location cycles and accepts every location type` | PASS |
| 6 | Tracking flags + `baseUnitId` immutable once stock evidence exists | `db2-catalog-warehouse.integration-spec.ts`: `allows product identity changes before stock evidence exists`; `makes sku immutable always and locks product identity after lot evidence`; `locks product identity after serial evidence even without lots` | PASS |
| 7 | Lots/serials runtime grants as proposed | `db2-privileges-and-stock-evidence.integration-spec.ts`: `grants exactly the reviewed table privileges on the new DB-2 tables`; `allows exactly the reviewed ProductLot metadata columns to be updated by runtime`; `denies runtime UPDATE and DELETE on ProductSerial` | PASS |
| 8 | Permission codes `products.*`, `warehouses.*` (not `catalog.*`) | `db2-catalog-warehouse.integration-spec.ts`: `seeds products and warehouses permissions and grants them to a new ORG_ADMIN role`; `db1-schema-and-integrity...`: `seeds the reviewed DB-1 permission catalog without duplicates` (now 15 codes) | PASS |
| 9 | Per-product expiry policy deferred | `db2-catalog-warehouse.integration-spec.ts`: `enforces lot uniqueness scope, supplier lot rules, and date order` (null dates and equal dates accepted; inverted dates rejected). Mandatory-expiry policy remains deferred by design; no test asserts mandatory expiry | PASS (deferral honored) |

## Amendments A–F

| Amendment | Requirement | Test file and test name(s) | Result |
|---|---|---|---|
| A | `Product.productType` enum; `minStockLevel`/`maxStockLevel Decimal(18,6)` nullable, `>= 0`, `min <= max`; `specifications` nullable `jsonb` with size limit. Decide/record `productType` immutability | `db2-catalog-warehouse.integration-spec.ts`: `enforces product stock-level bounds and specifications checks`; `allows product identity changes before stock evidence exists`; `makes sku immutable always and locks product identity after lot evidence` (productType locked after evidence). Decision recorded in [DB-2 design](../database/db-2-catalog-warehouse.md): **yes, immutable once stock evidence exists**. | PASS |
| B | `StorageLocation.locationType` enum (`STORAGE`, `RECEIVING`, `STAGING`, `DISPATCH`); quarantine stays a quantity, not a location type | `db2-catalog-warehouse.integration-spec.ts`: `prevents storage location cycles and accepts every location type` (all four values inserted). No quarantine location type exists in schema/migration | PASS |
| C | `warehouseZoneId` required; provisioning creates `DEFAULT` zone; documented and tested | `db2-catalog-warehouse.integration-spec.ts`: `creates a DEFAULT zone automatically when a warehouse is created`; `db2-privileges-and-stock-evidence.integration-spec.ts`: `creates the DEFAULT zone as runtime through the SECURITY INVOKER trigger` | PASS |
| D | `Product.sku` immutable after creation; `Warehouse.siteId` and `StorageLocation` warehouse/zone immutable once stock evidence exists (guard now if applicable, else mandatory DB-3 item) | SKU/tenant: `db2-catalog-warehouse.integration-spec.ts`: `makes sku immutable always and locks product identity after lot evidence`. Warehouse/location immutability: **DEFERRED** to DB-3 (no location stock rows exist in DB-2) — backlog `DEF-18` is a mandatory DB-3 exit criterion | PASS (SKU) / DEFERRED (location, DEF-18) |
| E | Backlog entries that are mandatory DB-3 exit criteria: extend `product_has_stock_evidence` to inventory tables; INACTIVE product/location/warehouse cannot receive stock; `ProductSerial` status lifecycle + grant change; runtime `SELECT` on trigger-read tables | [Backlog](../backlog-deferred-tests.md): `DEF-14` (evidence helper extension), `DEF-15` (INACTIVE receives no stock), `DEF-16` (serial status + grants), `DEF-17` (trigger-read SELECT grants). No DB-3 test can exist yet | DEFERRED (documented, mandatory for DB-3) |
| F | Trigger helpers run with caller's privileges (not `SECURITY DEFINER`); explain implications | `db2-privileges-and-stock-evidence.integration-spec.ts`: `makes every DB-2 helper SECURITY INVOKER and grants EXECUTE only on the stock-evidence helper`; implications documented in [DB-2 design](../database/db-2-catalog-warehouse.md) (runtime needs SELECT on trigger-read tables + INSERT on zones; never switch helpers to SECURITY DEFINER) | PASS |

## Core DB-2 acceptance coverage

| Area | Test file and test name(s) | Result |
|---|---|---|
| Fresh migrate deploy through DB-2; migration recorded | `db2-catalog-warehouse.integration-spec.ts`: `records the DB-2 migration as applied`; harness applies all 3 migrations on empty DB every run | PASS |
| Cross-tenant composite FK rejection with no partial rows (products, warehouses, zones, locations, lots, serials) | `rejects cross-tenant product category and base unit references`; `rejects cross-tenant and cross-warehouse warehouse, zone, and location references`; lot/serial tests above | PASS |
| Org-scoped uniqueness (UOM/category/SKU codes, warehouse/zone/location codes, lot/serial numbers) with cross-org/cross-product/cross-warehouse allowances | `enforces organization-scoped uniqueness for UOM codes, category codes, and product SKUs`; warehouse/location/lot/serial tests above | PASS |
| Hierarchy cycle safety (categories, locations), incl. self-parent | `prevents product category cycles...`; `prevents storage location cycles...` | PASS |
| Stock-evidence guard under concurrency | `db2-privileges-and-stock-evidence.integration-spec.ts`: `serializes a lot insert against a concurrent product identity change so exactly one outcome is consistent` (two dedicated connections, advisory-lock wait proven in `pg_locks`) | PASS |
| Deletion restrictions (`RESTRICT`, `23001`) across catalog chain; unreferenced rows deletable | `restricts deleting catalog rows that are still referenced` | PASS |
| Generated Prisma client: scalar creates + composite relation reads; cross-tenant scalar create rejected (`P2003`, zero rows) | `creates DB-2 rows with scalar keys and reads composite relations through the generated client` | PASS |
| INACTIVE statuses stored (no receive-stock semantics in DB-2) | `stores INACTIVE statuses without granting receive-stock semantics in DB-2` (receive-stock rule itself is DEF-15) | PASS |
| Runtime grants on all new tables/functions; owner trigger enforcement continues | `db2-privileges-and-stock-evidence.integration-spec.ts` (8 tests); `db1-privileges-and-audit...` updated matrix | PASS |

## Items intentionally deferred (mandatory DB-3 exit criteria)

| Item | Backlog ID | Status |
|---|---|---|
| Extend `product_has_stock_evidence` to all DB-3 inventory tables in the same migration that creates them | DEF-14 | DEFERRED — DB-3 blocked from acceptance until done |
| INACTIVE product / warehouse / storage location cannot receive stock | DEF-15 | DEFERRED — DB-3 |
| `ProductSerial` status lifecycle + reviewed runtime UPDATE grant change | DEF-16 | DEFERRED — DB-3 |
| Runtime `SELECT` on every table read by trigger helpers (SECURITY INVOKER rule) | DEF-17 | DEFERRED — every future migration |
| `Warehouse.siteId` / `StorageLocation` warehouse+zone immutable once location stock exists | DEF-18 | DEFERRED — DB-3 |
| Request-layer tenant isolation for products/warehouses APIs | DEF-08 | DEFERRED — DB-2 API phase |
