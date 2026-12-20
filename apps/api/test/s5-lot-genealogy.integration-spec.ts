/**
 * S5 Lot genealogy (integration, stockflow_test only).
 * Verifies bidirectional lot genealogy using existing lot + stock movement primitives.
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

describe('S5 Lot genealogy (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('returns upstream/downstream genealogy for a lot within tenant scope', async () => {
    const org = await createOrganization(owner);
    const perms = ['products.read','products.manage','warehouses.read','warehouses.manage','inventory.read','inventory.create_movement'];
    const role = await createRole(owner, org.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    const token = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password }).expect(201)).body.accessToken as string;

    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });

    const unit = (await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'LOTU', name: 'Lot Unit' }).expect(201)).body;
    const product = (await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'LOT-P1', name: 'Lot Product', productType: 'RAW_MATERIAL', baseUnitId: unit.id, trackLots: true, trackSerials: false }).expect(201)).body;

    const lotId = (await owner.query(
      `INSERT INTO "ProductLot" ("organizationId","productId","lotNumber") VALUES ($1,$2,$3) RETURNING id`,
      [org.id, product.id, 'LOT-001'],
    )).rows[0].id as string;

    // Upstream movement: receipt into lot
    const receipt = await request(app.getHttpServer()).post('/api/v1/inventory/movements/post')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID())
      .send({ movementType: 'RECEIPT', quantity: '5', productId: product.id, destinationWarehouseId: wh.id, destinationLocationId: loc.id, destinationState: 'ON_HAND', destinationLotId: lotId })
      .expect(201);
    expect(receipt.body.id).toBeTruthy();

    // Downstream movement: issue from lot
    const issue = await request(app.getHttpServer()).post('/api/v1/inventory/movements/post')
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID())
      .send({ movementType: 'ISSUE', quantity: '2', productId: product.id, sourceWarehouseId: wh.id, sourceLocationId: loc.id, sourceState: 'ON_HAND', sourceLotId: lotId })
      .expect(201);
    expect(issue.body.id).toBeTruthy();

    const res = await request(app.getHttpServer())
      .get(`/api/v1/inventory/lots/${lotId}/genealogy`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(res.body.lot.id).toBe(lotId);
    expect(res.body.lot.lotNumber).toBe('LOT-001');
    expect(Array.isArray(res.body.upstream.movements)).toBe(true);
    expect(Array.isArray(res.body.downstream.movements)).toBe(true);
    const upTypes = res.body.upstream.movements.map((m: { movementType: string }) => m.movementType);
    const downTypes = res.body.downstream.movements.map((m: { movementType: string }) => m.movementType);
    expect(upTypes).toContain('RECEIPT');
    expect(downTypes).toContain('ISSUE');

    // Cross-tenant access returns 404
    const org2 = await createOrganization(owner);
    const role2 = await createRole(owner, org2.id);
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org2.id, role2.id, p]);
    const user2 = await createUser(owner, { organizationId: org2.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org2.id, user2.id, role2.id);
    const email2 = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user2.id])).rows[0].email as string;
    const token2 = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org2.slug, email: email2, password }).expect(201)).body.accessToken as string;
    await request(app.getHttpServer()).get(`/api/v1/inventory/lots/${lotId}/genealogy`).set('Authorization', `Bearer ${token2}`).expect(404);
  });
});
