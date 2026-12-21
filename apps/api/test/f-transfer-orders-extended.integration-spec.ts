/** Slice F extended: transfer-order coverage. */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createStorageLocation, createUser, createWarehouse, getWarehouseZoneByCode } from './helpers/db.js';
import type { Pool } from 'pg';

describe('Slice F transfer orders extended', () => {
  let owner: Pool; let app: INestApplication; let prisma: PrismaService; const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const idem = () => ({ 'Idempotency-Key': randomUUID() });
  async function post(path: string, token: string, body: Record<string, unknown>, key?: string) { return api().post(path).set(auth(token)).set('Idempotency-Key', key ?? randomUUID()).send(body); }
  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgId, role.id, p]);
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    return { id: user.id as string, email };
  }
  async function login(slug: string, email: string) { const r = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password }); expect(r.status).toBe(201); return r.body.accessToken as string; }

  const perms = ['products.read','products.manage','warehouses.read','warehouses.manage','inventory.read','inventory.create_movement'];
  let tokenA=''; let tokenB=''; let tokenB2=''; let noPerm=''; let orgA: any; let orgB: any;
  let productId=''; let srcWh=''; let srcLoc=''; let dstWh=''; let dstLoc='';

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init(); prisma = app.get(PrismaService);
    orgA = await createOrganization(owner); orgB = await createOrganization(owner);
    tokenA = await login(orgA.slug, (await makeUser(orgA.id, perms)).email);
    tokenB = await login(orgB.slug, (await makeUser(orgB.id, perms)).email);
    tokenB2 = await login(orgB.slug, (await makeUser(orgB.id, perms)).email);
    noPerm = await login(orgB.slug, (await makeUser(orgB.id, ['products.read'])).email);
    const site = await createSite(owner, orgB.id);
    const w1 = await createWarehouse(owner, { organizationId: orgB.id, siteId: site.id });
    const z1 = await getWarehouseZoneByCode(owner, orgB.id, w1.id, 'DEFAULT');
    const l1 = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: w1.id, warehouseZoneId: z1.id });
    const w2 = await createWarehouse(owner, { organizationId: orgB.id, siteId: site.id });
    const z2 = await getWarehouseZoneByCode(owner, orgB.id, w2.id, 'DEFAULT');
    const l2 = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: w2.id, warehouseZoneId: z2.id });
    srcWh=w1.id; srcLoc=l1.id; dstWh=w2.id; dstLoc=l2.id;
    const unit = (await post('/api/v1/units', tokenB, { code: `FXU${Date.now().toString().slice(-6)}`, name: 'U' })).body;
    const prod = (await post('/api/v1/products', tokenB, { sku: `FXP${Date.now().toString().slice(-6)}`, name: 'P', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false })).body;
    productId = prod.id;
    const rec = await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'RECEIPT', quantity: '50', productId, destinationWarehouseId: srcWh, destinationLocationId: srcLoc, destinationState: 'ON_HAND' });
    expect(rec.status).toBe(201);
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  async function makeOrder(qty='5') {
    const create = await post('/api/v1/transfer-orders', tokenB, { transferNumber: `TOX-${randomUUID().slice(0,8)}`, sourceWarehouseId: srcWh, destinationWarehouseId: dstWh });
    expect(create.status).toBe(201);
    const id = create.body.id as string;
    const line = await post(`/api/v1/transfer-orders/${id}/lines`, tokenB, { lineNo: 1, productId, sourceLocationId: srcLoc, destinationLocationId: dstLoc, quantity: qty });
    expect(line.status).toBe(201);
    return { id, lineId: line.body.id as string };
  }

  it('dispatch creates TRANSFER_OUT+TRANSFER_IN with one transferGroupId and moves balances', async () => {
    const { id } = await makeOrder('4');
    expect((await post(`/api/v1/transfer-orders/${id}/approve`, tokenB2, {})).status).toBe(201);
    expect((await post(`/api/v1/transfer-orders/${id}/dispatch`, tokenB2, {})).status).toBe(201);

    const order = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenB));
    expect(order.status).toBe(200);
    const line = order.body.lines[0];
    expect(line.transferGroupId).toBeTruthy();
    expect(line.dispatchMovementId).toBeTruthy();

    const moves = await owner.query(`SELECT "movementType"::text as type, "quantity"::text as qty FROM "StockMovement" WHERE "organizationId"=$1 AND "transferGroupId"=$2 ORDER BY "movementType" ASC`, [orgB.id, line.transferGroupId]);
    expect(moves.rows.map((r:any)=>r.type).sort()).toEqual(['TRANSFER_IN','TRANSFER_OUT']);
    expect(moves.rows.every((r:any)=>r.qty === '4.000000')).toBe(true);

    const srcBal = await owner.query(`SELECT "onHandQuantity"::text as q FROM "StockBalance" WHERE "organizationId"=$1 AND "warehouseId"=$2 AND "storageLocationId"=$3 AND "productId"=$4 AND "lotId" IS NULL`, [orgB.id, srcWh, srcLoc, productId]);
    const dstBal = await owner.query(`SELECT "onHandQuantity"::text as q FROM "StockBalance" WHERE "organizationId"=$1 AND "warehouseId"=$2 AND "storageLocationId"=$3 AND "productId"=$4 AND "lotId" IS NULL`, [orgB.id, dstWh, dstLoc, productId]);
    expect(Number(dstBal.rows[0].q)).toBeGreaterThanOrEqual(4);
    expect(Number(srcBal.rows[0].q)).toBeGreaterThanOrEqual(0);
  });

  it('rejects cancel after dispatch and invalid transition', async () => {
    const { id } = await makeOrder('1');
    expect((await post(`/api/v1/transfer-orders/${id}/approve`, tokenB2, {})).status).toBe(201);
    expect((await post(`/api/v1/transfer-orders/${id}/dispatch`, tokenB2, {})).status).toBe(201);
    const cancel = await post(`/api/v1/transfer-orders/${id}/cancel`, tokenB, { reason: 'late' });
    expect(cancel.status).toBe(409);
  });

  it('creates discrepancy on partial receipt when requested', async () => {
    const { id, lineId } = await makeOrder('5');
    expect((await post(`/api/v1/transfer-orders/${id}/approve`, tokenB2, {})).status).toBe(201);
    expect((await post(`/api/v1/transfer-orders/${id}/dispatch`, tokenB2, {})).status).toBe(201);
    const recv = await post(`/api/v1/transfer-orders/${id}/receive`, tokenB, { lineId, receivedQuantity: '3', createDiscrepancy: true, discrepancyNote: 'short' });
    expect(recv.status).toBe(201);
    const order = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenB));
    expect(order.body.status).toBe('PARTIALLY_RECEIVED');
    const discs = await owner.query(`SELECT "quantity"::text as q, "status"::text as s FROM "TransferDiscrepancy" WHERE "organizationId"=$1 AND "transferGroupId"=$2`, [orgB.id, order.body.lines[0].transferGroupId]);
    expect(discs.rows.length).toBe(1);
    expect(discs.rows[0].q).toBe('2.000000');
    expect(discs.rows[0].s).toBe('OPEN');
  });

  it('enforces 401, 403 missing permission, and idempotency key rules', async () => {
    const { id } = await makeOrder('1');
    const noAuth = await api().post(`/api/v1/transfer-orders/${id}/approve`).send({});
    expect(noAuth.status).toBe(401);

    const noPermRes = await api().post(`/api/v1/transfer-orders/${id}/approve`).set(auth(noPerm)).set('Idempotency-Key', randomUUID()).send({});
    expect(noPermRes.status).toBe(403);

    const missingKey = await api().post(`/api/v1/transfer-orders/${id}/approve`).set(auth(tokenB2)).send({});
    expect(missingKey.status).toBe(400);
    expect(missingKey.body?.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const badKey = await api().post(`/api/v1/transfer-orders/${id}/approve`).set(auth(tokenB2)).set('Idempotency-Key', 'bad key!').send({});
    expect(badKey.status).toBe(400);
  });

  it('same key same payload replays; same key different payload conflicts', async () => {
    const key = randomUUID();
    const b1 = { transferNumber: `TOK-${randomUUID().slice(0,8)}`, sourceWarehouseId: srcWh, destinationWarehouseId: dstWh };
    const r1 = await post('/api/v1/transfer-orders', tokenB, b1, key);
    expect(r1.status).toBe(201);
    const r2 = await post('/api/v1/transfer-orders', tokenB, b1, key);
    expect(r2.status).toBe(201);
    expect(r2.body.id).toBe(r1.body.id);

    const r3 = await post('/api/v1/transfer-orders', tokenB, { ...b1, transferNumber: `TOK-${randomUUID().slice(0,8)}` }, key);
    expect([409,400]).toContain(r3.status); // conflict / idempotency payload mismatch
  });

  it('concurrent dispatch is safe (single dispatch effect)', async () => {
    const { id } = await makeOrder('2');
    expect((await post(`/api/v1/transfer-orders/${id}/approve`, tokenB2, {})).status).toBe(201);
    const [d1, d2] = await Promise.all([
      post(`/api/v1/transfer-orders/${id}/dispatch`, tokenB2, {}),
      post(`/api/v1/transfer-orders/${id}/dispatch`, tokenB2, {}),
    ]);
    const statuses = [d1.status, d2.status].sort();
    // one succeeds; other may fail with conflict/invalid state or idempotency conflict, but no double-dispatch
    expect(statuses).toContain(201);
    expect(statuses.every((s) => [201, 400, 409].includes(s))).toBe(true);
    const order = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenB));
    const line = order.body.lines[0];
    const moves = await owner.query(`SELECT count(*)::int as c FROM "StockMovement" WHERE "organizationId"=$1 AND "transferGroupId"=$2`, [orgB.id, line.transferGroupId]);
    expect(moves.rows[0].c).toBe(2); // OUT+IN only
  });

  it('cross-tenant list is tenant-scoped', async () => {
    const { id } = await makeOrder('1');
    const listA = await api().get('/api/v1/transfer-orders').set(auth(tokenA));
    expect(listA.status).toBe(200);
    const ids = (listA.body.items ?? []).map((x:any)=>x.id);
    expect(ids).not.toContain(id);
  });
});
