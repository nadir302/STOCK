import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Pool, PoolClient, DatabaseError } from 'pg';

const { Pool: PgPool } = pg;

export type DbClient = Pool | PoolClient;
export const RUNTIME_ROLE = 'stockflow_runtime';

export const DUMMY_ARGON2ID_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$c29tZWhhc2hzb21laGFzaHNvbWVoYXNo';

function databaseUrl(raw: string | undefined, variableName: string): string {
  if (!raw?.trim()) {
    throw new Error(`${variableName} is required for integration tests`);
  }
  const url = new URL(raw);
  url.searchParams.delete('schema');
  return url.toString();
}

export function runtimeConnectionString(): string {
  return databaseUrl(
    process.env.TEST_DATABASE_URL,
    'TEST_DATABASE_URL',
  );
}

export function createRuntimePool(): Pool {
  return new PgPool({
    connectionString: runtimeConnectionString(),
    max: 8,
  });
}

export function createOwnerPool(): Pool {
  return new PgPool({
    connectionString: databaseUrl(
      process.env.TEST_MIGRATION_DATABASE_URL,
      'TEST_MIGRATION_DATABASE_URL',
    ),
    max: 8,
  });
}

export function shortId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
}

export function uniqueSlug(prefix: string): string {
  return `${prefix}-${shortId().toLowerCase()}`;
}

export async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The original error is more useful than a rollback failure.
    }
    throw error;
  } finally {
    client.release();
  }
}

export interface OrganizationFixture {
  id: string;
  slug: string;
}

export async function createOrganization(
  db: DbClient,
  options: {
    slug?: string;
    name?: string;
    status?: 'ACTIVE' | 'SUSPENDED';
    withSettings?: boolean;
  } = {},
): Promise<OrganizationFixture> {
  const slug = options.slug ?? uniqueSlug('org');
  const result = await db.query<OrganizationFixture>(
    `INSERT INTO "Organization" ("name", "slug", "status")
     VALUES ($1, $2, $3)
     RETURNING "id", "slug"`,
    [options.name ?? `Organization ${slug}`, slug, options.status ?? 'ACTIVE'],
  );
  const organization = result.rows[0];
  if (!organization) {
    throw new Error('Organization insert returned no row');
  }
  if (options.withSettings !== false) {
    await db.query(
      'INSERT INTO "OrganizationSettings" ("organizationId") VALUES ($1)',
      [organization.id],
    );
  }
  return organization;
}

export async function createSite(
  db: DbClient,
  organizationId: string,
  options: {
    code?: string;
    name?: string;
    type?: 'FACTORY' | 'DISTRIBUTION_CENTER' | 'SALES_BRANCH';
    status?: 'ACTIVE' | 'INACTIVE';
  } = {},
): Promise<{ id: string; code: string }> {
  const code = options.code ?? `S${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "Site" ("organizationId", "code", "name", "type", "status")
     VALUES ($1, $2, $3, $4, $5)
     RETURNING "id", "code"`,
    [
      organizationId,
      code,
      options.name ?? `Site ${code}`,
      options.type ?? 'FACTORY',
      options.status ?? 'ACTIVE',
    ],
  );
  const site = result.rows[0];
  if (!site) {
    throw new Error('Site insert returned no row');
  }
  return site;
}

export async function createDepartment(
  db: DbClient,
  input: {
    organizationId: string;
    siteId: string;
    parentDepartmentId?: string | null;
    code?: string;
    name?: string;
    status?: 'ACTIVE' | 'INACTIVE';
  },
): Promise<{ id: string; code: string }> {
  const code = input.code ?? `D${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "Department"
       ("organizationId", "siteId", "parentDepartmentId", "code", "name", "status")
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING "id", "code"`,
    [
      input.organizationId,
      input.siteId,
      input.parentDepartmentId ?? null,
      code,
      input.name ?? `Department ${code}`,
      input.status ?? 'ACTIVE',
    ],
  );
  const department = result.rows[0];
  if (!department) {
    throw new Error('Department insert returned no row');
  }
  return department;
}

