# Deployment Notes

These notes cover database deployment and migration rules for StockFlow 360. Never commit or print `.env`; passwords and connection URLs are environment-specific secrets.

## Database roles

| Role | Purpose | Credentials / URL |
|---|---|---|
| Owner / migration role (`stockflow` locally) | Owns schema objects, applies migrations, bootstraps the runtime role, runs owner-only maintenance and security-definer trigger logic. Superuser only in local Docker Compose. | `DEV_MIGRATION_DATABASE_URL` (Prisma CLI), plus `TEST_MIGRATION_DATABASE_URL` for tests |
| Runtime role (`stockflow_runtime`) | Non-owner login used by the API and integration tests. Has only the reviewed database, schema, table, sequence and function privileges granted by migrations. | `DATABASE_URL` (API), plus `TEST_DATABASE_URL` for tests; password from `RUNTIME_DB_PASSWORD` during bootstrap |

`stockflow_runtime` is created/altered by the bootstrap script; its password is never logged.

## Fresh deployment order

**The runtime role must exist before migrations run.** DB-1 migration SQL explicitly revokes and grants privileges on `stockflow_runtime`; applying migrations before bootstrapping the role fails with a role-does-not-exist error. Run in this order:

1. Provision PostgreSQL and the owner/migration role/database. Set `DEV_MIGRATION_DATABASE_URL` and a distinct `RUNTIME_DB_PASSWORD` (at least 12 characters) in the environment or local `.env`.
2. Install dependencies and generate the Prisma client:

   ```powershell
   pnpm install --frozen-lockfile
   pnpm prisma:generate
   ```

3. Bootstrap/update the runtime role as the owner/migration role:

   ```powershell
   pnpm db:bootstrap-roles
   ```

   This creates or alters `stockflow_runtime` with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, revokes all database privileges, grants `CONNECT` on the application database, and leaves table/schema/function grants to migrations.
4. Apply migrations as the owner/migration role:

   ```powershell
   pnpm db:migrate
   pnpm db:status
   ```

   `db:migrate` runs `prisma migrate deploy` against `DEV_MIGRATION_DATABASE_URL`. It must not use the runtime role.
5. Start the API with `DATABASE_URL` using `stockflow_runtime`. The runtime role must not own tables and must not be able to read `_prisma_migrations`.

If a previous migration was attempted before the runtime role existed, fix the cause by running `pnpm db:bootstrap-roles` and then re-running `pnpm db:migrate`; do not paper over missing grants with ad hoc production SQL, because fresh environments and tests apply only migration SQL.

### Test database

`pnpm test:integration` never invokes `db:bootstrap-roles` and never uses `DEV_MIGRATION_DATABASE_URL` for migrations. `scripts/prepare-test-db.mjs` verifies `stockflow_runtime` exists, recreates the isolated database named by `TEST_MIGRATION_DATABASE_URL` (must end in `_test`) from `template0` owned by the owner/migration role, grants `CONNECT` to `stockflow_runtime`, generates the Prisma client, and applies all migrations as owner with the Prisma CLI child environment forced to `DEV_MIGRATION_DATABASE_URL=TEST_MIGRATION_DATABASE_URL`. `TEST_MIGRATION_DATABASE_URL` and `TEST_DATABASE_URL` must point at that test database's owner and runtime roles respectively. If the runtime role is absent, test database preparation fails with an explicit instruction to run `db:bootstrap-roles` separately.

## Rule for every future migration

**Every migration that creates, alters or drops an object must `GRANT`/`REVOKE` explicitly for `stockflow_runtime` in the migration SQL.** Do not rely on default privileges or manual post-deploy grants.

