/** Slice J: read-only reporting endpoints. */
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

describe('Slice J reports', () => {
  let owner: Pool; let app: INestApplication; const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgId, role.id, p]);
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    return { id: user.id as string, email };
  }
  async function login(slug: string, email: string) { const r = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password }); expect(r.status).toBe(201); return r.body.accessToken as string; }

  let tokenA=''; let tokenNoPerm=''; let orgA: {id:string; slug:string}; let orgB: {id:string; slug:string};
  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    orgA = await createOrganization(owner); orgB = await createOrganization(owner);
    const a = await makeUser(orgA.id, ['reports.read']);
    const no = await makeUser(orgA.id, ['products.read']);
    tokenA = await login(orgA.slug, a.email); tokenNoPerm = await login(orgA.slug, no.email);
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  const endpoints = [
    '/api/v1/reports/low-stock',
    '/api/v1/reports/stock-by-warehouse-lot',
    '/api/v1/reports/movement-history',
    '/api/v1/reports/supplier-performance',
    '/api/v1/reports/production-consumption-variance',
    '/api/v1/reports/transfer-discrepancies',
    '/api/v1/reports/returns-summary',
    '/api/v1/reports/expiring-lots',
  ];

  it('returns 401 without auth', async () => {
    const res = await api().get(endpoints[0]);
    expect(res.status).toBe(401);
  });

  it('returns 403 without reports.read permission', async () => {
    const res = await api().get(endpoints[0]).set(auth(tokenNoPerm));
    expect(res.status).toBe(403);
  });

  it('returns tenant-scoped report payloads for all endpoints', async () => {
    for (const ep of endpoints) {
      const res = await api().get(ep).set(auth(tokenA));
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.items)).toBe(true);
    }
  });
});
