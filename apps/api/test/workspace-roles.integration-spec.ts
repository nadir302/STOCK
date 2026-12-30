/** Workspace role smoke: each proposed role has representative allowed + forbidden API access. */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
jest.setTimeout(60_000);
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createUser } from './helpers/db.js';

const ROLE_PERMS: Record<string, string[]> = {
  MANAGER: ['audit.read','organization.read','organization.manage_settings','users.read','users.manage','roles.read','roles.manage','reports.read','departments.read','departments.manage','sites.read','sites.manage','warehouses.read','products.read','inventory.read','purchasing.read','sales.read','transportation.read','manufacturing.read','quality.read','returns.read','invoices.read','purchasing.approve_po','inventory.approve_adjustment','sales.approve_order','quality.approve'],
  MAGASINIER: ['products.read','warehouses.read','sites.read','departments.read','inventory.read','purchasing.read','returns.read','products.manage','warehouses.manage','inventory.create_movement','inventory.adjust','inventory.count','inventory.manage_reservations','purchasing.receive_po'],
  ACHETEUR: ['products.read','inventory.read','purchasing.read','invoices.read','reports.read','purchasing.manage_supplier','purchasing.create_po','purchasing.cancel_po','invoices.manage'],
  COMMERCIAL: ['products.read','inventory.read','sales.read','transportation.read','returns.read','reports.read','sales.manage_customer','sales.create_order','sales.cancel_order','sales.ship','transportation.manage_shipment','transportation.confirm_delivery'],
  PRODUCTION_QUALITE: ['products.read','inventory.read','manufacturing.read','quality.read','returns.read','transportation.read','manufacturing.manage_bom','manufacturing.manage_production','quality.inspect','returns.manage_customer_return','returns.manage_supplier_return'],
  VIEWER: ['audit.read','organization.read','users.read','roles.read','reports.read','departments.read','sites.read','warehouses.read','products.read','inventory.read','purchasing.read','sales.read','transportation.read','manufacturing.read','quality.read','returns.read','invoices.read'],
  INVOICE_APPROVER: ['invoices.read','purchasing.read','invoices.validate'],
};

describe('Workspace roles (proposed) access smoke', () => {
  let owner: Pool; let app: INestApplication; const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  let org: any; let token = ''; let userId = '';
  const roleIds: Record<string, string> = {};

  async function useRole(roleCode: string) {
    await owner.query(`DELETE FROM "UserRole" WHERE "organizationId"=$1 AND "userId"=$2`, [org.id, userId]);
    await assignRole(owner, org.id, userId, roleIds[roleCode]);
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
    org = await createOrganization(owner);
    for (const [code, perms] of Object.entries(ROLE_PERMS)) {
      const role = await createRole(owner, org.id);
      roleIds[code] = role.id;
      for (const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [org.id, role.id, p]);
    }
    const user = await createUser(owner, { organizationId: org.id, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    userId = user.id;
    await assignRole(owner, org.id, userId, roleIds.VIEWER);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [userId])).rows[0].email as string;
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: org.slug, email, password });
    expect(res.status).toBe(201);
    token = res.body.accessToken as string;
  });
  afterAll(async () => { await app?.close(); await owner?.end(); });

  it('Manager/Admin: allowed admin+reports, forbidden invoice validate/create actions not granted', async () => {
    await useRole('MANAGER');
    await api().get('/api/v1/admin/users').set(auth(token)).expect(200);
    await api().get('/api/v1/admin/roles').set(auth(token)).expect(200);
    await api().get('/api/v1/admin/audit-logs').set(auth(token)).expect(200);
    await api().get('/api/v1/reports/low-stock').set(auth(token)).expect(200);
    await api().get('/api/v1/supplier-invoices').set(auth(token)).expect(200);
    await api().post('/api/v1/supplier-invoices').set(auth(token)).set('Idempotency-Key', 'k1').send({}).expect(403);
  });

  it('Magasinier: allowed inventory/products/warehouses, forbidden admin/sales', async () => {
    await useRole('MAGASINIER');
    await api().get('/api/v1/products').set(auth(token)).expect(200);
    await api().get('/api/v1/inventory/balances').set(auth(token)).expect(200);
    await api().get('/api/v1/warehouses').set(auth(token)).expect(200);
    await api().get('/api/v1/transfer-orders').set(auth(token)).expect(200);
    await api().get('/api/v1/admin/audit-logs').set(auth(token)).expect(403);
    await api().get('/api/v1/sales-orders').set(auth(token)).expect(403);
  });

  it('Acheteur: allowed purchasing/invoices manage-read, forbidden PO approve and audit/users admin write', async () => {
    await useRole('ACHETEUR');
    await api().get('/api/v1/purchase-orders').set(auth(token)).expect(200);
    await api().get('/api/v1/supplier-invoices').set(auth(token)).expect(200);
    const fakeId = '00000000-0000-0000-0000-000000000000';
    await api().post('/api/v1/purchase-orders/approve').set(auth(token)).set('Idempotency-Key', 'k2').send({ purchaseOrderId: fakeId }).expect(403);
    await api().post('/api/v1/goods-receipts').set(auth(token)).set('Idempotency-Key', 'k2b').send({ purchaseOrderId: fakeId }).expect(403);
    await api().get('/api/v1/admin/audit-logs').set(auth(token)).expect(403);
  });

  it('Commercial: allowed sales/transportation, forbidden purchasing and fleet manage', async () => {
    await useRole('COMMERCIAL');
    await api().get('/api/v1/sales-orders').set(auth(token)).expect(200);
    await api().get('/api/v1/transportation/shipments').set(auth(token)).expect(200);
    await api().get('/api/v1/purchase-orders').set(auth(token)).expect(403);
    await api().post('/api/v1/transportation/vehicles').set(auth(token)).set('Idempotency-Key', 'k3').send({ code:'V1', name:'Van' }).expect(403);
  });

  it('Production & Qualite: allowed manufacturing/quality, forbidden purchasing and quality.approve reserved to Manager', async () => {
    await useRole('PRODUCTION_QUALITE');
    await api().get('/api/v1/manufacturing/orders').set(auth(token)).expect(200);
    await api().get('/api/v1/quality-inspections').set(auth(token)).expect(200);
    await api().get('/api/v1/purchase-orders').set(auth(token)).expect(403);
    const fakeId = '00000000-0000-0000-0000-000000000000';
    await api().post('/api/v1/quality-inspections/approve').set(auth(token)).set('Idempotency-Key', 'k4').send({ inspectionId: fakeId, decision: 'PASS' }).expect(403);
  });

  it('Viewer: read endpoints allowed, write endpoints forbidden', async () => {
    await useRole('VIEWER');
    await api().get('/api/v1/reports/low-stock').set(auth(token)).expect(200);
    await api().get('/api/v1/products').set(auth(token)).expect(200);
    await api().get('/api/v1/admin/audit-logs').set(auth(token)).expect(200);
    await api().post('/api/v1/products').set(auth(token)).set('Idempotency-Key', 'k5').send({ sku:'X', name:'X' }).expect(403);
  });

  it('Invoice Approver: can read/validate context but cannot manage invoices or admin', async () => {
    await useRole('INVOICE_APPROVER');
    await api().get('/api/v1/supplier-invoices').set(auth(token)).expect(200);
    await api().post('/api/v1/supplier-invoices').set(auth(token)).set('Idempotency-Key', 'k6').send({}).expect(403);
    await api().get('/api/v1/admin/users').set(auth(token)).expect(403);
  });
});
