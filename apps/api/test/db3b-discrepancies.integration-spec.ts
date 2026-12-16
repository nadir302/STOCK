// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import { createOwnerPool, createRuntimePool, createStorageLocation, getWarehouseZoneByCode } from './helpers/db.js';
import {
  DB3B_PERMISSIONS,
  cancelTransferDiscrepancy,
  createActor,
  createTransferDiscrepancy,
  decideTransferDiscrepancy,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  resolveTransferDiscrepancy,
  reverseMovement,
  setupInventoryOrg,
} from './helpers/inventory.js';

describe('DB-3b transfer discrepancies (runtime)', () => {
  let owner: Pool; let runtime: Pool;
  beforeAll(() => { owner = createOwnerPool(); runtime = createRuntimePool(); });
  afterAll(async () => { await runtime.end(); await owner.end(); });

  async function seedTransfer(fx: any) {
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('rcpt'), movementType: 'RECEIPT', quantity: '10', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
    const transferGroupId = (globalThis.crypto?.randomUUID?.() ?? require('node:crypto').randomUUID()) as string;
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('out'), movementType: 'TRANSFER_OUT', quantity: '5', productId: fx.product.id, sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, sourceState: 'ON_HAND', transferGroupId });
    return transferGroupId;
  }

  it('create->approve->resolve TRANSFER_RETURN (default dest = source, qty increments, RESOLVED when equal)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    const transferGroupId = await seedTransfer(fx);

    const discId = await createTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('d'), hash: hashPayload({ d: 1 }), transferGroupId, productId: fx.product.id, quantity: '5', resolutionNote: 'missing' });
    await decideTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('dec'), hash: hashPayload({ d: 2 }), discrepancyId: discId, approve: true, resolutionNote: 'ok' });
    const mv1 = await resolveTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('res1'), hash: hashPayload({ d: 3 }), discrepancyId: discId, resolutionKind: 'RETURN', quantity: '2' });
    let disc = await owner.query(`SELECT "resolvedQuantity"::text, "status"::text FROM "TransferDiscrepancy" WHERE "id"=$1`, [discId]);
    expect(disc.rows[0].resolvedQuantity).toBe('2.000000');
    expect(disc.rows[0].status).toBe('APPROVED');

    const mv2 = await resolveTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('res2'), hash: hashPayload({ d: 4 }), discrepancyId: discId, resolutionKind: 'RETURN', quantity: '3' });
    disc = await owner.query(`SELECT "resolvedQuantity"::text, "status"::text FROM "TransferDiscrepancy" WHERE "id"=$1`, [discId]);
    expect(disc.rows[0].resolvedQuantity).toBe('5.000000');
    expect(disc.rows[0].status).toBe('RESOLVED');

    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('10.000000'); // 10 seeded -5 out +5 returned
    const mv = await owner.query(`SELECT "movementType"::text, "discrepancyId"::text, "transferGroupId"::text FROM "StockMovement" WHERE "id"=$1`, [mv1]);
    expect(mv.rows[0].movementType).toBe('TRANSFER_RETURN');
    expect(mv.rows[0].discrepancyId).toBe(discId);
    expect(mv.rows[0].transferGroupId).toBe(transferGroupId);
    expect(mv2).toBeTruthy();
    await expectZeroReconciliation(owner, fx.org.id);
  });

  it('A5: RETURN to inactive original source is allowed when explicit ACTIVE destination in same source warehouse is provided', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    const zone = await getWarehouseZoneByCode(owner, fx.org.id, fx.warehouse.id, 'DEFAULT');
    const loc2 = await createStorageLocation(owner, { organizationId: fx.org.id, warehouseId: fx.warehouse.id, warehouseZoneId: zone.id });

    const transferGroupId = await seedTransfer(fx);
    // deactivate original source location
    await owner.query(`UPDATE "StorageLocation" SET "status"='INACTIVE' WHERE "id"=$1`, [fx.location.id]);

    const discId = await createTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('d'), hash: hashPayload({ d: 1 }), transferGroupId, productId: fx.product.id, quantity: '2', resolutionNote: null });
    await decideTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('dec'), hash: hashPayload({ d: 2 }), discrepancyId: discId, approve: true, resolutionNote: null });

    // default destination (inactive original source) should fail
    await expect(resolveTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('bad'), hash: hashPayload({ d: 3 }), discrepancyId: discId, resolutionKind: 'RETURN', quantity: '1' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'discrepancy_destination_invalid' });

    // explicit active destination in same source warehouse succeeds
    await resolveTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ok'), hash: hashPayload({ d: 4 }), discrepancyId: discId, resolutionKind: 'RETURN', quantity: '1', destinationLocationId: loc2.id, destinationState: 'ON_HAND' });
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: loc2.id });
    expect(bal?.onHandQuantity).toBe('1.000000');
  });

  it('TRANSFER_WRITE_OFF resolves with no balance effect; reason mandatory; reversal excluded', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    const transferGroupId = await seedTransfer(fx);
    const discId = await createTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('d'), hash: hashPayload({ w: 1 }), transferGroupId, productId: fx.product.id, quantity: '2', resolutionNote: null });
    await decideTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('dec'), hash: hashPayload({ w: 2 }), discrepancyId: discId, approve: true, resolutionNote: null });

    await expect(resolveTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('bad'), hash: hashPayload({ w: 3 }), discrepancyId: discId, resolutionKind: 'WRITE_OFF', quantity: '1', note: '' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'discrepancy_writeoff_reason_required' });

    const mvId = await resolveTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: approver.id, key: key('ok'), hash: hashPayload({ w: 4 }), discrepancyId: discId, resolutionKind: 'WRITE_OFF', quantity: '2', note: 'lost in transit' });
    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe('5.000000'); // still only the 5 remaining after transfer out

    await expect(reverseMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('rev'), hash: hashPayload({ w: 5 }), movementId: mvId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'reversal_not_allowed_for_movement_type' });
  });

  it('cancel only when residue is 0 and OPEN; SoD and permissions enforced', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const transferGroupId = await seedTransfer(fx);
    const discId = await createTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('d'), hash: hashPayload({ c: 1 }), transferGroupId, productId: fx.product.id, quantity: '1', resolutionNote: null });

    // residue is 5 (not 0) so cancel should fail
    await expect(cancelTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('c1'), hash: hashPayload({ c: 2 }), discrepancyId: discId }))
      .rejects.toMatchObject({ code: '23514', constraint: 'discrepancy_cancel_not_allowed' });

    // SoD on decide
    await expect(decideTransferDiscrepancy(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key('dec'), hash: hashPayload({ c: 3 }), discrepancyId: discId, approve: true, resolutionNote: null }))
      .rejects.toMatchObject({ code: '23514', constraint: 'approval_separation_of_duties' });

    // direct write denied
    await expect(runtime.query(`INSERT INTO "TransferDiscrepancy"("organizationId","transferGroupId","productId","quantity","status","createdByUserId") VALUES ($1,$2,$3,1,'OPEN',$4)`, [fx.org.id, transferGroupId, fx.product.id, fx.actor.id]))
      .rejects.toMatchObject({ code: '42501' });
  });
});
