/**
 * S3 E2E (integration, stockflow_test only)
 * Chain: Purchase -> Receipt -> Production -> Sale -> Customer Return
 * Uses confirmed API shapes from backend-supply-chain/workflows tests.
 * Asserts DB state after each major transition.
 */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createStorageLocation, createUser, createWarehouse, getWarehouseZoneByCode } from './helpers/db.js';
import type { Pool } from 'pg';

describe('S3 E2E chain (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';

  const api = () => request(app.getHttpServer());
  const post = (path: string, token: string, body: Record<string, unknown>) =>
    api().post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send(body);

  async function scalar<T = Record<string, unknown>>(sql: string, params: unknown[]): Promise<T> {
    return (await owner.query(sql, params)).rows[0] as T;
  }
  async function bal(orgId: string, productId: string): Promise<number> {
    const row = await scalar<{ q: string }>(
      `SELECT COALESCE(SUM("onHandQuantity"), 0)::text AS q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2`,
      [orgId, productId],
    );
    return Number(row.q);
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('Purchase->Receipt->Production->Sale->Customer Return with DB state assertions', async () => {
    const org = await createOrganization(owner);
    const perms = [
      'products.read','products.manage','warehouses.read','warehouses.manage',
      'inventory.read','inventory.create_movement','inventory.manage_reservations',
      'purchasing.read','purchasing.manage_supplier','purchasing.create_po','purchasing.approve_po','purchasing.receive_po',
      'sales.read','sales.manage_customer','sales.create_order','sales.approve_order','sales.ship',
      'returns.read','returns.manage_customer_return','returns.manage_supplier_return',
      'manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production',
    ];
    const role = await createRole(owner, org.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    const token = (await api().post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken as string;

    const role2 = await createRole(owner, org.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role2.id, p]);
    const approver = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, approver.id, role2.id);
    const approverEmail = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [approver.id])).rows[0].email as string;
    const approverToken = (await api().post('/api/v1/auth/login').send({ organizationSlug: org.slug, email: approverEmail, password }).expect(201)).body.accessToken as string;

    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });

    const unit = (await post('/units', token, { code: 'EA', name: 'Each' }).expect(201)).body;
    const rm = (await post('/products', token, { sku: 'RM-S3', name: 'Raw', productType: 'RAW_MATERIAL', baseUnitId: unit.id, trackLots: false, trackSerials: false }).expect(201)).body;
    const fg = (await post('/products', token, { sku: 'FG-S3', name: 'Finished', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false }).expect(201)).body;
    const supplier = (await post('/suppliers', token, { code: 'SUP-S3', name: 'Supplier S3' }).expect(201)).body;
    const customer = (await post('/customers', token, { code: 'CUS-S3', name: 'Customer S3' }).expect(201)).body;

    // 1) Purchase -> approve
    const po = (await post('/purchase-orders', token, { supplierId: supplier.id, poNumber: 'PO-S3-1' }).expect(201)).body;
    const pol = (await post('/purchase-orders/lines', token, { purchaseOrderId: po.id, lineNo: 1, productId: rm.id, orderedQuantity: '10', overReceiptTolerance: '0', warehouseId: wh.id, locationId: loc.id }).expect(201)).body;
    await post('/purchase-orders/submit', token, { purchaseOrderId: po.id }).expect(201);
    await post('/purchase-orders/approve', approverToken, { purchaseOrderId: po.id }).expect(201);
    const poApproved = await scalar<{ status: string }>(`SELECT "status"::text AS status FROM "PurchaseOrder" WHERE id=$1 AND "organizationId"=$2`, [po.id, org.id]);
    expect(poApproved.status).toBe('APPROVED');

    // 2) Goods receipt -> post
    const grn = (await post('/goods-receipts', token, { purchaseOrderId: po.id, receiptNumber: 'GRN-S3-1' }).expect(201)).body;
    const grnLine = (await post('/goods-receipts/lines', token, { goodsReceiptId: grn.id, purchaseOrderLineId: pol.id, lineNo: 1, receivedQuantity: '10', unitCost: '10' }).expect(201)).body;
    await post('/goods-receipts/submit', token, { goodsReceiptId: grn.id }).expect(201);
    await post('/goods-receipts/post', token, { goodsReceiptId: grn.id }).expect(201);
    expect(await bal(org.id, rm.id)).toBe(10);
    const grnDoc = await scalar<{ status: string }>(`SELECT "status"::text AS status FROM "GoodsReceipt" WHERE id=$1 AND "organizationId"=$2`, [grn.id, org.id]);
    expect(grnDoc.status).toBe('POSTED');
    const grnLineDb = await scalar<{ movementId: string | null }>(`SELECT "movementId" FROM "GoodsReceiptLine" WHERE id=$1`, [grnLine.id]);
    expect(grnLineDb.movementId).toBeTruthy();

    // 3) Production (consume RM, produce FG)
    const bom = (await post('/manufacturing/boms', token, { bomNumber: 'BOM-S3-1', productId: fg.id, outputQuantity: '2' }).expect(201)).body;
    await post('/manufacturing/boms/lines', token, { bomId: bom.id, lineNo: 1, componentProductId: rm.id, quantity: '4' }).expect(201);
    await post('/manufacturing/boms/activate', token, { bomId: bom.id }).expect(201);
    const mo = (await post('/manufacturing/orders', token, { orderNumber: 'MO-S3-1', bomId: bom.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id }).expect(201)).body;
    await post('/manufacturing/orders/components', token, { orderId: mo.id, lineNo: 1, componentProductId: rm.id, quantity: '4', sourceWarehouseId: wh.id, sourceLocationId: loc.id }).expect(201);
    await post('/manufacturing/orders/post', token, { orderId: mo.id }).expect(201);
    expect(await bal(org.id, rm.id)).toBe(6); // 10 - 4
    expect(await bal(org.id, fg.id)).toBe(2);
    const moDoc = await scalar<{ status: string }>(`SELECT "status"::text AS status FROM "ProductionOrder" WHERE id=$1 AND "organizationId"=$2`, [mo.id, org.id]);
    expect(moDoc.status).toBe('POSTED');

    // 4) Sales order (inline lines) -> approve -> shipment -> post
    const so = (await post('/sales-orders', token, {
      customerId: customer.id,
      soNumber: 'SO-S3-1',
      lines: [{ productId: fg.id, orderedQuantity: '1', overShipmentTolerance: '0', sourceWarehouseId: wh.id, sourceStorageLocationId: loc.id }],
    }).expect(201)).body;
    const soLines = (await owner.query(`SELECT id FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2 ORDER BY "lineNo" ASC`, [org.id, so.id])).rows;
    expect(soLines.length).toBe(1);
    const solId = soLines[0].id as string;
    await post('/sales-orders/submit', token, { salesOrderId: so.id }).expect(201);
    await post('/sales-orders/approve', approverToken, { salesOrderId: so.id }).expect(201);
    const soApproved = await scalar<{ status: string }>(`SELECT "status"::text AS status FROM "SalesOrder" WHERE id=$1 AND "organizationId"=$2`, [so.id, org.id]);
    expect(soApproved.status).toBe('APPROVED');

    const ship = (await post('/sales-shipments', token, { salesOrderId: so.id, shipmentNumber: 'SHP-S3-1' }).expect(201)).body;
    const shipLine = (await post('/sales-shipments/lines', token, { shipmentId: ship.id, salesOrderLineId: solId, lineNo: 1, shippedQuantity: '1' }).expect(201)).body;
    await post('/sales-shipments/submit', token, { shipmentId: ship.id }).expect(201);
    await post('/sales-shipments/post', token, { shipmentId: ship.id }).expect(201);
    expect(await bal(org.id, fg.id)).toBe(1); // 2 - 1
    const shipDoc = await scalar<{ status: string }>(`SELECT "status"::text AS status FROM "SalesShipment" WHERE id=$1 AND "organizationId"=$2`, [ship.id, org.id]);
    expect(shipDoc.status).toBe('POSTED');
    const shipLineDb = await scalar<{ movementId: string | null }>(`SELECT "movementId" FROM "SalesShipmentLine" WHERE id=$1`, [shipLine.id]);
    expect(shipLineDb.movementId).toBeTruthy();

    // 5) Customer return -> receive/post (restock)
    const cr = (await post('/customer-returns', token, { salesOrderId: so.id, returnNumber: 'CR-S3-1' }).expect(201)).body;
    const crl = (await post('/customer-returns/lines', token, { customerReturnId: cr.id, salesShipmentLineId: shipLine.id, lineNo: 1, returnedQuantity: '1' }).expect(201)).body;
    await post('/customer-returns/submit', token, { customerReturnId: cr.id }).expect(201);
    await post('/customer-returns/post', token, { customerReturnId: cr.id }).expect(201);
    expect(await bal(org.id, fg.id)).toBe(2); // 1 + 1 returned
    const crDoc = await scalar<{ status: string; postedByUserId: string | null }>(`SELECT "status"::text AS status, "postedByUserId" FROM "CustomerReturn" WHERE id=$1 AND "organizationId"=$2`, [cr.id, org.id]);
    expect(crDoc.status).toBe('POSTED');
    expect(crDoc.postedByUserId).toBe(user.id);
    const crLineDb = await scalar<{ movementId: string | null }>(`SELECT "movementId" FROM "CustomerReturnLine" WHERE id=$1`, [crl.id]);
    expect(crLineDb.movementId).toBeTruthy();

    // Traceability / audit sanity: movements exist for each business reference
    const moves = await owner.query(
      `SELECT "businessReferenceType" AS ref, count(*)::int AS n
       FROM "StockMovement" WHERE "organizationId"=$1
       GROUP BY "businessReferenceType" ORDER BY "businessReferenceType"`,
      [org.id],
    );
    const refs = moves.rows.map((r: { ref: string | null }) => r.ref);
    // Confirmed names from actual DB behavior: PURCHASE_RECEIPT, SALES_SHIPMENT, CUSTOMER_RETURN.
    // Manufacturing movements may use a null/different reference type in current implementation.
    expect(refs).toEqual(expect.arrayContaining(['PURCHASE_RECEIPT', 'SALES_SHIPMENT', 'CUSTOMER_RETURN']));
    const total = moves.rows.reduce((s: number, r: { n: number }) => s + Number(r.n), 0);
    expect(total).toBeGreaterThanOrEqual(4);
  });
});
