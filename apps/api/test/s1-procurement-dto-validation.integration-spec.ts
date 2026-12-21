/**
 * S1A slice 5: supplier + purchase order DTO validation.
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

describe('S1A supplier/purchase-order DTO validation', () => {
  let owner: Pool; let app: INestApplication; let token = ''; let tokenB = ''; let tokenNoPerm = ''; let tokenApprover = '';
  const password = 'TestPassword123!';
  let orgId = ''; let productId = ''; let whId = ''; let locId = ''; let supplierId = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    const org = await createOrganization(owner); orgId = org.id;
    const orgB = await createOrganization(owner);
    const role = await createRole(owner, org.id);
    const perms = ['products.read','products.manage','warehouses.read','inventory.read','inventory.create_movement','purchasing.read','purchasing.manage_supplier','purchasing.create_po','purchasing.approve_po','purchasing.receive_po'];
    for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, user.id, role.id);
    // no-perm user in same org
    const roleEmpty = await createRole(owner, org.id);
    const userNoPerm = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, userNoPerm.id, roleEmpty.id);
    // approver user in same org (separate from submitter)
    const approverRole = await createRole(owner, org.id);
    for (const p of ['purchasing.read', 'purchasing.approve_po']) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, approverRole.id, p]);
    const approver = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, org.id, approver.id, approverRole.id);
    // other tenant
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
    const emailNP = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userNoPerm.id])).rows[0].email as string;
    tokenNoPerm = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email: emailNP, password }).expect(201)).body.accessToken;
    const emailA = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [approver.id])).rows[0].email as string;
    tokenApprover = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ organizationSlug: org.slug, email: emailA, password }).expect(201)).body.accessToken;

    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id }); whId = wh.id;
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id }); locId = loc.id;
    const unit = (await request(app.getHttpServer()).post('/api/v1/units').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'PU', name: 'Purch Unit' }).expect(201)).body;
    const product = (await request(app.getHttpServer()).post('/api/v1/products').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ sku: 'P-SKU', name: 'Purch Prod', productType: 'RAW_MATERIAL', baseUnitId: unit.id, trackLots: false, trackSerials: false }).expect(201)).body;
    productId = product.id;
    const sup = await request(app.getHttpServer()).post('/api/v1/suppliers').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send({ code: 'SUP-DTO', name: 'Supplier DTO' }).expect(201);
    supplierId = sup.body.id;
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  const post = (path: string, body: Record<string, unknown>, t = token, key = randomUUID()) =>
    request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${t}`).set('Idempotency-Key', key).send(body);

  it('POST /suppliers: valid (required+optional), missing, unexpected, idempotency, auth/tenant', async () => {
    const key = randomUUID();
    const body = { code: 'SUP-V1', name: 'Supplier V1', contactName: 'C', contactEmail: 'c@example.com', contactPhone: '123', taxId: 'T1', currencyCode: 'USD', paymentTerms: 'NET30' };
    const r1 = await post('/api/v1/suppliers', body, token, key).expect(201);
    expect(r1.body.id).toBeTruthy();
    const r2 = await post('/api/v1/suppliers', body, token, key).expect(201);
    expect(r2.body.id).toBe(r1.body.id); // idempotency same key+payload

    // DB state
    const row = (await owner.query(`SELECT code, name, "contactEmail" FROM "Supplier" WHERE id=$1 AND "organizationId"=$2`, [r1.body.id, orgId])).rows[0];
    expect(row.code).toBe('SUP-V1');
    expect(row.contactEmail).toBe('c@example.com');

    // missing required
    await post('/api/v1/suppliers', { code: 'SUP-X' }).expect(400);
    // unexpected
    const extra = await post('/api/v1/suppliers', { code: 'SUP-X2', name: 'X2', extra: true }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
    // no permission
    await post('/api/v1/suppliers', { code: 'SUP-NP', name: 'NP' }, tokenNoPerm).expect(403);
    // tenant isolation: other tenant can create same code in own org (not blocked by our org) but cannot affect ours
    const other = await post('/api/v1/suppliers', { code: 'SUP-V1', name: 'Other Org Same Code' }, tokenB).expect(201);
    expect(other.body.id).not.toBe(r1.body.id);
  });

  it('POST /purchase-orders: valid, missing, invalid uuid, unexpected, idempotency', async () => {
    const key = randomUUID();
    const body = { supplierId, poNumber: 'PO-DTO-1', note: 'hello' };
    const r1 = await post('/api/v1/purchase-orders', body, token, key).expect(201);
    const r2 = await post('/api/v1/purchase-orders', body, token, key).expect(201);
    expect(r2.body.id).toBe(r1.body.id);
    const row = (await owner.query(`SELECT "poNumber","supplierId" FROM "PurchaseOrder" WHERE id=$1 AND "organizationId"=$2`, [r1.body.id, orgId])).rows[0];
    expect(row.poNumber).toBe('PO-DTO-1');
    expect(row.supplierId).toBe(supplierId);

    await post('/api/v1/purchase-orders', { poNumber: 'PO-X' }).expect(400);
    await post('/api/v1/purchase-orders', { supplierId: 'bad', poNumber: 'PO-X2' }).expect(400);
    const extra = await post('/api/v1/purchase-orders', { supplierId, poNumber: 'PO-X3', extra: 1 }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /purchase-orders/lines: valid, missing, invalid uuid/number/decimal, unexpected, optional fields', async () => {
    const po = await post('/api/v1/purchase-orders', { supplierId, poNumber: `PO-L-${randomUUID().slice(0,8)}` }).expect(201);
    const ok = await post('/api/v1/purchase-orders/lines', {
      purchaseOrderId: po.body.id, lineNo: 1, productId, orderedQuantity: '10.000000', overReceiptTolerance: '0',
      warehouseId: whId, locationId: locId, unitPrice: '25.500000', currencyCode: 'USD', expectedDate: '2026-12-31', note: 'n'
    }).expect(201);
    expect(ok.body.id).toBeTruthy();
    const line = (await owner.query(`SELECT "orderedQuantity"::text AS qty, "overReceiptTolerance"::text AS tol, "unitPrice"::text AS price FROM "PurchaseOrderLine" WHERE id=$1 AND "organizationId"=$2`, [ok.body.id, orgId])).rows[0];
    expect(Number(line.qty)).toBe(10);
    expect(Number(line.tol)).toBe(0);
    expect(Number(line.price)).toBe(25.5);

    // missing required
    await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 2, productId, orderedQuantity: '1', warehouseId: whId }).expect(400);
    // invalid uuid
    await post('/api/v1/purchase-orders/lines', { purchaseOrderId: 'bad', lineNo: 2, productId, orderedQuantity: '1', warehouseId: whId, locationId: locId }).expect(400);
    // invalid decimal (zero/negative/exponent/over-precision)
    for (const q of ['0', '-1', '1e2', 'abc', '1.2345678']) {
      const r = await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 2, productId, orderedQuantity: q, warehouseId: whId, locationId: locId });
      expect(r.status).toBe(400);
    }
    // overReceiptTolerance negative rejected, zero accepted
    const negTol = await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 2, productId, orderedQuantity: '1', overReceiptTolerance: '-1', warehouseId: whId, locationId: locId }).expect(400);
    expect(negTol.body.error.code).toBe('VALIDATION_FAILED');
    // invalid unitPrice
    await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 2, productId, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: whId, locationId: locId, unitPrice: '-1' }).expect(400);
    await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 2, productId, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: whId, locationId: locId, unitPrice: '1e2' }).expect(400);
    // invalid lineNo
    await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 0, productId, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: whId, locationId: locId }).expect(400);
    // unexpected property
    const extra = await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 2, productId, orderedQuantity: '1', overReceiptTolerance: '0', warehouseId: whId, locationId: locId, extra: true }).expect(400);
    expect(extra.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /purchase-orders/submit and /approve: valid, invalid, unexpected, idempotency, auth', async () => {
    const po = await post('/api/v1/purchase-orders', { supplierId, poNumber: `PO-SA-${randomUUID().slice(0,8)}` }).expect(201);
    // add line so submit is valid
    await post('/api/v1/purchase-orders/lines', { purchaseOrderId: po.body.id, lineNo: 1, productId, orderedQuantity: '5', overReceiptTolerance: '0', warehouseId: whId, locationId: locId }).expect(201);

    // invalid/missing/unexpected
    await post('/api/v1/purchase-orders/submit', {}).expect(400);
    await post('/api/v1/purchase-orders/submit', { purchaseOrderId: 'bad' }).expect(400);
    const extraS = await post('/api/v1/purchase-orders/submit', { purchaseOrderId: po.body.id, extra: true }).expect(400);
    expect(extraS.body.error.code).toBe('VALIDATION_FAILED');

    const key = randomUUID();
    const s1 = await post('/api/v1/purchase-orders/submit', { purchaseOrderId: po.body.id }, token, key).expect(201);
    const s2 = await post('/api/v1/purchase-orders/submit', { purchaseOrderId: po.body.id }, token, key).expect(201);
    expect(s2.body.id).toBe(s1.body.id);

    // approve invalid/unexpected
    await post('/api/v1/purchase-orders/approve', {}).expect(400);
    await post('/api/v1/purchase-orders/approve', { purchaseOrderId: 'bad' }).expect(400);
    const extraA = await post('/api/v1/purchase-orders/approve', { purchaseOrderId: po.body.id, extra: true }).expect(400);
    expect(extraA.body.error.code).toBe('VALIDATION_FAILED');

    // wrong permission (no-perm user)
    await post('/api/v1/purchase-orders/approve', { purchaseOrderId: po.body.id }, tokenNoPerm).expect(403);

    const a1 = await post('/api/v1/purchase-orders/approve', { purchaseOrderId: po.body.id }, tokenApprover).expect(201);
    expect(a1.body.id).toBeTruthy();
    const poRow = (await owner.query(`SELECT status FROM "PurchaseOrder" WHERE id=$1`, [po.body.id])).rows[0];
    expect(poRow.status).toBe('APPROVED');
  });

  it('tenant isolation unchanged (cross-tenant cannot act on other tenant PO)', async () => {
    const po = await post('/api/v1/purchase-orders', { supplierId, poNumber: `PO-T-${randomUUID().slice(0,8)}` }).expect(201);
    const res = await post('/api/v1/purchase-orders/submit', { purchaseOrderId: po.body.id }, tokenB);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(500);
  });
});


