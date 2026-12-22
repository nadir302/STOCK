// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPayload } from '../src/common/canonical-json.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createRuntimePool, createUser } from './helpers/db.js';
import { hashPassword } from '../src/access/password.js';
import {
  addPurchaseOrderLine,
  approvePurchaseOrder,
  approveSalesOrder,
  createActor,
  createCustomer,
  createGoodsReceipt,
  createPurchaseOrder,
  createSalesOrder,
  createSalesShipment,
  createSupplier,
  key as invKey,
  postGoodsReceipt,
  postSalesShipment,
  recordGoodsReceiptLine,
  recordShipmentLine,
  setupInventoryOrg,
  submitGoodsReceipt,
  submitPurchaseOrder,
  submitSalesOrder,
  submitSalesShipment,
} from './helpers/inventory.js';

function rand(prefix: string): string {
  return `${prefix}-${Math.random().toString(16).slice(2, 10)}`;
}

function k(prefix: string): { key: string; hash: string } {
  const suffix = rand(prefix);
  return { key: invKey(prefix), hash: hashPayload({ nonce: suffix }) };
}

describe('H Transportation and Delivery (integration)', () => {
  let owner: Pool;
  let runtime: Pool;
  let app: INestApplication;

  const idem = () => ({ 'Idempotency-Key': randomUUID() });

  beforeAll(async () => {
    owner = createOwnerPool();
    runtime = createRuntimePool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await runtime?.end();
    await owner?.end();
  });

  async function seedPostedSalesShipment(opts: { permissions?: string[] } = {}) {
    const perms = opts.permissions ?? [
      'transportation.read', 'transportation.manage_fleet', 'transportation.manage_shipment', 'transportation.confirm_delivery',
      'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.receive_po', 'purchasing.read',
      'sales.manage_customer', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.read',
      'products.read', 'warehouses.read', 'inventory.read',
    ];
    const fx = await setupInventoryOrg(owner, { permissions: perms, trackLots: false, trackSerials: false });
    // Seed on-hand stock via posted GRN
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('sup'), code: rand('SUP'), name: 'Supplier H' });
    const poId = await createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('po'), supplierId, poNumber: rand('PO') });
    const poLineId = await addPurchaseOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('pol'), poId, lineNo: 1, productId: fx.product.id, orderedQuantity: '10', overReceiptTolerance: '0', warehouseId: fx.warehouse.id, locationId: fx.location.id });
    await submitPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('posub'), poId });
    const approver = await createActor(owner, fx.org.id, perms);
    await approvePurchaseOrder(runtime, { orgId: fx.org.id, actorId: approver.id, ...k('poapp'), poId });
    const grnId = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grn'), purchaseOrderId: poId, receiptNumber: rand('GRN') });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grnl'), goodsReceiptId: grnId, purchaseOrderLineId: poLineId, lineNo: 1, receivedQuantity: '10', destinationState: 'ON_HAND' });
    await submitGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grnsub'), goodsReceiptId: grnId });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grnpost'), goodsReceiptId: grnId });

    // Customer + sales order + approved
    const customerId = await createCustomer(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('cust'), code: rand('CUS'), name: 'Customer H' });
    const soId = await createSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('so'), customerId, soNumber: rand('SO'), lines: [{ lineNo: 1, productId: fx.product.id, orderedQuantity: '2', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }] });
    await submitSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('sosub'), soId });
    await approveSalesOrder(runtime, { orgId: fx.org.id, actorId: approver.id, ...k('soapp'), soId });

    // Sales shipment posted
    const salesShipmentId = await createSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('ss'), salesOrderId: soId, shipmentNumber: rand('SS') });
    // get sales order line id
    const soLine = await owner.query<{ id: string }>(`SELECT "id" FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2 AND "lineNo"=1`, [fx.org.id, soId]);
    const soLineId = soLine.rows[0].id;
    await recordShipmentLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('ssl'), shipmentId: salesShipmentId, soLineId, lineNo: 1, shippedQuantity: '2' });
    await submitSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('sssub'), shipmentId: salesShipmentId });
    await postSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('sspost'), shipmentId: salesShipmentId });

    return { fx, approver, salesShipmentId, soId };
  }

  async function createVehicle(orgId: string, actorId: string, opts: { code?: string; status?: 'ACTIVE' | 'INACTIVE' } = {}) {
    const body = { code: opts.code ?? rand('VEH'), name: 'Truck 1', plateNumber: rand('PLT'), status: opts.status ?? 'ACTIVE', note: null as string | null };
    const payloadHash = hashPayload(body);
    const rows = await runtime.query<{ id: string }>(
      `SELECT public."create_vehicle"($1::uuid,$2::uuid,'vehicle.create',$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text) AS id`,
      [orgId, actorId, invKey('veh'), payloadHash, body.code, body.name, body.plateNumber, body.status, body.note],
    );
    return rows.rows[0].id;
  }

  async function createDriver(orgId: string, actorId: string, opts: { code?: string; status?: 'ACTIVE' | 'INACTIVE' } = {}) {
    const body = { code: opts.code ?? rand('DRV'), fullName: 'Driver One', phone: null as string | null, email: null as string | null, status: opts.status ?? 'ACTIVE', note: null as string | null };
    const payloadHash = hashPayload(body);
    const rows = await runtime.query<{ id: string }>(
      `SELECT public."create_driver"($1::uuid,$2::uuid,'driver.create',$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text,$10::text) AS id`,
      [orgId, actorId, invKey('drv'), payloadHash, body.code, body.fullName, body.phone, body.email, body.status, body.note],
    );
    return rows.rows[0].id;
  }

  async function createDeliveryShipment(orgId: string, actorId: string, salesShipmentId: string, vehicleId: string | null = null, driverId: string | null = null) {
    const payloadHash = hashPayload({ salesShipmentId, vehicleId, driverId, note: null });
    const rows = await runtime.query<{ id: string }>(
      `SELECT public."create_delivery_shipment"($1::uuid,$2::uuid,'delivery_shipment.create',$3::text,$4::text,$5::uuid,$6::uuid,$7::uuid,$8::text) AS id`,
      [orgId, actorId, invKey('ds'), payloadHash, salesShipmentId, vehicleId, driverId, null],
    );
    return rows.rows[0].id;
  }

  async function dispatch(orgId: string, actorId: string, shipmentId: string, vehicleId: string | null = null, driverId: string | null = null) {
    const payloadHash = hashPayload({ shipmentId, vehicleId, driverId });
    const rows = await runtime.query<{ id: string }>(
      `SELECT public."dispatch_delivery_shipment"($1::uuid,$2::uuid,'delivery_shipment.dispatch',$3::text,$4::text,$5::uuid,$6::uuid,$7::uuid) AS id`,
      [orgId, actorId, invKey('dsp'), payloadHash, shipmentId, vehicleId, driverId],
    );
    return rows.rows[0].id;
  }

  it('happy path: fleet -> create shipment -> dispatch -> exception -> resolve -> confirm delivery (audited, tenant-scoped)', async () => {
    const seeded = await seedPostedSalesShipment();
    const { fx } = seeded;
    const vehicleId = await createVehicle(fx.org.id, fx.actor.id);
    const driverId = await createDriver(fx.org.id, fx.actor.id);
    const shipmentId = await createDeliveryShipment(fx.org.id, fx.actor.id, seeded.salesShipmentId, vehicleId, driverId);

    const created = await owner.query(`SELECT "status"::text AS status, "salesShipmentId" FROM "DeliveryShipment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, shipmentId]);
    expect(created.rows[0]).toMatchObject({ status: 'DRAFT', salesShipmentId: seeded.salesShipmentId });

    await dispatch(fx.org.id, fx.actor.id, shipmentId);
    const inTransit = await owner.query(`SELECT "status"::text AS status, "dispatchedByUserId" FROM "DeliveryShipment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, shipmentId]);
    expect(inTransit.rows[0].status).toBe('IN_TRANSIT');
    expect(inTransit.rows[0].dispatchedByUserId).toBe(fx.actor.id);

    // report exception
    const exPayload = hashPayload({ shipmentId, reason: 'Flat tire', note: null });
    const exRows = await runtime.query<{ id: string }>(
      `SELECT public."report_delivery_exception"($1::uuid,$2::uuid,'delivery_shipment.report_exception',$3::text,$4::text,$5::uuid,$6::text,$7::text) AS id`,
      [fx.org.id, fx.actor.id, invKey('ex'), exPayload, shipmentId, 'Flat tire', null],
    );
    const exId = exRows.rows[0].id;
    const exState = await owner.query(`SELECT "status"::text AS status FROM "DeliveryShipment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, shipmentId]);
    expect(exState.rows[0].status).toBe('EXCEPTION');
    const exRow = await owner.query(`SELECT "status"::text AS status, reason FROM "DeliveryException" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, exId]);
    expect(exRow.rows[0]).toMatchObject({ status: 'OPEN', reason: 'Flat tire' });

    // resolve
    const resPayload = hashPayload({ shipmentId, resolutionNote: 'Fixed' });
    await runtime.query(
      `SELECT public."resolve_delivery_exception"($1::uuid,$2::uuid,'delivery_shipment.resolve_exception',$3::text,$4::text,$5::uuid,$6::text)`,
      [fx.org.id, fx.actor.id, invKey('res'), resPayload, shipmentId, 'Fixed'],
    );
    const resolved = await owner.query(`SELECT "status"::text AS status FROM "DeliveryShipment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, shipmentId]);
    expect(resolved.rows[0].status).toBe('IN_TRANSIT');
    const exResolved = await owner.query(`SELECT "status"::text AS status, "resolvedByUserId" FROM "DeliveryException" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, exId]);
    expect(exResolved.rows[0]).toMatchObject({ status: 'RESOLVED', resolvedByUserId: fx.actor.id });

    // confirm delivery
    const deliveredAt = new Date().toISOString();
    const confPayload = hashPayload({ shipmentId, recipientName: 'Jane Doe', deliveredAt, note: null, proofReference: 'POD-1' });
    const proofRows = await runtime.query<{ id: string }>(
      `SELECT public."confirm_delivery_shipment"($1::uuid,$2::uuid,'delivery_shipment.confirm_delivery',$3::text,$4::text,$5::uuid,$6::text,$7::timestamptz,$8::text,$9::text) AS id`,
      [fx.org.id, fx.actor.id, invKey('conf'), confPayload, shipmentId, 'Jane Doe', deliveredAt, null, 'POD-1'],
    );
    const proofId = proofRows.rows[0].id;
    const delivered = await owner.query(`SELECT "status"::text AS status, "deliveredByUserId" FROM "DeliveryShipment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, shipmentId]);
    expect(delivered.rows[0]).toMatchObject({ status: 'DELIVERED', deliveredByUserId: fx.actor.id });
    const proof = await owner.query(`SELECT "recipientName", "proofReference" FROM "DeliveryProof" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, proofId]);
    expect(proof.rows[0]).toMatchObject({ recipientName: 'Jane Doe', proofReference: 'POD-1' });

    const events = await owner.query<{ eventType: string }>(`SELECT "eventType"::text AS "eventType" FROM "ShipmentEvent" WHERE "organizationId"=$1 AND "shipmentId"=$2 ORDER BY "occurredAt" ASC, "id" ASC`, [fx.org.id, shipmentId]);
    expect(events.rows.map((r) => r.eventType)).toEqual(['SHIPMENT_CREATED', 'SHIPMENT_DISPATCHED', 'EXCEPTION_REPORTED', 'EXCEPTION_RESOLVED', 'DELIVERY_CONFIRMED']);

    const audits = await owner.query<{ action: string }>(`SELECT action, "targetType", "targetId" FROM "AuditLog" WHERE "organizationId"=$1 AND "targetType"='DeliveryShipment' AND "targetId"=$2 ORDER BY "occurredAt" ASC`, [fx.org.id, shipmentId]);
    const actions = audits.rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining([
      'transportation.shipment.created',
      'transportation.shipment.dispatched',
      'transportation.shipment.exception_reported',
      'transportation.shipment.exception_resolved',
      'transportation.shipment.delivered',
    ]));
  });

  it('rejects unposted or cross-tenant SalesShipment and enforces permissions/idempotency', async () => {
    const a = await seedPostedSalesShipment();
    const b = await seedPostedSalesShipment();
    // unposted sales shipment in A
    const fx = a.fx;
    const supplierId = await createSupplier(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('sup2'), code: rand('SUP'), name: 'S2' });
    const poId = await createPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('po2'), supplierId, poNumber: rand('PO') });
    const poLineId = await addPurchaseOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('pol2'), poId, lineNo: 1, productId: fx.product.id, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: fx.warehouse.id, locationId: fx.location.id });
    await submitPurchaseOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('pos2'), poId });
    await approvePurchaseOrder(runtime, { orgId: fx.org.id, actorId: a.approver.id, ...k('poa2'), poId });
    const grnId = await createGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grn2'), purchaseOrderId: poId, receiptNumber: rand('GRN') });
    await recordGoodsReceiptLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grnl2'), goodsReceiptId: grnId, purchaseOrderLineId: poLineId, lineNo: 1, receivedQuantity: '1', destinationState: 'ON_HAND' });
    await submitGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grns2'), goodsReceiptId: grnId });
    await postGoodsReceipt(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('grnp2'), goodsReceiptId: grnId });
    const customerId = await createCustomer(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('c2'), code: rand('CUS'), name: 'C2' });
    const soId = await createSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('so2'), customerId, soNumber: rand('SO'), lines: [{ lineNo: 1, productId: fx.product.id, orderedQuantity: '1', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }] });
    await submitSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('sos2'), soId });
    await approveSalesOrder(runtime, { orgId: fx.org.id, actorId: a.approver.id, ...k('soa2'), soId });
    const draftSalesShipmentId = await createSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('ssd'), salesOrderId: soId, shipmentNumber: rand('SS') });
    const soLine = await owner.query<{ id: string }>(`SELECT "id" FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2 AND "lineNo"=1`, [fx.org.id, soId]);
    await recordShipmentLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('ssdl'), shipmentId: draftSalesShipmentId, soLineId: soLine.rows[0].id, lineNo: 1, shippedQuantity: '1' });
    await submitSalesShipment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...k('ssds'), shipmentId: draftSalesShipmentId });
    // not posted

    // unposted rejected
    await expect(createDeliveryShipment(fx.org.id, fx.actor.id, draftSalesShipmentId)).rejects.toMatchObject({ code: '23514', constraint: 'delivery_shipment_sales_shipment_not_posted' });
    // cross-tenant rejected (not found)
    await expect(createDeliveryShipment(fx.org.id, fx.actor.id, b.salesShipmentId)).rejects.toMatchObject({ code: '23514', constraint: 'delivery_shipment_sales_shipment_not_found' });

    // permission denied
    const noPerm = await createActor(owner, fx.org.id, ['transportation.read']);
    await expect(createVehicle(fx.org.id, noPerm.id)).rejects.toMatchObject({ code: '42501', constraint: 'inventory_permission_denied' });

    // idempotency replay/conflict on create vehicle
    const body = { code: rand('VEH'), name: 'Truck X', plateNumber: null as string | null, status: 'ACTIVE', note: null as string | null };
    const payloadHash = hashPayload(body);
    const idemKey = invKey('idem-veh');
    const r1 = await runtime.query<{ id: string }>(
      `SELECT public."create_vehicle"($1::uuid,$2::uuid,'vehicle.create',$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text) AS id`,
      [fx.org.id, fx.actor.id, idemKey, payloadHash, body.code, body.name, body.plateNumber, body.status, body.note],
    );
    const r2 = await runtime.query<{ id: string }>(
      `SELECT public."create_vehicle"($1::uuid,$2::uuid,'vehicle.create',$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text) AS id`,
      [fx.org.id, fx.actor.id, idemKey, payloadHash, body.code, body.name, body.plateNumber, body.status, body.note],
    );
    expect(r2.rows[0].id).toBe(r1.rows[0].id);
    await expect(runtime.query(
      `SELECT public."create_vehicle"($1::uuid,$2::uuid,'vehicle.create',$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text) AS id`,
      [fx.org.id, fx.actor.id, idemKey, hashPayload({ ...body, name: 'Different' }), body.code, 'Different', body.plateNumber, body.status, body.note],
    )).rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });
  });

  it('cancel is allowed only from DRAFT and delivery requires proof fields', async () => {
    const seeded = await seedPostedSalesShipment();
    const { fx } = seeded;
    const vehicleId = await createVehicle(fx.org.id, fx.actor.id);
    const driverId = await createDriver(fx.org.id, fx.actor.id);

    // cancel draft
    const draftId = await createDeliveryShipment(fx.org.id, fx.actor.id, seeded.salesShipmentId, vehicleId, driverId);
    const cancelPayload = hashPayload({ shipmentId: draftId, reason: 'No longer needed' });
    await runtime.query(`SELECT public."cancel_delivery_shipment"($1::uuid,$2::uuid,'delivery_shipment.cancel',$3::text,$4::text,$5::uuid,$6::text)`, [fx.org.id, fx.actor.id, invKey('cancel'), cancelPayload, draftId, 'No longer needed']);
    const cancelled = await owner.query(`SELECT "status"::text AS status, "cancelReason" FROM "DeliveryShipment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, draftId]);
    expect(cancelled.rows[0]).toMatchObject({ status: 'CANCELLED', cancelReason: 'No longer needed' });

    // new shipment for delivery proof validation
    const seeded2 = await seedPostedSalesShipment();
    const v2 = await createVehicle(seeded2.fx.org.id, seeded2.fx.actor.id);
    const d2 = await createDriver(seeded2.fx.org.id, seeded2.fx.actor.id);
    const sid = await createDeliveryShipment(seeded2.fx.org.id, seeded2.fx.actor.id, seeded2.salesShipmentId, v2, d2);
    await dispatch(seeded2.fx.org.id, seeded2.fx.actor.id, sid);

    const badPayload = hashPayload({ shipmentId: sid, recipientName: '', deliveredAt: new Date().toISOString(), note: null, proofReference: null });
    await expect(runtime.query(
      `SELECT public."confirm_delivery_shipment"($1::uuid,$2::uuid,'delivery_shipment.confirm_delivery',$3::text,$4::text,$5::uuid,$6::text,$7::timestamptz,$8::text,$9::text)`,
      [seeded2.fx.org.id, seeded2.fx.actor.id, invKey('badconf'), badPayload, sid, '', new Date().toISOString(), null, null],
    )).rejects.toMatchObject({ code: '23514', constraint: 'delivery_proof_invalid' });
  });

  it('API smoke: idempotency header required, DTO validation, and tenant-scoped reads', async () => {
    const seeded = await seedPostedSalesShipment();
    const { fx } = seeded;
    const password = 'TestPassword123!';
    const apiUser = await createUser(owner, { organizationId: fx.org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    const role = await createRole(owner, fx.org.id);
    for (const p of ['transportation.read', 'transportation.manage_fleet', 'transportation.manage_shipment', 'transportation.confirm_delivery']) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [fx.org.id, role.id, p]);
    }
    await assignRole(owner, fx.org.id, apiUser.id, role.id);
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ organizationSlug: fx.org.slug, email: apiUser.email, password });
    expect(loginRes.status).toBe(201);
    const token = loginRes.body.accessToken as string;

    const vehicleId = await createVehicle(fx.org.id, fx.actor.id);

    // missing idempotency key
    const noKey = await request(app.getHttpServer())
      .post('/api/v1/transportation/vehicles')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: rand('V'), name: 'Van', status: 'ACTIVE' });
    expect(noKey.status).toBe(400);
    expect(noKey.body?.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // DTO validation
    const bad = await request(app.getHttpServer())
      .post('/api/v1/transportation/drivers')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ code: '', fullName: '' });
    expect(bad.status).toBe(400);
    expect(bad.body?.error?.code).toBe('VALIDATION_FAILED');

    // create/list/get shipment via API
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/transportation/shipments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ salesShipmentId: seeded.salesShipmentId, vehicleId, driverId: null, note: 'api' });
    expect(createRes.status).toBe(201);
    expect(createRes.body?.id).toBeTruthy();

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/transportation/shipments')
      .set('Authorization', `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    const rows = (Array.isArray(listRes.body) ? listRes.body : (listRes.body?.items ?? [])) as Array<{ id: string }>;
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(createRes.body.id);

    // cross-tenant API read is 404
    const other = await seedPostedSalesShipment();
    const otherUser = await createUser(owner, { organizationId: other.fx.org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    const otherRole = await createRole(owner, other.fx.org.id);
    for (const p of ['transportation.read', 'transportation.manage_fleet', 'transportation.manage_shipment', 'transportation.confirm_delivery']) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [other.fx.org.id, otherRole.id, p]);
    }
    await assignRole(owner, other.fx.org.id, otherUser.id, otherRole.id);
    const otherLogin = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: other.fx.org.slug, email: otherUser.email, password });
    expect(otherLogin.status).toBe(201);
    const otherToken = otherLogin.body.accessToken as string;
    const cross = await request(app.getHttpServer())
      .get(`/api/v1/transportation/shipments/${createRes.body.id}`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(cross.status).toBe(404);
    expect(cross.body?.error?.code).toBe('RESOURCE_NOT_FOUND');
  });
});
