/** Slice I1-A: missing/invalid cost basis blocks production consumption. */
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

describe('I1-A missing cost basis guard', () => {
  let owner: Pool; let app: INestApplication; const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  async function post(path: string, token: string, body: string | object) {
    return api().post(path).set(auth(token)).set('Idempotency-Key', randomUUID()).send(body);
  }
  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgId, role.id, p]);
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    return { id: user.id as string, email };
  }
  async function login(slug: string, email: string) {
    for (let i = 0; i < 20; i += 1) {
      const r = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
      if (r.status === 429) { await new Promise((resolve) => setTimeout(resolve, 500)); continue; }
      expect(r.status).toBe(201);
      return r.body.accessToken as string;
    }
    throw new Error('login rate limited in test');
  }
  async function seedOnHand(orgId: string, productId: string, warehouseId: string, locationId: string, qty: string) {
    await owner.query(
      `INSERT INTO "StockBalance" ("organizationId","productId","warehouseId","storageLocationId","lotId","onHandQuantity","reservedQuantity","quarantinedQuantity")
       VALUES ($1,$2,$3,$4,NULL,$5::numeric,0,0)
       ON CONFLICT ("organizationId","productId","warehouseId","storageLocationId") WHERE "lotId" IS NULL
       DO UPDATE SET "onHandQuantity"="StockBalance"."onHandQuantity"+EXCLUDED."onHandQuantity","updatedAt"=CURRENT_TIMESTAMP`,
      [orgId, productId, warehouseId, locationId, qty],
    );
  }

  type Fx = { org: { id: string; slug: string }; token: string; whId: string; locId: string; unitId: string };
  let fxA!: Fx;
  let fxB!: Fx;

  async function setupOrg(): Promise<Fx> {
    const org = await createOrganization(owner);
    const token = await login(org.slug, (await makeUser(org.id, [
      'products.read', 'products.manage', 'warehouses.read', 'inventory.read', 'inventory.create_movement',
      'manufacturing.read', 'manufacturing.manage_bom', 'manufacturing.manage_production',
    ])).email);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unitRes = await post('/api/v1/units', token, { code: `U${randomUUID().slice(0, 6).toUpperCase()}`, name: 'U' });
    expect(unitRes.status).toBe(201);
    return { org, token, whId: wh.id as string, locId: loc.id as string, unitId: unitRes.body.id as string };
  }

  async function makeScenario(fx: Fx) {
    const compRes = await post('/api/v1/products', fx.token, { sku: `RM${randomUUID().slice(0, 8).toUpperCase()}`, name: 'RM', productType: 'RAW_MATERIAL', baseUnitId: fx.unitId, trackLots: false, trackSerials: false });
    expect(compRes.status).toBe(201);
    const comp = compRes.body;
    const fgRes = await post('/api/v1/products', fx.token, { sku: `FG${randomUUID().slice(0, 8).toUpperCase()}`, name: 'FG', productType: 'FINISHED_GOOD', baseUnitId: fx.unitId, trackLots: false, trackSerials: false });
    expect(fgRes.status).toBe(201);
    const fg = fgRes.body;
    await seedOnHand(fx.org.id, comp.id, fx.whId, fx.locId, '10');
    const bomRes = await post('/api/v1/manufacturing/boms', fx.token, { bomNumber: `B${randomUUID().slice(0, 6).toUpperCase()}`, productId: fg.id, outputQuantity: '1' });
    expect(bomRes.status).toBe(201);
    const bom = bomRes.body;
    expect((await post('/api/v1/manufacturing/boms/lines', fx.token, { bomId: bom.id, lineNo: 1, componentProductId: comp.id, quantity: '2' })).status).toBe(201);
    expect((await post('/api/v1/manufacturing/boms/activate', fx.token, { bomId: bom.id })).status).toBe(201);
    const moRes = await post('/api/v1/manufacturing/orders', fx.token, { orderNumber: `MO${randomUUID().slice(0, 8)}`, bomId: bom.id, destinationWarehouseId: fx.whId, destinationLocationId: fx.locId });
    expect(moRes.status).toBe(201);
    const mo = moRes.body;
    expect((await post('/api/v1/manufacturing/orders/components', fx.token, { orderId: mo.id, lineNo: 1, componentProductId: comp.id, sourceWarehouseId: fx.whId, sourceLocationId: fx.locId, quantity: '2' })).status).toBe(201);
    return { compId: comp.id as string, fgId: fg.id as string, orderId: mo.id as string };
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const m = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = m.createNestApplication();
    await configureApp(app);
    await app.init();
    fxA = await setupOrg();
    fxB = await setupOrg();
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('blocks production posting when ProductCost row is missing (no stock/cost/movement side effects)', async () => {
    const s = await makeScenario(fxA);
    const beforeBal = await owner.query(`SELECT "onHandQuantity"::text as q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2 AND "lotId" IS NULL`, [fxA.org.id, s.compId]);
    const res = await post('/api/v1/manufacturing/orders/post', fxA.token, { orderId: s.orderId });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(String(res.body.error.message)).toMatch(/cost basis/i);

    const afterBal = await owner.query(`SELECT "onHandQuantity"::text as q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2 AND "lotId" IS NULL`, [fxA.org.id, s.compId]);
    expect(afterBal.rows[0].q).toBe(beforeBal.rows[0].q);
    const mo = await owner.query(`SELECT "status"::text as status, "postedAt" FROM "ProductionOrder" WHERE "organizationId"=$1 AND "id"=$2`, [fxA.org.id, s.orderId]);
    expect(mo.rows[0].status).toBe('DRAFT');
    expect(mo.rows[0].postedAt).toBeNull();
    const moves = await owner.query(`SELECT count(*)::int as n FROM "StockMovement" WHERE "organizationId"=$1 AND "productId" IN ($2,$3) AND "movementType" IN ('PRODUCTION_CONSUMPTION','PRODUCTION_OUTPUT')`, [fxA.org.id, s.compId, s.fgId]);
    expect(moves.rows[0].n).toBe(0);
    const costs = await owner.query(`SELECT count(*)::int as n FROM "StockMovementCost" smc JOIN "StockMovement" sm ON sm."id"=smc."movementId" AND sm."organizationId"=smc."organizationId" WHERE smc."organizationId"=$1 AND sm."productId"=$2`, [fxA.org.id, s.compId]);
    expect(costs.rows[0].n).toBe(0);
  });

  it('blocks when ProductCost averageCost is invalid (negative) and leaves no side effects', async () => {
    const s = await makeScenario(fxA);
    await owner.query(`INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,0,0,10,0)`, [fxA.org.id, s.compId]);
    await owner.query(`ALTER TABLE "ProductCost" DROP CONSTRAINT IF EXISTS "ProductCost_avg_nonneg"`);
    await owner.query(`UPDATE "ProductCost" SET "averageCost" = -1 WHERE "organizationId"=$1 AND "productId"=$2`, [fxA.org.id, s.compId]);
    try {
      const res = await post('/api/v1/manufacturing/orders/post', fxA.token, { orderId: s.orderId });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONFLICT');
      const mo = await owner.query(`SELECT "status"::text as status FROM "ProductionOrder" WHERE "organizationId"=$1 AND "id"=$2`, [fxA.org.id, s.orderId]);
      expect(mo.rows[0].status).toBe('DRAFT');
      const moves = await owner.query(`SELECT count(*)::int as n FROM "StockMovement" WHERE "organizationId"=$1 AND "productId" IN ($2,$3) AND "movementType" IN ('PRODUCTION_CONSUMPTION','PRODUCTION_OUTPUT')`, [fxA.org.id, s.compId, s.fgId]);
      expect(moves.rows[0].n).toBe(0);
    } finally {
      await owner.query(`UPDATE "ProductCost" SET "averageCost" = 0 WHERE "averageCost" < 0`);
      await owner.query(`ALTER TABLE "ProductCost" DROP CONSTRAINT IF EXISTS "ProductCost_avg_nonneg"; ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_avg_nonneg" CHECK ("averageCost" >= 0)`);
    }
  });

  it('allows legitimate zero averageCost (row exists, avg=0) and stamps zero cost', async () => {
    const s = await makeScenario(fxA);
    await owner.query(`INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,0,0,10,0)`, [fxA.org.id, s.compId]);
    const res = await post('/api/v1/manufacturing/orders/post', fxA.token, { orderId: s.orderId });
    expect(res.status).toBe(201);
    const costs = await owner.query(`SELECT smc."unitCost"::text as unit, smc."totalCost"::text as total FROM "StockMovementCost" smc JOIN "StockMovement" sm ON sm."id"=smc."movementId" AND sm."organizationId"=smc."organizationId" WHERE smc."organizationId"=$1 AND sm."productId"=$2 AND sm."movementType"='PRODUCTION_CONSUMPTION'`, [fxA.org.id, s.compId]);
    expect(costs.rows.length).toBe(1);
    expect(costs.rows[0].unit).toBe('0.000000');
    expect(costs.rows[0].total).toBe('0.000000');
  });

  it('idempotent retry after successful post does not double-post or double-cost', async () => {
    const s = await makeScenario(fxA);
    await owner.query(`INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,5,5,10,50)`, [fxA.org.id, s.compId]);
    const key = randomUUID();
    const b = { orderId: s.orderId };
    const r1 = await api().post('/api/v1/manufacturing/orders/post').set(auth(fxA.token)).set('Idempotency-Key', key).send(b);
    const r2 = await api().post('/api/v1/manufacturing/orders/post').set(auth(fxA.token)).set('Idempotency-Key', key).send(b);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r2.body.id).toBe(r1.body.id);
    const moves = await owner.query(`SELECT count(*)::int as n FROM "StockMovement" WHERE "organizationId"=$1 AND "productId"=$2 AND "movementType"='PRODUCTION_CONSUMPTION'`, [fxA.org.id, s.compId]);
    expect(moves.rows[0].n).toBe(1);
    const costs = await owner.query(`SELECT count(*)::int as n FROM "StockMovementCost" smc JOIN "StockMovement" sm ON sm."id"=smc."movementId" AND sm."organizationId"=smc."organizationId" WHERE smc."organizationId"=$1 AND sm."productId"=$2`, [fxA.org.id, s.compId]);
    expect(costs.rows[0].n).toBe(1);
    const bal = await owner.query(`SELECT "onHandQuantity"::text as q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2 AND "lotId" IS NULL`, [fxA.org.id, s.compId]);
    expect(bal.rows[0].q).toBe('8.000000');
  });

  it('cross-tenant post does not leak existence (404) and does not mutate', async () => {
    const s = await makeScenario(fxA);
    await owner.query(`INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,5,5,10,50)`, [fxA.org.id, s.compId]);
    const res = await post('/api/v1/manufacturing/orders/post', fxB.token, { orderId: s.orderId });
    expect(res.status).toBe(404);
    const mo = await owner.query(`SELECT "status"::text as status FROM "ProductionOrder" WHERE "organizationId"=$1 AND "id"=$2`, [fxA.org.id, s.orderId]);
    expect(mo.rows[0].status).toBe('DRAFT');
  });
});