export async function createUser(
  db: DbClient,
  input: {
    organizationId: string;
    email?: string;
    passwordHash?: string | null;
    status?: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
    displayName?: string;
  },
): Promise<{ id: string; email: string }> {
  const email =
    input.email ?? `user-${shortId().toLowerCase()}@example.test`;
  const status = input.status ?? 'ACTIVE';
  const passwordHash =
    input.passwordHash !== undefined
      ? input.passwordHash
      : status === 'INVITED'
        ? null
        : DUMMY_ARGON2ID_HASH;
  const result = await db.query<{ id: string; email: string }>(
    `INSERT INTO "AppUser"
       ("organizationId", "email", "passwordHash", "displayName", "status")
     VALUES ($1, $2, $3, $4, $5)
     RETURNING "id", "email"`,
    [
      input.organizationId,
      email,
      passwordHash,
      input.displayName ?? `User ${email}`,
      status,
    ],
  );
  const user = result.rows[0];
  if (!user) {
    throw new Error('AppUser insert returned no row');
  }
  return user;
}

export async function createRole(
  db: DbClient,
  organizationId: string,
  options: {
    code?: string;
    name?: string;
    description?: string | null;
    isSystemRole?: boolean;
  } = {},
): Promise<{ id: string; code: string }> {
  const code = options.code ?? `CUSTOM_${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "Role"
       ("organizationId", "code", "name", "description", "isSystemRole")
     VALUES ($1, $2, $3, $4, $5)
     RETURNING "id", "code"`,
    [
      organizationId,
      code,
      options.name ?? `Role ${code}`,
      options.description ?? null,
      options.isSystemRole ?? false,
    ],
  );
  const role = result.rows[0];
  if (!role) {
    throw new Error('Role insert returned no row');
  }
  return role;
}

export async function assignRole(
  db: DbClient,
  organizationId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO "UserRole" ("organizationId", "userId", "roleId")
     VALUES ($1, $2, $3)`,
    [organizationId, userId, roleId],
  );
}

export async function createPlatformAdmin(
  db: DbClient,
  options: {
    email?: string;
    passwordHash?: string;
    displayName?: string;
    status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  } = {},
): Promise<{ id: string; email: string }> {
  const email =
    options.email ?? `platform-${shortId().toLowerCase()}@example.test`;
  const result = await db.query<{ id: string; email: string }>(
    `INSERT INTO "PlatformAdmin"
       ("email", "passwordHash", "displayName", "status")
     VALUES ($1, $2, $3, $4)
     RETURNING "id", "email"`,
    [
      email,
      options.passwordHash ?? DUMMY_ARGON2ID_HASH,
      options.displayName ?? `Platform ${email}`,
      options.status ?? 'ACTIVE',
    ],
  );
  const admin = result.rows[0];
  if (!admin) {
    throw new Error('PlatformAdmin insert returned no row');
  }
  return admin;
}

export async function insertAuditLog(
  db: DbClient,
  input: {
    organizationId?: string | null;
    actorType: 'USER' | 'PLATFORM_ADMIN' | 'SYSTEM';
    actorUserId?: string | null;
    actorPlatformAdminId?: string | null;
    action?: string;
    targetType?: string;
    targetId?: string | null;
    outcome?: 'SUCCESS' | 'FAILURE' | 'DENIED';
    metadata?: unknown;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO "AuditLog"
       ("organizationId", "actorType", "actorUserId", "actorPlatformAdminId",
        "action", "targetType", "targetId", "outcome", "metadata")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     RETURNING "id"`,
    [
      input.organizationId ?? null,
      input.actorType,
      input.actorUserId ?? null,
      input.actorPlatformAdminId ?? null,
      input.action ?? 'access.test.event',
      input.targetType ?? 'test',
      input.targetId ?? 'target-1',
      input.outcome ?? 'SUCCESS',
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('AuditLog insert returned no row');
  }
  return row.id;
}

export async function createUnitOfMeasure(
  db: DbClient,
  organizationId: string,
  options: { code?: string; name?: string } = {},
): Promise<{ id: string; code: string }> {
  const code = options.code ?? `U${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "UnitOfMeasure" ("organizationId", "code", "name")
     VALUES ($1, $2, $3)
     RETURNING "id", "code"`,
    [organizationId, code, options.name ?? `Unit ${code}`],
  );
  const unit = result.rows[0];
  if (!unit) throw new Error('UnitOfMeasure insert returned no row');
  return unit;
}

export async function createProductCategory(
  db: DbClient,
  input: {
    organizationId: string;
    parentCategoryId?: string | null;
    code?: string;
    name?: string;
  },
): Promise<{ id: string; code: string }> {
  const code = input.code ?? `C${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "ProductCategory"
       ("organizationId", "parentCategoryId", "code", "name")
     VALUES ($1, $2, $3, $4)
     RETURNING "id", "code"`,
    [
      input.organizationId,
      input.parentCategoryId ?? null,
      code,
      input.name ?? `Category ${code}`,
    ],
  );
  const category = result.rows[0];
  if (!category) throw new Error('ProductCategory insert returned no row');
  return category;
}

