import type { Pool } from 'pg';
import {
  createOrganization,
  createOwnerPool,
  createRuntimePool,
  createUser,
  expectDbError,
  insertAuditLog,
} from './helpers/db.js';

const DB_TABLES = [
  'Permission',
  'Organization',
  'OrganizationSettings',
  'AppUser',
  'PlatformAdmin',
  'Site',
  'Department',
  'Role',
  'UserRole',
  'RolePermission',
  'AuditLog',
  'UnitOfMeasure',
  'ProductCategory',
  'Product',
  'Warehouse',
  'WarehouseZone',
  'StorageLocation',
  'ProductLot',
  'ProductSerial',
  'StockBalance',
  'StockMovement',
  'StockMovementSerial',
  'StockReservation',
  'StockReservationEvent',
  'IdempotencyRecord',
  '_prisma_migrations',
] as const;

type Privilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE';

const EXPECTED_RUNTIME_PRIVILEGES: Record<
  (typeof DB_TABLES)[number],
  Privilege[]
> = {
  Permission: ['SELECT'],
  Organization: ['SELECT', 'INSERT', 'UPDATE'],
  OrganizationSettings: ['SELECT', 'INSERT', 'UPDATE'],
  AppUser: ['SELECT', 'INSERT', 'UPDATE'],
  PlatformAdmin: ['SELECT', 'INSERT', 'UPDATE'],
  Site: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  Department: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  Role: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  UserRole: ['SELECT', 'INSERT', 'DELETE'],
  RolePermission: ['SELECT', 'INSERT', 'DELETE'],
  AuditLog: ['SELECT', 'INSERT'],
  UnitOfMeasure: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  ProductCategory: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  Product: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  Warehouse: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  WarehouseZone: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  StorageLocation: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  // ProductLot UPDATE is column-level only (metadata columns);
  // has_table_privilege reports no table-level UPDATE. Exact column grants
  // are asserted in the DB-2 privileges spec.
  ProductLot: ['SELECT', 'INSERT'],
  ProductSerial: ['SELECT', 'INSERT'],
  StockBalance: ['SELECT'],
  StockMovement: ['SELECT'],
  StockMovementSerial: ['SELECT'],
  StockReservation: ['SELECT'],
  StockReservationEvent: ['SELECT'],
  IdempotencyRecord: ['SELECT'],
  _prisma_migrations: [],
};

