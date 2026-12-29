import type { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createOrganization,
  createOwnerPool,
  createProduct,
  createProductCategory,
  createProductLot,
  createProductSerial,
  createRuntimePool,
  createSite,
  createStorageLocation,
  createUnitOfMeasure,
  createWarehouse,
  createWarehouseZone,
  expectDbError,
  getCatalogPermissionCodes,
  getRolePermissionCodes,
  getWarehouseZoneByCode,
  shortId,
} from './helpers/db.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';

/**
 * DB-2 Catalog and Warehouse acceptance tests against real PostgreSQL as
 * stockflow_runtime. Tenant writes use explicit scalar composite keys
 * (ADR-0004); relations are exercised through generated-client reads.
 */

async function expectPrismaForeignKeyViolation(
  operation: () => Promise<unknown>,
): Promise<void> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe('P2003');
}

describe('DB-2 catalog and warehouse schema and integrity (integration)', () => {
  let runtime: Pool;
  let owner: Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    runtime = createRuntimePool();
    owner = createOwnerPool();
    const url = new URL(process.env.TEST_DATABASE_URL ?? '');
    url.searchParams.delete('schema');
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.toString() }),
    });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await runtime.end();
    await owner.end();
  });

  it('records the DB-2 migration as applied', async () => {
    const result = await owner.query<{ finished_at: Date | null }>(
      `SELECT finished_at FROM "_prisma_migrations"
       WHERE migration_name = '20261215230000_db2_catalog_warehouse'`,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.finished_at).not.toBeNull();
  });

  it('seeds products and warehouses permissions and grants them to a new ORG_ADMIN role', async () => {
    const catalog = await getCatalogPermissionCodes(runtime);
    for (const code of [
      'products.read',
      'products.manage',
      'warehouses.read',
      'warehouses.manage',
    ]) {
      expect(catalog).toContain(code);
    }
    // DB-3b adds inventory.adjust/approve_adjustment/count; DB-4 purchasing.*; DB-5a sales.*; DB-5b returns.*; DB-6 manufacturing.*; J adds reports.read; E adds quality.read/inspect/approve; H adds transportation.*; Phase 3 adds invoices.read/manage/validate.
    expect(catalog).toHaveLength(50);
    expect(catalog).toEqual(expect.arrayContaining(['quality.read', 'quality.inspect', 'quality.approve', 'transportation.read', 'transportation.manage_fleet', 'transportation.manage_shipment', 'transportation.confirm_delivery']));

    const org = await createOrganization(runtime);
    const adminRole = await prisma.role.create({
      data: {
        organizationId: org.id,
        code: 'ORG_ADMIN',
        name: 'Organization Administrator',
        description: 'System role',
        isSystemRole: true,
      },
    });
    const grants = await getRolePermissionCodes(runtime, org.id, adminRole.id);
    expect(grants).toEqual(catalog);
  });

  it('creates a DEFAULT zone automatically when a warehouse is created', async () => {
    const org = await createOrganization(runtime);
    const site = await createSite(runtime, org.id);
    const warehouse = await createWarehouse(runtime, {
      organizationId: org.id,
      siteId: site.id,
    });

    const defaultZone = await getWarehouseZoneByCode(
      runtime,
      org.id,
      warehouse.id,
      'DEFAULT',
    );
    expect(defaultZone.warehouseId).toBe(warehouse.id);

    const zones = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "WarehouseZone"
       WHERE "organizationId" = $1 AND "warehouseId" = $2`,
      [org.id, warehouse.id],
    );
    expect(zones.rows[0]?.count).toBe('1');

    // The auto-created DEFAULT zone is immediately usable for locations.
    const location = await createStorageLocation(runtime, {
      organizationId: org.id,
      warehouseId: warehouse.id,
      warehouseZoneId: defaultZone.id,
      code: `AUTO-${shortId()}`,
    });
    expect(location.id).toBeTruthy();

    // A second warehouse gets its own DEFAULT zone.
    const other = await createWarehouse(runtime, {
      organizationId: org.id,
      siteId: site.id,
    });
    const otherZone = await getWarehouseZoneByCode(
      runtime,
      org.id,
      other.id,
      'DEFAULT',
    );
    expect(otherZone.id).not.toBe(defaultZone.id);
  });

  it('enforces organization-scoped uniqueness for UOM codes, category codes, and product SKUs', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const unitA = await createUnitOfMeasure(runtime, orgA.id, { code: 'KG' });

    // Same code/SKU in another organization is allowed.
    await createUnitOfMeasure(runtime, orgB.id, { code: 'KG' });
    await expectDbError(
      () => createUnitOfMeasure(runtime, orgA.id, { code: 'KG' }),
      { code: '23505', constraint: 'UnitOfMeasure_organizationId_code_key' },
    );

    await createProductCategory(runtime, {
      organizationId: orgA.id,
      code: 'FOOD',
    });
    await createProductCategory(runtime, {
      organizationId: orgB.id,
      code: 'FOOD',
    });
    await expectDbError(
      () =>
        createProductCategory(runtime, {
          organizationId: orgA.id,
          code: 'FOOD',
        }),
      { code: '23505', constraint: 'ProductCategory_organizationId_code_key' },
    );

    const sku = `SKU-${shortId()}`;
    await createProduct(runtime, {
      organizationId: orgA.id,
      baseUnitId: unitA.id,
      sku,
    });
    const unitB = await runtime.query<{ id: string }>(
      `SELECT "id" FROM "UnitOfMeasure"
       WHERE "organizationId" = $1 AND "code" = 'KG'`,
      [orgB.id],
    );
    await createProduct(runtime, {
      organizationId: orgB.id,
      baseUnitId: unitB.rows[0]!.id,
      sku,
    });
    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: orgA.id,
          baseUnitId: unitA.id,
          sku,
        }),
      { code: '23505', constraint: 'Product_organizationId_sku_key' },
    );

    // Lowercase SKUs are rejected by the canonical check.
    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: orgA.id,
          baseUnitId: unitA.id,
          sku: `sku-${shortId()}`,
        }),
      { code: '23514', constraint: 'Product_sku_canonical_check' },
    );
  });

  it('enforces product stock-level bounds and specifications checks', async () => {
    const org = await createOrganization(runtime);
    const unit = await createUnitOfMeasure(runtime, org.id);

    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: org.id,
          baseUnitId: unit.id,
          minStockLevel: '-1',
        }),
      { code: '23514', constraint: 'Product_stock_levels_non_negative_check' },
    );
    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: org.id,
          baseUnitId: unit.id,
          minStockLevel: '10',
          maxStockLevel: '5',
        }),
      { code: '23514', constraint: 'Product_stock_level_bounds_check' },
    );
    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: org.id,
          baseUnitId: unit.id,
          specifications: [1, 2, 3],
        }),
      { code: '23514', constraint: 'Product_specifications_valid_check' },
    );
    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: org.id,
          baseUnitId: unit.id,
          specifications: { note: 'x'.repeat(4100) },
        }),
      { code: '23514', constraint: 'Product_specifications_valid_check' },
    );

    const valid = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      minStockLevel: '0',
      maxStockLevel: '100.500000',
      specifications: { material: 'steel', grade: 'A' },
      productType: 'RAW_MATERIAL',
    });
    const stored = await runtime.query<{
      minStockLevel: string;
      maxStockLevel: string;
      specifications: unknown;
    }>(
      `SELECT "minStockLevel"::text AS "minStockLevel",
              "maxStockLevel"::text AS "maxStockLevel", "specifications"
       FROM "Product" WHERE "id" = $1`,
      [valid.id],
    );
    expect(stored.rows[0]?.minStockLevel).toBe('0.000000');
    expect(stored.rows[0]?.maxStockLevel).toBe('100.500000');
    expect(stored.rows[0]?.specifications).toEqual({
      material: 'steel',
      grade: 'A',
    });
  });

  it('rejects cross-tenant product category and base unit references', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const unitA = await createUnitOfMeasure(runtime, orgA.id);
    const unitB = await createUnitOfMeasure(runtime, orgB.id);
    const categoryB = await createProductCategory(runtime, {
      organizationId: orgB.id,
    });

    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: orgA.id,
          baseUnitId: unitB.id,
        }),
      { code: '23503' },
    );
    await expectDbError(
      () =>
        createProduct(runtime, {
          organizationId: orgA.id,
          baseUnitId: unitA.id,
          categoryId: categoryB.id,
        }),
      { code: '23503' },
    );

    const count = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "Product" WHERE "organizationId" = $1',
      [orgA.id],
    );
    expect(count.rows[0]?.count).toBe('0');
  });

  it('rejects cross-tenant and cross-warehouse warehouse, zone, and location references', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const siteA = await createSite(runtime, orgA.id);
    const siteB = await createSite(runtime, orgB.id);
    const warehouseA = await createWarehouse(runtime, {
      organizationId: orgA.id,
      siteId: siteA.id,
    });
    const warehouseB = await createWarehouse(runtime, {
      organizationId: orgB.id,
      siteId: siteB.id,
    });
    const zoneA = await getWarehouseZoneByCode(
      runtime,
      orgA.id,
      warehouseA.id,
      'DEFAULT',
    );
    const extraZoneA = await createWarehouseZone(runtime, {
      organizationId: orgA.id,
      warehouseId: warehouseA.id,
      code: `EXTRA-${shortId()}`,
    });

    // Warehouse pointing at another tenant's site.
    await expectDbError(
      () =>
        createWarehouse(runtime, {
          organizationId: orgA.id,
          siteId: siteB.id,
        }),
      { code: '23503' },
    );
    // Zone pointing at another tenant's warehouse.
    await expectDbError(
      () =>
        createWarehouseZone(runtime, {
          organizationId: orgA.id,
          warehouseId: warehouseB.id,
          code: `BAD-${shortId()}`,
        }),
      { code: '23503' },
    );
    // Location whose zone belongs to another warehouse of the same tenant.
    const warehouseA2 = await createWarehouse(runtime, {
      organizationId: orgA.id,
      siteId: siteA.id,
    });
    await expectDbError(
      () =>
        createStorageLocation(runtime, {
          organizationId: orgA.id,
          warehouseId: warehouseA2.id,
          warehouseZoneId: zoneA.id,
          code: `BAD-${shortId()}`,
        }),
      { code: '23503' },
    );
    // Location whose parent is in a different zone of the same warehouse.
    const parent = await createStorageLocation(runtime, {
      organizationId: orgA.id,
      warehouseId: warehouseA.id,
      warehouseZoneId: zoneA.id,
      code: `ROOT-${shortId()}`,
    });
    await expectDbError(
      () =>
        createStorageLocation(runtime, {
          organizationId: orgA.id,
          warehouseId: warehouseA.id,
          warehouseZoneId: extraZoneA.id,
          parentLocationId: parent.id,
          code: `BAD-${shortId()}`,
        }),
      { code: '23503' },
    );
    // Location identifier scopes remain unique per warehouse.
    await expectDbError(
      () =>
        createStorageLocation(runtime, {
          organizationId: orgA.id,
          warehouseId: warehouseA.id,
          warehouseZoneId: zoneA.id,
          code: parent.code,
        }),
      { code: '23505' },
    );
    expect(warehouseA2.id).toBeTruthy();
  });

  it('prevents product category cycles while allowing a valid hierarchy', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const root = await createProductCategory(runtime, {
      organizationId: orgA.id,
    });
    const child = await createProductCategory(runtime, {
      organizationId: orgA.id,
      parentCategoryId: root.id,
    });
    const grandchild = await createProductCategory(runtime, {
      organizationId: orgA.id,
      parentCategoryId: child.id,
    });

    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "ProductCategory" SET "parentCategoryId" = $1 WHERE "id" = $2`,
          [grandchild.id, root.id],
        ),
      {
        code: '23514',
        constraint: 'product_category_hierarchy_no_cycle',
        messageIncludes: 'cycle',
      },
    );
    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "ProductCategory" SET "parentCategoryId" = "id" WHERE "id" = $1`,
          [root.id],
        ),
      { code: '23514' },
    );
    // Cross-tenant parent is rejected by the composite FK.
    const foreign = await createProductCategory(runtime, {
      organizationId: orgB.id,
    });
    await expectDbError(
      () =>
        createProductCategory(runtime, {
          organizationId: orgA.id,
          parentCategoryId: foreign.id,
        }),
      { code: '23503' },
    );

    const storedRoot = await runtime.query<{ parentCategoryId: string | null }>(
      'SELECT "parentCategoryId" FROM "ProductCategory" WHERE "id" = $1',
      [root.id],
    );
    expect(storedRoot.rows[0]?.parentCategoryId).toBeNull();
  });

  it('prevents storage location cycles and accepts every location type', async () => {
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

    const types = ['STORAGE', 'RECEIVING', 'STAGING', 'DISPATCH'] as const;
    const locations: Array<{ id: string; code: string }> = [];
    for (const locationType of types) {
      locations.push(
        await createStorageLocation(runtime, {
          organizationId: org.id,
          warehouseId: warehouse.id,
          warehouseZoneId: zone.id,
          code: `${locationType.slice(0, 4)}-${shortId()}`,
          locationType,
        }),
      );
    }

    const root = locations[0]!;
    const child = await createStorageLocation(runtime, {
      organizationId: org.id,
      warehouseId: warehouse.id,
      warehouseZoneId: zone.id,
      parentLocationId: root.id,
      code: `CHILD-${shortId()}`,
    });
    const grandchild = await createStorageLocation(runtime, {
      organizationId: org.id,
      warehouseId: warehouse.id,
      warehouseZoneId: zone.id,
      parentLocationId: child.id,
      code: `GRAND-${shortId()}`,
    });

    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "StorageLocation" SET "parentLocationId" = $1 WHERE "id" = $2`,
          [grandchild.id, root.id],
        ),
      {
        code: '23514',
        constraint: 'storage_location_hierarchy_no_cycle',
        messageIncludes: 'cycle',
      },
    );
    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "StorageLocation" SET "parentLocationId" = "id" WHERE "id" = $1`,
          [root.id],
        ),
      { code: '23514' },
    );
  });

  it('enforces lot uniqueness scope, supplier lot rules, and date order', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const unitA = await createUnitOfMeasure(runtime, orgA.id);
    const unitB = await createUnitOfMeasure(runtime, orgB.id);
    const productA1 = await createProduct(runtime, {
      organizationId: orgA.id,
      baseUnitId: unitA.id,
      trackLots: true,
    });
    const productA2 = await createProduct(runtime, {
      organizationId: orgA.id,
      baseUnitId: unitA.id,
      trackLots: true,
    });
    const productB = await createProduct(runtime, {
      organizationId: orgB.id,
      baseUnitId: unitB.id,
      trackLots: true,
    });

    const lotNumber = `LOT-${shortId()}`;
    await createProductLot(runtime, {
      organizationId: orgA.id,
      productId: productA1.id,
      lotNumber,
      supplierLotNumber: 'SUP-1',
      manufacturedAt: '2026-01-01',
      expiresAt: '2026-01-01',
    });
    // Same lot number for a different product (same tenant) is allowed.
    await createProductLot(runtime, {
      organizationId: orgA.id,
      productId: productA2.id,
      lotNumber,
      supplierLotNumber: 'SUP-1',
    });
    // Same lot number and product shape in another tenant is allowed.
    await createProductLot(runtime, {
      organizationId: orgB.id,
      productId: productB.id,
      lotNumber,
    });
    // Duplicate for the same product is rejected.
    await expectDbError(
      () =>
        createProductLot(runtime, {
          organizationId: orgA.id,
          productId: productA1.id,
          lotNumber,
        }),
      {
        code: '23505',
        constraint: 'ProductLot_organizationId_productId_lotNumber_key',
      },
    );
    // Manufactured after expiry is rejected; equal dates above were allowed.
    await expectDbError(
      () =>
        createProductLot(runtime, {
          organizationId: orgA.id,
          productId: productA1.id,
          lotNumber: `BAD-${shortId()}`,
          manufacturedAt: '2027-01-02',
          expiresAt: '2027-01-01',
        }),
      { code: '23514', constraint: 'ProductLot_date_order_check' },
    );
    // Blank or untrimmed lot numbers are rejected.
    await expectDbError(
      () =>
        createProductLot(runtime, {
          organizationId: orgA.id,
          productId: productA1.id,
          lotNumber: '   ',
        }),
      { code: '23514' },
    );
    // Cross-tenant product reference is rejected.
    await expectDbError(
      () =>
        createProductLot(runtime, {
          organizationId: orgA.id,
          productId: productB.id,
          lotNumber: `BAD-${shortId()}`,
        }),
      { code: '23503' },
    );
  });

  it('enforces serial uniqueness scope and same-product lot linkage', async () => {
    const org = await createOrganization(runtime);
    const unit = await createUnitOfMeasure(runtime, org.id);
    const product1 = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      trackLots: true,
      trackSerials: true,
    });
    const product2 = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      trackLots: true,
      trackSerials: true,
    });
    const lot1 = await createProductLot(runtime, {
      organizationId: org.id,
      productId: product1.id,
    });
    const lot2 = await createProductLot(runtime, {
      organizationId: org.id,
      productId: product2.id,
    });

    const serialNumber = `SN-${shortId()}`;
    await createProductSerial(runtime, {
      organizationId: org.id,
      productId: product1.id,
      lotId: lot1.id,
      serialNumber,
    });
    // Same serial number on a different product is allowed.
    await createProductSerial(runtime, {
      organizationId: org.id,
      productId: product2.id,
      lotId: lot2.id,
      serialNumber,
    });
    // Duplicate for the same product is rejected.
    await expectDbError(
      () =>
        createProductSerial(runtime, {
          organizationId: org.id,
          productId: product1.id,
          serialNumber,
        }),
      {
        code: '23505',
        constraint: 'ProductSerial_organizationId_productId_serialNumber_key',
      },
    );
    // A serial cannot reference another product's lot.
    await expectDbError(
      () =>
        createProductSerial(runtime, {
          organizationId: org.id,
          productId: product1.id,
          lotId: lot2.id,
          serialNumber: `BAD-${shortId()}`,
        }),
      { code: '23503' },
    );
    // A serial without a lot is allowed.
    const noLot = await createProductSerial(runtime, {
      organizationId: org.id,
      productId: product1.id,
      serialNumber: `FREE-${shortId()}`,
    });
    expect(noLot.id).toBeTruthy();
  });

  it('allows product identity changes before stock evidence exists', async () => {
    const org = await createOrganization(runtime);
    const unit1 = await createUnitOfMeasure(runtime, org.id);
    const unit2 = await createUnitOfMeasure(runtime, org.id);
    const product = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit1.id,
      productType: 'FINISHED_GOOD',
    });

    await runtime.query(
      `UPDATE "Product"
       SET "baseUnitId" = $1, "trackLots" = true, "trackSerials" = true,
           "productType" = 'RAW_MATERIAL'
       WHERE "id" = $2`,
      [unit2.id, product.id],
    );

    const stored = await runtime.query<{
      baseUnitId: string;
      trackLots: boolean;
      trackSerials: boolean;
      productType: string;
    }>(
      `SELECT "baseUnitId", "trackLots", "trackSerials", "productType"
       FROM "Product" WHERE "id" = $1`,
      [product.id],
    );
    expect(stored.rows[0]).toEqual({
      baseUnitId: unit2.id,
      trackLots: true,
      trackSerials: true,
      productType: 'RAW_MATERIAL',
    });
  });

  it('makes sku immutable always and locks product identity after lot evidence', async () => {
    const orgA = await createOrganization(runtime);
    const orgB = await createOrganization(runtime);
    const unit = await createUnitOfMeasure(runtime, orgA.id);
    const unit2 = await createUnitOfMeasure(runtime, orgA.id);
    const product = await createProduct(runtime, {
      organizationId: orgA.id,
      baseUnitId: unit.id,
      trackLots: true,
    });

    // SKU is immutable even before any stock evidence exists.
    await expectDbError(
      () =>
        runtime.query(`UPDATE "Product" SET "sku" = $1 WHERE "id" = $2`, [
          `NEW-${shortId()}`,
          product.id,
        ]),
      { code: '55000', constraint: 'product_sku_immutable' },
    );
    // Tenant ownership never moves.
    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "Product" SET "organizationId" = $1 WHERE "id" = $2`,
          [orgB.id, product.id],
        ),
      { code: '55000', constraint: 'product_tenant_immutable' },
    );

    await createProductLot(runtime, {
      organizationId: orgA.id,
      productId: product.id,
    });

    const lockedUpdates: Array<[string, unknown[]]> = [
      [`UPDATE "Product" SET "baseUnitId" = $1 WHERE "id" = $2`, [unit2.id, product.id]],
      [`UPDATE "Product" SET "trackLots" = false WHERE "id" = $1`, [product.id]],
      [`UPDATE "Product" SET "trackSerials" = true WHERE "id" = $1`, [product.id]],
      [`UPDATE "Product" SET "productType" = 'RAW_MATERIAL' WHERE "id" = $1`, [product.id]],
    ];
    for (const [sql, params] of lockedUpdates) {
      await expectDbError(() => runtime.query(sql, params), {
        code: '23514',
        constraint: 'product_stock_evidence_locked',
        messageIncludes: 'stock evidence',
      });
    }

    // Non-identity fields remain editable with stock evidence present.
    await runtime.query(`UPDATE "Product" SET "name" = $1 WHERE "id" = $2`, [
      `Renamed ${shortId()}`,
      product.id,
    ]);
    const stored = await runtime.query<{
      baseUnitId: string;
      trackLots: boolean;
      trackSerials: boolean;
      productType: string;
    }>(
      `SELECT "baseUnitId", "trackLots", "trackSerials", "productType"
       FROM "Product" WHERE "id" = $1`,
      [product.id],
    );
    expect(stored.rows[0]).toEqual({
      baseUnitId: unit.id,
      trackLots: true,
      trackSerials: false,
      productType: 'FINISHED_GOOD',
    });
  });

  it('locks product identity after serial evidence even without lots', async () => {
    const org = await createOrganization(runtime);
    const unit = await createUnitOfMeasure(runtime, org.id);
    const product = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      trackSerials: true,
    });
    await createProductSerial(runtime, {
      organizationId: org.id,
      productId: product.id,
    });

    await expectDbError(
      () =>
        runtime.query(
          `UPDATE "Product" SET "trackSerials" = false WHERE "id" = $1`,
          [product.id],
        ),
      {
        code: '23514',
        constraint: 'product_stock_evidence_locked',
        messageIncludes: 'stock evidence',
      },
    );
  });

  it('restricts deleting catalog rows that are still referenced', async () => {
    const org = await createOrganization(runtime);
    const site = await createSite(runtime, org.id);
    const unit = await createUnitOfMeasure(runtime, org.id);
    const category = await createProductCategory(runtime, {
      organizationId: org.id,
    });
    const product = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      categoryId: category.id,
      trackLots: true,
      trackSerials: true,
    });
    const lot = await createProductLot(runtime, {
      organizationId: org.id,
      productId: product.id,
    });
    await createProductSerial(runtime, {
      organizationId: org.id,
      productId: product.id,
      lotId: lot.id,
    });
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
    const parent = await createStorageLocation(runtime, {
      organizationId: org.id,
      warehouseId: warehouse.id,
      warehouseZoneId: zone.id,
      code: `PARENT-${shortId()}`,
    });
    await createStorageLocation(runtime, {
      organizationId: org.id,
      warehouseId: warehouse.id,
      warehouseZoneId: zone.id,
      parentLocationId: parent.id,
      code: `CHILD-${shortId()}`,
    });

    // Owner deletion attempts surface the RESTRICT foreign keys (23001).
    const restricted: Array<[string, unknown[]]> = [
      ['DELETE FROM "Organization" WHERE "id" = $1', [org.id]],
      ['DELETE FROM "UnitOfMeasure" WHERE "id" = $1', [unit.id]],
      ['DELETE FROM "ProductCategory" WHERE "id" = $1', [category.id]],
      ['DELETE FROM "Product" WHERE "id" = $1', [product.id]],
      ['DELETE FROM "Warehouse" WHERE "id" = $1', [warehouse.id]],
      ['DELETE FROM "WarehouseZone" WHERE "id" = $1', [zone.id]],
      ['DELETE FROM "StorageLocation" WHERE "id" = $1', [parent.id]],
      ['DELETE FROM "ProductLot" WHERE "id" = $1', [lot.id]],
    ];
    for (const [sql, params] of restricted) {
      await expectDbError(() => owner.query(sql, params), { code: '23001' });
    }

    // An unreferenced UOM can be deleted by the runtime role.
    const freeUnit = await createUnitOfMeasure(runtime, org.id);
    await runtime.query('DELETE FROM "UnitOfMeasure" WHERE "id" = $1', [
      freeUnit.id,
    ]);
    const gone = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "UnitOfMeasure" WHERE "id" = $1',
      [freeUnit.id],
    );
    expect(gone.rows[0]?.count).toBe('0');
  });

  it('creates DB-2 rows with scalar keys and reads composite relations through the generated client', async () => {
    const org = await createOrganization(runtime);
    const otherOrg = await createOrganization(runtime);
    const site = await createSite(runtime, org.id);

    const unit = await prisma.unitOfMeasure.create({
      data: { organizationId: org.id, code: `EA-${shortId()}`, name: 'Each' },
    });
    const category = await prisma.productCategory.create({
      data: {
        organizationId: org.id,
        code: `CAT-${shortId()}`,
        name: 'Tools',
      },
    });
    const product = await prisma.product.create({
      data: {
        organizationId: org.id,
        categoryId: category.id,
        baseUnitId: unit.id,
        sku: `PRD-${shortId()}`,
        name: 'Hammer',
        productType: 'FINISHED_GOOD',
        trackLots: true,
        trackSerials: true,
        minStockLevel: '1.500000',
        maxStockLevel: '500',
        specifications: { material: 'steel' },
      },
      include: { baseUnit: true, category: true },
    });
    expect(product.baseUnit?.id).toBe(unit.id);
    expect(product.category?.id).toBe(category.id);
    expect(product.minStockLevel?.toString()).toBe('1.5');

    const warehouse = await prisma.warehouse.create({
      data: {
        organizationId: org.id,
        siteId: site.id,
        code: `WH-${shortId()}`,
        name: 'Main warehouse',
      },
      include: { zones: true },
    });
    expect(warehouse.zones).toHaveLength(1);
    expect(warehouse.zones[0]?.code).toBe('DEFAULT');
    const zoneId = warehouse.zones[0]!.id;

    const rootLocation = await prisma.storageLocation.create({
      data: {
        organizationId: org.id,
        warehouseId: warehouse.id,
        warehouseZoneId: zoneId,
        code: `LOC-${shortId()}`,
        name: 'Aisle 1',
        locationType: 'STORAGE',
      },
    });
    const childLocation = await prisma.storageLocation.create({
      data: {
        organizationId: org.id,
        warehouseId: warehouse.id,
        warehouseZoneId: zoneId,
        parentLocationId: rootLocation.id,
        code: `BIN-${shortId()}`,
        name: 'Bin 1',
        locationType: 'STORAGE',
      },
      include: { parent: true, zone: true, warehouse: true },
    });
    expect(childLocation.parent?.id).toBe(rootLocation.id);
    expect(childLocation.zone?.id).toBe(zoneId);
    expect(childLocation.warehouse?.id).toBe(warehouse.id);

    const lot = await prisma.productLot.create({
      data: {
        organizationId: org.id,
        productId: product.id,
        lotNumber: `LOT-${shortId()}`,
        supplierLotNumber: `SUP-${shortId()}`,
        manufacturedAt: new Date('2026-01-01T00:00:00.000Z'),
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      },
      include: { product: true },
    });
    expect(lot.product?.id).toBe(product.id);

    const serial = await prisma.productSerial.create({
      data: {
        organizationId: org.id,
        productId: product.id,
        lotId: lot.id,
        serialNumber: `SN-${shortId()}`,
      },
      include: { lot: true, product: true },
    });
    expect(serial.lot?.id).toBe(lot.id);
    expect(serial.product?.id).toBe(product.id);

    // Rejected productType change after lot evidence through Prisma leaves
    // the stored productType unchanged.
    await expect(
      prisma.product.update({
        where: {
          organizationId_id: { organizationId: org.id, id: product.id },
        },
        data: { productType: 'RAW_MATERIAL' },
      }),
    ).rejects.toThrow();
    const unchanged = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
    });
    expect(unchanged.productType).toBe('FINISHED_GOOD');

    // Cross-tenant scalar base unit is rejected and persists nothing.
    const foreignUnit = await createUnitOfMeasure(runtime, otherOrg.id);
    const badSku = `BAD-${shortId()}`;
    await expectPrismaForeignKeyViolation(() =>
      prisma.product.create({
        data: {
          organizationId: org.id,
          baseUnitId: foreignUnit.id,
          sku: badSku,
          name: 'Bad cross tenant product',
          productType: 'CONSUMABLE',
        },
      }),
    );
    const badCount = await runtime.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "Product" WHERE "sku" = $1',
      [badSku],
    );
    expect(badCount.rows[0]?.count).toBe('0');
  });

  it('stores INACTIVE statuses without granting receive-stock semantics in DB-2', async () => {
    const org = await createOrganization(runtime);
    const site = await createSite(runtime, org.id);
    const unit = await createUnitOfMeasure(runtime, org.id);
    const product = await createProduct(runtime, {
      organizationId: org.id,
      baseUnitId: unit.id,
      status: 'INACTIVE',
    });
    const warehouse = await createWarehouse(runtime, {
      organizationId: org.id,
      siteId: site.id,
      status: 'INACTIVE',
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
      code: `INACT-${shortId()}`,
      status: 'INACTIVE',
    });

    const counts = await runtime.query<{ count: string }>(
      `SELECT ((
         (SELECT count(*) FROM "Product" WHERE "id" = $1 AND "status" = 'INACTIVE')
         + (SELECT count(*) FROM "Warehouse" WHERE "id" = $2 AND "status" = 'INACTIVE')
         + (SELECT count(*) FROM "StorageLocation" WHERE "id" = $3 AND "status" = 'INACTIVE')
       ))::text AS count`,
      [product.id, warehouse.id, location.id],
    );
    expect(counts.rows[0]?.count).toBe('3');
  });
});
