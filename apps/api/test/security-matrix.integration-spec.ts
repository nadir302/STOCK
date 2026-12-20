/**
 * S2 Security matrix (integration, stockflow_test only).
 * Covers: 401 unauthenticated, 403 missing permission, cross-tenant isolation,
 * invalid identifiers/DTO validation, sensitive data exposure.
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
import { assignRole, createOrganization, createOwnerPool, createRole, createUser } from './helpers/db.js';
import type { Pool } from 'pg';

describe('S2 Security Matrix', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let tokenA = '';
  let tokenB = '';
  let tokenNoPerms = '';
  let productA = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    orgA = await createOrganization(owner);
    orgB = await createOrganization(owner);

    const roleA = await createRole(owner, orgA.id);
    const perms = ['products.read', 'products.manage', 'inventory.read', 'purchasing.read', 'sales.read', 'returns.read', 'manufacturing.read'];
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgA.id, roleA.id, p]);
    const userA = await createUser(owner, { organizationId: orgA.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgA.id, userA.id, roleA.id);

    const roleB = await createRole(owner, orgB.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgB.id, roleB.id, p]);
    const userB = await createUser(owner, { organizationId: orgB.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgB.id, userB.id, roleB.id);

    const roleEmpty = await createRole(owner, orgA.id);
    const userNoPerm = await createUser(owner, { organizationId: orgA.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgA.id, userNoPerm.id, roleEmpty.id);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    const emailA = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userA.id])).rows[0].email as string;
    const emailB = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userB.id])).rows[0].email as string;
    const emailNo = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userNoPerm.id])).rows[0].email as string;
    tokenA = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: orgA.slug, email: emailA, password }).expect(201)).body.accessToken;
    tokenB = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: orgB.slug, email: emailB, password }).expect(201)).body.accessToken;
    tokenNoPerms = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: orgA.slug, email: emailNo, password }).expect(201)).body.accessToken;

    const unit = await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${tokenA}`).set('Idempotency-Key', randomUUID()).send({ code: 'SEC', name: 'Security Unit' }).expect(201);
    const prod = await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${tokenA}`).set('Idempotency-Key', randomUUID()).send({ sku: 'SEC-1', name: 'Sec Product', productType: 'FINISHED_GOOD', baseUnitId: unit.body.id, trackLots: false, trackSerials: false }).expect(201);
    productA = prod.body.id;
  });

  afterAll(async () => { await app?.close(); await owner?.end(); });

  const protectedGets = [
    '/api/v1/products',
    '/api/v1/inventory/balances',
    '/api/v1/purchase-orders',
    '/api/v1/sales-orders',
    '/api/v1/manufacturing/boms',
  ];

  it.each(protectedGets)('401 unauthenticated GET %s', async (path: string) => {
    const res = await request(app.getHttpServer()).get(path).expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(typeof res.body.error.requestId).toBe('string');
  });

  it('403 when authenticated but missing permission', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/products')
      .set('Authorization', `Bearer ${tokenNoPerms}`)
      .expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(typeof res.body.error.requestId).toBe('string');
  });

  it('cross-tenant resource access returns 404 (no existence leak)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/products/${productA}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('cross-tenant list isolation returns only own tenant data', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/products')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    const items = Array.isArray(res.body) ? res.body : res.body.items;
    const ids = (items as Array<{ id: string }>).map((x) => x.id);
    expect(ids).not.toContain(productA);
  });

  it('invalid UUID returns 400 VALIDATION_FAILED', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/products/not-a-uuid')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('invalid DTO payload returns 400 and does not leak internals', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', randomUUID())
      .send({ code: '', name: 123 })
      .expect(400);
    expect(['VALIDATION_FAILED', 'BAD_REQUEST']).toContain(res.body.error.code);
    expect(typeof res.body.error.requestId).toBe('string');
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('sensitive fields are not exposed in auth/user-facing responses', async () => {
    const emailA = (await owner.query(`SELECT email FROM "AppUser" WHERE "organizationId"=$1 LIMIT 1`, [orgA.id])).rows[0].email as string;
    const login = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: orgA.slug, email: emailA, password }).expect(201);
    const body = JSON.stringify(login.body);
    expect(body).not.toContain('passwordHash');
    expect(body).not.toContain('password_hash');
  });
});
