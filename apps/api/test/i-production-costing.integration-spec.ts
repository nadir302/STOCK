/** Slice I: production consumption costing smoke. */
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

describe('Slice I production consumption costing', () => {
  let owner: Pool; let app: INestApplication; const password='TestPassword123!';
  const api=()=>request(app.getHttpServer()); const auth=(t:string)=>({Authorization:`Bearer ${t}`});
  async function post(path:string,token:string,body:any){ return api().post(path).set(auth(token)).set('Idempotency-Key', randomUUID()).send(body); }
  async function makeUser(orgId:string, perms:string[]){ const role=await createRole(owner,orgId); for(const p of perms) await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`,[orgId,role.id,p]); const user=await createUser(owner,{organizationId:orgId,passwordHash:await hashPassword(password),status:'ACTIVE'}); await assignRole(owner,orgId,user.id,role.id); const email=(await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`,[user.id])).rows[0].email as string; return {id:user.id as string,email}; }
  async function login(slug:string,email:string){ const r=await api().post('/api/v1/auth/login').send({organizationSlug:slug,email,password}); expect(r.status).toBe(201); return r.body.accessToken as string; }

  let token=''; let org:any; let compId=''; let fgId=''; let whId=''; let locId=''; let supplierId='';

  beforeAll(async()=>{
    owner=createOwnerPool(); const m=await Test.createTestingModule({imports:[AppModule]}).compile(); app=m.createNestApplication(); await configureApp(app); await app.init();
    org=await createOrganization(owner);
    token = await login(org.slug, (await makeUser(org.id, [
      'products.read','products.manage','warehouses.read','warehouses.manage','inventory.read','inventory.create_movement',
      'purchasing.read','purchasing.manage_supplier','purchasing.create_po','purchasing.approve_po','purchasing.receive_po','purchasing.cancel_po',
      'manufacturing.read','manufacturing.manage_bom','manufacturing.manage_production','reports.read'
    ])).email);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner,{organizationId:org.id,siteId:site.id}); whId=wh.id;
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner,{organizationId:org.id,warehouseId:wh.id,warehouseZoneId:zone.id}); locId=loc.id;
    const unit = (await post('/api/v1/units', token, { code:`CU${Date.now().toString().slice(-6)}`, name:'U' })).body;
    const comp = (await post('/api/v1/products', token, { sku:`CC${Date.now().toString().slice(-6)}`, name:'Comp', productType:'RAW_MATERIAL', baseUnitId:unit.id, trackLots:false, trackSerials:false })).body;
    compId = comp.id;
    const fg = (await post('/api/v1/products', token, { sku:`CF${Date.now().toString().slice(-6)}`, name:'FG', productType:'FINISHED_GOOD', baseUnitId:unit.id, trackLots:false, trackSerials:false })).body;
    fgId = fg.id;
    const sup = (await post('/api/v1/suppliers', token, { code:`CS${Date.now().toString().slice(-6)}`, name:'Supp' })).body; supplierId=sup.id;

    // Receive component with cost 10
    const po = (await post('/api/v1/purchase-orders', token, { supplierId, poNumber:`PO${randomUUID().slice(0,8)}` })).body;
    const line = await post('/api/v1/purchase-orders/lines', token, { purchaseOrderId: po.id, lineNo: 1, productId: compId, orderedQuantity: '10', overReceiptTolerance: '0', warehouseId: whId, locationId: locId });
    await post('/api/v1/purchase-orders/submit', token, { purchaseOrderId: po.id });
    const approver = await login(org.slug, (await makeUser(org.id, ['purchasing.approve_po'])).email);
    await post('/api/v1/purchase-orders/approve', approver, { purchaseOrderId: po.id });
    const gr = (await post('/api/v1/goods-receipts', token, { purchaseOrderId: po.id, receiptNumber:`GR${randomUUID().slice(0,8)}` })).body;
    await post('/api/v1/goods-receipts/lines', token, { goodsReceiptId: gr.id, purchaseOrderLineId: line.body.id, lineNo: 1, receivedQuantity: '10', unitCost: '10' });
    const postGr = await post('/api/v1/goods-receipts/post', token, { goodsReceiptId: gr.id });
    expect(postGr.status).toBe(201);
  });
  afterAll(async()=>{ await app?.close(); await owner?.end(); });

  it('stamps consumption cost from weighted average and keeps totals consistent', async () => {
    // BOM
    const bom = (await post('/api/v1/manufacturing/boms', token, { bomNumber:`BOM${randomUUID().slice(0,6)}`, productId: fgId, outputQuantity: '1' })).body;
    expect(bom.id).toBeTruthy();
    const bl = await post('/api/v1/manufacturing/boms/lines', token, { bomId: bom.id, lineNo: 1, componentProductId: compId, quantity: '2' });
    expect(bl.status).toBe(201);
    const act = await post('/api/v1/manufacturing/boms/activate', token, { bomId: bom.id });
    expect(act.status).toBe(201);

    // Production order
    const mo = (await post('/api/v1/manufacturing/orders', token, { orderNumber:`MO${randomUUID().slice(0,6)}`, bomId: bom.id, destinationWarehouseId: whId, destinationLocationId: locId })).body;
    expect(mo.id).toBeTruthy();
    const compLine = await post('/api/v1/manufacturing/orders/components', token, { orderId: mo.id, lineNo: 1, componentProductId: compId, sourceWarehouseId: whId, sourceLocationId: locId, quantity: '2' });
    expect(compLine.status).toBe(201);

    const postMo = await post('/api/v1/manufacturing/orders/post', token, { orderId: mo.id });
    expect(postMo.status).toBe(201);

    // Consumption movement should have cost stamped
    const costs = await owner.query(`SELECT smc."unitCost"::text as unit, smc."totalCost"::text as total, sm."movementType"::text as type
      FROM "StockMovementCost" smc JOIN "StockMovement" sm ON sm."id"=smc."movementId" AND sm."organizationId"=smc."organizationId"
      WHERE smc."organizationId"=$1 AND sm."productId"=$2 AND sm."movementType"='PRODUCTION_CONSUMPTION'`, [org.id, compId]);
    expect(costs.rows.length).toBe(1);
    expect(costs.rows[0].unit).toBe('10.000000');
    expect(costs.rows[0].total).toBe('20.000000');

    // ProductCost totals decremented (10 received - 2 consumed = 8)
    const pc = await owner.query(`SELECT "averageCost"::text as avg, "totalQty"::text as qty, "totalValue"::text as val FROM "ProductCost" WHERE "organizationId"=$1 AND "productId"=$2`, [org.id, compId]);
    expect(pc.rows[0].avg).toBe('10.000000');
    expect(pc.rows[0].qty).toBe('8.000000');
    expect(pc.rows[0].val).toBe('80.000000');
  });
});