export async function createProduct(
  db: DbClient,
  input: {
    organizationId: string;
    baseUnitId: string;
    categoryId?: string | null;
    sku?: string;
    name?: string;
    description?: string | null;
    productType?:
      | 'RAW_MATERIAL'
      | 'SEMI_FINISHED'
      | 'FINISHED_GOOD'
      | 'PACKAGING'
      | 'SPARE_PART'
      | 'CONSUMABLE';
    trackLots?: boolean;
    trackSerials?: boolean;
    minStockLevel?: string | null;
    maxStockLevel?: string | null;
    specifications?: unknown;
    status?: 'ACTIVE' | 'INACTIVE';
  },
): Promise<{ id: string; sku: string }> {
  const sku = input.sku ?? `SKU-${shortId()}`;
  const result = await db.query<{ id: string; sku: string }>(
    `INSERT INTO "Product"
       ("organizationId", "sku", "name", "description", "productType",
        "categoryId", "baseUnitId", "trackLots", "trackSerials",
        "minStockLevel", "maxStockLevel", "specifications", "status")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
     RETURNING "id", "sku"`,
    [
      input.organizationId,
      sku,
      input.name ?? `Product ${sku}`,
      input.description ?? null,
      input.productType ?? 'FINISHED_GOOD',
      input.categoryId ?? null,
      input.baseUnitId,
      input.trackLots ?? false,
      input.trackSerials ?? false,
      input.minStockLevel ?? null,
      input.maxStockLevel ?? null,
      input.specifications === undefined
        ? null
        : JSON.stringify(input.specifications),
      input.status ?? 'ACTIVE',
    ],
  );
  const product = result.rows[0];
  if (!product) throw new Error('Product insert returned no row');
  return product;
}

export async function createWarehouse(
  db: DbClient,
  input: {
    organizationId: string;
    siteId: string;
    code?: string;
    name?: string;
    status?: 'ACTIVE' | 'INACTIVE';
  },
): Promise<{ id: string; code: string }> {
  const code = input.code ?? `WH${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "Warehouse" ("organizationId", "siteId", "code", "name", "status")
     VALUES ($1, $2, $3, $4, $5)
     RETURNING "id", "code"`,
    [
      input.organizationId,
      input.siteId,
      code,
      input.name ?? `Warehouse ${code}`,
      input.status ?? 'ACTIVE',
    ],
  );
  const warehouse = result.rows[0];
  if (!warehouse) throw new Error('Warehouse insert returned no row');
  return warehouse;
}

export async function getWarehouseZoneByCode(
  db: DbClient,
  organizationId: string,
  warehouseId: string,
  code: string,
): Promise<{ id: string; code: string; warehouseId: string }> {
  const result = await db.query<{
    id: string;
    code: string;
    warehouseId: string;
  }>(
    `SELECT "id", "code", "warehouseId" FROM "WarehouseZone"
     WHERE "organizationId" = $1 AND "warehouseId" = $2 AND "code" = $3`,
    [organizationId, warehouseId, code],
  );
  const zone = result.rows[0];
  if (!zone) throw new Error(`WarehouseZone ${code} not found`);
  return zone;
}

export async function createWarehouseZone(
  db: DbClient,
  input: {
    organizationId: string;
    warehouseId: string;
    code?: string;
    name?: string;
  },
): Promise<{ id: string; code: string }> {
  const code = input.code ?? `Z${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "WarehouseZone" ("organizationId", "warehouseId", "code", "name")
     VALUES ($1, $2, $3, $4)
     RETURNING "id", "code"`,
    [
      input.organizationId,
      input.warehouseId,
      code,
      input.name ?? `Zone ${code}`,
    ],
  );
  const zone = result.rows[0];
  if (!zone) throw new Error('WarehouseZone insert returned no row');
  return zone;
}

