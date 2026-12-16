// @ts-ignore - resolved by Jest ESM runtime
import { jest } from '@jest/globals';
import pg, { type Pool } from 'pg';
import {
  createOwnerPool,
  createProduct,
  createProductLot,
  createProductSerial,
  createRuntimePool,
  createSite,
  createStorageLocation,
  createWarehouse,
  expectDbError,
  getWarehouseZoneByCode,
  runtimeConnectionString,
  shortId,
} from './helpers/db.js';
import {
  consumeReservation,
  createReservation,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  postProduction,
  reverseMovement,
  setupInventoryOrg,
} from './helpers/inventory.js';

jest.setTimeout(120000);

const { Client: DedicatedClient } = pg;

async function expectBalanceState(
  db: Pool,
  ids: {
    orgId: string;
    productId: string;
    warehouseId: string;
    locationId: string;
  },
  expected: { onHand: number; reserved: number; quarantined: number },
): Promise<void> {
  const row = await getBalance(db, {
    orgId: ids.orgId,
    productId: ids.productId,
    warehouseId: ids.warehouseId,
    locationId: ids.locationId,
  });
  if (!row) {
    if (expected.onHand !== 0 || expected.reserved !== 0 || expected.quarantined !== 0) {
      throw new Error('Expected balance row to exist');
    }
    const absentExpected = await db.query(
      `SELECT 1 FROM public."stock_rebuild_expected"
       WHERE "organizationId" = $1 AND "productId" = $2
         AND "warehouseId" = $3 AND "storageLocationId" = $4 AND "lotId" IS NULL`,
      [ids.orgId, ids.productId, ids.warehouseId, ids.locationId],
    );
    expect(absentExpected.rows).toHaveLength(0);
    return;
  }
  expect({
    onHand: Number(row.onHandQuantity),
    reserved: Number(row.reservedQuantity),
    quarantined: Number(row.quarantinedQuantity),
    available: Number(row.availableQuantity),
  }).toEqual({
    ...expected,
    available: expected.onHand - expected.reserved - expected.quarantined,
  });

  const expectedRow = await db.query<{
    onHandQuantity: string;
    reservedQuantity: string;
    quarantinedQuantity: string;
  }>(
    `SELECT "onHandQuantity"::text, "reservedQuantity"::text, "quarantinedQuantity"::text
     FROM public."stock_rebuild_expected"
     WHERE "organizationId" = $1 AND "productId" = $2
       AND "warehouseId" = $3 AND "storageLocationId" = $4 AND "lotId" IS NULL`,
    [ids.orgId, ids.productId, ids.warehouseId, ids.locationId],
  );
  expect(expectedRow.rows[0]).toBeDefined();
  expect(Number(expectedRow.rows[0]?.onHandQuantity)).toBe(expected.onHand);
  expect(Number(expectedRow.rows[0]?.reservedQuantity)).toBe(expected.reserved);
  expect(Number(expectedRow.rows[0]?.quarantinedQuantity)).toBe(
    expected.quarantined,
  );
}

