// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool, createProduct } from './helpers/db.js';
import {
  DB3B_PERMISSIONS,
  addInventoryCountLine,
  approveInventoryCount,
  createActor,
  createInventoryCount,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postInventoryCount,
  postMovement,
  recordInventoryCountLine,
  setupInventoryOrg,
  submitInventoryCount,
} from './helpers/inventory.js';

describe('DB-3b inventory counts (runtime)', () => {
  let owner: Pool; let runtime: Pool;
  beforeAll(() => { owner = createOwnerPool(); runtime = createRuntimePool(); });
  afterAll(async () => { await runtime.end(); await owner.end(); });

  it('count variance uses movements in (snapshotAt, countedAt]; before/after boundary; recount; post-posting invariant', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    // seed 10
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '10', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });

    const countId = await createInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c'), hash: hashPayload({ c: 1 }), warehouseId: fx.warehouse.id });
    // snapshotAt is now; add line with expected 10
    const lineId = await addInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('l'), hash: hashPayload({ l: 1 }), countId, productId: fx.product.id, locationId: fx.location.id, bucket: 'UNQUARANTINED', expectedQuantity: '10' });

    // movement AFTER snapshot but BEFORE countedAt (will be included in (snapshotAt,countedAt])
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('mid'), movementType: 'ISSUE', quantity: '2', productId: fx.product.id, sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, sourceState: 'ON_HAND' });

    // record counted as 7 (meaning after the -2 effect, counted is 7 => variance 0 relative to expected 10 + (-2) = 8? wait)
    // expected(snapshot)=10, effects in (snapshot,countedAt]= -2 => base 8, counted 8 => variance 0
    await recordInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), countLineId: lineId, countedQuantity: '8' });

    // recount (server sets countedAt again)
    await recordInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r2'), hash: hashPayload({ r: 2 }), countLineId: lineId, countedQuantity: '9' });

    // movement AFTER countedAt (excluded from variance base, included in post-posting invariant as after-count effect)
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('after'), movementType: 'RECEIPT', quantity: '1', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });

    await submitInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('s'), hash: hashPayload({ s: 1 }), countId });
    await approveInventoryCount(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ ap: 1 }), countId });
    await postInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), countId });

    // counted 9, base at countedAt was 10 + (-2)=8 => variance +1 posted as adjustment; then +1 receipt after countedAt => final 10
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('10.000000');

    const line = await owner.query(`SELECT "countedQuantity"::text, "varianceQuantity"::text, "countedAt" IS NOT NULL AS has_counted_at FROM "InventoryCountLine" WHERE "id"=$1`, [lineId]);
    expect(line.rows[0].countedQuantity).toBe('9.000000');
    expect(line.rows[0].varianceQuantity).toBe('1.000000');
    expect(line.rows[0].has_counted_at).toBe(true);
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('zero-variance line posts no movement; double-post rejected; direct write denied', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '5', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
    const countId = await createInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c'), hash: hashPayload({ c: 1 }), warehouseId: fx.warehouse.id });
    const lineId = await addInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('l'), hash: hashPayload({ l: 1 }), countId, productId: fx.product.id, locationId: fx.location.id, bucket: 'UNQUARANTINED', expectedQuantity: '5' });
    await recordInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), countLineId: lineId, countedQuantity: '5' });
    await submitInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('s'), hash: hashPayload({ s: 1 }), countId });
    await approveInventoryCount(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ ap: 1 }), countId });
    await postInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), countId });

    const mv = await owner.query(`SELECT count(*)::int AS c FROM "StockMovement" WHERE "organizationId"=$1 AND "movementType"='ADJUSTMENT'`, [fx.org.id]);
    expect(mv.rows[0].c).toBe(0);
    await expect(postInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p2'), hash: hashPayload({ p: 2 }), countId }))
      .rejects.toMatchObject({ code: '23514' });

    await expect(runtime.query(`INSERT INTO "InventoryCount"("organizationId","warehouseId","status","snapshotAt","createdByUserId") VALUES ($1,$2,'PLANNED',clock_timestamp(),$3)`, [fx.org.id, fx.warehouse.id, fx.actor.id]))
      .rejects.toMatchObject({ code: '42501' });
  });

  it('count variance below reserved is rejected (23514) and SoD enforced on approve', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '10', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
    await runtime.query(`SELECT public."create_stock_reservation"($1,$2,$3,$4,$5,$6,$7,NULL,$8,'ORDER','o1',NULL)`, [fx.org.id, fx.actor.id, key('res'), hashPayload({ r: 1 }), fx.product.id, fx.warehouse.id, fx.location.id, '8']);

    const countId = await createInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c'), hash: hashPayload({ c: 1 }), warehouseId: fx.warehouse.id });
    const lineId = await addInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('l'), hash: hashPayload({ l: 1 }), countId, productId: fx.product.id, locationId: fx.location.id, bucket: 'UNQUARANTINED', expectedQuantity: '10' });
    await recordInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), countLineId: lineId, countedQuantity: '5' }); // would reduce by 5, leaving 5 but reserved 8
    await submitInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('s'), hash: hashPayload({ s: 1 }), countId });

    // SoD
    await expect(approveInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('apbad'), hash: hashPayload({ ap: 0 }), countId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'approval_separation_of_duties' });

    await approveInventoryCount(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ ap: 1 }), countId });
    await expect(postInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), countId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'count_variance_below_reserved' });

    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('10.000000');
    expect(bal?.reservedQuantity).toBe('8.000000');
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('serial count variance is rejected (23514 serial_count_variance_requires_adjustment)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS, trackSerials: true });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    // seed one serial via receipt
    const serialId = (await owner.query(`INSERT INTO "ProductSerial"("organizationId","productId","serialNumber","status") VALUES ($1,$2,$3,'RECEIVED') RETURNING "id"`, [fx.org.id, fx.product.id, `SN-${Date.now()}`])).rows[0].id as string;
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '1', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND', serialIds: [serialId] });

    const countId = await createInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c'), hash: hashPayload({ c: 1 }), warehouseId: fx.warehouse.id });
    const lineId = await addInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('l'), hash: hashPayload({ l: 1 }), countId, productId: fx.product.id, locationId: fx.location.id, bucket: 'UNQUARANTINED', expectedQuantity: '1' });
    await recordInventoryCountLine(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('r'), hash: hashPayload({ r: 1 }), countLineId: lineId, countedQuantity: '0' });
    await submitInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('s'), hash: hashPayload({ s: 1 }), countId });
    await approveInventoryCount(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ap'), hash: hashPayload({ ap: 1 }), countId });
    await expect(postInventoryCount(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('p'), hash: hashPayload({ p: 1 }), countId }))
      .rejects.toMatchObject({ code: '23514' });
  });
});