export async function createStorageLocation(
  db: DbClient,
  input: {
    organizationId: string;
    warehouseId: string;
    warehouseZoneId: string;
    parentLocationId?: string | null;
    code?: string;
    name?: string;
    locationType?: 'STORAGE' | 'RECEIVING' | 'STAGING' | 'DISPATCH';
    status?: 'ACTIVE' | 'INACTIVE';
  },
): Promise<{ id: string; code: string }> {
  const code = input.code ?? `L${shortId()}`;
  const result = await db.query<{ id: string; code: string }>(
    `INSERT INTO "StorageLocation"
       ("organizationId", "warehouseId", "warehouseZoneId", "parentLocationId",
        "code", "name", "locationType", "status")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING "id", "code"`,
    [
      input.organizationId,
      input.warehouseId,
      input.warehouseZoneId,
      input.parentLocationId ?? null,
      code,
      input.name ?? `Location ${code}`,
      input.locationType ?? 'STORAGE',
      input.status ?? 'ACTIVE',
    ],
  );
  const location = result.rows[0];
  if (!location) throw new Error('StorageLocation insert returned no row');
  return location;
}

export async function createProductLot(
  db: DbClient,
  input: {
    organizationId: string;
    productId: string;
    lotNumber?: string;
    supplierLotNumber?: string | null;
    manufacturedAt?: string | null;
    expiresAt?: string | null;
  },
): Promise<{ id: string; lotNumber: string }> {
  const lotNumber = input.lotNumber ?? `LOT-${shortId()}`;
  const result = await db.query<{ id: string; lotNumber: string }>(
    `INSERT INTO "ProductLot"
       ("organizationId", "productId", "lotNumber", "supplierLotNumber",
        "manufacturedAt", "expiresAt")
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING "id", "lotNumber"`,
    [
      input.organizationId,
      input.productId,
      lotNumber,
      input.supplierLotNumber ?? null,
      input.manufacturedAt ?? null,
      input.expiresAt ?? null,
    ],
  );
  const lot = result.rows[0];
  if (!lot) throw new Error('ProductLot insert returned no row');
  return lot;
}

export async function createProductSerial(
  db: DbClient,
  input: {
    organizationId: string;
    productId: string;
    lotId?: string | null;
    serialNumber?: string;
  },
): Promise<{ id: string; serialNumber: string }> {
  const serialNumber = input.serialNumber ?? `SN-${shortId()}`;
  const result = await db.query<{ id: string; serialNumber: string }>(
    `INSERT INTO "ProductSerial"
       ("organizationId", "productId", "lotId", "serialNumber")
     VALUES ($1, $2, $3, $4)
     RETURNING "id", "serialNumber"`,
    [
      input.organizationId,
      input.productId,
      input.lotId ?? null,
      serialNumber,
    ],
  );
  const serial = result.rows[0];
  if (!serial) throw new Error('ProductSerial insert returned no row');
  return serial;
}

export async function getCatalogPermissionCodes(db: DbClient): Promise<string[]> {
  const result = await db.query<{ code: string }>(
    'SELECT "code" FROM "Permission" ORDER BY "code" ASC',
  );
  return result.rows.map((row) => row.code);
}

export async function getRolePermissionCodes(
  db: DbClient,
  organizationId: string,
  roleId: string,
): Promise<string[]> {
  const result = await db.query<{ permissionCode: string }>(
    `SELECT "permissionCode"
     FROM "RolePermission"
     WHERE "organizationId" = $1 AND "roleId" = $2
     ORDER BY "permissionCode" ASC`,
    [organizationId, roleId],
  );
  return result.rows.map((row) => row.permissionCode);
}

export interface DbErrorExpectation {
  code?: string;
  constraint?: string;
  messageIncludes?: string | string[];
}

export async function expectDbError(
  action: () => Promise<unknown>,
  expected: DbErrorExpectation = {},
): Promise<DatabaseError> {
  try {
    await action();
  } catch (error) {
    const dbError = error as DatabaseError;
    if (expected.code && dbError.code !== expected.code) {
      throw new Error(
        `Expected SQLSTATE ${expected.code}, received ${dbError.code}: ${dbError.message}`,
      );
    }
    if (expected.constraint && dbError.constraint !== expected.constraint) {
      throw new Error(
        `Expected constraint ${expected.constraint}, received ${dbError.constraint}: ${dbError.message}`,
      );
    }
    const fragments = Array.isArray(expected.messageIncludes)
      ? expected.messageIncludes
      : expected.messageIncludes
        ? [expected.messageIncludes]
        : [];
    for (const fragment of fragments) {
      if (!dbError.message.includes(fragment)) {
        throw new Error(
          `Expected error message to include "${fragment}", received: ${dbError.message}`,
        );
      }
    }
    return dbError;
  }
  throw new Error('Expected the database operation to fail, but it succeeded');
}
