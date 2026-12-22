/**
 * S1A slice 4: manufacturing write DTO validation.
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

describe('S1A manufacturing write DTO validation', () => {
  let owner: Pool; let app: INestApplication; let token = ''; let tokenB = '';
  const password = 'TestPassword123!';
  let orgId = ''; let productId = ''; let componentId = ''; let whId = ''; let locId = ''; let unitId = '';
  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner); orgId = org.id;
    const orgB = await createOrganization(owner);
    const role = await createRole(owner, org.id);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement','inventory.manage_reservations','manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production'];
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const roleB = await createRole(owner, orgB.id);
    for (const p of ['manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production','inventory.create_movement']) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgB.id, roleB.id, p]);
    const userB = await createUser(owner, { organizationId: orgB.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgB.id, userB.id, roleB.id);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    token = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken;
    const emailB = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userB.id])).rows[0].email as string;
    tokenB = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: orgB.slug, email: emailB, password }).expect(201)).body.accessToken;

    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id }); whId = wh.id;
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id }); locId = loc.id;
    const unit = (await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'MU', name: 'Mfg Unit' }).expect(201)).body;
    unitId = unit.id;
    const product = (await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'FG-1', name: 'Finished', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false }).expect(201)).body;
    productId = product.id;
    const comp = (await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'RM-1', name: 'Raw', productType: 'RAW_MATERIAL', baseUnitId: unit.id, trackLots: false, trackSerials: false }).expect(201)).body;
    componentId = comp.id;
    await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ movementType: 'RECEIPT', quantity: '100', productId: componentId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND' }).expect(201);
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  const post = (path: string, body: Record<string, unknown>, t = token, key = randomUUID()) =>
    request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${t}`).set('Idempotency-Key', key).send(body);

  async function makeActivatedBom(prefix: string) {
    const fg = await post('/api/v1/products', { sku: `FG-${prefix}`, name: `FG ${prefix}`, productType: 'FINISHED_GOOD', baseUnitId: unitId, trackLots: false, trackSerials: false }).expect(201);
    const bom = await post('/api/v1/manufacturing/boms', { bomNumber: `${prefix}-BOM`, productId: fg.body.id, outputQuantity: '1' }).expect(201);
    await post('/api/v1/manufacturing/boms/lines', { bomId: bom.body.id, lineNo: 1, componentProductId: componentId, quantity: '2' }).expect(201);
    await post('/api/v1/manufacturing/boms/activate', { bomId: bom.body.id }).expect(201);
    return bom.body.id as string;
  }

  it('POST /manufacturing/boms: valid, missing, invalid uuid/quantity, unexpected, idempotency', async () => {
    const key = randomUUID();
    const body = { bomNumber: 'BOM-V-1', productId, outputQuantity: '1.000000', note: 'ok' };
    const r1 = await post('/api/v1/manufacturing/boms', body, token, key).expect(201);
    expect(r1.body.id).toBeTruthy();
    const r2 = await post('/api/v1/manufacturing/boms', body, token, key).expect(201); // idempotency same key+payload
    expect(r2.body.id).toBe(r1.body.id);

    await post('/api/v1/manufacturing/boms', { productId, outputQuantity: '1' }).expect(400);
    await post('/api/v1/manufacturing/boms', { bomNumber: 'BOM-BAD', productId: 'bad-uuid', outputQuantity: '1' }).expect(400);
    for (const q of ['0', '-1', '1e2', 'abc', '1.2345678']) {
      const r = await post('/api/v1/manufacturing/boms', { bomNumber: `BOM-Q-${q}`, productId, outputQuantity: q });
      expect(r.status).toBe(400);
    }
    const extra = await post('/api/v1/manufacturing/boms', { bomNumber: 'BOM-EX', productId, outputQuantity: '1', extra: true }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /manufacturing/boms/lines: valid + invalid cases', async () => {
    const bom = await post('/api/v1/manufacturing/boms', { bomNumber: 'BOM-L-1', productId, outputQuantity: '1' }).expect(201);
    const ok = await post('/api/v1/manufacturing/boms/lines', { bomId: bom.body.id, lineNo: 1, componentProductId: componentId, quantity: '2.500000' }).expect(201);
    expect(ok.body.id).toBeTruthy();
    // missing required
    await post('/api/v1/manufacturing/boms/lines', { bomId: bom.body.id, lineNo: 2, quantity: '1' }).expect(400);
    // invalid uuid
    await post('/api/v1/manufacturing/boms/lines', { bomId: 'bad', lineNo: 2, componentProductId: componentId, quantity: '1' }).expect(400);
    // invalid quantity
    await post('/api/v1/manufacturing/boms/lines', { bomId: bom.body.id, lineNo: 2, componentProductId: componentId, quantity: '-1' }).expect(400);
    // invalid lineNo
    await post('/api/v1/manufacturing/boms/lines', { bomId: bom.body.id, lineNo: 0, componentProductId: componentId, quantity: '1' }).expect(400);
    // unexpected prop
    const extra = await post('/api/v1/manufacturing/boms/lines', { bomId: bom.body.id, lineNo: 3, componentProductId: componentId, quantity: '1', nope: true }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /manufacturing/boms/activate: valid + invalid', async () => {
    const bomId = await makeActivatedBom('ACT'); // includes activation (valid)
    expect(bomId).toBeTruthy();
    // invalid/missing/unexpected
    await post('/api/v1/manufacturing/boms/activate', {}).expect(400);
    await post('/api/v1/manufacturing/boms/activate', { bomId: 'bad' }).expect(400);
    const extra = await post('/api/v1/manufacturing/boms/activate', { bomId: randomUUID(), extra: 1 }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /manufacturing/orders: valid + invalid', async () => {
    const bomId = await makeActivatedBom('ORD');
    const ok = await post('/api/v1/manufacturing/orders', { orderNumber: 'MO-DTO-1', bomId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND', note: 'n' }).expect(201);
    expect(ok.body.id).toBeTruthy();
    await post('/api/v1/manufacturing/orders', { bomId, destinationWarehouseId: whId, destinationLocationId: locId }).expect(400); // missing orderNumber
    await post('/api/v1/manufacturing/orders', { orderNumber: 'MO-BAD', bomId: 'bad', destinationWarehouseId: whId, destinationLocationId: locId }).expect(400);
    await post('/api/v1/manufacturing/orders', { orderNumber: 'MO-BAD2', bomId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'BAD' }).expect(400);
    const extra = await post('/api/v1/manufacturing/orders', { orderNumber: 'MO-BAD3', bomId, destinationWarehouseId: whId, destinationLocationId: locId, extra: true }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /manufacturing/orders/components: valid + invalid', async () => {
    const bomId = await makeActivatedBom('COMP');
    const order = await post('/api/v1/manufacturing/orders', { orderNumber: 'MO-COMP-1', bomId, destinationWarehouseId: whId, destinationLocationId: locId }).expect(201);
    const ok = await post('/api/v1/manufacturing/orders/components', { orderId: order.body.id, lineNo: 1, componentProductId: componentId, quantity: '2.000000', sourceWarehouseId: whId, sourceLocationId: locId }).expect(201);
    expect(ok.body.id).toBeTruthy();
    await post('/api/v1/manufacturing/orders/components', { orderId: order.body.id, componentProductId: componentId, quantity: '1', sourceWarehouseId: whId }).expect(400); // missing sourceLocationId
    await post('/api/v1/manufacturing/orders/components', { orderId: 'bad', lineNo: 2, componentProductId: componentId, quantity: '1', sourceWarehouseId: whId, sourceLocationId: locId }).expect(400);
    await post('/api/v1/manufacturing/orders/components', { orderId: order.body.id, lineNo: 2, componentProductId: componentId, quantity: '0', sourceWarehouseId: whId, sourceLocationId: locId }).expect(400);
    const extra = await post('/api/v1/manufacturing/orders/components', { orderId: order.body.id, lineNo: 2, componentProductId: componentId, quantity: '1', sourceWarehouseId: whId, sourceLocationId: locId, extra: 'x' }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /manufacturing/orders/post and /reverse: valid + invalid', async () => {
    const bomId = await makeActivatedBom('POST');
    const order = await post('/api/v1/manufacturing/orders', { orderNumber: 'MO-POST-1', bomId, destinationWarehouseId: whId, destinationLocationId: locId }).expect(201);
    await post('/api/v1/manufacturing/orders/components', { orderId: order.body.id, lineNo: 1, componentProductId: componentId, quantity: '2', sourceWarehouseId: whId, sourceLocationId: locId }).expect(201);
    // I1-A: production consumption requires valid ProductCost basis for component.
    await owner.query(
      `INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,5,5,100,500)
       ON CONFLICT ("organizationId","productId") DO UPDATE SET "averageCost"=5, "lastReceiptCost"=5, "totalQty"=100, "totalValue"=500, "updatedAt"=CURRENT_TIMESTAMP`,
      [orgId, componentId],
    );

    // invalid post
    await post('/api/v1/manufacturing/orders/post', {}).expect(400);
    await post('/api/v1/manufacturing/orders/post', { orderId: 'bad' }).expect(400);
    const extra = await post('/api/v1/manufacturing/orders/post', { orderId: order.body.id, extra: true }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
    // valid post
    const posted = await post('/api/v1/manufacturing/orders/post', { orderId: order.body.id }).expect(201);
    expect(posted.body.id).toBeTruthy();

    // invalid reverse
    await post('/api/v1/manufacturing/orders/reverse', {}).expect(400);
    await post('/api/v1/manufacturing/orders/reverse', { orderId: 'bad' }).expect(400);
    const extraR = await post('/api/v1/manufacturing/orders/reverse', { orderId: order.body.id, extra: true }).expect(400);
    expect(extraR.body.error.code).toBe('VALIDATION_FAILED');
    // valid reverse
    const reversed = await post('/api/v1/manufacturing/orders/reverse', { orderId: order.body.id }).expect(201);
    expect(reversed.body.id).toBeTruthy();
  });

  it('tenant isolation unchanged (cross-tenant cannot activate/use other tenant bom)', async () => {
    const bom = await post('/api/v1/manufacturing/boms', { bomNumber: 'BOM-TENANT', productId, outputQuantity: '1' }).expect(201);
    // tokenB belongs to different org; should not be able to activate this bom (not found/forbidden)
    const res = await post('/api/v1/manufacturing/boms/activate', { bomId: bom.body.id }, tokenB);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(500);
  });
});




