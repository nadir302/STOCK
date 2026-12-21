/** Slice F: TransferOrder workflow. */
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

describe('Slice F transfer orders', () => {
  let owner: Pool; let app: INestApplication; const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const idem = () => ({ 'Idempotency-Key': randomUUID() });
  async function post(path: string, token: string, body: Record<string, unknown>) { return api().post(path).set(auth(token)).set(idem()).send(body); }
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
  let tokenA=''; let tokenB=''; let tokenB2=''; let orgA: any; let orgB: any;
  let productId=''; let srcWh=''; let srcLoc=''; let dstWh=''; let dstLoc='';

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    orgA = await createOrganization(owner); orgB = await createOrganization(owner);
    const a = await makeUser(orgA.id, perms);
    const b = await makeUser(orgB.id, perms);
    const b2 = await makeUser(orgB.id, perms); // different actor for SoD
    tokenA = await login(orgA.slug, a.email); tokenB = await login(orgB.slug, b.email); tokenB2 = await login(orgB.slug, b2.email);
    const site = await createSite(owner, orgB.id);
    const w1 = await createWarehouse(owner, { organizationId: orgB.id, siteId: site.id });
    const z1 = await getWarehouseZoneByCode(owner, orgB.id, w1.id, 'DEFAULT');
    const l1 = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: w1.id, warehouseZoneId: z1.id });
    const w2 = await createWarehouse(owner, { organizationId: orgB.id, siteId: site.id });
    const z2 = await getWarehouseZoneByCode(owner, orgB.id, w2.id, 'DEFAULT');
    const l2 = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: w2.id, warehouseZoneId: z2.id });
    srcWh=w1.id; srcLoc=l1.id; dstWh=w2.id; dstLoc=l2.id;
    const unit = (await post('/api/v1/units', tokenB, { code: `TFU${Date.now().toString().slice(-6)}`, name: 'U' })).body;
    const prod = (await post('/api/v1/products', tokenB, { sku: `TFP${Date.now().toString().slice(-6)}`, name: 'P', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false })).body;
    productId = prod.id;
    // seed stock in source
    const rec = await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'RECEIPT', quantity: '10', productId, destinationWarehouseId: srcWh, destinationLocationId: srcLoc, destinationState: 'ON_HAND' });
    expect(rec.status).toBe(201);
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('creates, approves, dispatches atomically, partially receives, and blocks over-receipt', async () => {
    const create = await post('/api/v1/transfer-orders', tokenB, { transferNumber: `TO-${Date.now()}`, sourceWarehouseId: srcWh, destinationWarehouseId: dstWh });
    expect(create.status).toBe(201);
    const id = create.body.id as string;

    const add = await post(`/api/v1/transfer-orders/${id}/lines`, tokenB, { lineNo: 1, productId, sourceLocationId: srcLoc, destinationLocationId: dstLoc, quantity: '5' });
    expect(add.status).toBe(201);
    const lineId = add.body.id as string;

    // SoD: creator cannot approve
    const selfApprove = await post(`/api/v1/transfer-orders/${id}/approve`, tokenB, {});
    expect([403,409]).toContain(selfApprove.status);

    const approve = await post(`/api/v1/transfer-orders/${id}/approve`, tokenB2, {});
    expect(approve.status).toBe(201);

    // dispatch (atomic) by different actor than creator? creator created; dispatcher must not be creator per our rule
    const dispatch = await post(`/api/v1/transfer-orders/${id}/dispatch`, tokenB2, {});
    expect(dispatch.status).toBe(201);

    const afterDispatch = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenB));
    expect(afterDispatch.status).toBe(200);
    expect(afterDispatch.body.status).toBe('IN_TRANSIT');
    expect(afterDispatch.body.lines[0].shippedQuantity).toBe('5.000000');
    expect(afterDispatch.body.lines[0].transferGroupId).toBeTruthy();
    expect(afterDispatch.body.lines[0].dispatchMovementId).toBeTruthy();

    // partial receipt
    const recv1 = await post(`/api/v1/transfer-orders/${id}/receive`, tokenB, { lineId, receivedQuantity: '3' });
    expect(recv1.status).toBe(201);
    const mid = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenB));
    expect(mid.body.status).toBe('PARTIALLY_RECEIVED');

    // over-receipt blocked
    const over = await post(`/api/v1/transfer-orders/${id}/receive`, tokenB, { lineId, receivedQuantity: '3' });
    expect(over.status).toBe(409);

    // receive remainder
    const recv2 = await post(`/api/v1/transfer-orders/${id}/receive`, tokenB, { lineId, receivedQuantity: '2' });
    expect(recv2.status).toBe(201);
    const done = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenB));
    expect(done.body.status).toBe('RECEIVED');
  });

  it('enforces cancellation before dispatch and idempotency replay', async () => {
    const create = await post('/api/v1/transfer-orders', tokenB, { transferNumber: `TOC-${Date.now()}`, sourceWarehouseId: srcWh, destinationWarehouseId: dstWh });
    const id = create.body.id as string;
    const idemKey = randomUUID();
    const c1 = await api().post(`/api/v1/transfer-orders/${id}/cancel`).set(auth(tokenB)).set('Idempotency-Key', idemKey).send({ reason: 'no longer needed' });
    expect(c1.status).toBe(201);
    const c2 = await api().post(`/api/v1/transfer-orders/${id}/cancel`).set(auth(tokenB)).set('Idempotency-Key', idemKey).send({ reason: 'no longer needed' });
    expect(c2.status).toBe(201);
    expect(c2.body.id).toBe(c1.body.id);
    // cannot cancel again (state) with new key
    const c3 = await post(`/api/v1/transfer-orders/${id}/cancel`, tokenB, { reason: 'again' });
    expect(c3.status).toBe(409);
  });

  it('enforces tenant isolation (404) and missing auth (401)', async () => {
    const create = await post('/api/v1/transfer-orders', tokenB, { transferNumber: `TOT-${Date.now()}`, sourceWarehouseId: srcWh, destinationWarehouseId: dstWh });
    const id = create.body.id as string;
    const cross = await api().get(`/api/v1/transfer-orders/${id}`).set(auth(tokenA));
    expect(cross.status).toBe(404);
    const noAuth = await api().get(`/api/v1/transfer-orders/${id}`);
    expect(noAuth.status).toBe(401);
  });
});
