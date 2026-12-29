// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPassword } from '../src/access/password.js';
import { createOwnerPool } from './helpers/db.js';
import { DB5_PERMISSIONS, createActor, setupInventoryOrg } from './helpers/inventory.js';

describe('Forecasts stock intelligence endpoints (integration)', () => {
  let owner: Pool;
    let app: INestApplication;
  const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  let tokenA = '';
  let tokenB = '';
  let tokenNoPerm = '';
  let orgA: any;
  let orgB: any;
  let productA: any;
  let warehouseA: any;

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    const fxA = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read'] });
    const fxB = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read'] });
    orgA = fxA.org; orgB = fxB.org; productA = fxA.product; warehouseA = fxA.warehouse;
    const noPerm = await createActor(owner, fxA.org.id, ['products.read']);

    // Configure min stock so we get a deterministic low-stock result.
    await owner.query(`UPDATE "Product" SET "minStockLevel"=10, "maxStockLevel"=20 WHERE "id"=$1`, [fxA.product.id]);
    // Insert stock balance: onHand 2, reserved 0, quarantined 0 => available 2 < min 10.
    await owner.query(
      `INSERT INTO "StockBalance" ("organizationId","productId","warehouseId","storageLocationId","onHandQuantity","reservedQuantity","quarantinedQuantity") VALUES ($1,$2,$3,$4,2,0,0)`,
      [fxA.org.id, fxA.product.id, fxA.warehouse.id, fxA.location.id],
    );
    // Other org has different data to prove isolation.
    await owner.query(`UPDATE "Product" SET "minStockLevel"=1 WHERE "id"=$1`, [fxB.product.id]);
    await owner.query(
      `INSERT INTO "StockBalance" ("organizationId","productId","warehouseId","storageLocationId","onHandQuantity","reservedQuantity","quarantinedQuantity") VALUES ($1,$2,$3,$4,100,0,0)`,
      [fxB.org.id, fxB.product.id, fxB.warehouse.id, fxB.location.id],
    );

    for (const id of [fxA.actor.id, fxB.actor.id, noPerm.id]) {
      await owner.query(`UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id"=$2`, [await hashPassword(password), id]);
    }
    tokenA = await login(fxA.org.slug, fxA.actor.email);
    tokenB = await login(fxB.org.slug, fxB.actor.email);
    tokenNoPerm = await login(fxA.org.slug, noPerm.email);
  });

  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('requires auth and reports.read', async () => {
    expect((await api().get('/api/v1/forecasts/stock-risk')).status).toBe(401);
    expect((await api().get('/api/v1/forecasts/alerts').set(auth(tokenNoPerm))).status).toBe(403);
    expect((await api().get('/api/v1/forecasts/reorder-suggestions').set(auth(tokenNoPerm))).status).toBe(403);
    // preview store is a write: reports.read alone must NOT be enough
    expect((await api().post('/api/v1/forecasts/preview/run')).status).toBe(401);
    expect((await api().post('/api/v1/forecasts/preview/run').set(auth(tokenA))).status).toBe(403);
  });

  it('returns tenant-scoped stock risk with explicit policy boundary and no mutation', async () => {
    const before = (await owner.query(`SELECT COUNT(*)::int AS c FROM "StockBalance" WHERE "organizationId"=$1`, [orgA.id])).rows[0].c;
    const res = await api().get('/api/v1/forecasts/stock-risk').set(auth(tokenA));
    if(res.status!==200) console.log('BODY', JSON.stringify(res.body)); expect(res.status).toBe(200);
    expect(res.body.meta.advisoryOnly).toBe(true);
    expect(res.body.policyBoundary.openDecisions.map((d: any) => d.id)).toEqual(expect.arrayContaining(['D-04', 'D-05']));
    const low = res.body.items.find((i: any) => i.riskType === 'LOW_STOCK' && i.productId === productA.id && i.warehouseId === warehouseA.id);
    expect(low).toBeTruthy();
    expect(low.status).toBe('RISK');
    expect(low.observedValue).toBe('2.000000');
    expect(low.threshold).toBe('10.000000');
    expect(low.ruleId).toBe('LOW_STOCK_MIN_LEVEL_V1');
    expect(String(low.explanation)).toMatch(/minStockLevel/);
    // tenant isolation checked below via separate-org call; here assert response is scoped to org A IDs only
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items.every((i: any) => i.productId === productA.id)).toBe(true);
    expect((await owner.query(`SELECT COUNT(*)::int AS c FROM "StockBalance" WHERE "organizationId"=$1`, [orgA.id])).rows[0].c).toBe(before);
  });

  it('returns computed alerts and reorder suggestions from real stock data', async () => {
    const alerts = await api().get('/api/v1/forecasts/alerts').set(auth(tokenA));
    if(alerts.status!==200) console.log('ALERTS BODY', JSON.stringify(alerts.body)); expect(alerts.status).toBe(200);
    expect(alerts.body.meta.computedOnly).toBe(true);
    expect(alerts.body.summary.projectedStockoutStatus).toBe('NEEDS_POLICY');
    expect(alerts.body.items.some((a: any) => a.type === 'LOW_STOCK' && a.productId === productA.id)).toBe(true);

    const reorder = await api().get('/api/v1/forecasts/reorder-suggestions').set(auth(tokenA));
    expect(reorder.status).toBe(200);
    const row = reorder.body.items.find((i: any) => i.productId === productA.id && i.warehouseId === warehouseA.id);
    expect(row).toBeTruthy();
    expect(row.status).toBe('REORDER');
    expect(row.recommendedOrderQty).toBe('18.000000'); // max 20 - available 2
    expect(row.advisoryOnly).toBe(true);
    expect(String(row.explanation)).toMatch(/Safety stock\/review period/);

    // tenant isolation
    const reorderB = await api().get('/api/v1/forecasts/reorder-suggestions').set(auth(tokenB));
    expect(reorderB.status).toBe(200);
    expect(reorderB.body.items.some((i: any) => i.productId === productA.id)).toBe(false);
  });

  it('preview fills zero-demand days up to yesterday and emits a STALE DATA warning for old history', async () => {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const shift = (days: number) => {
      const d = new Date(todayUtc + 'T00:00:00.000Z');
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const yesterday = shift(-1);
    const oldDate = shift(-21);
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const customer = await owner.query(
      `INSERT INTO "Customer" ("organizationId","code","name","status") VALUES ($1,$2,'Stale Test Customer','ACTIVE') RETURNING id`,
      [orgA.id, `STALE-CUST-${stamp}`],
    );
    const actor = await owner.query(`SELECT id FROM "AppUser" WHERE "organizationId"=$1 LIMIT 1`, [orgA.id]);
    const unit = await owner.query(`SELECT "baseUnitId" AS id FROM "Product" WHERE id=$1`, [productA.id]);
    const loc = await owner.query(`SELECT id FROM "StorageLocation" WHERE "organizationId"=$1 AND "warehouseId"=$2 LIMIT 1`, [orgA.id, warehouseA.id]);
    const so = await owner.query(
      `INSERT INTO "SalesOrder" ("organizationId","soNumber","customerId","status","createdByUserId") VALUES ($1,$2,$3,'APPROVED',$4) RETURNING id`,
      [orgA.id, `SO-STALE-${stamp}`, customer.rows[0].id, actor.rows[0].id],
    );
    await owner.query(
      `INSERT INTO "SalesOrderLine" ("organizationId","salesOrderId","productId","baseUnitId","sourceWarehouseId","sourceStorageLocationId","lineNo","orderedQuantity","requestedDate")
       VALUES ($1,$2,$3,$4,$5,$6,1,5,$7::date)`,
      [orgA.id, so.rows[0].id, productA.id, unit.rows[0].id, warehouseA.id, loc.rows[0].id, oldDate],
    );

    const res = await api().get(`/api/v1/forecasts/preview?productId=${productA.id}&warehouseId=${warehouseA.id}`).set(auth(tokenA));
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.productId === productA.id && i.warehouseId === warehouseA.id);
    expect(item).toBeTruthy();
    expect(item.staleHistory).toBe(true);
    expect(item.lastObservedDemandDate).toBe(oldDate);
    expect(item.historyEndDate).toBe(yesterday);
    expect(item.filledZeroDays).toBeGreaterThan(0);
    expect(item.warnings.some((w: string) => /^STALE DATA:/.test(w))).toBe(true);
    expect(Array.isArray(item.forecast)).toBe(true);
    expect(item.historyPoints).toBeGreaterThan(7);
  });

  it('returns intelligence signals (anomalies/procurement/manufacturing) as read-only advisory data', async () => {
    const before = (await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1`, [orgA.id])).rows[0].c;
    const res = await api().get('/api/v1/forecasts/intelligence-signals?limit=20').set(auth(tokenA));
    expect(res.status).toBe(200);
    expect(res.body.meta.advisoryOnly).toBe(true);
    expect(res.body.meta.notApprovedThresholds).toBe(true);
    expect(Array.isArray(res.body.inventoryAnomalies.items)).toBe(true);
    expect(Array.isArray(res.body.procurementIntelligence.delayedOpenPurchaseOrders)).toBe(true);
    expect(Array.isArray(res.body.manufacturingIntelligence.recentProductionOrders)).toBe(true);
    // tenant isolation: no orgB IDs leak (orgB has no data but response should be scoped)
    const resB = await api().get('/api/v1/forecasts/intelligence-signals?limit=20').set(auth(tokenB));
    expect(resB.status).toBe(200);
    expect(resB.body.inventoryAnomalies.items.some((i: any) => i.productId === productA.id)).toBe(false);
    // no mutation
    expect((await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1`, [orgA.id])).rows[0].c).toBe(before);
  });
});
