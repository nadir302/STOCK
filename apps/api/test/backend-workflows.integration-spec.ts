// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createRole,
  createSite,
  createStorageLocation,
  createUser,
  createWarehouse,
  getWarehouseZoneByCode,
} from './helpers/db.js';
import type { Pool } from 'pg';

describe('Backend business workflows (integration)', () => {
  let owner: Pool; let app: INestApplication;
  const password = 'TestPassword123!';

  async function loginToken(slug: string, email: string) {
    const res = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: slug, email, password }).expect(201);
    return res.body.accessToken as string;
  }
  async function authed(token: string) { return { Authorization: `Bearer ${token}` }; }
  async function createAuthedUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgId, role.id, p]);
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    return user;
  }
  async function balance(orgId: string, productId: string) {
    const r = await owner.query(`SELECT "onHandQuantity"::text AS qty, "reservedQuantity"::text AS res FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2 LIMIT 1`, [orgId, productId]);
    return r.rows[0] ? { onHand: Number(r.rows[0].qty), reserved: Number(r.rows[0].res) } : { onHand: 0, reserved: 0 };
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('manufacturing post/reversal is atomic and balance-correct; duplicates/invalid transitions rejected', async () => {
    const org = await createOrganization(owner);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement','manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production'];
    const user = await createAuthedUser(org.id, perms);
    const token = await loginToken(org.slug, (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email);
    const h = await authed(token);

    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });

    const unit = await request(app.getHttpServer()).post('/api/v1/units').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ code: 'U', name: 'Unit' }).expect(201);
    const fg = await request(app.getHttpServer()).post('/api/v1/products').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ sku: 'FG-M', name: 'FG', productType: 'FINISHED_GOOD', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    const rm = await request(app.getHttpServer()).post('/api/v1/products').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ sku: 'RM-M', name: 'RM', productType: 'RAW_MATERIAL', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);

    // seed RM
    await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ movementType: 'RECEIPT', quantity: '10', productId: rm.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id, destinationState: 'ON_HAND' }).expect(201);
    expect((await balance(org.id, rm.body.id)).onHand).toBe(10);
    // I1-A: production consumption requires valid ProductCost basis.
    await owner.query(
      `INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,5,5,10,50)
       ON CONFLICT ("organizationId","productId") DO UPDATE SET "averageCost"=5, "lastReceiptCost"=5, "totalQty"=10, "totalValue"=50, "updatedAt"=CURRENT_TIMESTAMP`,
      [org.id, rm.body.id],
    );

    const bom = await request(app.getHttpServer()).post('/api/v1/manufacturing/boms').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ bomNumber: 'BOM-M1', productId: fg.body.id, outputQuantity: '2' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/lines').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ bomId: bom.body.id, lineNo: 1, componentProductId: rm.body.id, quantity: '4' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/activate').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ bomId: bom.body.id }).expect(201);
    const mo = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderNumber: 'MO-M1', bomId: bom.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/components').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id, lineNo: 1, componentProductId: rm.body.id, quantity: '4', sourceWarehouseId: wh.id, sourceLocationId: loc.id }).expect(201);

    // reverse before post => rejected, balances unchanged
    const revBefore = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/reverse').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id });
    expect(revBefore.status).toBeGreaterThanOrEqual(400);
    expect((await balance(org.id, rm.body.id)).onHand).toBe(10);
    expect((await balance(org.id, fg.body.id)).onHand).toBe(0);

    // post
    await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/post').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id }).expect(201);
    expect((await balance(org.id, rm.body.id)).onHand).toBe(6);
    expect((await balance(org.id, fg.body.id)).onHand).toBe(2);

    // duplicate post => rejected, balances unchanged
    const dupPost = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/post').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id });
    expect(dupPost.status).toBeGreaterThanOrEqual(400);
    expect((await balance(org.id, rm.body.id)).onHand).toBe(6);
    expect((await balance(org.id, fg.body.id)).onHand).toBe(2);

    // reversal restores
    await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/reverse').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id }).expect(201);
    expect((await balance(org.id, rm.body.id)).onHand).toBe(10);
    expect((await balance(org.id, fg.body.id)).onHand).toBe(0);

    // duplicate reversal => rejected
    const dupRev = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/reverse').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id });
    expect(dupRev.status).toBeGreaterThanOrEqual(400);
    expect((await balance(org.id, rm.body.id)).onHand).toBe(10);
    expect((await balance(org.id, fg.body.id)).onHand).toBe(0);
  });

  it('insufficient stock blocks posting and leaves no partial balance change', async () => {
    const org = await createOrganization(owner);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement','manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production'];
    const user = await createAuthedUser(org.id, perms);
    const token = await loginToken(org.slug, (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email);
    const h = await authed(token);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = await request(app.getHttpServer()).post('/api/v1/units').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ code: 'U2', name: 'Unit' }).expect(201);
    const fg = await request(app.getHttpServer()).post('/api/v1/products').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ sku: 'FG-I', name: 'FG', productType: 'FINISHED_GOOD', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    const rm = await request(app.getHttpServer()).post('/api/v1/products').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ sku: 'RM-I', name: 'RM', productType: 'RAW_MATERIAL', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    // only 1 in stock but need 4
    await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ movementType: 'RECEIPT', quantity: '1', productId: rm.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id, destinationState: 'ON_HAND' }).expect(201);
    // I1-A: provide valid cost basis so this test isolates insufficient-stock behavior.
    await owner.query(
      `INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,5,5,1,5)
       ON CONFLICT ("organizationId","productId") DO UPDATE SET "averageCost"=5, "lastReceiptCost"=5, "totalQty"=1, "totalValue"=5, "updatedAt"=CURRENT_TIMESTAMP`,
      [org.id, rm.body.id],
    );

    const bom = await request(app.getHttpServer()).post('/api/v1/manufacturing/boms').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ bomNumber: 'BOM-I1', productId: fg.body.id, outputQuantity: '2' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/lines').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ bomId: bom.body.id, lineNo: 1, componentProductId: rm.body.id, quantity: '4' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/activate').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ bomId: bom.body.id }).expect(201);
    const mo = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderNumber: 'MO-I1', bomId: bom.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/components').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id, lineNo: 1, componentProductId: rm.body.id, quantity: '4', sourceWarehouseId: wh.id, sourceLocationId: loc.id }).expect(201);

    const post = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/post').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id });
    expect(post.status).toBeGreaterThanOrEqual(400);
    // no partial side effects
    expect((await balance(org.id, rm.body.id)).onHand).toBe(1);
    expect((await balance(org.id, fg.body.id)).onHand).toBe(0);
    const moRow = (await owner.query(`SELECT status FROM "ProductionOrder" WHERE id=$1`, [mo.body.id])).rows[0];
    expect(moRow.status).not.toBe('POSTED');
  });

  it('inventory movement is idempotent (same key+payload => same result, no double stock)', async () => {
    const org = await createOrganization(owner);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement'];
    const user = await createAuthedUser(org.id, perms);
    const token = await loginToken(org.slug, (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email);
    const h = await authed(token);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = await request(app.getHttpServer()).post('/api/v1/units').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ code: 'U3', name: 'Unit' }).expect(201);
    const p = await request(app.getHttpServer()).post('/api/v1/products').set({ ...h, 'Idempotency-Key': randomUUID() }).send({ sku: 'P-IDEMP', name: 'P', productType: 'RAW_MATERIAL', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);

    const key = '11111111-1111-4111-8111-111111111111';
    const body = { movementType: 'RECEIPT', quantity: '5', productId: p.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id, destinationState: 'ON_HAND' };
    const r1 = await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set({ ...h, 'Idempotency-Key': key }).send(body).expect(201);
    const r2 = await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set({ ...h, 'Idempotency-Key': key }).send(body).expect(201);
    expect(r1.body.id).toBe(r2.body.id);
    expect((await balance(org.id, p.body.id)).onHand).toBe(5);
    const mvCount = (await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "productId"=$2`, [org.id, p.body.id])).rows[0].c;
    expect(mvCount).toBe(1);
  });

  it('cross-tenant manufacturing access is denied and source balances are unchanged', async () => {
    const orgA = await createOrganization(owner);
    const orgB = await createOrganization(owner);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement','manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production'];
    const userA = await createAuthedUser(orgA.id, perms);
    const userB = await createAuthedUser(orgB.id, perms);
    const tokenA = await loginToken(orgA.slug, (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userA.id])).rows[0].email);
    const tokenB = await loginToken(orgB.slug, (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userB.id])).rows[0].email);
    const hA = await authed(tokenA); const hB = await authed(tokenB);

    const site = await createSite(owner, orgA.id);
    const wh = await createWarehouse(owner, { organizationId: orgA.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, orgA.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: orgA.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = await request(app.getHttpServer()).post('/api/v1/units').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ code: 'U4', name: 'Unit' }).expect(201);
    const fg = await request(app.getHttpServer()).post('/api/v1/products').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ sku: 'FG-X', name: 'FG', productType: 'FINISHED_GOOD', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    const rm = await request(app.getHttpServer()).post('/api/v1/products').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ sku: 'RM-X', name: 'RM', productType: 'RAW_MATERIAL', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ movementType: 'RECEIPT', quantity: '10', productId: rm.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id, destinationState: 'ON_HAND' }).expect(201);
    const bom = await request(app.getHttpServer()).post('/api/v1/manufacturing/boms').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ bomNumber: 'BOM-X1', productId: fg.body.id, outputQuantity: '2' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/lines').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ bomId: bom.body.id, lineNo: 1, componentProductId: rm.body.id, quantity: '4' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/activate').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ bomId: bom.body.id }).expect(201);
    const mo = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ orderNumber: 'MO-X1', bomId: bom.body.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/components').set({ ...hA, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id, lineNo: 1, componentProductId: rm.body.id, quantity: '4', sourceWarehouseId: wh.id, sourceLocationId: loc.id }).expect(201);

    const cross = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/post').set({ ...hB, 'Idempotency-Key': randomUUID() }).send({ orderId: mo.body.id });
    expect(cross.status).toBeGreaterThanOrEqual(400);
    // org A balances unchanged
    expect((await balance(orgA.id, rm.body.id)).onHand).toBe(10);
    expect((await balance(orgA.id, fg.body.id)).onHand).toBe(0);
    const moRow = (await owner.query(`SELECT status FROM "ProductionOrder" WHERE id=$1 AND "organizationId"=$2`, [mo.body.id, orgA.id])).rows[0];
    expect(moRow.status).not.toBe('POSTED');
  });
});
