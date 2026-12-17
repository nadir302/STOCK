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
  DB5B_PERMISSIONS,
  addPurchaseOrderLine,
  approvePurchaseOrder,
  approveSalesOrder,
  cancelPurchaseOrder,
  createActor,
  createCustomer,
  createCustomerReturn,
  createGoodsReceipt,
  createPurchaseOrder,
  createSalesOrder,
  createSalesShipment,
  createSupplier,
  createSupplierReturn,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postCustomerReturn,
  postGoodsReceipt,
  postMovement,
  postSalesShipment,
  postSupplierReturn,
  recordCustomerReturnLine,
  recordGoodsReceiptLine,
  recordShipmentLine,
  recordSupplierReturnLine,
  reverseCustomerReturn,
  reverseGoodsReceipt,
  reverseSalesShipment,
  reverseSupplierReturn,
  setupInventoryOrg,
  submitCustomerReturn,
  submitGoodsReceipt,
  submitPurchaseOrder,
  submitSalesOrder,
  submitSalesShipment,
  submitSupplierReturn,
} from './helpers/inventory.js';

describe('DB-5b returns (runtime)', () => {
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
    const approver = await createActor(owner, fx.org.id, DB5B_PERMISSIONS);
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
      serialIds: args.serialIds ?? null,
    });
    return { shipmentId, shipmentLineId };
  }

  async function makePostedShipment(
    fx: any,
    args: {
      soId: string;
      lineId: string;
      qty: string;
      lotId?: string | null;
      serialIds?: string[] | null;
    },
  ): Promise<{ shipmentId: string; shipmentLineId: string }> {
    const sh = await makeShipment(fx, args);
    await submitSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('shs'),
      hash: hashPayload({ shs: 1 }),
      shipmentId: sh.shipmentId,
    });
    await postSalesShipment(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('shp'),
      hash: hashPayload({ shp: 1 }),
      shipmentId: sh.shipmentId,
    });
    return sh;
  }

  async function makeCustomerReturn(fx: any, soId: string): Promise<string> {
    return createCustomerReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('cr'),
      hash: hashPayload({ cr: 1 }),
      salesOrderId: soId,
      returnNumber: `CR-${rand()}`,
    });
  }

  async function createApprovedPo(
    fx: any,
    opts: { ordered?: string; tolerance?: string } = {},
  ): Promise<{ supplierId: string; poId: string; lineId: string; approver: any }> {
    const supplierId = await createSupplier(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sup'),
      hash: hashPayload({ s: 1 }),
      code: `SUP-${rand()}`,
      name: 'Supplier A',
    });
    const poId = await createPurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('po'),
      hash: hashPayload({ p: 1 }),
      supplierId,
      poNumber: `PO-${rand()}`,
    });
    const lineId = await addPurchaseOrderLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('pol'),
      hash: hashPayload({ l: 1 }),
      poId,
      lineNo: 1,
      productId: fx.product.id,
      orderedQuantity: opts.ordered ?? '10',
      overReceiptTolerance: opts.tolerance ?? '0',
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    await submitPurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('pos'),
      hash: hashPayload({ s: 2 }),
      poId,
    });
    const approver = await createActor(owner, fx.org.id, DB5B_PERMISSIONS);
    await approvePurchaseOrder(runtime, {
      orgId: fx.org.id,
      actorId: approver.id,
      key: key('poa'),
      hash: hashPayload({ a: 1 }),
      poId,
    });
    return { supplierId, poId, lineId, approver };
  }

  async function makeReceipt(
    fx: any,
    args: {
      poId: string;
      lineId: string;
      qty: string;
      lotId?: string | null;
      destinationState?: 'ON_HAND' | 'QUARANTINED';
      post?: boolean;
    },
  ): Promise<{ grId: string; grLineId: string }> {
    const grId = await createGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('gr'),
      hash: hashPayload({ g: 1 }),
      purchaseOrderId: args.poId,
      receiptNumber: `GR-${rand()}`,
    });
    const grLineId = await recordGoodsReceiptLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grl'),
      hash: hashPayload({ gl: 1 }),
      goodsReceiptId: grId,
      purchaseOrderLineId: args.lineId,
      lineNo: 1,
      receivedQuantity: args.qty,
      destinationState: args.destinationState ?? 'ON_HAND',
      lotId: args.lotId ?? null,
    });
    await submitGoodsReceipt(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('grs'),
      hash: hashPayload({ gs: 1 }),
      goodsReceiptId: grId,
    });
    if (args.post !== false) {
      await postGoodsReceipt(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('grp'),
        hash: hashPayload({ gp: 1 }),
        goodsReceiptId: grId,
      });
    }
    return { grId, grLineId };
  }

  async function makeSupplierReturn(fx: any, poId: string): Promise<string> {
    return createSupplierReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sr'),
      hash: hashPayload({ sr: 1 }),
      purchaseOrderId: poId,
      returnNumber: `SR-${rand()}`,
    });
  }

  it('customer return happy path: DRAFT, submit audit-only, POSTED movement, balance, audit events, zero drift', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });
    const sh = await makePostedShipment(fx, { soId, lineId, qty: '5' });

    let bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('5.000000');

    const crId = await makeCustomerReturn(fx, soId);

    // submit requires at least one line
    await expect(
      submitCustomerReturn(runtime, {
        orgId: fx.org.id,
        actorId: fx.actor.id,
        key: key('sub0'),
        hash: hashPayload({ s: 0 }),
        customerReturnId: crId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customer_return_no_lines' });

    const crLineId = await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('crl'),
      hash: hashPayload({ l: 1 }),
      customerReturnId: crId,
      salesShipmentLineId: sh.shipmentLineId,
      lineNo: 1,
      returnedQuantity: '3',
      destinationState: 'ON_HAND',
    });

    await submitCustomerReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('sub'),
      hash: hashPayload({ s: 1 }),
      customerReturnId: crId,
    });
    let cr = await owner.query(
      `SELECT "status"::text, "postedAt", "postedByUserId" FROM "CustomerReturn" WHERE "id"=$1`,
      [crId],
    );
    expect(cr.rows[0]).toMatchObject({ status: 'DRAFT', postedAt: null, postedByUserId: null });

    await postCustomerReturn(runtime, {
      orgId: fx.org.id,
      actorId: fx.actor.id,
      key: key('post'),
      hash: hashPayload({ p: 1 }),
      customerReturnId: crId,
    });
    cr = await owner.query(
      `SELECT "status"::text, "postedAt", "postedByUserId" FROM "CustomerReturn" WHERE "id"=$1`,
      [crId],
    );
    expect(cr.rows[0].status).toBe('POSTED');
    expect(cr.rows[0].postedByUserId).toBe(fx.actor.id);
    expect(cr.rows[0].postedAt).toBeTruthy();

    const crLine = await owner.query(
      `SELECT "movementId" FROM "CustomerReturnLine" WHERE "id"=$1`,
      [crLineId],
    );
    expect(crLine.rows[0].movementId).toBeTruthy();

    const mv = await owner.query(
      `SELECT "movementType"::text, "operation", "legNo", "quantity"::text,
              "sourceWarehouseId", "sourceLocationId", "sourceState"::text,
              "destinationWarehouseId", "destinationLocationId", "destinationState"::text,
              "businessReferenceType", "businessReferenceId"
       FROM "StockMovement" WHERE "id"=$1`,
      [crLine.rows[0].movementId],
    );
    expect(mv.rows[0]).toMatchObject({
      movementType: 'CUSTOMER_RETURN',
      operation: 'post_customer_return',
      legNo: 0,
      quantity: '3.000000',
      sourceWarehouseId: null,
      sourceLocationId: null,
      sourceState: 'ON_HAND',
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
      destinationState: 'ON_HAND',
      businessReferenceType: 'CUSTOMER_RETURN',
      businessReferenceId: crId,
    });

    bal = await getBalance(runtime, {
      orgId: fx.org.id,
      productId: fx.product.id,
      warehouseId: fx.warehouse.id,
      locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('8.000000');

    const so = await owner.query(`SELECT "status"::text FROM "SalesOrder" WHERE "id"=$1`, [soId]);
    expect(so.rows[0].status).toBe('SHIPPED');

    const actions = (
      await owner.query(
        `SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetId" IN ($2,$3) ORDER BY "occurredAt" ASC`,
        [fx.org.id, crId, crLineId],
      )
    ).rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'returns.customer_return.created',
        'returns.customer_return.submitted',
        'returns.customer_return.posted',
      ]),
    );

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('customer return net guard, QUARANTINED destination, multi-line rollback, reversal frees the guard', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });
    const sh = await makePostedShipment(fx, { soId, lineId, qty: '5' });

    // CR1 qty 3 POSTED
    const cr1 = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('l1'), hash: hashPayload({ l: 1 }),
      customerReturnId: cr1, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '3',
    });
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p1'), hash: hashPayload({ p: 1 }), customerReturnId: cr1,
    });

    // CR2 qty 3 exceeds 5 - 3 = 2
    const cr2 = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('l2'), hash: hashPayload({ l: 2 }),
      customerReturnId: cr2, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '3',
    });
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), customerReturnId: cr2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_exceeds_shipped' });
    let cr2Row = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [cr2]);
    expect(cr2Row.rows[0].status).toBe('DRAFT');
    const cr2Line = await owner.query(`SELECT "movementId" FROM "CustomerReturnLine" WHERE "customerReturnId"=$1`, [cr2]);
    expect(cr2Line.rows[0].movementId).toBeNull();
    const mvCount = await owner.query(
      `SELECT count(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='CUSTOMER_RETURN' AND "businessReferenceId"=$2`,
      [fx.org.id, cr2],
    );
    expect(mvCount.rows[0].c).toBe(0);

    // CR3 qty 2 destination QUARANTINED -> POSTED then REVERSED
    const cr3 = await makeCustomerReturn(fx, soId);
    const cr3LineId = await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('l3'), hash: hashPayload({ l: 3 }),
      customerReturnId: cr3, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '2',
      destinationState: 'QUARANTINED',
    });
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p3'), hash: hashPayload({ p: 3 }), customerReturnId: cr3,
    });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000');
    expect(bal?.quarantinedQuantity).toBe('2.000000');
    expect(bal?.availableQuantity).toBe('8.000000');

    await reverseCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('r3'), hash: hashPayload({ r: 3 }), customerReturnId: cr3,
    });
    const cr3Row = await owner.query(
      `SELECT "status"::text, "reversedByUserId" FROM "CustomerReturn" WHERE "id"=$1`,
      [cr3],
    );
    expect(cr3Row.rows[0]).toMatchObject({ status: 'REVERSED', reversedByUserId: fx.actor.id });
    const cr3Line = await owner.query(
      `SELECT "movementId" FROM "CustomerReturnLine" WHERE "id"=$1`,
      [cr3LineId],
    );
    const revMv = await owner.query(
      `SELECT "movementType"::text, "sourceWarehouseId", "sourceLocationId", "sourceState"::text,
              "destinationWarehouseId", "destinationLocationId", "destinationState"::text,
              "reversalOfMovementId"
       FROM "StockMovement" WHERE "organizationId"=$1 AND "reversalOfMovementId"=$2`,
      [fx.org.id, cr3Line.rows[0].movementId],
    );
    expect(revMv.rows[0]).toMatchObject({
      movementType: 'REVERSAL',
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      sourceState: 'QUARANTINED',
      destinationWarehouseId: null,
      destinationLocationId: null,
      destinationState: 'ON_HAND',
      reversalOfMovementId: cr3Line.rows[0].movementId,
    });
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('8.000000');
    expect(bal?.quarantinedQuantity).toBe('0.000000');

    // Net guard only counts POSTED returns: CR1(3) + CR4(3) > 5 rejected; CR5(2) accepted.
    const cr4 = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('l4'), hash: hashPayload({ l: 4 }),
      customerReturnId: cr4, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '3',
    });
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('p4'), hash: hashPayload({ p: 4 }), customerReturnId: cr4,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_exceeds_shipped' });

    const cr5 = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('l5'), hash: hashPayload({ l: 5 }),
      customerReturnId: cr5, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '2',
    });
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p5'), hash: hashPayload({ p: 5 }), customerReturnId: cr5,
    });
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000');

    // Same-document multi-line guard: 3 + 3 against shipped 5 rolls back atomically.
    const so2 = await makeSo(fx, { qty: '5' });
    const sh2 = await makePostedShipment(fx, { soId: so2.soId, lineId: so2.lineId, qty: '5' });
    const crM = await makeCustomerReturn(fx, so2.soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('m1'), hash: hashPayload({ m: 1 }),
      customerReturnId: crM, salesShipmentLineId: sh2.shipmentLineId, lineNo: 1, returnedQuantity: '3',
    });
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('m2'), hash: hashPayload({ m: 2 }),
      customerReturnId: crM, salesShipmentLineId: sh2.shipmentLineId, lineNo: 2, returnedQuantity: '3',
    });
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('pm'), hash: hashPayload({ pm: 1 }), customerReturnId: crM,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_exceeds_shipped' });
    const crMRow = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [crM]);
    expect(crMRow.rows[0].status).toBe('DRAFT');
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('5.000000');

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D20 shipment reversal interaction, immutability guards, terminal REVERSED, no reversal-of-reversal', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });
    const sh = await makePostedShipment(fx, { soId, lineId, qty: '5' });

    // DRAFT return created while shipment is POSTED, posted only after reversal
    const crDraft = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('d1'), hash: hashPayload({ d: 1 }),
      customerReturnId: crDraft, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '2',
    });

    // POSTED return existing before the shipment reversal
    const crPosted = await makeCustomerReturn(fx, soId);
    const crPostedLine = await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('d2'), hash: hashPayload({ d: 2 }),
      customerReturnId: crPosted, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '2',
    });
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('d3'), hash: hashPayload({ d: 3 }), customerReturnId: crPosted,
    });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('7.000000');

    // Non-serial shipment reversal succeeds despite POSTED return (D20).
    await reverseSalesShipment(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sr'), hash: hashPayload({ sr: 1 }), shipmentId: sh.shipmentId,
    });
    const shRow = await owner.query(`SELECT "status"::text FROM "SalesShipment" WHERE "id"=$1`, [sh.shipmentId]);
    expect(shRow.rows[0].status).toBe('REVERSED');
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('12.000000');

    // Posting against a REVERSED shipment is rejected.
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('d4'), hash: hashPayload({ d: 4 }), customerReturnId: crDraft,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_shipment_not_posted' });
    const crDraftRow = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [crDraft]);
    expect(crDraftRow.rows[0].status).toBe('DRAFT');
    const freshCr = await makeCustomerReturn(fx, soId);
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('d5'), hash: hashPayload({ d: 5 }),
        customerReturnId: freshCr, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_shipment_not_posted' });

    // Existing POSTED return remains POSTED and reversible.
    const postedRow = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [crPosted]);
    expect(postedRow.rows[0].status).toBe('POSTED');

    // DRAFT cannot be reversed.
    await expect(
      reverseCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('dr'), hash: hashPayload({ dr: 1 }), customerReturnId: crDraft,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customer_return_status_invalid' });

    await reverseCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('r1'), hash: hashPayload({ r: 1 }), customerReturnId: crPosted,
    });
    // Terminal: same-id reverse and post after REVERSED.
    await expect(
      reverseCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('r2'), hash: hashPayload({ r: 2 }), customerReturnId: crPosted,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('r3'), hash: hashPayload({ r: 3 }), customerReturnId: crPosted,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });

    // Direct owner DML triggers on POSTED/REVERSED header and lines.
    await expect(
      owner.query(`UPDATE "CustomerReturn" SET "note"='x' WHERE "id"=$1`, [crPosted]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`DELETE FROM "CustomerReturn" WHERE "id"=$1`, [crPosted]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`UPDATE "CustomerReturnLine" SET "returnedQuantity"=1 WHERE "id"=$1`, [crPostedLine]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`DELETE FROM "CustomerReturnLine" WHERE "id"=$1`, [crPostedLine]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });

    // DRAFT identity immutability + direct status transition guards.
    await expect(
      owner.query(`UPDATE "CustomerReturn" SET "returnNumber"='HACK' WHERE "id"=$1`, [crDraft]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`UPDATE "CustomerReturn" SET "status"='REVERSED' WHERE "id"=$1`, [crDraft]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customer_return_status_transition_invalid' });
    await expect(
      owner.query(`UPDATE "CustomerReturn" SET "status"='POSTED' WHERE "id"=$1`, [crDraft]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'customer_return_post_invalid' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D13 customer return lot/serial validation, QUARANTINED + DEF-15 inactive placement', async () => {
    // Lot-tracked
    const fxLot = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS, trackLots: true });
    const lot1 = (await createProductLot(owner, { organizationId: fxLot.org.id, productId: fxLot.product.id, lotNumber: 'LOT-1' })).id;
    const lot2 = (await createProductLot(owner, { organizationId: fxLot.org.id, productId: fxLot.product.id, lotNumber: 'LOT-2' })).id;
    await seedStock(fxLot, '5', { lotId: lot1 });
    const soLot = await makeSo(fxLot, { qty: '5' });
    const shLot = await makePostedShipment(fxLot, { soId: soLot.soId, lineId: soLot.lineId, qty: '5', lotId: lot1 });
    const crLot = await makeCustomerReturn(fxLot, soLot.soId);

    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxLot.org.id, actorId: fxLot.actor.id, key: key('ll1'), hash: hashPayload({ l: 1 }),
        customerReturnId: crLot, salesShipmentLineId: shLot.shipmentLineId, lineNo: 1, returnedQuantity: '2',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_required' });
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxLot.org.id, actorId: fxLot.actor.id, key: key('ll2'), hash: hashPayload({ l: 2 }),
        customerReturnId: crLot, salesShipmentLineId: shLot.shipmentLineId, lineNo: 1, returnedQuantity: '2', lotId: lot2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_lot_mismatch' });
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxLot.org.id, actorId: fxLot.actor.id, key: key('ll3'), hash: hashPayload({ l: 3 }),
        customerReturnId: crLot, salesShipmentLineId: shLot.shipmentLineId, lineNo: 1, returnedQuantity: '0', lotId: lot1,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'movement_quantity_invalid' });
    await recordCustomerReturnLine(runtime, {
      orgId: fxLot.org.id, actorId: fxLot.actor.id, key: key('ll4'), hash: hashPayload({ l: 4 }),
      customerReturnId: crLot, salesShipmentLineId: shLot.shipmentLineId, lineNo: 1, returnedQuantity: '2', lotId: lot1,
    });
    await postCustomerReturn(runtime, {
      orgId: fxLot.org.id, actorId: fxLot.actor.id, key: key('pl'), hash: hashPayload({ p: 1 }), customerReturnId: crLot,
    });
    let bal = await getBalance(runtime, {
      orgId: fxLot.org.id, productId: fxLot.product.id, warehouseId: fxLot.warehouse.id, locationId: fxLot.location.id, lotId: lot1,
    });
    expect(bal?.onHandQuantity).toBe('2.000000');

    // Serial-tracked
    const fxSn = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS, trackSerials: true });
    const s1 = await createProductSerial(owner, { organizationId: fxSn.org.id, productId: fxSn.product.id, serialNumber: 'SN-1' });
    const s2 = await createProductSerial(owner, { organizationId: fxSn.org.id, productId: fxSn.product.id, serialNumber: 'SN-2' });
    const serialIds = [s1.id, s2.id];
    await seedStock(fxSn, '2', { serialIds });
    const soSn = await makeSo(fxSn, { qty: '2' });
    const shSn = await makePostedShipment(fxSn, { soId: soSn.soId, lineId: soSn.lineId, qty: '2', serialIds });
    const crSn = await makeCustomerReturn(fxSn, soSn.soId);

    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn1'), hash: hashPayload({ s: 1 }),
        customerReturnId: crSn, salesShipmentLineId: shSn.shipmentLineId, lineNo: 1, returnedQuantity: '1', serialIds: [s1.id, s2.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_count_mismatch' });
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn2'), hash: hashPayload({ s: 2 }),
        customerReturnId: crSn, salesShipmentLineId: shSn.shipmentLineId, lineNo: 1, returnedQuantity: '1.5', serialIds: [s1.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_quantity_invalid' });

    const otherProduct = await createProduct(owner, { organizationId: fxSn.org.id, baseUnitId: fxSn.unit.id, trackSerials: true });
    const otherSn = await createProductSerial(owner, { organizationId: fxSn.org.id, productId: otherProduct.id, serialNumber: 'SN-OTHER' });
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn3'), hash: hashPayload({ s: 3 }),
        customerReturnId: crSn, salesShipmentLineId: shSn.shipmentLineId, lineNo: 1, returnedQuantity: '1', serialIds: [otherSn.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_product_mismatch' });

    const receivedSn = await createProductSerial(owner, { organizationId: fxSn.org.id, productId: fxSn.product.id, serialNumber: 'SN-REC' });
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn4'), hash: hashPayload({ s: 4 }),
        customerReturnId: crSn, salesShipmentLineId: shSn.shipmentLineId, lineNo: 1, returnedQuantity: '1', serialIds: [receivedSn.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_transition_invalid' });

    // Same-product serial in ISSUED state but not on the referenced shipment line.
    const issuedSn = await createProductSerial(owner, { organizationId: fxSn.org.id, productId: fxSn.product.id, serialNumber: 'SN-ISS' });
    await seedStock(fxSn, '1', { serialIds: [issuedSn.id] });
    const issueMk = movementKey('issue-sn');
    await postMovement(runtime, {
      orgId: fxSn.org.id, actorId: fxSn.actor.id, key: issueMk.key, hash: issueMk.hash,
      movementType: 'ISSUE', quantity: '1', productId: fxSn.product.id,
      sourceWarehouseId: fxSn.warehouse.id, sourceLocationId: fxSn.location.id, sourceState: 'ON_HAND',
      serialIds: [issuedSn.id],
    });
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn5'), hash: hashPayload({ s: 5 }),
        customerReturnId: crSn, salesShipmentLineId: shSn.shipmentLineId, lineNo: 1, returnedQuantity: '1', serialIds: [issuedSn.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_not_on_shipment' });

    // Non-serial product rejects serials (fresh DRAFT return; crLot is already POSTED).
    const crLotDraft = await makeCustomerReturn(fxLot, soLot.soId);
    await expect(
      recordCustomerReturnLine(runtime, {
        orgId: fxLot.org.id, actorId: fxLot.actor.id, key: key('ns1'), hash: hashPayload({ n: 1 }),
        customerReturnId: crLotDraft, salesShipmentLineId: shLot.shipmentLineId, lineNo: 1, returnedQuantity: '1', lotId: lot1,
        serialIds: [s1.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_not_allowed' });

    const crSnLine = await recordCustomerReturnLine(runtime, {
      orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn6'), hash: hashPayload({ s: 6 }),
      customerReturnId: crSn, salesShipmentLineId: shSn.shipmentLineId, lineNo: 1, returnedQuantity: '2', serialIds,
    });
    await postCustomerReturn(runtime, {
      orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn7'), hash: hashPayload({ s: 7 }), customerReturnId: crSn,
    });
    let statuses = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "serialNumber"`,
      [serialIds],
    );
    expect(statuses.rows.map((r: any) => r.status)).toEqual(['RETURNED', 'RETURNED']);

    // D20 / DB-3 interaction: for serialized lines the later shipment reversal is blocked by
    // DB-3's serial guard (the return movement is a later effective link on the serial).
    await expect(
      reverseSalesShipment(runtime, {
        orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('snshrev'), hash: hashPayload({ s: 9 }), shipmentId: shSn.shipmentId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_status_link_mismatch' });
    const shAfterFailedRev = await owner.query(`SELECT "status"::text FROM "SalesShipment" WHERE "id"=$1`, [shSn.shipmentId]);
    expect(shAfterFailedRev.rows[0].status).toBe('POSTED');
    const crAfterFailedRev = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [crSn]);
    expect(crAfterFailedRev.rows[0].status).toBe('POSTED');
    statuses = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "serialNumber"`,
      [serialIds],
    );
    expect(statuses.rows.map((r: any) => r.status)).toEqual(['RETURNED', 'RETURNED']);

    await reverseCustomerReturn(runtime, {
      orgId: fxSn.org.id, actorId: fxSn.actor.id, key: key('sn8'), hash: hashPayload({ s: 8 }), customerReturnId: crSn,
    });
    statuses = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "serialNumber"`,
      [serialIds],
    );
    expect(statuses.rows.map((r: any) => r.status)).toEqual(['ISSUED', 'ISSUED']);
    expect(crSnLine).toBeTruthy();

    // DEF-15 inactive product / warehouse / location blocks posting
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '5');
    const so = await makeSo(fx, { qty: '2' });
    const sh = await makePostedShipment(fx, { soId: so.soId, lineId: so.lineId, qty: '2' });
    const cr = await makeCustomerReturn(fx, so.soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('i1'), hash: hashPayload({ i: 1 }),
      customerReturnId: cr, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '1',
    });
    await owner.query(`UPDATE "Product" SET "status"='INACTIVE' WHERE "id"=$1`, [fx.product.id]);
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('ip1'), hash: hashPayload({ ip: 1 }), customerReturnId: cr,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    await owner.query(`UPDATE "Product" SET "status"='ACTIVE' WHERE "id"=$1`, [fx.product.id]);
    await owner.query(`UPDATE "Warehouse" SET "status"='INACTIVE' WHERE "id"=$1`, [fx.warehouse.id]);
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('ip2'), hash: hashPayload({ ip: 2 }), customerReturnId: cr,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    await owner.query(`UPDATE "Warehouse" SET "status"='ACTIVE' WHERE "id"=$1`, [fx.warehouse.id]);
    await owner.query(`UPDATE "StorageLocation" SET "status"='INACTIVE' WHERE "id"=$1`, [fx.location.id]);
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('ip3'), hash: hashPayload({ ip: 3 }), customerReturnId: cr,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    const crRow = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [cr]);
    expect(crRow.rows[0].status).toBe('DRAFT');
    await expectZeroReconciliation(owner, fx.org.id);
    await expectZeroReconciliation(owner, fxLot.org.id);
    await expectZeroReconciliation(owner, fxSn.org.id);
  });

  it('supplier return happy path: DRAFT, submit audit-only, POSTED movement, projection, PO status unchanged, zero drift', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
    const gr = await makeReceipt(fx, { poId, lineId, qty: '6' });

    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('6.000000');
    let pol = await owner.query(
      `SELECT "receivedQuantity"::text, "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`,
      [lineId],
    );
    expect(pol.rows[0]).toMatchObject({ receivedQuantity: '6.000000', returnedQuantity: '0.000000' });
    let po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('PARTIALLY_RECEIVED');

    const srId = await makeSupplierReturn(fx, poId);
    await expect(
      submitSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('s0'), hash: hashPayload({ s: 0 }), supplierReturnId: srId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'supplier_return_no_lines' });

    const srLineId = await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('srl'), hash: hashPayload({ sl: 1 }),
      supplierReturnId: srId, purchaseOrderLineId: lineId, goodsReceiptLineId: gr.grLineId,
      lineNo: 1, returnedQuantity: '2', sourceState: 'ON_HAND',
    });
    await submitSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ss'), hash: hashPayload({ ss: 1 }), supplierReturnId: srId,
    });
    let sr = await owner.query(
      `SELECT "status"::text, "postedAt", "postedByUserId" FROM "SupplierReturn" WHERE "id"=$1`,
      [srId],
    );
    expect(sr.rows[0]).toMatchObject({ status: 'DRAFT', postedAt: null, postedByUserId: null });

    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sp'), hash: hashPayload({ sp: 1 }), supplierReturnId: srId,
    });
    sr = await owner.query(
      `SELECT "status"::text, "postedAt", "postedByUserId" FROM "SupplierReturn" WHERE "id"=$1`,
      [srId],
    );
    expect(sr.rows[0].status).toBe('POSTED');
    expect(sr.rows[0].postedByUserId).toBe(fx.actor.id);
    expect(sr.rows[0].postedAt).toBeTruthy();

    const srLine = await owner.query(`SELECT "movementId" FROM "SupplierReturnLine" WHERE "id"=$1`, [srLineId]);
    expect(srLine.rows[0].movementId).toBeTruthy();
    const mv = await owner.query(
      `SELECT "movementType"::text, "operation", "legNo", "quantity"::text,
              "sourceWarehouseId", "sourceLocationId", "sourceState"::text,
              "destinationWarehouseId", "destinationLocationId", "destinationState"::text,
              "businessReferenceType", "businessReferenceId"
       FROM "StockMovement" WHERE "id"=$1`,
      [srLine.rows[0].movementId],
    );
    expect(mv.rows[0]).toMatchObject({
      movementType: 'SUPPLIER_RETURN',
      operation: 'post_supplier_return',
      legNo: 0,
      quantity: '2.000000',
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      sourceState: 'ON_HAND',
      destinationWarehouseId: null,
      destinationLocationId: null,
      destinationState: 'ON_HAND',
      businessReferenceType: 'SUPPLIER_RETURN',
      businessReferenceId: srId,
    });

    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('4.000000');
    pol = await owner.query(
      `SELECT "receivedQuantity"::text, "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`,
      [lineId],
    );
    expect(pol.rows[0]).toMatchObject({ receivedQuantity: '6.000000', returnedQuantity: '2.000000' });
    po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('PARTIALLY_RECEIVED');

    const actions = (
      await owner.query(
        `SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetId" IN ($2,$3) ORDER BY "occurredAt" ASC`,
        [fx.org.id, srId, srLineId],
      )
    ).rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'returns.supplier_return.created',
        'returns.supplier_return.submitted',
        'returns.supplier_return.posted',
      ]),
    );

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('supplier return net guard, returnedQuantity projection, reversal restore, multi-line rollback, PO status unchanged', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
    await makeReceipt(fx, { poId, lineId, qty: '6' });

    const mkSrLine = async (qty: string, lineNo = 1) => {
      const srId = await makeSupplierReturn(fx, poId);
      await recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('l'), hash: hashPayload({ l: qty }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo, returnedQuantity: qty,
      });
      return srId;
    };

    const sr1 = await mkSrLine('4');
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p1'), hash: hashPayload({ p: 1 }), supplierReturnId: sr1,
    });
    let pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('4.000000');

    // SR2 qty 3: 4 + 3 > 6 rejected, projection/stock untouched.
    const sr2 = await mkSrLine('3');
    await expect(
      postSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), supplierReturnId: sr2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_exceeds_received' });
    const sr2Row = await owner.query(`SELECT "status"::text FROM "SupplierReturn" WHERE "id"=$1`, [sr2]);
    expect(sr2Row.rows[0].status).toBe('DRAFT');
    const sr2Line = await owner.query(`SELECT "movementId" FROM "SupplierReturnLine" WHERE "supplierReturnId"=$1`, [sr2]);
    expect(sr2Line.rows[0].movementId).toBeNull();
    pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('4.000000');
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('2.000000');

    // SR3 qty 2 completes the full received quantity.
    const sr3 = await mkSrLine('2');
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p3'), hash: hashPayload({ p: 3 }), supplierReturnId: sr3,
    });
    pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('6.000000');
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('0.000000');

    // Reverse SR1 (4) -> projection 2, stock 4; reverse SR3 (2) -> projection 0, stock 6.
    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('r1'), hash: hashPayload({ r: 1 }), supplierReturnId: sr1,
    });
    pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('2.000000');
    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('r3'), hash: hashPayload({ r: 3 }), supplierReturnId: sr3,
    });
    pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('0.000000');
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('6.000000');

    // Guard is freed after reversal: full received qty can be returned again.
    const sr4 = await mkSrLine('6');
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p4'), hash: hashPayload({ p: 4 }), supplierReturnId: sr4,
    });
    pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('6.000000');
    const po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('PARTIALLY_RECEIVED');

    // Multi-line atomic rollback: same PO line referenced twice, 4 + 3 > 6.
    const fxM = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const poM = await createApprovedPo(fxM, { ordered: '10' });
    const grM = await makeReceipt(fxM, { poId: poM.poId, lineId: poM.lineId, qty: '6' });
    const srM = await makeSupplierReturn(fxM, poM.poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fxM.org.id, actorId: fxM.actor.id, key: key('ml1'), hash: hashPayload({ m: 1 }),
      supplierReturnId: srM, purchaseOrderLineId: poM.lineId, goodsReceiptLineId: grM.grLineId,
      lineNo: 1, returnedQuantity: '4',
    });
    await recordSupplierReturnLine(runtime, {
      orgId: fxM.org.id, actorId: fxM.actor.id, key: key('ml2'), hash: hashPayload({ m: 2 }),
      supplierReturnId: srM, purchaseOrderLineId: poM.lineId, goodsReceiptLineId: grM.grLineId,
      lineNo: 2, returnedQuantity: '3',
    });
    await expect(
      postSupplierReturn(runtime, {
        orgId: fxM.org.id, actorId: fxM.actor.id, key: key('pm'), hash: hashPayload({ pm: 1 }), supplierReturnId: srM,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_exceeds_received' });
    const srMRow = await owner.query(`SELECT "status"::text FROM "SupplierReturn" WHERE "id"=$1`, [srM]);
    expect(srMRow.rows[0].status).toBe('DRAFT');
    const polM = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [poM.lineId]);
    expect(polM.rows[0].returnedQuantity).toBe('0.000000');
    const balM = await getBalance(runtime, {
      orgId: fxM.org.id, productId: fxM.product.id, warehouseId: fxM.warehouse.id, locationId: fxM.location.id,
    });
    expect(balM?.onHandQuantity).toBe('6.000000');

    // Fully received PO stays RECEIVED after supplier return.
    const fxF = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const poF = await createApprovedPo(fxF, { ordered: '6' });
    await makeReceipt(fxF, { poId: poF.poId, lineId: poF.lineId, qty: '6' });
    const poBefore = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poF.poId]);
    expect(poBefore.rows[0].status).toBe('RECEIVED');
    const srF = await makeSupplierReturn(fxF, poF.poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fxF.org.id, actorId: fxF.actor.id, key: key('fl'), hash: hashPayload({ f: 1 }),
      supplierReturnId: srF, purchaseOrderLineId: poF.lineId, lineNo: 1, returnedQuantity: '2',
    });
    await postSupplierReturn(runtime, {
      orgId: fxF.org.id, actorId: fxF.actor.id, key: key('fp'), hash: hashPayload({ fp: 1 }), supplierReturnId: srF,
    });
    const poAfter = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poF.poId]);
    expect(poAfter.rows[0].status).toBe('RECEIVED');
    await expectZeroReconciliation(owner, fxF.org.id);
    await expectZeroReconciliation(owner, fxM.org.id);
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('supplier return lot validation, optional goods receipt link, QUARANTINED source, PO status guards, DEF-15', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS, trackLots: true });
    const lot1 = (await createProductLot(owner, { organizationId: fx.org.id, productId: fx.product.id, lotNumber: 'LOT-1' })).id;
    const lot2 = (await createProductLot(owner, { organizationId: fx.org.id, productId: fx.product.id, lotNumber: 'LOT-2' })).id;
    const po1 = await createApprovedPo(fx, { ordered: '10' });
    const gr1 = await makeReceipt(fx, {
      poId: po1.poId, lineId: po1.lineId, qty: '5', lotId: lot1, destinationState: 'QUARANTINED',
    });

    // Second PO for cross-PO reference mismatch checks.
    const po2 = await createApprovedPo(fx, { ordered: '5' });
    const gr2 = await makeReceipt(fx, { poId: po2.poId, lineId: po2.lineId, qty: '1', lotId: lot2 });

    // DRAFT receipt line on po1.
    const draftGrId = await createGoodsReceipt(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('dgr'), hash: hashPayload({ dg: 1 }),
      purchaseOrderId: po1.poId, receiptNumber: `GR-${rand()}`,
    });
    const draftGrLineId = await recordGoodsReceiptLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('dgrl'), hash: hashPayload({ dgl: 1 }),
      goodsReceiptId: draftGrId, purchaseOrderLineId: po1.lineId, lineNo: 1, receivedQuantity: '1', lotId: lot1,
    });

    const srId = await makeSupplierReturn(fx, po1.poId);
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v1'), hash: hashPayload({ v: 1 }),
        supplierReturnId: srId, purchaseOrderLineId: po1.lineId,
        goodsReceiptLineId: '00000000-0000-4000-8000-000000000001', lineNo: 1, returnedQuantity: '1', lotId: lot1,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'goods_receipt_line_not_found' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v2'), hash: hashPayload({ v: 2 }),
        supplierReturnId: srId, purchaseOrderLineId: po2.lineId, lineNo: 1, returnedQuantity: '1', lotId: lot2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'supplier_return_po_line_mismatch' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v3'), hash: hashPayload({ v: 3 }),
        supplierReturnId: srId, purchaseOrderLineId: po1.lineId, goodsReceiptLineId: gr2.grLineId,
        lineNo: 1, returnedQuantity: '1', lotId: lot2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'goods_receipt_line_mismatch' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v4'), hash: hashPayload({ v: 4 }),
        supplierReturnId: srId, purchaseOrderLineId: po1.lineId, goodsReceiptLineId: draftGrLineId,
        lineNo: 1, returnedQuantity: '1', lotId: lot1,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'goods_receipt_not_posted' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v5'), hash: hashPayload({ v: 5 }),
        supplierReturnId: srId, purchaseOrderLineId: po1.lineId, goodsReceiptLineId: gr1.grLineId,
        lineNo: 1, returnedQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_required' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v6'), hash: hashPayload({ v: 6 }),
        supplierReturnId: srId, purchaseOrderLineId: po1.lineId, goodsReceiptLineId: gr1.grLineId,
        lineNo: 1, returnedQuantity: '1', lotId: lot2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_lot_mismatch' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('v7'), hash: hashPayload({ v: 7 }),
        supplierReturnId: srId, purchaseOrderLineId: po1.lineId, goodsReceiptLineId: gr1.grLineId,
        lineNo: 2, returnedQuantity: '1', lotId: lot1, serialIds: ['00000000-0000-4000-8000-000000000002'],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_not_allowed' });

    // Valid QUARANTINED-source return with receipt link.
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('v8'), hash: hashPayload({ v: 8 }),
      supplierReturnId: srId, purchaseOrderLineId: po1.lineId, goodsReceiptLineId: gr1.grLineId,
      lineNo: 1, returnedQuantity: '2', sourceState: 'QUARANTINED', lotId: lot1,
    });
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('vp'), hash: hashPayload({ vp: 1 }), supplierReturnId: srId,
    });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, lotId: lot1,
    });
    expect(bal?.onHandQuantity).toBe('3.000000');
    expect(bal?.quarantinedQuantity).toBe('3.000000');
    const mv = await owner.query(
      `SELECT m."movementType"::text, m."sourceState"::text, m."destinationState"::text,
              m."sourceWarehouseId", m."sourceLocationId", m."destinationWarehouseId",
              m."businessReferenceType", m."businessReferenceId"
       FROM "StockMovement" m
       JOIN "SupplierReturnLine" l ON l."organizationId"=m."organizationId" AND l."movementId"=m."id"
       WHERE l."supplierReturnId"=$1`,
      [srId],
    );
    expect(mv.rows[0]).toMatchObject({
      movementType: 'SUPPLIER_RETURN',
      sourceState: 'QUARANTINED',
      destinationState: 'ON_HAND',
      sourceWarehouseId: fx.warehouse.id,
      sourceLocationId: fx.location.id,
      destinationWarehouseId: null,
      businessReferenceType: 'SUPPLIER_RETURN',
      businessReferenceId: srId,
    });
    const poRow = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [po1.poId]);
    expect(poRow.rows[0].status).toBe('PARTIALLY_RECEIVED');
    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('vr'), hash: hashPayload({ vr: 1 }), supplierReturnId: srId,
    });
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, lotId: lot1,
    });
    expect(bal?.onHandQuantity).toBe('5.000000');
    expect(bal?.quarantinedQuantity).toBe('5.000000');

    // Header validation: blank return number, duplicate return number, non-returnable PO statuses.
    await expect(
      createSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('h1'), hash: hashPayload({ h: 1 }),
        purchaseOrderId: po1.poId, returnNumber: '   ',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'supplier_return_shape_invalid' });
    const existingNum = (
      await owner.query(`SELECT "returnNumber" FROM "SupplierReturn" WHERE "id"=$1`, [srId])
    ).rows[0].returnNumber as string;
    await expect(
      createSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('h2'), hash: hashPayload({ h: 2 }),
        purchaseOrderId: po1.poId, returnNumber: existingNum,
      }),
    ).rejects.toMatchObject({ code: '23505' });

    const fxD = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const supplierId = await createSupplier(runtime, {
      orgId: fxD.org.id, actorId: fxD.actor.id, key: key('ds'), hash: hashPayload({ ds: 1 }),
      code: `SUP-${rand()}`, name: 'Supplier D',
    });
    const draftPo = await createPurchaseOrder(runtime, {
      orgId: fxD.org.id, actorId: fxD.actor.id, key: key('dp'), hash: hashPayload({ dp: 1 }),
      supplierId, poNumber: `PO-${rand()}`,
    });
    await expect(
      createSupplierReturn(runtime, {
        orgId: fxD.org.id, actorId: fxD.actor.id, key: key('dpsr'), hash: hashPayload({ dp: 2 }),
        purchaseOrderId: draftPo, returnNumber: `SR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'purchase_order_status_invalid' });

    // Posting a draft supplier return against a PO cancelled before posting is rejected.
    const poC = await createApprovedPo(fxD, { ordered: '1' });
    const srC = await makeSupplierReturn(fxD, poC.poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fxD.org.id, actorId: fxD.actor.id, key: key('cl'), hash: hashPayload({ c: 1 }),
      supplierReturnId: srC, purchaseOrderLineId: poC.lineId, lineNo: 1, returnedQuantity: '1',
    });
    await cancelPurchaseOrder(runtime, {
      orgId: fxD.org.id, actorId: fxD.actor.id, key: key('cpo'), hash: hashPayload({ c: 2 }), poId: poC.poId,
    });
    await expect(
      postSupplierReturn(runtime, {
        orgId: fxD.org.id, actorId: fxD.actor.id, key: key('cpost'), hash: hashPayload({ c: 3 }), supplierReturnId: srC,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'purchase_order_status_invalid' });
    await expect(
      createSupplierReturn(runtime, {
        orgId: fxD.org.id, actorId: fxD.actor.id, key: key('ccr'), hash: hashPayload({ c: 4 }),
        purchaseOrderId: poC.poId, returnNumber: `SR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'purchase_order_status_invalid' });

    // DEF-15 inactive product / warehouse / location blocks posting.
    const fxI = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const poI = await createApprovedPo(fxI, { ordered: '5' });
    await makeReceipt(fxI, { poId: poI.poId, lineId: poI.lineId, qty: '5' });
    const srI = await makeSupplierReturn(fxI, poI.poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fxI.org.id, actorId: fxI.actor.id, key: key('il'), hash: hashPayload({ i: 1 }),
      supplierReturnId: srI, purchaseOrderLineId: poI.lineId, lineNo: 1, returnedQuantity: '1',
    });
    await owner.query(`UPDATE "Product" SET "status"='INACTIVE' WHERE "id"=$1`, [fxI.product.id]);
    await expect(
      postSupplierReturn(runtime, {
        orgId: fxI.org.id, actorId: fxI.actor.id, key: key('ip1'), hash: hashPayload({ ip: 1 }), supplierReturnId: srI,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    await owner.query(`UPDATE "Product" SET "status"='ACTIVE' WHERE "id"=$1`, [fxI.product.id]);
    await owner.query(`UPDATE "Warehouse" SET "status"='INACTIVE' WHERE "id"=$1`, [fxI.warehouse.id]);
    await expect(
      postSupplierReturn(runtime, {
        orgId: fxI.org.id, actorId: fxI.actor.id, key: key('ip2'), hash: hashPayload({ ip: 2 }), supplierReturnId: srI,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    await owner.query(`UPDATE "Warehouse" SET "status"='ACTIVE' WHERE "id"=$1`, [fxI.warehouse.id]);
    await owner.query(`UPDATE "StorageLocation" SET "status"='INACTIVE' WHERE "id"=$1`, [fxI.location.id]);
    await expect(
      postSupplierReturn(runtime, {
        orgId: fxI.org.id, actorId: fxI.actor.id, key: key('ip3'), hash: hashPayload({ ip: 3 }), supplierReturnId: srI,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'inactive_placement' });
    const srIRow = await owner.query(`SELECT "status"::text FROM "SupplierReturn" WHERE "id"=$1`, [srI]);
    expect(srIRow.rows[0].status).toBe('DRAFT');
    await owner.query(`UPDATE "StorageLocation" SET "status"='ACTIVE' WHERE "id"=$1`, [fxI.location.id]);
    await postSupplierReturn(runtime, {
      orgId: fxI.org.id, actorId: fxI.actor.id, key: key('ip4'), hash: hashPayload({ ip: 4 }), supplierReturnId: srI,
    });
    const balI = await getBalance(runtime, {
      orgId: fxI.org.id, productId: fxI.product.id, warehouseId: fxI.warehouse.id, locationId: fxI.location.id,
    });
    expect(balI?.onHandQuantity).toBe('4.000000');

    await expectZeroReconciliation(owner, fx.org.id);
    await expectZeroReconciliation(owner, fxD.org.id);
    await expectZeroReconciliation(owner, fxI.org.id);
  });

  it('supplier return serial validation (auto-created receipt serials), reversal restore, D21 projection schema', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS, trackSerials: true });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '2' });
    await makeReceipt(fx, { poId, lineId, qty: '2' });

    const serialRows = await owner.query(
      `SELECT "id", "status"::text FROM "ProductSerial" WHERE "organizationId"=$1 AND "productId"=$2 ORDER BY "serialNumber"`,
      [fx.org.id, fx.product.id],
    );
    expect(serialRows.rows).toHaveLength(2);
    expect(serialRows.rows.map((r: any) => r.status)).toEqual(['IN_STOCK', 'IN_STOCK']);
    const serialIds = serialRows.rows.map((r: any) => r.id) as string[];
    const grLine = await owner.query(
      `SELECT count(*)::int AS c FROM "GoodsReceiptLineSerial" WHERE "organizationId"=$1`,
      [fx.org.id],
    );
    expect(grLine.rows[0].c).toBe(2);
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('2.000000');

    const srId = await makeSupplierReturn(fx, poId);
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('x1'), hash: hashPayload({ x: 1 }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1',
        lotId: '00000000-0000-4000-8000-000000000002',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'lot_not_allowed' });

    const otherProduct = await createProduct(owner, { organizationId: fx.org.id, baseUnitId: fx.unit.id, trackSerials: true });
    const otherSn = await createProductSerial(owner, { organizationId: fx.org.id, productId: otherProduct.id, serialNumber: 'SN-OTHER' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('x2'), hash: hashPayload({ x: 2 }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1', serialIds: [otherSn.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_product_mismatch' });

    const receivedSn = await createProductSerial(owner, { organizationId: fx.org.id, productId: fx.product.id, serialNumber: 'SN-REC' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('x3'), hash: hashPayload({ x: 3 }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1', serialIds: [receivedSn.id],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_transition_invalid' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('x4'), hash: hashPayload({ x: 4 }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1.5', serialIds: [serialIds[0]],
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_quantity_invalid' });
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('x5'), hash: hashPayload({ x: 5 }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1', serialIds,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'serial_count_mismatch' });

    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('x6'), hash: hashPayload({ x: 6 }),
      supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '2', serialIds,
    });
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('x7'), hash: hashPayload({ x: 7 }), supplierReturnId: srId,
    });
    let statuses = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "serialNumber"`,
      [serialIds],
    );
    expect(statuses.rows.map((r: any) => r.status)).toEqual(['RETURNED_TO_SUPPLIER', 'RETURNED_TO_SUPPLIER']);
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('0.000000');
    const pol = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(pol.rows[0].returnedQuantity).toBe('2.000000');

    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('x8'), hash: hashPayload({ x: 8 }), supplierReturnId: srId,
    });
    statuses = await owner.query(
      `SELECT "status"::text FROM "ProductSerial" WHERE "id"=ANY($1::uuid[]) ORDER BY "serialNumber"`,
      [serialIds],
    );
    expect(statuses.rows.map((r: any) => r.status)).toEqual(['IN_STOCK', 'IN_STOCK']);
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('2.000000');
    const polAfter = await owner.query(`SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [lineId]);
    expect(polAfter.rows[0].returnedQuantity).toBe('0.000000');

    // D21: projection lives on PurchaseOrderLine only; GoodsReceiptLine has no return column;
    // SupplierReturnLine.goodsReceiptLineId is optional.
    const cols = await owner.query(
      `SELECT table_name, column_name, is_nullable
       FROM information_schema.columns
       WHERE table_schema='public' AND column_name='returnedQuantity' AND table_name IN ('PurchaseOrderLine','GoodsReceiptLine')`,
    );
    expect(cols.rows).toEqual([
      { table_name: 'PurchaseOrderLine', column_name: 'returnedQuantity', is_nullable: 'NO' },
    ]);
    const grlNullable = await owner.query(
      `SELECT is_nullable FROM information_schema.columns
       WHERE table_schema='public' AND table_name='SupplierReturnLine' AND column_name='goodsReceiptLineId'`,
    );
    expect(grlNullable.rows[0].is_nullable).toBe('YES');

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('supplier return lifecycle guards: DRAFT/POSTED/REVERSED immutability, terminal REVERSED, no reversal-of-reversal', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '5' });
    await makeReceipt(fx, { poId, lineId, qty: '5' });
    const srId = await makeSupplierReturn(fx, poId);
    const lineId2 = await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sl'), hash: hashPayload({ s: 1 }),
      supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '2',
    });

    // DRAFT cannot be reversed.
    await expect(
      reverseSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('rd'), hash: hashPayload({ r: 0 }), supplierReturnId: srId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'supplier_return_status_invalid' });
    // DRAFT identity immutability + direct transition guards.
    await expect(
      owner.query(`UPDATE "SupplierReturn" SET "returnNumber"='HACK' WHERE "id"=$1`, [srId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`UPDATE "SupplierReturn" SET "status"='REVERSED' WHERE "id"=$1`, [srId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'supplier_return_status_transition_invalid' });
    await expect(
      owner.query(`UPDATE "SupplierReturn" SET "status"='POSTED' WHERE "id"=$1`, [srId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'supplier_return_post_invalid' });

    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), supplierReturnId: srId,
    });
    // Posted header/lines immutable via API + direct DML.
    await expect(
      recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('al'), hash: hashPayload({ a: 1 }),
        supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 2, returnedQuantity: '1',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`UPDATE "SupplierReturn" SET "note"='x' WHERE "id"=$1`, [srId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`DELETE FROM "SupplierReturn" WHERE "id"=$1`, [srId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`UPDATE "SupplierReturnLine" SET "returnedQuantity"=1 WHERE "id"=$1`, [lineId2]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`DELETE FROM "SupplierReturnLine" WHERE "id"=$1`, [lineId2]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(
        `INSERT INTO "SupplierReturnLine"("organizationId","supplierReturnId","purchaseOrderLineId","lineNo","returnedQuantity","sourceState")
         VALUES ($1,$2,$3,2,1,'ON_HAND')`,
        [fx.org.id, srId, lineId],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });

    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), supplierReturnId: srId,
    });
    // Terminal: same-id reversal and post after REVERSED are rejected.
    await expect(
      reverseSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('r2'), hash: hashPayload({ r: 2 }), supplierReturnId: srId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      postSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), supplierReturnId: srId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });
    await expect(
      owner.query(`UPDATE "SupplierReturn" SET "note"='y' WHERE "id"=$1`, [srId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_immutable' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('DB-4 reverse_goods_receipt interaction: received drops below returnedQuantity; GREATEST clamps on reversal', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '10' });
    const gr = await makeReceipt(fx, { poId, lineId, qty: '6' });
    // Extra stock lets DB-4 reverse the receipt movement after the supplier return removed stock.
    await seedStock(fx, '6');

    const sr = await makeSupplierReturn(fx, poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sl'), hash: hashPayload({ s: 1 }),
      supplierReturnId: sr, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '2',
    });
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sp'), hash: hashPayload({ p: 1 }), supplierReturnId: sr,
    });
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000'); // 6 seed + 6 receipt - 2 supplier return

    await reverseGoodsReceipt(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('grr'), hash: hashPayload({ g: 1 }), goodsReceiptId: gr.grId,
    });
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('4.000000');
    let pol = await owner.query(
      `SELECT "receivedQuantity"::text, "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`,
      [lineId],
    );
    expect(pol.rows[0]).toMatchObject({ receivedQuantity: '0.000000', returnedQuantity: '2.000000' });
    const po = await owner.query(`SELECT "status"::text FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.rows[0].status).toBe('APPROVED');

    // returnedQuantity projection (2) > receivedQuantity (0): new returns blocked.
    const sr2 = await makeSupplierReturn(fx, poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sl2'), hash: hashPayload({ s: 2 }),
      supplierReturnId: sr2, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1',
    });
    await expect(
      postSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('sp2'), hash: hashPayload({ p: 2 }), supplierReturnId: sr2,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'return_exceeds_received' });

    // Reversing the original supplier return clamps projection at 0 and restores stock.
    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('srr'), hash: hashPayload({ r: 1 }), supplierReturnId: sr,
    });
    bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('6.000000');
    pol = await owner.query(
      `SELECT "receivedQuantity"::text, "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`,
      [lineId],
    );
    expect(pol.rows[0]).toMatchObject({ receivedQuantity: '0.000000', returnedQuantity: '0.000000' });
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D16 idempotency: replay same key/payload, payload mismatch, operation namespace barrier (customer + supplier)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });
    const sh = await makePostedShipment(fx, { soId, lineId, qty: '5' });
    const crId = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cl'), hash: hashPayload({ c: 1 }),
      customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '2',
    });

    const k = key('post');
    const h = hashPayload({ p: 1 });
    const first = await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: h, customerReturnId: crId,
    });
    const replay = await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: h, customerReturnId: crId,
    });
    expect(replay).toBe(first);
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: hashPayload({ p: 2 }), customerReturnId: crId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    // Operation namespace barrier: same key under create_supplier_return is a separate namespace.
    const { poId, lineId: poLineId } = await createApprovedPo(fx, { ordered: '5' });
    await makeReceipt(fx, { poId, lineId: poLineId, qty: '5' });
    const srId = await createSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: hashPayload({ s: 1 }),
      purchaseOrderId: poId, returnNumber: `SR-${rand()}`,
    });
    expect(srId).toBeTruthy();
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sl'), hash: hashPayload({ s: 2 }),
      supplierReturnId: srId, purchaseOrderLineId: poLineId, lineNo: 1, returnedQuantity: '2',
    });

    const ks = key('spost');
    const hs = hashPayload({ sp: 1 });
    const firstS = await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: ks, hash: hs, supplierReturnId: srId,
    });
    const replayS = await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: ks, hash: hs, supplierReturnId: srId,
    });
    expect(replayS).toBe(firstS);
    await expect(
      postSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: ks, hash: hashPayload({ sp: 2 }), supplierReturnId: srId,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    // No double-applied movements on replay.
    const bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('10.000000'); // 10 - 5 + 2 (CR) + 5 (receipt) - 2 (SR)
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D15 returns permissions, ORG_ADMIN seeding, direct table DML and guard EXECUTE boundaries', async () => {
    const catalog = await getCatalogPermissionCodes(owner);
    expect(catalog).toEqual(
      expect.arrayContaining([
        'returns.read',
        'returns.manage_customer_return',
        'returns.manage_supplier_return',
      ]),
    );

    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '5');
    const so = await makeSo(fx, { qty: '2' });
    const sh = await makePostedShipment(fx, { soId: so.soId, lineId: so.lineId, qty: '2' });
    const crId = await makeCustomerReturn(fx, so.soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cl'), hash: hashPayload({ c: 1 }),
      customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '1',
    });

    // Read-only actor denied management.
    const reader = await createActor(owner, fx.org.id, ['returns.read']);
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: reader.id, key: key('rd'), hash: hashPayload({ r: 1 }), customerReturnId: crId,
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });
    const crRow = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [crId]);
    expect(crRow.rows[0].status).toBe('DRAFT');

    // Customer manager cannot manage supplier returns and vice versa.
    const crm = await createActor(owner, fx.org.id, ['returns.manage_customer_return']);
    const cr2 = await createCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: crm.id, key: key('crm'), hash: hashPayload({ cm: 1 }),
      salesOrderId: so.soId, returnNumber: `CR-${rand()}`,
    });
    expect(cr2).toBeTruthy();
    await expect(
      createSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: crm.id, key: key('crms'), hash: hashPayload({ cm: 2 }),
        purchaseOrderId: '00000000-0000-4000-8000-000000000010', returnNumber: `SR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    const srm = await createActor(owner, fx.org.id, ['returns.manage_supplier_return']);
    await expect(
      createCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: srm.id, key: key('srmc'), hash: hashPayload({ sm: 1 }),
        salesOrderId: so.soId, returnNumber: `CR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    // Newly provisioned ORG_ADMIN role receives the returns permission seeds.
    const adminRole = await createRole(owner, fx.org.id, {
      code: 'ORG_ADMIN', name: 'Org Admin', isSystemRole: true,
    });
    const adminPerms = await getRolePermissionCodes(owner, fx.org.id, adminRole.id);
    expect(adminPerms).toEqual(
      expect.arrayContaining([
        'returns.read',
        'returns.manage_customer_return',
        'returns.manage_supplier_return',
      ]),
    );

    // Runtime has SELECT only on the six new tables; direct DML is denied.
    for (const table of [
      'CustomerReturn', 'CustomerReturnLine', 'CustomerReturnLineSerial',
      'SupplierReturn', 'SupplierReturnLine', 'SupplierReturnLineSerial',
    ]) {
      await expect(runtime.query(`DELETE FROM "${table}" WHERE 1=0`)).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.query(`UPDATE "${table}" SET "organizationId"="organizationId" WHERE 1=0`)).rejects.toMatchObject({ code: '42501' });
      const sel = await runtime.query(`SELECT count(*)::int AS c FROM "${table}"`);
      expect(sel.rows[0].c).toBeGreaterThanOrEqual(0);
    }

    // Internal guard functions are not executable by runtime.
    for (const fn of [
      'returns_guard_customer_return',
      'returns_guard_customer_return_line',
      'returns_guard_supplier_return',
      'returns_guard_supplier_return_line',
    ]) {
      await expect(runtime.query(`SELECT public."${fn}"()`)).rejects.toMatchObject({ code: '42501' });
    }

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('cross-org / INVITED / SUSPENDED / inactive-org denial with zero side effects', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const other = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '5');
    const so = await makeSo(fx, { qty: '2' });
    const sh = await makePostedShipment(fx, { soId: so.soId, lineId: so.lineId, qty: '2' });
    const { poId, lineId } = await createApprovedPo(fx, { ordered: '5' });
    await makeReceipt(fx, { poId, lineId, qty: '5' });

    const crCountBefore = await owner.query(
      `SELECT count(*)::int AS c FROM "CustomerReturn" WHERE "organizationId"=$1`, [fx.org.id],
    );
    const srCountBefore = await owner.query(
      `SELECT count(*)::int AS c FROM "SupplierReturn" WHERE "organizationId"=$1`, [fx.org.id],
    );

    // Cross-org actor cannot create for fx; no rows written.
    await expect(
      createCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: other.actor.id, key: key('xc'), hash: hashPayload({ x: 1 }),
        salesOrderId: so.soId, returnNumber: `CR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      createSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: other.actor.id, key: key('xs'), hash: hashPayload({ x: 2 }),
        purchaseOrderId: poId, returnNumber: `SR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const crCountAfter = await owner.query(
      `SELECT count(*)::int AS c FROM "CustomerReturn" WHERE "organizationId"=$1`, [fx.org.id],
    );
    expect(crCountAfter.rows[0].c).toBe(crCountBefore.rows[0].c);
    const srCountAfter = await owner.query(
      `SELECT count(*)::int AS c FROM "SupplierReturn" WHERE "organizationId"=$1`, [fx.org.id],
    );
    expect(srCountAfter.rows[0].c).toBe(srCountBefore.rows[0].c);

    // Cross-org references are invisible to a foreign org actor.
    await expect(
      createCustomerReturn(runtime, {
        orgId: other.org.id, actorId: other.actor.id, key: key('rf1'), hash: hashPayload({ x: 3 }),
        salesOrderId: so.soId, returnNumber: `CR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'sales_order_not_found' });
    await expect(
      createSupplierReturn(runtime, {
        orgId: other.org.id, actorId: other.actor.id, key: key('rf2'), hash: hashPayload({ x: 4 }),
        purchaseOrderId: poId, returnNumber: `SR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'purchase_order_not_found' });

    // Posting denial leaves DRAFT and stock untouched.
    const crId = await makeCustomerReturn(fx, so.soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cd'), hash: hashPayload({ c: 1 }),
      customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '1',
    });
    await expect(
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: other.actor.id, key: key('xp'), hash: hashPayload({ x: 5 }), customerReturnId: crId,
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const crAfter = await owner.query(`SELECT "status"::text FROM "CustomerReturn" WHERE "id"=$1`, [crId]);
    expect(crAfter.rows[0].status).toBe('DRAFT');

    const srId = await makeSupplierReturn(fx, poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sd'), hash: hashPayload({ s: 1 }),
      supplierReturnId: srId, purchaseOrderLineId: lineId, lineNo: 1, returnedQuantity: '1',
    });
    await expect(
      postSupplierReturn(runtime, {
        orgId: fx.org.id, actorId: other.actor.id, key: key('xps'), hash: hashPayload({ x: 6 }), supplierReturnId: srId,
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const srAfter = await owner.query(`SELECT "status"::text FROM "SupplierReturn" WHERE "id"=$1`, [srId]);
    expect(srAfter.rows[0].status).toBe('DRAFT');
    const bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('8.000000'); // 5 - 2 + 5

    // INVITED / SUSPENDED actors are denied.
    for (const status of ['INVITED', 'SUSPENDED'] as const) {
      const u = await createActor(owner, fx.org.id, DB5B_PERMISSIONS, { status: status as any });
      await expect(
        createCustomerReturn(runtime, {
          orgId: fx.org.id, actorId: u.id, key: key(`u-${status}`), hash: hashPayload({ u: status }),
          salesOrderId: so.soId, returnNumber: `CR-${rand()}`,
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // Suspended org actor is denied before any claim.
    const inactive = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS, orgStatus: 'SUSPENDED' });
    await expect(
      createCustomerReturn(runtime, {
        orgId: inactive.org.id, actorId: inactive.actor.id, key: key('inact'), hash: hashPayload({ i: 1 }),
        salesOrderId: '00000000-0000-4000-8000-000000000020', returnNumber: `CR-${rand()}`,
      }),
    ).rejects.toMatchObject({ code: '42501', constraint: 'inventory_actor_invalid' });

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D18 returns audit events emitted + DB/TS audit allow-list parity + flat metadata', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '5');
    const { soId, lineId } = await makeSo(fx, { qty: '3' });
    const sh = await makePostedShipment(fx, { soId, lineId, qty: '3' });
    const crId = await makeCustomerReturn(fx, soId);
    await recordCustomerReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cl'), hash: hashPayload({ c: 1 }),
      customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '1',
    });
    await submitCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cs'), hash: hashPayload({ c: 2 }), customerReturnId: crId,
    });
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cp'), hash: hashPayload({ c: 3 }), customerReturnId: crId,
    });
    await reverseCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('crv'), hash: hashPayload({ c: 4 }), customerReturnId: crId,
    });

    const { poId, lineId: poLineId } = await createApprovedPo(fx, { ordered: '5' });
    await makeReceipt(fx, { poId, lineId: poLineId, qty: '2' });
    const srId = await makeSupplierReturn(fx, poId);
    await recordSupplierReturnLine(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sl'), hash: hashPayload({ s: 1 }),
      supplierReturnId: srId, purchaseOrderLineId: poLineId, lineNo: 1, returnedQuantity: '1',
    });
    await submitSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('ss'), hash: hashPayload({ s: 2 }), supplierReturnId: srId,
    });
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sp'), hash: hashPayload({ s: 3 }), supplierReturnId: srId,
    });
    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('srv'), hash: hashPayload({ s: 4 }), supplierReturnId: srId,
    });

    const auditRows = await owner.query(
      `SELECT action, metadata FROM "AuditLog" WHERE "organizationId"=$1 AND action LIKE 'returns.%' ORDER BY "occurredAt" ASC`,
      [fx.org.id],
    );
    const actions = auditRows.rows.map((r: any) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'returns.customer_return.created',
        'returns.customer_return.submitted',
        'returns.customer_return.posted',
        'returns.customer_return.reversed',
        'returns.supplier_return.created',
        'returns.supplier_return.submitted',
        'returns.supplier_return.posted',
        'returns.supplier_return.reversed',
      ]),
    );

    const db = await owner.query(`SELECT unnest(public."inventory_audit_allowed_keys"()) AS k ORDER BY 1`);
    const dbKeys = db.rows.map((r: any) => r.k);
    const tsMod = await import('../src/audit/audit-metadata.js');
    const tsKeys = tsMod.AUDIT_METADATA_ALLOWED_KEYS.slice().sort();
    expect(dbKeys).toEqual(tsKeys);
    expect(tsKeys).toEqual(
      expect.arrayContaining([
        'customerReturnId', 'customerReturnLineId', 'supplierReturnId', 'supplierReturnLineId',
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
      // Service-side validator accepts every DB-written metadata payload.
      expect(() => tsMod.validateAuditMetadata(meta)).not.toThrow();
    }

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('mixed customer+supplier returns property: reconciliation zero drift', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '20');
    const { soId, lineId } = await makeSo(fx, { qty: '10' });
    const sh1 = await makePostedShipment(fx, { soId, lineId, qty: '4' });
    const sh2 = await makePostedShipment(fx, { soId, lineId, qty: '3' });

    const makeCrLine = async (shipmentLineId: string, qty: string) => {
      const id = await makeCustomerReturn(fx, soId);
      await recordCustomerReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('crml'), hash: hashPayload({ q: qty }),
        customerReturnId: id, salesShipmentLineId: shipmentLineId, lineNo: 1, returnedQuantity: qty,
      });
      return id;
    };
    const cr1 = await makeCrLine(sh1.shipmentLineId, '2');
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cp1'), hash: hashPayload({ p: 1 }), customerReturnId: cr1,
    });
    const cr2 = await makeCrLine(sh2.shipmentLineId, '3');
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cp2'), hash: hashPayload({ p: 2 }), customerReturnId: cr2,
    });
    await reverseCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cr1'), hash: hashPayload({ r: 1 }), customerReturnId: cr1,
    });
    // Reuses sh1 fully because the earlier return on sh1 was reversed.
    const cr3 = await makeCrLine(sh1.shipmentLineId, '4');
    await postCustomerReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('cp3'), hash: hashPayload({ p: 3 }), customerReturnId: cr3,
    });

    const { poId, lineId: poLineId } = await createApprovedPo(fx, { ordered: '10' });
    await makeReceipt(fx, { poId, lineId: poLineId, qty: '4' });
    await makeReceipt(fx, { poId, lineId: poLineId, qty: '3' });
    const makeSrLine = async (qty: string) => {
      const id = await makeSupplierReturn(fx, poId);
      await recordSupplierReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('srml'), hash: hashPayload({ q: qty }),
        supplierReturnId: id, purchaseOrderLineId: poLineId, lineNo: 1, returnedQuantity: qty,
      });
      return id;
    };
    const sr1 = await makeSrLine('2');
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sp1'), hash: hashPayload({ s: 1 }), supplierReturnId: sr1,
    });
    const sr2 = await makeSrLine('3');
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sp2'), hash: hashPayload({ s: 2 }), supplierReturnId: sr2,
    });
    await reverseSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sr1'), hash: hashPayload({ r: 2 }), supplierReturnId: sr1,
    });
    const sr3 = await makeSrLine('4'); // projection 3 + 4 = 7 <= received 7
    await postSupplierReturn(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: key('sp3'), hash: hashPayload({ s: 3 }), supplierReturnId: sr3,
    });

    const mk = movementKey('issue');
    await postMovement(runtime, {
      orgId: fx.org.id, actorId: fx.actor.id, key: mk.key, hash: mk.hash,
      movementType: 'ISSUE', quantity: '2', productId: fx.product.id,
      sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, sourceState: 'ON_HAND',
    });

    const bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    // 20 - 4 - 3 + 2 + 3 - 2 + 4 + 4 + 3 - 2 - 3 + 2 - 4 - 2 = 18
    expect(bal?.onHandQuantity).toBe('18.000000');
    const pol = await owner.query(
      `SELECT "receivedQuantity"::text, "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`,
      [poLineId],
    );
    expect(pol.rows[0]).toMatchObject({ receivedQuantity: '7.000000', returnedQuantity: '7.000000' });
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('D14 concurrent posting serialized by SO/PO locks: one POSTED, one DRAFT; net guard holds', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    await seedStock(fx, '10');
    const { soId, lineId } = await makeSo(fx, { qty: '5' });
    const sh = await makePostedShipment(fx, { soId, lineId, qty: '5' });
    const crA = await makeCustomerReturn(fx, soId);
    const crB = await makeCustomerReturn(fx, soId);
    for (const [cr, qty] of [[crA, '3'], [crB, '3']] as const) {
      await recordCustomerReturnLine(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('cml'), hash: hashPayload({ q: qty }),
        customerReturnId: cr, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: qty,
      });
    }
    const crResults = await Promise.allSettled([
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('cpa'), hash: hashPayload({ a: 1 }), customerReturnId: crA,
      }),
      postCustomerReturn(runtime, {
        orgId: fx.org.id, actorId: fx.actor.id, key: key('cpb'), hash: hashPayload({ b: 1 }), customerReturnId: crB,
      }),
    ]);
    expect(crResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const crRejected = crResults.filter((r) => r.status === 'rejected') as any[];
    expect(crRejected).toHaveLength(1);
    expect(crRejected[0].reason).toMatchObject({ code: '23514', constraint: 'return_exceeds_shipped' });
    const crStatuses = (
      await owner.query(
        `SELECT "status"::text FROM "CustomerReturn" WHERE "organizationId"=$1 AND "id"=ANY($2::uuid[]) ORDER BY "status"`,
        [fx.org.id, [crA, crB]],
      )
    ).rows.map((r: any) => r.status);
    expect(crStatuses).toEqual(['DRAFT', 'POSTED']);
    let bal = await getBalance(runtime, {
      orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id,
    });
    expect(bal?.onHandQuantity).toBe('8.000000'); // 10 - 5 + 3

    const fx2 = await setupInventoryOrg(owner, { permissions: DB5B_PERMISSIONS });
    const { poId, lineId: poLineId } = await createApprovedPo(fx2, { ordered: '10' });
    await makeReceipt(fx2, { poId, lineId: poLineId, qty: '5' });
    const srA = await makeSupplierReturn(fx2, poId);
    const srB = await makeSupplierReturn(fx2, poId);
    for (const [sr, qty] of [[srA, '3'], [srB, '3']] as const) {
      await recordSupplierReturnLine(runtime, {
        orgId: fx2.org.id, actorId: fx2.actor.id, key: key('sml'), hash: hashPayload({ q: qty }),
        supplierReturnId: sr, purchaseOrderLineId: poLineId, lineNo: 1, returnedQuantity: qty,
      });
    }
    const srResults = await Promise.allSettled([
      postSupplierReturn(runtime, {
        orgId: fx2.org.id, actorId: fx2.actor.id, key: key('spa'), hash: hashPayload({ a: 2 }), supplierReturnId: srA,
      }),
      postSupplierReturn(runtime, {
        orgId: fx2.org.id, actorId: fx2.actor.id, key: key('spb'), hash: hashPayload({ b: 2 }), supplierReturnId: srB,
      }),
    ]);
    expect(srResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const srRejected = srResults.filter((r) => r.status === 'rejected') as any[];
    expect(srRejected).toHaveLength(1);
    expect(srRejected[0].reason).toMatchObject({ code: '23514', constraint: 'return_exceeds_received' });
    const srStatuses = (
      await owner.query(
        `SELECT "status"::text FROM "SupplierReturn" WHERE "organizationId"=$1 AND "id"=ANY($2::uuid[]) ORDER BY "status"`,
        [fx2.org.id, [srA, srB]],
      )
    ).rows.map((r: any) => r.status);
    expect(srStatuses).toEqual(['DRAFT', 'POSTED']);
    const pol = await owner.query(
      `SELECT "returnedQuantity"::text FROM "PurchaseOrderLine" WHERE "id"=$1`, [poLineId],
    );
    expect(pol.rows[0].returnedQuantity).toBe('3.000000');
    bal = await getBalance(runtime, {
      orgId: fx2.org.id, productId: fx2.product.id, warehouseId: fx2.warehouse.id, locationId: fx2.location.id,
    });
    expect(bal?.onHandQuantity).toBe('2.000000'); // 5 - 3

    await expectZeroReconciliation(owner, fx.org.id);
    await expectZeroReconciliation(owner, fx2.org.id);
  });
});