describe('DB-1 runtime role privileges and append-only audit log (integration)', () => {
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

  it('uses a separate non-owner runtime login role', async () => {
    const attributes = await runtime.query<{
      rolname: string;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolreplication: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
    }>(
      `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole,
              rolreplication, rolbypassrls, rolcanlogin
       FROM pg_roles
       WHERE rolname = current_user`,
    );
    expect(attributes.rows[0]).toEqual({
      rolname: 'stockflow_runtime',
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
      rolcanlogin: true,
    });

    const tableOwnership = await owner.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM pg_tables
       WHERE schemaname = 'public' AND tableowner = 'stockflow_runtime'`,
    );
    expect(tableOwnership.rows[0]?.count).toBe('0');

    const schema = await runtime.query<{
      can_create: boolean;
      can_use: boolean;
    }>(
      `SELECT
         has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
         has_schema_privilege(current_user, 'public', 'USAGE') AS can_use`,
    );
    expect(schema.rows[0]).toEqual({ can_create: false, can_use: true });
  });

  it('grants exactly the reviewed table privileges to the runtime role', async () => {
    for (const table of DB_TABLES) {
      const result = await runtime.query<
        Record<Privilege, boolean> & { tableName: string }
      >(
        `SELECT
           $1::text AS "tableName",
           has_table_privilege(current_user, format('public.%I', $1::text), 'SELECT') AS "SELECT",
           has_table_privilege(current_user, format('public.%I', $1::text), 'INSERT') AS "INSERT",
           has_table_privilege(current_user, format('public.%I', $1::text), 'UPDATE') AS "UPDATE",
           has_table_privilege(current_user, format('public.%I', $1::text), 'DELETE') AS "DELETE",
           has_table_privilege(current_user, format('public.%I', $1::text), 'TRUNCATE') AS "TRUNCATE"`,
        [table],
      );
      const row = result.rows[0];
      expect(row).toBeDefined();
      if (!row) continue;
      const actual = (
        ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] as const
      ).filter((privilege) => row[privilege]);
      expect({ table, privileges: actual }).toEqual({
        table,
        privileges: EXPECTED_RUNTIME_PRIVILEGES[table],
      });
    }
  });

  it('denies runtime writes on read-only/forbidden tables and schema changes', async () => {
    const org = await createOrganization(runtime);
    const user = await createUser(runtime, { organizationId: org.id });

    const deniedStatements: Array<[string, unknown[]]> = [
      ['UPDATE "Permission" SET "description" = \'x\' WHERE "code" = \'audit.read\'', []],
      ['DELETE FROM "Permission" WHERE "code" = \'audit.read\'', []],
      ['INSERT INTO "Permission" ("code", "module", "description") VALUES (\'x.read\', \'x\', \'x\')', []],
      ['DELETE FROM "Organization" WHERE "id" = $1', [org.id]],
      ['DELETE FROM "OrganizationSettings" WHERE "organizationId" = $1', [org.id]],
      ['DELETE FROM "AppUser" WHERE "id" = $1', [user.id]],
      ['DELETE FROM "PlatformAdmin" WHERE "id" = $1', [org.id]],
      ['UPDATE "UserRole" SET "assignedAt" = CURRENT_TIMESTAMP', []],
      ['UPDATE "RolePermission" SET "grantedAt" = CURRENT_TIMESTAMP', []],
      ['SELECT * FROM "_prisma_migrations"', []],
      ['CREATE TABLE public.runtime_privilege_probe ("id" integer)', []],
      ['TRUNCATE "Organization" CASCADE', []],
    ];

    for (const [sql, params] of deniedStatements) {
      await expectDbError(() => runtime.query(sql, params), {
        code: '42501',
      });
    }
  });

  it('enforces append-only via runtime privileges and via owner triggers', async () => {
    const org = await createOrganization(runtime);
    const user = await createUser(runtime, { organizationId: org.id });
    const logId = await insertAuditLog(runtime, {
      organizationId: org.id,
      actorType: 'USER',
      actorUserId: user.id,
      action: 'access.role.granted',
      metadata: { permissionCode: 'roles.read' },
    });

    // Runtime role: no UPDATE/DELETE/TRUNCATE privilege on AuditLog.
    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "AuditLog" SET "metadata" = '{}'::jsonb WHERE "id" = $1`,
          [logId],
        ),
      { code: '42501' },
    );
    await expectDbError(
      () => runtime.query('DELETE FROM "AuditLog" WHERE "id" = $1', [logId]),
      { code: '42501' },
    );
    await expectDbError(() => runtime.query('TRUNCATE "AuditLog"'), {
      code: '42501',
    });

    // Table owner: row and statement triggers still block mutation.
    await expectDbError(
      () =>
        owner.query(
          `UPDATE "AuditLog" SET "metadata" = '{}'::jsonb WHERE "id" = $1`,
          [logId],
        ),
      { code: '55000', messageIncludes: 'append-only' },
    );
    await expectDbError(
      () => owner.query('DELETE FROM "AuditLog" WHERE "id" = $1', [logId]),
      { code: '55000', messageIncludes: 'append-only' },
    );
    await expectDbError(() => owner.query('TRUNCATE "AuditLog"'), {
      code: '55000',
      messageIncludes: 'append-only',
    });

    const existing = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "AuditLog" WHERE "id" = $1',
      [logId],
    );
    expect(existing.rows[0]?.count).toBe('1');

    // Appends continue to work after every rejected mutation attempt.
    const secondLogId = await insertAuditLog(runtime, {
      organizationId: org.id,
      actorType: 'USER',
      actorUserId: user.id,
      action: 'access.role.revoked',
      metadata: { permissionCode: 'roles.read' },
    });
    expect(secondLogId).not.toBe(logId);
  });
});
