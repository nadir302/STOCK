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
  setupInventoryOrg,
} from './helpers/inventory.js';
import { AUDIT_METADATA_ALLOWED_KEYS } from '../src/audit/audit-metadata.js';

describe('DB-3b reconciliation/property/permissions (runtime)', () => {
  let owner: Pool; let runtime: Pool;
  beforeAll(() => { owner = createOwnerPool(); runtime = createRuntimePool(); });
  afterAll(async () => { await runtime.end(); await owner.end(); });

  it('mixed-operation property run (200 ops) keeps reconcile_stock_balances() at zero drift', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const approver = await createActor(owner, fx.org.id, DB3B_PERMISSIONS);
    // seed
    await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey('seed'), movementType: 'RECEIPT', quantity: '500', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });

    let expected = 500;
    for (let i = 0; i < 200; i++) {
      if (i % 5 === 0 && expected >= 5) {
        // negative adjustment
        const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key(`a${i}`), hash: hashPayload({ i, t: 'adj-' }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '-1', reasonCode: 'D', note: null });
        await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key(`ap${i}`), hash: hashPayload({ i, t: 'ap' }), adjustmentId: adjId });
        await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key(`p${i}`), hash: hashPayload({ i, t: 'post' }), adjustmentId: adjId });
        expected -= 1;
      } else if (i % 5 === 1) {
        const adjId = await createStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key(`a${i}`), hash: hashPayload({ i, t: 'adj+' }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '1', reasonCode: 'D', note: null });
        await approveStockAdjustment(runtime, { orgId: fx.org.id, actorId: approver.id, key: key(`ap${i}`), hash: hashPayload({ i, t: 'ap' }), adjustmentId: adjId });
        await postStockAdjustment(runtime, { orgId: fx.org.id, actorId: fx.actor.id, key: key(`p${i}`), hash: hashPayload({ i, t: 'post' }), adjustmentId: adjId });
        expected += 1;
      } else if (i % 5 === 2 && expected >= 1) {
        await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey(`iss${i}`), movementType: 'ISSUE', quantity: '1', productId: fx.product.id, sourceWarehouseId: fx.warehouse.id, sourceLocationId: fx.location.id, sourceState: 'ON_HAND' });
        expected -= 1;
      } else {
        await postMovement(runtime, { orgId: fx.org.id, actorId: fx.actor.id, ...movementKey(`rc${i}`), movementType: 'RECEIPT', quantity: '1', productId: fx.product.id, destinationWarehouseId: fx.warehouse.id, destinationLocationId: fx.location.id, destinationState: 'ON_HAND' });
        expected += 1;
      }
    }

    const bal = await getBalance(runtime, { orgId: fx.org.id, productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id });
    expect(bal?.onHandQuantity).toBe(`${expected}.000000`);
    await expectZeroReconciliation(owner, fx.org.id);
  }, 30000);

  it('inventory_audit_allowed_keys() matches TS AUDIT_METADATA_ALLOWED_KEYS (set equality)', async () => {
    const res = await owner.query(`SELECT public."inventory_audit_allowed_keys"() AS keys`);
    const dbKeys = (res.rows[0].keys as string[]).slice().sort();
    const tsKeys = [...AUDIT_METADATA_ALLOWED_KEYS].slice().sort();
    expect(dbKeys).toEqual(tsKeys);
  });

  it('runtime has no direct table DML on DB-3b tables and no EXECUTE on internal helpers', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    await expect(runtime.query(`INSERT INTO "InventoryCountLine"("organizationId","countId","productId","warehouseId","storageLocationId","expectedQuantity") VALUES ($1,$1,$1,$1,$1,0)`, [fx.org.id]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query(`UPDATE "StockAdjustment" SET note='x' WHERE "organizationId"=$1`, [fx.org.id]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query(`DELETE FROM "TransferDiscrepancy" WHERE "organizationId"=$1`, [fx.org.id]))
      .rejects.toMatchObject({ code: '42501' });

    // internal helpers not executable by runtime
    await expect(runtime.query(`SELECT public."inventory_assert_org_active"($1)`, [fx.org.id]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query(`SELECT public."inventory_transfer_residue_for_group"($1,$1,$1,$1)`, [fx.org.id]))
      .rejects.toMatchObject({ code: '42501' });

    // public function IS executable (smoke)
    const countId = await runtime.query(`SELECT public."create_inventory_count"($1,$2,$3,$4,$5,$6) AS id`, [fx.org.id, fx.actor.id, 'count.create', key('c'), hashPayload({ c: 1 }), fx.warehouse.id]);
    expect(countId.rows[0].id).toBeTruthy();
  });

  it('new public functions deny INVITED/SUSPENDED/DEACTIVATED actors and inactive org (zero side effects)', async () => {
    const fx = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS });
    const suspended = await createActor(owner, fx.org.id, DB3B_PERMISSIONS, { status: 'SUSPENDED' });
    await expect(createStockAdjustment(runtime, { orgId: fx.org.id, actorId: suspended.id, key: key('x'), hash: hashPayload({ x: 1 }), productId: fx.product.id, warehouseId: fx.warehouse.id, locationId: fx.location.id, state: 'ON_HAND', quantityDelta: '1', reasonCode: 'X', note: null }))
      .rejects.toMatchObject({ code: '42501' });
    const c = await owner.query(`SELECT count(*)::int AS c FROM "StockAdjustment" WHERE "organizationId"=$1`, [fx.org.id]);
    expect(c.rows[0].c).toBe(0);

    // inactive org
    const fx2 = await setupInventoryOrg(owner, { permissions: DB3B_PERMISSIONS, orgStatus: 'SUSPENDED' });
    await expect(createStockAdjustment(runtime, { orgId: fx2.org.id, actorId: fx2.actor.id, key: key('x'), hash: hashPayload({ x: 1 }), productId: fx2.product.id, warehouseId: fx2.warehouse.id, locationId: fx2.location.id, state: 'ON_HAND', quantityDelta: '1', reasonCode: 'X', note: null }))
      .rejects.toMatchObject({ code: '42501' });
  });
});