- New tables are owned by the owner/migration role and have no runtime privileges until granted. Grant only the reviewed minimum (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) per table; never `ALL PRIVILEGES`, `TRUNCATE`, or `CREATE` on schema `public`.
- Retained identity/account tables (`Organization`, `OrganizationSettings`, `AppUser`, `PlatformAdmin`) intentionally have no runtime `DELETE`. `Permission` is runtime read-only. `AuditLog` is runtime `SELECT, INSERT` only. `_prisma_migrations` must remain owner-only.
- New identity/serial columns create sequences that runtime cannot use by default. Add explicit `GRANT USAGE, SELECT ON SEQUENCE ... TO stockflow_runtime` only where runtime inserts require it.
- New functions/procedures: PostgreSQL grants `EXECUTE` to `PUBLIC` by default. Explicitly `REVOKE ALL ... FROM PUBLIC` and grant `EXECUTE` to `stockflow_runtime` only for functions the runtime legitimately calls (for example CHECK helper functions). Trigger functions run in the invoking statement context and must follow the security/search_path conventions used by DB-1.
- **SECURITY INVOKER rule (DB-2, backlog DEF-17):** trigger/helper functions must stay `SECURITY INVOKER` (never `SECURITY DEFINER` to dodge grants). Because invoker SQL runs with the caller's privileges, runtime needs `SELECT` on **every table read by a trigger helper** (and `INSERT` on tables a trigger writes to, e.g. `WarehouseZone` for the DEFAULT-zone trigger), granted explicitly in the same migration. Grant `EXECUTE` to runtime only on helper functions that invoker triggers call directly (DB-2: `product_has_stock_evidence`); trigger functions themselves need no runtime `EXECUTE`. Column-level grants (e.g. DB-2 `ProductLot` metadata `UPDATE`) must be asserted with `has_column_privilege` + real statements - `has_table_privilege` reports no table-level `UPDATE` for column-only grants.
- **DB-3a SECURITY DEFINER posting functions:** DB-3a ledger mutations are performed only by reviewed `SECURITY DEFINER` functions with pinned `search_path`. Runtime must have `EXECUTE` only on the approved public DB-3a functions (`post_stock_movement`, `post_production`, `reverse_stock_movement`, `reverse_transfer_group`, `create_stock_reservation`, `consume_stock_reservation`, `release_stock_reservation`, `expire_stock_reservations`, `stock_reservation_invariant_violations`, `reconcile_stock_balances`) plus `product_has_stock_evidence`; internal helpers/trigger functions must not be executable by runtime/PUBLIC. Runtime must have no direct DML on `StockBalance`, `StockMovement`, `StockMovementSerial`, `StockReservation`, `StockReservationEvent`, or `IdempotencyRecord`. Any new DB-3 function must follow the same explicit REVOKE/GRANT pattern and be covered by privilege tests.
- New schema-level objects (views, materialized views, types, domains, enum additions) need their own explicit grants where runtime uses them.
- Permission catalog additions are inserted by migration SQL; the DB-1 `ORG_ADMIN` synchronization triggers grant new catalog permissions to every existing `ORG_ADMIN` role automatically. Do not manually insert `RolePermission` rows per tenant in migrations.
- Prisma does not generate grants or custom SQL objects. Review the generated migration, then append reviewed `REVOKE`/`GRANT` and custom SQL (checks, triggers, functions) in the same migration. Never edit an already-applied migration; add a new reviewed migration.
- **Generate migrations with the migrate-diff workflow below, not `prisma migrate dev`.**

### Generating a migration (migrate-diff workflow)

`prisma migrate dev` cannot be used in this repository: it replays all migrations on a shadow database, and the DB-1 migration (`20261215193950_db1_organization_access`) revokes/grants privileges on `_prisma_migrations` before Prisma creates that table in the shadow database, so replay fails with `P3006`/`P3018` (SQLSTATE `42P01`, `relation "_prisma_migrations" does not exist`). This is a known, documented constraint — not a reason to edit the applied DB-1 migration.

If an explicit development-only `prisma migrate dev` run is required, use `node apps/api/scripts/migrate-dev.mjs --confirm-dev` (or `pnpm --filter @stockflow/api db:migrate:dev --confirm-dev`). The runner requires `--confirm-dev`, prints the target database name, refuses runtime-role or `*_test` targets, and must never be used by tests or automated verification.

Instead, generate the delta with `prisma migrate diff`, which is read-only against the development datasource:

```powershell
# 1. Edit apps/api/prisma/schema.prisma, then validate:
pnpm prisma:validate

# 2. Preview the generated SQL without creating files:
pnpm db:generate-migration <snake_case_name> --dry-run

# 3. Create the migration file (UTC timestamp prefix, refuses to overwrite):
pnpm db:generate-migration <snake_case_name>
#    -> apps/api/prisma/migrations/<timestamp>_<name>/migration.sql
```

`apps/api/scripts/generate-migration.mjs` wraps `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` (datasource = `DEV_MIGRATION_DATABASE_URL`, i.e. the dev DB migrated to the last applied migration). It never applies anything. After generation:

1. **Review every generated statement.** The development datasource must already be at the previous migration (`pnpm db:migrate` first), otherwise the diff includes unrelated drift.
2. **Append reviewed custom SQL** in a marked section (functions, CHECKs, triggers, partial indexes, views, seeds, explicit `GRANT`/`REVOKE` for runtime as required above). Partial indexes, views, and generated columns exist only in custom SQL — Prisma does not model them, so future diffs will propose dropping them. **Revert those drops when reviewing future generated diffs.**
3. Apply with `prisma migrate deploy` (`pnpm db:migrate`) and prove the full chain on a fresh database via `pnpm test:integration` (which recreates `stockflow_test` from `template0` and applies every migration as owner).
- Update privilege/append-only integration tests (for example `EXPECTED_RUNTIME_PRIVILEGES` and denial checks) for every new table or changed grant in the same change.
- Validate each migration on a fresh test database (via `pnpm test:integration`, which applies the complete migration chain from empty) and verify `pnpm verify` before deployment.


## DB-3b inventory adjustments / counts / transfer discrepancies

- Migration: `apps/api/prisma/migrations/20261216134318_db3b_adjustments_counts_discrepancies/migration.sql` (additive; extends DB-3a). Apply via `pnpm db:migrate` as owner after a fresh backup.
- New tables (runtime SELECT only, no runtime DML): `StockAdjustment`, `InventoryCount`, `InventoryCountLine`, `TransferDiscrepancy`.
- Public runtime EXECUTE (REVOKE ALL FROM PUBLIC): `create/approve/post_stock_adjustment`, `submit/reject_stock_adjustment`, `create/add_inventory_count_line/record/submit/approve/post_inventory_count`, `create/decide/cancel/resolve_transfer_discrepancy`.
- Internal (no runtime EXECUTE): `inventory_assert_org_active`, `inventory_transfer_residue_for_group`, `enforce_approval_separation`, count/adjustment/discrepancy guard triggers, replaced internal `inventory_apply_movement`.
- Security model unchanged: SECURITY DEFINER functions pinned to `search_path = pg_catalog, public`; actor/org/permission checks inside definer functions; idempotency + audit required.
- Invariants: D25 prevents adjustments below reserved/quarantined (after lock, before UPDATE); count variance uses `counted - (snapshot + effects in (snapshotAt,countedAt])` and post-posting invariant `balance = counted + effects after countedAt` excluding own adjustments; discrepancy resolution uses transfer residue (RETURN/WRITE_OFF), A5 destination rules, serial transitions preserved.


## DB-4 purchasing/inbound (additive)

- Migration: `20261216165634_db4_purchasing_inbound` (additive). Fresh-chain proof required on `stockflow_test` before dev; dev migration via `pnpm db:migrate` (owner), never `prisma migrate dev`.
- New definer surface (PUBLIC revoked, EXECUTE to `stockflow_runtime` only): `create/update_supplier`, `create/add_line/submit/approve/reject/cancel_purchase_order`, `create/record_line/submit/post/reverse_goods_receipt`. Internal helpers/guards have no runtime EXECUTE.
- Runtime table DML remains denied on all DB-4 tables (SELECT only). DB-3 posting boundary unchanged.
- PO advisory lock class `po` (ordinal 9 in global ordering, after DB-3 `cnt` 8). `reverse_goods_receipt` takes PO lock then balance locks and reverses per-line via `inventory_reverse_movement_core`.
- D6/D16: receipt post/reverse use `operation='post_goods_receipt'/'reverse_goods_receipt'` + stable `legNo`; namespace barrier vs `post_movement`/`reverse_movement`.
- D18: `GoodsReceipt`/line immutable once POSTED/REVERSED (trigger guard `receipt_immutable`); only POSTED->REVERSED transition inside `reverse_goods_receipt`.
- D5/DEF-24: `submit_goods_receipt` is audit-only (no status transition); receipt statuses `{DRAFT,POSTED,REVERSED}`.
- Reconciliation: `reconcile_stock_balances(NULL)` must return zero drift after migration.


