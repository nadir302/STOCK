import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  assignRole,
  createDepartment,
  createOrganization,
  createOwnerPool,
  createPlatformAdmin,
  createRole,
  createRuntimePool,
  createSite,
  createUser,
  DUMMY_ARGON2ID_HASH,
  expectDbError,
  getCatalogPermissionCodes,
  insertAuditLog,
  shortId,
} from './helpers/db.js';

const DB1_MIGRATION = '20261215193950_db1_organization_access';
const DB2_MIGRATION = '20261215230000_db2_catalog_warehouse';

const EXPECTED_PERMISSION_CODES = [
  'audit.read',
  'departments.manage',
  'departments.read',
  'inventory.adjust',
  'inventory.approve_adjustment',
  'inventory.count',
  'inventory.create_movement',
  'inventory.manage_reservations',
  'inventory.read',
  'invoices.manage',
  'invoices.read',
  'invoices.validate',
  'manufacturing.manage_bom',
  'manufacturing.manage_production',
  'manufacturing.read',
  'organization.manage_settings',
  'organization.read',
  'products.manage',
  'products.read',
  'purchasing.approve_po',
  'purchasing.cancel_po',
  'purchasing.create_po',
  'purchasing.manage_supplier',
  'purchasing.read',
  'purchasing.receive_po',
  'quality.approve',
  'quality.inspect',
  'quality.read',
  'reports.read',
  'returns.manage_customer_return',
  'returns.manage_supplier_return',
  'returns.read',
  'roles.manage',
  'roles.read',
  'sales.approve_order',
  'sales.cancel_order',
  'sales.create_order',
  'sales.manage_customer',
  'sales.read',
  'sales.ship',
  'sites.manage',
  'sites.read',
  'transportation.confirm_delivery',
  'transportation.manage_fleet',
  'transportation.manage_shipment',
  'transportation.read',
  'users.manage',
  'users.read',
  'warehouses.manage',
  'warehouses.read',
];

