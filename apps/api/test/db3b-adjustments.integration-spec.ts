// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool, createStorageLocation, getWarehouseZoneByCode } from './helpers/db.js';
import {
  DB3B_PERMISSIONS,
  approveStockAdjustment,
  createActor,
  createStockAdjustment,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  postStockAdjustment,
  reverseMovement,
  setupInventoryOrg,
} from './helpers/inventory.js';

describe('DB-3b adjustments (runtime)', () => {
  let owner: Pool;
  let runtime: Pool;

  beforeAll(() => {
    owner = createOwnerPool();
    runtime = createRuntimePool();
  });

  afterAll(async () => {
    await runtime.end();
    await owner.end();
  });

  async function submitAdjustment(input: { orgId: string; actorId: string; key: string; hash: string; adjustmentId: string }) {
    const r = await runtime.query<{ id: string }>(
      `SELECT public."submit_stock_adjustment"($1,$2,$3,$4,$5,$6) AS id`,
      [input.orgId, input.actorId, 'adjustment.submit', input.key, input.hash, input.adjustmentId],
    );
    return r.rows[0]!.id;
  }
  async function rejectAdjustment(input: { orgId: string; actorId: string; key: string; hash: string; adjustmentId: string }) {
    const r = await runtime.query<{ id: string }>(
      `SELECT public."reject_stock_adjustment"($1,$2,$3,$4,$5,$6) AS id`,
      [input.orgId, input.actorId, 'adjustment.reject', input.key, input.hash, input.adjustmentId],
    );
    return r.rows[0]!.id;
  }

  it('create->submit->approve->post positive ON_HAND adjustment (movementId once, abs qty, audit events)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '10', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });

    const k = movementKey('adj-pos');
    const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: k.key, hash: k.hash, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '5', reasonCode: 'COUNT_GAIN', note: 'test' });
    await submitAdjustment({ orgId: fx.org.id, actorId: fx.actor.id, key: key('sub'), hash: hashPayload({ s: 'sub' }), adjustmentId: adjId });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ a: 'ap' }), adjustmentId: adjId });
    const movementId = await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post'), hash: hashPayload({ p: 'post' }), adjustmentId: adjId });

    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('15.000000');
    expect(bal?.availableQuantity).toBe('15.000000');

    const adj = await owner.query(`SELECT "postedMovementId"::text, "status"::text FROM "StockAdjustment" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, adjId]);
    expect(adj.rows[0].status).toBe('POSTED');
    expect(adj.rows[0].postedMovementId).toBe(movementId);

    const mv = await owner.query(`SELECT "movementType"::text, "quantity"::text, "sourceWarehouseId", "destinationWarehouseId"::text, "destinationState"::text, "adjustmentId"::text FROM "StockMovement" WHERE "organizationId"=$1 AND "id"=$2`, [fx.org.id, movementId]);
    expect(mv.rows[0].movementType).toBe('ADJUSTMENT');
    expect(mv.rows[0].quantity).toBe('5.000000');
    expect(mv.rows[0].sourceWarehouseId).toBeNull();
    expect(mv.rows[0].destinationWarehouseId).toBe(fx.warehouse.id);
    expect(mv.rows[0].destinationState).toBe('ON_HAND');
    expect(mv.rows[0].adjustmentId).toBe(adjId);

    const audits = await owner.query(`SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetId"=$2 ORDER BY "occurredAt" ASC`, [fx.org.id, adjId]);
    const actions = audits.rows.map((r: any) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['inventory.adjustment.created', 'inventory.adjustment.submitted', 'inventory.adjustment.approved', 'inventory.adjustment.posted']));

    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('negative ON_HAND adjustment decreases onHand; D25 blocks reserved violation with zero side effects', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '10', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
    await runtime.query(`SELECT public."create_stock_reservation"($1,$2,$3,$4,$5,$6,$7,NULL,$8,'ORDER','o1',NULL)`, [fx.org.id, fx.actor.id, key('res'), hashPayload({ r: 1 }), fx.product.id, fx.warehouse.id, fx.location.id, '8']);

    const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('adj'), hash: hashPayload({ a: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '-3', reasonCode: 'DAMAGE', note: null });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ a: 2 }), adjustmentId: adjId });

    await expect(postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post'), hash: hashPayload({ a: 3 }), adjustmentId: adjId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'adjustment_below_reserved' });

    const balAfter = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(balAfter?.onHandQuantity).toBe('10.000000');
    expect(balAfter?.reservedQuantity).toBe('8.000000');
    const adjRow = await owner.query(`SELECT "status"::text, "postedMovementId" FROM "StockAdjustment" WHERE "id"=$1`, [adjId]);
    expect(adjRow.rows[0].status).toBe('APPROVED');
    expect(adjRow.rows[0].postedMovementId).toBeNull();
    const mvCount = await owner.query(`SELECT count(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "movementType"='ADJUSTMENT'`, [fx.org.id]);
    expect(mvCount.rows[0].c).toBe(0);
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('negative QUARANTINED adjustment decreases quarantined; D25 blocks below quarantined', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '5', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('hold'), movementType: 'QUARANTINE_HOLD', quantity: '3', productId: fx.product.id, sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, sourceState: 'ON_HAND', destinationState: 'QUARANTINED' });

    const ok = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('adj'), hash: hashPayload({ q: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'QUARANTINED', quantityDelta: '-2', reasonCode: 'DAMAGE', note: null });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ q: 2 }), adjustmentId: ok });
    await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post'), hash: hashPayload({ q: 3 }), adjustmentId: ok });
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('3.000000');
    expect(bal?.quarantinedQuantity).toBe('1.000000');

    const bad = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('bad'), hash: hashPayload({ q: 4 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'QUARANTINED', quantityDelta: '-5', reasonCode: 'DAMAGE', note: null });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap2'), hash: hashPayload({ q: 5 }), adjustmentId: bad });
    await expect(postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post2'), hash: hashPayload({ q: 6 }), adjustmentId: bad }))
      .rejects.toMatchObject({ code: '23514', constraint: 'adjustment_below_quarantined' });
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('positive QUARANTINED adjustment increases onHand and quarantined', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('adj'), hash: hashPayload({ p: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'QUARANTINED', quantityDelta: '4', reasonCode: 'FOUND', note: null });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ p: 2 }), adjustmentId: adjId });
    const movementId = await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post'), hash: hashPayload({ p: 3 }), adjustmentId: adjId });
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('4.000000');
    expect(bal?.quarantinedQuantity).toBe('4.000000');
    const mv = await owner.query(`SELECT "quantity"::text, "destinationState"::text, "sourceWarehouseId" FROM "StockMovement" WHERE "id"=$1`, [movementId]);
    expect(mv.rows[0].quantity).toBe('4.000000');
    expect(mv.rows[0].destinationState).toBe('QUARANTINED');
    expect(mv.rows[0].sourceWarehouseId).toBeNull();
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('SoD blocks self-approve and self-reject; reject records audit', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('adj'), hash: hashPayload({ s: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '1', reasonCode: 'X', note: null });
    await expect(approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('ap'), hash: hashPayload({ s: 2 }), adjustmentId: adjId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'approval_separation_of_duties' });
    await expect(rejectAdjustment({ orgId: fx.org.id, actorId: fx.actor.id, key: key('rj'), hash: hashPayload({ s: 3 }), adjustmentId: adjId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'approval_separation_of_duties' });

    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    await rejectAdjustment({ orgId: fx.org.id, actorId: approver.id, key: key('rj2'), hash: hashPayload({ s: 4 }), adjustmentId: adjId });
    const adj = await owner.query(`SELECT "status"::text FROM "StockAdjustment" WHERE "id"=$1`, [adjId]);
    expect(adj.rows[0].status).toBe('CANCELLED');
    const audits = await owner.query(`SELECT action FROM "AuditLog" WHERE "organizationId"=$1 AND "targetId"=$2`, [fx.org.id, adjId]);
    expect(audits.rows.map((r: any) => r.action)).toContain('inventory.adjustment.rejected');
  });

  it('ADJUSTMENT reversal is rejected (reversal_not_allowed_for_movement_type)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('adj'), hash: hashPayload({ r: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '2', reasonCode: 'X', note: null });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ r: 2 }), adjustmentId: adjId });
    const movementId = await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post'), hash: hashPayload({ r: 3 }), adjustmentId: adjId });

    await expect(reverseMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev'), hash: hashPayload({ r: 4 }), movementId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'reversal_not_allowed_for_movement_type' });
  });

  it('double-post is rejected; permission and direct-write denials hold', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('adj'), hash: hashPayload({ d: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '1', reasonCode: 'X', note: null });
    await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ d: 2 }), adjustmentId: adjId });
    await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post'), hash: hashPayload({ d: 3 }), adjustmentId: adjId });
    await expect(postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('post2'), hash: hashPayload({ d: 4 }), adjustmentId: adjId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'adjustment_status_invalid' });

    // missing permission
    const noPerm = await createActor(owner, fx.org.id, []);
    await expect(createStockAdjustment(runtime, { orgId: fx.org.id, actorId: noPerm.id, key: key('x'), hash: hashPayload({ x: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '1', reasonCode: 'X', note: null }))
      .rejects.toMatchObject({ code: '42501' });

    // direct write denied
    await expect(runtime.query(`INSERT INTO "StockAdjustment"("organizationId","productId","warehouseId","storageLocationId","state","quantityDelta","reasonCode","status","createdByUserId") VALUES ($1,$2,$3,$4,'ON_HAND',1,'X','DRAFT',$5)`, [fx.org.id, fx.product.id, fx.warehouse.id, fx.location.id, fx.actor.id]))
      .rejects.toMatchObject({ code: '42501' });
  });
});
