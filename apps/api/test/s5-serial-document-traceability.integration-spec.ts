/**
 * S5 bidirectional traceability (integration, stockflow_test only).
 * Covers serial lifecycle genealogy and document -> lots/serials/movements tracing.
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

const ALL_PERMS = [
  'products.read', 'products.manage',
  'warehouses.read', 'warehouses.manage',
  'inventory.read', 'inventory.create_movement',
  'purchasing.read', 'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.receive_po',
];

const previousThrottleLimit = process.env.AUTH_LOGIN_THROTTLE_LIMIT;
if (!previousThrottleLimit || Number(previousThrottleLimit) < 10000) {
  process.env.AUTH_LOGIN_THROTTLE_LIMIT = '100000';
}

describe('S5 serial and document traceability (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let seq = 0;
  const uniq = (p: string) => `${p}-${(++seq).toString(36).toUpperCase()}${Date.now().toString(36).slice(-4).toUpperCase()}`;

  const api = () => request(app.getHttpServer());
  const post = (path: string, body: Record<string, unknown>, token: string, key = randomUUID()) =>
    api().post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send(body);
  const get = (path: string, token: string) =>
    api().get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

  async function makeOrg() {
    const org = await createOrganization(owner);
    const perms = ALL_PERMS;
    const role = await createRole(owner, org.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const role2 = await createRole(owner, org.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role2.id, p]);
    const approver = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, approver.id, role2.id);
    const login = async (id: string) => {
      const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [id])).rows[0].email as string;
      return (await api().post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken as string;
    };
    const token = await login(user.id);
    const tokenA = await login(approver.id);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = (await post('/units', { code: uniq('U'), name: 'Unit' }, token).expect(201)).body;
    return { org, token, tokenA, wh: wh.id as string, loc: loc.id as string, unitId: unit.id as string };
  }
  type Ctx = Awaited<ReturnType<typeof makeOrg>>;

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    if (previousThrottleLimit === undefined) delete process.env.AUTH_LOGIN_THROTTLE_LIMIT;
    else process.env.AUTH_LOGIN_THROTTLE_LIMIT = previousThrottleLimit;
  });

  it('returns serial lifecycle genealogy scoped to the tenant', async () => {
    const c = await makeOrg();
    const product = (await post('/products', {
      sku: uniq('TRACE-S'), name: 'Serial Product', productType: 'FINISHED_GOOD',
      baseUnitId: c.unitId, trackLots: true, trackSerials: true,
    }, c.token).expect(201)).body;
    const lot = (await owner.query(
      `INSERT INTO "ProductLot" ("organizationId","productId","lotNumber") VALUES ($1,$2,$3) RETURNING id`,
      [c.org.id, product.id, uniq('LOT')],
    )).rows[0] as { id: string };
    const serial = (await owner.query(
      `INSERT INTO "ProductSerial" ("organizationId","productId","lotId","serialNumber") VALUES ($1,$2,$3,$4) RETURNING id`,
      [c.org.id, product.id, lot.id, uniq('SER')],
    )).rows[0] as { id: string };

    const receipt = await post('/inventory/movements/post', {
      movementType: 'RECEIPT', quantity: '1', productId: product.id,
      destinationWarehouseId: c.wh, destinationLocationId: c.loc, destinationState: 'ON_HAND',
      destinationLotId: lot.id, serialIds: [serial.id],
    }, c.token).expect(201);
    const issue = await post('/inventory/movements/post', {
      movementType: 'ISSUE', quantity: '1', productId: product.id,
      sourceWarehouseId: c.wh, sourceLocationId: c.loc, sourceState: 'ON_HAND',
      sourceLotId: lot.id, serialIds: [serial.id],
    }, c.token).expect(201);

    const res = await get(`/inventory/serials/${serial.id}/genealogy`, c.token).expect(200);
    expect(res.body.serial.id).toBe(serial.id);
    expect(res.body.serial.status).toBe('ISSUED');
    expect(res.body.serial.lot.id).toBe(lot.id);
    expect(res.body.movements).toHaveLength(2);
    expect(res.body.movements[0].movementId).toBe(receipt.body.id);
    expect(res.body.movements[0].serialStatusBefore).toBe('RECEIVED');
    expect(res.body.movements[0].serialStatusAfter).toBe('IN_STOCK');
    expect(res.body.movements[1].movementId).toBe(issue.body.id);
    expect(res.body.movements[1].serialStatusAfter).toBe('ISSUED');

    const other = await makeOrg();
    await get(`/inventory/serials/${serial.id}/genealogy`, other.token).expect(404);
    await get('/inventory/serials/not-a-uuid/genealogy', c.token).expect(400);
  });

  it('traces goods receipt documents to movements, lots and serials, tenant-scoped', async () => {
    const c = await makeOrg();
    const product = (await post('/products', {
      sku: uniq('TRACE-P'), name: 'Trace Product', productType: 'RAW_MATERIAL',
      baseUnitId: c.unitId, trackLots: false, trackSerials: false,
    }, c.token).expect(201)).body;
    const supplier = (await post('/suppliers', { code: uniq('SUP'), name: 'Supplier' }, c.token).expect(201)).body;
    const po = (await post('/purchase-orders', { supplierId: supplier.id, poNumber: uniq('PO') }, c.token).expect(201)).body;
    const pol = (await post('/purchase-orders/lines', {
      purchaseOrderId: po.id, lineNo: 1, productId: product.id, orderedQuantity: '4',
      overReceiptTolerance: '0', warehouseId: c.wh, locationId: c.loc,
    }, c.token).expect(201)).body;
    await post('/purchase-orders/submit', { purchaseOrderId: po.id }, c.token).expect(201);
    await post('/purchase-orders/approve', { purchaseOrderId: po.id }, c.tokenA).expect(201);
    const receiptNumber = uniq('GRN');
    const grn = (await post('/goods-receipts', { purchaseOrderId: po.id, receiptNumber }, c.token).expect(201)).body;
    const line = (await post('/goods-receipts/lines', {
      goodsReceiptId: grn.id, purchaseOrderLineId: pol.id, lineNo: 1, receivedQuantity: '4',
    }, c.token).expect(201)).body;
    await post('/goods-receipts/submit', { goodsReceiptId: grn.id }, c.token).expect(201);
    await post('/goods-receipts/post', { goodsReceiptId: grn.id }, c.token).expect(201);

    const res = await get(`/inventory/traceability/goods-receipt/${grn.id}`, c.token).expect(200);
    expect(res.body.documentType).toBe('goods-receipt');
    expect(res.body.document.id).toBe(grn.id);
    expect(res.body.document.receiptNumber).toBe(receiptNumber);
    expect(res.body.document.purchaseOrder.id).toBe(po.id);
    expect(res.body.document.lines[0].id).toBe(line.id);
    expect(res.body.movements.length).toBe(1);
    expect(res.body.movements[0].businessReferenceType).toBe('PURCHASE_RECEIPT');
    expect(res.body.movements[0].businessReferenceId).toBe(grn.id);
    expect(Array.isArray(res.body.lots)).toBe(true);
    expect(Array.isArray(res.body.serials)).toBe(true);

    const other = await makeOrg();
    await get(`/inventory/traceability/goods-receipt/${grn.id}`, other.token).expect(404);
    await get(`/inventory/traceability/unknown-doc/${grn.id}`, c.token).expect(400);
    await get('/inventory/traceability/goods-receipt/not-a-uuid', c.token).expect(400);
  });
});
