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

describe('Scan resolve endpoint (integration)', () => {
  let owner: Pool; let app: INestApplication;
  const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }
  let tokenA=''; let tokenB=''; let tokenNoPerm=''; let fxA: any; let fxB: any;

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
    fxA = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'products.read', 'warehouses.read'] });
    fxB = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'products.read', 'warehouses.read'] });
    const noPerm = await createActor(owner, fxA.org.id, ['reports.read']);
    for (const id of [fxA.actor.id, fxB.actor.id, noPerm.id]) {
      await owner.query(`UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id"=$2`, [await hashPassword(password), id]);
    }
    tokenA = await login(fxA.org.slug, fxA.actor.email);
    tokenB = await login(fxB.org.slug, fxB.actor.email);
    tokenNoPerm = await login(fxA.org.slug, noPerm.email);
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('requires auth and entity permission', async () => {
    expect((await api().post('/api/v1/scan/resolve').send({ payload: 'stockflow://scan/v1/product/00000000-0000-1000-8000-000000000000' })).status).toBe(401);
    const res = await api().post('/api/v1/scan/resolve').set(auth(tokenNoPerm)).send({ payload: `stockflow://scan/v1/product/${fxA.product.id}` });
    expect(res.status).toBe(403);
  });

  it('resolves valid payload and manual code; rejects invalid/unknown/cross-tenant safely', async () => {
    const before = (await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1`, [fxA.org.id])).rows[0].c;

    const ok = await api().post('/api/v1/scan/resolve').set(auth(tokenA)).send({ payload: `stockflow://scan/v1/product/${fxA.product.id}` });
    expect(ok.status).toBe(201);
    expect(ok.body.entityType).toBe('product');
    expect(ok.body.entityId).toBe(fxA.product.id);
    expect(ok.body.entity.sku).toBe(fxA.product.sku);
    expect(Array.isArray(ok.body.actions)).toBe(true);

    const manual = await api().post('/api/v1/scan/resolve').set(auth(tokenA)).send({ manual: { entityType: 'warehouse', code: fxA.warehouse.code } });
    expect(manual.status).toBe(201);
    expect(manual.body.entityType).toBe('warehouse');
    expect(manual.body.entityId).toBe(fxA.warehouse.id);

    const bad = await api().post('/api/v1/scan/resolve').set(auth(tokenA)).send({ payload: 'https://evil.example/not-stockflow' });
    expect(bad.status).toBe(400);

    const unknown = await api().post('/api/v1/scan/resolve').set(auth(tokenA)).send({ payload: 'stockflow://scan/v1/product/00000000-0000-1000-8000-000000000000' });
    expect(unknown.status).toBe(404);

    // cross-tenant: must not leak existence
    const cross = await api().post('/api/v1/scan/resolve').set(auth(tokenA)).send({ payload: `stockflow://scan/v1/product/${fxB.product.id}` });
    expect(cross.status).toBe(404);

    const after = (await owner.query(`SELECT COUNT(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1`, [fxA.org.id])).rows[0].c;
    expect(after).toBe(before);
  });
});