## DB-5a sales outbound (additive)

- Migration: `20261216195031_db5a_sales_outbound` (additive). Fresh-chain proof on `stockflow_test` before dev; dev migration via `pnpm db:migrate` (owner), never `prisma migrate dev`.
- New tables (runtime SELECT only, no runtime DML): `Customer`, `SalesOrder`, `SalesOrderLine`, `SalesOrderLineReservation`, `SalesShipment`, `SalesShipmentLine`, `SalesShipmentLineSerial`.
- New public definer surface (PUBLIC revoked, EXECUTE to `stockflow_runtime` only): `create/update_customer`, `create/submit/approve/reject/cancel_sales_order`, `create_sales_shipment`, `record_shipment_line`, `submit/post/reverse_sales_shipment`. Internal helpers/guards (`sales_lock_so`, `sales_recompute_order_status`, `sales_link_reservation`, four guard triggers) have no runtime EXECUTE.
- SO advisory lock class `so` (ordinal 10, after `po` 9): `so:<org>:<soId>` via `pg_advisory_xact_lock(hashtext('so'), ...)`; SO lifecycle takes the SO lock, shipment post/reverse takes SO lock then DB-3 balance locks.
- D5/D6/D7: `StockReservation` reuse with `businessReferenceType='SALES_ORDER'`, `businessReferenceId=salesOrderId`; `SalesOrderLineReservation` 1:1; shipment lines carry nullable `reservationId`; reserved lines consume via DB-3 `consume_stock_reservation` (partial allowed); cancel requires no posted shipment and no ACTIVE reservation (explicit `release_stock_reservation` first); reversal never unconsumes (DB-3 D21 mirror).
- D6/D16: `post_sales_shipment`/`reverse_sales_shipment` use `operation='post_sales_shipment'/'reverse_sales_shipment'` + stable `legNo` for directly posted lines; namespace barrier vs `post_movement`/`reverse_movement`.
- D8/D22: over-shipment guard `so_over_shipment` (tolerance default 0 per line); shipment source `ON_HAND` only (QUARANTINED rejected; QUARANTINE_RELEASE first).
- D18: `SalesShipment`/line immutable once POSTED/REVERSED (`shipment_immutable`); only POSTED->REVERSED inside `reverse_sales_shipment`.
- D19/D20/D21/D22 notes for DB-5b: see the design proposal revision 1.2 and the DB-5b section below.
- Reconciliation: `reconcile_stock_balances(NULL)` must return zero drift after migration.


## DB-5b returns (additive)

