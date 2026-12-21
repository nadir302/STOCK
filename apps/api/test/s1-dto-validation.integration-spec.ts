/**
 * S1A DTO validation slice: catalog + warehouse create endpoints.
 * Verifies whitelist/required/type validation while preserving valid payloads.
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
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createUser } from './helpers/db.js';
import type { Pool } from 'pg';

describe('S1A DTO validation (catalog/warehouse)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let token = '';
  let orgId = '';
  let siteId = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner);
    orgId = org.id;
    const role = await createRole(owner, org.id);
    const perms = ['products.read','products.manage','warehouses.read','warehouses.manage'];
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const site = await createSite(owner, org.id);
    siteId = site.id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    token = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken;
  });

  afterAll(async () => { await app?.close(); await owner?.end(); });

  const post = (path: string, body: Record<string, unknown>) =>
    request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send(body);

  it('POST /units: valid payload succeeds', async () => {
    const res = await post('/api/v1/units', { code: 'U1', name: 'Unit 1' }).expect(201);
    expect(res.body.id).toBeTruthy();
  });

  it('POST /units: missing required field returns 400', async () => {
    const res = await post('/api/v1/units', { code: 'U2' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /units: invalid type returns 400', async () => {
    const res = await post('/api/v1/units', { code: 123, name: 'Bad' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /units: unexpected property returns 400', async () => {
    const res = await post('/api/v1/units', { code: 'U3', name: 'Unit 3', extra: 'nope' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /categories: valid payload with optional parentCategoryId null succeeds', async () => {
    const res = await post('/api/v1/categories', { code: 'C1', name: 'Cat 1', parentCategoryId: null }).expect(201);
    expect(res.body.id).toBeTruthy();
  });

  it('POST /categories: unexpected property returns 400', async () => {
    const res = await post('/api/v1/categories', { code: 'C2', name: 'Cat 2', hacker: true }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /products: valid payload succeeds (optional fields accepted)', async () => {
    const unit = await post('/api/v1/units', { code: 'UP', name: 'Unit P' }).expect(201);
    const res = await post('/api/v1/products', {
      sku: 'SKU-DTO-1',
      name: 'Product DTO 1',
      description: 'desc',
      productType: 'FINISHED_GOOD',
      baseUnitId: unit.body.id,
      trackLots: false,
      trackSerials: false,
      status: 'ACTIVE',
    }).expect(201);
    expect(res.body.id).toBeTruthy();
  });

  it('POST /products: missing required baseUnitId returns 400', async () => {
    const res = await post('/api/v1/products', { sku: 'SKU-DTO-2', name: 'Missing unit' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /products: unexpected property returns 400', async () => {
    const unit = await post('/api/v1/units', { code: 'UP2', name: 'Unit P2' }).expect(201);
    const res = await post('/api/v1/products', {
      sku: 'SKU-DTO-3', name: 'Bad', baseUnitId: unit.body.id, isAdmin: true,
    }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /warehouses: valid payload succeeds', async () => {
    const res = await post('/api/v1/warehouses', { siteId, code: 'WH1', name: 'Warehouse 1', status: 'ACTIVE' }).expect(201);
    expect(res.body.id).toBeTruthy();
  });

  it('POST /warehouses: invalid uuid returns 400', async () => {
    const res = await post('/api/v1/warehouses', { siteId: 'not-a-uuid', code: 'WH2', name: 'Warehouse 2' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /warehouses: unexpected property returns 400', async () => {
    const res = await post('/api/v1/warehouses', { siteId, code: 'WH3', name: 'Warehouse 3', foo: 'bar' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /locations: valid payload succeeds', async () => {
    const wh = await post('/api/v1/warehouses', { siteId, code: 'WHL', name: 'Warehouse L' }).expect(201);
    const zone = (await owner.query(`SELECT id FROM "WarehouseZone" WHERE "warehouseId"=$1 AND code='DEFAULT' LIMIT 1`, [wh.body.id])).rows[0];
    const res = await post('/api/v1/locations', {
      warehouseId: wh.body.id,
      warehouseZoneId: zone.id,
      parentLocationId: null,
      code: 'LOC-1',
      name: 'Location 1',
      locationType: 'STORAGE',
      status: 'ACTIVE',
    }).expect(201);
    expect(res.body.id).toBeTruthy();
  });

  it('POST /locations: missing required field returns 400', async () => {
    const res = await post('/api/v1/locations', { code: 'LOC-2', name: 'Missing ids' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /locations: unexpected property returns 400', async () => {
    const wh = await post('/api/v1/warehouses', { siteId, code: 'WHL2', name: 'Warehouse L2' }).expect(201);
    const zone = (await owner.query(`SELECT id FROM "WarehouseZone" WHERE "warehouseId"=$1 AND code='DEFAULT' LIMIT 1`, [wh.body.id])).rows[0];
    const res = await post('/api/v1/locations', {
      warehouseId: wh.body.id,
      warehouseZoneId: zone.id,
      code: 'LOC-3',
      name: 'Location 3',
      unexpected: 'x',
    }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});
