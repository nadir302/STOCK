// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool } from './helpers/db.js';
import {
  DB5_PERMISSIONS,
  addSalesOrderLine,
  approveSalesOrder,
  createActor,
  createCustomer,
  createSalesOrder,
  expectZeroReconciliation,
  hashPayload,
  key,
  setupInventoryOrg,
  submitSalesOrder,
} from './helpers/inventory.js';

describe('J1 add sales order line (runtime)', () => {
  let owner: Pool; let runtime: Pool;
  beforeAll(() => { owner = createOwnerPool(); runtime = createRuntimePool(); });
  afterAll(async () => { await runtime.end(); await owner.end(); });

  async function setupDraftSo() {
    const fx = await setupInventoryOrg(owner, { permissions: DB5_PERMISSIONS });
    const customerId = await createCustomer(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('cus'), hash: hashPayload({ c: 1 }), code: `CUS-${Math.random().toString(16).slice(2, 8)}`, name: 'Cust' });
    const soId = await createSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('so'), hash: hashPayload({ s: 1 }), customerId, soNumber: `SO-${Math.random().toString(16).slice(2, 8)}`, lines: [{ lineNo: 1, productId: fx.product.id, orderedQuantity: '2', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }] });
    return { fx, customerId, soId };
  }

  it('success: adds line to DRAFT sales order (tenant-scoped, audited, idempotent)', async () => {
    const { fx, soId } = await setupDraftSo();
    const payload = { salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '3', overShipmentTolerance: '0', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id };
    const k = key('sol');
    const h = hashPayload(payload);
    const lineId = await addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: h, salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '3', overShipmentTolerance: '0', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id });
    expect(lineId).toMatch(/[0-9a-f-]{36}/i);

    // idempotency same key+same payload => same result, no duplicate
    const lineId2 = await addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: h, salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '3', overShipmentTolerance: '0', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id });
    expect(lineId2).toBe(lineId);
    const rows = await owner.query(`SELECT id FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2 AND "lineNo"=2`, [fx.org.id, soId]);
    expect(rows.rowCount).toBe(1);

    const audit = await owner.query(`SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetType"='SalesOrderLine' AND "targetId"=$2`, [fx.org.id, lineId]);
    expect(audit.rows.map((r: any) => r.action)).toContain('sales.order.line_added');
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('invalid state: cannot add line when sales order is not DRAFT', async () => {
    const { fx, soId } = await setupDraftSo();
    await submitSalesOrder(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sos'), hash: hashPayload({ s: 2 }), soId });
    const approver = await createActor(owner, fx.org.id, DB5_PERMISSIONS);
    await approveSalesOrder(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('soa'), hash: hashPayload({ a: 1 }), soId });

    const before = await owner.query(`SELECT count(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2`, [fx.org.id, soId]);
    await expect(addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('sol2'), hash: hashPayload({ x: 1 }), salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '1', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }))
      .rejects.toMatchObject({ code: '23514', constraint: 'sales_order_status_invalid' });
    const after = await owner.query(`SELECT count(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2`, [fx.org.id, soId]);
    expect(after.rows[0].c).toBe(before.rows[0].c);
  });

  it('validation / over-quantity: rejects zero/negative ordered quantity and invalid references', async () => {
    const { fx, soId } = await setupDraftSo();
    await expect(addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('badq'), hash: hashPayload({ q: 0 }), salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '0', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }))
      .rejects.toMatchObject({ code: '23514' });

    await expect(addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('badref'), hash: hashPayload({ r: 1 }), salesOrderId: soId, lineNo: 2, productId: '00000000-0000-0000-0000-000000000000', orderedQuantity: '1', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }))
      .rejects.toMatchObject({ code: '23514', constraint: 'product_not_found' });
  });

  it('cross-tenant: tenant A cannot add line to tenant B sales order and no side effect', async () => {
    const a = await setupDraftSo();
    const b = await setupDraftSo();
    const before = await owner.query(`SELECT count(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2`, [b.fx.org.id, b.soId]);
    await expect(addSalesOrderLine(runtime, { orgId: a.fx.org.id, actorId: a.fx.actor.id, key: key('x'), hash: hashPayload({ x: 1 }), salesOrderId: b.soId, lineNo: 2, productId: a.fx.product.id, orderedQuantity: '1', sourceWarehouseId: a.fx.warehouse.id, sourceStorageLocationId: a.fx.location.id }))
      .rejects.toMatchObject({ code: '23514', constraint: 'sales_order_not_found' });
    const after = await owner.query(`SELECT count(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2`, [b.fx.org.id, b.soId]);
    expect(after.rows[0].c).toBe(before.rows[0].c);
  });

  it('idempotency: same key different payload => conflict; different key same business op => duplicate line rejected by unique lineNo', async () => {
    const { fx, soId } = await setupDraftSo();
    const k = key('idem');
    await addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: hashPayload({ a: 1 }), salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '1', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id });
    await expect(addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k, hash: hashPayload({ a: 2 }), salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '2', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }))
      .rejects.toMatchObject({ code: '23514', constraint: 'idempotency_payload_mismatch' });

    // different key same business operation (same lineNo) => domain unique constraint, no duplicate row
    await expect(addSalesOrderLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('idem2'), hash: hashPayload({ a: 1 }), salesOrderId: soId, lineNo: 2, productId: fx.product.id, orderedQuantity: '1', sourceWarehouseId: fx.warehouse.id, sourceStorageLocationId: fx.location.id }))
      .rejects.toMatchObject({ code: '23505' });
    const rows = await owner.query(`SELECT count(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1 AND "salesOrderId"=$2 AND "lineNo"=2`, [fx.org.id, soId]);
    expect(Number(rows.rows[0].c)).toBe(1);
  });
});