- Migration: `20261217120638_db5b_returns` (additive). Fresh-chain proof on `stockflow_test` before dev; dev migration via `pnpm db:migrate` (owner), never `prisma migrate dev`.
- New tables (runtime SELECT only, no runtime DML): `CustomerReturn`, `CustomerReturnLine`, `CustomerReturnLineSerial`, `SupplierReturn`, `SupplierReturnLine`, `SupplierReturnLineSerial`.
- Schema additions: 2 enums (`CustomerReturnStatus`, `SupplierReturnStatus`), `PurchaseOrderLine.returnedQuantity DECIMAL(18,6) NOT NULL DEFAULT 0` (+ non-negative CHECK), shape/quantity/state CHECKs, partial unique indexes `CustomerReturnLine_movementId_uq` and `SupplierReturnLine_movementId_uq`.
- New public definer surface (PUBLIC revoked, EXECUTE to `stockflow_runtime` only): `create/record_line/submit/post/reverse_customer_return`, `create/record_line/submit/post/reverse_supplier_return`. Internal guards (`returns_guard_customer_return(_line)`, `returns_guard_supplier_return(_line)`) have no runtime EXECUTE.
- D15: 3 permissions seeded (`returns.read`, `returns.manage_customer_return`, `returns.manage_supplier_return`), inserted into existing `ORG_ADMIN` roles and auto-granted to future `ORG_ADMIN` roles (catalog 33 -> 36).
- D14: customer return posting/reversal takes `so` lock class ordinal 10 then DB-3 class-4 balance locks; supplier return posting/reversal takes `po` lock class ordinal 9 then balance locks.
- D11/D21: `post_supplier_return` maintains `PurchaseOrderLine.returnedQuantity` and leaves PO status unchanged; `reverse_supplier_return` clamps with `GREATEST(0, ...)`. DB-4 `reverse_goods_receipt` can leave `returnedQuantity > receivedQuantity`; further returns are blocked until reconciled.
- D9: customer return net guard is computed dynamically from POSTED `CustomerReturnLine` rows on the referenced shipment line (`return_exceeds_shipped`); no shipment-line/SO-line returned projection column.
- D12/D18: return headers/lines immutable once POSTED/REVERSED (`return_immutable`); only POSTED->REVERSED inside reverse functions; terminal after REVERSED (no reversal-of-reversal).
- D16: 10 return operations added to `IdempotencyRecord_operation_check`; replay/mismatch/namespace barrier unchanged.
- D18: 8 audit actions (`returns.{customer,supplier}_return.{created,submitted,posted,reversed}`) + 4 allow-listed metadata keys (`customerReturnId`, `customerReturnLineId`, `supplierReturnId`, `supplierReturnLineId`); DB/TS parity required.
- D5/DEF-24 pattern: `submit_*_return` is audit-only (no status transition); return statuses `{DRAFT,POSTED,REVERSED}`.
- Verification: fresh `stockflow_test` chain 8 migrations, 21 integration suites / 170 tests green, `pnpm verify` green, `reconcile_stock_balances(NULL)` zero drift.

## DB-6 manufacturing (additive)

- Migration: `20261217125139_db6_manufacturing` (additive). Fresh-chain proof on `stockflow_test` before dev; dev migration via `pnpm db:migrate` (owner), never `prisma migrate dev`.
- New tables (runtime SELECT only, no runtime DML): `BillOfMaterial`, `BillOfMaterialLine`, `ProductionOrder`, `ProductionOrderComponent`, `ProductionOrderComponentSerial`, `ProductionOrderOutputSerial`.
- New public definer surface (PUBLIC revoked, EXECUTE to `stockflow_runtime` only): `create/add_line/activate/archive_bill_of_material`, `create_production_order`, `record_production_component`, `post_production_order`, `reverse_production_order`. Internal `manufacturing_lock_mo` and all manufacturing guard triggers have no runtime EXECUTE.
- Posting boundary preserved: `post_production_order` creates output lot/serial rows as needed inside the transaction, then calls DB-3 `post_production`; reversal acquires class-4 balance locks and calls DB-3 `inventory_reverse_movement_core` (output leg first, then components). No direct stock-balance/movement DML outside DB-3-owned paths.
- Dual permission: posting/reversal require both `manufacturing.manage_production` and `inventory.create_movement` (DB-3 boundary).
- Locking: `mo` advisory lock (`manufacturing_lock_mo`) before posting/reversal; DB-3 internal lock classes remain unchanged.
- Audit/idempotency: additive manufacturing operations added to `IdempotencyRecord_operation_check`; DB `inventory_audit_allowed_keys()` and TS `AUDIT_METADATA_ALLOWED_KEYS` extended in lockstep (parity test).
- Reconciliation: `reconcile_stock_balances(NULL)` must return zero drift after migration.
