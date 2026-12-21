/**
 * S1A slice 3: inventory write DTO validation.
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

describe('S1A inventory write DTO validation', () => {
  let owner: Pool; let app: INestApplication; let token = ''; let tokenB = '';
  const password = 'TestPassword123!';
  let orgId = ''; let whId = ''; let locId = ''; let productId = '';
  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner); orgId = org.id;
    const orgB = await createOrganization(owner);
    const role = await createRole(owner, org.id);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement','inventory.manage_reservations'];
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const roleB = await createRole(owner, orgB.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgB.id, roleB.id, p]);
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
    const unit = (await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'IU', name: 'Inv Unit' }).expect(201)).body;
    const product = (await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'INV-SKU', name: 'Inv Prod', productType: 'RAW_MATERIAL', baseUnitId: unit.id, trackLots: false, trackSerials: false }).expect(201)).body;
    productId = product.id;
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  const post = (path: string, body: Record<string, unknown>, t = token, key = randomUUID()) =>
    request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${t}`).set('Idempotency-Key', key).send(body);

  it('POST /inventory/movements/post valid payload succeeds and updates balance', async () => {
    const res = await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '5.000000', productId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND' }).expect(201);
    expect(res.body.id).toBeTruthy();
    const bal = await owner.query(`SELECT "onHandQuantity"::text AS q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2`, [orgId, productId]);
    expect(Number(bal.rows[0].q)).toBe(5);
  });

  it('POST /inventory/movements/post rejects missing required field', async () => {
    const res = await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '1' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/movements/post rejects invalid UUID', async () => {
    const res = await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '1', productId: 'not-uuid', destinationWarehouseId: whId, destinationLocationId: locId }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/movements/post rejects invalid enum', async () => {
    const res = await post('/api/v1/inventory/movements/post', { movementType: 'BAD', quantity: '1', productId, destinationWarehouseId: whId, destinationLocationId: locId }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/movements/post rejects invalid/zero/negative quantity', async () => {
    for (const q of ['abc', '0', '0.000000', '-1', '1e3', '1.2345678']) {
      const res = await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: q, productId, destinationWarehouseId: whId, destinationLocationId: locId });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('POST /inventory/movements/post rejects unexpected property', async () => {
    const res = await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '1', productId, destinationWarehouseId: whId, destinationLocationId: locId, extra: true }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/movements/post idempotency unchanged (same key+payload => same result)', async () => {
    const key = randomUUID();
    const body = { movementType: 'RECEIPT', quantity: '1', productId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND' };
    const r1 = await post('/api/v1/inventory/movements/post', body, token, key).expect(201);
    const r2 = await post('/api/v1/inventory/movements/post', body, token, key).expect(201);
    expect(r1.body.id).toBe(r2.body.id);
  });

  it('POST /inventory/reservations valid payload succeeds', async () => {
    const res = await post('/api/v1/inventory/reservations', { productId, warehouseId: whId, locationId: locId, quantity: '1.000000' }).expect(201);
    expect(res.body.id).toBeTruthy();
  });

  it('POST /inventory/reservations rejects missing required field', async () => {
    const res = await post('/api/v1/inventory/reservations', { productId, warehouseId: whId, quantity: '1' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/reservations rejects invalid quantity and unexpected property', async () => {
    const badQ = await post('/api/v1/inventory/reservations', { productId, warehouseId: whId, locationId: locId, quantity: '-1' }).expect(400);
    expect(badQ.body.error.code).toBe('VALIDATION_FAILED');
    const badProp = await post('/api/v1/inventory/reservations', { productId, warehouseId: whId, locationId: locId, quantity: '1', nope: 1 }).expect(400);
    expect(badProp.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/reservations/consume valid payload succeeds', async () => {
    // seed stock then reserve then consume
    await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '2', productId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND' }).expect(201);
    const resv = await post('/api/v1/inventory/reservations', { productId, warehouseId: whId, locationId: locId, quantity: '1' }).expect(201);
    const consumed = await post('/api/v1/inventory/reservations/consume', { reservationId: resv.body.id, quantity: '1' }).expect(201);
    expect(consumed.body.id).toBeTruthy();
  });

  it('POST /inventory/reservations/consume rejects invalid uuid/quantity/unexpected prop', async () => {
    const bad = await post('/api/v1/inventory/reservations/consume', { reservationId: 'bad', quantity: '1' }).expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    const badQ = await post('/api/v1/inventory/reservations/consume', { reservationId: randomUUID(), quantity: '0' }).expect(400);
    expect(badQ.body.error.code).toBe('VALIDATION_FAILED');
    const badProp = await post('/api/v1/inventory/reservations/consume', { reservationId: randomUUID(), quantity: '1', extra: 'x' }).expect(400);
    expect(badProp.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /inventory/reservations/release valid payload succeeds and rejects bad input', async () => {
    await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '1', productId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND' }).expect(201);
    const resv = await post('/api/v1/inventory/reservations', { productId, warehouseId: whId, locationId: locId, quantity: '1' }).expect(201);
    const bad = await post('/api/v1/inventory/reservations/release', { reservationId: 'nope' }).expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    const badProp = await post('/api/v1/inventory/reservations/release', { reservationId: resv.body.id, extra: true }).expect(400);
    expect(badProp.body.error.code).toBe('VALIDATION_FAILED');
    const ok = await post('/api/v1/inventory/reservations/release', { reservationId: resv.body.id }).expect(201);
    expect(ok.body.id).toBeTruthy();
  });

  it('tenant isolation unchanged (cross-tenant cannot post movement to other tenant product)', async () => {
    const res = await post('/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '1', productId, destinationWarehouseId: whId, destinationLocationId: locId, destinationState: 'ON_HAND' }, tokenB);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(500);
  });
});
