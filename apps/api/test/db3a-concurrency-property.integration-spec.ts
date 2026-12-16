// @ts-ignore - resolved by Jest ESM runtime
import { jest } from '@jest/globals';
import pg, { type Pool } from 'pg';
import {
  createOwnerPool,
  createRuntimePool,
  createStorageLocation,
  createWarehouse,
  getWarehouseZoneByCode,
  runtimeConnectionString,
} from './helpers/db.js';
import {
  consumeReservation,
  createReservation,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  releaseReservation,
  reverseMovement,
  setupInventoryOrg,
} from './helpers/inventory.js';
import { expectDbError } from './helpers/db.js';

jest.setTimeout(180000);
const { Client: DedicatedClient } = pg;

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

async function waitForBlockedAdvisoryLock(observer: Pool, pid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const locks = await observer.query(`SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`, [pid]);
    if (locks.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Backend ${pid} was not blocked on an advisory lock`);
}

describe('DB-3a concurrency and property (integration)', () => {
  let runtime: Pool;
  let owner: Pool;
  beforeAll(() => { runtime = createRuntimePool(); owner = createOwnerPool(); });
  afterAll(async () => { await runtime.end(); await owner.end(); });

  it('50 concurrent issues of 1 against onHand 30: exactly 30 succeed, 20 reject, final onHand 0, zero drift', async () => {
    const f = await setupInventoryOrg(runtime);
    await postMovement(runtime, { ...movementKey('seed'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 30, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id });
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) =>
      postMovement(runtime, { ...movementKey(`issue-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'ISSUE', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id }),
    ));
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(30);
    expect(rejected).toHaveLength(20);
    for (const r of rejected) { const err = r.reason as { code?: string; constraint?: string }; expect(err.code).toBe('23514'); expect(err.constraint).toBe('insufficient_available_stock'); }
    const bal = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id });
    expect(Number(bal?.onHandQuantity)).toBe(0);
    expect(Number(bal?.reservedQuantity)).toBe(0);
    expect(Number(bal?.quarantinedQuantity)).toBe(0);
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('20 concurrent first receipts on one key produce one balance row and summed quantity', async () => {
    const f = await setupInventoryOrg(runtime);
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
      postMovement(runtime, { ...movementKey(`first-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 2, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id }),
    ));
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(0);
    const rows = await runtime.query<{ count: string; sum: string }>(
      `SELECT count(*)::text AS count, sum("onHandQuantity")::text AS sum FROM "StockBalance" WHERE "organizationId" = $1 AND "productId" = $2 AND "warehouseId" = $3 AND "storageLocationId" = $4`,
      [f.org.id, f.product.id, f.warehouse.id, f.location.id],
    );
    expect(rows.rows[0]?.count).toBe('1');
    expect(Number(rows.rows[0]?.sum)).toBe(40);
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('opposite-order transfers A<->B 20 pairs: no deadlock, balances conserved, pg_locks wait proof', async () => {
    const f = await setupInventoryOrg(runtime);
    const whB = await createWarehouse(runtime, { organizationId: f.org.id, siteId: f.site.id });
    const zoneB = await getWarehouseZoneByCode(runtime, f.org.id, whB.id, 'DEFAULT');
    const locB = await createStorageLocation(runtime, { organizationId: f.org.id, warehouseId: whB.id, warehouseZoneId: zoneB.id });
    await postMovement(runtime, { ...movementKey('seed-a'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 100, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id });
    await postMovement(runtime, { ...movementKey('seed-b'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 100, productId: f.product.id, destinationWarehouseId: whB.id, destinationLocationId: locB.id });

    const c1 = new DedicatedClient({ connectionString: runtimeConnectionString() });
    const c2 = new DedicatedClient({ connectionString: runtimeConnectionString() });
    await c1.connect(); await c2.connect();
    const pid2 = (await c2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    try {
      await c1.query('BEGIN'); await c2.query('BEGIN');
      const k1 = movementKey('lk-a'); const k2 = movementKey('lk-b'); const k3 = movementKey('lk-a2');
      await c1.query(`SELECT public."post_stock_movement"($1,$2,$3,$4,'ISSUE'::public."MovementType",1,$5,$6,$7,NULL,NULL,NULL,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`, [f.org.id, f.actor.id, k1.key, k1.hash, f.product.id, f.warehouse.id, f.location.id]);
      await c2.query(`SELECT public."post_stock_movement"($1,$2,$3,$4,'ISSUE'::public."MovementType",1,$5,$6,$7,NULL,NULL,NULL,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`, [f.org.id, f.actor.id, k2.key, k2.hash, f.product.id, whB.id, locB.id]);
      const blocked = c2.query(`SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",1,$5,NULL,NULL,NULL,$6,$7,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`, [f.org.id, f.actor.id, k3.key, k3.hash, f.product.id, f.warehouse.id, f.location.id]);
      await waitForBlockedAdvisoryLock(runtime, pid2);
      await c1.query('COMMIT');
      await blocked;
      await c2.query('COMMIT');
    } finally { await c1.end().catch(() => undefined); await c2.end().catch(() => undefined); }

    const ops: Promise<unknown>[] = [];
    for (let i = 0; i < 20; i++) {
      const gAB = crypto.randomUUID(); const gBA = crypto.randomUUID();
      ops.push((async () => { await postMovement(runtime, { ...movementKey(`ab-out-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_OUT', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, transferGroupId: gAB }); await postMovement(runtime, { ...movementKey(`ab-in-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_IN', quantity: 1, productId: f.product.id, destinationWarehouseId: whB.id, destinationLocationId: locB.id, transferGroupId: gAB }); })());
      ops.push((async () => { await postMovement(runtime, { ...movementKey(`ba-out-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_OUT', quantity: 1, productId: f.product.id, sourceWarehouseId: whB.id, sourceLocationId: locB.id, transferGroupId: gBA }); await postMovement(runtime, { ...movementKey(`ba-in-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_IN', quantity: 1, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id, transferGroupId: gBA }); })());
    }
    const results = await Promise.allSettled(ops);
    const deadlocks = results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason as { code?: string });
    for (const d of deadlocks) expect(d.code).not.toBe('40P01');
    expect(deadlocks).toHaveLength(0);
    // Compensate the wait-proof asymmetry (c2 issued from B, receipted into A).
    await postMovement(runtime, { ...movementKey('rebalance-b'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: whB.id, destinationLocationId: locB.id });

    const balA = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id });
    const balB = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: whB.id, locationId: locB.id });
    expect(Number(balA?.onHandQuantity) + Number(balB?.onHandQuantity)).toBe(200);
    expect(Number(balA?.onHandQuantity)).toBe(100);
    expect(Number(balB?.onHandQuantity)).toBe(100);
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('seeded RNG property run (>=500 mixed valid 3a ops) ends with zero reconciliation drift and invariants', async () => {
    const f = await setupInventoryOrg(runtime);
    const whB = await createWarehouse(runtime, { organizationId: f.org.id, siteId: f.site.id });
    const zoneB = await getWarehouseZoneByCode(runtime, f.org.id, whB.id, 'DEFAULT');
    const locB = await createStorageLocation(runtime, { organizationId: f.org.id, warehouseId: whB.id, warehouseZoneId: zoneB.id });
    const rand = mulberry32(20261216);
    const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)]!;
    for (const loc of [f.location, locB]) { const whId = loc.id === f.location.id ? f.warehouse.id : whB.id; await postMovement(runtime, { ...movementKey(`seed-${loc.id}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 50, productId: f.product.id, destinationWarehouseId: whId, destinationLocationId: loc.id }); }
    const reservations: string[] = []; const movements: string[] = []; let ops = 0;
    for (let i = 0; i < 520; i++) {
      const locChoice = rand() < 0.5 ? { wh: f.warehouse.id, loc: f.location.id } : { wh: whB.id, loc: locB.id };
      const other = locChoice.loc === f.location.id ? { wh: whB.id, loc: locB.id } : { wh: f.warehouse.id, loc: f.location.id };
      const bal = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: locChoice.wh, locationId: locChoice.loc });
      const onHand = Number(bal?.onHandQuantity ?? 0); const reservedN = Number(bal?.reservedQuantity ?? 0); const quarantined = Number(bal?.quarantinedQuantity ?? 0); const available = onHand - reservedN - quarantined;
      const op = Math.floor(rand() * 10);
      try {
        if (op === 0) { await postMovement(runtime, { ...movementKey(`p-rec-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1 + Math.floor(rand() * 3), productId: f.product.id, destinationWarehouseId: locChoice.wh, destinationLocationId: locChoice.loc }); ops++; }
        else if (op === 1 && available >= 1) { const id = await postMovement(runtime, { ...movementKey(`p-iss-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'ISSUE', quantity: 1, productId: f.product.id, sourceWarehouseId: locChoice.wh, sourceLocationId: locChoice.loc }); movements.push(id); ops++; }
        else if (op === 2 && available >= 1) { const id = await createReservation(runtime, { orgId: f.org.id, actorId: f.actor.id, ...movementKey(`p-res-${i}`), productId: f.product.id, warehouseId: locChoice.wh, locationId: locChoice.loc, quantity: 1 }); reservations.push(id); ops++; }
        else if (op === 3 && reservations.length > 0) { const rid = pick(reservations); try { await consumeReservation(runtime, { orgId: f.org.id, actorId: f.actor.id, ...movementKey(`p-cons-${i}`), reservationId: rid, quantity: 1 }); ops++; } catch (e: any) { if (!['reservation_not_active','reservation_quantity_exceeded','insufficient_reserved_stock','inactive_placement'].includes(e?.constraint)) throw e; } }
        else if (op === 4 && reservations.length > 0) { const rid = pick(reservations); try { await releaseReservation(runtime, { orgId: f.org.id, actorId: f.actor.id, ...movementKey(`p-rel-${i}`), reservationId: rid }); ops++; } catch (e: any) { if (!['reservation_not_active','insufficient_reserved_stock','reservation_balance_missing'].includes(e?.constraint)) throw e; } }
        else if (op === 5 && available >= 1) { const g = crypto.randomUUID(); await postMovement(runtime, { ...movementKey(`p-to-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_OUT', quantity: 1, productId: f.product.id, sourceWarehouseId: locChoice.wh, sourceLocationId: locChoice.loc, transferGroupId: g }); await postMovement(runtime, { ...movementKey(`p-ti-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_IN', quantity: 1, productId: f.product.id, destinationWarehouseId: other.wh, destinationLocationId: other.loc, transferGroupId: g }); ops += 2; }
        else if (op === 6 && available >= 1) { await postMovement(runtime, { ...movementKey(`p-hold-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'QUARANTINE_HOLD', quantity: 1, productId: f.product.id, sourceWarehouseId: locChoice.wh, sourceLocationId: locChoice.loc, destinationWarehouseId: locChoice.wh, destinationLocationId: locChoice.loc, sourceState: 'ON_HAND', destinationState: 'QUARANTINED' }); ops++; }
        else if (op === 7 && quarantined >= 1) { await postMovement(runtime, { ...movementKey(`p-relq-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'QUARANTINE_RELEASE', quantity: 1, productId: f.product.id, sourceWarehouseId: locChoice.wh, sourceLocationId: locChoice.loc, destinationWarehouseId: locChoice.wh, destinationLocationId: locChoice.loc, sourceState: 'QUARANTINED', destinationState: 'ON_HAND' }); ops++; }
        else if (op === 8 && available >= 1) { const id = await postMovement(runtime, { ...movementKey(`p-cr-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'CUSTOMER_RETURN', quantity: 1, productId: f.product.id, destinationWarehouseId: locChoice.wh, destinationLocationId: locChoice.loc }); movements.push(id); ops++; }
        else if (op === 9 && movements.length > 0 && rand() < 0.2) { const mid = pick(movements); try { await reverseMovement(runtime, { orgId: f.org.id, actorId: f.actor.id, ...movementKey(`p-rev-${i}`), movementId: mid }); ops++; } catch (e: any) { if (!e?.constraint) throw e; } }
        else { await postMovement(runtime, { ...movementKey(`p-fallback-${i}`), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: locChoice.wh, destinationLocationId: locChoice.loc }); ops++; }
      } catch (e: any) {
        const ok = ['insufficient_available_stock','insufficient_reserved_stock','insufficient_quarantined_stock','reservation_not_active','reservation_quantity_exceeded','movement_not_reversible','movement_not_found','transfer_reversal_invalid','reversal_would_go_negative','insufficient_transfer_residue','serial_reversal_terminal','serial_status_link_mismatch'];
        if (!ok.includes(e?.constraint)) throw e;
      }
    }
    expect(ops).toBeGreaterThanOrEqual(500);
    const transitNeg = await runtime.query<{ count: string }>(`SELECT count(*)::text AS count FROM "stock_in_transit" WHERE "organizationId" = $1 AND residue < 0`, [f.org.id]);
    expect(transitNeg.rows[0]?.count).toBe('0');
    const resInv = await runtime.query(`SELECT * FROM public."stock_reservation_invariant_violations"($1::uuid)`, [f.org.id]);
    expect(resInv.rows).toHaveLength(0);
    await expectZeroReconciliation(runtime, f.org.id);
    const balRow = await owner.query<{ id: string; onHandQuantity: string }>(`SELECT "id", "onHandQuantity"::text FROM "StockBalance" WHERE "organizationId" = $1 LIMIT 1`, [f.org.id]);
    const tampered = balRow.rows[0]!;
    await owner.query(`UPDATE "StockBalance" SET "onHandQuantity" = "onHandQuantity" + 7 WHERE "id" = $1`, [tampered.id]);
    const drift = await owner.query<{ driftFlags: string[] }>(`SELECT "driftFlags" FROM public."reconcile_stock_balances"($1::uuid) WHERE "driftFlags" IS NOT NULL`, [f.org.id]);
    expect(drift.rows.some((r) => (r.driftFlags ?? []).includes('balance_drift'))).toBe(true);
    await owner.query(`UPDATE "StockBalance" SET "onHandQuantity" = $2::numeric WHERE "id" = $1`, [tampered.id, tampered.onHandQuantity]);
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('rollback/definer boundary: direct DML denied, failed tx leaves no side effects/idempotency/audit', async () => {
    const f = await setupInventoryOrg(runtime);
    await postMovement(runtime, { ...movementKey('rb-seed'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 5, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id });
    await expectDbError(() => runtime.query(`INSERT INTO "StockMovement" ("organizationId","movementType","quantity","productId","baseUnitId","destinationWarehouseId","destinationLocationId","actorUserId","operation","idempotencyKey") VALUES ($1,'RECEIPT',1,$2,$3,$4,$5,$6,'x','y')`, [f.org.id, f.product.id, f.unit.id, f.warehouse.id, f.location.id, f.actor.id]), { code: '42501' });
    await expectDbError(() => runtime.query(`UPDATE "StockBalance" SET "onHandQuantity" = 0 WHERE "organizationId" = $1`, [f.org.id]), { code: '42501' });
    const before = await owner.query<{ movements: string; bal: string; events: string; idem: string; audit: string }>(
      `SELECT (SELECT count(*)::text FROM "StockMovement" WHERE "organizationId" = $1) AS movements, (SELECT "onHandQuantity"::text FROM "StockBalance" WHERE "organizationId" = $1 AND "productId" = $2 AND "warehouseId" = $3 AND "storageLocationId" = $4) AS bal, (SELECT count(*)::text FROM "StockReservationEvent" WHERE "organizationId" = $1) AS events, (SELECT count(*)::text FROM "IdempotencyRecord" WHERE "organizationId" = $1) AS idem, (SELECT count(*)::text FROM "AuditLog" WHERE "organizationId" = $1) AS audit`,
      [f.org.id, f.product.id, f.warehouse.id, f.location.id],
    );
    const b = before.rows[0]!;
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",2,$5,NULL,NULL,NULL,$6,$7,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`, [f.org.id, f.actor.id, key('rb-fail'), hashPayload({ rb: 'fail' }), f.product.id, f.warehouse.id, f.location.id]);
      await expectDbError(() => client.query(`SELECT 1/0`), { code: '22012' });
      await client.query('ROLLBACK');
    } finally { client.release(); }
    const after = await owner.query<{ movements: string; bal: string; events: string; idem: string; audit: string }>(
      `SELECT (SELECT count(*)::text FROM "StockMovement" WHERE "organizationId" = $1) AS movements, (SELECT "onHandQuantity"::text FROM "StockBalance" WHERE "organizationId" = $1 AND "productId" = $2 AND "warehouseId" = $3 AND "storageLocationId" = $4) AS bal, (SELECT count(*)::text FROM "StockReservationEvent" WHERE "organizationId" = $1) AS events, (SELECT count(*)::text FROM "IdempotencyRecord" WHERE "organizationId" = $1) AS idem, (SELECT count(*)::text FROM "AuditLog" WHERE "organizationId" = $1) AS audit`,
      [f.org.id, f.product.id, f.warehouse.id, f.location.id],
    );
    expect(after.rows[0]).toEqual(b);
    await expectZeroReconciliation(runtime, f.org.id);
  });
});

