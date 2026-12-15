import pg, { type Pool } from 'pg';
import {
  createOrganization,
  createOwnerPool,
  createProduct,
  createProductLot,
  createProductSerial,
  createRuntimePool,
  createSite,
  createStorageLocation,
  createUnitOfMeasure,
  createWarehouse,
  expectDbError,
  getWarehouseZoneByCode,
  runtimeConnectionString,
  shortId,
} from './helpers/db.js';

const { Client: DedicatedClient } = pg;

const NEW_FUNCTIONS = [
  'product_has_stock_evidence',
  'lock_product_for_stock_evidence',
  'protect_product_stock_identity',
  'prevent_product_category_cycle',
  'prevent_storage_location_cycle',
  'create_default_warehouse_zone',
] as const;

async function connectDedicatedSession(): Promise<{
  client: InstanceType<typeof DedicatedClient>;
  pid: number;
}> {
  const client = new DedicatedClient({
    connectionString: runtimeConnectionString(),
  });
  await client.connect();
  const result = await client.query<{ pid: number }>(
    'SELECT pg_backend_pid() AS pid',
  );
  const pid = result.rows[0]?.pid;
  if (!pid) throw new Error('Dedicated connection returned no backend PID');
  return { client, pid };
}

async function waitForBlockedAdvisoryLock(
  observer: Pool,
  pid: number,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const locks = await observer.query(
      `SELECT 1 FROM pg_locks
       WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`,
      [pid],
    );
    if (locks.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Backend ${pid} was not blocked on an advisory lock`);
}

/**
 * DB-2 runtime privilege, SECURITY INVOKER, and stock-evidence concurrency
 * tests. All write assertions run as stockflow_runtime against real
 * PostgreSQL; the owner pool is used only to observe locks/ACL metadata and
 * to prove trigger guards also apply to the owner.
 */
describe('DB-2 runtime privileges and stock-evidence locking (integration)', () => {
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

  async function setupProductWithLot(): Promise<{
    org: { id: string };
    unit: { id: string };
    product: { id: string; sku: string };
    lot: { id: string; lotNumber: string };
  }> {
    const org = await createOrganization(runtime);
    const unit = await createUnitOfMeasure(runtime, org.id);
    const product = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      trackLots: true,
      trackSerials: true,
    });
    const lot = await createProductLot(runtime, {
      organizationId: org.id,
      productId: product.id,
    });
    return { org, unit, product, lot };
  }

  it('grants exactly the reviewed table privileges on the new DB-2 tables', async () => {
    const expected: Record<string, string[]> = {
      UnitOfMeasure: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      ProductCategory: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      Product: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      Warehouse: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      WarehouseZone: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      StorageLocation: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      // Table-level UPDATE is false: only metadata columns are updatable.
      ProductLot: ['SELECT', 'INSERT'],
      ProductSerial: ['SELECT', 'INSERT'],
    };

    for (const [table, privileges] of Object.entries(expected)) {
      const result = await runtime.query<Record<string, boolean>>(
        `SELECT
           has_table_privilege(current_user, format('public.%I', $1::text), 'SELECT') AS "SELECT",
           has_table_privilege(current_user, format('public.%I', $1::text), 'INSERT') AS "INSERT",
           has_table_privilege(current_user, format('public.%I', $1::text), 'UPDATE') AS "UPDATE",
           has_table_privilege(current_user, format('public.%I', $1::text), 'DELETE') AS "DELETE",
           has_table_privilege(current_user, format('public.%I', $1::text), 'TRUNCATE') AS "TRUNCATE"`,
        [table],
      );
      const actual = (
        ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] as const
      ).filter((privilege) => result.rows[0]?.[privilege]);
      expect({ table, privileges: actual }).toEqual({ table, privileges });
    }
  });

  it('allows exactly the reviewed ProductLot metadata columns to be updated by runtime', async () => {
    const { lot } = await setupProductWithLot();

    const allowedColumns = [
      'supplierLotNumber',
      'manufacturedAt',
      'expiresAt',
      'updatedAt',
    ];
    const deniedColumns = [
      'id',
      'organizationId',
      'productId',
      'lotNumber',
      'createdAt',
    ];
    for (const column of allowedColumns) {
      const result = await runtime.query<{ allowed: boolean }>(
        `SELECT has_column_privilege(current_user, 'public."ProductLot"', $1, 'UPDATE') AS allowed`,
        [column],
      );
      expect({ column, allowed: result.rows[0]?.allowed }).toEqual({
        column,
        allowed: true,
      });
    }
    for (const column of deniedColumns) {
      const result = await runtime.query<{ allowed: boolean }>(
        `SELECT has_column_privilege(current_user, 'public."ProductLot"', $1, 'UPDATE') AS allowed`,
        [column],
      );
      expect({ column, allowed: result.rows[0]?.allowed }).toEqual({
        column,
        allowed: false,
      });
    }

    // Metadata update succeeds and persists.
    await runtime.query(
      `UPDATE "ProductLot"
       SET "supplierLotNumber" = $1, "expiresAt" = '2028-01-01'
       WHERE "id" = $2`,
      [`SUP-${shortId()}`, lot.id],
    );
    const stored = await runtime.query<{ expiresAt: string }>(
      `SELECT "expiresAt"::text AS "expiresAt" FROM "ProductLot" WHERE "id" = $1`,
      [lot.id],
    );
    expect(stored.rows[0]?.expiresAt).toBe('2028-01-01');

    // Identity-column updates and deletes are denied for runtime.
    await expectDbError(
      () =>
        runtime.query(`UPDATE "ProductLot" SET "lotNumber" = $1 WHERE "id" = $2`, [
          `NEW-${shortId()}`,
          lot.id,
        ]),
      { code: '42501' },
    );
    await expectDbError(
      () =>
        runtime.query(`UPDATE "ProductLot" SET "productId" = "productId" WHERE "id" = $1`, [
          lot.id,
        ]),
      { code: '42501' },
    );
    await expectDbError(
      () => runtime.query('DELETE FROM "ProductLot" WHERE "id" = $1', [lot.id]),
      { code: '42501' },
    );
    await expectDbError(() => runtime.query('TRUNCATE "ProductLot"'), {
      code: '42501',
    });
  });

  it('denies runtime UPDATE and DELETE on ProductSerial', async () => {
    const { org, product } = await setupProductWithLot();
    const serial = await createProductSerial(runtime, {
      organizationId: org.id,
      productId: product.id,
    });

    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "ProductSerial" SET "serialNumber" = $1 WHERE "id" = $2`,
          [`NEW-${shortId()}`, serial.id],
        ),
      { code: '42501' },
    );
    await expectDbError(
      () =>
        runtime.query('DELETE FROM "ProductSerial" WHERE "id" = $1', [
          serial.id,
        ]),
      { code: '42501' },
    );
    await expectDbError(() => runtime.query('TRUNCATE "ProductSerial"'), {
      code: '42501',
    });

    const stored = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "ProductSerial" WHERE "id" = $1',
      [serial.id],
    );
    expect(stored.rows[0]?.count).toBe('1');
  });

  it('makes every DB-2 helper SECURITY INVOKER and grants EXECUTE only on the stock-evidence helper', async () => {
    const functions = await owner.query<{
      proname: string;
      prosecdef: boolean;
      proacl: string | null;
    }>(
      `SELECT proname, prosecdef, COALESCE(array_to_string(proacl, ','), '') AS proacl
       FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname = ANY($1::text[])
       ORDER BY proname`,
      [[...NEW_FUNCTIONS]],
    );
    expect(functions.rows.map((row) => row.proname).sort()).toEqual(
      [...NEW_FUNCTIONS].sort(),
    );
    for (const row of functions.rows) {
      // SECURITY INVOKER: helpers run with the caller's privileges.
      expect(row.prosecdef).toBe(false);
      // PUBLIC EXECUTE was revoked in the migration. A PUBLIC ACL entry has
      // an empty grantee, so it starts with '='; the owner's own entry is
      // 'stockflow=X/stockflow'.
      const aclEntries = (row.proacl ?? '')
        .split(',')
        .filter((entry) => entry.length > 0);
      expect(aclEntries.every((entry) => !entry.startsWith('='))).toBe(true);
      if (row.proname === 'product_has_stock_evidence') {
        expect(row.proacl ?? '').toContain('stockflow_runtime=X/');
      } else {
        expect(row.proacl ?? '').not.toContain('stockflow_runtime=X/');
      }
    }

    const helperPrivilege = await runtime.query<{ allowed: boolean }>(
      `SELECT has_function_privilege(
         current_user,
         'public."product_has_stock_evidence"(uuid, uuid)',
         'EXECUTE'
       ) AS allowed`,
    );
    expect(helperPrivilege.rows[0]?.allowed).toBe(true);

    const triggerPrivilege = await runtime.query<{ allowed: boolean }>(
      `SELECT has_function_privilege(
         current_user,
         'public."protect_product_stock_identity"()',
         'EXECUTE'
       ) AS allowed`,
    );
    expect(triggerPrivilege.rows[0]?.allowed).toBe(false);

    // Runtime cannot invoke a trigger function directly.
    await expectDbError(
      () => runtime.query('SELECT public."protect_product_stock_identity"()'),
      { code: '42501' },
    );
  });

  it('lets runtime execute the SECURITY INVOKER stock-evidence helper correctly', async () => {
    const { org, product } = await setupProductWithLot();
    const otherProductOrg = await createOrganization(runtime);
    const otherUnit = await createUnitOfMeasure(runtime, otherProductOrg.id);
    const freshProduct = await createProduct(runtime, {
      organizationId: otherProductOrg.id,
      baseUnitId: otherUnit.id,
    });

    const withLot = await runtime.query<{ has_evidence: boolean }>(
      `SELECT public."product_has_stock_evidence"($1::uuid, $2::uuid) AS has_evidence`,
      [org.id, product.id],
    );
    expect(withLot.rows[0]?.has_evidence).toBe(true);

    const without = await runtime.query<{ has_evidence: boolean }>(
      `SELECT public."product_has_stock_evidence"($1::uuid, $2::uuid) AS has_evidence`,
      [otherProductOrg.id, freshProduct.id],
    );
    expect(without.rows[0]?.has_evidence).toBe(false);
  });

  it('still enforces the product stock-identity guard for the owner role', async () => {
    const { org, unit, product } = await setupProductWithLot();
    const unit2 = await createUnitOfMeasure(runtime, org.id);

    await expectDbError(
      () =>
        owner.query(`UPDATE "Product" SET "baseUnitId" = $1 WHERE "id" = $2`, [
          unit2.id,
          product.id,
        ]),
      {
        code: '23514',
        constraint: 'product_stock_evidence_locked',
        messageIncludes: 'stock evidence',
      },
    );
    expect(unit.id).toBeTruthy();
  });

  it('creates the DEFAULT zone as runtime through the SECURITY INVOKER trigger', async () => {
    const org = await createOrganization(runtime);
    const site = await createSite(runtime, org.id);
    const warehouse = await createWarehouse(runtime, {
      organizationId: org.id,
      siteId: site.id,
    });
    const zone = await getWarehouseZoneByCode(
      runtime,
      org.id,
      warehouse.id,
      'DEFAULT',
    );
    const location = await createStorageLocation(runtime, {
      organizationId: org.id,
      warehouseId: warehouse.id,
      warehouseZoneId: zone.id,
      code: `INVOKER-${shortId()}`,
    });
    expect(location.id).toBeTruthy();
  });

  it('serializes a lot insert against a concurrent product identity change so exactly one outcome is consistent', async () => {
    const org = await createOrganization(runtime);
    const unit = await createUnitOfMeasure(runtime, org.id);
    const unit2 = await createUnitOfMeasure(runtime, org.id);
    const product = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      trackLots: false,
    });

    const lotSession = await connectDedicatedSession();
    const productSession = await connectDedicatedSession();
    expect(lotSession.pid).not.toBe(productSession.pid);

    try {
      await lotSession.client.query('BEGIN');
      await productSession.client.query('BEGIN');

      // Transaction B inserts the first lot: it takes the per-product
      // advisory lock but stays uncommitted.
      const lotPromise = lotSession.client.query(
        `INSERT INTO "ProductLot" ("organizationId", "productId", "lotNumber")
         VALUES ($1, $2, $3)`,
        [org.id, product.id, `RACE-${shortId()}`],
      );
      await lotPromise;

      // Transaction A now tries to change trackLots. It must block on the
      // same product advisory lock while B is uncommitted.
      const productPromise = productSession.client
        .query(
          `UPDATE "Product" SET "trackLots" = true, "baseUnitId" = $1 WHERE "id" = $2`,
          [unit2.id, product.id],
        )
        .then(
          () => ({ status: 'fulfilled' as const }),
          (error: unknown) => ({
            status: 'rejected' as const,
            error: error as { code?: string; message?: string },
          }),
        );

      await waitForBlockedAdvisoryLock(owner, productSession.pid);

      // Committing the lot first makes stock evidence visible to A once it
      // acquires the lock, so the identity change must be rejected.
      await lotSession.client.query('COMMIT');

      const outcome = await productPromise;
      expect(outcome.status).toBe('rejected');
      if (outcome.status === 'rejected') {
        expect(outcome.error.code).toBe('23514');
        expect(outcome.error.message).toContain('stock evidence');
      }
      await productSession.client.query('ROLLBACK').catch(() => undefined);
    } finally {
      await lotSession.client.end().catch(() => undefined);
      await productSession.client.end().catch(() => undefined);
    }

    const stored = await runtime.query<{
      trackLots: boolean;
      baseUnitId: string;
      lot_count: string;
    }>(
      `SELECT p."trackLots", p."baseUnitId",
              (SELECT count(*)::text FROM "ProductLot" l WHERE l."productId" = p."id") AS lot_count
       FROM "Product" p WHERE "id" = $1`,
      [product.id],
    );
    expect(stored.rows[0]).toEqual({
      trackLots: false,
      baseUnitId: unit.id,
      lot_count: '1',
    });
  });
});
