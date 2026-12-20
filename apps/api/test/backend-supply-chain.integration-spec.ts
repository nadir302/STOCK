// @ts-ignore
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../src/access/password.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { assignRole, createOrganization, createOwnerPool, createRole, createSite, createStorageLocation, createUser, createWarehouse, getWarehouseZoneByCode } from './helpers/db.js';
import type { Pool } from 'pg';

jest.setTimeout(180000);

const ALL_PERMS = [
  'products.read', 'products.manage',
  'warehouses.read', 'warehouses.manage',
  'inventory.read', 'inventory.create_movement', 'inventory.manage_reservations',
  'purchasing.read', 'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.receive_po',
  'sales.read', 'sales.manage_customer', 'sales.create_order', 'sales.approve_order', 'sales.ship',
  'returns.read', 'returns.manage_customer_return', 'returns.manage_supplier_return',
];

const previousThrottleLimit = process.env.AUTH_LOGIN_THROTTLE_LIMIT;
if (!previousThrottleLimit || Number(previousThrottleLimit) < 10000) {
  process.env.AUTH_LOGIN_THROTTLE_LIMIT = '100000';
}

describe('Supply chain HTTP E2E (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let seq = 0;
  const uniq = (p: string) => `${p}-${(++seq).toString(36).toUpperCase()}${Date.now().toString(36).slice(-4).toUpperCase()}`;

  const api = () => request(app.getHttpServer());
  const POST = (path: string, body: any, token?: string, idempotencyKey?: string) => {
    const r = api().post('/api/v1' + path).send(body);
    if (token) r.set('Authorization', `Bearer ${token}`);
    // Default: attach a unique Idempotency-Key for domain POSTs (login/logout exempt by server rules).
    if (!path.startsWith('/auth/login') && !path.startsWith('/auth/logout')) {
      r.set('Idempotency-Key', idempotencyKey ?? randomUUID());
    }
    return r;
  };
  const GET = (path: string, token: string) =>
    api().get('/api/v1' + path).set('Authorization', `Bearer ${token}`);

  async function scalar(sql: string, params: unknown[]): Promise<any> {
    return (await owner.query(sql, params)).rows[0];
  }
  async function count(sql: string, params: unknown[]): Promise<number> {
    return Number((await owner.query(sql, params)).rows[0].n);
  }
  async function bal(orgId: string, productId: string): Promise<number> {
    const row = await scalar(
      `SELECT COALESCE(SUM("onHandQuantity"), 0)::text AS q FROM "StockBalance" WHERE "organizationId"=$1 AND "productId"=$2`,
      [orgId, productId],
    );
    return Number(row.q);
  }

  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) {
      await owner.query(
        `INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`,
        [orgId, role.id, p],
      );
    }
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (await scalar(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).email as string;
    return { id: user.id, email };
  }

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    if (res.status !== 201) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.accessToken as string;
  }

  async function makeOrg() {
    const org = await createOrganization(owner);
    const creator = await makeUser(org.id, ALL_PERMS);
    const approver = await makeUser(org.id, ALL_PERMS);
    const token = await login(org.slug, creator.email);
    const tokenA = await login(org.slug, approver.email);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = await POST('/units', { code: uniq('U'), name: 'Unit' }, token).expect(201);
    const product = await POST('/products', {
      sku: uniq('SKU'), name: 'Widget', productType: 'FINISHED_GOOD', baseUnitId: unit.body.id,
      trackLots: false, trackSerials: false,
    }, token).expect(201);
    const sup = await POST('/suppliers', { code: uniq('SUP'), name: 'Supplier' }, token).expect(201);
    const cust = await POST('/customers', { code: uniq('CUS'), name: 'Customer' }, token).expect(201);
    return {
      org, token, tokenA, actorId: creator.id, approverId: approver.id,
      wh: wh.id as string, loc: loc.id as string, unitId: unit.body.id as string,
      productId: product.body.id as string, supplierId: sup.body.id as string, customerId: cust.body.id as string,
    };
  }
  type Ctx = Awaited<ReturnType<typeof makeOrg>>;

  async function newProduct(c: Ctx): Promise<string> {
    const p = await POST('/products', {
      sku: uniq('SKU'), name: 'Second Widget', productType: 'FINISHED_GOOD', baseUnitId: c.unitId,
      trackLots: false, trackSerials: false,
    }, c.token).expect(201);
    return p.body.id as string;
  }

  async function draftPo(c: Ctx, lines: { productId: string; ordered: string; tolerance?: string }[]) {
    const po = await POST('/purchase-orders', { supplierId: c.supplierId, poNumber: uniq('PO') }, c.token).expect(201);
    const polIds: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const r = await POST('/purchase-orders/lines', {
        purchaseOrderId: po.body.id, lineNo: i + 1, productId: l.productId,
        orderedQuantity: l.ordered, overReceiptTolerance: l.tolerance ?? '0',
        warehouseId: c.wh, locationId: c.loc,
      }, c.token).expect(201);
      polIds.push(r.body.id as string);
    }
    return { poId: po.body.id as string, polIds };
  }

  async function approvedPo(c: Ctx, lines: { productId: string; ordered: string; tolerance?: string }[]) {
    const draft = await draftPo(c, lines);
    await POST('/purchase-orders/submit', { purchaseOrderId: draft.poId }, c.token).expect(201);
    await POST('/purchase-orders/approve', { purchaseOrderId: draft.poId }, c.tokenA).expect(201);
    return draft;
  }

  async function postGrn(c: Ctx, input: { poId: string; polId: string; qty: string; lineNo?: number }) {
    const grn = await POST('/goods-receipts', { purchaseOrderId: input.poId, receiptNumber: uniq('GRN') }, c.token).expect(201);
    const line = await POST('/goods-receipts/lines', {
      goodsReceiptId: grn.body.id, purchaseOrderLineId: input.polId,
      lineNo: input.lineNo ?? 1, receivedQuantity: input.qty,
    }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: grn.body.id }, c.token).expect(201);
    await POST('/goods-receipts/post', { goodsReceiptId: grn.body.id }, c.token).expect(201);
    return { grnId: grn.body.id as string, grnLineId: line.body.id as string };
  }

  async function receiveStock(c: Ctx, input: { productId: string; qty: string; ordered?: string }) {
    const po = await approvedPo(c, [{ productId: input.productId, ordered: input.ordered ?? input.qty }]);
    const grn = await postGrn(c, { poId: po.poId, polId: po.polIds[0], qty: input.qty });
    return { poId: po.poId, polId: po.polIds[0], grnId: grn.grnId, grnLineId: grn.grnLineId };
  }

  async function approvedSo(c: Ctx, lines: { productId: string; ordered: string; tolerance?: string }[]) {
    const so = await POST('/sales-orders', {
      customerId: c.customerId, soNumber: uniq('SO'),
      lines: lines.map((l) => ({
        productId: l.productId, orderedQuantity: l.ordered, overShipmentTolerance: l.tolerance ?? '0',
        sourceWarehouseId: c.wh, sourceStorageLocationId: c.loc,
      })),
    }, c.token).expect(201);
    const soId = so.body.id as string;
    const r = await owner.query(
      `SELECT "id" FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2 ORDER BY "lineNo" ASC`,
      [c.org.id, soId],
    );
    const soLineIds = r.rows.map((x: any) => x.id as string);
    await POST('/sales-orders/submit', { salesOrderId: soId }, c.token).expect(201);
    await POST('/sales-orders/approve', { salesOrderId: soId }, c.tokenA).expect(201);
    return { soId, soLineIds };
  }

  async function postShipment(c: Ctx, input: { soId: string; soLineId: string; qty: string }) {
    const sh = await POST('/sales-shipments', { salesOrderId: input.soId, shipmentNumber: uniq('SHP') }, c.token).expect(201);
    const sl = await POST('/sales-shipments/lines', {
      shipmentId: sh.body.id, salesOrderLineId: input.soLineId, lineNo: 1, shippedQuantity: input.qty,
    }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId: sh.body.id }, c.token).expect(201);
    await POST('/sales-shipments/post', { shipmentId: sh.body.id }, c.token).expect(201);
    return { shipmentId: sh.body.id as string, shipmentLineId: sl.body.id as string };
  }

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    if (previousThrottleLimit === undefined) delete process.env.AUTH_LOGIN_THROTTLE_LIMIT;
    else process.env.AUTH_LOGIN_THROTTLE_LIMIT = previousThrottleLimit;
  });

  // -------------------------------------------------------------------------
  // 1. GOODS RECEIPT
  // -------------------------------------------------------------------------

  it('GRN full E2E: create/line/submit/post -> POSTED doc, +10 balance, PO RECEIVED; duplicate post rejected; reverse restores', async () => {
    const c = await makeOrg();
    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '10' }]);
    const polId = polIds[0];

    const grn = await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-FULL' }, c.token).expect(201);
    const grnId = grn.body.id as string;
    const line = await POST('/goods-receipts/lines', {
      goodsReceiptId: grnId, purchaseOrderLineId: polId, lineNo: 1, receivedQuantity: '10',
    }, c.token).expect(201);

    // Document is visible via HTTP list for the owning org only.
    const listed = await GET('/goods-receipts', c.token).expect(200);
    const found = listed.body.items.find((x: any) => x.id === grnId);
    expect(found).toBeTruthy();
    expect(found.status).toBe('DRAFT');
    expect(found.lines).toHaveLength(1);

    await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(0);
    let doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "GoodsReceipt" WHERE "id"=$1`, [grnId]);
    expect(doc).toEqual({ status: 'DRAFT', postedAt: null, postedByUserId: null });

    await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(10);

    doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "GoodsReceipt" WHERE "id"=$1`, [grnId]);
    expect(doc.status).toBe('POSTED');
    expect(doc.postedByUserId).toBe(c.actorId);
    expect(doc.postedAt).toBeTruthy();

    const gl = await scalar(`SELECT "movementId", "receivedQuantity"::text AS qty FROM "GoodsReceiptLine" WHERE "id"=$1`, [line.body.id]);
    expect(gl.movementId).toBeTruthy();
    expect(gl.qty).toBe('10.000000');
    const mv = await scalar(`SELECT "movementType"::text AS t, "quantity"::text AS q, "sourceWarehouseId", "destinationWarehouseId", "destinationLocationId", "businessReferenceType" AS ref FROM "StockMovement" WHERE "id"=$1`, [gl.movementId]);
    expect(mv).toEqual({
      t: 'RECEIPT', q: '10.000000', sourceWarehouseId: null,
      destinationWarehouseId: c.wh, destinationLocationId: c.loc, ref: 'PURCHASE_RECEIPT',
    });

    const po = await scalar(`SELECT "status"::text AS status FROM "PurchaseOrder" WHERE "id"=$1`, [poId]);
    expect(po.status).toBe('RECEIVED');
    const pol = await scalar(`SELECT "receivedQuantity"::text AS r FROM "PurchaseOrderLine" WHERE "id"=$1`, [polId]);
    expect(pol.r).toBe('10.000000');

    // Duplicate posting is rejected and does not change balance or document.
    const dup = await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token);
    expect(dup.status).toBe(400);
    expect(dup.body.error?.code ?? dup.body.code).toBeTruthy();
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect((await scalar(`SELECT "status"::text AS s FROM "GoodsReceipt" WHERE "id"=$1`, [grnId])).s).toBe('POSTED');
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='PURCHASE_RECEIPT' AND "businessReferenceId"=$2 AND "reversalOfMovementId" IS NULL`, [c.org.id, grnId])).toBe(1);

    // Reversal via HTTP restores stock and marks the receipt REVERSED.
    await POST('/goods-receipts/reverse', { goodsReceiptId: grnId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(0);
    const reversed = await scalar(`SELECT "status"::text AS s, "reversedByUserId" FROM "GoodsReceipt" WHERE "id"=$1`, [grnId]);
    expect(reversed.s).toBe('REVERSED');
    expect(reversed.reversedByUserId).toBe(c.actorId);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "reversalOfMovementId"=$2`, [c.org.id, gl.movementId])).toBe(1);
    // Reversing again is rejected.
    expect((await POST('/goods-receipts/reverse', { goodsReceiptId: grnId }, c.token)).status).toBe(400);
  });

  it('GRN partial receipts accumulate across documents and reach RECEIVED', async () => {
    const c = await makeOrg();
    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '10' }]);
    const polId = polIds[0];

    await postGrn(c, { poId, polId, qty: '4' });
    expect(await bal(c.org.id, c.productId)).toBe(4);
    expect((await scalar(`SELECT "receivedQuantity"::text AS r FROM "PurchaseOrderLine" WHERE "id"=$1`, [polId])).r).toBe('4.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('PARTIALLY_RECEIVED');

    await postGrn(c, { poId, polId, qty: '6' });
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect((await scalar(`SELECT "receivedQuantity"::text AS r FROM "PurchaseOrderLine" WHERE "id"=$1`, [polId])).r).toBe('10.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('RECEIVED');
  });

  it('GRN over-receipt is rejected beyond tolerance and accepted within tolerance without side effects', async () => {
    const c = await makeOrg();
    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '5', tolerance: '1' }]);
    const polId = polIds[0];

    // Over-receipt: 7 > 5 + 1 tolerance.
    const over = await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-OVER' }, c.token).expect(201);
    const overLine = await POST('/goods-receipts/lines', {
      goodsReceiptId: over.body.id, purchaseOrderLineId: polId, lineNo: 1, receivedQuantity: '7',
    }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: over.body.id }, c.token).expect(201);
    const overPost = await POST('/goods-receipts/post', { goodsReceiptId: over.body.id }, c.token);
    expect(overPost.status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "GoodsReceipt" WHERE "id"=$1`, [over.body.id])).s).toBe('DRAFT');
    expect((await scalar(`SELECT "movementId" FROM "GoodsReceiptLine" WHERE "id"=$1`, [overLine.body.id])).movementId).toBeNull();
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='PURCHASE_RECEIPT' AND "businessReferenceId"=$2`, [c.org.id, over.body.id])).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('APPROVED');

    // Within tolerance: 6 <= 5 + 1.
    await postGrn(c, { poId, polId, qty: '6' });
    expect(await bal(c.org.id, c.productId)).toBe(6);
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('RECEIVED');
  });

  it('GRN validation, duplicate document, mismatched PO line, and invalid transitions are rejected', async () => {
    const c = await makeOrg();

    // Cannot create a receipt against a DRAFT PO.
    const draft = await draftPo(c, [{ productId: c.productId, ordered: '5' }]);
    expect((await POST('/goods-receipts', { purchaseOrderId: draft.poId, receiptNumber: 'GRN-DRAFT-PO' }, c.token)).status).toBe(400);

    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '10' }]);
    const polId = polIds[0];
    const other = await approvedPo(c, [{ productId: c.productId, ordered: '5' }]);

    const grn = await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-T' }, c.token).expect(201);
    const grnId = grn.body.id as string;

    // Duplicate receipt number within the org -> conflict.
    expect((await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-T' }, c.token)).status).toBe(409);

    // Empty submit/post rejected.
    expect((await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token)).status).toBe(400);
    expect((await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token)).status).toBe(400);

    // Invalid quantities rejected before hitting the ledger.
    for (const q of ['0', '-2', 'abc', '']) {
      const bad = await POST('/goods-receipts/lines', {
        goodsReceiptId: grnId, purchaseOrderLineId: polId, lineNo: 1, receivedQuantity: q,
      }, c.token);
      expect(bad.status).toBe(400);
    }
    // Missing/invalid identifiers rejected with 400.
    expect((await POST('/goods-receipts/lines', {
      goodsReceiptId: 'not-a-uuid', purchaseOrderLineId: polId, lineNo: 1, receivedQuantity: '1',
    }, c.token)).status).toBe(400);

    // Line from a different PO rejected.
    expect((await POST('/goods-receipts/lines', {
      goodsReceiptId: grnId, purchaseOrderLineId: other.polIds[0], lineNo: 1, receivedQuantity: '1',
    }, c.token)).status).toBe(400);

    await POST('/goods-receipts/lines', {
      goodsReceiptId: grnId, purchaseOrderLineId: polId, lineNo: 1, receivedQuantity: '10',
    }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token).expect(201);
    await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(10);

    // Posted document is immutable: no further lines / submit / post.
    expect((await POST('/goods-receipts/lines', {
      goodsReceiptId: grnId, purchaseOrderLineId: polId, lineNo: 2, receivedQuantity: '1',
    }, c.token)).status).toBe(400);
    expect((await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token)).status).toBe(400);
    expect((await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token)).status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(10);

    // After reversal the document is terminal.
    await POST('/goods-receipts/reverse', { goodsReceiptId: grnId }, c.token).expect(201);
    expect((await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token)).status).toBe(400);
    expect((await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token)).status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(0);
  });

  it('GRN idempotency: replay returns same document; same key with different payload conflicts', async () => {
    const c = await makeOrg();
    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '10' }]);
    const polId = polIds[0];

    const body = { purchaseOrderId: poId, receiptNumber: 'GRN-IDEM' };
    const a = await POST('/goods-receipts', body, c.token, 'grn-create-1').expect(201);
    const b = await POST('/goods-receipts', body, c.token, 'grn-create-1').expect(201);
    expect(b.body.id).toBe(a.body.id);
    expect(await count(`SELECT count(*)::int AS n FROM "GoodsReceipt" WHERE "organizationId"=$1 AND "receiptNumber"='GRN-IDEM'`, [c.org.id])).toBe(1);

    const conflict = await POST('/goods-receipts', { ...body, receiptNumber: 'GRN-IDEM-OTHER' }, c.token, 'grn-create-1');
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code ?? conflict.body.message).toBeTruthy();
    expect(await count(`SELECT count(*)::int AS n FROM "GoodsReceipt" WHERE "organizationId"=$1 AND "receiptNumber"='GRN-IDEM-OTHER'`, [c.org.id])).toBe(0);

    await POST('/goods-receipts/lines', {
      goodsReceiptId: a.body.id, purchaseOrderLineId: polId, lineNo: 1, receivedQuantity: '10',
    }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: a.body.id }, c.token).expect(201);

    const p1 = await POST('/goods-receipts/post', { goodsReceiptId: a.body.id }, c.token, 'grn-post-1').expect(201);
    const p2 = await POST('/goods-receipts/post', { goodsReceiptId: a.body.id }, c.token, 'grn-post-1').expect(201);
    expect(p2.body.id).toBe(p1.body.id);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='PURCHASE_RECEIPT' AND "businessReferenceId"=$2`, [c.org.id, a.body.id])).toBe(1);

    // Same key, different posting payload -> conflict, no side effects.
    const postMismatch = await POST('/goods-receipts/post', { goodsReceiptId: randomUUID() }, c.token, 'grn-post-1');
    expect(postMismatch.status).toBe(409);
    expect(await bal(c.org.id, c.productId)).toBe(10);

    // Shipment document creation follows the same idempotency contract.
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '2' }]);
    const s1 = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-IDEM' }, c.token, 'shp-create-1').expect(201);
    const s2 = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-IDEM' }, c.token, 'shp-create-1').expect(201);
    expect(s2.body.id).toBe(s1.body.id);
    expect(await count(`SELECT count(*)::int AS n FROM "SalesShipment" WHERE "organizationId"=$1 AND "salesOrderId"=$2`, [c.org.id, so.soId])).toBe(1);
    const sConflict = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-IDEM-2' }, c.token, 'shp-create-1');
    expect(sConflict.status).toBe(409);
    expect(await count(`SELECT count(*)::int AS n FROM "SalesShipment" WHERE "organizationId"=$1 AND "salesOrderId"=$2`, [c.org.id, so.soId])).toBe(1);
  });

  it('GRN multi-line posting is atomic: one invalid line rolls back the whole receipt', async () => {
    const c = await makeOrg();
    const p2 = await newProduct(c);
    const { poId, polIds } = await approvedPo(c, [
      { productId: c.productId, ordered: '10' },
      { productId: p2, ordered: '5' },
    ]);
    const grn = await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-MULTI' }, c.token).expect(201);
    const grnId = grn.body.id as string;
    const l1 = await POST('/goods-receipts/lines', { goodsReceiptId: grnId, purchaseOrderLineId: polIds[0], lineNo: 1, receivedQuantity: '10' }, c.token).expect(201);
    const l2 = await POST('/goods-receipts/lines', { goodsReceiptId: grnId, purchaseOrderLineId: polIds[1], lineNo: 2, receivedQuantity: '6' }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token).expect(201);

    const res = await POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token);
    expect(res.status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(0);
    expect(await bal(c.org.id, p2)).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "GoodsReceipt" WHERE "id"=$1`, [grnId])).s).toBe('DRAFT');
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='PURCHASE_RECEIPT' AND "businessReferenceId"=$2`, [c.org.id, grnId])).toBe(0);
    expect((await scalar(`SELECT "movementId" FROM "GoodsReceiptLine" WHERE "id"=$1`, [l1.body.id])).movementId).toBeNull();
    expect((await scalar(`SELECT "movementId" FROM "GoodsReceiptLine" WHERE "id"=$1`, [l2.body.id])).movementId).toBeNull();
    expect(await count(`SELECT count(*)::int AS n FROM "PurchaseOrderLine" WHERE "organizationId"=$1 AND "id" = ANY($2::uuid[]) AND "receivedQuantity" <> 0`, [c.org.id, polIds])).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('APPROVED');
  });

  it('concurrent posting of the same GRN: exactly one post succeeds and stock is credited once', async () => {
    const c = await makeOrg();
    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '10' }]);
    const grn = await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-CONC' }, c.token).expect(201);
    const grnId = grn.body.id as string;
    await POST('/goods-receipts/lines', { goodsReceiptId: grnId, purchaseOrderLineId: polIds[0], lineNo: 1, receivedQuantity: '10' }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token).expect(201);

    const [r1, r2] = await Promise.all([
      POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token),
      POST('/goods-receipts/post', { goodsReceiptId: grnId }, c.token),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 400]);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='PURCHASE_RECEIPT' AND "businessReferenceId"=$2 AND "reversalOfMovementId" IS NULL`, [c.org.id, grnId])).toBe(1);
    expect((await scalar(`SELECT "status"::text AS s FROM "GoodsReceipt" WHERE "id"=$1`, [grnId])).s).toBe('POSTED');
    expect((await scalar(`SELECT "receivedQuantity"::text AS r FROM "PurchaseOrderLine" WHERE "id"=$1`, [polIds[0]])).r).toBe('10.000000');
  });

  it('concurrent posting of the same GRN with the same idempotency key: both replay, stock credited once', async () => {
    const c = await makeOrg();
    const { poId, polIds } = await approvedPo(c, [{ productId: c.productId, ordered: '10' }]);
    const grn = await POST('/goods-receipts', { purchaseOrderId: poId, receiptNumber: 'GRN-CONC-KEY' }, c.token).expect(201);
    const grnId = grn.body.id as string;
    await POST('/goods-receipts/lines', { goodsReceiptId: grnId, purchaseOrderLineId: polIds[0], lineNo: 1, receivedQuantity: '10' }, c.token).expect(201);
    await POST('/goods-receipts/submit', { goodsReceiptId: grnId }, c.token).expect(201);

    const body = { goodsReceiptId: grnId };
    const [r1, r2] = await Promise.all([
      POST('/goods-receipts/post', body, c.token, 'grn-concurrent-post'),
      POST('/goods-receipts/post', body, c.token, 'grn-concurrent-post'),
    ]);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(r1.body.id).toBe(grnId);
    expect(r2.body.id).toBe(grnId);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='PURCHASE_RECEIPT' AND "businessReferenceId"=$2 AND "reversalOfMovementId" IS NULL`, [c.org.id, grnId])).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 2. SALES SHIPMENT
  // -------------------------------------------------------------------------

  it('Sales shipment full E2E: SO -> approve -> create/line/submit/post consumes stock; duplicate post rejected; reverse restores', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '6' }]);
    const soLineId = so.soLineIds[0];

    const sh = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-FULL' }, c.token).expect(201);
    const shipmentId = sh.body.id as string;
    const sl = await POST('/sales-shipments/lines', {
      shipmentId, salesOrderLineId: soLineId, lineNo: 1, shippedQuantity: '6',
    }, c.token).expect(201);

    const listed = await GET('/sales-shipments', c.token).expect(200);
    const found = listed.body.items.find((x: any) => x.id === shipmentId);
    expect(found).toBeTruthy();
    expect(found.status).toBe('DRAFT');
    expect(found.lines).toHaveLength(1);

    await POST('/sales-shipments/submit', { shipmentId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    let doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "SalesShipment" WHERE "id"=$1`, [shipmentId]);
    expect(doc).toEqual({ status: 'DRAFT', postedAt: null, postedByUserId: null });

    await POST('/sales-shipments/post', { shipmentId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(4);
    doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "SalesShipment" WHERE "id"=$1`, [shipmentId]);
    expect(doc.status).toBe('POSTED');
    expect(doc.postedByUserId).toBe(c.actorId);
    expect(doc.postedAt).toBeTruthy();

    const slRow = await scalar(`SELECT "movementId", "shippedQuantity"::text AS qty FROM "SalesShipmentLine" WHERE "id"=$1`, [sl.body.id]);
    expect(slRow.movementId).toBeTruthy();
    expect(slRow.qty).toBe('6.000000');
    const mv = await scalar(`SELECT "movementType"::text AS t, "quantity"::text AS q, "sourceWarehouseId", "sourceLocationId", "destinationWarehouseId", "businessReferenceType" AS ref FROM "StockMovement" WHERE "id"=$1`, [slRow.movementId]);
    expect(mv).toEqual({
      t: 'ISSUE', q: '6.000000', sourceWarehouseId: c.wh, sourceLocationId: c.loc,
      destinationWarehouseId: null, ref: 'SALES_SHIPMENT',
    });

    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [soLineId])).q).toBe('6.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('SHIPPED');

    const dup = await POST('/sales-shipments/post', { shipmentId }, c.token);
    expect(dup.status).toBe(400);
    expect(dup.body.error?.code ?? dup.body.code).toBeTruthy();
    expect(await bal(c.org.id, c.productId)).toBe(4);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId"=$2 AND "reversalOfMovementId" IS NULL`, [c.org.id, shipmentId])).toBe(1);

    await POST('/sales-shipments/reverse', { shipmentId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    const reversed = await scalar(`SELECT "status"::text AS s, "reversedByUserId" FROM "SalesShipment" WHERE "id"=$1`, [shipmentId]);
    expect(reversed.s).toBe('REVERSED');
    expect(reversed.reversedByUserId).toBe(c.actorId);
    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [soLineId])).q).toBe('0.000000');
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "reversalOfMovementId"=$2`, [c.org.id, slRow.movementId])).toBe(1);
    expect((await POST('/sales-shipments/reverse', { shipmentId }, c.token)).status).toBe(400);
  });

  it('Sales partial shipments accumulate and over-shipment is rejected', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '8' }]);
    const soLineId = so.soLineIds[0];

    await postShipment(c, { soId: so.soId, soLineId, qty: '3' });
    expect(await bal(c.org.id, c.productId)).toBe(7);
    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [soLineId])).q).toBe('3.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('PARTIALLY_SHIPPED');

    // Over-shipment (3 shipped + 6 > 8 ordered) is rejected at posting, with no balance or document changes.
    const over = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-OVER' }, c.token).expect(201);
    const overLine = await POST('/sales-shipments/lines', {
      shipmentId: over.body.id, salesOrderLineId: soLineId, lineNo: 1, shippedQuantity: '6',
    }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId: over.body.id }, c.token).expect(201);
    const overPost = await POST('/sales-shipments/post', { shipmentId: over.body.id }, c.token);
    expect(overPost.status).toBe(400);
    expect(overPost.body.error?.code ?? overPost.body.code).toBeTruthy();
    expect(await bal(c.org.id, c.productId)).toBe(7);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesShipment" WHERE "id"=$1`, [over.body.id])).s).toBe('DRAFT');
    expect((await scalar(`SELECT "movementId" FROM "SalesShipmentLine" WHERE "id"=$1`, [overLine.body.id])).movementId).toBeNull();
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId"=$2`, [c.org.id, over.body.id])).toBe(0);
    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [soLineId])).q).toBe('3.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('PARTIALLY_SHIPPED');

    await postShipment(c, { soId: so.soId, soLineId, qty: '5' });
    expect(await bal(c.org.id, c.productId)).toBe(2);
    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [soLineId])).q).toBe('8.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('SHIPPED');
  });

  it('Sales over-shipment within tolerance succeeds, beyond tolerance is rejected', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '5', tolerance: '1' }]);
    const soLineId = so.soLineIds[0];

    await postShipment(c, { soId: so.soId, soLineId, qty: '6' });
    expect(await bal(c.org.id, c.productId)).toBe(4);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('SHIPPED');

    const extra = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-EXTRA' }, c.token);
    // SO is SHIPPED: creating another shipment is rejected.
    expect(extra.status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(4);
  });

  it('Sales shipment insufficient stock is rejected and leaves no movement or document change', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '3' });
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '5' }]);
    const soLineId = so.soLineIds[0];

    const shipmentId = (await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-INSUF' }, c.token).expect(201)).body.id as string;
    const sl = await POST('/sales-shipments/lines', {
      shipmentId, salesOrderLineId: soLineId, lineNo: 1, shippedQuantity: '5',
    }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId }, c.token).expect(201);

    const res = await POST('/sales-shipments/post', { shipmentId }, c.token);
    expect(res.status).toBe(400);
    expect(res.body.error?.code ?? res.body.code).toBeTruthy();
    expect(await bal(c.org.id, c.productId)).toBe(3);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesShipment" WHERE "id"=$1`, [shipmentId])).s).toBe('DRAFT');
    expect((await scalar(`SELECT "movementId" FROM "SalesShipmentLine" WHERE "id"=$1`, [sl.body.id])).movementId).toBeNull();
    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [soLineId])).q).toBe('0.000000');
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('APPROVED');
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId"=$2`, [c.org.id, shipmentId])).toBe(0);
  });

  it('Sales shipment validation, duplicate document, mismatched SO line and invalid transitions are rejected', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });

    // Cannot ship against a DRAFT sales order.
    const draftSo = await POST('/sales-orders', {
      customerId: c.customerId, soNumber: uniq('SO-DRAFT'),
      lines: [{ productId: c.productId, orderedQuantity: '1', overShipmentTolerance: '0', sourceWarehouseId: c.wh, sourceStorageLocationId: c.loc }],
    }, c.token).expect(201);
    expect((await POST('/sales-shipments', { salesOrderId: draftSo.body.id, shipmentNumber: 'SHP-DRAFT-SO' }, c.token)).status).toBe(400);

    const so = await approvedSo(c, [{ productId: c.productId, ordered: '5' }]);
    const otherSo = await approvedSo(c, [{ productId: c.productId, ordered: '2' }]);

    const shipment = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-T' }, c.token).expect(201);
    const shipmentId = shipment.body.id as string;
    expect((await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-T' }, c.token)).status).toBe(409);

    // Empty submit/post rejected.
    expect((await POST('/sales-shipments/submit', { shipmentId }, c.token)).status).toBe(400);
    expect((await POST('/sales-shipments/post', { shipmentId }, c.token)).status).toBe(400);

    // Invalid quantities / source state / identifiers.
    for (const q of ['0', '-1', 'abc', '']) {
      const bad = await POST('/sales-shipments/lines', {
        shipmentId, salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: q,
      }, c.token);
      expect(bad.status).toBe(400);
    }
    expect((await POST('/sales-shipments/lines', {
      shipmentId, salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: '1', sourceState: 'QUARANTINED',
    }, c.token)).status).toBe(400);
    expect((await POST('/sales-shipments/lines', {
      shipmentId, salesOrderLineId: otherSo.soLineIds[0], lineNo: 1, shippedQuantity: '1',
    }, c.token)).status).toBe(400);
    expect((await POST('/sales-shipments/lines', {
      shipmentId: 'not-a-uuid', salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: '1',
    }, c.token)).status).toBe(400);

    await POST('/sales-shipments/lines', {
      shipmentId, salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: '5',
    }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId }, c.token).expect(201);
    await POST('/sales-shipments/post', { shipmentId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(5);

    // Posted shipment immutable.
    expect((await POST('/sales-shipments/lines', {
      shipmentId, salesOrderLineId: so.soLineIds[0], lineNo: 2, shippedQuantity: '1',
    }, c.token)).status).toBe(400);
    expect((await POST('/sales-shipments/submit', { shipmentId }, c.token)).status).toBe(400);
    expect((await POST('/sales-shipments/post', { shipmentId }, c.token)).status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(5);

    // Reversed shipment is terminal.
    await POST('/sales-shipments/reverse', { shipmentId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect((await POST('/sales-shipments/submit', { shipmentId }, c.token)).status).toBe(400);
    expect((await POST('/sales-shipments/post', { shipmentId }, c.token)).status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(10);
  });

  it('Sales multi-line shipment posting is atomic: one short line rolls back all consumption', async () => {
    const c = await makeOrg();
    const p2 = await newProduct(c);
    await receiveStock(c, { productId: c.productId, qty: '10' });
    await receiveStock(c, { productId: p2, qty: '2' });
    const so = await approvedSo(c, [
      { productId: c.productId, ordered: '5' },
      { productId: p2, ordered: '5' },
    ]);

    const shipment = await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-MULTI' }, c.token).expect(201);
    const shipmentId = shipment.body.id as string;
    const sl1 = await POST('/sales-shipments/lines', { shipmentId, salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: '5' }, c.token).expect(201);
    const sl2 = await POST('/sales-shipments/lines', { shipmentId, salesOrderLineId: so.soLineIds[1], lineNo: 2, shippedQuantity: '5' }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId }, c.token).expect(201);

    const res = await POST('/sales-shipments/post', { shipmentId }, c.token);
    expect(res.status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(10);
    expect(await bal(c.org.id, p2)).toBe(2);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesShipment" WHERE "id"=$1`, [shipmentId])).s).toBe('DRAFT');
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId"=$2`, [c.org.id, shipmentId])).toBe(0);
    expect((await scalar(`SELECT "movementId" FROM "SalesShipmentLine" WHERE "id"=$1`, [sl1.body.id])).movementId).toBeNull();
    expect((await scalar(`SELECT "movementId" FROM "SalesShipmentLine" WHERE "id"=$1`, [sl2.body.id])).movementId).toBeNull();
    expect(await count(`SELECT count(*)::int AS n FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "id" = ANY($2::uuid[]) AND "shippedQuantity" <> 0`, [c.org.id, so.soLineIds])).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('APPROVED');
  });

  it('concurrent posting of the same shipment consumes stock exactly once', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '6' }]);
    const shipmentId = (await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-CONC' }, c.token).expect(201)).body.id as string;
    await POST('/sales-shipments/lines', { shipmentId, salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: '6' }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId }, c.token).expect(201);

    const [r1, r2] = await Promise.all([
      POST('/sales-shipments/post', { shipmentId }, c.token),
      POST('/sales-shipments/post', { shipmentId }, c.token),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 400]);
    expect(await bal(c.org.id, c.productId)).toBe(4);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId"=$2 AND "reversalOfMovementId" IS NULL`, [c.org.id, shipmentId])).toBe(1);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesShipment" WHERE "id"=$1`, [shipmentId])).s).toBe('POSTED');
    expect((await scalar(`SELECT "shippedQuantity"::text AS q FROM "SalesOrderLine" WHERE "id"=$1`, [so.soLineIds[0]])).q).toBe('6.000000');
  });

  it('concurrent inventory consumption across two shipments: only one succeeds when stock is insufficient for both', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });
    const so1 = await approvedSo(c, [{ productId: c.productId, ordered: '7' }]);
    const so2 = await approvedSo(c, [{ productId: c.productId, ordered: '7' }]);
    const sh1 = (await POST('/sales-shipments', { salesOrderId: so1.soId, shipmentNumber: 'SHP-RACE-1' }, c.token).expect(201)).body.id as string;
    const sh2 = (await POST('/sales-shipments', { salesOrderId: so2.soId, shipmentNumber: 'SHP-RACE-2' }, c.token).expect(201)).body.id as string;
    await POST('/sales-shipments/lines', { shipmentId: sh1, salesOrderLineId: so1.soLineIds[0], lineNo: 1, shippedQuantity: '7' }, c.token).expect(201);
    await POST('/sales-shipments/lines', { shipmentId: sh2, salesOrderLineId: so2.soLineIds[0], lineNo: 1, shippedQuantity: '7' }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId: sh1 }, c.token).expect(201);
    await POST('/sales-shipments/submit', { shipmentId: sh2 }, c.token).expect(201);

    const [r1, r2] = await Promise.all([
      POST('/sales-shipments/post', { shipmentId: sh1 }, c.token),
      POST('/sales-shipments/post', { shipmentId: sh2 }, c.token),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 400]);
    expect(await bal(c.org.id, c.productId)).toBe(3);
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SALES_SHIPMENT' AND "businessReferenceId" = ANY($2::text[])`, [c.org.id, [sh1, sh2]])).toBe(1);
    const docStates = await owner.query(`SELECT "id", "status"::text AS s FROM "SalesShipment" WHERE "id" = ANY($1::uuid[])`, [[sh1, sh2]]);
    expect(docStates.rows.map((r: any) => r.s).sort()).toEqual(['DRAFT', 'POSTED']);
    expect(await count(`SELECT count(*)::int AS n FROM "SalesOrder" WHERE "organizationId"=$1 AND "id" = ANY($2::uuid[]) AND "status" = 'SHIPPED'`, [c.org.id, [so1.soId, so2.soId]])).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM "SalesOrder" WHERE "organizationId"=$1 AND "id" = ANY($2::uuid[]) AND "status" = 'APPROVED'`, [c.org.id, [so1.soId, so2.soId]])).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 3. RETURNS
  // -------------------------------------------------------------------------

  it('Customer return full E2E via HTTP: line/submit/post restores stock; over-return rejected; reverse removes stock', async () => {
    const c = await makeOrg();
    await receiveStock(c, { productId: c.productId, qty: '10' });
    const so = await approvedSo(c, [{ productId: c.productId, ordered: '5' }]);
    const sh = await postShipment(c, { soId: so.soId, soLineId: so.soLineIds[0], qty: '5' });
    expect(await bal(c.org.id, c.productId)).toBe(5);

    const cr = await POST('/customer-returns', { salesOrderId: so.soId, returnNumber: 'CR-1' }, c.token).expect(201);
    const crId = cr.body.id as string;
    const listed = (await GET('/customer-returns', c.token).expect(200)).body.items.find((x: any) => x.id === crId);
    expect(listed.status).toBe('DRAFT');
    expect(listed.lines).toEqual([]);

    // Invalid transitions and inputs.
    expect((await POST('/customer-returns/submit', { customerReturnId: crId }, c.token)).status).toBe(400);
    expect((await POST('/customer-returns/post', { customerReturnId: crId }, c.token)).status).toBe(400);
    expect((await POST('/customer-returns/reverse', { customerReturnId: crId }, c.token)).status).toBe(400);
    for (const q of ['0', '-1', 'abc', '']) {
      const bad = await POST('/customer-returns/lines', {
        customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: q,
      }, c.token);
      expect(bad.status).toBe(400);
    }
    expect((await POST('/customer-returns', { salesOrderId: so.soId, returnNumber: 'CR-1' }, c.token)).status).toBe(409);

    const crl = await POST('/customer-returns/lines', {
      customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '3',
    }, c.token).expect(201);

    await POST('/customer-returns/submit', { customerReturnId: crId }, c.token).expect(201);
    // Submit is an audit marker only: status stays DRAFT and stock does not move.
    let doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "CustomerReturn" WHERE "id"=$1`, [crId]);
    expect(doc).toEqual({ status: 'DRAFT', postedAt: null, postedByUserId: null });
    expect(await bal(c.org.id, c.productId)).toBe(5);

    await POST('/customer-returns/post', { customerReturnId: crId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(8);
    doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "CustomerReturn" WHERE "id"=$1`, [crId]);
    expect(doc.status).toBe('POSTED');
    expect(doc.postedByUserId).toBe(c.actorId);
    expect(doc.postedAt).toBeTruthy();

    const crLine = await scalar(`SELECT "movementId" FROM "CustomerReturnLine" WHERE "id"=$1`, [crl.body.id]);
    expect(crLine.movementId).toBeTruthy();
    const mv = await scalar(`SELECT "movementType"::text AS t, "quantity"::text AS q, "destinationWarehouseId", "destinationLocationId", "businessReferenceType" AS ref FROM "StockMovement" WHERE "id"=$1`, [crLine.movementId]);
    expect(mv).toEqual({
      t: 'CUSTOMER_RETURN', q: '3.000000', destinationWarehouseId: c.wh,
      destinationLocationId: c.loc, ref: 'CUSTOMER_RETURN',
    });

    // Duplicate post and adding lines after posting are rejected.
    expect((await POST('/customer-returns/post', { customerReturnId: crId }, c.token)).status).toBe(400);
    expect((await POST('/customer-returns/lines', {
      customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 2, returnedQuantity: '1',
    }, c.token)).status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(8);

    // Over-return (3 already posted + 3 returned > 5 shipped) is rejected at posting with no side effects.
    const cr2 = await POST('/customer-returns', { salesOrderId: so.soId, returnNumber: 'CR-2' }, c.token).expect(201);
    const cr2Id = cr2.body.id as string;
    const cr2l = await POST('/customer-returns/lines', {
      customerReturnId: cr2Id, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '3',
    }, c.token).expect(201);
    await POST('/customer-returns/submit', { customerReturnId: cr2Id }, c.token).expect(201);
    const over = await POST('/customer-returns/post', { customerReturnId: cr2Id }, c.token);
    expect(over.status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(8);
    expect((await scalar(`SELECT "status"::text AS s FROM "CustomerReturn" WHERE "id"=$1`, [cr2Id])).s).toBe('DRAFT');
    expect((await scalar(`SELECT "movementId" FROM "CustomerReturnLine" WHERE "id"=$1`, [cr2l.body.id])).movementId).toBeNull();
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='CUSTOMER_RETURN' AND "businessReferenceId"=$2`, [c.org.id, cr2Id])).toBe(0);

    // Reversing CR-1 removes the returned stock and frees the shipped-quantity guard.
    await POST('/customer-returns/reverse', { customerReturnId: crId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(5);
    const rev = await scalar(`SELECT "status"::text AS s, "reversedByUserId", "reversedAt" FROM "CustomerReturn" WHERE "id"=$1`, [crId]);
    expect(rev.s).toBe('REVERSED');
    expect(rev.reversedByUserId).toBe(c.actorId);
    expect(rev.reversedAt).toBeTruthy();
    expect((await POST('/customer-returns/reverse', { customerReturnId: crId }, c.token)).status).toBe(400);
    expect((await POST('/customer-returns/post', { customerReturnId: crId }, c.token)).status).toBe(400);

    // CR-2 is now postable because CR-1 was reversed.
    await POST('/customer-returns/post', { customerReturnId: cr2Id }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(8);
    expect((await scalar(`SELECT "status"::text AS s FROM "CustomerReturn" WHERE "id"=$1`, [cr2Id])).s).toBe('POSTED');
  });

  it('Supplier return full E2E via HTTP: line/submit/post removes stock and updates PO line; over-return rejected; reverse restores', async () => {
    const c = await makeOrg();
    const { poId, polId, grnLineId } = await receiveStock(c, { productId: c.productId, qty: '6', ordered: '10' });
    expect(await bal(c.org.id, c.productId)).toBe(6);
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('PARTIALLY_RECEIVED');

    // Cannot create a supplier return against a DRAFT PO.
    const draft = await draftPo(c, [{ productId: c.productId, ordered: '5' }]);
    expect((await POST('/supplier-returns', { purchaseOrderId: draft.poId, returnNumber: 'SR-DRAFT' }, c.token)).status).toBe(400);

    const sr = await POST('/supplier-returns', { purchaseOrderId: poId, returnNumber: 'SR-1' }, c.token).expect(201);
    const srId = sr.body.id as string;
    const listed = (await GET('/supplier-returns', c.token).expect(200)).body.items.find((x: any) => x.id === srId);
    expect(listed.status).toBe('DRAFT');
    expect(listed.lines).toEqual([]);

    expect((await POST('/supplier-returns/submit', { supplierReturnId: srId }, c.token)).status).toBe(400);
    expect((await POST('/supplier-returns/post', { supplierReturnId: srId }, c.token)).status).toBe(400);
    expect((await POST('/supplier-returns/reverse', { supplierReturnId: srId }, c.token)).status).toBe(400);
    for (const q of ['0', '-1', 'abc', '']) {
      const bad = await POST('/supplier-returns/lines', {
        supplierReturnId: srId, purchaseOrderLineId: polId, goodsReceiptLineId: grnLineId, lineNo: 1, returnedQuantity: q,
      }, c.token);
      expect(bad.status).toBe(400);
    }
    expect((await POST('/supplier-returns', { purchaseOrderId: poId, returnNumber: 'SR-1' }, c.token)).status).toBe(409);

    // PO line from another PO rejected.
    const other = await approvedPo(c, [{ productId: c.productId, ordered: '5' }]);
    expect((await POST('/supplier-returns/lines', {
      supplierReturnId: srId, purchaseOrderLineId: other.polIds[0], goodsReceiptLineId: grnLineId, lineNo: 1, returnedQuantity: '1',
    }, c.token)).status).toBe(400);

    const srl = await POST('/supplier-returns/lines', {
      supplierReturnId: srId, purchaseOrderLineId: polId, goodsReceiptLineId: grnLineId, lineNo: 1, returnedQuantity: '2',
    }, c.token).expect(201);
    await POST('/supplier-returns/submit', { supplierReturnId: srId }, c.token).expect(201);
    let doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "SupplierReturn" WHERE "id"=$1`, [srId]);
    expect(doc).toEqual({ status: 'DRAFT', postedAt: null, postedByUserId: null });
    expect(await bal(c.org.id, c.productId)).toBe(6);

    await POST('/supplier-returns/post', { supplierReturnId: srId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(4);
    doc = await scalar(`SELECT "status"::text AS status, "postedAt", "postedByUserId" FROM "SupplierReturn" WHERE "id"=$1`, [srId]);
    expect(doc.status).toBe('POSTED');
    expect(doc.postedByUserId).toBe(c.actorId);
    expect(doc.postedAt).toBeTruthy();

    const srLine = await scalar(`SELECT "movementId" FROM "SupplierReturnLine" WHERE "id"=$1`, [srl.body.id]);
    expect(srLine.movementId).toBeTruthy();
    const mv = await scalar(`SELECT "movementType"::text AS t, "quantity"::text AS q, "sourceWarehouseId", "sourceLocationId", "destinationWarehouseId", "businessReferenceType" AS ref FROM "StockMovement" WHERE "id"=$1`, [srLine.movementId]);
    expect(mv).toEqual({
      t: 'SUPPLIER_RETURN', q: '2.000000', sourceWarehouseId: c.wh, sourceLocationId: c.loc,
      destinationWarehouseId: null, ref: 'SUPPLIER_RETURN',
    });
    let pol = await scalar(`SELECT "receivedQuantity"::text AS r, "returnedQuantity"::text AS ret FROM "PurchaseOrderLine" WHERE "id"=$1`, [polId]);
    expect(pol).toEqual({ r: '6.000000', ret: '2.000000' });
    expect((await scalar(`SELECT "status"::text AS s FROM "PurchaseOrder" WHERE "id"=$1`, [poId])).s).toBe('PARTIALLY_RECEIVED');

    expect((await POST('/supplier-returns/post', { supplierReturnId: srId }, c.token)).status).toBe(400);
    expect((await POST('/supplier-returns/lines', {
      supplierReturnId: srId, purchaseOrderLineId: polId, goodsReceiptLineId: grnLineId, lineNo: 2, returnedQuantity: '1',
    }, c.token)).status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(4);

    // Over-return (2 returned + 5 > 6 received) rejected at posting with no side effects.
    const sr2 = await POST('/supplier-returns', { purchaseOrderId: poId, returnNumber: 'SR-2' }, c.token).expect(201);
    const sr2Id = sr2.body.id as string;
    const sr2l = await POST('/supplier-returns/lines', {
      supplierReturnId: sr2Id, purchaseOrderLineId: polId, goodsReceiptLineId: grnLineId, lineNo: 1, returnedQuantity: '5',
    }, c.token).expect(201);
    await POST('/supplier-returns/submit', { supplierReturnId: sr2Id }, c.token).expect(201);
    const over = await POST('/supplier-returns/post', { supplierReturnId: sr2Id }, c.token);
    expect(over.status).toBe(400);
    expect(await bal(c.org.id, c.productId)).toBe(4);
    expect((await scalar(`SELECT "status"::text AS s FROM "SupplierReturn" WHERE "id"=$1`, [sr2Id])).s).toBe('DRAFT');
    expect((await scalar(`SELECT "movementId" FROM "SupplierReturnLine" WHERE "id"=$1`, [sr2l.body.id])).movementId).toBeNull();
    expect(await count(`SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "businessReferenceType"='SUPPLIER_RETURN' AND "businessReferenceId"=$2`, [c.org.id, sr2Id])).toBe(0);

    // Reversal restores stock and the PO line returnedQuantity projection.
    await POST('/supplier-returns/reverse', { supplierReturnId: srId }, c.token).expect(201);
    expect(await bal(c.org.id, c.productId)).toBe(6);
    const rev = await scalar(`SELECT "status"::text AS s, "reversedByUserId" FROM "SupplierReturn" WHERE "id"=$1`, [srId]);
    expect(rev.s).toBe('REVERSED');
    expect(rev.reversedByUserId).toBe(c.actorId);
    pol = await scalar(`SELECT "receivedQuantity"::text AS r, "returnedQuantity"::text AS ret FROM "PurchaseOrderLine" WHERE "id"=$1`, [polId]);
    expect(pol).toEqual({ r: '6.000000', ret: '0.000000' });
    expect((await POST('/supplier-returns/reverse', { supplierReturnId: srId }, c.token)).status).toBe(400);
    expect((await POST('/supplier-returns/post', { supplierReturnId: srId }, c.token)).status).toBe(400);
  });

  // -------------------------------------------------------------------------
  // 4. TENANT ISOLATION
  // -------------------------------------------------------------------------

  it('cross-tenant isolation: another organization cannot read, mutate, submit, post, reverse or affect balances', async () => {
    const a = await makeOrg();
    // Stock 4 of 10 ordered so the PO stays PARTIALLY_RECEIVED and can accept new receipts.
    const po = await approvedPo(a, [{ productId: a.productId, ordered: '10' }]);
    await postGrn(a, { poId: po.poId, polId: po.polIds[0], qty: '4' });
    expect(await bal(a.org.id, a.productId)).toBe(4);
    const grnDraft = (await POST('/goods-receipts', { purchaseOrderId: po.poId, receiptNumber: 'GRN-A-DRAFT' }, a.token).expect(201)).body.id as string;
    const so = await approvedSo(a, [{ productId: a.productId, ordered: '5' }]);
    const shipDraft = (await POST('/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-A-DRAFT' }, a.token).expect(201)).body.id as string;

    const b = await makeOrg();

    // Reads are tenant-scoped.
    for (const path of ['/purchase-orders', '/goods-receipts', '/sales-orders', '/sales-shipments', '/customer-returns', '/supplier-returns']) {
      const res = await GET(path, b.token).expect(200);
      expect(res.body).toEqual({ items: [], nextCursor: null });
    }

    // Cross-tenant write attempts are rejected with 400/404 and no leakage of internals.
    const attempts = [
      ['/goods-receipts', { purchaseOrderId: po.poId, receiptNumber: 'GRN-B' }],
      ['/goods-receipts/lines', { goodsReceiptId: grnDraft, purchaseOrderLineId: po.polIds[0], lineNo: 1, receivedQuantity: '1' }],
      ['/goods-receipts/submit', { goodsReceiptId: grnDraft }],
      ['/goods-receipts/post', { goodsReceiptId: grnDraft }],
      ['/goods-receipts/reverse', { goodsReceiptId: grnDraft }],
      ['/sales-shipments', { salesOrderId: so.soId, shipmentNumber: 'SHP-B' }],
      ['/sales-shipments/lines', { shipmentId: shipDraft, salesOrderLineId: so.soLineIds[0], lineNo: 1, shippedQuantity: '1' }],
      ['/sales-shipments/submit', { shipmentId: shipDraft }],
      ['/sales-shipments/post', { shipmentId: shipDraft }],
      ['/sales-shipments/reverse', { shipmentId: shipDraft }],
      ['/customer-returns', { salesOrderId: so.soId, returnNumber: 'CR-B' }],
      ['/supplier-returns', { purchaseOrderId: po.poId, returnNumber: 'SR-B' }],
    ] as const;
    for (const [path, body] of attempts) {
      const res = await POST(path, body, b.token);
      expect([400, 404]).toContain(res.status);
      expect(JSON.stringify(res.body)).not.toMatch(/constraint|uuid|prisma|postgres|StockBalance/i);
    }

    // Org A state and balance are unchanged; no documents created in org B.
    expect(await bal(a.org.id, a.productId)).toBe(4);
    expect((await scalar(`SELECT "status"::text AS s FROM "GoodsReceipt" WHERE "id"=$1`, [grnDraft])).s).toBe('DRAFT');
    expect(await count(`SELECT count(*)::int AS n FROM "GoodsReceiptLine" WHERE "organizationId"=$1 AND "goodsReceiptId"=$2`, [a.org.id, grnDraft])).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesShipment" WHERE "id"=$1`, [shipDraft])).s).toBe('DRAFT');
    expect(await count(`SELECT count(*)::int AS n FROM "SalesShipmentLine" WHERE "organizationId"=$1 AND "salesShipmentId"=$2`, [a.org.id, shipDraft])).toBe(0);
    expect((await scalar(`SELECT "status"::text AS s FROM "SalesOrder" WHERE "id"=$1`, [so.soId])).s).toBe('APPROVED');
    expect(await count(`SELECT count(*)::int AS n FROM "GoodsReceipt" WHERE "organizationId"=$1`, [b.org.id])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM "SalesShipment" WHERE "organizationId"=$1`, [b.org.id])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM "CustomerReturn" WHERE "organizationId"=$1`, [b.org.id])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM "SupplierReturn" WHERE "organizationId"=$1`, [b.org.id])).toBe(0);
  });

  it('cross-tenant isolation for returns: another organization cannot record lines, submit, post or reverse', async () => {
    const a = await makeOrg();
    await receiveStock(a, { productId: a.productId, qty: '10' });
    const so = await approvedSo(a, [{ productId: a.productId, ordered: '5' }]);
    const sh = await postShipment(a, { soId: so.soId, soLineId: so.soLineIds[0], qty: '3' });
    const crId = (await POST('/customer-returns', { salesOrderId: so.soId, returnNumber: 'CR-A' }, a.token).expect(201)).body.id as string;
    await POST('/customer-returns/lines', { customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 1, returnedQuantity: '2' }, a.token).expect(201);

    const { poId, polId, grnLineId } = await receiveStock(a, { productId: a.productId, qty: '4', ordered: '6' });
    const srId = (await POST('/supplier-returns', { purchaseOrderId: poId, returnNumber: 'SR-A' }, a.token).expect(201)).body.id as string;
    await POST('/supplier-returns/lines', { supplierReturnId: srId, purchaseOrderLineId: polId, goodsReceiptLineId: grnLineId, lineNo: 1, returnedQuantity: '1' }, a.token).expect(201);
    const balanceBefore = await bal(a.org.id, a.productId); // 10 - 3 + 4 = 11

    const b = await makeOrg();
    const attempts = [
      ['/customer-returns/lines', { customerReturnId: crId, salesShipmentLineId: sh.shipmentLineId, lineNo: 2, returnedQuantity: '1' }],
      ['/customer-returns/submit', { customerReturnId: crId }],
      ['/customer-returns/post', { customerReturnId: crId }],
      ['/customer-returns/reverse', { customerReturnId: crId }],
      ['/supplier-returns/lines', { supplierReturnId: srId, purchaseOrderLineId: polId, goodsReceiptLineId: grnLineId, lineNo: 2, returnedQuantity: '1' }],
      ['/supplier-returns/submit', { supplierReturnId: srId }],
      ['/supplier-returns/post', { supplierReturnId: srId }],
      ['/supplier-returns/reverse', { supplierReturnId: srId }],
    ] as const;
    for (const [path, body] of attempts) {
      const res = await POST(path, body, b.token);
      expect([400, 404]).toContain(res.status);
    }
    expect(await bal(a.org.id, a.productId)).toBe(balanceBefore);
    expect(await count(`SELECT count(*)::int AS n FROM "CustomerReturnLine" WHERE "customerReturnId"=$1`, [crId])).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM "SupplierReturnLine" WHERE "supplierReturnId"=$1`, [srId])).toBe(1);
    expect((await scalar(`SELECT "status"::text AS s FROM "CustomerReturn" WHERE "id"=$1`, [crId])).s).toBe('DRAFT');
    expect((await scalar(`SELECT "status"::text AS s FROM "SupplierReturn" WHERE "id"=$1`, [srId])).s).toBe('DRAFT');

    // Org A can still post and reverse its own documents (B's attempts had no effect).
    await POST('/customer-returns/submit', { customerReturnId: crId }, a.token).expect(201);
    await POST('/customer-returns/post', { customerReturnId: crId }, a.token).expect(201);
    expect(await bal(a.org.id, a.productId)).toBe(balanceBefore + 2);
    await POST('/supplier-returns/submit', { supplierReturnId: srId }, a.token).expect(201);
    await POST('/supplier-returns/post', { supplierReturnId: srId }, a.token).expect(201);
    expect(await bal(a.org.id, a.productId)).toBe(balanceBefore + 1);
  });
});
