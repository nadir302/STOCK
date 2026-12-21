/**
 * S1A slice 2: supply-chain list query DTO validation.
 */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createUser } from './helpers/db.js';
import type { Pool } from 'pg';

describe('S1A supply-chain list query validation', () => {
  let owner: Pool; let app: INestApplication; let token = '';
  const password = 'TestPassword123!';
  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner);
    const role = await createRole(owner, org.id);
    const perms = ['purchasing.read','sales.read','returns.read'];
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    token = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken;
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  const paths = ['/api/v1/suppliers','/api/v1/purchase-orders','/api/v1/goods-receipts','/api/v1/customers','/api/v1/sales-orders','/api/v1/sales-shipments','/api/v1/customer-returns','/api/v1/supplier-returns'];

  it.each(paths)('GET %s accepts valid limit/cursor params', async (path: string) => {
    const res = await request(app.getHttpServer()).get(`${path}?limit=1`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(res.body, 'nextCursor')).toBe(true);
  });

  it('rejects invalid limit (0) on supply-chain list', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/suppliers?limit=0').set('Authorization', `Bearer ${token}`).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects invalid limit (201) on supply-chain list', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/purchase-orders?limit=201').set('Authorization', `Bearer ${token}`).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects malformed cursor on supply-chain list', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/goods-receipts?cursor=not-a-uuid').set('Authorization', `Bearer ${token}`).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects unknown query parameter on supply-chain list', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/customers?limit=1&foo=bar').set('Authorization', `Bearer ${token}`).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

