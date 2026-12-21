/**
 * S4 lifecycle closure HTTP slice: exposes already-proven DB functions for
 * PO/SO reject+cancel, BOM archive, inventory movement/transfer-group reversal
 * and reservation expiry. No schema changes.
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

const ALL_PERMS = [
  'products.read', 'products.manage',
  'warehouses.read', 'warehouses.manage',
  'inventory.read', 'inventory.create_movement', 'inventory.manage_reservations',
  'purchasing.read', 'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.approve_po', 'purchasing.receive_po', 'purchasing.cancel_po',
  'sales.read', 'sales.manage_customer', 'sales.create_order', 'sales.approve_order', 'sales.ship', 'sales.cancel_order',
  'manufacturing.read', 'manufacturing.manage_bom', 'manufacturing.manage_production',
  'returns.read', 'returns.manage_customer_return', 'returns.manage_supplier_return',
];

const previousThrottleLimit = process.env.AUTH_LOGIN_THROTTLE_LIMIT;
if (!previousThrottleLimit || Number(previousThrottleLimit) < 10000) {
  process.env.AUTH_LOGIN_THROTTLE_LIMIT = '100000';
}

describe('S4 lifecycle closure endpoints (integration)', () => {
  let owner: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  let seq = 0;
  const uniq = (p: string) => `${p}-${(++seq).toString(36).toUpperCase()}${Date.now().toString(36).slice(-4).toUpperCase()}`;

  const api = () => request(app.getHttpServer());
  const post = (path: string, body: Record<string, unknown>, token: string, key = randomUUID()) =>
    api().post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send(body);

  async function makeUser(orgId: string, perms: string[]) {
    const role = await createRole(owner, orgId);
    for (const p of perms) {
      await owner.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3)`, [orgId, role.id, p]);
    }
    const user = await createUser(owner, { organizationId: orgId, passwordHash: await hashPassword(password), status: 'ACTIVE' });
    await assignRole(owner, orgId, user.id, role.id);
    const email = (await owner.query(`SELECT email FROM "AppUser" WHERE id=$1`, [user.id])).rows[0].email as string;
    return { id: user.id, email };
  }

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    if (res.status !== 201) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.accessToken as string;
  }

  async function makeOrg() {
    const org = await createOrganization(owner);
    const creator = await makeUser(org.id, ALL_PERMS);
    const approver = await makeUser(org.id, ALL_PERMS);
    const noPerm = await makeUser(org.id, []);
    const token = await login(org.slug, creator.email);
    const tokenA = await login(org.slug, approver.email);
    const tokenNoPerm = await login(org.slug, noPerm.email);
    const site = await createSite(owner, org.id);
    const wh = await createWarehouse(owner, { organizationId: org.id, siteId: site.id });
    const zone = await getWarehouseZoneByCode(owner, org.id, wh.id, 'DEFAULT');
    const loc = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const loc2 = await createStorageLocation(owner, { organizationId: org.id, warehouseId: wh.id, warehouseZoneId: zone.id });
    const unit = (await post('/units', { code: uniq('U'), name: 'Unit' }, token).expect(201)).body;
    const product = (await post('/products', {
      sku: uniq('SKU'), name: 'Product', productType: 'FINISHED_GOOD', baseUnitId: unit.id,
      trackLots: false, trackSerials: false,
    }, token).expect(201)).body;
    const supplier = (await post('/suppliers', { code: uniq('SUP'), name: 'Supplier' }, token).expect(201)).body;
    const customer = (await post('/customers', { code: uniq('CUS'), name: 'Customer' }, token).expect(201)).body;
    return {
      org, creatorId: creator.id, approverId: approver.id,
      token, tokenA, tokenNoPerm,
      wh: wh.id as string, loc: loc.id as string, loc2: loc2.id as string,
      unitId: unit.id as string, productId: product.id as string,
      supplierId: supplier.id as string, customerId: customer.id as string,
    };
  }
  type Ctx = Awaited<ReturnType<typeof makeOrg>>;

  async function createPo(c: Ctx, lines = 1): Promise<string> {
    const po = (await post('/purchase-orders', { supplierId: c.supplierId, poNumber: uniq('PO') }, c.token).expect(201)).body;
    for (let i = 1; i <= lines; i++) {
      await post('/purchase-orders/lines', {
        purchaseOrderId: po.id, lineNo: i, productId: c.productId, orderedQuantity: '5', overReceiptTolerance: '0',
        warehouseId: c.wh, locationId: c.loc,
      }, c.token).expect(201);
    }
    return po.id as string;
  }

  async function receivePoStock(c: Ctx, qty: string): Promise<{ poId: string; moved: string }> {
    const poId = await createPo(c);
    const line = (await owner.query(
      `SELECT id FROM "PurchaseOrderLine" WHERE "purchaseOrderId"=$1 AND "organizationId"=$2`, [poId, c.org.id],
    )).rows[0] as { id: string };
    await post('/purchase-orders/submit', { purchaseOrderId: poId }, c.token).expect(201);
    await post('/purchase-orders/approve', { purchaseOrderId: poId }, c.tokenA).expect(201);
    const grn = (await post('/goods-receipts', { purchaseOrderId: poId, receiptNumber: uniq('GRN') }, c.token).expect(201)).body;
    await post('/goods-receipts/lines', {
      goodsReceiptId: grn.id, purchaseOrderLineId: line.id, lineNo: 1, receivedQuantity: qty,
    }, c.token).expect(201);
    await post('/goods-receipts/submit', { goodsReceiptId: grn.id }, c.token).expect(201);
    await post('/goods-receipts/post', { goodsReceiptId: grn.id }, c.token).expect(201);
    return { poId, moved: grn.id as string };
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

  it('purchase order reject/cancel wiring: SoD, transitions, receipts guard, idempotency, permissions, tenant', async () => {
    const c = await makeOrg();
    const poId = await createPo(c);
    await post('/purchase-orders/submit', { purchaseOrderId: poId }, c.token).expect(201);

    // SoD: creator has approve permission but cannot reject own submitted PO.
    await post('/purchase-orders/reject', { purchaseOrderId: poId }, c.token).expect(400);
    const statusAfterSod = (await owner.query(`SELECT status FROM "PurchaseOrder" WHERE id=$1`, [poId])).rows[0].status;
    expect(statusAfterSod).toBe('PENDING_APPROVAL');

    // No permission.
    await post('/purchase-orders/reject', { purchaseOrderId: poId }, c.tokenNoPerm).expect(403);
    await post('/purchase-orders/cancel', { purchaseOrderId: poId }, c.tokenNoPerm).expect(403);

    // Approver rejects -> DRAFT; idempotent replay returns same id.
    const rejectKey = randomUUID();
    const rejected = await post('/purchase-orders/reject', { purchaseOrderId: poId }, c.tokenA, rejectKey).expect(201);
    expect(rejected.body.id).toBe(poId);
    const replay = await post('/purchase-orders/reject', { purchaseOrderId: poId }, c.tokenA, rejectKey).expect(201);
    expect(replay.body.id).toBe(poId);
    const draftRow = (await owner.query(
      `SELECT status, "submittedAt", "approvedByUserId" FROM "PurchaseOrder" WHERE id=$1`, [poId],
    )).rows[0];
    expect(draftRow.status).toBe('DRAFT');
    expect(draftRow.submittedAt).toBeNull();
    expect(draftRow.approvedByUserId).toBeNull();

    // Same key, different PO -> payload mismatch (409).
    const otherPo = await createPo(c);
    await post('/purchase-orders/submit', { purchaseOrderId: poId }, c.token).expect(201);
    await post('/purchase-orders/submit', { purchaseOrderId: otherPo }, c.token).expect(201);
    const mismatchKey = randomUUID();
    await post('/purchase-orders/reject', { purchaseOrderId: poId }, c.tokenA, mismatchKey).expect(201);
    const mismatch = await post('/purchase-orders/reject', { purchaseOrderId: otherPo }, c.tokenA, mismatchKey);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    // Submit -> approve -> cancel; cancelled fields persisted; no double cancel.
    await post('/purchase-orders/submit', { purchaseOrderId: poId }, c.token).expect(201);
    await post('/purchase-orders/approve', { purchaseOrderId: poId }, c.tokenA).expect(201);
    const cancelled = await post('/purchase-orders/cancel', { purchaseOrderId: poId }, c.tokenA).expect(201);
    expect(cancelled.body.id).toBe(poId);
    const cancelledRow = (await owner.query(
      `SELECT status, "cancelledAt", "cancelledByUserId" FROM "PurchaseOrder" WHERE id=$1`, [poId],
    )).rows[0];
    expect(cancelledRow.status).toBe('CANCELLED');
    expect(cancelledRow.cancelledAt).toBeTruthy();
    expect(cancelledRow.cancelledByUserId).toBe(c.approverId);
    await post('/purchase-orders/cancel', { purchaseOrderId: poId }, c.tokenA).expect(400);

    // PO with posted receipt cannot be cancelled.
    const received = await receivePoStock(c, '2');
    const blocked = await post('/purchase-orders/cancel', { purchaseOrderId: received.poId }, c.tokenA);
    expect(blocked.status).toBe(400);
    expect((await owner.query(`SELECT status FROM "PurchaseOrder" WHERE id=$1`, [received.poId])).rows[0].status).toBe('PARTIALLY_RECEIVED');

    // DTO validation and cross-tenant rejection.
    await post('/purchase-orders/reject', { purchaseOrderId: 'bad' }, c.tokenA).expect(400);
    await post('/purchase-orders/cancel', { purchaseOrderId: otherPo, extra: true }, c.tokenA).expect(400);
    const b = await makeOrg();
    const bPo = await createPo(b);
    await post('/purchase-orders/submit', { purchaseOrderId: bPo }, b.token).expect(201);
    const cross = await post('/purchase-orders/reject', { purchaseOrderId: bPo }, c.tokenA);
    expect([400, 404]).toContain(cross.status);
    expect((await owner.query(`SELECT status FROM "PurchaseOrder" WHERE id=$1`, [bPo])).rows[0].status).toBe('PENDING_APPROVAL');
  });

  it('sales order reject/cancel wiring: SoD, transitions, idempotency, permissions, cross-tenant', async () => {
    const c = await makeOrg();
    const createSo = async () => {
      const so = (await post('/sales-orders', {
        customerId: c.customerId, soNumber: uniq('SO'),
        lines: [{ productId: c.productId, orderedQuantity: '2', sourceWarehouseId: c.wh, sourceStorageLocationId: c.loc }],
      }, c.token).expect(201)).body;
      return so.id as string;
    };
    const soId = await createSo();
    await post('/sales-orders/submit', { salesOrderId: soId }, c.token).expect(201);

    await post('/sales-orders/reject', { salesOrderId: soId }, c.token).expect(400); // SoD
    await post('/sales-orders/reject', { salesOrderId: soId }, c.tokenNoPerm).expect(403);
    await post('/sales-orders/cancel', { salesOrderId: soId }, c.tokenNoPerm).expect(403);

    const key = randomUUID();
    const rejected = await post('/sales-orders/reject', { salesOrderId: soId }, c.tokenA, key).expect(201);
    expect(rejected.body.id).toBe(soId);
    const replay = await post('/sales-orders/reject', { salesOrderId: soId }, c.tokenA, key).expect(201);
    expect(replay.body.id).toBe(soId);
    const row = (await owner.query(
      `SELECT status, "submittedAt", "approvedByUserId" FROM "SalesOrder" WHERE id=$1`, [soId],
    )).rows[0];
    expect(row.status).toBe('DRAFT');
    expect(row.submittedAt).toBeNull();

    await post('/sales-orders/submit', { salesOrderId: soId }, c.token).expect(201);
    await post('/sales-orders/approve', { salesOrderId: soId }, c.tokenA).expect(201);
    const cancelled = await post('/sales-orders/cancel', { salesOrderId: soId }, c.tokenA).expect(201);
    expect(cancelled.body.id).toBe(soId);
    const cancelledRow = (await owner.query(
      `SELECT status, "cancelledAt", "cancelledByUserId" FROM "SalesOrder" WHERE id=$1`, [soId],
    )).rows[0];
    expect(cancelledRow.status).toBe('CANCELLED');
    expect(cancelledRow.cancelledAt).toBeTruthy();
    expect(cancelledRow.cancelledByUserId).toBe(c.approverId);
    await post('/sales-orders/cancel', { salesOrderId: soId }, c.tokenA).expect(400);

    await post('/sales-orders/reject', { salesOrderId: 'bad' }, c.tokenA).expect(400);
    await post('/sales-orders/cancel', { salesOrderId: soId, unexpected: 1 }, c.tokenA).expect(400);

    const b = await makeOrg();
    const bSo = (await post('/sales-orders', {
      customerId: b.customerId, soNumber: uniq('SO'),
      lines: [{ productId: b.productId, orderedQuantity: '1', sourceWarehouseId: b.wh, sourceStorageLocationId: b.loc }],
    }, b.token).expect(201)).body.id as string;
    await post('/sales-orders/submit', { salesOrderId: bSo }, b.token).expect(201);
    const cross = await post('/sales-orders/cancel', { salesOrderId: bSo }, c.tokenA);
    expect([400, 404]).toContain(cross.status);
    expect((await owner.query(`SELECT status FROM "SalesOrder" WHERE id=$1`, [bSo])).rows[0].status).toBe('PENDING_APPROVAL');
  });

  it('BOM archive wiring: active-only, idempotency, actor mismatch, permissions, tenant, DTO', async () => {
    const c = await makeOrg();
    const comp = (await post('/products', {
      sku: uniq('CMP'), name: 'Component', productType: 'RAW_MATERIAL', baseUnitId: c.unitId,
      trackLots: false, trackSerials: false,
    }, c.token).expect(201)).body;
    const bom = (await post('/manufacturing/boms', {
      bomNumber: uniq('BOM'), productId: c.productId, outputQuantity: '1',
    }, c.token).expect(201)).body;
    await post('/manufacturing/boms/lines', {
      bomId: bom.id, lineNo: 1, componentProductId: comp.id, quantity: '2',
    }, c.token).expect(201);

    // Draft BOM cannot be archived.
    await post('/manufacturing/boms/archive', { bomId: bom.id }, c.token).expect(400);
    await post('/manufacturing/boms/activate', { bomId: bom.id }, c.token).expect(201);
    await post('/manufacturing/boms/archive', { bomId: bom.id }, c.tokenNoPerm).expect(403);

    const key = randomUUID();
    const archived = await post('/manufacturing/boms/archive', { bomId: bom.id }, c.token, key).expect(201);
    expect(archived.body.id).toBe(bom.id);
    const replay = await post('/manufacturing/boms/archive', { bomId: bom.id }, c.token, key).expect(201);
    expect(replay.body.id).toBe(bom.id);
    const row = (await owner.query(`SELECT status, "archivedAt" FROM "BillOfMaterial" WHERE id=$1`, [bom.id])).rows[0];
    expect(row.status).toBe('ARCHIVED');
    expect(row.archivedAt).toBeTruthy();
    // Actor mismatch with the same completed key.
    const mismatch = await post('/manufacturing/boms/archive', { bomId: bom.id }, c.tokenA, key);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_ACTOR_MISMATCH');
    // Already archived -> reject with a new key.
    await post('/manufacturing/boms/archive', { bomId: bom.id }, c.token).expect(400);

    await post('/manufacturing/boms/archive', { bomId: 'bad' }, c.token).expect(400);
    await post('/manufacturing/boms/archive', { bomId: bom.id, extra: 1 }, c.token).expect(400);

    const b = await makeOrg();
    const bComp = (await post('/products', {
      sku: uniq('CMP'), name: 'Component B', productType: 'RAW_MATERIAL', baseUnitId: b.unitId,
      trackLots: false, trackSerials: false,
    }, b.token).expect(201)).body;
    const bBom = (await post('/manufacturing/boms', {
      bomNumber: uniq('BOM'), productId: b.productId, outputQuantity: '1',
    }, b.token).expect(201)).body;
    await post('/manufacturing/boms/lines', {
      bomId: bBom.id, lineNo: 1, componentProductId: bComp.id, quantity: '1',
    }, b.token).expect(201);
    await post('/manufacturing/boms/activate', { bomId: bBom.id }, b.token).expect(201);
    const cross = await post('/manufacturing/boms/archive', { bomId: bBom.id }, c.token);
    expect([400, 404]).toContain(cross.status);
    expect((await owner.query(`SELECT status FROM "BillOfMaterial" WHERE id=$1`, [bBom.id])).rows[0].status).toBe('ACTIVE');
  });

  it('inventory reversal, transfer-group reversal and reservation expiry wiring: ledger effects, idempotency, tenant', async () => {
    const c = await makeOrg();
    const receipt = (await post('/inventory/movements/post', {
      movementType: 'RECEIPT', quantity: '5', productId: c.productId,
      destinationWarehouseId: c.wh, destinationLocationId: c.loc, destinationState: 'ON_HAND',
    }, c.token).expect(201)).body;
    const bal = async (locId: string) => Number((await owner.query(
      `SELECT COALESCE(SUM("onHandQuantity"), 0)::text AS q FROM "StockBalance"
       WHERE "organizationId"=$1 AND "productId"=$2 AND "storageLocationId"=$3`,
      [c.org.id, c.productId, locId],
    )).rows[0].q);

    // Reverse single movement.
    await post('/inventory/movements/reverse', { movementId: receipt.id }, c.tokenNoPerm).expect(403);
    const revKey = randomUUID();
    const rev = await post('/inventory/movements/reverse', { movementId: receipt.id }, c.token, revKey).expect(201);
    expect(rev.body.id).toBeTruthy();
    const revReplay = await post('/inventory/movements/reverse', { movementId: receipt.id }, c.token, revKey).expect(201);
    expect(revReplay.body.id).toBe(rev.body.id);
    expect(await bal(c.loc)).toBe(0);
    const revRow = (await owner.query(
      `SELECT "movementType", "reversalOfMovementId" FROM "StockMovement" WHERE id=$1 AND "organizationId"=$2`,
      [rev.body.id, c.org.id],
    )).rows[0];
    expect(revRow.movementType).toBe('REVERSAL');
    expect(revRow.reversalOfMovementId).toBe(receipt.id);
    await post('/inventory/movements/reverse', { movementId: 'bad' }, c.token).expect(400);
    await post('/inventory/movements/reverse', { movementId: receipt.id, extra: true }, c.token).expect(400);

    // Re-stock and transfer group out/in, then reverse group atomically.
    await post('/inventory/movements/post', {
      movementType: 'RECEIPT', quantity: '5', productId: c.productId,
      destinationWarehouseId: c.wh, destinationLocationId: c.loc, destinationState: 'ON_HAND',
    }, c.token).expect(201);
    const group = randomUUID();
    const out = (await post('/inventory/movements/post', {
      movementType: 'TRANSFER_OUT', quantity: '3', productId: c.productId,
      sourceWarehouseId: c.wh, sourceLocationId: c.loc, sourceState: 'ON_HAND', transferGroupId: group,
    }, c.token).expect(201)).body;
    const inn = (await post('/inventory/movements/post', {
      movementType: 'TRANSFER_IN', quantity: '3', productId: c.productId,
      destinationWarehouseId: c.wh, destinationLocationId: c.loc2, destinationState: 'ON_HAND', transferGroupId: group,
    }, c.token).expect(201)).body;
    expect(await bal(c.loc)).toBe(2);
    expect(await bal(c.loc2)).toBe(3);
    await post('/inventory/transfer-groups/reverse', { transferGroupId: group }, c.tokenNoPerm).expect(403);
    const groupKey = randomUUID();
    const undone = await post('/inventory/transfer-groups/reverse', { transferGroupId: group }, c.token, groupKey).expect(201);
    expect(Array.isArray(undone.body.ids)).toBe(true);
    expect(undone.body.ids).toHaveLength(2);
    const undoneReplay = await post('/inventory/transfer-groups/reverse', { transferGroupId: group }, c.token, groupKey).expect(201);
    expect(undoneReplay.body.ids).toEqual(undone.body.ids);
    expect(await bal(c.loc)).toBe(5);
    expect(await bal(c.loc2)).toBe(0);
    const revCount = Number((await owner.query(
      `SELECT count(*)::int AS n FROM "StockMovement" WHERE "organizationId"=$1 AND "reversalOfMovementId" IN ($2,$3)`,
      [c.org.id, out.id, inn.id],
    )).rows[0].n);
    expect(revCount).toBe(2);

    // Reservation expiry: create future reservation, force due, then expire.
    const resv = (await post('/inventory/reservations', {
      productId: c.productId, warehouseId: c.wh, locationId: c.loc,
      quantity: '1', expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    }, c.token).expect(201)).body;
    await owner.query(
      `UPDATE "StockReservation" SET "expiresAt" = clock_timestamp() - interval '1 minute' WHERE id=$1 AND "organizationId"=$2`,
      [resv.id, c.org.id],
    );
    await api().post('/api/v1/inventory/reservations/expire').set('Authorization', `Bearer ${c.tokenNoPerm}`).set('Idempotency-Key', randomUUID()).expect(403);
    const expKey = randomUUID();
    const expired = await api().post('/api/v1/inventory/reservations/expire').set('Authorization', `Bearer ${c.token}`).set('Idempotency-Key', expKey).expect(201);
    expect(expired.body.expiredCount).toBe(1);
    const expiredReplay = await api().post('/api/v1/inventory/reservations/expire').set('Authorization', `Bearer ${c.token}`).set('Idempotency-Key', expKey).expect(201);
    expect(expiredReplay.body.expiredCount).toBe(1);
    const resvRow = (await owner.query(`SELECT status FROM "StockReservation" WHERE id=$1`, [resv.id])).rows[0];
    expect(resvRow.status).toBe('EXPIRED');
    const fresh = await api().post('/api/v1/inventory/reservations/expire').set('Authorization', `Bearer ${c.token}`).set('Idempotency-Key', randomUUID()).expect(201);
    expect(fresh.body.expiredCount).toBe(0);
    const expNoKey = await api().post('/api/v1/inventory/reservations/expire').set('Authorization', `Bearer ${c.token}`);
    expect(expNoKey.status).toBe(400);
    expect(expNoKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // Cross-tenant reversal attempt cannot affect org A.
    const b = await makeOrg();
    const otherRev = await post('/inventory/movements/reverse', { movementId: out.id }, b.token);
    expect([400, 404]).toContain(otherRev.status);
    const otherGroup = await post('/inventory/transfer-groups/reverse', { transferGroupId: group }, b.token);
    expect([400, 404]).toContain(otherGroup.status);
    expect(await bal(c.loc)).toBe(5);

    // Reversal of a stock-consuming issue must not go negative (guard).
    const issue = (await post('/inventory/movements/post', {
      movementType: 'ISSUE', quantity: '2', productId: c.productId,
      sourceWarehouseId: c.wh, sourceLocationId: c.loc, sourceState: 'ON_HAND',
    }, c.token).expect(201)).body;
    expect(await bal(c.loc)).toBe(3);
    const revIssue = await post('/inventory/movements/reverse', { movementId: issue.id }, c.token).expect(201);
    expect(revIssue.body.id).toBeTruthy();
    expect(await bal(c.loc)).toBe(5);
  });
});
