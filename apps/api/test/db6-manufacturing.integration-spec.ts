// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import {
  createOwnerPool,
  createProduct,
  createProductLot,
  createProductSerial,
  createRuntimePool,
  createRole,
  getCatalogPermissionCodes,
  getRolePermissionCodes,
} from './helpers/db.js';
import {
  DB6_PERMISSIONS,
  activateBillOfMaterial,
  addBillOfMaterialLine,
  archiveBillOfMaterial,
  createActor,
  createBillOfMaterial,
  createProductionOrder,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  postProductionOrder,
  recordProductionComponent,
  reverseProductionOrder,
  setupInventoryOrg,
} from './helpers/inventory.js';

type ComponentSpec = {
  trackLots?: boolean;
  trackSerials?: boolean;
  productType?: 'RAW_MATERIAL' | 'SEMI_FINISHED' | 'FINISHED_GOOD' | 'PACKAGING';
};

describe('DB-6 manufacturing (runtime)', () => {
  let owner: Pool;
  let runtime: Pool;

  beforeAll(() => {
    owner = createOwnerPool();
    runtime = createRuntimePool();
  });

  afterAll(async () => {
    await runtime.end();
    await owner.end();
  });

  const rand = () => Math.random().toString(16).slice(2, 8);

  async function makeFixture(options: {
    outputTrackLots?: boolean;
    outputTrackSerials?: boolean;
    components?: ComponentSpec[];
  } = {}) {
    const fx = await setupInventoryOrg(owner, {
      permissions: DB6_PERMISSIONS,
      trackLots: options.outputTrackLots ?? false,
      trackSerials: options.outputTrackSerials ?? false,
    });
    const specs = options.components ?? [{}];
    const comps: Array<{ id: string; sku: string; trackLots: boolean; trackSerials: boolean }> = [];
    for (const spec of specs) {
      const p = await createProduct(owner, {
        organizationId: fx.org.id,
        baseUnitId: fx.unit.id,
        productType: spec.productType ?? 'RAW_MATERIAL',
        trackLots: spec.trackLots ?? false,
        trackSerials: spec.trackSerials ?? false,
      });
      comps.push({
        ...p,
        trackLots: spec.trackLots ?? false,
        trackSerials: spec.trackSerials ?? false,
      });
    }
    return { fx, output: fx.product, comps };
  }

  async function seedStock(
    fx: any,
    productId: string,
    qty: string | number,
    opts: { lotId?: string | null; serialIds?: string[] | null } = {},
  ): Promise<string> {
    const mk = movementKey('seed');
    const movementId = await postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: mk.key,
      hash: mk.hash,
      movementType: 'RECEIPT',
      quantity: qty,
      productId,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationLotId: opts.lotId ?? null,
      destinationState: 'ON_HAND',
      serialIds: opts.serialIds ?? null,
    });
    // I1-A: production consumption requires valid ProductCost basis. Seed a deterministic
    // weighted-average cost for test fixtures that use inventory receipt movements.
    await owner.query(
      `INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue")
       VALUES ($1,$2,10,10,$3::numeric,($3::numeric * 10))
       ON CONFLICT ("organizationId","productId") DO UPDATE SET
         "totalQty" = "ProductCost"."totalQty" + EXCLUDED."totalQty",
         "totalValue" = "ProductCost"."totalValue" + EXCLUDED."totalValue",
         "averageCost" = CASE WHEN ("ProductCost"."totalQty" + EXCLUDED."totalQty") > 0
           THEN ("ProductCost"."totalValue" + EXCLUDED."totalValue") / ("ProductCost"."totalQty" + EXCLUDED."totalQty")
           ELSE 0 END,
         "lastReceiptCost" = 10,
         "updatedAt" = CURRENT_TIMESTAMP`,
      [fx.org.id, productId, String(qty)],
    );
    return movementId;
  }

  async function seedSerials(
    fx: any,
    productId: string,
    count: number,
    opts: { lotId?: string | null; receipt?: boolean } = {},
  ): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const s = await createProductSerial(owner, {
        organizationId: fx.org.id,
        productId,
        lotId: opts.lotId ?? null,
      });
      ids.push(s.id);
    }
    if (opts.receipt !== false) {
      await seedStock(fx, productId, count, { lotId: opts.lotId ?? null, serialIds: ids });
    }
    return ids;
  }

  async function makeActiveBom(
    fx: any,
    outputProductId: string,
    lines: Array<{ productId: string; qty: string | number; lineNo?: number }>,
    opts: { outputQty?: string | number; bomNumber?: string } = {},
  ): Promise<{ bomId: string; lineIds: string[] }> {
    const bomId = await createBillOfMaterial(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('bom'),
      hash: hashPayload({ bom: rand() }),
      bomNumber: opts.bomNumber ?? `BOM-${rand()}`,
      productId: outputProductId,
      outputQuantity: opts.outputQty ?? '1',
    });
    const lineIds: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      lineIds.push(
        await addBillOfMaterialLine(runtime, {
          orgId: fx.org.id,
          actorId: fx.actor.id,
          key: key('boml'),
          hash: hashPayload({ line: i }),
          bomId,
          lineNo: line.lineNo ?? i + 1,
          componentProductId: line.productId,
          quantity: line.qty,
        }),
      );
    }
    await activateBillOfMaterial(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('boma'),
      hash: hashPayload({ activate: bomId }),
      bomId,
    });
    return { bomId, lineIds };
  }

  async function makeOrder(
    fx: any,
    bomId: string,
    opts: {
      outputLotId?: string | null;
      destinationState?: 'ON_HAND' | 'QUARANTINED';
      orderNumber?: string;
    } = {},
  ): Promise<string> {
    return createProductionOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('mo'),
      hash: hashPayload({ mo: rand() }),
      orderNumber: opts.orderNumber ?? `MO-${rand()}`,
      bomId,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      outputLotId: opts.outputLotId ?? null,
      destinationState: opts.destinationState ?? 'ON_HAND',
    });
  }

  async function orderRow(id: string) {
    const r = await owner.query(
      `SELECT "status"::text AS status, "postedByUserId", "postedAt", "reversedByUserId", "reversedAt",
              "outputMovementId", "outputLotId", "productionGroupId", "productId", "outputQuantity"::text,
              "billOfMaterialId"
       FROM "ProductionOrder" WHERE "id"=$1`,
      [id],
    );
    return r.rows[0];
  }

  async function balanceOf(fx: any, productId: string, lotId?: string | null) {
    return getBalance(runtime, {
      orgId: fx.org.id,
      productId,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
      lotId: lotId ?? null,
    });
  }

  it('BOM lifecycle, versioning, active uniqueness, validation, idempotency and guards', async () => {
    const { fx, output, comps } = await makeFixture();
    const comp = comps[0]!;

    // Create BOM (auto version) + idempotent replay.
    const bk = key('bom');
    const bh = hashPayload({ b: 1 });
    const bomId = await createBillOfMaterial(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: bk,
      hash: bh,
      bomNumber: `BOM-${rand()}`,
      productId: output.id,
      outputQuantity: '2',
      note: 'initial',
    });
    const replayId = await createBillOfMaterial(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: bk,
      hash: bh,
      bomNumber: `BOM-${rand()}`,
      productId: output.id,
      outputQuantity: '2',
      note: 'different payload ignored on replay',
    });
    expect(replayId).toBe(bomId);
    await expect(
      createBillOfMaterial(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: bk,
        hash: hashPayload({ b: 2 }),
        bomNumber: `BOM-${rand()}`,
        productId: output.id,
        outputQuantity: '2',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    let bom = await owner.query(
      `SELECT "status"::text, "version", "outputQuantity"::text, "activatedAt", "activatedByUserId"
       FROM "BillOfMaterial" WHERE "id"=$1`,
      [bomId],
    );
    expect(bom.rows[0]).toMatchObject({
      status: 'DRAFT',
      version: 1,
      outputQuantity: '2.000000',
      activatedAt: null,
      activatedByUserId: null,
    });

    // Validation.
    await expect(
      createBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('bomq'), hash: hashPayload({ q: 0 }),
        bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '0',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_quantity_invalid' });
    await expect(
      createBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('bomn'), hash: hashPayload({ n: 0 }),
        bomNumber: '   ', productId: output.id, outputQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_number_invalid' });
    const inactiveProduct = await createProduct(owner, {
      organizationId: fx.org.id,
      baseUnitId: fx.unit.id,
      status: 'INACTIVE',
    });
    await expect(
      createBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('bomi'), hash: hashPayload({ i: 0 }),
        bomNumber: `BOM-${rand()}`, productId: inactiveProduct.id, outputQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_product_inactive' });

    // Activate with no lines fails.
    const emptyBom = await createBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('bome'), hash: hashPayload({ e: 1 }),
      bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
    });
    await expect(
      activateBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('act0'), hash: hashPayload({ a: 0 }), bomId: emptyBom,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_no_lines' });

    // Lines: self-reference, duplicates, invalid quantity, inactive component.
    await expect(
      addBillOfMaterialLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('self'), hash: hashPayload({ s: 0 }),
        bomId, lineNo: 1, componentProductId: output.id, quantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_self_reference' });
    await expect(
      addBillOfMaterialLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('q0'), hash: hashPayload({ q: 1 }),
        bomId, lineNo: 1, componentProductId: comp.id, quantity: '0',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_line_invalid' });
    await expect(
      addBillOfMaterialLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('ic'), hash: hashPayload({ ic: 1 }),
        bomId, lineNo: 1, componentProductId: inactiveProduct.id, quantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_component_inactive' });
    const lineId = await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('line1'), hash: hashPayload({ l: 1 }),
      bomId, lineNo: 1, componentProductId: comp.id, quantity: '3',
    });
    await expect(
      addBillOfMaterialLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('dup'), hash: hashPayload({ l: 2 }),
        bomId, lineNo: 1, componentProductId: comp.id, quantity: '3',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_line_duplicate' });

    // Duplicate BOM number and same product version increment.
    let dupNumberError: any;
    try {
      const existingNumber = (
        await owner.query(`SELECT "bomNumber" FROM "BillOfMaterial" WHERE "id"=$1`, [bomId])
      ).rows[0].bomNumber as string;
      await createBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('bn'), hash: hashPayload({ bn: 1 }),
        bomNumber: existingNumber, productId: output.id, outputQuantity: '1',
      });
    } catch (error) {
      dupNumberError = error;
    }
    expect(dupNumberError).toMatchObject({ code: '23514', constraint: 'bom_number_exists' });

    // Activate + second version + unique active.
    await expect(
      activateBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('inact'), hash: hashPayload({ ai: 1 }), bomId: emptyBom,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_no_lines' });
    await activateBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('act1'), hash: hashPayload({ a: 1 }), bomId,
    });
    bom = await owner.query(
      `SELECT "status"::text, "activatedAt", "activatedByUserId" FROM "BillOfMaterial" WHERE "id"=$1`,
      [bomId],
    );
    expect(bom.rows[0].status).toBe('ACTIVE');
    expect(bom.rows[0].activatedByUserId).toBe(fx.actor.id);
    expect(bom.rows[0].activatedAt).toBeTruthy();

    // Lines cannot be added after ACTIVE; owner-side guards too.
    await expect(
      addBillOfMaterialLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('la'), hash: hashPayload({ la: 1 }),
        bomId, lineNo: 2, componentProductId: comp.id, quantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_immutable' });
    await expect(
      owner.query(`UPDATE "BillOfMaterial" SET "note"='x' WHERE "id"=$1`, [bomId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_immutable' });
    await expect(
      owner.query(`DELETE FROM "BillOfMaterial" WHERE "id"=$1`, [bomId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_immutable' });
    await expect(
      owner.query(`DELETE FROM "BillOfMaterialLine" WHERE "id"=$1`, [lineId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_immutable' });
    await expect(
      owner.query(`UPDATE "BillOfMaterialLine" SET "quantity"="quantity" WHERE "id"=$1`, [lineId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_immutable' });

    // Second BOM gets version 2 but cannot activate while first is ACTIVE.
    const bom2 = await createBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('bom2'), hash: hashPayload({ b: 2 }),
      bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
    });
    const v2 = await owner.query(`SELECT "version" FROM "BillOfMaterial" WHERE "id"=$1`, [bom2]);
    // bomId = v1, emptyBom = v2, bom2 = v3 for the same output product.
    expect(v2.rows[0].version).toBe(3);
    await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('b2l'), hash: hashPayload({ b2l: 1 }),
      bomId: bom2, lineNo: 1, componentProductId: comp.id, quantity: '1',
    });
    await expect(
      activateBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('a2'), hash: hashPayload({ a: 2 }), bomId: bom2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_active_exists' });

    // Archive first, activate second.
    await archiveBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('arch'), hash: hashPayload({ ar: 1 }), bomId,
    });
    await expect(
      archiveBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('arch2'), hash: hashPayload({ ar: 2 }), bomId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_status_invalid' });
    await expect(
      activateBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('a1b'), hash: hashPayload({ a: 3 }), bomId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_status_invalid' });
    await activateBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('a2ok'), hash: hashPayload({ a: 4 }), bomId: bom2,
    });

    // DRAFT line delete allowed; updating a DRAFT BOM identity is blocked.
    const draftBom = await createBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('dr'), hash: hashPayload({ d: 1 }),
      bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
    });
    const draftLine = await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('drl'), hash: hashPayload({ dl: 1 }),
      bomId: draftBom, lineNo: 1, componentProductId: comp.id, quantity: '1',
    });
    await owner.query(`DELETE FROM "BillOfMaterialLine" WHERE "id"=$1`, [draftLine]);
    await expect(
      owner.query(`UPDATE "BillOfMaterial" SET "version"=99 WHERE "id"=$1`, [draftBom]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_immutable' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('production order drafting, BOM fidelity, lot/serial validation and immutable guards', async () => {
    const { fx, output, comps } = await makeFixture({
      components: [
        { trackLots: true },
        { trackSerials: true, trackLots: true },
        {},
      ],
    });
    const lotComp = comps[0]!;
    const serialComp = comps[1]!;
    const plainComp = comps[2]!;

    const lot = await createProductLot(owner, {
      organizationId: fx.org.id,
      productId: lotComp.id,
      lotNumber: `LOT-${rand()}`,
    });
    const serialLot = await createProductLot(owner, {
      organizationId: fx.org.id,
      productId: serialComp.id,
      lotNumber: `LOT-${rand()}`,
    });
    const compSerials = await seedSerials(fx, serialComp.id, 2, { lotId: serialLot.id });

    // BOM is DRAFT first; order requires ACTIVE.
    const draftBom = await createBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('dbom'), hash: hashPayload({ d: 1 }),
      bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
    });
    await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('dl1'), hash: hashPayload({ d: 2 }),
      bomId: draftBom, lineNo: 1, componentProductId: plainComp.id, quantity: '1',
    });
    await expect(
      makeOrder(fx, draftBom),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_not_active' });

    const { bomId } = await makeActiveBom(fx, output.id, [
      { productId: lotComp.id, qty: '2' },
      { productId: serialComp.id, qty: '2' },
      { productId: plainComp.id, qty: '3' },
    ]);

    const orderId = await makeOrder(fx, bomId);
    let order = await orderRow(orderId);
    expect(order).toMatchObject({
      status: 'DRAFT',
      productId: output.id,
      outputQuantity: '1.000000',
      billOfMaterialId: bomId,
      postedAt: null,
      postedByUserId: null,
      reversedAt: null,
    });
    expect(order.outputLotId).toBeNull();
    await expect(
      createProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('mo-dup'), hash: hashPayload({ d: 3 }),
        orderNumber: (await owner.query(`SELECT "orderNumber" FROM "ProductionOrder" WHERE "id"=$1`, [orderId])).rows[0].orderNumber,
        bomId, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_number_exists' });

    // Component not in BOM / wrong quantity / duplicate.
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('nc'), hash: hashPayload({ n: 1 }),
        orderId, lineNo: 1, componentProductId: output.id, quantity: '1',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'component_not_in_bom' });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('wq'), hash: hashPayload({ q: 1 }),
        orderId, lineNo: 1, componentProductId: plainComp.id, quantity: '4',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'component_quantity_mismatch' });

    // Lot component validations.
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('lr'), hash: hashPayload({ r: 1 }),
        orderId, lineNo: 1, componentProductId: lotComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_required' });
    const wrongLot = await createProductLot(owner, {
      organizationId: fx.org.id, productId: plainComp.id, lotNumber: `LOT-${rand()}`,
    });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('lnf'), hash: hashPayload({ f: 1 }),
        orderId, lineNo: 1, componentProductId: lotComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
        lotId: wrongLot.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_not_found' });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('lna'), hash: hashPayload({ a: 1 }),
        orderId, lineNo: 1, componentProductId: plainComp.id, quantity: '3',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
        lotId: wrongLot.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_not_allowed' });
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('lok'), hash: hashPayload({ o: 1 }),
      orderId, lineNo: 1, componentProductId: lotComp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: lot.id,
    });

    // Serial component validations.
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('sc'), hash: hashPayload({ s: 1 }),
        orderId, lineNo: 2, componentProductId: serialComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_count_mismatch' });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('sm'), hash: hashPayload({ s: 2 }),
        orderId, lineNo: 2, componentProductId: serialComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
        serialIds: [compSerials[0]!, compSerials[0]!],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_count_mismatch' });
    const wrongSerial = await createProductSerial(owner, {
      organizationId: fx.org.id, productId: plainComp.id,
    });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('sp'), hash: hashPayload({ s: 3 }),
        orderId, lineNo: 2, componentProductId: serialComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
        serialIds: [wrongSerial.id, compSerials[1]!],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_product_mismatch' });
    const otherLot = await createProductLot(owner, {
      organizationId: fx.org.id, productId: serialComp.id, lotNumber: `LOT-${rand()}`,
    });
    const otherLotSerial = await seedSerials(fx, serialComp.id, 1, { lotId: otherLot.id });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('sl'), hash: hashPayload({ s: 4 }),
        orderId, lineNo: 2, componentProductId: serialComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
        serialIds: [otherLotSerial[0]!, compSerials[1]!],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_lot_mismatch' });
    const unreceived = await seedSerials(fx, serialComp.id, 1, { lotId: serialLot.id, receipt: false });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('su'), hash: hashPayload({ s: 5 }),
        orderId, lineNo: 2, componentProductId: serialComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
        serialIds: [unreceived[0]!, compSerials[1]!],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_transition_invalid' });
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sok'), hash: hashPayload({ s: 6 }),
      orderId, lineNo: 2, componentProductId: serialComp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
      serialIds: compSerials,
    });
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('dup2'), hash: hashPayload({ s: 7 }),
        orderId, lineNo: 3, componentProductId: serialComp.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: serialLot.id,
        serialIds: compSerials,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'component_already_recorded' });

    // Missing third component blocks posting; no side effects.
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('inc'), hash: hashPayload({ p: 1 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_incomplete' });
    order = await orderRow(orderId);
    expect(order.status).toBe('DRAFT');

    // Inactive master data at record time (product inactive).
    const inactiveComp = await createProduct(owner, {
      organizationId: fx.org.id, baseUnitId: fx.unit.id, productType: 'RAW_MATERIAL',
    });
    const output2 = await createProduct(owner, {
      organizationId: fx.org.id, baseUnitId: fx.unit.id, productType: 'FINISHED_GOOD',
    });
    const bom2 = await makeActiveBom(fx, output2.id, [{ productId: inactiveComp.id, qty: '1' }]);
    const order2 = await makeOrder(fx, bom2.bomId);
    await owner.query(`UPDATE "Product" SET "status"='INACTIVE' WHERE "id"=$1`, [inactiveComp.id]);
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('inact'), hash: hashPayload({ i: 1 }),
        orderId: order2, lineNo: 1, componentProductId: inactiveComp.id, quantity: '1',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });

    // Output lot validation at order creation.
    await expect(
      createProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('ol'), hash: hashPayload({ o: 1 }),
        orderNumber: `MO-${rand()}`, bomId, destinationWarehouseId: fx.warehouse.id,
        destinationLocationId: fx.location.id, outputLotId: lot.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_not_allowed' });
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('plain production posting happy path: movements, balances, idempotency, audit and immutability', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}, {}] });
    const compA = comps[0]!;
    const compB = comps[1]!;
    await seedStock(fx, compA.id, '10');
    await seedStock(fx, compB.id, '10');

    const { bomId } = await makeActiveBom(
      fx,
      output.id,
      [
        { productId: compA.id, qty: '2' },
        { productId: compB.id, qty: '3' },
      ],
      { outputQty: '4' },
    );
    const orderId = await makeOrder(fx, bomId);
    const compLineA = await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ca'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: compA.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    const compLineB = await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cb'), hash: hashPayload({ c: 2 }),
      orderId, lineNo: 2, componentProductId: compB.id, quantity: '3',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });

    const pk = key('post');
    const ph = hashPayload({ p: 1 });
    const posted = await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: pk, hash: ph, orderId,
    });
    expect(posted).toBe(orderId);
    const replay = await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: pk, hash: ph, orderId,
    });
    expect(replay).toBe(orderId);
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: pk, hash: hashPayload({ p: 2 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    const order = await orderRow(orderId);
    expect(order.status).toBe('POSTED');
    expect(order.postedByUserId).toBe(fx.actor.id);
    expect(order.postedAt).toBeTruthy();
    expect(order.outputMovementId).toBeTruthy();

    const movements = await owner.query(
      `SELECT "id", "movementType"::text, "operation", "legNo", "quantity"::text, "productId",
              "sourceWarehouseId", "sourceLocationId", "destinationWarehouseId", "destinationLocationId",
              "productionGroupId", "businessReferenceType", "businessReferenceId"
       FROM "StockMovement" WHERE "organizationId"=$1 AND "productionGroupId"=$2
       ORDER BY "legNo"`,
      [fx.org.id, order.productionGroupId],
    );
    expect(movements.rows).toHaveLength(3);
    expect(movements.rows.map((r: any) => r.movementType)).toEqual([
      'PRODUCTION_CONSUMPTION',
      'PRODUCTION_CONSUMPTION',
      'PRODUCTION_OUTPUT',
    ]);
    expect(movements.rows.map((r: any) => r.legNo)).toEqual([0, 1, 2]);
    expect(movements.rows[0]).toMatchObject({
      productId: compA.id,
      quantity: '2.000000',
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      destinationWarehouseId: null,
      destinationLocationId: null,
      operation: 'post_production',
      businessReferenceType: null,
      businessReferenceId: null,
    });
    expect(movements.rows[1]).toMatchObject({ productId: compB.id, quantity: '3.000000' });
    expect(movements.rows[2]).toMatchObject({
      productId: output.id,
      quantity: '4.000000',
      sourceWarehouseId: null,
      sourceLocationId: null,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
    });
    expect(order.outputMovementId).toBe(movements.rows[2].id);

    const compRows = await owner.query(
      `SELECT "id", "movementId" FROM "ProductionOrderComponent" WHERE "id"=ANY($1::uuid[]) ORDER BY "lineNo"`,
      [[compLineA, compLineB]],
    );
    expect(compRows.rows.map((r: any) => r.movementId)).toEqual([
      movements.rows[0].id,
      movements.rows[1].id,
    ]);

    expect((await balanceOf(fx, compA.id))?.onHandQuantity).toBe('8.000000');
    expect((await balanceOf(fx, compB.id))?.onHandQuantity).toBe('7.000000');
    expect((await balanceOf(fx, output.id))?.onHandQuantity).toBe('4.000000');

    const actions = (
      await owner.query(
        `SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND action LIKE 'manufacturing.%' ORDER BY "occurredAt" ASC`,
        [fx.org.id],
      )
    ).rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'manufacturing.bom.created',
        'manufacturing.bom.line_added',
        'manufacturing.bom.activated',
        'manufacturing.order.created',
        'manufacturing.order.component_recorded',
        'manufacturing.order.posted',
      ]),
    );

    // POSTED is immutable and cannot be posted again.
    await expect(
      recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('after'), hash: hashPayload({ a: 1 }),
        orderId, lineNo: 3, componentProductId: compA.id, quantity: '2',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_immutable' });
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('post2'), hash: hashPayload({ p: 3 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_status_invalid' });
    await expect(
      owner.query(`UPDATE "ProductionOrder" SET "note"='changed' WHERE "id"=$1`, [orderId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_immutable' });
    await expect(
      owner.query(`DELETE FROM "ProductionOrder" WHERE "id"=$1`, [orderId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_immutable' });
    await expect(
      owner.query(`UPDATE "ProductionOrderComponent" SET "requiredQuantity"=1 WHERE "id"=$1`, [compLineA]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_immutable' });
    await expect(
      owner.query(`DELETE FROM "ProductionOrderComponent" WHERE "id"=$1`, [compLineA]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_immutable' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('lot-tracked output auto-creates lot, explicit output lot and QUARANTINED state', async () => {
    const { fx, output, comps } = await makeFixture({
      outputTrackLots: true,
      components: [{ trackLots: true }],
    });
    const comp = comps[0]!;
    const compLot = await createProductLot(owner, {
      organizationId: fx.org.id, productId: comp.id, lotNumber: `LOT-${rand()}`,
    });
    await seedStock(fx, comp.id, '10', { lotId: compLot.id });
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '2' }], { outputQty: '5' });

    const orderId = await makeOrder(fx, bomId, { destinationState: 'QUARANTINED' });
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cl'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: comp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: compLot.id,
    });
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('pl'), hash: hashPayload({ p: 1 }), orderId,
    });
    const order = await orderRow(orderId);
    expect(order.status).toBe('POSTED');
    expect(order.outputLotId).toBeTruthy();
    const autoLot = await owner.query(
      `SELECT "lotNumber", "productId" FROM "ProductLot" WHERE "id"=$1`,
      [order.outputLotId],
    );
    expect(autoLot.rows[0].productId).toBe(output.id);
    expect(autoLot.rows[0].lotNumber).toMatch(/^PRD-[0-9A-F]{12}$/);

    const outMv = await owner.query(
      `SELECT "destinationState"::text, "destinationLotId" FROM "StockMovement" WHERE "id"=$1`,
      [order.outputMovementId],
    );
    expect(outMv.rows[0]).toMatchObject({
      destinationState: 'QUARANTINED',
      destinationLotId: order.outputLotId,
    });
    let outBal = await balanceOf(fx, output.id, order.outputLotId);
    expect(outBal?.onHandQuantity).toBe('5.000000');
    expect(outBal?.quarantinedQuantity).toBe('5.000000');
    expect(outBal?.availableQuantity).toBe('0.000000');
    expect((await balanceOf(fx, comp.id, compLot.id))?.onHandQuantity).toBe('8.000000');

    // Explicit output lot + ON_HAND.
    const explicitLot = await createProductLot(owner, {
      organizationId: fx.org.id, productId: output.id, lotNumber: `LOT-${rand()}`,
    });
    const order2 = await makeOrder(fx, bomId, { outputLotId: explicitLot.id });
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cl2'), hash: hashPayload({ c: 2 }),
      orderId: order2, lineNo: 1, componentProductId: comp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, lotId: compLot.id,
    });
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('pl2'), hash: hashPayload({ p: 2 }), orderId: order2,
    });
    const order2Row = await orderRow(order2);
    expect(order2Row.outputLotId).toBe(explicitLot.id);
    const explicitBal = await balanceOf(fx, output.id, explicitLot.id);
    expect(explicitBal?.onHandQuantity).toBe('5.000000');
    expect(explicitBal?.quarantinedQuantity).toBe('0.000000');
    outBal = await balanceOf(fx, output.id, order.outputLotId);
    expect(outBal?.quarantinedQuantity).toBe('5.000000');

    // Explicit output lot must belong to the output product.
    const compLotAgain = await createProductLot(owner, {
      organizationId: fx.org.id, productId: comp.id, lotNumber: `LOT-${rand()}`,
    });
    await expect(
      makeOrder(fx, bomId, { outputLotId: compLotAgain.id }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_not_found' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('serial-tracked production posting and reversal restore serial statuses and balances atomically', async () => {
    const { fx, output, comps } = await makeFixture({
      outputTrackSerials: true,
      components: [{ trackSerials: true }],
    });
    const comp = comps[0]!;
    const compSerials = await seedSerials(fx, comp.id, 2);
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '2' }], { outputQty: '2' });

    const orderId = await makeOrder(fx, bomId);
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cs'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: comp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      serialIds: compSerials,
    });
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ps'), hash: hashPayload({ p: 1 }), orderId,
    });

    const order = await orderRow(orderId);
    expect(order.status).toBe('POSTED');
    expect(order.outputLotId).toBeNull();

    const compStatuses = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "id"`,
      [compSerials],
    );
    expect(compStatuses.rows.map((r: any) => r.status)).toEqual(['ISSUED', 'ISSUED']);

    const outputSerials = await owner.query(
      `SELECT s."id", s."status"::text, s."serialNumber", s."lotId"
       FROM "ProductionOrderOutputSerial" os
       JOIN "ProductSerial" s ON s."organizationId"=os."organizationId" AND s."id"=os."productSerialId"
       WHERE os."productionOrderId"=$1 ORDER BY s."serialNumber"`,
      [orderId],
    );
    expect(outputSerials.rows).toHaveLength(2);
    expect(outputSerials.rows.map((r: any) => r.status)).toEqual(['IN_STOCK', 'IN_STOCK']);
    expect(outputSerials.rows[0].serialNumber).toMatch(/^SN-MO-[0-9A-F]{8}-1$/);
    expect((await balanceOf(fx, comp.id))?.onHandQuantity).toBe('0.000000');
    expect((await balanceOf(fx, output.id))?.onHandQuantity).toBe('2.000000');

    // Reverse: serials restored, reversal movements emitted with output leg 0 then component leg 1.
    const rk = key('rev');
    const rh = hashPayload({ r: 1 });
    const reversed = await reverseProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: rk, hash: rh, orderId,
    });
    expect(reversed).toBe(orderId);
    expect(
      await reverseProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: rk, hash: rh, orderId,
      }),
    ).toBe(orderId);
    await expect(
      reverseProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: rk, hash: hashPayload({ r: 2 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    const reversedRow = await orderRow(orderId);
    expect(reversedRow.status).toBe('REVERSED');
    expect(reversedRow.reversedByUserId).toBe(fx.actor.id);
    expect(reversedRow.reversedAt).toBeTruthy();

    const compRestored = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "id"`,
      [compSerials],
    );
    expect(compRestored.rows.map((r: any) => r.status)).toEqual(['IN_STOCK', 'IN_STOCK']);
    const outputRestored = await owner.query(
      `SELECT s."status"::text FROM "ProductionOrderOutputSerial" os
       JOIN "ProductSerial" s ON s."organizationId"=os."organizationId" AND s."id"=os."productSerialId"
       WHERE os."productionOrderId"=$1 ORDER BY s."serialNumber"`,
      [orderId],
    );
    expect(outputRestored.rows.map((r: any) => r.status)).toEqual(['RECEIVED', 'RECEIVED']);

    const revMvs = await owner.query(
      `SELECT "id", "movementType"::text, "reversalOfMovementId", "legNo", "operation", "productionGroupId",
              "sourceWarehouseId", "destinationWarehouseId"
       FROM "StockMovement" WHERE "organizationId"=$1 AND "reversalOfMovementId" IS NOT NULL AND "operation"=$2
       ORDER BY "legNo"`,
      [fx.org.id, 'reverse_production_order'],
    );
    expect(revMvs.rows).toHaveLength(2);
    expect(revMvs.rows.map((r: any) => r.legNo)).toEqual([0, 1]);
    expect(revMvs.rows.every((r: any) => r.movementType === 'REVERSAL')).toBe(true);
    expect(revMvs.rows.every((r: any) => r.productionGroupId === null)).toBe(true);
    expect(revMvs.rows[0].reversalOfMovementId).toBe(order.outputMovementId);

    expect((await balanceOf(fx, comp.id))?.onHandQuantity).toBe('2.000000');
    expect((await balanceOf(fx, output.id))?.onHandQuantity).toBe('0.000000');

    await expect(
      reverseProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('rev2'), hash: hashPayload({ r: 3 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_immutable' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('atomic posting rollback on missing stock, inactive master data or incomplete components', async () => {
    const { fx, output, comps } = await makeFixture({ outputTrackLots: true, outputTrackSerials: true, components: [{}] });
    const comp = comps[0]!;
    await seedStock(fx, comp.id, '5');
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '2' }], { outputQty: '1' });
    const lotsBefore = (await owner.query(`SELECT count(*)::int AS c FROM "ProductLot" WHERE "organizationId"=$1 AND "productId"=$2`, [fx.org.id, output.id])).rows[0].c;
    const serialsBefore = (await owner.query(`SELECT count(*)::int AS c FROM "ProductSerial" WHERE "organizationId"=$1 AND "productId"=$2`, [fx.org.id, output.id])).rows[0].c;

    const orderId = await makeOrder(fx, bomId);
    const compLineId = await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('c'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: comp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await owner.query(`UPDATE "Product" SET "status"='INACTIVE' WHERE "id"=$1`, [comp.id]);
    const failKey = key('fail');
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: failKey, hash: hashPayload({ f: 1 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    let order = await orderRow(orderId);
    expect(order.status).toBe('DRAFT');
    expect(order.outputMovementId).toBeNull();
    expect(order.outputLotId).toBeNull();
    const compRow = await owner.query(`SELECT "movementId" FROM "ProductionOrderComponent" WHERE "id"=$1`, [compLineId]);
    expect(compRow.rows[0].movementId).toBeNull();
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "productionGroupId"=$2`, [fx.org.id, order.productionGroupId])).rows[0].c,
    ).toBe(0);
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "ProductLot" WHERE "organizationId"=$1 AND "productId"=$2`, [fx.org.id, output.id])).rows[0].c,
    ).toBe(lotsBefore);
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "ProductSerial" WHERE "organizationId"=$1 AND "productId"=$2`, [fx.org.id, output.id])).rows[0].c,
    ).toBe(serialsBefore);
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "IdempotencyRecord" WHERE "organizationId"=$1 AND "idempotencyKey"=$2`, [fx.org.id, failKey])).rows[0].c,
    ).toBe(0);

    // Reactivate component, drain stock -> insufficient stock, still atomic.
    await owner.query(`UPDATE "Product" SET "status"='ACTIVE' WHERE "id"=$1`, [comp.id]);
    const mk = movementKey('drain');
    await postMovement(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: mk.key, hash: mk.hash,
      movementType: 'ISSUE', quantity: '4', productId: comp.id,
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('nos'), hash: hashPayload({ f: 2 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'insufficient_available_stock' });
    order = await orderRow(orderId);
    expect(order.status).toBe('DRAFT');
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "productionGroupId"=$2`, [fx.org.id, order.productionGroupId])).rows[0].c,
    ).toBe(0);
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "ProductLot" WHERE "organizationId"=$1 AND "productId"=$2`, [fx.org.id, output.id])).rows[0].c,
    ).toBe(lotsBefore);
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "ProductSerial" WHERE "organizationId"=$1 AND "productId"=$2`, [fx.org.id, output.id])).rows[0].c,
    ).toBe(serialsBefore);

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('archived BOM does not invalidate an existing DRAFT order; creates require ACTIVE', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}] });
    const comp = comps[0]!;
    await seedStock(fx, comp.id, '5');
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '1' }]);
    const orderId = await makeOrder(fx, bomId);
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ac'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: comp.id, quantity: '1',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await archiveBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ar'), hash: hashPayload({ a: 1 }), bomId,
    });
    await expect(makeOrder(fx, bomId)).rejects.toMatchObject({ code: '23514', constraint: 'bom_not_active' });
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ap'), hash: hashPayload({ p: 1 }), orderId,
    });
    expect((await orderRow(orderId)).status).toBe('POSTED');
    expect((await balanceOf(fx, output.id))?.onHandQuantity).toBe('1.000000');
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('reversal guards: DRAFT rejected, unavailable output stock and later serial movement fail atomically', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}] });
    const comp = comps[0]!;
    await seedStock(fx, comp.id, '10');
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '2' }], { outputQty: '2' });

    // DRAFT order cannot be reversed.
    const draftOrder = await makeOrder(fx, bomId);
    await expect(
      reverseProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('rd'), hash: hashPayload({ r: 1 }), orderId: draftOrder,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'production_order_status_invalid' });

    // Output stock no longer available.
    const orderA = await makeOrder(fx, bomId);
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ca'), hash: hashPayload({ c: 1 }),
      orderId: orderA, lineNo: 1, componentProductId: comp.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('pa'), hash: hashPayload({ p: 1 }), orderId: orderA,
    });
    const mk = movementKey('outissue');
    await postMovement(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: mk.key, hash: mk.hash,
      movementType: 'ISSUE', quantity: '2', productId: output.id,
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await expect(
      reverseProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('ra'), hash: hashPayload({ r: 2 }), orderId: orderA,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'reversal_would_go_negative' });
    let orderARow = await orderRow(orderA);
    expect(orderARow.status).toBe('POSTED');
    expect(
      (await owner.query(`SELECT count(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "reversalOfMovementId"=$2`, [fx.org.id, orderARow.outputMovementId])).rows[0].c,
    ).toBe(0);
    expect((await balanceOf(fx, output.id))?.onHandQuantity).toBe('0.000000');
    expect((await balanceOf(fx, comp.id))?.onHandQuantity).toBe('8.000000');

    // Serial output moved later blocks reversal.
    const serialFx = await makeFixture({ outputTrackSerials: true, components: [{}] });
    const sComp = serialFx.comps[0]!;
    await seedStock(serialFx.fx, sComp.id, '5');
    const sBom = await makeActiveBom(serialFx.fx, serialFx.output.id, [{ productId: sComp.id, qty: '1' }], { outputQty: '1' });
    const sOrder = await makeOrder(serialFx.fx, sBom.bomId);
    await recordProductionComponent(runtime, {
      orgId: serialFx.fx.org.id, actorId: serialFx.fx.actor.id, key: key('sc'), hash: hashPayload({ c: 2 }),
      orderId: sOrder, lineNo: 1, componentProductId: sComp.id, quantity: '1',
      sourceWarehouseId: serialFx.fx.warehouse.id, sourceLocationId: serialFx.fx.location.id,
    });
    await postProductionOrder(runtime, {
      orgId: serialFx.fx.org.id, actorId: serialFx.fx.actor.id, key: key('spost'), hash: hashPayload({ p: 2 }), orderId: sOrder,
    });
    const outSerial = await owner.query(
      `SELECT "productSerialId" FROM "ProductionOrderOutputSerial" WHERE "productionOrderId"=$1`,
      [sOrder],
    );
    const issueSerialMk = movementKey('serialissue');
    await postMovement(runtime, {
      orgId: serialFx.fx.org.id, actorId: serialFx.fx.actor.id,
      key: issueSerialMk.key, hash: issueSerialMk.hash,
      movementType: 'ISSUE', quantity: '1', productId: serialFx.output.id,
      sourceWarehouseId: serialFx.fx.warehouse.id, sourceLocationId: serialFx.fx.location.id,
      serialIds: [outSerial.rows[0].productSerialId],
    });
    await expect(
      reverseProductionOrder(runtime, {
        orgId: serialFx.fx.org.id, actorId: serialFx.fx.actor.id, key: key('srev'), hash: hashPayload({ r: 3 }), orderId: sOrder,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_status_link_mismatch' });
    expect((await orderRow(sOrder)).status).toBe('POSTED');

    await expectZeroReconciliation(owner, fx.org.id);
    await expectZeroReconciliation(owner, serialFx.fx.org.id);
  });

  it('D15 manufacturing permissions, ORG_ADMIN seeding, runtime SELECT-only and guard boundaries', async () => {
    const catalog = await getCatalogPermissionCodes(owner);
    expect(catalog).toEqual(
      expect.arrayContaining([
        'manufacturing.read',
        'manufacturing.manage_bom',
        'manufacturing.manage_production',
      ]),
    );

    const { fx, output, comps } = await makeFixture({ components: [{}] });
    const comp = comps[0]!;
    await seedStock(fx, comp.id, '5');

    const reader = await createActor(owner, fx.org.id, ['manufacturing.read']);
    await expect(
      createBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: reader.id, key: key('rd'), hash: hashPayload({ r: 1 }),
        bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    const bomManager = await createActor(owner, fx.org.id, ['manufacturing.manage_bom']);
    const bomId = await createBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: bomManager.id, key: key('bm'), hash: hashPayload({ b: 1 }),
      bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
    });
    await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: bomManager.id, key: key('bml'), hash: hashPayload({ b: 2 }),
      bomId, lineNo: 1, componentProductId: comp.id, quantity: '1',
    });
    await activateBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: bomManager.id, key: key('bma'), hash: hashPayload({ b: 3 }), bomId,
    });
    const planner = await createActor(owner, fx.org.id, ['manufacturing.manage_production']);
    await expect(
      createProductionOrder(runtime, {
        orgId: fx.org.id, actorId: planner.id, key: key('pnb'), hash: hashPayload({ p: 1 }),
        orderNumber: `MO-${rand()}`, bomId: '00000000-0000-4000-8000-000000000001',
        destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_not_found' });
    const orderId = await createProductionOrder(runtime, {
      orgId: fx.org.id, actorId: planner.id, key: key('pmo'), hash: hashPayload({ p: 2 }),
      orderNumber: `MO-${rand()}`, bomId,
      destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id,
    });
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: planner.id, key: key('pc'), hash: hashPayload({ p: 3 }),
      orderId, lineNo: 1, componentProductId: comp.id, quantity: '1',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    // Posting requires inventory.create_movement in addition to manufacturing.manage_production.
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: planner.id, key: key('pp'), hash: hashPayload({ p: 4 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });
    expect((await orderRow(orderId)).status).toBe('DRAFT');
    expect((await balanceOf(fx, output.id))?.onHandQuantity ?? '0.000000').toBe('0.000000');

    const dualActor = await createActor(owner, fx.org.id, [
      'manufacturing.manage_production',
      'inventory.create_movement',
    ]);
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: dualActor.id, key: key('pp2'), hash: hashPayload({ p: 5 }), orderId,
    });
    expect((await orderRow(orderId)).status).toBe('POSTED');

    // ORG_ADMIN receives the manufacturing seeds.
    const adminRole = await createRole(owner, fx.org.id, {
      code: 'ORG_ADMIN', name: 'Org Admin', isSystemRole: true,
    });
    const adminPerms = await getRolePermissionCodes(owner, fx.org.id, adminRole.id);
    expect(adminPerms).toEqual(
      expect.arrayContaining([
        'manufacturing.read',
        'manufacturing.manage_bom',
        'manufacturing.manage_production',
      ]),
    );

    // Runtime SELECT-only on six new tables; direct DML denied.
    for (const table of [
      'BillOfMaterial',
      'BillOfMaterialLine',
      'ProductionOrder',
      'ProductionOrderComponent',
      'ProductionOrderComponentSerial',
      'ProductionOrderOutputSerial',
    ]) {
      await expect(
        runtime.query(`DELETE FROM "${table}" WHERE 1=0`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query(`UPDATE "${table}" SET "organizationId"="organizationId" WHERE 1=0`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query(`INSERT INTO "${table}" ("organizationId") VALUES (gen_random_uuid())`),
      ).rejects.toMatchObject({ code: '42501' });
      const sel = await runtime.query(`SELECT count(*)::int AS c FROM "${table}"`);
      expect(sel.rows[0].c).toBeGreaterThanOrEqual(0);
    }

    // Internal helper and guard functions are not runtime-executable.
    for (const fn of [
      'manufacturing_guard_bom',
      'manufacturing_guard_bom_line',
      'manufacturing_guard_production_order',
      'manufacturing_guard_production_component',
      'manufacturing_guard_component_serial',
      'manufacturing_guard_output_serial',
    ]) {
      await expect(runtime.query(`SELECT public."${fn}"()`)).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      runtime.query(`SELECT public."manufacturing_lock_mo"(gen_random_uuid(), gen_random_uuid())`),
    ).rejects.toMatchObject({ code: '42501' });

    // PUBLIC has no direct table or function privileges on DB-6 objects.
    const publicGrants = await owner.query(
      `SELECT count(*)::int AS c
       FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(p.proacl) a
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN (
           'manufacturing_lock_mo','manufacturing_guard_bom','manufacturing_guard_bom_line',
           'manufacturing_guard_production_order','manufacturing_guard_production_component',
           'manufacturing_guard_component_serial','manufacturing_guard_output_serial',
           'create_bill_of_material','add_bill_of_material_line','activate_bill_of_material',
           'archive_bill_of_material','create_production_order','record_production_component',
           'post_production_order','reverse_production_order'
         )
         AND a.grantee = 0`,
    );
    expect(publicGrants.rows[0].c).toBe(0);

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('cross-org / INVITED / SUSPENDED / inactive-org denial with zero side effects', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}] });
    const other = await makeFixture({ components: [{}] });
    const comp = comps[0]!;
    await seedStock(fx, comp.id, '5');
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '1' }]);
    const orderId = await makeOrder(fx, bomId);
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cc'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: comp.id, quantity: '1',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });

    const bomCount = async (orgId: string) =>
      (await owner.query(`SELECT count(*)::int AS c FROM "BillOfMaterial" WHERE "organizationId"=$1`, [orgId])).rows[0].c;
    const orderCount = async (orgId: string) =>
      (await owner.query(`SELECT count(*)::int AS c FROM "ProductionOrder" WHERE "organizationId"=$1`, [orgId])).rows[0].c;
    const beforeFx = { bom: await bomCount(fx.org.id), order: await orderCount(fx.org.id) };
    const beforeOther = { bom: await bomCount(other.fx.org.id), order: await orderCount(other.fx.org.id) };

    // Cross-org actors denied before writing.
    await expect(
      createBillOfMaterial(runtime, {
        orgId: fx.org.id, actorId: other.fx.actor.id, key: key('xb'), hash: hashPayload({ x: 1 }),
        bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: other.fx.actor.id, key: key('xp'), hash: hashPayload({ x: 2 }), orderId,
      }),
    ).rejects.toMatchObject({ code: '42501' });
    expect({ bom: await bomCount(fx.org.id), order: await orderCount(fx.org.id) }).toEqual(beforeFx);
    expect((await orderRow(orderId)).status).toBe('DRAFT');
    expect((await balanceOf(fx, output.id))?.onHandQuantity ?? '0.000000').toBe('0.000000');

    // Cross-org references are invisible in the foreign org.
    await expect(
      createBillOfMaterial(runtime, {
        orgId: other.fx.org.id, actorId: other.fx.actor.id, key: key('rf1'), hash: hashPayload({ x: 3 }),
        bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23503' });
    const otherDraft = await createBillOfMaterial(runtime, {
      orgId: other.fx.org.id, actorId: other.fx.actor.id, key: key('od'), hash: hashPayload({ x: 4 }),
      bomNumber: `BOM-${rand()}`, productId: other.output.id, outputQuantity: '1',
    });
    await expect(
      addBillOfMaterialLine(runtime, {
        orgId: other.fx.org.id, actorId: other.fx.actor.id, key: key('rf2'), hash: hashPayload({ x: 5 }),
        bomId: otherDraft, lineNo: 1, componentProductId: comp.id, quantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_component_not_found' });
    await expect(
      createProductionOrder(runtime, {
        orgId: other.fx.org.id, actorId: other.fx.actor.id, key: key('rf3'), hash: hashPayload({ x: 6 }),
        orderNumber: `MO-${rand()}`, bomId,
        destinationWarehouseId: other.fx.warehouse.id, destinationLocationId: other.fx.location.id,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bom_not_found' });

    // INVITED / SUSPENDED actors denied.
    for (const status of ['INVITED', 'SUSPENDED'] as const) {
      const u = await createActor(owner, fx.org.id, DB6_PERMISSIONS, { status: status as any });
      await expect(
        createBillOfMaterial(runtime, {
          orgId: fx.org.id, actorId: u.id, key: key(`u-${status}`), hash: hashPayload({ u: status }),
          bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '1',
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // Suspended organization actor denied.
    const inactive = await setupInventoryOrg(owner, {
      permissions: DB6_PERMISSIONS,
      orgStatus: 'SUSPENDED',
    });
    await expect(
      createBillOfMaterial(runtime, {
        orgId: inactive.org.id, actorId: inactive.actor.id, key: key('inact'), hash: hashPayload({ i: 1 }),
        bomNumber: `BOM-${rand()}`, productId: inactive.product.id, outputQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_actor_invalid' });

    expect({ bom: await bomCount(fx.org.id), order: await orderCount(fx.org.id) }).toEqual(beforeFx);
    expect({ bom: await bomCount(other.fx.org.id), order: await orderCount(other.fx.org.id) }).toEqual({
      bom: beforeOther.bom + 1,
      order: beforeOther.order,
    });

    await expectZeroReconciliation(owner, fx.org.id);
    await expectZeroReconciliation(owner, other.fx.org.id);
  });

  it('DB/TS audit allow-list parity and flat metadata across manufacturing lifecycle', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}, {}] });
    const compA = comps[0]!;
    const compB = comps[1]!;
    await seedStock(fx, compA.id, '10');
    await seedStock(fx, compB.id, '10');
    const bomId = await createBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('abom'), hash: hashPayload({ b: 1 }),
      bomNumber: `BOM-${rand()}`, productId: output.id, outputQuantity: '2',
    });
    await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('al1'), hash: hashPayload({ l: 1 }),
      bomId, lineNo: 1, componentProductId: compA.id, quantity: '2',
    });
    await addBillOfMaterialLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('al2'), hash: hashPayload({ l: 2 }),
      bomId, lineNo: 2, componentProductId: compB.id, quantity: '3',
    });
    await activateBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('aa'), hash: hashPayload({ a: 1 }), bomId,
    });
    const orderId = await makeOrder(fx, bomId);
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ac1'), hash: hashPayload({ c: 1 }),
      orderId, lineNo: 1, componentProductId: compA.id, quantity: '2',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ac2'), hash: hashPayload({ c: 2 }),
      orderId, lineNo: 2, componentProductId: compB.id, quantity: '3',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ap'), hash: hashPayload({ p: 1 }), orderId,
    });
    await reverseProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ar'), hash: hashPayload({ r: 1 }), orderId,
    });
    await archiveBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('aarch'), hash: hashPayload({ ar: 1 }), bomId,
    });

    const auditRows = await owner.query(
      `SELECT action, metadata FROM "AuditLog"
       WHERE "organizationId"=$1 AND (action LIKE 'manufacturing.%' OR action LIKE 'inventory.movement.%')
       ORDER BY "occurredAt" ASC`,
      [fx.org.id],
    );
    const actions = auditRows.rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'manufacturing.bom.created',
        'manufacturing.bom.line_added',
        'manufacturing.bom.activated',
        'manufacturing.bom.archived',
        'manufacturing.order.created',
        'manufacturing.order.component_recorded',
        'manufacturing.order.posted',
        'manufacturing.order.reversed',
        'inventory.movement.posted',
        'inventory.movement.reversed',
      ]),
    );

    const db = await owner.query(
      `SELECT unnest(public."inventory_audit_allowed_keys"()) AS k ORDER BY 1`,
    );
    const dbKeys = db.rows.map((r: any) => r.k);
    const tsMod = await import('../src/audit/audit-metadata.js');
    const tsKeys = tsMod.AUDIT_METADATA_ALLOWED_KEYS.slice().sort();
    expect(dbKeys).toEqual(tsKeys);
    expect(tsKeys).toEqual(
      expect.arrayContaining([
        'billOfMaterialId',
        'billOfMaterialLineId',
        'productionOrderId',
        'productionComponentId',
        'productionGroupId',
      ]),
    );

    for (const row of auditRows.rows) {
      const meta = row.metadata as Record<string, unknown>;
      for (const [k, v] of Object.entries(meta)) {
        expect(tsKeys).toContain(k);
        const flat =
          v === null ||
          ['string', 'number', 'boolean'].includes(typeof v) ||
          (Array.isArray(v) && v.every((x) => typeof x === 'string'));
        expect(flat).toBe(true);
      }
      expect(() => tsMod.validateAuditMetadata(meta)).not.toThrow();
    }

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('mixed manufacturing lifecycle property: reconciliation stays at zero drift', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}, {}] });
    const compA = comps[0]!;
    const compB = comps[1]!;
    await seedStock(fx, compA.id, '20');
    await seedStock(fx, compB.id, '20');
    const { bomId } = await makeActiveBom(
      fx,
      output.id,
      [
        { productId: compA.id, qty: '1' },
        { productId: compB.id, qty: '4' },
      ],
      { outputQty: '2' },
    );

    const buildOrder = async () => {
      const id = await makeOrder(fx, bomId);
      await recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('mc1'), hash: hashPayload({ c: 1 }),
        orderId: id, lineNo: 1, componentProductId: compA.id, quantity: '1',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      });
      await recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('mc2'), hash: hashPayload({ c: 2 }),
        orderId: id, lineNo: 2, componentProductId: compB.id, quantity: '4',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      });
      return id;
    };

    const o1 = await buildOrder();
    const o2 = await buildOrder();
    const o3 = await buildOrder();
    const o4 = await buildOrder();
    for (const id of [o1, o3]) {
      await postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('mp'), hash: hashPayload({ i: id }), orderId: id,
      });
    }
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('mp2'), hash: hashPayload({ i: o2 }), orderId: o2,
    });
    await reverseProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('mr'), hash: hashPayload({ i: o2 }), orderId: o2,
    });
    await archiveBillOfMaterial(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('march'), hash: hashPayload({ a: 1 }), bomId,
    });
    // Created before archive: posting still succeeds after archive.
    await postProductionOrder(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('mp4'), hash: hashPayload({ i: o4 }), orderId: o4,
    });
    expect((await orderRow(o4)).status).toBe('POSTED');

    const balA = await balanceOf(fx, compA.id);
    const balB = await balanceOf(fx, compB.id);
    const balOut = await balanceOf(fx, output.id);
    // 3 effective posted orders (o1,o3,o4) + o2 posted then reversed => 3 outputs.
    expect(balA?.onHandQuantity).toBe('17.000000');
    expect(balB?.onHandQuantity).toBe('8.000000');
    expect(balOut?.onHandQuantity).toBe('6.000000');
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('concurrent posting serialized by mo lock and balance locks: one winner, zero drift', async () => {
    const { fx, output, comps } = await makeFixture({ components: [{}] });
    const comp = comps[0]!;
    await seedStock(fx, comp.id, '5');
    const { bomId } = await makeActiveBom(fx, output.id, [{ productId: comp.id, qty: '3' }], { outputQty: '1' });
    const orderA = await makeOrder(fx, bomId);
    const orderB = await makeOrder(fx, bomId);
    for (const id of [orderA, orderB]) {
      await recordProductionComponent(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('cc'), hash: hashPayload({ i: id }),
        orderId: id, lineNo: 1, componentProductId: comp.id, quantity: '3',
        sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
      });
    }
    const results = await Promise.allSettled([
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('conA'), hash: hashPayload({ a: 1 }), orderId: orderA,
      }),
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('conB'), hash: hashPayload({ b: 1 }), orderId: orderB,
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected') as any[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ code: '23514', constraint: 'insufficient_available_stock' });
    const statuses = (
      await owner.query(
        `SELECT "status"::text FROM "ProductionOrder" WHERE "id"=ANY($1::uuid[]) ORDER BY "status"`,
        [[orderA, orderB]],
      )
    ).rows.map((r: any) => r.status);
    expect(statuses).toEqual(['DRAFT', 'POSTED']);
    expect((await balanceOf(fx, comp.id))?.onHandQuantity).toBe('2.000000');
    expect((await balanceOf(fx, output.id))?.onHandQuantity).toBe('1.000000');

    // Same-order concurrent posting: one succeeds, the loser observes POSTED after mo lock.
    const orderC = await makeOrder(fx, bomId);
    await seedStock(fx, comp.id, '3');
    await recordProductionComponent(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cC'), hash: hashPayload({ i: orderC }),
      orderId: orderC, lineNo: 1, componentProductId: comp.id, quantity: '3',
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id,
    });
    const sameResults = await Promise.allSettled([
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('same1'), hash: hashPayload({ s: 1 }), orderId: orderC,
      }),
      postProductionOrder(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('same2'), hash: hashPayload({ s: 2 }), orderId: orderC,
      }),
    ]);
    expect(sameResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const sameRejected = sameResults.filter((r) => r.status === 'rejected') as any[];
    expect(sameRejected).toHaveLength(1);
    expect(sameRejected[0].reason).toMatchObject({ code: '23514', constraint: 'production_order_status_invalid' });

    await expectZeroReconciliation(owner, fx.org.id);
  });
});
