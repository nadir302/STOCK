// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool } from './helpers/db.js';
import {
  DB5_PERMISSIONS,
  approveSalesOrder,
  cancelSalesOrder,
  createActor,
  createCustomer,
  createReservation,
  createSalesOrder,
  createSalesShipment,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  postSalesShipment,
  recordShipmentLine,
  rejectSalesOrder,
  releaseReservation,
  reverseSalesShipment,
  setupInventoryOrg,
  submitSalesOrder,
  submitSalesShipment,
  updateCustomerStatus,
} from './helpers/inventory.js';

describe('DB-5a sales outbound (runtime)', () => {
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

  async function seedStock(
    fx: any,
    qty: string,
    opts: { lotId?: string | null; serialIds?: string[] | null } = {},
  ): Promise<string> {
    const mk = movementKey('seed');
    return postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: mk.key,
      hash: mk.hash,
      movementType: 'RECEIPT',
      quantity: qty,
      productId: fx.product.id,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationLotId: opts.lotId ?? null,
      destinationState: 'ON_HAND',
      serialIds: opts.serialIds ?? null,
    });
  }

  async function makeSo(
    fx: any,
    opts: { qty?: string; tolerance?: string; customerId?: string } = {},
  ): Promise<{ customerId: string; soId: string; lineId: string }> {
    const customerId =
      opts.customerId ??
      (await createCustomer(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('cus'),
        hash: hashPayload({ c: 1 }),
        code: `CUS-${rand()}`,
        name: 'Customer A',
      }));
    const soId = await createSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('so'),
      hash: hashPayload({ so: 1 }),
      customerId,
      soNumber: `SO-${rand()}`,
      lines: [
        {
          productId: fx.product.id,
          orderedQuantity: opts.qty ?? '10',
          overShipmentTolerance: opts.tolerance ?? '0',
          sourceWarehouseId: fx.warehouse.id,
          sourceStorageLocationId: fx.location.id,
        },
      ],
    });
    const lineId = (
      await owner.query(`SELECT "id" FROM "SalesOrderLine" WHERE "salesOrderId"=$1`, [soId])
    ).rows[0].id as string;
    await submitSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sos'),
      hash: hashPayload({ s: 1 }),
      soId,
    });
    const approver = await createActor(owner, fx.org.id, DB5_PERMISSIONS);
    await approveSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: approver.id,
      key: key('soa'),
      hash: hashPayload({ a: 1 }),
      soId,
    });
    return { customerId, soId, lineId };
  }

  async function makeShipment(
    fx: any,
    args: {
      soId: string;
      lineId: string;
      qty: string;
      lotId?: string | null;
      reservationId?: string | null;
      serialIds?: string[] | null;
    },
  ): Promise<{ shipmentId: string; shipmentLineId: string }> {
    const shipmentId = await createSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sh'),
      hash: hashPayload({ sh: 1 }),
      salesOrderId: args.soId,
      shipmentNumber: `SH-${rand()}`,
    });
    const shipmentLineId = await recordShipmentLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('shl'),
      hash: hashPayload({ shl: 1 }),
      shipmentId,
      soLineId: args.lineId,
      lineNo: 1,
      shippedQuantity: args.qty,
      lotId: args.lotId ?? null,
      reservationId: args.reservationId ?? null,
      serialIds: args.serialIds ?? null,
    });
    return { shipmentId, shipmentLineId };
  }

  it('D2 customer create/update/status, (org,code) unique, inactive customer blocks new SO', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    const code = `CUS-${rand()}`;
    const customerId = await createCustomer(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('c'),
      hash: hashPayload({ c: 1 }),
      code,
      name: 'Customer A',
    });

    await expect(
      createCustomer(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('c2'),
        hash: hashPayload({ c: 2 }),
        code,
        name: 'Duplicate',
      }),
    ).rejects.toMatchObject({ code: '23505' });

    await updateCustomerStatus(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('c3'),
      hash: hashPayload({ c: 3 }),
      customerId,
      name: 'Customer A2',
      status: 'INACTIVE',
    });
    const row = await owner.query(`SELECT "status"::text, "name", "code" FROM "Customer" WHERE "id"=$1`, [customerId]);
    expect(row.rows[0]).toMatchObject({ status: 'INACTIVE', name: 'Customer A2', code });

    await expect(
      createSalesOrder(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('so'),
        hash: hashPayload({ so: 1 }),
        customerId,
        soNumber: `SO-${rand()}`,
        lines: [
          {
            productId: fx.product.id,
            orderedQuantity: '1',
            sourceWarehouseId: fx.warehouse.id,
            sourceStorageLocationId: fx.location.id,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customer_inactive' });
  });

  it('D3 SO lifecycle + reject->DRAFT + SoD; D7 cancel requires no ACTIVE reservation', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '2');
    const customerId = await createCustomer(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('c'),
      hash: hashPayload({ c: 1 }),
      code: `CUS-${rand()}`,
      name: 'Customer A',
    });
    const soId = await createSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('so'),
      hash: hashPayload({ so: 1 }),
      customerId,
      soNumber: `SO-${rand()}`,
      lines: [
        {
          productId: fx.product.id,
          orderedQuantity: '5',
          sourceWarehouseId: fx.warehouse.id,
          sourceStorageLocationId: fx.location.id,
        },
      ],
    });

    await expect(
      approveSalesOrder(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('bad'),
        hash: hashPayload({ b: 1 }),
        soId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'sales_order_status_invalid' });

    await submitSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sos'),
      hash: hashPayload({ s: 1 }),
      soId,
    });
    await expect(
      approveSalesOrder(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('bad2'),
        hash: hashPayload({ b: 2 }),
        soId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'approval_separation_of_duties' });

    const approver = await createActor(owner, fx.org.id, DB5_PERMISSIONS);
    await rejectSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: approver.id,
      key: key('rej'),
      hash: hashPayload({ r: 1 }),
      soId,
    });
    let so = await owner.query(
      `SELECT "status"::text, "approvedByUserId", "submittedAt" FROM "SalesOrder" WHERE "id"=$1`,
      [soId],
    );
    expect(so.rows[0]).toMatchObject({ status: 'DRAFT', approvedByUserId: null, submittedAt: null });

    await submitSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sos2'),
      hash: hashPayload({ s: 2 }),
      soId,
    });
    await approveSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: approver.id,
      key: key('soa2'),
      hash: hashPayload({ a: 2 }),
      soId,
    });
    so = await owner.query(`SELECT "status"::text FROM "SalesOrder" WHERE "id"=$1`, [soId]);
    expect(so.rows[0].status).toBe('APPROVED');

    const reservationId = await createReservation(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('res'),
      hash: hashPayload({ res: 1 }),
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
      quantity: '1',
      businessReferenceType: 'SALES_ORDER',
      businessReferenceId: soId,
    });
    await expect(
      cancelSalesOrder(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('cx'),
        hash: hashPayload({ cx: 1 }),
        soId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'sales_order_has_active_reservation' });

    await releaseReservation(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('rel'),
      hash: hashPayload({ rel: 1 }),
      reservationId,
    });
    await cancelSalesOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('c1'),
      hash: hashPayload({ c: 1 }),
      soId,
    });
    so = await owner.query(`SELECT "status"::text, "cancelledByUserId" FROM "SalesOrder" WHERE "id"=$1`, [soId]);
    expect(so.rows[0].status).toBe('CANCELLED');
    expect(so.rows[0].cancelledByUserId).toBe(fx.actor.id);

    await expect(
      submitSalesOrder(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('sos3'),
        hash: hashPayload({ s: 3 }),
        soId,
      }),
    ).rejects.toMatchObject({ code: '23514' });

    const actions = (
      await owner.query(
        `SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetId"=$2 ORDER BY "occurredAt" ASC`,
        [fx.org.id, soId],
      )
    ).rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'sales.order.created',
        'sales.order.submitted',
        'sales.order.rejected',
        'sales.order.approved',
        'sales.order.cancelled',
      ]),
    );
  });

  it('D5/D6/D7 reservation reuse: 1:1 link, partial consume, reversal keeps CONSUMED claim, no direct event DML', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '10');
    const { customerId, soId, lineId } = await makeSo(fx, { qty: '5' });

    const reservationId = await createReservation(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('res'),
      hash: hashPayload({ res: 1 }),
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
      quantity: '5',
      businessReferenceType: 'SALES_ORDER',
      businessReferenceId: soId,
    });

    const sh1 = await makeShipment(fx, { soId, lineId, qty: '3', reservationId });
    const link = await owner.query(`SELECT "reservationId" FROM "SalesOrderLineReservation" WHERE "salesOrderLineId"=$1`, [lineId]);
    expect(link.rows[0].reservationId).toBe(reservationId);

    // 1:1 - another SO line cannot reuse the same reservation
    const so2 = await makeSo(fx, { qty: '1', customerId });
    const sh2 = await createSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sh2'),
      hash: hashPayload({ sh: 2 }),
      salesOrderId: so2.soId,
      shipmentNumber: `SH-${rand()}`,
    });
    await expect(
      recordShipmentLine(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('shl2'),
        hash: hashPayload({ shl: 2 }),
        shipmentId: sh2,
        soLineId: so2.lineId,
        lineNo: 1,
        shippedQuantity: '1',
        reservationId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'reservation_reference_mismatch' });

    // 1:1 uniqueness backstop: one reservation per SO line
    const resOther = await createReservation(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('res2'),
      hash: hashPayload({ res: 2 }),
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
      quantity: '1',
      businessReferenceType: 'SALES_ORDER',
      businessReferenceId: so2.soId,
    });
    await expect(
      owner.query(
        `INSERT INTO "SalesOrderLineReservation" ("organizationId","salesOrderLineId","reservationId") VALUES ($1,$2,$3)`,
        [fx.org.id, lineId, resOther],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('post1'),
      hash: hashPayload({ p: 1 }),
      shipmentId: sh1.shipmentId,
    });
    let res = await owner.query(`SELECT "status"::text, "quantityConsumed"::text FROM "StockReservation" WHERE "id"=$1`, [reservationId]);
    expect(res.rows[0]).toMatchObject({ status: 'ACTIVE', quantityConsumed: '3.000000' });

    await reverseSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('rev1'),
      hash: hashPayload({ rv: 1 }),
      shipmentId: sh1.shipmentId,
    });
    res = await owner.query(`SELECT "status"::text, "quantityConsumed"::text FROM "StockReservation" WHERE "id"=$1`, [reservationId]);
    expect(res.rows[0]).toMatchObject({ status: 'ACTIVE', quantityConsumed: '3.000000' }); // no unconsume

    const sh3 = await makeShipment(fx, { soId, lineId, qty: '2', reservationId });
    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('post3'),
      hash: hashPayload({ p: 3 }),
      shipmentId: sh3.shipmentId,
    });
    res = await owner.query(`SELECT "status"::text, "quantityConsumed"::text FROM "StockReservation" WHERE "id"=$1`, [reservationId]);
    expect(res.rows[0]).toMatchObject({ status: 'CONSUMED', quantityConsumed: '5.000000' });

    await reverseSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('rev3'),
      hash: hashPayload({ rv: 3 }),
      shipmentId: sh3.shipmentId,
    });
    res = await owner.query(`SELECT "status"::text, "quantityConsumed"::text FROM "StockReservation" WHERE "id"=$1`, [reservationId]);
    expect(res.rows[0]).toMatchObject({ status: 'CONSUMED', quantityConsumed: '5.000000' });

    await expect(runtime.query(`DELETE FROM "StockReservationEvent" WHERE 1=0`)).rejects.toMatchObject({ code: '42501' });
  });

  it('D8 post happy/partial/over-shipment + tolerance + movement namespace + SO status recompute', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '20');
    const { soId, lineId } = await makeSo(fx, { qty: '10', tolerance: '0' });

    const sh1 = await makeShipment(fx, { soId, lineId, qty: '4' });
    await submitSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sub'),
      hash: hashPayload({ sub: 1 }),
      shipmentId: sh1.shipmentId,
    });
    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('post1'),
      hash: hashPayload({ p: 1 }),
      shipmentId: sh1.shipmentId,
    });
    let so = await owner.query(`SELECT "status"::text FROM "SalesOrder" WHERE "id"=$1`, [soId]);
    expect(so.rows[0].status).toBe('PARTIALLY_SHIPPED');
    let sol = await owner.query(`SELECT "shippedQuantity"::text FROM "SalesOrderLine" WHERE "id"=$1`, [lineId]);
    expect(sol.rows[0].shippedQuantity).toBe('4.000000');

    const mv = await owner.query(
      `SELECT "movementType"::text, "operation", "legNo", "sourceState"::text, "quantity"::text, "businessReferenceType"
       FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId"=$2
       ORDER BY "legNo" ASC`,
      [fx.org.id, sh1.shipmentId],
    );
    expect(mv.rows).toHaveLength(1);
    expect(mv.rows[0]).toMatchObject({
      movementType: 'ISSUE',
      operation: 'post_sales_shipment',
      legNo: 0,
      sourceState: 'ON_HAND',
      quantity: '4.000000',
    });

    const sh2 = await makeShipment(fx, { soId, lineId, qty: '5' });
    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('post2'),
      hash: hashPayload({ p: 2 }),
      shipmentId: sh2.shipmentId,
    });

    const sh3 = await makeShipment(fx, { soId, lineId, qty: '2' });
    await expect(
      postSalesShipment(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('post3'),
        hash: hashPayload({ p: 3 }),
        shipmentId: sh3.shipmentId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'so_over_shipment' });

    const sh4 = await makeShipment(fx, { soId, lineId, qty: '1' });
    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('post4'),
      hash: hashPayload({ p: 4 }),
      shipmentId: sh4.shipmentId,
    });
    so = await owner.query(`SELECT "status"::text FROM "SalesOrder" WHERE "id"=$1`, [soId]);
    expect(so.rows[0].status).toBe('SHIPPED');

    const bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000');

    // tolerance > 0 allows controlled over-shipment
    const fx2 = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx2, '12');
    const so2 = await makeSo(fx2, { qty: '10', tolerance: '2' });
    const t1 = await makeShipment(fx2, { soId: so2.soId, lineId: so2.lineId, qty: '12' });
    await postSalesShipment(runtime, {
      orgId: fx2.org.id,
      actorId: fx2.actor.id,
      key: key('tpost'),
      hash: hashPayload({ t: 1 }),
      shipmentId: t1.shipmentId,
    });
    const sol2 = await owner.query(`SELECT "shippedQuantity"::text FROM "SalesOrderLine" WHERE "id"=$1`, [so2.lineId]);
    expect(sol2.rows[0].shippedQuantity).toBe('12.000000');
  });

  it('DEF-15 inactive placement + D22 QUARANTINED source blocked until QUARANTINE_RELEASE', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '5');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });

    const sh1 = await makeShipment(fx, { soId, lineId, qty: '1' });
    await owner.query(`UPDATE "Product" SET "status"='INACTIVE', "updatedAt"=clock_timestamp() WHERE "id"=$1`, [fx.product.id]);
    await expect(
      postSalesShipment(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('postbad'),
        hash: hashPayload({ pb: 1 }),
        shipmentId: sh1.shipmentId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    await owner.query(`UPDATE "Product" SET "status"='ACTIVE', "updatedAt"=clock_timestamp() WHERE "id"=$1`, [fx.product.id]);

    await expect(
      recordShipmentLine(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('qline'),
        hash: hashPayload({ ql: 1 }),
        shipmentId: sh1.shipmentId,
        soLineId: lineId,
        lineNo: 2,
        shippedQuantity: '1',
        sourceState: 'QUARANTINED',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'sales_shipment_source_state_invalid' });

    // quarantine 2 units then try to ship 4: only 3 available
    const hold = movementKey('hold');
    await postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: hold.key,
      hash: hold.hash,
      movementType: 'QUARANTINE_HOLD',
      quantity: '2',
      productId: fx.product.id,
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      sourceState: 'ON_HAND',
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationState: 'QUARANTINED',
    });
    const sh2 = await makeShipment(fx, { soId, lineId, qty: '4' });
    await expect(
      postSalesShipment(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('postq'),
        hash: hashPayload({ pq: 1 }),
        shipmentId: sh2.shipmentId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'insufficient_stock' });

    const release = movementKey('release');
    await postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: release.key,
      hash: release.hash,
      movementType: 'QUARANTINE_RELEASE',
      quantity: '2',
      productId: fx.product.id,
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      sourceState: 'QUARANTINED',
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationState: 'ON_HAND',
    });
    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('postq2'),
      hash: hashPayload({ pq: 2 }),
      shipmentId: sh2.shipmentId,
    });
  });

  it('D16 idempotency: replay same key/payload, payload mismatch, operation namespace barrier', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '5');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });
    const sh = await makeShipment(fx, { soId, lineId, qty: '5' });

    const k = key('post');
    const h = hashPayload({ p: 1 });
    const first = await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: h, shipmentId: sh.shipmentId });
    const replay = await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: h, shipmentId: sh.shipmentId });
    expect(replay).toBe(first);
    await expect(
      postSalesShipment(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: k,
        hash: hashPayload({ p: 2 }),
        shipmentId: sh.shipmentId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    // namespace barrier: same key under post_movement is a separate namespace
    const mk = await postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: k,
      hash: hashPayload({ m: 1 }),
      movementType: 'RECEIPT',
      quantity: '1',
      productId: fx.product.id,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationState: 'ON_HAND',
    });
    expect(mk).toBeTruthy();

    const bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('1.000000'); // 5 - 5 + 1 (no double issue on replay)
  });

  it('D19 reverse: atomic failure, terminal shipment id, re-create under new id; D7 no unconsume', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });

    const sh = await makeShipment(fx, { soId, lineId, qty: '5' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p1'), hash: hashPayload({ p: 1 }), shipmentId: sh.shipmentId });
    const mvId = (await owner.query(`SELECT "movementId" FROM "SalesShipmentLine" WHERE "salesShipmentId"=$1`, [sh.shipmentId])).rows[0].movementId;
    const direct = movementKey('direct-rev');
    await owner.query(`SELECT public."reverse_stock_movement"($1,$2,$3,$4,$5)`, [fx.org.id, fx.actor.id, direct.key, direct.hash, mvId]);

    await expect(
      reverseSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('revbad'), hash: hashPayload({ rb: 1 }), shipmentId: sh.shipmentId }),
    ).rejects.toMatchObject({ code: '23514' });
    const shRow = await owner.query(`SELECT "status"::text FROM "SalesShipment" WHERE "id"=$1`, [sh.shipmentId]);
    expect(shRow.rows[0].status).toBe('POSTED');
    const sol = await owner.query(`SELECT "shippedQuantity"::text FROM "SalesOrderLine" WHERE "id"=$1`, [lineId]);
    expect(sol.rows[0].shippedQuantity).toBe('5.000000');

    // successful path on a fresh SO
    const so2 = await makeSo(fx, { qty: '5' });
    const sh2 = await makeShipment(fx, { soId: so2.soId, lineId: so2.lineId, qty: '5' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), shipmentId: sh2.shipmentId });
    await reverseSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r2'), hash: hashPayload({ r: 2 }), shipmentId: sh2.shipmentId });

    const sh2Row = await owner.query(`SELECT "status"::text, "reversedByUserId" FROM "SalesShipment" WHERE "id"=$1`, [sh2.shipmentId]);
    expect(sh2Row.rows[0]).toMatchObject({ status: 'REVERSED', reversedByUserId: fx.actor.id });
    const sol2 = await owner.query(`SELECT "shippedQuantity"::text FROM "SalesOrderLine" WHERE "id"=$1`, [so2.lineId]);
    expect(sol2.rows[0].shippedQuantity).toBe('0.000000');
    const so2Row = await owner.query(`SELECT "status"::text FROM "SalesOrder" WHERE "id"=$1`, [so2.soId]);
    expect(so2Row.rows[0].status).toBe('APPROVED');

    await expect(
      postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('prepost'), hash: hashPayload({ pp: 1 }), shipmentId: sh2.shipmentId }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shipment_already_reversed' });

    // D19 re-create under new shipment id
    const sh3 = await makeShipment(fx, { soId: so2.soId, lineId: so2.lineId, qty: '5' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p3'), hash: hashPayload({ p: 3 }), shipmentId: sh3.shipmentId });
    const sh3Row = await owner.query(`SELECT "status"::text FROM "SalesShipment" WHERE "id"=$1`, [sh3.shipmentId]);
    expect(sh3Row.rows[0].status).toBe('POSTED');
  });

  it('D18 shipment_immutable on POSTED and REVERSED header/lines', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '5');
    const { soId, lineId } = await makeSo(fx, { qty: '2' });
    const sh = await makeShipment(fx, { soId, lineId, qty: '2' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), shipmentId: sh.shipmentId });

    await expect(
      owner.query(`UPDATE "SalesShipment" SET "note"='x' WHERE "id"=$1`, [sh.shipmentId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shipment_immutable' });
    await expect(
      owner.query(`UPDATE "SalesShipmentLine" SET "note"='x' WHERE "salesShipmentId"=$1`, [sh.shipmentId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shipment_immutable' });
    await expect(
      owner.query(`DELETE FROM "SalesShipmentLine" WHERE "salesShipmentId"=$1`, [sh.shipmentId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shipment_immutable' });

    await reverseSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), shipmentId: sh.shipmentId });
    await expect(
      owner.query(`UPDATE "SalesShipment" SET "note"='y' WHERE "id"=$1`, [sh.shipmentId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shipment_immutable' });
  });

  it('D15 six sales permissions + direct table DML denied for runtime', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: ['sales.read'] as any });
    await expect(
      createCustomer(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('c'),
        hash: hashPayload({ c: 1 }),
        code: `CUS-${rand()}`,
        name: 'C',
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    const perms = await owner.query(`SELECT "code" FROM "Permission" WHERE "code" LIKE 'sales.%' ORDER BY "code"`);
    expect(perms.rows.map((r: any) => r.code)).toEqual([
      'sales.approve_order',
      'sales.cancel_order',
      'sales.create_order',
      'sales.manage_customer',
      'sales.read',
      'sales.ship',
    ]);

    const manager = await createActor(owner, fx.org.id, ['sales.manage_customer']);
    const cid = await createCustomer(runtime, {
      orgId: fx.org.id,
      actorId: manager.id,
      key: key('c2'),
      hash: hashPayload({ c: 2 }),
      code: `CUS-${rand()}`,
      name: 'C2',
    });
    expect(cid).toBeTruthy();

    for (const table of ['Customer', 'SalesOrder', 'SalesOrderLine', 'SalesOrderLineReservation', 'SalesShipment', 'SalesShipmentLine', 'SalesShipmentLineSerial']) {
      await expect(runtime.query(`DELETE FROM "${table}" WHERE 1=0`)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('D18 sales audit events emitted + DB/TS audit allow-list parity', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '5');
    const { soId, lineId } = await makeSo(fx, { qty: '1' });
    const sh = await makeShipment(fx, { soId, lineId, qty: '1' });
    await submitSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sub'), hash: hashPayload({ sub: 1 }), shipmentId: sh.shipmentId });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), shipmentId: sh.shipmentId });
    await reverseSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), shipmentId: sh.shipmentId });

    const actions = (
      await owner.query(`SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND action LIKE 'sales.%'`, [fx.org.id])
    ).rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'sales.customer.created',
        'sales.order.created',
        'sales.order.submitted',
        'sales.order.approved',
        'sales.shipment.created',
        'sales.shipment.submitted',
        'sales.shipment.posted',
        'sales.shipment.reversed',
      ]),
    );

    const db = await owner.query(`SELECT unnest(public."inventory_audit_allowed_keys"()) AS k ORDER BY 1`);
    const dbKeys = db.rows.map((r: any) => r.k);
    const ts = (await import('../src/audit/audit-metadata.js')).AUDIT_METADATA_ALLOWED_KEYS.slice().sort();
    expect(dbKeys).toEqual(ts);
  });

  it('cross-org / INVITED / SUSPENDED / inactive-org denial with zero side effects', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    const other = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });

    await expect(
      createCustomer(runtime, {
        orgId: fx.org.id,
        actorId: other.actor.id,
        key: key('x'),
        hash: hashPayload({ x: 1 }),
        code: `CUS-${rand()}`,
        name: 'X',
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const count = await owner.query(`SELECT count(*)::int AS c FROM "Customer" WHERE "organizationId"=$1`, [fx.org.id]);
    expect(count.rows[0].c).toBe(0);

    const inactive = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await owner.query(`UPDATE "Organization" SET "status"='SUSPENDED', "updatedAt"=clock_timestamp() WHERE "id"=$1`, [inactive.org.id]);
    await expect(
      createCustomer(runtime, {
        orgId: inactive.org.id,
        actorId: inactive.actor.id,
        key: key('xi'),
        hash: hashPayload({ xi: 1 }),
        code: `CUS-${rand()}`,
        name: 'XI',
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_actor_invalid' });

    for (const status of ['INVITED', 'SUSPENDED'] as const) {
      const u = await createActor(owner, fx.org.id, DB5_PERMISSIONS, { status: status as any });
      await expect(
        createCustomer(runtime, {
          orgId: fx.org.id,
          actorId: u.id,
          key: key(`xu-${status}`),
          hash: hashPayload({ xu: status }),
          code: `CUS-${status}-${rand()}`,
          name: 'XU',
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // posting denial leaves the shipment DRAFT
    await seedStock(fx, '5');
    const so = await makeSo(fx, { qty: '1' });
    const sh = await makeShipment(fx, { soId: so.soId, lineId: so.lineId, qty: '1' });
    await expect(
      postSalesShipment(runtime, { orgId: fx.org.id, actorId: other.actor.id, key: key('xp'), hash: hashPayload({ xp: 1 }), shipmentId: sh.shipmentId }),
    ).rejects.toMatchObject({ code: '42501' });
    const shRow = await owner.query(`SELECT "status"::text FROM "SalesShipment" WHERE "id"=$1`, [sh.shipmentId]);
    expect(shRow.rows[0].status).toBe('DRAFT');
  });

  it('mixed sales+inventory property: reconciliation zero drift', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '15' });

    const sh1 = await makeShipment(fx, { soId, lineId, qty: '4' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p1'), hash: hashPayload({ p: 1 }), shipmentId: sh1.shipmentId });
    const sh2 = await makeShipment(fx, { soId, lineId, qty: '3' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), shipmentId: sh2.shipmentId });
    await reverseSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r2'), hash: hashPayload({ r: 2 }), shipmentId: sh2.shipmentId });
    const sh3 = await makeShipment(fx, { soId, lineId, qty: '2' });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p3'), hash: hashPayload({ p: 3 }), shipmentId: sh3.shipmentId });

    const mk = movementKey('issue');
    await postMovement(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: mk.key,
      hash: mk.hash,
      movementType: 'ISSUE',
      quantity: '1',
      productId: fx.product.id,
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      sourceState: 'ON_HAND',
    });

    const bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('3.000000'); // 10 - 4 - 3 + 3 - 2 - 1
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D13 lot and serial validation on shipment lines', async () => {
    // lot-tracked
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS, trackLots: true });
    const lotId = (
      await owner.query(
        `INSERT INTO "ProductLot" ("organizationId","productId","lotNumber") VALUES ($1,$2,'LOT-1') RETURNING "id"`,
        [fx.org.id, fx.product.id],
      )
    ).rows[0].id as string;
    await seedStock(fx, '3', { lotId });
    const so = await makeSo(fx, { qty: '2' });
    const sh = await createSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sh'),
      hash: hashPayload({ sh: 1 }),
      salesOrderId: so.soId,
      shipmentNumber: `SH-${rand()}`,
    });
    await expect(
      recordShipmentLine(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('l1'),
        hash: hashPayload({ l: 1 }),
        shipmentId: sh,
        soLineId: so.lineId,
        lineNo: 1,
        shippedQuantity: '2',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_required' });
    await recordShipmentLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('l2'),
      hash: hashPayload({ l: 2 }),
      shipmentId: sh,
      soLineId: so.lineId,
      lineNo: 1,
      shippedQuantity: '2',
      lotId,
    });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), shipmentId: sh });

    // serial-tracked
    const fx2 = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS, trackSerials: true });
    const serialIds: string[] = [];
    for (const sn of ['SN-1', 'SN-2']) {
      const r = await owner.query(
        `INSERT INTO "ProductSerial" ("organizationId","productId","serialNumber","status") VALUES ($1,$2,$3,'RECEIVED') RETURNING "id"`,
        [fx2.org.id, fx2.product.id, sn],
      );
      serialIds.push(r.rows[0].id);
    }
    await seedStock(fx2, '2', { serialIds });
    const so2 = await makeSo(fx2, { qty: '2' });
    const sh2 = await createSalesShipment(runtime, {
      orgId: fx2.org.id,
      actorId: fx2.actor.id,
      key: key('sh2'),
      hash: hashPayload({ sh: 2 }),
      salesOrderId: so2.soId,
      shipmentNumber: `SH-${rand()}`,
    });
    await expect(
      recordShipmentLine(runtime, {
        orgId: fx2.org.id,
        actorId: fx2.actor.id,
        key: key('s1'),
        hash: hashPayload({ s: 1 }),
        shipmentId: sh2,
        soLineId: so2.lineId,
        lineNo: 1,
        shippedQuantity: '2',
        serialIds: [serialIds[0]],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_count_mismatch' });
    await recordShipmentLine(runtime, {
      orgId: fx2.org.id,
      actorId: fx2.actor.id,
      key: key('s2'),
      hash: hashPayload({ s: 2 }),
      shipmentId: sh2,
      soLineId: so2.lineId,
      lineNo: 1,
      shippedQuantity: '2',
      serialIds,
    });
    await postSalesShipment(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), shipmentId: sh2 });

    const serials = await owner.query(`SELECT "status"::text FROM "ProductSerial" WHERE "id" = ANY($1::uuid[]) ORDER BY "serialNumber"`, [serialIds]);
    expect(serials.rows.map((r: any) => r.status)).toEqual(['ISSUED', 'ISSUED']);
  });
});
