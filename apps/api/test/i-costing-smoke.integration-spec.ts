/** Slice I: weighted-average costing smoke. */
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
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createStorageLocation, createUser, createWarehouse, getWarehouseZoneByCode } from './helpers/db.js';
import type { Pool } from 'pg';

describe('Slice I weighted-average costing', () => {
  let owner: Pool; let app: INestApplication; let prisma: PrismaService; const password='TestPassword123!';
  const api=()=>request(app.getHttpServer()); const auth=(t:string)=>({Authorization:`Bearer ${t}`});
  async function post(path:string,token:string,body:any){ return api().post(path).set(auth(token)).set('Idempotency-Key', randomUUID()).send(body); }
  async function makeUser(orgId:string, perms:string[]){ const role=await createRole(owner,orgId); for(const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`,[orgId,role.id,p]); const user=await createUser(owner,{organizationId:orgId,passwordHash:await hashPassword(password),status:'ACTIVE'}); await assignRole(owner,orgId,user.id,role.id); const email=(await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`,[user.id])).rows[0].email as string; return {id:user.id as string,email}; }
  async function login(slug:string,email:string){ const r=await api().post('/api/v1/auth/login').send({organizationSlug:slug,email,password}); expect(r.status).toBe(201); return r.body.accessToken as string; }

  let token=''; let org:any; let productId=''; let warehouseId=''; let locationId=''; let supplierId='';

  beforeAll(async()=>{
    owner=createOwnerPool(); const m=await Test.createTestingModule({imports:[AppModule]}).compile(); app=m.createNestApplication(); await configureApp(app); await app.init(); prisma=app.get(PrismaService);
    org=await createOrganization(owner);
    token = await login(org.slug, (await makeUser(org.id, ['products.read','products.manage','warehouses.read','warehouses.manage','inventory.read','purchasing.read','purchasing.manage_supplier','purchasing.create_po','purchasing.approve_po','purchasing.receive_po','purchasing.cancel_po','reports.read'])).email);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner,{organizationId:org.id,siteId:site.id}); warehouseId=wh.id;
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner,{organizationId:org.id,warehouseId:wh.id,warehouseZoneId:zone.id}); locationId=loc.id;
    const unit = (await post('/api/v1/units', token, { code:`IU${Date.now().toString().slice(-6)}`, name:'U' })).body;
    const prod = (await post('/api/v1/products', token, { sku:`IP${Date.now().toString().slice(-6)}`, name:'CostProd', productType:'RAW_MATERIAL', baseUnitId:unit.id, trackLots:false, trackSerials:false })).body;
    productId=prod.id;
    const sup = (await post('/api/v1/suppliers', token, { code:`IS${Date.now().toString().slice(-6)}`, name:'Supp' })).body; supplierId=sup.id;
  });
  afterAll(async()=>{ await app?.close(); await owner?.end(); });

  async function receive(qty:string, unitCost:string) {
    const po = (await post('/api/v1/purchase-orders', token, { supplierId, poNumber:`PO${randomUUID().slice(0,8)}` })).body;
    expect(po.id).toBeTruthy();
    const line = await post('/api/v1/purchase-orders/lines', token, { purchaseOrderId: po.id, lineNo: 1, productId, orderedQuantity: qty, overReceiptTolerance: '0', warehouseId, locationId });
    expect(line.status).toBe(201);
    expect((await post('/api/v1/purchase-orders/submit', token, { purchaseOrderId: po.id })).status).toBe(201);
    const approver = await login(org.slug, (await makeUser(org.id, ['purchasing.approve_po'])).email);
    expect((await post('/api/v1/purchase-orders/approve', approver, { purchaseOrderId: po.id })).status).toBe(201);
    const gr = (await post('/api/v1/goods-receipts', token, { purchaseOrderId: po.id, receiptNumber:`GR${randomUUID().slice(0,8)}` })).body;
    const grLine = await post('/api/v1/goods-receipts/lines', token, { goodsReceiptId: gr.id, purchaseOrderLineId: line.body.id, lineNo: 1, receivedQuantity: qty, unitCost });
    expect(grLine.status).toBe(201);
    const postRes = await post('/api/v1/goods-receipts/post', token, { goodsReceiptId: gr.id });
    expect(postRes.status).toBe(201);
    return gr.id;
  }

  it('computes weighted average cost and valuation', async () => {
    await receive('10', '5');
    const pc1 = await owner.query(`SELECT "averageCost"::text as avg, "totalQty"::text as qty, "totalValue"::text as val FROM "ProductCost" WHERE "organizationId"=$1 AND "productId"=$2`, [org.id, productId]);
    expect(pc1.rows[0].avg).toBe('5.000000');
    expect(pc1.rows[0].qty).toBe('10.000000');

    await receive('10', '15');
    const pc2 = await owner.query(`SELECT "averageCost"::text as avg, "totalQty"::text as qty, "totalValue"::text as val FROM "ProductCost" WHERE "organizationId"=$1 AND "productId"=$2`, [org.id, productId]);
    expect(pc2.rows[0].avg).toBe('10.000000');
    expect(pc2.rows[0].qty).toBe('20.000000');

    const val = await api().get('/api/v1/reports/inventory-valuation').set(auth(token));
    expect(val.status).toBe(200);
    const row = (val.body.items as any[]).find((r:any)=>r.productId===productId);
    expect(row).toBeTruthy();
    expect(row.averageCost).toBe('10.000000');
    // onHand 20 * avg 10 = 200
    expect(Number(row.valuationAmount)).toBe(200);
  });
});