describe('DB-1 schema, catalog and relational integrity (integration)', () => {
  let runtime: Pool;
  let owner: Pool;

  beforeAll(() => {
    runtime = createRuntimePool();
    owner = createOwnerPool();
  });

  afterAll(async () => {
    await runtime.end();
    await owner.end();
  });

  describe('migrated schema and seeded permission catalog', () => {
    it('connects integration tests as the non-owner runtime role', async () => {
      const result = await runtime.query<{ current_user: string }>(
        'SELECT current_user',
      );
      expect(result.rows[0]?.current_user).toBe('stockflow_runtime');
    });

    it('creates all DB-1 tables alongside the Prisma migrations table', async () => {
      // DB-2 adds its eight catalog/warehouse tables to the same application
      // table set (asserted in detail by the DB-2 specs). DB-3b adds adjustment/count/discrepancy tables.
      const applicationTables = [
        'AppUser',
        'AuditLog',
        'BillOfMaterial',
        'BillOfMaterialLine',
        'Customer',
        'CustomerReturn',
        'CustomerReturnDisposition',
        'CustomerReturnLine',
        'CustomerReturnLineSerial',
        'DeliveryException',
        'DeliveryProof',
        'DeliveryShipment',
        'Department',
        'Driver',
        'ForecastPoint',
        'ForecastRun',
        'GoodsReceipt',
        'GoodsReceiptLine',
        'GoodsReceiptLineSerial',
        'IdempotencyRecord',
        'InspectionItem',
        'InventoryCount',
        'InventoryCountLine',
        'InvoiceExtraction',
        'InvoiceMatchFinding',
        'InvoiceMatchRun',
        'InvoiceRagChunk',
        'InvoiceRagDocument',
        'Organization',
        'OrganizationSettings',
        'Permission',
        'PlatformAdmin',
        'Product',
        'ProductCategory',
        'ProductCost',
        'ProductLot',
        'ProductSerial',
        'ProductionOrder',
        'ProductionOrderComponent',
        'ProductionOrderComponentSerial',
        'ProductionOrderOutputSerial',
        'PurchaseOrder',
        'PurchaseOrderLine',
        'QualityInspection',
        'Role',
        'RolePermission',
        'SalesOrder',
        'SalesOrderLine',
        'SalesOrderLineReservation',
        'SalesShipment',
        'SalesShipmentLine',
        'SalesShipmentLineSerial',
        'ShipmentEvent',
        'Site',
        'StockAdjustment',
        'StockBalance',
        'StockMovement',
        'StockMovementSerial',
        'StockReservation',
        'StockReservationEvent',
        'StorageLocation',
        'StockMovementCost',
        'Supplier',
        'SupplierInvoice',
        'SupplierInvoiceLine',
        'SupplierReturn',
        'SupplierReturnLine',
        'SupplierReturnLineSerial',
        'TransferDiscrepancy',
        'TransferOrder',
        'TransferOrderLine',
        'UnitOfMeasure',
        'UserInvitation',
        'UserRole',
        'Vehicle',
        'Warehouse',
        'WarehouseZone',
      ];

      // The owner sees the migration metadata table plus every DB-1 table.
      const ownerTables = await owner.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      expect(ownerTables.rows.map((row) => row.table_name).sort()).toEqual(
        [...applicationTables, '_prisma_migrations'].sort(),
      );

      // The runtime role sees only the application tables; the migration
      // metadata table is intentionally invisible and unreadable to it.
      const runtimeTables = await runtime.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      expect(runtimeTables.rows.map((row) => row.table_name).sort()).toEqual(
        [...applicationTables].sort(),
      );
    });

    it('records DB-0 and DB-1 migrations as applied', async () => {
      // Migration history is owner-only; the runtime role has no privilege on
      // _prisma_migrations by design.
      const result = await owner.query<{
        migration_name: string;
        finished_at: Date | null;
        rolled_back_at: Date | null;
      }>(
        `SELECT migration_name, finished_at, rolled_back_at
         FROM "_prisma_migrations"
         WHERE migration_name IN ('20261215000000_db0_baseline', $1, $2)
         ORDER BY migration_name`,
        [DB1_MIGRATION, DB2_MIGRATION],
      );

      expect(result.rows.map((row) => row.migration_name)).toEqual([
        '20261215000000_db0_baseline',
        DB1_MIGRATION,
        DB2_MIGRATION,
      ]);
      for (const row of result.rows) {
        expect(row.finished_at).not.toBeNull();
        expect(row.rolled_back_at).toBeNull();
      }
    });

    it('seeds the full reviewed permission catalog without duplicates', async () => {
      const codes = await getCatalogPermissionCodes(runtime);
      expect(codes).toEqual(EXPECTED_PERMISSION_CODES);
      expect(new Set(codes).size).toBe(codes.length);

      const invalidModules = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM "Permission"
         WHERE "module" <> split_part("code", '.', 1)`,
      );
      expect(invalidModules.rows[0]?.count).toBe('0');
    });

    it('rejects a duplicate permission code', async () => {
      await expectDbError(
        () =>
          owner.query(
            `INSERT INTO "Permission" ("code", "module", "description")
             VALUES ('audit.read', 'audit', 'duplicate')`,
          ),
        { code: '23505', constraint: 'Permission_pkey' },
      );
    });
  });

  describe('composite keys and cross-organization integrity', () => {
    let orgA: { id: string; slug: string };
    let orgB: { id: string; slug: string };
    let orgC: { id: string; slug: string };
    let siteA: { id: string };
    let siteA2: { id: string };
    let siteB: { id: string };
    let deptA: { id: string };
    let deptA2: { id: string };
    let deptB: { id: string };
    let userA: { id: string; email: string };
    let userB: { id: string; email: string };
    let userC: { id: string; email: string };
    let roleA: { id: string };
    let roleB: { id: string };
    let platformAdmin: { id: string };

    beforeAll(async () => {
      orgA = await createOrganization(runtime);
      orgB = await createOrganization(runtime);
      orgC = await createOrganization(runtime);

      siteA = await createSite(runtime, orgA.id);
      siteA2 = await createSite(runtime, orgA.id);
      siteB = await createSite(runtime, orgB.id);

      deptA = await createDepartment(runtime, {
        organizationId: orgA.id,
        siteId: siteA.id,
      });
      deptA2 = await createDepartment(runtime, {
        organizationId: orgA.id,
        siteId: siteA2.id,
      });
      deptB = await createDepartment(runtime, {
        organizationId: orgB.id,
        siteId: siteB.id,
      });

      userA = await createUser(runtime, { organizationId: orgA.id });
      userB = await createUser(runtime, { organizationId: orgB.id });
      userC = await createUser(runtime, { organizationId: orgC.id });

      roleA = await createRole(runtime, orgA.id);
      roleB = await createRole(runtime, orgB.id);
      platformAdmin = await createPlatformAdmin(runtime);
    });

    it('rejects every cross-organization UserRole combination and accepts a valid assignment', async () => {
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [orgA.id, userA.id, roleB.id],
          ),
        { code: '23503', constraint: 'UserRole_organizationId_roleId_fkey' },
      );

      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [orgA.id, userB.id, roleA.id],
          ),
        { code: '23503', constraint: 'UserRole_organizationId_userId_fkey' },
      );

      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [orgC.id, userA.id, roleB.id],
          ),
        { code: '23503' },
      );

      const invalidRows = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM "UserRole"
         WHERE "userId" = $1 OR "roleId" = $2`,
        [userA.id, roleB.id],
      );
      expect(invalidRows.rows[0]?.count).toBe('0');

      await assignRole(runtime, orgA.id, userA.id, roleA.id);
      const valid = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "UserRole"
         WHERE "organizationId" = $1 AND "userId" = $2 AND "roleId" = $3`,
        [orgA.id, userA.id, roleA.id],
      );
      expect(valid.rows[0]?.count).toBe('1');
    });

    it('rejects moving an existing UserRole to another organization', async () => {
      // Runtime has no UPDATE privilege on UserRole, so exercise the FK as owner.
      await expectDbError(
        () =>
          owner.query(
            `UPDATE "UserRole"
             SET "organizationId" = $1
             WHERE "organizationId" = $2 AND "userId" = $3 AND "roleId" = $4`,
            [orgB.id, orgA.id, userA.id, roleA.id],
          ),
        { code: '23503' },
      );

      const row = await runtime.query<{ organizationId: string }>(
        `SELECT "organizationId" FROM "UserRole"
         WHERE "userId" = $1 AND "roleId" = $2`,
        [userA.id, roleA.id],
      );
      expect(row.rows[0]?.organizationId).toBe(orgA.id);
    });

    it('rejects cross-organization RolePermission and allows the same permission in both organizations', async () => {
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
             VALUES ($1, $2, 'roles.read')`,
            [orgA.id, roleB.id],
          ),
        { code: '23503', constraint: 'RolePermission_organizationId_roleId_fkey' },
      );

      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
             VALUES ($1, $2, 'permission.that_does_not_exist')`,
            [orgA.id, roleA.id],
          ),
        { code: '23503', constraint: 'RolePermission_permissionCode_fkey' },
      );

      await runtime.query(
        `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
         VALUES ($1, $2, 'roles.read'), ($3, $4, 'roles.read')`,
        [orgA.id, roleA.id, orgB.id, roleB.id],
      );

      const grants = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "RolePermission"
         WHERE "permissionCode" = 'roles.read' AND "roleId" IN ($1, $2)`,
        [roleA.id, roleB.id],
      );
      expect(grants.rows[0]?.count).toBe('2');
    });

    it('rejects departments whose site or parent belongs to another organization or site', async () => {
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Department"
               ("organizationId", "siteId", "code", "name")
             VALUES ($1, $2, $3, 'Cross-tenant site')`,
            [orgA.id, siteB.id, `X${shortId()}`],
          ),
        { code: '23503', constraint: 'Department_organizationId_siteId_fkey' },
      );

      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Department"
               ("organizationId", "siteId", "parentDepartmentId", "code", "name")
             VALUES ($1, $2, $3, $4, 'Cross-tenant parent')`,
            [orgA.id, siteA.id, deptB.id, `X${shortId()}`],
          ),
        {
          code: '23503',
          constraint:
            'Department_organizationId_siteId_parentDepartmentId_fkey',
        },
      );

      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Department"
               ("organizationId", "siteId", "parentDepartmentId", "code", "name")
             VALUES ($1, $2, $3, $4, 'Cross-site parent')`,
            [orgA.id, siteA.id, deptA2.id, `X${shortId()}`],
          ),
        {
          code: '23503',
          constraint:
            'Department_organizationId_siteId_parentDepartmentId_fkey',
        },
      );

      const child = await createDepartment(runtime, {
        organizationId: orgA.id,
        siteId: siteA.id,
        parentDepartmentId: deptA.id,
      });
      const row = await runtime.query<{
        organizationId: string;
        siteId: string;
        parentDepartmentId: string;
      }>(
        `SELECT "organizationId", "siteId", "parentDepartmentId"
         FROM "Department" WHERE "id" = $1`,
        [child.id],
      );
      expect(row.rows[0]).toEqual({
        organizationId: orgA.id,
        siteId: siteA.id,
        parentDepartmentId: deptA.id,
      });
    });

    it('rejects self-parenting and multi-step department cycles', async () => {
      const selfId = randomUUID();
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Department"
               ("id", "organizationId", "siteId", "parentDepartmentId", "code", "name")
             VALUES ($1, $2, $3, $1, $4, 'Self parent')`,
            [selfId, orgA.id, siteA.id, `SELF_${shortId()}`],
          ),
        { code: '23514', messageIncludes: 'cycle' },
      );

      const root = await createDepartment(runtime, {
        organizationId: orgA.id,
        siteId: siteA.id,
      });
      const middle = await createDepartment(runtime, {
        organizationId: orgA.id,
        siteId: siteA.id,
        parentDepartmentId: root.id,
      });
      const leaf = await createDepartment(runtime, {
        organizationId: orgA.id,
        siteId: siteA.id,
        parentDepartmentId: middle.id,
      });

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "Department" SET "parentDepartmentId" = $1 WHERE "id" = $2',
            [leaf.id, root.id],
          ),
        { code: '23514', messageIncludes: 'cycle' },
      );

      const unchanged = await runtime.query<{
        parentDepartmentId: string | null;
      }>('SELECT "parentDepartmentId" FROM "Department" WHERE "id" = $1', [
        root.id,
      ]);
      expect(unchanged.rows[0]?.parentDepartmentId).toBeNull();
    });

    it('rejects cross-organization AuditLog user actors and invalid actor combinations', async () => {
      await expectDbError(
        () =>
          insertAuditLog(runtime, {
            organizationId: orgA.id,
            actorType: 'USER',
            actorUserId: userB.id,
            action: 'access.user.updated',
          }),
        { code: '23503', constraint: 'AuditLog_organizationId_actorUserId_fkey' },
      );

      const invalidCombinations = [
        { actorType: 'USER' as const, organizationId: orgA.id },
        {
          actorType: 'USER' as const,
          organizationId: null,
          actorUserId: userA.id,
        },
        {
          actorType: 'USER' as const,
          organizationId: orgA.id,
          actorUserId: userA.id,
          actorPlatformAdminId: platformAdmin.id,
        },
        { actorType: 'PLATFORM_ADMIN' as const },
        {
          actorType: 'PLATFORM_ADMIN' as const,
          actorUserId: userA.id,
          actorPlatformAdminId: platformAdmin.id,
        },
        {
          actorType: 'PLATFORM_ADMIN' as const,
          actorPlatformAdminId: platformAdmin.id,
          actorUserId: userA.id,
        },
        { actorType: 'SYSTEM' as const, actorUserId: userA.id },
        {
          actorType: 'SYSTEM' as const,
          actorPlatformAdminId: platformAdmin.id,
        },
      ];

      for (const combination of invalidCombinations) {
        await expectDbError(
          () => insertAuditLog(runtime, combination),
          { code: '23514', constraint: 'AuditLog_actor_consistency_check' },
        );
      }

      const userLogId = await insertAuditLog(runtime, {
        organizationId: orgA.id,
        actorType: 'USER',
        actorUserId: userA.id,
        action: 'access.user.updated',
        metadata: { targetUserId: userA.id, changedFields: ['status'] },
      });
      const platformLogId = await insertAuditLog(runtime, {
        organizationId: orgA.id,
        actorType: 'PLATFORM_ADMIN',
        actorPlatformAdminId: platformAdmin.id,
        action: 'platform.organization.suspended',
        metadata: { reasonCode: 'billing' },
      });
      const systemLogId = await insertAuditLog(runtime, {
        actorType: 'SYSTEM',
        action: 'access.cleanup.completed',
        metadata: {},
      });

      const inserted = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "AuditLog"
         WHERE "id" = ANY($1::uuid[])`,
        [[userLogId, platformLogId, systemLogId]],
      );
      expect(inserted.rows[0]?.count).toBe('3');
    });

    it('rejects invalid AuditLog metadata shape, size, forbidden keys, and blank action/target', async () => {
      const invalidMetadata: unknown[] = [
        [],
        'not-an-object',
        42,
        { note: 'x'.repeat(2100) },
        { password: 'hunter2' },
        { PasswordHash: 'secret-hash' },
        { access_token: 'token-value' },
        { apiKey: 'key-value' },
        { Cookie: 'session=abc' },
      ];

      for (const metadata of invalidMetadata) {
        await expectDbError(
          () =>
            insertAuditLog(runtime, {
              organizationId: orgA.id,
              actorType: 'USER',
              actorUserId: userA.id,
              metadata,
            }),
          { code: '23514', constraint: 'AuditLog_metadata_valid_check' },
        );
      }

      await expectDbError(
        () =>
          insertAuditLog(runtime, {
            organizationId: orgA.id,
            actorType: 'USER',
            actorUserId: userA.id,
            action: '   ',
          }),
        { code: '23514', constraint: 'AuditLog_action_not_blank_check' },
      );

      await expectDbError(
        () =>
          insertAuditLog(runtime, {
            organizationId: orgA.id,
            actorType: 'USER',
            actorUserId: userA.id,
            targetType: '',
          }),
        { code: '23514', constraint: 'AuditLog_target_type_not_blank_check' },
      );

      const validId = await insertAuditLog(runtime, {
        organizationId: orgA.id,
        actorType: 'USER',
        actorUserId: userA.id,
        metadata: {
          roleId: roleA.id,
          permissionCode: 'roles.read',
          changedFields: ['name'],
        },
      });
      expect(validId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('rejects orphan organization-scoped rows and leaves no partial data on rejected statements', async () => {
      const missingId = randomUUID();
      const orphanCode = `ORPHAN_${shortId()}`;

      // Orphan rows: every scoped foreign key fails closed with 23503.
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [orgA.id, missingId, roleA.id],
          ),
        { code: '23503', constraint: 'UserRole_organizationId_userId_fkey' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [orgA.id, userA.id, missingId],
          ),
        { code: '23503', constraint: 'UserRole_organizationId_roleId_fkey' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [missingId, userA.id, roleA.id],
          ),
        { code: '23503' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Site" ("organizationId", "code", "name", "type")
             VALUES ($1, $2, 'Orphan site', 'FACTORY')`,
            [missingId, orphanCode],
          ),
        { code: '23503', constraint: 'Site_organizationId_fkey' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Role" ("organizationId", "code", "name")
             VALUES ($1, $2, 'Orphan role')`,
            [missingId, `CUSTOM_${shortId()}`],
          ),
        { code: '23503', constraint: 'Role_organizationId_fkey' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Department"
               ("organizationId", "siteId", "parentDepartmentId", "code", "name")
             VALUES ($1, $2, $3, $4, 'Orphan parent')`,
            [orgA.id, siteA.id, missingId, orphanCode],
          ),
        {
          code: '23503',
          constraint:
            'Department_organizationId_siteId_parentDepartmentId_fkey',
        },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
             VALUES ($1, $2, 'roles.read')`,
            [orgA.id, missingId],
          ),
        { code: '23503', constraint: 'RolePermission_organizationId_roleId_fkey' },
      );
      await expectDbError(
        () =>
          insertAuditLog(runtime, {
            organizationId: orgA.id,
            actorType: 'USER',
            actorUserId: missingId,
            action: `access.orphan.${shortId().toLowerCase()}`,
          }),
        { code: '23503', constraint: 'AuditLog_organizationId_actorUserId_fkey' },
      );

      // A multi-row statement with one valid row and one cross-tenant row is
      // atomic: the rejected statement leaves zero partial rows behind.
      const partialUser = await createUser(runtime, {
        organizationId: orgA.id,
      });
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3), ($1, $4, $3)`,
            [orgA.id, partialUser.id, roleA.id, userB.id],
          ),
        { code: '23503', constraint: 'UserRole_organizationId_userId_fkey' },
      );

      const userRoleCount = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "UserRole" WHERE "userId" = $1`,
        [partialUser.id],
      );
      expect(userRoleCount.rows[0]?.count).toBe('0');
      const orphanSiteCount = await runtime.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "Site" WHERE "code" = $1',
        [orphanCode],
      );
      expect(orphanSiteCount.rows[0]?.count).toBe('0');
      const missingActorCount = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "UserRole" WHERE "userId" = $1 OR "roleId" = $1`,
        [missingId],
      );
      expect(missingActorCount.rows[0]?.count).toBe('0');
    });
  });

  describe('uniqueness, canonical values, and CHECK constraints', () => {
    it('enforces organization-scoped uniqueness for sites, departments, roles, and user emails', async () => {
      const org1 = await createOrganization(runtime);
      const org2 = await createOrganization(runtime);

      const siteCode = `PLANT_${shortId()}`;
      await createSite(runtime, org1.id, { code: siteCode });
      await expectDbError(
        () => createSite(runtime, org1.id, { code: siteCode }),
        { code: '23505', constraint: 'Site_organizationId_code_key' },
      );
      await createSite(runtime, org2.id, { code: siteCode });

      const site1b = await createSite(runtime, org1.id);
      const deptCode = `PROD_${shortId()}`;
      await createDepartment(runtime, {
        organizationId: org1.id,
        siteId: site1b.id,
        code: deptCode,
      });
      await expectDbError(
        () =>
          createDepartment(runtime, {
            organizationId: org1.id,
            siteId: site1b.id,
            code: deptCode,
          }),
        { code: '23505', constraint: 'Department_organizationId_siteId_code_key' },
      );
      // Same department code in another site of the same organization.
      const site1c = await createSite(runtime, org1.id);
      await createDepartment(runtime, {
        organizationId: org1.id,
        siteId: site1c.id,
        code: deptCode,
      });

      const roleCode = `CUSTOM_${shortId()}`;
      await createRole(runtime, org1.id, { code: roleCode });
      await expectDbError(
        () => createRole(runtime, org1.id, { code: roleCode }),
        { code: '23505', constraint: 'Role_organizationId_code_key' },
      );
      await createRole(runtime, org2.id, { code: roleCode });

      const email = `shared-${shortId().toLowerCase()}@example.test`;
      await createUser(runtime, { organizationId: org1.id, email });
      await expectDbError(
        () => createUser(runtime, { organizationId: org1.id, email }),
        { code: '23505', constraint: 'AppUser_organizationId_email_key' },
      );
      const otherOrgUser = await createUser(runtime, {
        organizationId: org2.id,
        email,
      });
      expect(otherOrgUser.email).toBe(email);

      // Same email is allowed for a separate PlatformAdmin identity.
      const platformAdmin = await createPlatformAdmin(runtime, { email });
      expect(platformAdmin.email).toBe(email);
    });

    it('rejects uppercase, untrimmed, or malformed emails and non-Argon2id password hashes', async () => {
      const org = await createOrganization(runtime);
      const uppercaseEmail = `Upper-${shortId()}@Example.test`;
      await expectDbError(
        () => createUser(runtime, { organizationId: org.id, email: uppercaseEmail }),
        { code: '23514', constraint: 'AppUser_email_canonical_check' },
      );
      await expectDbError(
        () =>
          createUser(runtime, {
            organizationId: org.id,
            email: ` space-${shortId().toLowerCase()}@example.test`,
          }),
        { code: '23514', constraint: 'AppUser_email_canonical_check' },
      );
      await expectDbError(
        () =>
          createUser(runtime, {
            organizationId: org.id,
            email: 'not-an-email',
          }),
        { code: '23514', constraint: 'AppUser_email_format_check' },
      );

      await expectDbError(
        () =>
          createUser(runtime, {
            organizationId: org.id,
            passwordHash: '$2b$10$bcrypthashnotallowed',
          }),
        { code: '23514', constraint: 'AppUser_password_hash_format_check' },
      );
      await expectDbError(
        () =>
          createUser(runtime, {
            organizationId: org.id,
            status: 'INVITED',
            passwordHash: DUMMY_ARGON2ID_HASH,
          }),
        { code: '23514', constraint: 'AppUser_invited_has_no_password_check' },
      );
      await expectDbError(
        () =>
          createUser(runtime, {
            organizationId: org.id,
            status: 'ACTIVE',
            passwordHash: null,
          }),
        { code: '23514', constraint: 'AppUser_active_requires_password_check' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "AppUser"
               ("organizationId", "email", "passwordHash", "displayName", "status", "failedLoginAttempts")
             VALUES ($1, $2, $3, 'Negative attempts', 'ACTIVE', -1)`,
            [
              org.id,
              `negative-${shortId().toLowerCase()}@example.test`,
              DUMMY_ARGON2ID_HASH,
            ],
          ),
        { code: '23514', constraint: 'AppUser_failed_login_attempts_check' },
      );

      const invited = await createUser(runtime, {
        organizationId: org.id,
        status: 'INVITED',
      });
      expect(invited.id).toBeTruthy();
      const suspended = await createUser(runtime, {
        organizationId: org.id,
        status: 'SUSPENDED',
      });
      expect(suspended.id).toBeTruthy();

      await expectDbError(
        () =>
          createPlatformAdmin(runtime, {
            passwordHash: 'plain-text-password',
          }),
        { code: '23514', constraint: 'PlatformAdmin_password_hash_format_check' },
      );
      await expectDbError(
        () =>
          createPlatformAdmin(runtime, {
            email: `PLATFORM-${shortId()}@Example.test`,
          }),
        { code: '23514', constraint: 'PlatformAdmin_email_canonical_check' },
      );

      const email = `platform-${shortId().toLowerCase()}@example.test`;
      await createPlatformAdmin(runtime, { email });
      await expectDbError(
        () => createPlatformAdmin(runtime, { email }),
        { code: '23505', constraint: 'PlatformAdmin_email_key' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "PlatformAdmin"
               ("email", "passwordHash", "displayName", "failedLoginAttempts")
             VALUES ($1, $2, 'Negative attempts', -1)`,
            [`negative-${shortId().toLowerCase()}@example.test`, DUMMY_ARGON2ID_HASH],
          ),
        { code: '23514', constraint: 'PlatformAdmin_failed_login_attempts_check' },
      );
    });

    it('enforces canonical slug, code, name, and permission format checks', async () => {
      const org = await createOrganization(runtime);

      for (const slug of ['Upper-Slug', '-leading', 'trailing-', 'has space', '']) {
        await expectDbError(
          () => createOrganization(runtime, { slug }),
          { code: '23514', constraint: 'Organization_slug_canonical_check' },
        );
      }
      await expectDbError(
        () => createOrganization(runtime, { name: '   ' }),
        { code: '23514', constraint: 'Organization_name_not_blank_check' },
      );

      await expectDbError(
        () => createSite(runtime, org.id, { code: 'lowercase' }),
        { code: '23514', constraint: 'Site_code_canonical_check' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Site" ("organizationId", "code", "name", "type")
             VALUES ($1, $2, '   ', 'FACTORY')`,
            [org.id, `BLANK_${shortId()}`],
          ),
        { code: '23514', constraint: 'Site_name_not_blank_check' },
      );
      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "Site" ("organizationId", "code", "name", "type")
             VALUES ($1, $2, 'Bad type', 'WAREHOUSE')`,
            [org.id, `BADTYPE_${shortId()}`],
          ),
        { code: '22P02' },
      );

      const site = await createSite(runtime, org.id, {
        type: 'DISTRIBUTION_CENTER',
      });
      await createSite(runtime, org.id, { type: 'SALES_BRANCH' });
      await expectDbError(
        () => createDepartment(runtime, {
          organizationId: org.id,
          siteId: site.id,
          code: 'lowercase',
        }),
        { code: '23514', constraint: 'Department_code_canonical_check' },
      );

      await expectDbError(
        () => createRole(runtime, org.id, { code: 'lowercase' }),
        { code: '23514', constraint: 'Role_code_canonical_check' },
      );
      await expectDbError(
        () =>
          createRole(runtime, org.id, {
            code: 'ORG_ADMIN',
            isSystemRole: false,
          }),
        { code: '23514', constraint: 'Role_org_admin_is_system_check' },
      );

      await expectDbError(
        () =>
          owner.query(
            `INSERT INTO "Permission" ("code", "module", "description")
             VALUES ('Invalid Code', 'invalid', 'bad code')`,
          ),
        { code: '23514', constraint: 'Permission_code_format_check' },
      );
      await expectDbError(
        () =>
          owner.query(
            `INSERT INTO "Permission" ("code", "module", "description")
             VALUES ('custom.read', 'wrong', 'module mismatch')`,
          ),
        { code: '23514', constraint: 'Permission_module_matches_code_check' },
      );
      await expectDbError(
        () =>
          owner.query(
            `INSERT INTO "Permission" ("code", "module", "description")
             VALUES ('custom.read', 'custom', '   ')`,
          ),
        { code: '23514', constraint: 'Permission_description_not_blank_check' },
      );
    });

    it('enforces currency code, locale, and timezone settings checks', async () => {
      const org = await createOrganization(runtime);

      for (const currencyCode of ['usd', 'US', 'US1', 'U1D']) {
        await expectDbError(
          () =>
            runtime.query(
              'UPDATE "OrganizationSettings" SET "currencyCode" = $1 WHERE "organizationId" = $2',
              [currencyCode, org.id],
            ),
          { code: '23514' },
        );
      }

      await runtime.query(
        'UPDATE "OrganizationSettings" SET "currencyCode" = $1 WHERE "organizationId" = $2',
        ['EUR', org.id],
      );

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "OrganizationSettings" SET "locale" = $1 WHERE "organizationId" = $2',
            ['de', org.id],
          ),
        { code: '23514', constraint: 'OrganizationSettings_locale_check' },
      );

      for (const locale of ['en', 'fr', 'ar']) {
        await runtime.query(
          'UPDATE "OrganizationSettings" SET "locale" = $1 WHERE "organizationId" = $2',
          [locale, org.id],
        );
      }

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "OrganizationSettings" SET "timezone" = $1 WHERE "organizationId" = $2',
            ['   ', org.id],
          ),
        { code: '23514', constraint: 'OrganizationSettings_timezone_not_blank_check' },
      );

      const settings = await runtime.query<{
        currencyCode: string;
        locale: string;
      }>(
        'SELECT "currencyCode", "locale" FROM "OrganizationSettings" WHERE "organizationId" = $1',
        [org.id],
      );
      expect(settings.rows[0]).toEqual({ currencyCode: 'EUR', locale: 'ar' });
    });
  });

  describe('deletion rules and status invariants', () => {
    it('restricts deleting referenced organizations and cascades settings for an otherwise empty organization', async () => {
      const orgWithSite = await createOrganization(runtime);
      await createSite(runtime, orgWithSite.id);
      await expectDbError(
        () =>
          owner.query('DELETE FROM "Organization" WHERE "id" = $1', [
            orgWithSite.id,
          ]),
        { code: '23001', constraint: 'Site_organizationId_fkey' },
      );

      const orgWithUser = await createOrganization(runtime);
      await createUser(runtime, { organizationId: orgWithUser.id });
      await expectDbError(
        () =>
          owner.query('DELETE FROM "Organization" WHERE "id" = $1', [
            orgWithUser.id,
          ]),
        { code: '23001', constraint: 'AppUser_organizationId_fkey' },
      );

      const orgWithRole = await createOrganization(runtime);
      await createRole(runtime, orgWithRole.id);
      await expectDbError(
        () =>
          owner.query('DELETE FROM "Organization" WHERE "id" = $1', [
            orgWithRole.id,
          ]),
        { code: '23001', constraint: 'Role_organizationId_fkey' },
      );

      const orgWithAudit = await createOrganization(runtime);
      // SYSTEM actor has no AppUser row, so only the AuditLog -> Organization
      // foreign key can block deleting this organization.
      await insertAuditLog(runtime, {
        organizationId: orgWithAudit.id,
        actorType: 'SYSTEM',
      });
      await expectDbError(
        () =>
          owner.query('DELETE FROM "Organization" WHERE "id" = $1', [
            orgWithAudit.id,
          ]),
        { code: '23001', constraint: 'AuditLog_organizationId_fkey' },
      );

      const orgWithSettingsOnly = await createOrganization(runtime);
      await owner.query('DELETE FROM "Organization" WHERE "id" = $1', [
        orgWithSettingsOnly.id,
      ]);

      const remainingOrg = await runtime.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "Organization" WHERE "id" = $1',
        [orgWithSettingsOnly.id],
      );
      const remainingSettings = await runtime.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "OrganizationSettings" WHERE "organizationId" = $1',
        [orgWithSettingsOnly.id],
      );
      expect(remainingOrg.rows[0]?.count).toBe('0');
      expect(remainingSettings.rows[0]?.count).toBe('0');
    });

    it('restricts deleting sites with departments and departments with children', async () => {
      const org = await createOrganization(runtime);
      const site = await createSite(runtime, org.id);
      const parent = await createDepartment(runtime, {
        organizationId: org.id,
        siteId: site.id,
      });
      const child = await createDepartment(runtime, {
        organizationId: org.id,
        siteId: site.id,
        parentDepartmentId: parent.id,
      });

      await expectDbError(
        () =>
          runtime.query('DELETE FROM "Site" WHERE "id" = $1', [site.id]),
        { code: '23001', constraint: 'Department_organizationId_siteId_fkey' },
      );

      await expectDbError(
        () =>
          runtime.query('DELETE FROM "Department" WHERE "id" = $1', [
            parent.id,
          ]),
        {
          code: '23001',
          constraint:
            'Department_organizationId_siteId_parentDepartmentId_fkey',
        },
      );

      await runtime.query('DELETE FROM "Department" WHERE "id" = $1', [
        child.id,
      ]);
      await runtime.query('DELETE FROM "Department" WHERE "id" = $1', [
        parent.id,
      ]);
      await runtime.query('DELETE FROM "Site" WHERE "id" = $1', [site.id]);
    });

    it('restricts deleting assigned roles and cascades grants of an unassigned custom role', async () => {
      const org = await createOrganization(runtime);
      const user = await createUser(runtime, { organizationId: org.id });
      const assignedRole = await createRole(runtime, org.id);
      await assignRole(runtime, org.id, user.id, assignedRole.id);

      await expectDbError(
        () =>
          runtime.query('DELETE FROM "Role" WHERE "id" = $1', [
            assignedRole.id,
          ]),
        { code: '23001', constraint: 'UserRole_organizationId_roleId_fkey' },
      );

      const unassignedRole = await createRole(runtime, org.id);
      await runtime.query(
        `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
         VALUES ($1, $2, 'audit.read'), ($1, $2, 'roles.read')`,
        [org.id, unassignedRole.id],
      );
      await runtime.query('DELETE FROM "Role" WHERE "id" = $1', [
        unassignedRole.id,
      ]);

      const remainingGrants = await runtime.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "RolePermission" WHERE "roleId" = $1',
        [unassignedRole.id],
      );
      expect(remainingGrants.rows[0]?.count).toBe('0');
    });

    it('restricts deleting permissions and audit-referenced actors', async () => {
      const org = await createOrganization(runtime);
      const role = await createRole(runtime, org.id);
      const user = await createUser(runtime, { organizationId: org.id });
      const platformAdmin = await createPlatformAdmin(runtime);

      await runtime.query(
        `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
         VALUES ($1, $2, 'audit.read')`,
        [org.id, role.id],
      );
      await expectDbError(
        () =>
          owner.query('DELETE FROM "Permission" WHERE "code" = $1', [
            'audit.read',
          ]),
        { code: '23001', constraint: 'RolePermission_permissionCode_fkey' },
      );

      await insertAuditLog(runtime, {
        organizationId: org.id,
        actorType: 'USER',
        actorUserId: user.id,
      });
      await insertAuditLog(runtime, {
        organizationId: org.id,
        actorType: 'PLATFORM_ADMIN',
        actorPlatformAdminId: platformAdmin.id,
      });

      await expectDbError(
        () => owner.query('DELETE FROM "AppUser" WHERE "id" = $1', [user.id]),
        { code: '23001', constraint: 'AuditLog_organizationId_actorUserId_fkey' },
      );
      await expectDbError(
        () =>
          owner.query('DELETE FROM "PlatformAdmin" WHERE "id" = $1', [
            platformAdmin.id,
          ]),
        { code: '23001', constraint: 'AuditLog_actorPlatformAdminId_fkey' },
      );

      // A deactivated user stays in the database as historical identity.
      await runtime.query(
        'UPDATE "AppUser" SET "status" = $1 WHERE "id" = $2',
        ['DEACTIVATED', user.id],
      );
      const deactivated = await runtime.query<{ status: string }>(
        'SELECT "status" FROM "AppUser" WHERE "id" = $1',
        [user.id],
      );
      expect(deactivated.rows[0]?.status).toBe('DEACTIVATED');
    });
  });

  describe('platform admin separation at the database level', () => {
    it('cannot assign a tenant role to a PlatformAdmin identity', async () => {
      const org = await createOrganization(runtime);
      const role = await createRole(runtime, org.id);
      const platformAdmin = await createPlatformAdmin(runtime);

      await expectDbError(
        () =>
          runtime.query(
            `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
             VALUES ($1, $2, $3)`,
            [org.id, platformAdmin.id, role.id],
          ),
        { code: '23503', constraint: 'UserRole_organizationId_userId_fkey' },
      );
    });

    it('keeps platform permissions out of the tenant Permission catalog', async () => {
      const result = await runtime.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM "Permission"
         WHERE "code" ILIKE 'platform.%' OR "code" ILIKE '%super%'`,
      );
      expect(result.rows[0]?.count).toBe('0');
    });

    it('records platform admin audit events with the separate platform actor reference', async () => {
      const org = await createOrganization(runtime);
      const platformAdmin = await createPlatformAdmin(runtime);

      const logId = await insertAuditLog(runtime, {
        organizationId: org.id,
        actorType: 'PLATFORM_ADMIN',
        actorPlatformAdminId: platformAdmin.id,
        action: 'platform.organization.created',
        targetType: 'Organization',
        targetId: org.id,
      });

      const row = await runtime.query<{
        actorPlatformAdminId: string | null;
        actorUserId: string | null;
        organizationId: string | null;
      }>(
        `SELECT "actorPlatformAdminId", "actorUserId", "organizationId"
         FROM "AuditLog" WHERE "id" = $1`,
        [logId],
      );
      expect(row.rows[0]).toEqual({
        actorPlatformAdminId: platformAdmin.id,
        actorUserId: null,
        organizationId: org.id,
      });
    });
  });
});
