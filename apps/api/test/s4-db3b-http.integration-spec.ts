/** Slice B: DB-3b workflow HTTP endpoints (adjustments/counts/discrepancies). */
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

describe('Slice B DB-3b HTTP workflows', () => {
  let owner: Pool; let app: INestApplication; const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const idem = () => ({ 'Idempotency-Key': randomUUID() });
  async function post(path: string, token: string, body: Record<string, unknown>) {
    const res = await api().post(path).set(auth(token)).set(idem()).send(body);
    return res;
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
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }
  const perms = ['products.read','products.manage','warehouses.read','warehouses.manage','inventory.read','inventory.create_movement','inventory.manage_reservations','inventory.adjust','inventory.approve_adjustment','inventory.count'];
  let org: {id:string; slug:string}; let token=''; let token2=''; let wh=''; let loc=''; let productId='';

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    org = await createOrganization(owner);
    const u1 = await makeUser(org.id, perms); const u2 = await makeUser(org.id, perms);
    token = await login(org.slug, u1.email); token2 = await login(org.slug, u2.email);
    const site = await createSite(owner, org.id);
    const warehouse = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, warehouse.id, 'DEFAULT');
    const location = await createStorageLocation(owner, { organizationId: org.id, warehouseId: warehouse.id, warehouseZoneId: zone.id });
    wh = warehouse.id; loc = location.id;
    const unit = (await post('/api/v1/units', token, { code: `UB${Date.now().toString().slice(-6)}`, name: 'U' })).body;
    const prod = (await post('/api/v1/products', token, { sku: `PB${Date.now().toString().slice(-6)}`, name: 'P', productType: 'FINISHED_GOOD', baseUnitId: unit.id, trackLots: false, trackSerials: false })).body;
    productId = prod.id;
    // seed stock
    const r = await post('/api/v1/inventory/movements/post', token, { movementType: 'RECEIPT', quantity: '10', productId, destinationWarehouseId: wh, destinationLocationId: loc, destinationState: 'ON_HAND' });
    expect(r.status).toBe(201);
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('adjustment create/submit/approve/post happy path + SoD + replay', async () => {
    const create = await post('/api/v1/inventory/adjustments', token, { productId, warehouseId: wh, locationId: loc, quantityDelta: '2', reasonCode: 'COUNT' });
    expect(create.status).toBe(201);
    const adjId = create.body.id;
    const replayKey = randomUUID();
    const submit1 = await api().post('/api/v1/inventory/adjustments/submit').set(auth(token)).set('Idempotency-Key', replayKey).send({ adjustmentId: adjId });
    expect(submit1.status).toBe(201);
    const submitReplay = await api().post('/api/v1/inventory/adjustments/submit').set(auth(token)).set('Idempotency-Key', replayKey).send({ adjustmentId: adjId });
    expect(submitReplay.status).toBe(201);
    expect(submitReplay.body.id).toBe(submit1.body.id);
    // SoD: same user cannot approve own adjustment
    const selfApprove = await post('/api/v1/inventory/adjustments/approve', token, { adjustmentId: adjId });
    expect([400,403,409]).toContain(selfApprove.status);
    const approve = await post('/api/v1/inventory/adjustments/approve', token2, { adjustmentId: adjId });
    expect(approve.status).toBe(201);
    const postRes = await post('/api/v1/inventory/adjustments/post', token2, { adjustmentId: adjId });
    expect(postRes.status).toBe(201);
  });

  it('count create/add/record/submit/approve/post on empty location (no variance)', async () => {
    // fresh empty location so expected==counted==0 is valid
    const zone = await getWarehouseZoneByCode(owner, org.id, wh, 'DEFAULT');
    const emptyLoc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh, warehouseZoneId: zone.id });
    const count = await post('/api/v1/inventory/counts', token, { warehouseId: wh });
    expect(count.status).toBe(201);
    const countId = count.body.id;
    const line = await post('/api/v1/inventory/counts/lines', token, { countId, productId, locationId: emptyLoc.id, expectedQuantity: '0' });
    expect(line.status).toBe(201);
    const rec = await post('/api/v1/inventory/counts/lines/record', token, { countLineId: line.body.id, countedQuantity: '0' });
    expect(rec.status).toBe(201);
    const sub = await post('/api/v1/inventory/counts/submit', token, { countId });
    expect(sub.status).toBe(201);
    const appr = await post('/api/v1/inventory/counts/approve', token2, { countId });
    expect(appr.status).toBe(201);
    const posted = await post('/api/v1/inventory/counts/post', token2, { countId });
    expect(posted.status).toBe(201);
  });

  it('transfer discrepancy create/approve/resolve and cancel path + validation', async () => {
    // create residue
    const group = randomUUID();
    const out = await post('/api/v1/inventory/movements/post', token, { movementType: 'TRANSFER_OUT', quantity: '1', productId, sourceWarehouseId: wh, sourceLocationId: loc, sourceState: 'ON_HAND', transferGroupId: group });
    expect(out.status).toBe(201);
    const disc = await post('/api/v1/inventory/transfer-discrepancies', token, { transferGroupId: group, productId, quantity: '1' });
    expect(disc.status).toBe(201);
    const appr = await post('/api/v1/inventory/transfer-discrepancies/approve', token2, { discrepancyId: disc.body.id });
    expect(appr.status).toBe(201);
    const resolve = await post('/api/v1/inventory/transfer-discrepancies/resolve', token2, { discrepancyId: disc.body.id, resolutionKind: 'WRITE_OFF', quantity: '1', note: 'damaged in transit' });
    expect(resolve.status).toBe(201);

    // cancel path: discrepancy OPEN but residue cleared by completing transfer-in
    const group2 = randomUUID();
    await post('/api/v1/inventory/movements/post', token, { movementType: 'TRANSFER_OUT', quantity: '1', productId, sourceWarehouseId: wh, sourceLocationId: loc, sourceState: 'ON_HAND', transferGroupId: group2 });
    const disc2 = await post('/api/v1/inventory/transfer-discrepancies', token, { transferGroupId: group2, productId, quantity: '1' });
    expect(disc2.status).toBe(201);
    // complete the transfer so residue becomes 0
    const tin = await post('/api/v1/inventory/movements/post', token, { movementType: 'TRANSFER_IN', quantity: '1', productId, destinationWarehouseId: wh, destinationLocationId: loc, destinationState: 'ON_HAND', transferGroupId: group2 });
    expect(tin.status).toBe(201);
    const cancel = await post('/api/v1/inventory/transfer-discrepancies/cancel', token2, { discrepancyId: disc2.body.id });
    expect(cancel.status).toBe(201);

    // validation: missing idempotency key
    const noKey = await api().post('/api/v1/inventory/adjustments').set(auth(token)).send({ productId, warehouseId: wh, locationId: loc, quantityDelta: '1', reasonCode: 'COUNT' });
    expect(noKey.status).toBe(400);
  });
});
