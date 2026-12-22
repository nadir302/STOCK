// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createRole,
  createSite,
  createStorageLocation,
  createUser,
  createWarehouse,
  getWarehouseZoneByCode,
} from './helpers/db.js';
import type { Pool } from 'pg';

describe('Backend API (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  let prisma: PrismaService;

  const password = 'TestPassword123!';
  let org: { id: string; slug: string };
  let token = '';
  let userId = '';
  let warehouseId = '';
  let locationId = '';
  let unitId = '';
  let productId = '';
  let componentProductId = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    org = await createOrganization(owner);
    const role = await createRole(owner, org.id);
    const permissions = [
      'products.read','products.manage','warehouses.read','warehouses.manage',
      'inventory.read','inventory.create_movement','inventory.manage_reservations',
      'manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production',
      'purchasing.read','purchasing.manage_supplier','sales.read','sales.manage_customer','returns.read',
    ];
    for (const permissionCode of permissions) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, permissionCode]);
    }
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    userId = user.id;
    await assignRole(owner, org.id, user.id, role.id);

    const site = await createSite(owner, org.id);
    const warehouse = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    warehouseId = warehouse.id;
    const zone = await getWarehouseZoneByCode(owner, org.id, warehouse.id, 'DEFAULT');
    const location = await createStorageLocation(owner, { organizationId: org.id, warehouseId: warehouse.id, warehouseZoneId: zone.id });
    locationId = location.id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('rejects invalid login and accepts valid login', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ organizationSlug: org.slug, email: 'missing@example.test', password })
      .expect(401);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ organizationSlug: org.slug, email: (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userId])).rows[0].email, password })
      .expect(201);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.user.organizationId).toBe(org.id);
    expect(res.body.user.permissions).toEqual(expect.arrayContaining(['inventory.create_movement', 'manufacturing.manage_production']));
    token = res.body.accessToken;
  });

  it('protects endpoints and returns current user', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    expect(res.body.user.userId).toBe(userId);
    expect(res.body.user.organizationId).toBe(org.id);
  });

  it('supports catalog + warehouse read/write through API', async () => {
    const unit = await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'KG', name: 'Kilogram' }).expect(201);
    unitId = unit.body.id;
    const product = await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'FG-API-1', name: 'Finished Good', productType: 'FINISHED_GOOD', baseUnitId: unitId, trackLots: false, trackSerials: false }).expect(201);
    productId = product.body.id;
    const component = await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'RM-API-1', name: 'Raw Material', productType: 'RAW_MATERIAL', baseUnitId: unitId, trackLots: false, trackSerials: false }).expect(201);
    componentProductId = component.body.id;

    const list = await request(app.getHttpServer()).get('/api/v1/products').set('Authorization', `Bearer ${token}`).expect(200);
    expect(list.body.map((p: any) => p.id)).toEqual(expect.arrayContaining([productId, componentProductId]));

    const wh = await request(app.getHttpServer()).get('/api/v1/warehouses').set('Authorization', `Bearer ${token}`).expect(200);
    expect(wh.body.some((w: any) => w.id === warehouseId)).toBe(true);
  });

  it('posts inventory movement through API and returns balances/reconciliation', async () => {
    const mv = await request(app.getHttpServer())
      .post('/api/v1/inventory/movements/post')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ movementType: 'RECEIPT', quantity: '10', productId: componentProductId, destinationWarehouseId: warehouseId, destinationLocationId: locationId, destinationState: 'ON_HAND' })
      .expect(201);
    expect(mv.body.id).toBeTruthy();

    const balances = await request(app.getHttpServer())
      .get(`/api/v1/inventory/balances?productId=${componentProductId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(Number(balances.body.items[0].onHandQuantity)).toBe(10);

    const recon = await request(app.getHttpServer()).get('/api/v1/inventory/reconciliation').set('Authorization', `Bearer ${token}`).expect(200);
    expect(recon.body.ok).toBe(true);
    expect(recon.body.driftRows).toEqual([]);
  });

  it('runs manufacturing flow through API (BOM -> order -> post)', async () => {
    // I1-A: production consumption requires an existing valid cost basis for component.
    await owner.query(
      `INSERT INTO "ProductCost" ("organizationId","productId","averageCost","lastReceiptCost","totalQty","totalValue") VALUES ($1,$2,5,5,10,50)
       ON CONFLICT ("organizationId","productId") DO UPDATE SET "averageCost"=5, "lastReceiptCost"=5, "totalQty"=10, "totalValue"=50, "updatedAt"=CURRENT_TIMESTAMP`,
      [org.id, componentProductId],
    );
    const bom = await request(app.getHttpServer())
      .post('/api/v1/manufacturing/boms')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ bomNumber: 'BOM-API-1', productId, outputQuantity: '2' })
      .expect(201);
    const bomId = bom.body.id;
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/lines').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ bomId, lineNo: 1, componentProductId, quantity: '4' }).expect(201);
    await request(app.getHttpServer()).post('/api/v1/manufacturing/boms/activate').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ bomId }).expect(201);

    const order = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ orderNumber: 'MO-API-1', bomId, destinationWarehouseId: warehouseId, destinationLocationId: locationId }).expect(201);
    const orderId = order.body.id;
    await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/components').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ orderId, lineNo: 1, componentProductId, quantity: '4', sourceWarehouseId: warehouseId, sourceLocationId: locationId }).expect(201);
    const posted = await request(app.getHttpServer()).post('/api/v1/manufacturing/orders/post').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ orderId }).expect(201);
    expect(posted.body.id).toBe(orderId);

    const balances = await request(app.getHttpServer()).get('/api/v1/inventory/balances').set('Authorization', `Bearer ${token}`).expect(200);
    const comp = balances.body.items.find((b: any) => b.productId === componentProductId);
    const fg = balances.body.items.find((b: any) => b.productId === productId);
    expect(Number(comp.onHandQuantity)).toBe(6);
    expect(Number(fg.onHandQuantity)).toBe(2);

    const orders = await request(app.getHttpServer()).get('/api/v1/manufacturing/orders').set('Authorization', `Bearer ${token}`).expect(200);
    expect(orders.body.items.find((o: any) => o.id === orderId).status).toBe('POSTED');
  });

  it('rejects invalid input (UUID/required fields/quantity) with 400', async () => {
    await request(app.getHttpServer()).get('/api/v1/products/not-a-uuid').set('Authorization', `Bearer ${token}`).expect(400);
    await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ name: 'Missing sku/baseUnitId' }).expect(400);
    await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'X', name: 'Bad unit', baseUnitId: 'not-uuid' }).expect(400);
    await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ movementType: 'RECEIPT', quantity: 'abc', productId: componentProductId, destinationWarehouseId: warehouseId, destinationLocationId: locationId, destinationState: 'ON_HAND' }).expect(400);
    await request(app.getHttpServer()).post('/api/v1/inventory/movements/post').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ movementType: 'RECEIPT', quantity: '10', productId: 'not-uuid', destinationWarehouseId: warehouseId, destinationLocationId: locationId }).expect(400);
  });

  it('enforces authentication and tenant isolation on API resources', async () => {
    await request(app.getHttpServer()).get('/api/v1/products').expect(401);
    await request(app.getHttpServer()).get('/api/v1/inventory/balances').expect(401);

    // other organization/user cannot see or use first org resources
    const orgB = await createOrganization(owner);
    const roleB = await createRole(owner, orgB.id);
    const perms = ['products.read','products.manage','inventory.read','inventory.create_movement','warehouses.read'];
    for (const permissionCode of perms) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgB.id, roleB.id, permissionCode]);
    }
    const userB = await createUser(owner, { organizationId: orgB.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgB.id, userB.id, roleB.id);
    const loginB = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: orgB.slug, email: (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userB.id])).rows[0].email, password }).expect(201);
    const tokenB = loginB.body.accessToken as string;

    // cannot read other org product by id
    await request(app.getHttpServer()).get(`/api/v1/products/${productId}`).set('Authorization', `Bearer ${tokenB}`).expect(404);
    // list is tenant-scoped (no first-org products)
    const listB = await request(app.getHttpServer()).get('/api/v1/products').set('Authorization', `Bearer ${tokenB}`).expect(200);
    expect(listB.body.find((p: any) => p.id === productId)).toBeUndefined();
    // cannot post movement against first org's product/location ids (DB should reject / not resolve cross-tenant)
    const crossTenantMove = await request(app.getHttpServer())
      .post('/api/v1/inventory/movements/post')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('Idempotency-Key', randomUUID())
      .send({ movementType: 'RECEIPT', quantity: '1', productId, destinationWarehouseId: warehouseId, destinationLocationId: locationId, destinationState: 'ON_HAND' });
    expect(crossTenantMove.status).toBeGreaterThanOrEqual(400);
    expect(crossTenantMove.status).not.toBe(401); // was authenticated
    // balances remain isolated (no cross-tenant write occurred)
    const balancesB = await request(app.getHttpServer()).get('/api/v1/inventory/balances').set('Authorization', `Bearer ${tokenB}`).expect(200);
    expect(balancesB.body.items.find((b: any) => b.productId === productId)).toBeUndefined();
  });
});
