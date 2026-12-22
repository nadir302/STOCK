// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool } from './helpers/db.js';
import {
  approveSalesOrder,
  createActor,
  createCustomer,
  createCustomerReturn,
  createSalesOrder,
  createSalesShipment,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postCustomerReturn,
  postMovement,
  postSalesShipment,
  recordCustomerReturnLine,
  recordShipmentLine,
  setupInventoryOrg,
  submitCustomerReturn,
  submitSalesOrder,
  submitSalesShipment,
} from './helpers/inventory.js';

describe('Slice D: customer return disposition (quarantine)', () => {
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

  async function seedStock(fx: any, qty: string) {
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
      destinationState: 'ON_HAND',
    });
  }

  async function postQuarantinedCustomerReturn(fx: any, qty = '2') {
    await seedStock(fx, '10');
    const soApprover = await createActor(owner, fx.org.id, ['sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'inventory.read', 'inventory.create_movement', 'returns.manage_customer_return', 'returns.read']);
    const customerId = await createCustomer(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cus'), hash: hashPayload({ c: rand() }), code: `CUS-${rand()}`, name: 'C' });
    const soId = await createSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('so'), hash: hashPayload({ so: rand() }), customerId, soNumber: `SO-${rand()}`, lines: [{ productId: fx.product.id, orderedQuantity: '5', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }] });
    const sol = await runtime.query(`SELECT "id" FROM "SalesOrderLine" WHERE "salesOrderId"=$1 AND "organizationId"=$2 LIMIT 1`, [soId, fx.org.id]);
    await submitSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sosub'), hash: hashPayload({ s: 1 }), soId });
    await approveSalesOrder(runtime, { orgId: fx.org.id, actorId: soApprover.id, key: key('soap'), hash: hashPayload({ a: 1 }), soId });
    const shId = await createSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sh'), hash: hashPayload({ sh: 1 }), salesOrderId: soId, shipmentNumber: `SH-${rand()}` });
    const lineId = await recordShipmentLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shl'), hash: hashPayload({ shl: 1 }), shipmentId: shId, soLineId: sol.rows[0].id, lineNo: 1, shippedQuantity: qty });
    await submitSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shs'), hash: hashPayload({ shs: 1 }), shipmentId: shId });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shp'), hash: hashPayload({ shp: 1 }), shipmentId: shId });

    const crId = await createCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cr'), hash: hashPayload({ cr: 1 }), salesOrderId: soId, returnNumber: `CR-${rand()}` });
    const crLineId = await recordCustomerReturnLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crl'), hash: hashPayload({ crl: 1 }), customerReturnId: crId, salesShipmentLineId: lineId, lineNo: 1, returnedQuantity: qty, destinationState: 'QUARANTINED' });
    await submitCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crs'), hash: hashPayload({ crs: 1 }), customerReturnId: crId });
    await postCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crp'), hash: hashPayload({ crp: 1 }), customerReturnId: crId });
    return { crId, crLineId };
  }

  async function createDisposition(orgId: string, actorId: string, lineId: string, kind: string, idk = key('disp')) {
    const hash = hashPayload({ lineId, kind, note: null });
    const res = await runtime.query(
      `SELECT public."create_customer_return_disposition"($1::uuid,$2::uuid,'return_disposition.create',$3::text,$4::text,$5::uuid,$6::text,$7::text) AS id`,
      [orgId, actorId, idk, hash, lineId, kind, null],
    );
    return res.rows[0].id as string;
  }
  async function approveDisposition(orgId: string, actorId: string, dispositionId: string, idk = key('dapp')) {
    const hash = hashPayload({ dispositionId });
    const res = await runtime.query(
      `SELECT public."approve_customer_return_disposition"($1::uuid,$2::uuid,'return_disposition.approve',$3::text,$4::text,$5::uuid) AS id`,
      [orgId, actorId, idk, hash, dispositionId],
    );
    return res.rows[0].id as string;
  }

  it('RESTOCK: quarantined return -> inspect -> approve creates QUARANTINE_RELEASE and makes stock available', async () => {
    const fx = await setupInventoryOrg(owner, {
      permissions: ['inventory.read', 'inventory.create_movement', 'inventory.manage_reservations', 'returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'purchasing.read'],
    });
    const inspector = fx.actor;
    const approver = await createActor(owner, fx.org.id, ['returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'inventory.read', 'inventory.create_movement']);
    const { crLineId } = await postQuarantinedCustomerReturn(fx, '2');

    const before = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(Number(before?.quarantinedQuantity ?? 0)).toBeCloseTo(2, 6);
    const onHandBefore = Number(before?.onHandQuantity ?? 0);

    const dispId = await createDisposition(fx.org.id, inspector.id, crLineId, 'RESTOCK');
    const disp = await runtime.query(`SELECT * FROM "CustomerReturnDisposition" WHERE "id"=$1`, [dispId]);
    expect(disp.rows[0].status).toBe('PENDING');
    expect(disp.rows[0].dispositionKind).toBe('RESTOCK');
    expect(disp.rows[0].inspectedByUserId).toBe(inspector.id);

    await approveDisposition(fx.org.id, approver.id, dispId);

    const dispAfter = await runtime.query(`SELECT * FROM "CustomerReturnDisposition" WHERE "id"=$1`, [dispId]);
    expect(dispAfter.rows[0].status).toBe('APPROVED');
    expect(dispAfter.rows[0].approvedByUserId).toBe(approver.id);
    expect(dispAfter.rows[0].movementId).toBeTruthy();

    const mv = await runtime.query(`SELECT * FROM "StockMovement" WHERE "id"=$1`, [dispAfter.rows[0].movementId]);
    expect(mv.rows[0].movementType).toBe('QUARANTINE_RELEASE');
    expect(mv.rows[0].sourceState).toBe('QUARANTINED');
    expect(mv.rows[0].destinationState).toBe('ON_HAND');

    const after = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(Number(after?.quarantinedQuantity ?? 0)).toBeCloseTo(0, 6);
    expect(Number(after?.onHandQuantity ?? 0)).toBeCloseTo(onHandBefore, 6);
    expect(Number(after?.availableQuantity ?? 0)).toBeCloseTo(Number(before?.availableQuantity ?? 0) + 2, 6);

    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('enforces inspector != approver (SoD)', async () => {
    const fx = await setupInventoryOrg(owner, {
      permissions: ['inventory.read', 'inventory.create_movement', 'inventory.manage_reservations', 'returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer'],
    });
    const { crLineId } = await postQuarantinedCustomerReturn(fx, '1');
    const dispId = await createDisposition(fx.org.id, fx.actor.id, crLineId, 'RESTOCK');
    await expect(approveDisposition(fx.org.id, fx.actor.id, dispId, key('self'))).rejects.toThrow(/Inspector cannot approve|return_disposition_sod/i);
  });

  it('rejects disposition for non-quarantined (ON_HAND) return line', async () => {
    const fx = await setupInventoryOrg(owner, {
      permissions: ['inventory.read', 'inventory.create_movement', 'inventory.manage_reservations', 'returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer'],
    });
    await seedStock(fx, '10');
    const customerId = await createCustomer(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cus'), hash: hashPayload({ c: rand() }), code: `CUS-${rand()}`, name: 'C' });
    const soId = await createSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('so'), hash: hashPayload({ so: rand() }), customerId, soNumber: `SO-${rand()}`, lines: [{ productId: fx.product.id, orderedQuantity: '5', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }] });
    const sol = await runtime.query(`SELECT "id" FROM "SalesOrderLine" WHERE "salesOrderId"=$1 AND "organizationId"=$2 LIMIT 1`, [soId, fx.org.id]);
    const soApprover = await createActor(owner, fx.org.id, ['sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'inventory.read', 'inventory.create_movement', 'returns.manage_customer_return', 'returns.read']);
    await submitSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sosub'), hash: hashPayload({ s: 1 }), soId });
    await approveSalesOrder(runtime, { orgId: fx.org.id, actorId: soApprover.id, key: key('soap'), hash: hashPayload({ a: 1 }), soId });
    const shId = await createSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sh'), hash: hashPayload({ sh: 1 }), salesOrderId: soId, shipmentNumber: `SH-${rand()}` });
    const lineId = await recordShipmentLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shl'), hash: hashPayload({ shl: 1 }), shipmentId: shId, soLineId: sol.rows[0].id, lineNo: 1, shippedQuantity: '1' });
    await submitSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shs'), hash: hashPayload({ shs: 1 }), shipmentId: shId });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shp'), hash: hashPayload({ shp: 1 }), shipmentId: shId });
    const crId = await createCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cr'), hash: hashPayload({ cr: 1 }), salesOrderId: soId, returnNumber: `CR-${rand()}` });
    const crLineId = await recordCustomerReturnLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crl'), hash: hashPayload({ crl: 1 }), customerReturnId: crId, salesShipmentLineId: lineId, lineNo: 1, returnedQuantity: '1', destinationState: 'ON_HAND' });
    await submitCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crs'), hash: hashPayload({ crs: 1 }), customerReturnId: crId });
    await postCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crp'), hash: hashPayload({ crp: 1 }), customerReturnId: crId });

    await expect(createDisposition(fx.org.id, fx.actor.id, crLineId, 'SCRAP')).rejects.toThrow(/QUARANTINED|return_disposition_not_quarantined/i);
  });

  it('SCRAP: approved disposition creates SCRAP movement from QUARANTINED', async () => {
    const fx = await setupInventoryOrg(owner, {
      permissions: ['inventory.read', 'inventory.create_movement', 'inventory.manage_reservations', 'returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer'],
    });
    const approver = await createActor(owner, fx.org.id, ['returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'inventory.read', 'inventory.create_movement']);
    const { crLineId } = await postQuarantinedCustomerReturn(fx, '2');
    const dispId = await createDisposition(fx.org.id, fx.actor.id, crLineId, 'SCRAP');
    await approveDisposition(fx.org.id, approver.id, dispId);
    const disp = await runtime.query(`SELECT d.*, m."movementType" FROM "CustomerReturnDisposition" d JOIN "StockMovement" m ON m."id"=d."movementId" WHERE d."id"=$1`, [dispId]);
    expect(disp.rows[0].movementType).toBe('SCRAP');
    const afterScrap = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(Number(afterScrap?.quarantinedQuantity ?? 0)).toBeCloseTo(0, 6);
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('RETURN_TO_SUPPLIER: approved disposition creates SUPPLIER_RETURN movement from QUARANTINED', async () => {
    const fx = await setupInventoryOrg(owner, {
      permissions: ['inventory.read', 'inventory.create_movement', 'inventory.manage_reservations', 'returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer'],
    });
    const approver = await createActor(owner, fx.org.id, ['returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'inventory.read', 'inventory.create_movement']);
    const { crLineId } = await postQuarantinedCustomerReturn(fx, '1');
    const dispId = await createDisposition(fx.org.id, fx.actor.id, crLineId, 'RETURN_TO_SUPPLIER');
    await approveDisposition(fx.org.id, approver.id, dispId);
    const disp = await runtime.query(`SELECT d.*, m."movementType" FROM "CustomerReturnDisposition" d JOIN "StockMovement" m ON m."id"=d."movementId" WHERE d."id"=$1`, [dispId]);
    expect(disp.rows[0].movementType).toBe('SUPPLIER_RETURN');
    const afterScrap = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(Number(afterScrap?.quarantinedQuantity ?? 0)).toBeCloseTo(0, 6);
    await expectZeroReconciliation(runtime, fx.org.id);
  });

  it('rejects disposition when customer return is not POSTED', async () => {
    const fx = await setupInventoryOrg(owner, {
      permissions: ['inventory.read', 'inventory.create_movement', 'inventory.manage_reservations', 'returns.manage_customer_return', 'returns.read', 'sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer'],
    });
    await seedStock(fx, '10');
    const customerId = await createCustomer(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cus'), hash: hashPayload({ c: rand() }), code: `CUS-${rand()}`, name: 'C' });
    const soId = await createSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('so'), hash: hashPayload({ so: rand() }), customerId, soNumber: `SO-${rand()}`, lines: [{ productId: fx.product.id, orderedQuantity: '5', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }] });
    const sol = await runtime.query(`SELECT "id" FROM "SalesOrderLine" WHERE "salesOrderId"=$1 AND "organizationId"=$2 LIMIT 1`, [soId, fx.org.id]);
    const soApprover = await createActor(owner, fx.org.id, ['sales.read', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.manage_customer', 'inventory.read', 'inventory.create_movement', 'returns.manage_customer_return', 'returns.read']);
    await submitSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sosub'), hash: hashPayload({ s: 1 }), soId });
    await approveSalesOrder(runtime, { orgId: fx.org.id, actorId: soApprover.id, key: key('soap'), hash: hashPayload({ a: 1 }), soId });
    const shId = await createSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sh'), hash: hashPayload({ sh: 1 }), salesOrderId: soId, shipmentNumber: `SH-${rand()}` });
    const lineId = await recordShipmentLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shl'), hash: hashPayload({ shl: 1 }), shipmentId: shId, soLineId: sol.rows[0].id, lineNo: 1, shippedQuantity: '1' });
    await submitSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shs'), hash: hashPayload({ shs: 1 }), shipmentId: shId });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('shp'), hash: hashPayload({ shp: 1 }), shipmentId: shId });
    const crId = await createCustomerReturn(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cr'), hash: hashPayload({ cr: 1 }), salesOrderId: soId, returnNumber: `CR-${rand()}` });
    const crLineId = await recordCustomerReturnLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('crl'), hash: hashPayload({ crl: 1 }), customerReturnId: crId, salesShipmentLineId: lineId, lineNo: 1, returnedQuantity: '1', destinationState: 'QUARANTINED' });
    // not submitted/posted
    await expect(createDisposition(fx.org.id, fx.actor.id, crLineId, 'RESTOCK')).rejects.toThrow(/POSTED|return_disposition_return_not_posted/i);
  });
});
