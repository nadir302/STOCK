/**
 * Contract tests (S1): error envelope, requestId, 404 uniformity, idempotency key validation,
 * pagination bounds. Runs against disposable local stockflow_test only.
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
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createRole,
  createUser,
} from './helpers/db.js';
import type { Pool } from 'pg';

describe('Contract API (S1)', () => {
  let owner: Pool;
  let app: INestApplication;

  const password = 'TestPassword123!';
  let org: { id: string; slug: string };
  let org2: { id: string; slug: string };
  let token = '';
  let token2 = '';
  let userId = '';
  let productId = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    org = await createOrganization(owner);
    org2 = await createOrganization(owner);

    const role = await createRole(owner, org.id);
    const perms = ['products.read','products.manage','warehouses.read','warehouses.manage','inventory.read'];
    for (const p of perms) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    }
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    userId = user.id;
    await assignRole(owner, org.id, user.id, role.id);

    const role2 = await createRole(owner, org2.id);
    for (const p of perms) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org2.id, role2.id, p]);
    }
    const user2 = await createUser(owner, { organizationId: org2.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org2.id, user2.id, role2.id);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userId])).rows[0].email;
    const login = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201);
    token = login.body.accessToken;

    const email2 = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user2.id])).rows[0].email;
    const login2 = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org2.slug, email: email2, password }).expect(201);
    token2 = login2.body.accessToken;

    // seed a product in org1 for 404/cross-tenant checks
    const unit = await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'KG', name: 'Kilogram' }).expect(201);
    const product = await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'SKU-C1', name: 'Contract Product', productType: 'FINISHED_GOOD', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    productId = product.body.id;
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('returns 401 with standard error envelope when unauthenticated', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/products').expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(typeof res.body.error.message).toBe('string');
    expect(typeof res.body.error.requestId).toBe('string');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('ignores client X-Request-Id and returns server-generated requestId', async () => {
    const clientId = 'client-supplied-id-123';
    const res = await request(app.getHttpServer())
      .get('/api/v1/products')
      .set('X-Request-Id', clientId)
      .expect(401);
    expect(res.body.error.requestId).toBeTruthy();
    expect(res.body.error.requestId).not.toBe(clientId);
    expect(res.headers['x-request-id']).toBe(res.body.error.requestId);
  });

  it('returns uniform 404 envelope for missing resource', async () => {
    const missing = randomUUID();
    const res = await request(app.getHttpServer())
      .get(`/api/v1/products/${missing}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    expect(res.body).toEqual({
      error: {
        code: 'RESOURCE_NOT_FOUND',
        message: 'Resource not found',
        requestId: res.body.error.requestId,
      },
    });
    expect(typeof res.body.error.requestId).toBe('string');
  });

  it('returns uniform 404 for cross-tenant resource access (no existence leak)', async () => {
    // token2 belongs to org2; productId belongs to org1
    const res = await request(app.getHttpServer())
      .get(`/api/v1/products/${productId}`)
      .set('Authorization', `Bearer ${token2}`)
      .expect(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
    expect(res.body.error.message).toBe('Resource not found');
  });

  it('requires Idempotency-Key on domain POST and rejects invalid key', async () => {
    const missing = await request(app.getHttpServer())
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'NOIDEM', name: 'No Idem' })
      .expect(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const invalid = await request(app.getHttpServer())
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'bad key with spaces')
      .send({ code: 'BADIDEM', name: 'Bad Idem' })
      .expect(400);
    expect(invalid.body.error.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  it('rejects same Idempotency-Key with different payload', async () => {
    const key = randomUUID();
    await request(app.getHttpServer())
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({ code: 'IDEMP1', name: 'First' })
      .expect(201);

    const res = await request(app.getHttpServer())
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({ code: 'IDEMP2', name: 'Different payload' })
      .expect(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    expect(typeof res.body.error.requestId).toBe('string');
  });

  it('enforces pagination bounds and cursor validation', async () => {
    const badLimit = await request(app.getHttpServer())
      .get('/api/v1/inventory/balances?limit=0')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(badLimit.body.error.code).toBe('VALIDATION_FAILED');

    const badLimit2 = await request(app.getHttpServer())
      .get('/api/v1/inventory/balances?limit=201')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(badLimit2.body.error.code).toBe('VALIDATION_FAILED');

    const badCursor = await request(app.getHttpServer())
      .get('/api/v1/inventory/balances?cursor=not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(badCursor.body.error.code).toBe('VALIDATION_FAILED');

    const ok = await request(app.getHttpServer())
      .get('/api/v1/inventory/balances?limit=1')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(Array.isArray(ok.body.items)).toBe(true);
    expect(ok.body.items.length).toBeLessThanOrEqual(1);
    expect(Object.prototype.hasOwnProperty.call(ok.body, 'nextCursor')).toBe(true);
  });

  it('returns standard envelope for unknown route (404)', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/does-not-exist')
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    expect(typeof res.body.error?.code).toBe('string');
    expect(typeof res.body.error?.requestId).toBe('string');
    expect(res.headers['x-request-id']).toBe(res.body.error.requestId);
  });
});