describe('DB-3a inventory ledger core (integration)', () => {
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

  it('records the DB-3a migration as applied', async () => {
    const result = await owner.query<{ finished_at: Date | null }>(
      `SELECT finished_at FROM "_prisma_migrations"
       WHERE migration_name = '20261216071026_db3a_inventory_ledger_core'`,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.finished_at).not.toBeNull();
  });

  it('per-type delta matrix matches stock_balance_available and stock_rebuild_expected', async () => {
    const f = await setupInventoryOrg(runtime);
    const ids = {
      orgId: f.org.id,
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
    };
    const secondWh = await createWarehouse(runtime, {
      organizationId: f.org.id,
      siteId: f.site.id,
      code: `WH-${shortId()}`,
    });
    const secondZone = await getWarehouseZoneByCode(
      runtime,
      f.org.id,
      secondWh.id,
      'DEFAULT',
    );
    const secondLoc = await createStorageLocation(runtime, {
      organizationId: f.org.id,
      warehouseId: secondWh.id,
      warehouseZoneId: secondZone.id,
    });
    const outputProduct = await createProduct(runtime, {
      organizationId: f.org.id,
      baseUnitId: f.unit.id,
    });

    let onHand = 0;
    let quarantined = 0;
    const expected = () => ({
      onHand,
      reserved: 0,
      quarantined,
    });

    const receipt = await postMovement(runtime, {
      ...movementKey('receipt'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 10,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    onHand = 10;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('hold'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'QUARANTINE_HOLD',
      quantity: 2,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      sourceState: 'ON_HAND',
      destinationState: 'QUARANTINED',
    });
    quarantined = 2;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('release'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'QUARANTINE_RELEASE',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      sourceState: 'QUARANTINED',
      destinationState: 'ON_HAND',
    });
    quarantined = 1;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('receipt-quarantine'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 4,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      destinationState: 'QUARANTINED',
    });
    onHand = 14;
    quarantined = 5;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('customer-return-on-hand'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'CUSTOMER_RETURN',
      quantity: 1,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    onHand = 15;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('customer-return-quarantine'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'CUSTOMER_RETURN',
      quantity: 2,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      destinationState: 'QUARANTINED',
    });
    onHand = 17;
    quarantined = 7;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('issue'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'ISSUE',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
    });
    onHand = 16;
    await expectBalanceState(runtime, ids, expected());

    const transferGroupId = crypto.randomUUID();
    await postMovement(runtime, {
      ...movementKey('transfer-out'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'TRANSFER_OUT',
      quantity: 2,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      transferGroupId,
    });
    onHand = 14;
    await expectBalanceState(runtime, ids, expected());
    await expectBalanceState(
      runtime,
      {
        orgId: f.org.id,
        productId: f.product.id,
        warehouseId: secondWh.id,
        locationId: secondLoc.id,
      },
      { onHand: 0, reserved: 0, quarantined: 0 },
    );
    const residueOut = await runtime.query<{ residue: string }>(
      `SELECT residue::text FROM public."stock_in_transit"
       WHERE "organizationId" = $1 AND "transferGroupId" = $2`,
      [f.org.id, transferGroupId],
    );
    expect(Number(residueOut.rows[0]?.residue)).toBe(2);

    await postMovement(runtime, {
      ...movementKey('transfer-in'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'TRANSFER_IN',
      quantity: 2,
      productId: f.product.id,
      destinationWarehouseId: secondWh.id,
      destinationLocationId: secondLoc.id,
      transferGroupId,
    });
    await expectBalanceState(
      runtime,
      {
        orgId: f.org.id,
        productId: f.product.id,
        warehouseId: secondWh.id,
        locationId: secondLoc.id,
      },
      { onHand: 2, reserved: 0, quarantined: 0 },
    );
    const residueIn = await runtime.query<{ residue: string }>(
      `SELECT residue::text FROM public."stock_in_transit"
       WHERE "organizationId" = $1 AND "transferGroupId" = $2`,
      [f.org.id, transferGroupId],
    );
    expect(Number(residueIn.rows[0]?.residue)).toBe(0);

    await postMovement(runtime, {
      ...movementKey('supplier-return-on-hand'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'SUPPLIER_RETURN',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
    });
    onHand = 13;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('supplier-return-quarantine'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'SUPPLIER_RETURN',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      sourceState: 'QUARANTINED',
    });
    onHand = 12;
    quarantined = 6;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('scrap-on-hand'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'SCRAP',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
    });
    onHand = 11;
    await expectBalanceState(runtime, ids, expected());

    await postMovement(runtime, {
      ...movementKey('scrap-quarantine'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'SCRAP',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      sourceState: 'QUARANTINED',
    });
    onHand = 10;
    quarantined = 5;
    await expectBalanceState(runtime, ids, expected());

    const productionKey = movementKey('production');
    const productionIds = await postProduction(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      key: productionKey.key,
      hash: productionKey.hash,
      productionGroupId: crypto.randomUUID(),
      consumptions: [
        {
          quantity: '2',
          productId: f.product.id,
          sourceWarehouseId: f.warehouse.id,
          sourceLocationId: f.location.id,
        },
      ],
      outputs: [
        {
          quantity: '3',
          productId: outputProduct.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
        },
      ],
    });
    expect(productionIds).toHaveLength(2);
    onHand = 8;
    await expectBalanceState(runtime, ids, expected());
    await expectBalanceState(
      runtime,
      {
        orgId: f.org.id,
        productId: outputProduct.id,
        warehouseId: f.warehouse.id,
        locationId: f.location.id,
      },
      { onHand: 3, reserved: 0, quarantined: 0 },
    );

    await postMovement(runtime, {
      ...movementKey('production-quarantine-output'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 0.5,
      productId: outputProduct.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    const productionQuarantineKey = movementKey('production-quarantine');
    await postProduction(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      key: productionQuarantineKey.key,
      hash: productionQuarantineKey.hash,
      productionGroupId: crypto.randomUUID(),
      consumptions: [
        {
          quantity: '1',
          productId: outputProduct.id,
          sourceWarehouseId: f.warehouse.id,
          sourceLocationId: f.location.id,
        },
      ],
      outputs: [
        {
          quantity: '2',
          productId: f.product.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
          destinationState: 'QUARANTINED',
        },
      ],
    });
    // Second run consumes 1 of the output product (3 + 0.5 - 1 = 2.5) and
    // produces 2 more of the main product directly into quarantine.
    const outputBalance = await getBalance(runtime, {
      orgId: f.org.id,
      productId: outputProduct.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
    });
    expect(Number(outputBalance?.onHandQuantity)).toBe(2.5);
    onHand = 10;
    quarantined = 7;
    await expectBalanceState(runtime, ids, { onHand: 10, reserved: 0, quarantined: 7 });

    // Reversing the earliest q10 receipt would leave quarantined 7 above
    // onHand 0, so the reversal fails and rolls back, keeping state unchanged.
    await expectDbError(
      () =>
        reverseMovement(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('reverse-receipt'),
          movementId: receipt,
        }),
      { code: '23514', constraint: 'reversal_would_go_negative' },
    );
    await expectBalanceState(runtime, ids, { onHand: 10, reserved: 0, quarantined: 7 });

    // A reversal that keeps invariants in the black succeeds (latest receipt).
    const lastReceipt = await postMovement(runtime, {
      ...movementKey('receipt-reversible'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 1,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    onHand = 11;
    await expectBalanceState(runtime, ids, { onHand: 11, reserved: 0, quarantined: 7 });
    const reversal = await reverseMovement(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('reverse-last-receipt'),
      movementId: lastReceipt,
    });
    expect(reversal).toBeTruthy();
    onHand = 10;
    await expectBalanceState(runtime, ids, { onHand: 10, reserved: 0, quarantined: 7 });

    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('enforces quarantine invariants and balance CHECKs', async () => {
    const f = await setupInventoryOrg(runtime);
    const ids = {
      orgId: f.org.id,
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
    };
    await postMovement(runtime, {
      ...movementKey('quarantine-receipt'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 5,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      destinationState: 'QUARANTINED',
    });
    await expectBalanceState(runtime, ids, {
      onHand: 5,
      reserved: 0,
      quarantined: 5,
    });
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('reserve-quarantined'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: 1,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );

    // Add on-hand stock so HOLD has available quantity to quarantine.
    await postMovement(runtime, {
      ...movementKey('hold-onhand-seed'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 5,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    await expectBalanceState(runtime, ids, {
      onHand: 10,
      reserved: 0,
      quarantined: 5,
    });

    await postMovement(runtime, {
      ...movementKey('hold'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'QUARANTINE_HOLD',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      destinationState: 'QUARANTINED',
    });
    await expectDbError(
      () =>
        postMovement(runtime, {
          ...movementKey('hold-excess'),
          orgId: f.org.id,
          actorId: f.actor.id,
          movementType: 'QUARANTINE_HOLD',
          quantity: 5,
          productId: f.product.id,
          sourceWarehouseId: f.warehouse.id,
          sourceLocationId: f.location.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
          destinationState: 'QUARANTINED',
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );

    await postMovement(runtime, {
      ...movementKey('release'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'QUARANTINE_RELEASE',
      quantity: 1,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      sourceState: 'QUARANTINED',
    });
    await expectDbError(
      () =>
        postMovement(runtime, {
          ...movementKey('release-excess'),
          orgId: f.org.id,
          actorId: f.actor.id,
          movementType: 'QUARANTINE_RELEASE',
          quantity: 100,
          productId: f.product.id,
          sourceWarehouseId: f.warehouse.id,
          sourceLocationId: f.location.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
          sourceState: 'QUARANTINED',
        }),
      { code: '23514', constraint: 'insufficient_quarantined_stock' },
    );

    const balance = await getBalance(runtime, ids);
    const balanceId = await runtime.query<{ id: string }>(
      `SELECT "id" FROM "StockBalance" WHERE "organizationId" = $1 AND "productId" = $2`,
      [f.org.id, f.product.id],
    );
    await expectDbError(
      () =>
        owner.query(
          `UPDATE "StockBalance"
           SET "reservedQuantity" = "onHandQuantity", "quarantinedQuantity" = 1
           WHERE "id" = $1`,
          [balanceId.rows[0]?.id],
        ),
      { code: '23514', constraint: 'StockBalance_reservation_within_on_hand' },
    );
    expect(balance).toBeDefined();
  });

  it('enforces structural integrity, partial uniques, tracking rules, shape and append-only', async () => {
    const f = await setupInventoryOrg(runtime, { trackLots: true });
    const lotA = await createProductLot(runtime, {
      organizationId: f.org.id,
      productId: f.product.id,
    });
    const lotB = await createProductLot(runtime, {
      organizationId: f.org.id,
      productId: f.product.id,
    });
    await postMovement(runtime, {
      ...movementKey('lot-receipt'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 2,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      destinationLotId: lotA.id,
    });
    // Same-lot unique (owner direct insert) and lot/no-lot coexistence.
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockBalance"
             ("organizationId", "productId", "warehouseId", "storageLocationId", "lotId",
              "onHandQuantity", "reservedQuantity", "quarantinedQuantity")
           VALUES ($1, $2, $3, $4, $5, 1, 0, 0)`,
          [f.org.id, f.product.id, f.warehouse.id, f.location.id, lotA.id],
        ),
      { code: '23505', constraint: 'StockBalance_with_lot_uq' },
    );
    // Lot-tracked product rejects missing lot on balance, movement, reservation.
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockBalance"
             ("organizationId", "productId", "warehouseId", "storageLocationId",
              "onHandQuantity", "reservedQuantity", "quarantinedQuantity")
           VALUES ($1, $2, $3, $4, 1, 0, 0)`,
          [f.org.id, f.product.id, f.warehouse.id, f.location.id],
        ),
      { code: '23514', constraint: 'balance_lot_tracking_invalid' },
    );
    await expectDbError(
      () =>
        postMovement(runtime, {
          ...movementKey('missing-lot'),
          orgId: f.org.id,
          actorId: f.actor.id,
          movementType: 'RECEIPT',
          quantity: 1,
          productId: f.product.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
        }),
      { code: '23514', constraint: 'movement_lot_tracking_invalid' },
    );
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockReservation"
             ("organizationId", "productId", "warehouseId", "storageLocationId",
              "quantity", "createdByUserId")
           VALUES ($1, $2, $3, $4, 1, $5)`,
          [f.org.id, f.product.id, f.warehouse.id, f.location.id, f.actor.id],
        ),
      { code: '23514', constraint: 'balance_lot_tracking_invalid' },
    );

    // Non-lot product: no-lot partial unique and rejecting a lotId.
    const f2 = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('no-lot-receipt'),
      orgId: f2.org.id,
      actorId: f2.actor.id,
      movementType: 'RECEIPT',
      quantity: 1,
      productId: f2.product.id,
      destinationWarehouseId: f2.warehouse.id,
      destinationLocationId: f2.location.id,
    });
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockBalance"
             ("organizationId", "productId", "warehouseId", "storageLocationId",
              "onHandQuantity", "reservedQuantity", "quarantinedQuantity")
           VALUES ($1, $2, $3, $4, 1, 0, 0)`,
          [f2.org.id, f2.product.id, f2.warehouse.id, f2.location.id],
        ),
      { code: '23505', constraint: 'StockBalance_no_lot_uq' },
    );
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockBalance"
             ("organizationId", "productId", "warehouseId", "storageLocationId", "lotId",
              "onHandQuantity", "reservedQuantity", "quarantinedQuantity")
           VALUES ($1, $2, $3, $4, $5, 1, 0, 0)`,
          [
            f2.org.id,
            f2.product.id,
            f2.warehouse.id,
            f2.location.id,
            crypto.randomUUID(),
          ],
        ),
      { code: '23514', constraint: 'balance_lot_tracking_invalid' },
    );

    // Shape matrix validation.
    const shapeCases: Array<{
      name: string;
      input: Parameters<typeof postMovement>[1];
      constraint: string;
    }> = [
      {
        name: 'receipt with source',
        input: {
          ...movementKey('shape'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'RECEIPT',
          quantity: 1,
          productId: f2.product.id,
          sourceWarehouseId: f2.warehouse.id,
          sourceLocationId: f2.location.id,
          destinationWarehouseId: f2.warehouse.id,
          destinationLocationId: f2.location.id,
        },
        constraint: 'movement_shape_invalid',
      },
      {
        name: 'issue without source',
        input: {
          ...movementKey('shape'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'ISSUE',
          quantity: 1,
          productId: f2.product.id,
        },
        constraint: 'movement_shape_invalid',
      },
      {
        name: 'hold different locations',
        input: {
          ...movementKey('shape'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'QUARANTINE_HOLD',
          quantity: 1,
          productId: f2.product.id,
          sourceWarehouseId: f2.warehouse.id,
          sourceLocationId: f2.location.id,
          destinationWarehouseId: f2.warehouse.id,
          destinationLocationId: f2.location.id,
          destinationState: 'ON_HAND',
        },
        constraint: 'movement_shape_invalid',
      },
      {
        name: 'hold wrong destination state',
        input: {
          ...movementKey('shape'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'QUARANTINE_HOLD',
          quantity: 1,
          productId: f2.product.id,
          sourceWarehouseId: f2.warehouse.id,
          sourceLocationId: f2.location.id,
          destinationWarehouseId: f2.warehouse.id,
          destinationLocationId: f2.location.id,
          destinationState: 'ON_HAND',
        },
        constraint: 'movement_shape_invalid',
      },
      {
        name: 'release without source state',
        input: {
          ...movementKey('shape'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'QUARANTINE_RELEASE',
          quantity: 1,
          productId: f2.product.id,
          sourceWarehouseId: f2.warehouse.id,
          sourceLocationId: f2.location.id,
          destinationWarehouseId: f2.warehouse.id,
          destinationLocationId: f2.location.id,
          sourceState: 'ON_HAND',
        },
        constraint: 'movement_shape_invalid',
      },
    ];
    for (const testCase of shapeCases) {
      await expectDbError(() => postMovement(runtime, testCase.input), {
        code: '23514',
        constraint: testCase.constraint,
      });
    }
    await expectDbError(
      () =>
        postMovement(runtime, {
          ...movementKey('shape'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'REVERSAL' as any,
          quantity: 1,
          productId: f2.product.id,
        }),
      {
        code: '23514',
        constraint: 'movement_type_requires_dedicated_function',
      },
    );

    // Cross-tenant / cross-product references fail with FK errors.
    const other = await setupInventoryOrg(runtime);
    await expectDbError(
      () =>
        postMovement(runtime, {
          ...movementKey('cross-tenant-product'),
          orgId: f2.org.id,
          actorId: f2.actor.id,
          movementType: 'RECEIPT',
          quantity: 1,
          productId: other.product.id,
          destinationWarehouseId: f2.warehouse.id,
          destinationLocationId: f2.location.id,
        }),
      { code: '23503' },
    );
    await expectDbError(
      () =>
        postMovement(runtime, {
          ...movementKey('cross-lot'),
          orgId: f.org.id,
          actorId: f.actor.id,
          movementType: 'RECEIPT',
          quantity: 1,
          productId: f.product.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
          destinationLotId: crypto.randomUUID(),
        }),
      { code: '23503' },
    );

    // Movement CHECKs and occurredAt server-set (owner insert bypasses runtime ACL).
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockMovement"
             ("organizationId", "occurredAt", "movementType", "quantity", "productId",
              "baseUnitId", "destinationWarehouseId", "destinationLocationId", "actorUserId",
              "operation", "idempotencyKey")
           VALUES ($1, '2000-01-01T00:00:00Z', 'RECEIPT', 0, $2, $3, $4, $5, $6,
                   'owner-test', $7)`,
          [
            f2.org.id,
            f2.product.id,
            f2.unit.id,
            f2.warehouse.id,
            f2.location.id,
            f2.actor.id,
            key('owner-movement'),
          ],
        ),
      { code: '23514', constraint: 'StockMovement_quantity_positive' },
    );
    const directMovement = await owner.query<{ id: string; occurredAt: string }>(
      `INSERT INTO "StockMovement"
         ("organizationId", "occurredAt", "movementType", "quantity", "productId",
          "baseUnitId", "destinationWarehouseId", "destinationLocationId", "actorUserId",
          "operation", "idempotencyKey")
       VALUES ($1, '2000-01-01T00:00:00Z', 'RECEIPT', 1, $2, $3, $4, $5, $6,
               'owner-test', $7)
       RETURNING "id", "occurredAt"::text`,
      [
        f2.org.id,
        f2.product.id,
        f2.unit.id,
        f2.warehouse.id,
        f2.location.id,
        f2.actor.id,
        key('owner-movement'),
      ],
    );
    expect(new Date(directMovement.rows[0]?.occurredAt ?? '').getUTCFullYear()).toBeGreaterThan(
      2020,
    );

    // Seed rows in the two other ledgers so row-level owner UPDATE/DELETE
    // triggers are exercised (they are FOR EACH ROW).
    await createReservation(runtime, {
      ...movementKey('ledger-event-seed'),
      orgId: f2.org.id,
      actorId: f2.actor.id,
      productId: f2.product.id,
      warehouseId: f2.warehouse.id,
      locationId: f2.location.id,
      quantity: 1,
    });
    const fSerialLedger = await setupInventoryOrg(runtime, {
      trackLots: true,
      trackSerials: true,
    });
    const serialLedgerLot = await createProductLot(runtime, {
      organizationId: fSerialLedger.org.id,
      productId: fSerialLedger.product.id,
    });
    const serialLedgerSerial = await createProductSerial(runtime, {
      organizationId: fSerialLedger.org.id,
      productId: fSerialLedger.product.id,
      lotId: serialLedgerLot.id,
    });
    await postMovement(runtime, {
      ...movementKey('ledger-serial-seed'),
      orgId: fSerialLedger.org.id,
      actorId: fSerialLedger.actor.id,
      movementType: 'RECEIPT',
      quantity: 1,
      productId: fSerialLedger.product.id,
      destinationWarehouseId: fSerialLedger.warehouse.id,
      destinationLocationId: fSerialLedger.location.id,
      destinationLotId: serialLedgerLot.id,
      serialIds: [serialLedgerSerial.id],
    });

    // Append-only ledgers: runtime lacks DML (42501) and owner gets 55000.
    const ledgerTables = [
      'StockMovement',
      'StockMovementSerial',
      'StockReservationEvent',
    ] as const;
    for (const table of ledgerTables) {
      await expectDbError(
        () => runtime.query(`UPDATE "${table}" SET "organizationId" = "organizationId"`),
        { code: '42501' },
      );
      await expectDbError(
        () => owner.query(`UPDATE "${table}" SET "organizationId" = "organizationId"`),
        { code: '55000', constraint: 'inventory_ledger_append_only' },
      );
      await expectDbError(
        () => owner.query(`DELETE FROM "${table}"`),
        { code: '55000', constraint: 'inventory_ledger_append_only' },
      );
    }

    // Balance column CHECKs on owner writes.
    const f3 = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('check-seed'),
      orgId: f3.org.id,
      actorId: f3.actor.id,
      movementType: 'RECEIPT',
      quantity: 5,
      productId: f3.product.id,
      destinationWarehouseId: f3.warehouse.id,
      destinationLocationId: f3.location.id,
    });
    for (const [column, value, constraint] of [
      ['onHandQuantity', -1, 'StockBalance_on_hand_nonnegative'],
      ['reservedQuantity', -1, 'StockBalance_reserved_nonnegative'],
      ['quarantinedQuantity', -1, 'StockBalance_quarantined_nonnegative'],
    ] as const) {
      await expectDbError(
        () =>
          owner.query(
            `UPDATE "StockBalance" SET "${column}" = $1
             WHERE "organizationId" = $2 AND "productId" = $3`,
            [value, f3.org.id, f3.product.id],
          ),
        { code: '23514', constraint },
      );
    }
  });

  it('enforces reversal rules, serial guards and transfer undo atomicity', async () => {
    const f = await setupInventoryOrg(runtime);
    const receiptKey = movementKey('receipt');
    const receiptId = await postMovement(runtime, {
      ...receiptKey,
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 5,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    const reverseKey = movementKey('reverse');
    const reversalId = await reverseMovement(runtime, {
      ...reverseKey,
      orgId: f.org.id,
      actorId: f.actor.id,
      movementId: receiptId,
    });
    // Same idempotency key/payload returns the stored reversal.
    await expect(
      reverseMovement(runtime, {
        ...reverseKey,
        orgId: f.org.id,
        actorId: f.actor.id,
        movementId: receiptId,
      }),
    ).resolves.toBe(reversalId);
    // Second reversal with a fresh key hits the partial unique index.
    await expectDbError(
      () =>
        reverseMovement(runtime, {
          ...movementKey('reverse-again'),
          orgId: f.org.id,
          actorId: f.actor.id,
          movementId: receiptId,
        }),
      { code: '23505', constraint: 'StockMovement_reversal_uq' },
    );
    // Reversal of a reversal is rejected.
    await expectDbError(
      () =>
        reverseMovement(runtime, {
          ...movementKey('reverse-reversal'),
          orgId: f.org.id,
          actorId: f.actor.id,
          movementId: reversalId,
        }),
      { code: '23514', constraint: 'movement_not_reversible' },
    );

    // Negative-balance rejection: reverse a receipt after its stock was issued.
    const fNeg = await setupInventoryOrg(runtime);
    const receipt2 = await postMovement(runtime, {
      ...movementKey('receipt-neg'),
      orgId: fNeg.org.id,
      actorId: fNeg.actor.id,
      movementType: 'RECEIPT',
      quantity: 2,
      productId: fNeg.product.id,
      destinationWarehouseId: fNeg.warehouse.id,
      destinationLocationId: fNeg.location.id,
    });
    await postMovement(runtime, {
      ...movementKey('issue-neg'),
      orgId: fNeg.org.id,
      actorId: fNeg.actor.id,
      movementType: 'ISSUE',
      quantity: 2,
      productId: fNeg.product.id,
      sourceWarehouseId: fNeg.warehouse.id,
      sourceLocationId: fNeg.location.id,
    });
    await expectDbError(
      () =>
        reverseMovement(runtime, {
          ...movementKey('reverse-neg'),
          orgId: fNeg.org.id,
          actorId: fNeg.actor.id,
          movementId: receipt2,
        }),
      { code: '23514', constraint: 'reversal_would_go_negative' },
    );
    await expectZeroReconciliation(runtime, fNeg.org.id);

    // Reservation-linked issue reversal does not resurrect the reservation.
    const fRes = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('receipt-res'),
      orgId: fRes.org.id,
      actorId: fRes.actor.id,
      movementType: 'RECEIPT',
      quantity: 4,
      productId: fRes.product.id,
      destinationWarehouseId: fRes.warehouse.id,
      destinationLocationId: fRes.location.id,
    });
    const reservationId = await createReservation(runtime, {
      ...movementKey('res'),
      orgId: fRes.org.id,
      actorId: fRes.actor.id,
      productId: fRes.product.id,
      warehouseId: fRes.warehouse.id,
      locationId: fRes.location.id,
      quantity: 3,
    });
    const consumedMovement = await consumeReservation(runtime, {
      ...movementKey('consume'),
      orgId: fRes.org.id,
      actorId: fRes.actor.id,
      reservationId,
      quantity: 3,
    });
    await reverseMovement(runtime, {
      ...movementKey('reverse-issue'),
      orgId: fRes.org.id,
      actorId: fRes.actor.id,
      movementId: consumedMovement,
    });
    const resRow = await runtime.query<{ status: string; quantityConsumed: string }>(
      `SELECT "status"::text, "quantityConsumed"::text FROM "StockReservation" WHERE "id" = $1`,
      [reservationId],
    );
    expect(resRow.rows[0]?.status).toBe('CONSUMED');
    expect(Number(resRow.rows[0]?.quantityConsumed)).toBe(3);
    const resBalance = await getBalance(runtime, {
      orgId: fRes.org.id,
      productId: fRes.product.id,
      warehouseId: fRes.warehouse.id,
      locationId: fRes.location.id,
    });
    expect(Number(resBalance?.onHandQuantity)).toBe(4);
    expect(Number(resBalance?.reservedQuantity)).toBe(0);

    // Serial transitions and terminal SCRAPPED reversal rejection.
    const fSerial = await setupInventoryOrg(runtime, {
      trackLots: true,
      trackSerials: true,
    });
    const serialLot = await createProductLot(runtime, {
      organizationId: fSerial.org.id,
      productId: fSerial.product.id,
    });
    const serial = await createProductSerial(runtime, {
      organizationId: fSerial.org.id,
      productId: fSerial.product.id,
      lotId: serialLot.id,
    });
    const serialReceipt = await postMovement(runtime, {
      ...movementKey('serial-receipt'),
      orgId: fSerial.org.id,
      actorId: fSerial.actor.id,
      movementType: 'RECEIPT',
      quantity: 1,
      productId: fSerial.product.id,
      destinationWarehouseId: fSerial.warehouse.id,
      destinationLocationId: fSerial.location.id,
      destinationLotId: serialLot.id,
      serialIds: [serial.id],
    });
    const statusAfterReceipt = await runtime.query<{ status: string }>(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id" = $1`,
      [serial.id],
    );
    expect(statusAfterReceipt.rows[0]?.status).toBe('IN_STOCK');
    const serialScrap = await postMovement(runtime, {
      ...movementKey('serial-scrap'),
      orgId: fSerial.org.id,
      actorId: fSerial.actor.id,
      movementType: 'SCRAP',
      quantity: 1,
      productId: fSerial.product.id,
      sourceWarehouseId: fSerial.warehouse.id,
      sourceLocationId: fSerial.location.id,
      sourceLotId: serialLot.id,
      serialIds: [serial.id],
    });
    // A movement that ended in a terminal serial status is never reversible.
    await expectDbError(
      () =>
        reverseMovement(runtime, {
          ...movementKey('reverse-serial-scrap'),
          orgId: fSerial.org.id,
          actorId: fSerial.actor.id,
          movementId: serialScrap,
        }),
      { code: '23514', constraint: 'serial_reversal_terminal' },
    );
    // An earlier movement is blocked because the serial's current status
    // differs from the link's original statusAfter.
    await expectDbError(
      () =>
        reverseMovement(runtime, {
          ...movementKey('reverse-serial-receipt'),
          orgId: fSerial.org.id,
          actorId: fSerial.actor.id,
          movementId: serialReceipt,
        }),
      { code: '23514', constraint: 'serial_status_link_mismatch' },
    );

    // Transfer cancel dispatch, TRANSFER_IN reversal restores residue, group undo atomicity.
    const fTransfer = await setupInventoryOrg(runtime);
    const whB = await createWarehouse(runtime, {
      organizationId: fTransfer.org.id,
      siteId: fTransfer.site.id,
    });
    const zoneB = await getWarehouseZoneByCode(
      runtime,
      fTransfer.org.id,
      whB.id,
      'DEFAULT',
    );
    const locB = await createStorageLocation(runtime, {
      organizationId: fTransfer.org.id,
      warehouseId: whB.id,
      warehouseZoneId: zoneB.id,
    });
    await postMovement(runtime, {
      ...movementKey('transfer-seed'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'RECEIPT',
      quantity: 5,
      productId: fTransfer.product.id,
      destinationWarehouseId: fTransfer.warehouse.id,
      destinationLocationId: fTransfer.location.id,
    });
    const cancelGroup = crypto.randomUUID();
    const cancelOut = await postMovement(runtime, {
      ...movementKey('cancel-out'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'TRANSFER_OUT',
      quantity: 2,
      productId: fTransfer.product.id,
      sourceWarehouseId: fTransfer.warehouse.id,
      sourceLocationId: fTransfer.location.id,
      transferGroupId: cancelGroup,
    });
    await reverseMovement(runtime, {
      ...movementKey('cancel-out-reverse'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementId: cancelOut,
    });
    const cancelResidue = await runtime.query<{ residue: string }>(
      `SELECT residue::text FROM "stock_in_transit" WHERE "transferGroupId" = $1`,
      [cancelGroup],
    );
    expect(Number(cancelResidue.rows[0]?.residue)).toBe(0);

    const group = crypto.randomUUID();
    const out = await postMovement(runtime, {
      ...movementKey('group-out'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'TRANSFER_OUT',
      quantity: 3,
      productId: fTransfer.product.id,
      sourceWarehouseId: fTransfer.warehouse.id,
      sourceLocationId: fTransfer.location.id,
      transferGroupId: group,
    });
    const inn = await postMovement(runtime, {
      ...movementKey('group-in'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'TRANSFER_IN',
      quantity: 3,
      productId: fTransfer.product.id,
      destinationWarehouseId: whB.id,
      destinationLocationId: locB.id,
      transferGroupId: group,
    });
    await reverseMovement(runtime, {
      ...movementKey('reverse-in'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementId: inn,
    });
    const residueAfterInReverse = await runtime.query<{ residue: string }>(
      `SELECT residue::text FROM "stock_in_transit" WHERE "transferGroupId" = $1`,
      [group],
    );
    expect(Number(residueAfterInReverse.rows[0]?.residue)).toBe(3);
    // Repost the leg and undo both atomically via reverse_transfer_group.
    await postMovement(runtime, {
      ...movementKey('group-in-2'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'TRANSFER_IN',
      quantity: 3,
      productId: fTransfer.product.id,
      destinationWarehouseId: whB.id,
      destinationLocationId: locB.id,
      transferGroupId: group,
    });
    const beforeUndo = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement"
       WHERE "reversalOfMovementId" = $1 AND "movementType" = 'REVERSAL'`,
      [inn],
    );
    const undoKey = movementKey('undo-group');
    const undone = await runtime.query<{ ids: string[] }>(
      `SELECT public."reverse_transfer_group"($1, $2, $3, $4, $5) AS ids`,
      [fTransfer.org.id, fTransfer.actor.id, undoKey.key, undoKey.hash, group],
    );
    expect(undone.rows[0]?.ids).toHaveLength(2);
    const finalResidue = await runtime.query<{ residue: string }>(
      `SELECT residue::text FROM "stock_in_transit" WHERE "transferGroupId" = $1`,
      [group],
    );
    expect(Number(finalResidue.rows[0]?.residue)).toBe(0);
    expect(beforeUndo.rows[0]?.count).toBe('1');
    await expectZeroReconciliation(runtime, fTransfer.org.id);

    // Atomic failure: destination stock consumed -> reverse_transfer_group does nothing.
    const group2 = crypto.randomUUID();
    await postMovement(runtime, {
      ...movementKey('atomic-out'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'TRANSFER_OUT',
      quantity: 1,
      productId: fTransfer.product.id,
      sourceWarehouseId: fTransfer.warehouse.id,
      sourceLocationId: fTransfer.location.id,
      transferGroupId: group2,
    });
    await postMovement(runtime, {
      ...movementKey('atomic-in'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'TRANSFER_IN',
      quantity: 1,
      productId: fTransfer.product.id,
      destinationWarehouseId: whB.id,
      destinationLocationId: locB.id,
      transferGroupId: group2,
    });
    await postMovement(runtime, {
      ...movementKey('atomic-consume'),
      orgId: fTransfer.org.id,
      actorId: fTransfer.actor.id,
      movementType: 'ISSUE',
      quantity: 1,
      productId: fTransfer.product.id,
      sourceWarehouseId: whB.id,
      sourceLocationId: locB.id,
    });
    const movementsBefore = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement" WHERE "transferGroupId" = $1`,
      [group2],
    );
    await expectDbError(
      () =>
        runtime.query(
          `SELECT public."reverse_transfer_group"($1, $2, $3, $4, $5)`,
          [
            fTransfer.org.id,
            fTransfer.actor.id,
            ...Object.values(movementKey('atomic-fail')),
            group2,
          ],
        ),
      { code: '23514', constraint: 'reversal_would_go_negative' },
    );
    const movementsAfter = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement" WHERE "transferGroupId" = $1`,
      [group2],
    );
    expect(movementsAfter.rows[0]?.count).toBe(movementsBefore.rows[0]?.count);
    await expectZeroReconciliation(runtime, fTransfer.org.id);
    expect(out).toBeTruthy();
  });

  it('enforces idempotency semantics including concurrent same-key and payload-mismatch races', async () => {
    const f = await setupInventoryOrg(runtime);
    const firstKey = movementKey('idem');
    const firstInput = {
      ...firstKey,
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT' as const,
      quantity: 3,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    };
    const id1 = await postMovement(runtime, firstInput);
    const id2 = await postMovement(runtime, firstInput);
    expect(id2).toBe(id1);
    const movementCount = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement" WHERE "idempotencyKey" = $1`,
      [firstKey.key],
    );
    expect(movementCount.rows[0]?.count).toBe('1');

    await expectDbError(
      () =>
        postMovement(runtime, {
          ...firstInput,
          hash: hashPayload({ different: true }),
          quantity: 4,
        }),
      { code: '23514', constraint: 'idempotency_payload_mismatch' },
    );

    // 10 concurrent same-key/same-payload posts -> one movement, all return it.
    const concKey = movementKey('concurrent-same');
    const concInput = {
      ...concKey,
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT' as const,
      quantity: 2,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    };
    const sameResults = await Promise.all(
      Array.from({ length: 10 }, () => postMovement(runtime, concInput)),
    );
    expect(new Set(sameResults).size).toBe(1);
    const concMovementCount = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement" WHERE "idempotencyKey" = $1`,
      [concKey.key],
    );
    expect(concMovementCount.rows[0]?.count).toBe('1');
    const concRecord = await runtime.query<{
      status: string;
      responseId: string;
      expiresDeltaDays: string;
    }>(
      `SELECT "status"::text, "responseId",
              extract(day FROM ("expiresAt" - "completedAt"))::text AS "expiresDeltaDays"
       FROM "IdempotencyRecord" WHERE "idempotencyKey" = $1`,
      [concKey.key],
    );
    expect(concRecord.rows[0]).toEqual({
      status: 'COMPLETED',
      responseId: sameResults[0],
      expiresDeltaDays: '365',
    });

    // 10 concurrent same-key/different-payload -> one success, nine mismatches.
    const raceKey = movementKey('concurrent-diff');
    const raceResults = await Promise.allSettled(
      Array.from({ length: 10 }, (_, index) =>
        postMovement(runtime, {
          ...raceKey,
          orgId: f.org.id,
          actorId: f.actor.id,
          movementType: 'RECEIPT',
          quantity: 1,
          productId: f.product.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
          businessReferenceId: `race-${index}`,
          hash: hashPayload({ index }),
        }),
      ),
    );
    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const rejected = raceResults.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(9);
    for (const result of rejected) {
      if (result.status === 'rejected') {
        expect((result.reason as { code?: string }).code).toBe('23514');
        expect((result.reason as { constraint?: string }).constraint).toBe(
          'idempotency_payload_mismatch',
        );
      }
    }
    const raceMovementCount = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement" WHERE "idempotencyKey" = $1`,
      [raceKey.key],
    );
    expect(raceMovementCount.rows[0]?.count).toBe('1');

    // Multi-leg production idempotency and legNo uniqueness.
    const prodKey = movementKey('prod-idem');
    const prodInput = {
      ...prodKey,
      orgId: f.org.id,
      actorId: f.actor.id,
      productionGroupId: crypto.randomUUID(),
      consumptions: [
        {
          quantity: '1',
          productId: f.product.id,
          sourceWarehouseId: f.warehouse.id,
          sourceLocationId: f.location.id,
        },
      ],
      outputs: [
        {
          quantity: '1',
          productId: f.product.id,
          destinationWarehouseId: f.warehouse.id,
          destinationLocationId: f.location.id,
        },
      ],
    };
    const idsA = await postProduction(runtime, prodInput);
    const idsB = await postProduction(runtime, prodInput);
    expect(idsB).toEqual(idsA);
    expect(idsA).toHaveLength(2);
    const prodMoves = await runtime.query<{ legNo: number }>(
      `SELECT "legNo" FROM "StockMovement" WHERE "idempotencyKey" = $1 ORDER BY "legNo"`,
      [prodKey.key],
    );
    expect(prodMoves.rows.map((r) => r.legNo)).toEqual([0, 1]);
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockMovement"
             ("organizationId", "movementType", "quantity", "productId", "baseUnitId",
              "destinationWarehouseId", "destinationLocationId", "actorUserId",
              "operation", "idempotencyKey", "legNo")
           VALUES ($1, 'RECEIPT', 1, $2, $3, $4, $5, $6, 'post_production', $7, 0)`,
          [
            f.org.id,
            f.product.id,
            f.unit.id,
            f.warehouse.id,
            f.location.id,
            f.actor.id,
            prodKey.key,
          ],
        ),
      { code: '23505' },
    );

    const processing = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "IdempotencyRecord" WHERE "status" = 'PROCESSING'`,
    );
    expect(processing.rows[0]?.count).toBe('0');
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('enforces post_production payload validation', async () => {
    const f = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('prod-payload-seed'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 10,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    const output = {
      quantity: '1',
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    };
    const consumption = {
      quantity: '1',
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
    };
    const cases: Array<{
      name: string;
      consumptions: unknown;
      outputs: unknown;
      constraint: string;
    }> = [
      {
        name: 'empty consumptions',
        consumptions: [],
        outputs: [output],
        constraint: 'production_payload_invalid',
      },
      {
        name: 'empty outputs',
        consumptions: [consumption],
        outputs: [],
        constraint: 'production_payload_invalid',
      },
      {
        name: 'negative quantity',
        consumptions: [{ ...consumption, quantity: '-1' }],
        outputs: [output],
        constraint: 'movement_quantity_invalid',
      },
      {
        name: 'non-numeric quantity',
        consumptions: [{ ...consumption, quantity: 'abc' }],
        outputs: [output],
        constraint: 'production_payload_invalid',
      },
      {
        name: 'missing productId',
        consumptions: [{ ...consumption, productId: undefined }],
        outputs: [output],
        constraint: 'production_payload_invalid',
      },
      {
        name: 'unknown consumption field',
        consumptions: [{ ...consumption, sneaky: true }],
        outputs: [output],
        constraint: 'production_payload_invalid',
      },
      {
        name: 'unknown output field',
        consumptions: [consumption],
        outputs: [{ ...output, extraField: 'nope' }],
        constraint: 'production_payload_invalid',
      },
      {
        name: 'duplicate consumption line for same key',
        consumptions: [consumption, { ...consumption }],
        outputs: [output],
        constraint: 'production_payload_invalid',
      },
    ];
    for (const testCase of cases) {
      await expectDbError(
        () =>
          postProduction(runtime, {
            ...movementKey('prod-invalid'),
            orgId: f.org.id,
            actorId: f.actor.id,
            productionGroupId: crypto.randomUUID(),
            consumptions: testCase.consumptions,
            outputs: testCase.outputs,
          }),
        { code: '23514', constraint: testCase.constraint },
      );
    }
    // Failed postings leave no movement/audit/idempotency residue.
    const failedKeys = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "IdempotencyRecord"
       WHERE "organizationId" = $1 AND "operation" = 'post_production'`,
      [f.org.id],
    );
    expect(failedKeys.rows[0]?.count).toBe('0');
  });
});


