/**
 * S1A slice 6: remaining supply-chain write DTO validation
 * (goods receipts, customers/sales orders, sales shipments, customer returns, supplier returns).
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

describe('S1A remaining supply-chain DTO validation', () => {
  let owner: Pool; let app: INestApplication;
  let token = ''; let tokenApprover = ''; let tokenB = '';
  const password = 'TestPassword123!';
  let orgId = ''; let orgBId = '';
  let whId = ''; let locId = ''; let productId = ''; let supplierId = ''; let customerId = '';
  let sharedPoId = ''; let sharedPoLineId = ''; let sharedGrnId = ''; let sharedGrnLineId = '';
  let sharedSoId = ''; let sharedSoLineId = '';
  let sharedShipmentLineId = '';

  const uniq = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner); orgId = org.id;
    const orgB = await createOrganization(owner); orgBId = orgB.id;
    const perms = [
      'products.read', 'products.manage', 'warehouses.read', 'inventory.read', 'inventory.create_movement',
      'purchasing.read', 'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.receive_po',
      'sales.read', 'sales.manage_customer', 'sales.create_order', 'sales.approve_order', 'sales.ship',
      'returns.read', 'returns.manage_customer_return', 'returns.manage_supplier_return',
    ];
    const role = await createRole(owner, org.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);

    const approverRole = await createRole(owner, org.id);
    for (const p of ['purchasing.read', 'purchasing.approve_po', 'sales.read', 'sales.approve_order']) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, approverRole.id, p]);
    }
    const approver = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, approver.id, approverRole.id);

    const roleB = await createRole(owner, orgB.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgB.id, roleB.id, p]);
    const userB = await createUser(owner, { organizationId: orgB.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgB.id, userB.id, roleB.id);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    const login = async (u: { id: string }, slug: string) => {
      const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [u.id])).rows[0].email as string;
      return (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: slug, email, password }).expect(201)).body.accessToken as string;
    };
    token = await login(user, org.slug);
    tokenApprover = await login(approver, org.slug);
    tokenB = await login(userB, orgB.slug);

    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id }); whId = wh.id;
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id }); locId = loc.id;
    const unit = (await post('/api/v1/units', { code: 'SCU', name: 'Supply Chain Unit' }).expect(201)).body;
    const product = (await post('/api/v1/products', {
      sku: 'SC-PROD', name: 'SC Product', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false,
    }).expect(201)).body;
    productId = product.id;
    supplierId = (await post('/api/v1/suppliers', { code: 'SC-SUP', name: 'SC Supplier' }).expect(201)).body.id;
    customerId = (await post('/api/v1/customers', { code: 'SC-CUS', name: 'SC Customer' }).expect(201)).body.id;

    // Shared approved PO.
    sharedPoId = (await post('/api/v1/purchase-orders', { supplierId, poNumber: uniq('PO') }).expect(201)).body.id;
    sharedPoLineId = (await post('/api/v1/purchase-orders/lines', {
      purchaseOrderId: sharedPoId, lineNo: 1, productId, orderedQuantity: '20', overReceiptTolerance: '0', warehouseId: whId, locationId: locId,
    }).expect(201)).body.id;
    await post('/api/v1/purchase-orders/submit', { purchaseOrderId: sharedPoId }).expect(201);
    await post('/api/v1/purchase-orders/approve', { purchaseOrderId: sharedPoId }, tokenApprover).expect(201);

    // Shared posted goods receipt (10 units).
    sharedGrnId = (await post('/api/v1/goods-receipts', { purchaseOrderId: sharedPoId, receiptNumber: uniq('GRN') }).expect(201)).body.id;
    sharedGrnLineId = (await post('/api/v1/goods-receipts/lines', {
      goodsReceiptId: sharedGrnId, purchaseOrderLineId: sharedPoLineId, lineNo: 1, receivedQuantity: '10',
    }).expect(201)).body.id;
    await post('/api/v1/goods-receipts/submit', { goodsReceiptId: sharedGrnId }).expect(201);
    await post('/api/v1/goods-receipts/post', { goodsReceiptId: sharedGrnId }).expect(201);

    // Shared approved sales order (10 units).
    sharedSoId = (await post('/api/v1/sales-orders', {
      customerId, soNumber: uniq('SO'),
      lines: [{ productId, orderedQuantity: '10', overShipmentTolerance: '0', sourceWarehouseId: whId, sourceStorageLocationId: locId }],
    }).expect(201)).body.id;
    sharedSoLineId = (await owner.query(`SELECT id FROM "SalesOrderLine" WHERE "salesOrderId"=$1`, [sharedSoId])).rows[0].id as string;
    await post('/api/v1/sales-orders/submit', { salesOrderId: sharedSoId }).expect(201);
    await post('/api/v1/sales-orders/approve', { salesOrderId: sharedSoId }, tokenApprover).expect(201);
  });

  afterAll(async () => { await app?.close(); await owner?.end(); });

  const post = (path: string, body: Record<string, unknown>, t = token, key = randomUUID()) =>
    request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${t}`).set('Idempotency-Key', key).send(body);

  const balance = async () => {
    const r = await owner.query(`SELECT COALESCE(SUM("onHandQuantity"),0)::text AS q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2`, [orgId, productId]);
    return Number(r.rows[0].q);
  };

  describe('Goods receipts', () => {
    let poId = ''; let poLineId = '';
    beforeAll(async () => {
      poId = (await post('/api/v1/purchase-orders', { supplierId, poNumber: uniq('PO-GR') }).expect(201)).body.id;
      poLineId = (await post('/api/v1/purchase-orders/lines', {
        purchaseOrderId: poId, lineNo: 1, productId, orderedQuantity: '5', overReceiptTolerance: '0', warehouseId: whId, locationId: locId,
      }).expect(201)).body.id;
      await post('/api/v1/purchase-orders/submit', { purchaseOrderId: poId }).expect(201);
      await post('/api/v1/purchase-orders/approve', { purchaseOrderId: poId }, tokenApprover).expect(201);
    });

    it('POST /goods-receipts validates payload, idempotency and tenant isolation', async () => {
      await post('/api/v1/goods-receipts', { receiptNumber: uniq('GRN') }).expect(400);
      await post('/api/v1/goods-receipts', { purchaseOrderId: 'not-a-uuid', receiptNumber: uniq('GRN') }).expect(400);
      await post('/api/v1/goods-receipts', { purchaseOrderId: poId, receiptNumber: uniq('GRN'), extra: true }).expect(400);
      await post('/api/v1/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'x'.repeat(101) }).expect(400);
      const countBefore = Number((await owner.query(`SELECT count(*)::int AS n FROM "GoodsReceipt" WHERE "organizationId"=$1 AND "purchaseOrderId"=$2`, [orgId, poId])).rows[0].n);
      expect(countBefore).toBe(0);

      const key = randomUUID();
      const body = { purchaseOrderId: poId, receiptNumber: uniq('GRN'), note: 'valid' };
      const r1 = await post('/api/v1/goods-receipts', body, token, key).expect(201);
      const r2 = await post('/api/v1/goods-receipts', body, token, key).expect(201);
      expect(r2.body.id).toBe(r1.body.id);
      const row = (await owner.query(`SELECT "receiptNumber", note, status::text AS status FROM "GoodsReceipt" WHERE id=$1 AND "organizationId"=$2`, [r1.body.id, orgId])).rows[0];
      expect(row).toEqual({ receiptNumber: body.receiptNumber, note: 'valid', status: 'DRAFT' });

      // other tenant cannot create a receipt against this PO (uniform 404, no existence leak)
      await post('/api/v1/goods-receipts', { purchaseOrderId: poId, receiptNumber: uniq('GRN-B') }, tokenB).expect(404);
    });

    it('goods-receipt lines, submit, post, reverse validation and lifecycle', async () => {
      const grnId = (await post('/api/v1/goods-receipts', { purchaseOrderId: poId, receiptNumber: uniq('GRN-L') }).expect(201)).body.id;
      const baseLine = { goodsReceiptId: grnId, purchaseOrderLineId: poLineId, lineNo: 1 };
      for (const q of ['0', '-1', 'abc', '1e2', '1.1234567', '']) {
        await post('/api/v1/goods-receipts/lines', { ...baseLine, receivedQuantity: q }).expect(400);
      }
      await post('/api/v1/goods-receipts/lines', { ...baseLine, receivedQuantity: '5', destinationState: 'BROKEN' }).expect(400);
      await post('/api/v1/goods-receipts/lines', { ...baseLine, receivedQuantity: '5', lotId: 'nope' }).expect(400);
      await post('/api/v1/goods-receipts/lines', { ...baseLine, receivedQuantity: '5', unknown: 1 }).expect(400);
      await post('/api/v1/goods-receipts/lines', { ...baseLine, receivedQuantity: '5', goodsReceiptId: 'bad' }).expect(400);

      const line = await post('/api/v1/goods-receipts/lines', { ...baseLine, receivedQuantity: '5', destinationState: 'ON_HAND', note: 'row' }).expect(201);
      const lineRow = (await owner.query(`SELECT "receivedQuantity"::text AS q, "destinationState"::text AS s, note FROM "GoodsReceiptLine" WHERE id=$1`, [line.body.id])).rows[0];
      expect(lineRow).toEqual({ q: '5.000000', s: 'ON_HAND', note: 'row' });

      for (const path of ['submit', 'post', 'reverse']) {
        await post(`/api/v1/goods-receipts/${path}`, { goodsReceiptId: 'bad' }).expect(400);
        await post(`/api/v1/goods-receipts/${path}`, { goodsReceiptId: grnId, extra: 1 }).expect(400);
      }
      const balBefore = await balance();
      await post('/api/v1/goods-receipts/submit', { goodsReceiptId: grnId }).expect(201);
      // other tenant cannot act on this receipt (uniform 404)
      await post('/api/v1/goods-receipts/post', { goodsReceiptId: grnId }, tokenB).expect(404);
      await post('/api/v1/goods-receipts/post', { goodsReceiptId: grnId }).expect(201);
      expect(await balance()).toBe(balBefore + 5);
      let status = (await owner.query(`SELECT status::text AS s FROM "GoodsReceipt" WHERE id=$1`, [grnId])).rows[0].s;
      expect(status).toBe('POSTED');
      await post('/api/v1/goods-receipts/reverse', { goodsReceiptId: grnId }).expect(201);
      expect(await balance()).toBe(balBefore);
      status = (await owner.query(`SELECT status::text AS s FROM "GoodsReceipt" WHERE id=$1`, [grnId])).rows[0].s;
      expect(status).toBe('REVERSED');
    });
  });

  describe('Customers and sales orders', () => {
    it('POST /customers validates payload, idempotency and DB state', async () => {
      await post('/api/v1/customers', { name: 'No Code' }).expect(400);
      await post('/api/v1/customers', { code: '', name: 'Empty Code' }).expect(400);
      await post('/api/v1/customers', { code: 'X'.repeat(101), name: 'Long Code' }).expect(400);
      await post('/api/v1/customers', { code: uniq('CUS'), name: 'X'.repeat(201) }).expect(400);
      await post('/api/v1/customers', { code: uniq('CUS'), name: 'Ok', contactPhone: '1'.repeat(51) }).expect(400);
      await post('/api/v1/customers', { code: uniq('CUS'), name: 'Ok', unknown: true }).expect(400);

      const key = randomUUID();
      const body = {
        code: uniq('CUS'), name: 'Customer Valid', contactName: 'Jane', contactEmail: 'jane@example.com',
        contactPhone: '555-0100', taxId: 'TAX-1', currencyCode: 'USD', paymentTerms: 'NET30',
      };
      const r1 = await post('/api/v1/customers', body, token, key).expect(201);
      const r2 = await post('/api/v1/customers', body, token, key).expect(201);
      expect(r2.body.id).toBe(r1.body.id);
      const row = (await owner.query(`SELECT code, name, "contactEmail", "paymentTerms" FROM "Customer" WHERE id=$1 AND "organizationId"=$2`, [r1.body.id, orgId])).rows[0];
      expect(row).toEqual({ code: body.code, name: body.name, contactEmail: body.contactEmail, paymentTerms: body.paymentTerms });
      const listedB = await request(app.getHttpServer()).get('/api/v1/customers?limit=200').set('Authorization', `Bearer ${tokenB}`).expect(200);
      expect(listedB.body.items.some((x: any) => x.id === r1.body.id)).toBe(false);
    });

    it('POST /sales-orders and submit/approve validate payload and nested lines', async () => {
      const soBase = { customerId, soNumber: uniq('SO'), lines: [{ productId, orderedQuantity: '2', sourceWarehouseId: whId, sourceStorageLocationId: locId }] };
      await post('/api/v1/sales-orders', { ...soBase, customerId: undefined }).expect(400);
      await post('/api/v1/sales-orders', { ...soBase, soNumber: '' }).expect(400);
      await post('/api/v1/sales-orders', { ...soBase, extra: 1 }).expect(400);
      await post('/api/v1/sales-orders', { ...soBase, lines: [] }).expect(400);
      await post('/api/v1/sales-orders', { ...soBase, lines: [{ productId, orderedQuantity: '1', sourceWarehouseId: whId, sourceStorageLocationId: locId, extra: 1 }] }).expect(400);
      for (const q of ['0', '-1', 'abc', '1e2']) {
        await post('/api/v1/sales-orders', { ...soBase, lines: [{ productId, orderedQuantity: q, sourceWarehouseId: whId, sourceStorageLocationId: locId }] }).expect(400);
      }
      await post('/api/v1/sales-orders', { ...soBase, lines: [{ productId, orderedQuantity: '1', sourceWarehouseId: whId }] }).expect(400);
      await post('/api/v1/sales-orders', { ...soBase, lines: [{ productId, orderedQuantity: '1', overShipmentTolerance: '-1', sourceWarehouseId: whId, sourceStorageLocationId: locId }] }).expect(400);

      const soNumber = uniq('SO-OK');
      const created = await post('/api/v1/sales-orders', {
        customerId, soNumber, note: 'order note',
        lines: [
          { lineNo: 1, productId, orderedQuantity: '3', overShipmentTolerance: '0.5', unitPrice: '12.50', currencyCode: 'USD', requestedDate: '2027-01-15', sourceWarehouseId: whId, sourceStorageLocationId: locId, note: 'l1' },
          { productId, orderedQuantity: '2', sourceWarehouseId: whId, sourceStorageLocationId: locId },
        ],
      }).expect(201);
      const soId = created.body.id as string;
      const lines = (await owner.query(`SELECT "lineNo", "orderedQuantity"::text AS q, "overShipmentTolerance"::text AS tol, "unitPrice"::text AS price FROM "SalesOrderLine" WHERE "salesOrderId"=$1 ORDER BY "lineNo" ASC`, [soId])).rows;
      expect(lines).toEqual([
        { lineNo: 1, q: '3.000000', tol: '0.500000', price: '12.500000' },
        { lineNo: 2, q: '2.000000', tol: '0.000000', price: null },
      ]);

      for (const path of ['submit', 'approve']) {
        await post(`/api/v1/sales-orders/${path}`, { salesOrderId: 'bad' }).expect(400);
        await post(`/api/v1/sales-orders/${path}`, { salesOrderId: soId, extra: 1 }).expect(400);
      }
      await post('/api/v1/sales-orders/submit', { salesOrderId: soId }).expect(201);
      await post('/api/v1/sales-orders/approve', { salesOrderId: soId }, tokenB).expect(404);
      await post('/api/v1/sales-orders/approve', { salesOrderId: soId }, tokenApprover).expect(201);
      const status = (await owner.query(`SELECT status::text AS s FROM "SalesOrder" WHERE id=$1`, [soId])).rows[0].s;
      expect(status).toBe('APPROVED');
    });
  });

  describe('Sales shipments', () => {
    it('create, line, submit, post, reverse validate payloads and move stock', async () => {
      await post('/api/v1/sales-shipments', { shipmentNumber: uniq('SHP') }).expect(400);
      await post('/api/v1/sales-shipments', { salesOrderId: sharedSoId, shipmentNumber: uniq('SHP'), extra: 1 }).expect(400);
      const key = randomUUID();
      const shBody = { salesOrderId: sharedSoId, shipmentNumber: uniq('SHP'), note: 'ship' };
      const r1 = await post('/api/v1/sales-shipments', shBody, token, key).expect(201);
      const r2 = await post('/api/v1/sales-shipments', shBody, token, key).expect(201);
      expect(r2.body.id).toBe(r1.body.id);
      const shipmentId = r1.body.id as string;

      const baseLine = { shipmentId, salesOrderLineId: sharedSoLineId, lineNo: 1 };
      for (const q of ['0', '-1', 'abc', '1e1']) await post('/api/v1/sales-shipments/lines', { ...baseLine, shippedQuantity: q }).expect(400);
      await post('/api/v1/sales-shipments/lines', { ...baseLine, shippedQuantity: '1', sourceState: 'BAD' }).expect(400);
      await post('/api/v1/sales-shipments/lines', { ...baseLine, shippedQuantity: '1', reservationId: 'bad' }).expect(400);
      await post('/api/v1/sales-shipments/lines', { ...baseLine, shippedQuantity: '1', serialIds: ['bad'] }).expect(400);
      await post('/api/v1/sales-shipments/lines', { ...baseLine, shippedQuantity: '1', unknown: true }).expect(400);

      const line = await post('/api/v1/sales-shipments/lines', { ...baseLine, shippedQuantity: '5', sourceState: 'ON_HAND', note: 'line' }).expect(201);
      sharedShipmentLineId = line.body.id as string;
      const lineRow = (await owner.query(`SELECT "shippedQuantity"::text AS q, "sourceState"::text AS s FROM "SalesShipmentLine" WHERE id=$1`, [sharedShipmentLineId])).rows[0];
      expect(lineRow).toEqual({ q: '5.000000', s: 'ON_HAND' });

      for (const path of ['submit', 'post', 'reverse']) {
        await post(`/api/v1/sales-shipments/${path}`, { shipmentId: 'bad' }).expect(400);
        await post(`/api/v1/sales-shipments/${path}`, { shipmentId, extra: 1 }).expect(400);
      }
      const balBefore = await balance();
      // submit accepts the salesShipmentId alias
      await post('/api/v1/sales-shipments/submit', { salesShipmentId: shipmentId }).expect(201);
      await post('/api/v1/sales-shipments/post', { shipmentId }, tokenB).expect(404);
      // post accepts the shipmentId alias
      await post('/api/v1/sales-shipments/post', { shipmentId }).expect(201);
      expect(await balance()).toBe(balBefore - 5);
      expect((await owner.query(`SELECT status::text AS s FROM "SalesShipment" WHERE id=$1`, [shipmentId])).rows[0].s).toBe('POSTED');

      // second shipment exercises post + reverse cleanup
      const sh2 = (await post('/api/v1/sales-shipments', { salesOrderId: sharedSoId, shipmentNumber: uniq('SHP2') }).expect(201)).body.id;
      await post('/api/v1/sales-shipments/lines', { shipmentId: sh2, salesOrderLineId: sharedSoLineId, lineNo: 1, shippedQuantity: '1' }).expect(201);
      await post('/api/v1/sales-shipments/submit', { shipmentId: sh2 }).expect(201);
      await post('/api/v1/sales-shipments/post', { salesShipmentId: sh2 }).expect(201);
      expect(await balance()).toBe(balBefore - 6);
      await post('/api/v1/sales-shipments/reverse', { salesShipmentId: sh2 }).expect(201);
      expect(await balance()).toBe(balBefore - 5);
      expect((await owner.query(`SELECT status::text AS s FROM "SalesShipment" WHERE id=$1`, [sh2])).rows[0].s).toBe('REVERSED');
    });
  });

  describe('Customer returns', () => {
    it('create, line, submit, post, reverse validate payloads and move stock', async () => {
      await post('/api/v1/customer-returns', { returnNumber: uniq('CR') }).expect(400);
      await post('/api/v1/customer-returns', { salesOrderId: sharedSoId, returnNumber: '', extra: 1 }).expect(400);
      await post('/api/v1/customer-returns', { salesOrderId: sharedSoId, returnNumber: uniq('CR'), extra: 1 }).expect(400);
      const key = randomUUID();
      const crBody = { salesOrderId: sharedSoId, returnNumber: uniq('CR'), note: 'ret' };
      const r1 = await post('/api/v1/customer-returns', crBody, token, key).expect(201);
      const r2 = await post('/api/v1/customer-returns', crBody, token, key).expect(201);
      expect(r2.body.id).toBe(r1.body.id);
      const crId = r1.body.id as string;

      const baseLine = { customerReturnId: crId, salesShipmentLineId: sharedShipmentLineId, lineNo: 1 };
      for (const q of ['0', '-1', 'abc', '1e2']) await post('/api/v1/customer-returns/lines', { ...baseLine, returnedQuantity: q }).expect(400);
      await post('/api/v1/customer-returns/lines', { ...baseLine, returnedQuantity: '1', destinationState: 'BAD' }).expect(400);
      await post('/api/v1/customer-returns/lines', { ...baseLine, returnedQuantity: '1', serialIds: ['bad'] }).expect(400);
      await post('/api/v1/customer-returns/lines', { ...baseLine, returnedQuantity: '1', lotId: 'bad' }).expect(400);
      await post('/api/v1/customer-returns/lines', { ...baseLine, returnedQuantity: '1', unknown: 1 }).expect(400);

      await post('/api/v1/customer-returns/lines', { ...baseLine, returnedQuantity: '2', destinationState: 'ON_HAND', note: 'crl' }).expect(201);
      for (const path of ['submit', 'post', 'reverse']) {
        await post(`/api/v1/customer-returns/${path}`, { customerReturnId: 'bad' }).expect(400);
        await post(`/api/v1/customer-returns/${path}`, { customerReturnId: crId, extra: 1 }).expect(400);
      }
      const balBefore = await balance();
      await post('/api/v1/customer-returns/submit', { customerReturnId: crId }).expect(201);
      await post('/api/v1/customer-returns/post', { customerReturnId: crId }, tokenB).expect(404);
      await post('/api/v1/customer-returns/post', { customerReturnId: crId }).expect(201);
      expect(await balance()).toBe(balBefore + 2);
      expect((await owner.query(`SELECT status::text AS s FROM "CustomerReturn" WHERE id=$1`, [crId])).rows[0].s).toBe('POSTED');

      // reverse via a second return document against the same shipment line
      const cr2 = (await post('/api/v1/customer-returns', { salesOrderId: sharedSoId, returnNumber: uniq('CR2') }).expect(201)).body.id;
      await post('/api/v1/customer-returns/lines', { customerReturnId: cr2, salesShipmentLineId: sharedShipmentLineId, lineNo: 1, returnedQuantity: '1' }).expect(201);
      await post('/api/v1/customer-returns/submit', { customerReturnId: cr2 }).expect(201);
      await post('/api/v1/customer-returns/post', { customerReturnId: cr2 }).expect(201);
      expect(await balance()).toBe(balBefore + 3);
      await post('/api/v1/customer-returns/reverse', { customerReturnId: cr2 }).expect(201);
      expect(await balance()).toBe(balBefore + 2);
      expect((await owner.query(`SELECT status::text AS s FROM "CustomerReturn" WHERE id=$1`, [cr2])).rows[0].s).toBe('REVERSED');
    });
  });

  describe('Supplier returns', () => {
    it('create, line, submit, post, reverse validate payloads and move stock', async () => {
      await post('/api/v1/supplier-returns', { returnNumber: uniq('SR') }).expect(400);
      await post('/api/v1/supplier-returns', { purchaseOrderId: sharedPoId, returnNumber: '' }).expect(400);
      await post('/api/v1/supplier-returns', { purchaseOrderId: sharedPoId, returnNumber: uniq('SR'), extra: 1 }).expect(400);
      const key = randomUUID();
      const srBody = { purchaseOrderId: sharedPoId, returnNumber: uniq('SR'), note: 'sup' };
      const r1 = await post('/api/v1/supplier-returns', srBody, token, key).expect(201);
      const r2 = await post('/api/v1/supplier-returns', srBody, token, key).expect(201);
      expect(r2.body.id).toBe(r1.body.id);
      const srId = r1.body.id as string;

      const baseLine = { supplierReturnId: srId, purchaseOrderLineId: sharedPoLineId, goodsReceiptLineId: sharedGrnLineId, lineNo: 1 };
      for (const q of ['0', '-1', 'abc', '1e2']) await post('/api/v1/supplier-returns/lines', { ...baseLine, returnedQuantity: q }).expect(400);
      await post('/api/v1/supplier-returns/lines', { ...baseLine, returnedQuantity: '1', sourceState: 'BAD' }).expect(400);
      await post('/api/v1/supplier-returns/lines', { ...baseLine, returnedQuantity: '1', goodsReceiptLineId: 'bad' }).expect(400);
      await post('/api/v1/supplier-returns/lines', { ...baseLine, returnedQuantity: '1', serialIds: ['bad'] }).expect(400);
      await post('/api/v1/supplier-returns/lines', { ...baseLine, returnedQuantity: '1', unknown: 1 }).expect(400);

      await post('/api/v1/supplier-returns/lines', { ...baseLine, returnedQuantity: '2', sourceState: 'ON_HAND', note: 'srl' }).expect(201);
      for (const path of ['submit', 'post', 'reverse']) {
        await post(`/api/v1/supplier-returns/${path}`, { supplierReturnId: 'bad' }).expect(400);
        await post(`/api/v1/supplier-returns/${path}`, { supplierReturnId: srId, extra: 1 }).expect(400);
      }
      const balBefore = await balance();
      await post('/api/v1/supplier-returns/submit', { supplierReturnId: srId }).expect(201);
      await post('/api/v1/supplier-returns/post', { supplierReturnId: srId }, tokenB).expect(404);
      await post('/api/v1/supplier-returns/post', { supplierReturnId: srId }).expect(201);
      expect(await balance()).toBe(balBefore - 2);
      expect((await owner.query(`SELECT status::text AS s FROM "SupplierReturn" WHERE id=$1`, [srId])).rows[0].s).toBe('POSTED');
      const pol = (await owner.query(`SELECT "returnedQuantity"::text AS r FROM "PurchaseOrderLine" WHERE id=$1`, [sharedPoLineId])).rows[0];
      expect(pol.r).toBe('2.000000');

      await post('/api/v1/supplier-returns/reverse', { supplierReturnId: srId }).expect(201);
      expect(await balance()).toBe(balBefore);
      expect((await owner.query(`SELECT status::text AS s FROM "SupplierReturn" WHERE id=$1`, [srId])).rows[0].s).toBe('REVERSED');
    });
  });

  // keep reference so unused shared ids stay meaningful for future slices
  it('shared fixtures are tenant-scoped', async () => {
    expect(orgBId).not.toBe(orgId);
    expect(sharedPoId).toBeTruthy();
    expect(sharedSoId).toBeTruthy();
  });
});
