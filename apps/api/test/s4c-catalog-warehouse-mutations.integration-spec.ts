/** Slice C: catalog/warehouse mutations + pagination + guards. */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createStorageLocation, createUser, createWarehouse, createWarehouseZone, getWarehouseZoneByCode } from './helpers/db.js';
import type { Pool } from 'pg';

describe('Slice C catalog/warehouse mutations', () => {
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
  let tokenA=''; let tokenB=''; let orgA: {id:string; slug:string}; let orgB: {id:string; slug:string};
  let unitId=''; let catId=''; let productId=''; let warehouseId=''; let locationId=''; let zoneId='';

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); await configureApp(app); await app.init();
    orgA = await createOrganization(owner); orgB = await createOrganization(owner);
    const a = await makeUser(orgA.id, perms); const b = await makeUser(orgB.id, perms);
    tokenA = await login(orgA.slug, a.email); tokenB = await login(orgB.slug, b.email);
    const site = await createSite(owner, orgB.id);
    const wh = await createWarehouse(owner, { organizationId: orgB.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, orgB.id, wh.id, 'DEFAULT');
    warehouseId = wh.id; zoneId = zone.id;
    const unit = (await post('/api/v1/units', tokenB, { code: `UC${Date.now().toString().slice(-6)}`, name: 'Unit' })).body; unitId = unit.id;
    const cat = (await post('/api/v1/categories', tokenB, { code: `CC${Date.now().toString().slice(-6)}`, name: 'Cat' })).body; catId = cat.id;
    const prod = (await post('/api/v1/products', tokenB, { sku: `SC${Date.now().toString().slice(-6)}`, name: 'Prod', productType: 'FINISHED_GOOD', baseUnitId: unitId, trackLots: false, trackSerials: false })).body; productId = prod.id;
    const loc = (await post('/api/v1/locations', tokenB, { warehouseId, warehouseZoneId: zoneId, code: `LC${Date.now().toString().slice(-6)}`, name: 'Loc', locationType: 'STORAGE', status: 'ACTIVE' })).body; locationId = loc.id;
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('updates product and enforces SKU immutability + tracking lock after stock exists', async () => {
    const upd = await post(`/api/v1/products/${productId}/update`, tokenB, { name: 'Prod Updated' });
    expect(upd.status).toBe(201);
    expect(upd.body.name).toBe('Prod Updated');

    const sku = await post(`/api/v1/products/${productId}/update`, tokenB, { sku: 'CHANGED-SKU' });
    expect(sku.status).toBe(409);

    const rec = await post('/api/v1/inventory/movements/post', tokenB, { movementType: 'RECEIPT', quantity: '1', productId, destinationWarehouseId: warehouseId, destinationLocationId: locationId, destinationState: 'ON_HAND' });
    expect(rec.status).toBe(201);
    const lock = await post(`/api/v1/products/${productId}/update`, tokenB, { trackLots: true });
    expect(lock.status).toBe(409);
  });

  it('archive endpoints are explicit and invalid transition returns 409', async () => {
    const a1 = await post(`/api/v1/products/${productId}/archive`, tokenB, {});
    expect(a1.status).toBe(201);
    expect(a1.body.status).toBe('INACTIVE');
    const a2 = await post(`/api/v1/products/${productId}/archive`, tokenB, {});
    expect(a2.status).toBe(409);
  });

  it('list supports search/filter and stable cursor pagination without breaking default array response', async () => {
    const list = await api().get('/api/v1/products').set(auth(tokenB));
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body)).toBe(true);

    const paged = await api().get('/api/v1/products?limit=1').set(auth(tokenB));
    expect(paged.status).toBe(200);
    expect(Array.isArray(paged.body.items)).toBe(true);
    expect(paged.body.items.length).toBe(1);
    expect(typeof paged.body.nextCursor === 'string' || paged.body.nextCursor === null).toBe(true);

    const q = await api().get('/api/v1/products?q=Prod').set(auth(tokenB));
    expect(q.status).toBe(200);
    expect(Array.isArray(q.body)).toBe(true);
  });

  it('tenant isolation: cross-tenant update/archive returns 404', async () => {
    const cross = await post(`/api/v1/products/${productId}/update`, tokenA, { name: 'X' });
    expect(cross.status).toBe(404);
    const crossA = await post(`/api/v1/products/${productId}/archive`, tokenA, {});
    expect(crossA.status).toBe(404);
  });

  it('lists locations and zones without warehouseId (scoped) and enforces tenant isolation', async () => {
    const suffix = Date.now().toString().slice(-6);
    const siteA = await createSite(owner, orgA.id, { code: `SA${suffix}` });
    const siteB = await createSite(owner, orgB.id, { code: `SB${suffix}` });
    const whA = await createWarehouse(owner, { organizationId: orgA.id, siteId: siteA.id, code: `WHA${suffix}` });
    const whB = await createWarehouse(owner, { organizationId: orgB.id, siteId: siteB.id, code: `WHB${suffix}` });
    const zoneA = await createWarehouseZone(owner, { organizationId: orgA.id, warehouseId: whA.id, code: `ZA${suffix}` });
    const zoneB = await createWarehouseZone(owner, { organizationId: orgB.id, warehouseId: whB.id, code: `ZB${suffix}` });
    const locA = await createStorageLocation(owner, { organizationId: orgA.id, warehouseId: whA.id, warehouseZoneId: zoneA.id, code: `LA${suffix}`, name: 'Loc A', locationType: 'STORAGE', status: 'ACTIVE' });
    const locB = await createStorageLocation(owner, { organizationId: orgB.id, warehouseId: whB.id, warehouseZoneId: zoneB.id, code: `LB${suffix}`, name: 'Loc B', locationType: 'STORAGE', status: 'ACTIVE' });

    const zonesNoFilterA = await api().get('/api/v1/warehouse-zones').set(auth(tokenA));
    expect(zonesNoFilterA.status).toBe(200);
    const zoneIdsA = (Array.isArray(zonesNoFilterA.body) ? zonesNoFilterA.body : zonesNoFilterA.body.items).map((z: any) => z.id);
    expect(zoneIdsA).toContain(zoneA.id);
    expect(zoneIdsA).not.toContain(zoneB.id);

    const locsNoFilterA = await api().get('/api/v1/locations').set(auth(tokenA));
    expect(locsNoFilterA.status).toBe(200);
    const locIdsA = (Array.isArray(locsNoFilterA.body) ? locsNoFilterA.body : locsNoFilterA.body.items).map((l: any) => l.id);
    expect(locIdsA).toContain(locA.id);
    expect(locIdsA).not.toContain(locB.id);

    const locsNoFilterB = await api().get('/api/v1/locations').set(auth(tokenB));
    expect(locsNoFilterB.status).toBe(200);
    const locIdsB = (Array.isArray(locsNoFilterB.body) ? locsNoFilterB.body : locsNoFilterB.body.items).map((l: any) => l.id);
    expect(locIdsB).toContain(locB.id);
    expect(locIdsB).not.toContain(locA.id);

    const zonesNoFilterB = await api().get('/api/v1/warehouse-zones').set(auth(tokenB));
    expect(zonesNoFilterB.status).toBe(200);
    const zoneIdsB = (Array.isArray(zonesNoFilterB.body) ? zonesNoFilterB.body : zonesNoFilterB.body.items).map((z: any) => z.id);
    expect(zoneIdsB).toContain(zoneB.id);
    expect(zoneIdsB).not.toContain(zoneA.id);
  });

  it('warehouse/zone/location CRUD + archive + 409', async () => {
    const z = await post('/api/v1/warehouse-zones', tokenB, { warehouseId, code: `ZC${Date.now().toString().slice(-6)}`, name: 'Zone C' });
    expect(z.status).toBe(201);
    const zu = await post(`/api/v1/warehouse-zones/${z.body.id}/update`, tokenB, { name: 'Zone C2' });
    expect(zu.status).toBe(201);

    const wu = await post(`/api/v1/warehouses/${warehouseId}/update`, tokenB, { name: 'WH Updated' });
    expect(wu.status).toBe(201);
    const lu = await post(`/api/v1/locations/${locationId}/update`, tokenB, { name: 'Loc Updated' });
    expect(lu.status).toBe(201);

    const la = await post(`/api/v1/locations/${locationId}/archive`, tokenB, {});
    expect(la.status).toBe(201);
    const la2 = await post(`/api/v1/locations/${locationId}/archive`, tokenB, {});
    expect(la2.status).toBe(409);
  });
});
