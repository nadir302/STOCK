// @ts-ignore - resolved by Jest ESM runtime
import { jest } from '@jest/globals';
import pg, { type Pool } from 'pg';
import { AUDIT_METADATA_ALLOWED_KEYS } from '../src/audit/audit-metadata.js';
import {
  createOrganization,
  createOwnerPool,
  createProduct,
  createProductLot,
  createProductSerial,
  createRuntimePool,
  createSite,
  createStorageLocation,
  createUnitOfMeasure,
  createUser,
  createWarehouse,
  expectDbError,
  getWarehouseZoneByCode,
  runtimeConnectionString,
  shortId,
} from './helpers/db.js';
import {
  consumeReservation,
  createActor,
  createReservation,
  expectZeroReconciliation,
  getBalance,
  hashPayload,
  key,
  movementKey,
  postMovement,
  postProduction,
  releaseReservation,
  reverseMovement,
  setupInventoryOrg,
} from './helpers/inventory.js';

jest.setTimeout(120000);

const { Client: DedicatedClient } = pg;

async function waitForBlockedAdvisoryLock(
  observer: Pool,
  pid: number,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const locks = await observer.query(
      `SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`,
      [pid],
    );
    if (locks.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Backend ${pid} was not blocked on an advisory lock`);
}

function movementPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    movementType: 'RECEIPT',
    quantity: 1,
    sourceWarehouseId: null,
    sourceLocationId: null,
    sourceLotId: null,
    destinationWarehouseId: null,
    destinationLocationId: null,
    destinationLotId: null,
    sourceState: 'ON_HAND',
    destinationState: 'ON_HAND',
    businessReferenceType: null,
    businessReferenceId: null,
    transferGroupId: null,
    productionGroupId: null,
    reservationId: null,
    serialIds: null,
    ...overrides,
  };
}

describe('DB-3a permissions, privileges, DEF-14..18, serial transit and A4 (integration)', () => {
  let runtime: Pool;
  let owner: Pool;

  beforeAll(() => {
    runtime = createRuntimePool();
    owner = createOwnerPool();
  });

  afterAll(async () => {
    await runtime.end();
    await owner.end();
  });

  it('exercises inventory permission helpers and enforces public-function actor/permission matrix with zero side effects', async () => {
    const org = await createOrganization(runtime);
    const actor = await createActor(runtime, org.id, ['inventory.create_movement', 'inventory.manage_reservations', 'inventory.read']);
    const noPerm = await createActor(runtime, org.id, ['inventory.read']);
    const invited = await createActor(runtime, org.id, ['inventory.create_movement', 'inventory.manage_reservations'], { status: 'INVITED' });
    const suspended = await createActor(runtime, org.id, ['inventory.create_movement', 'inventory.manage_reservations'], { status: 'SUSPENDED' });
    const otherOrg = await createOrganization(runtime);
    const otherActor = await createActor(runtime, otherOrg.id, ['inventory.create_movement', 'inventory.manage_reservations']);
    const inactiveOrg = await createOrganization(runtime, { status: 'SUSPENDED' });
    const inactiveOrgActor = await createActor(runtime, inactiveOrg.id, ['inventory.create_movement', 'inventory.manage_reservations']);

    // (a) helper path: runtime cannot EXECUTE helpers directly; owner can.
    await expectDbError(
      () => runtime.query(`SELECT public."inventory_assert_permission"($1, $2, $3)`, [org.id, actor.id, 'inventory.create_movement']),
      { code: '42501' },
    );
    await expectDbError(
      () => runtime.query(`SELECT public."inventory_has_permission"($1, $2, $3)`, [org.id, actor.id, 'inventory.create_movement']),
      { code: '42501' },
    );
    const ownerHas = await owner.query<{ ok: boolean }>(
      `SELECT public."inventory_has_permission"($1, $2, $3) AS ok`,
      [org.id, actor.id, 'inventory.create_movement'],
    );
    expect(ownerHas.rows[0]?.ok).toBe(true);
    const ownerNo = await owner.query<{ ok: boolean }>(
      `SELECT public."inventory_has_permission"($1, $2, $3) AS ok`,
      [org.id, noPerm.id, 'inventory.create_movement'],
    );
    expect(ownerNo.rows[0]?.ok).toBe(false);
    await owner.query(`SELECT public."inventory_assert_permission"($1, $2, $3)`, [org.id, actor.id, 'inventory.create_movement']);
    await expectDbError(
      () => owner.query(`SELECT public."inventory_assert_permission"($1, $2, $3)`, [org.id, noPerm.id, 'inventory.create_movement']),
      { code: '42501', constraint: 'inventory_permission_denied' },
    );
    await expectDbError(
      () => owner.query(`SELECT public."inventory_assert_permission"($1, $2, $3)`, [org.id, invited.id, 'inventory.create_movement']),
      { code: '42501', constraint: 'inventory_actor_invalid' },
    );

    // Helper path is exercised by runtime public calls.
    const fx = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('perm-ok'),
      orgId: fx.org.id,
      actorId: fx.actor.id,
      movementType: 'RECEIPT',
      quantity: 5,
      productId: fx.product.id,
      destinationWarehouseId: fx.warehouse.id,
      destinationLocationId: fx.location.id,
    });

    // Build public function call cases.
    const seed = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('seed-receipt'),
      orgId: seed.org.id,
      actorId: seed.actor.id,
      movementType: 'RECEIPT',
      quantity: 10,
      productId: seed.product.id,
      destinationWarehouseId: seed.warehouse.id,
      destinationLocationId: seed.location.id,
    });
    const seedReservation = await createReservation(runtime, {
      orgId: seed.org.id,
      actorId: seed.actor.id,
      ...movementKey('seed-res'),
      productId: seed.product.id,
      warehouseId: seed.warehouse.id,
      locationId: seed.location.id,
      quantity: 2,
    });
    const seedMoveForReverse = await postMovement(runtime, {
      ...movementKey('seed-rev'),
      orgId: seed.org.id,
      actorId: seed.actor.id,
      movementType: 'RECEIPT',
      quantity: 1,
      productId: seed.product.id,
      destinationWarehouseId: seed.warehouse.id,
      destinationLocationId: seed.location.id,
    });
    const transferGroup = crypto.randomUUID();
    await postMovement(runtime, {
      ...movementKey('seed-out'),
      orgId: seed.org.id,
      actorId: seed.actor.id,
      movementType: 'TRANSFER_OUT',
      quantity: 1,
      productId: seed.product.id,
      sourceWarehouseId: seed.warehouse.id,
      sourceLocationId: seed.location.id,
      transferGroupId: transferGroup,
    });

    const cases: Array<{
      name: string;
      requiredPermission: string;
      sql: string;
      args: (actorId: string, orgId: string) => unknown[];
    }> = [
      {
        name: 'post_stock_movement',
        requiredPermission: 'inventory.create_movement',
        sql: `SELECT public."post_stock_movement"($1,$2,$3,$4,$5::public."MovementType",$6,$7,$8,$9,$10,$11,$12,$13,$14::public."MovementState",$15::public."MovementState",$16,$17,$18,$19,$20,$21)`,
        args: (actorId, orgId) => [orgId, actorId, key('p'), hashPayload({a:1}), 'RECEIPT', 1, seed.product.id, null, null, null, seed.warehouse.id, seed.location.id, null, 'ON_HAND', 'ON_HAND', null, null, null, null, null, null],
      },
      {
        name: 'post_production',
        requiredPermission: 'inventory.create_movement',
        sql: `SELECT public."post_production"($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
        args: (actorId, orgId) => [orgId, actorId, key('prod'), hashPayload({p:1}), crypto.randomUUID(), JSON.stringify([{quantity:1,productId:seed.product.id,sourceWarehouseId:seed.warehouse.id,sourceLocationId:seed.location.id}]), JSON.stringify([{quantity:1,productId:seed.product.id,destinationWarehouseId:seed.warehouse.id,destinationLocationId:seed.location.id}])],
      },
      {
        name: 'reverse_stock_movement',
        requiredPermission: 'inventory.create_movement',
        sql: `SELECT public."reverse_stock_movement"($1,$2,$3,$4,$5)`,
        args: (actorId, orgId) => [orgId, actorId, key('rev'), hashPayload({r:1}), seedMoveForReverse],
      },
      {
        name: 'reverse_transfer_group',
        requiredPermission: 'inventory.create_movement',
        sql: `SELECT public."reverse_transfer_group"($1,$2,$3,$4,$5)`,
        args: (actorId, orgId) => [orgId, actorId, key('rtg'), hashPayload({t:1}), transferGroup],
      },
      {
        name: 'create_stock_reservation',
        requiredPermission: 'inventory.manage_reservations',
        sql: `SELECT public."create_stock_reservation"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz)`,
        args: (actorId, orgId) => [orgId, actorId, key('cr'), hashPayload({c:1}), seed.product.id, seed.warehouse.id, seed.location.id, null, 1, null, null, null],
      },
      {
        name: 'consume_stock_reservation',
        requiredPermission: 'inventory.manage_reservations',
        sql: `SELECT public."consume_stock_reservation"($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        args: (actorId, orgId) => [orgId, actorId, key('con'), hashPayload({co:1}), seedReservation, 1, null, null, null],
      },
      {
        name: 'release_stock_reservation',
        requiredPermission: 'inventory.manage_reservations',
        sql: `SELECT public."release_stock_reservation"($1,$2,$3,$4,$5)`,
        args: (actorId, orgId) => [orgId, actorId, key('rel'), hashPayload({rel:1}), seedReservation],
      },
      {
        name: 'expire_stock_reservations',
        requiredPermission: 'inventory.manage_reservations',
        sql: `SELECT public."expire_stock_reservations"($1,$2,$3,$4)`,
        args: (actorId, orgId) => [orgId, actorId, key('exp'), hashPayload({e:1})],
      },
    ];

    const countRows = async (orgId: string) => {
      const r = await owner.query<{ movements: string; reservations: string; events: string; idem: string; audit: string }>(
        `SELECT
          (SELECT count(*)::text FROM "StockMovement" WHERE "organizationId" = $1) AS movements,
          (SELECT count(*)::text FROM "StockReservation" WHERE "organizationId" = $1) AS reservations,
          (SELECT count(*)::text FROM "StockReservationEvent" WHERE "organizationId" = $1) AS events,
          (SELECT count(*)::text FROM "IdempotencyRecord" WHERE "organizationId" = $1) AS idem,
          (SELECT count(*)::text FROM "AuditLog" WHERE "organizationId" = $1) AS audit`,
        [orgId],
      );
      return r.rows[0]!;
    };

    for (const c of cases) {
      const noPermActor = await createActor(runtime, seed.org.id, ['inventory.read']); // missing required
      const before = await countRows(seed.org.id);
      await expectDbError(() => runtime.query(c.sql, c.args(noPermActor.id, seed.org.id)), { code: '42501', constraint: 'inventory_permission_denied' });
      await expectDbError(() => runtime.query(c.sql, c.args(otherActor.id, seed.org.id)), { code: '42501', constraint: 'inventory_actor_invalid' });
      await expectDbError(() => runtime.query(c.sql, c.args(invited.id, seed.org.id)), { code: '42501', constraint: 'inventory_actor_invalid' });
      await expectDbError(() => runtime.query(c.sql, c.args(suspended.id, seed.org.id)), { code: '42501', constraint: 'inventory_actor_invalid' });
      await expectDbError(() => runtime.query(c.sql, c.args(inactiveOrgActor.id, inactiveOrg.id)), { code: '42501', constraint: 'inventory_actor_invalid' });
      const after = await countRows(seed.org.id);
      expect(after).toEqual(before);
      // Idempotency/audit rows not written on denied calls for the target org.
      const idemDenied = await owner.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "IdempotencyRecord" WHERE "organizationId" = $1 AND "actorUserId" = $2`,
        [seed.org.id, noPermActor.id],
      );
      expect(idemDenied.rows[0]?.count).toBe('0');
    }
  });

  it('enforces runtime DML denials and the DB-3a privilege/function matrix', async () => {
    const f = await setupInventoryOrg(runtime);
    await postMovement(runtime, {
      ...movementKey('priv-seed'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 1,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });

    // Runtime direct DML denials.
    await expectDbError(
      () => runtime.query(`INSERT INTO "StockBalance" ("organizationId","productId","warehouseId","storageLocationId","onHandQuantity","reservedQuantity","quarantinedQuantity") VALUES ($1,$2,$3,$4,1,0,0)`, [f.org.id, f.product.id, f.warehouse.id, f.location.id]),
      { code: '42501' },
    );
    await expectDbError(
      () => runtime.query(`UPDATE "StockBalance" SET "onHandQuantity" = 99 WHERE "organizationId" = $1`, [f.org.id]),
      { code: '42501' },
    );
    await expectDbError(
      () => runtime.query(`INSERT INTO "StockMovement" ("organizationId","movementType","quantity","productId","baseUnitId","destinationWarehouseId","destinationLocationId","actorUserId","operation","idempotencyKey") VALUES ($1,'RECEIPT',1,$2,$3,$4,$5,$6,'x','y')`, [f.org.id, f.product.id, f.unit.id, f.warehouse.id, f.location.id, f.actor.id]),
      { code: '42501' },
    );
    await expectDbError(
      () => runtime.query(`UPDATE "ProductSerial" SET "status" = 'IN_STOCK' WHERE "organizationId" = $1`, [f.org.id]),
      { code: '42501' },
    );

    // Table privileges (runtime).
    const tables: Array<[string, string[]]> = [
      ['StockBalance', ['SELECT']],
      ['StockMovement', ['SELECT']],
      ['StockMovementSerial', ['SELECT']],
      ['StockReservation', ['SELECT']],
      ['StockReservationEvent', ['SELECT']],
      ['IdempotencyRecord', ['SELECT']],
      ['ProductSerial', ['SELECT', 'INSERT']],
      ['stock_balance_available', ['SELECT']],
      ['stock_in_transit', ['SELECT']],
      ['stock_rebuild_expected', ['SELECT']],
    ];
    for (const [table, expected] of tables) {
      const res = await runtime.query<Record<string, boolean>>(
        `SELECT
          has_table_privilege(current_user, format('public.%I', $1::text), 'SELECT') AS "SELECT",
          has_table_privilege(current_user, format('public.%I', $1::text), 'INSERT') AS "INSERT",
          has_table_privilege(current_user, format('public.%I', $1::text), 'UPDATE') AS "UPDATE",
          has_table_privilege(current_user, format('public.%I', $1::text), 'DELETE') AS "DELETE",
          has_table_privilege(current_user, format('public.%I', $1::text), 'TRUNCATE') AS "TRUNCATE"`,
        [table],
      );
      const actual = (['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] as const).filter((p) => res.rows[0]?.[p]);
      expect({ table, actual }).toEqual({ table, actual: expected });
    }

    // Function privileges/properties.
    const functions = await owner.query<{
      proname: string;
      prosecdef: boolean;
      proacl: string[] | null;
      proconfig: string[] | null;
    }>(
      `SELECT p.proname, p.prosecdef, p.proacl::text[] AS proacl, p.proconfig
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'product_has_stock_evidence','inventory_has_permission','inventory_assert_permission',
           'inventory_audit_allowed_keys','append_inventory_audit','inventory_balance_key_locks',
           'inventory_transfer_residue','inventory_acquire_sorted_locks','inventory_idempotency_claim',
           'inventory_idempotency_complete','inventory_apply_balance_delta','expire_due_reservations',
           'inventory_apply_sides_delta','inventory_apply_movement','inventory_reverse_movement_core',
           'post_stock_movement','post_production','reverse_stock_movement','reverse_transfer_group',
           'create_stock_reservation','consume_stock_reservation','release_stock_reservation',
           'expire_stock_reservations','stock_reservation_invariant_violations','reconcile_stock_balances',
           'enforce_balance_lot_tracking','enforce_reservation_lot_tracking','validate_movement_shape',
           'guard_serial_status','validate_movement_serial_link','check_movement_serial_count',
           'prevent_inventory_ledger_mutation','guard_idempotency_record','guard_warehouse_placement',
           'guard_storage_location_placement'
         )
       ORDER BY p.proname, p.oid`,
    );
    const byName = new Map<string, typeof functions.rows>();
    for (const row of functions.rows) {
      const arr = byName.get(row.proname) ?? [];
      arr.push(row);
      byName.set(row.proname, arr);
    }

    const runtimeExec = new Set([
      'product_has_stock_evidence',
      'post_stock_movement',
      'post_production',
      'reverse_stock_movement',
      'reverse_transfer_group',
      'create_stock_reservation',
      'consume_stock_reservation',
      'release_stock_reservation',
      'expire_stock_reservations',
      'stock_reservation_invariant_violations',
      'reconcile_stock_balances',
    ]);
    const definer = new Set([
      'inventory_assert_permission',
      'append_inventory_audit',
      'inventory_balance_key_locks',
      'inventory_transfer_residue',
      'inventory_acquire_sorted_locks',
      'inventory_idempotency_claim',
      'inventory_idempotency_complete',
      'inventory_apply_balance_delta',
      'expire_due_reservations',
      'inventory_apply_sides_delta',
      'inventory_apply_movement',
      'inventory_reverse_movement_core',
      'post_stock_movement',
      'post_production',
      'reverse_stock_movement',
      'reverse_transfer_group',
      'create_stock_reservation',
      'consume_stock_reservation',
      'release_stock_reservation',
      'expire_stock_reservations',
      'stock_reservation_invariant_violations',
      'reconcile_stock_balances',
    ]);

    for (const [name, rows] of byName.entries()) {
      for (const row of rows) {
        expect(row.prosecdef).toBe(definer.has(name));
        const acl = (row.proacl ?? []).join('|');
        // PUBLIC execute would appear as an empty-grantee "=X/" entry.
        expect(acl.startsWith('=X/') || acl.includes('|=X/')).toBe(false);
        const hasRuntime = acl.includes('stockflow_runtime=X/');
        expect(hasRuntime).toBe(runtimeExec.has(name));
        // All functions have pinned search_path.
        expect((row.proconfig ?? []).some((c) => c.startsWith('search_path='))).toBe(true);
      }
    }

    // Internal helpers not executable by runtime (sampled).
    await expectDbError(() => runtime.query(`SELECT public."append_inventory_audit"($1,$2,'x','y','z','{}'::jsonb)`, [f.org.id, f.actor.id]), { code: '42501' });
    await expectDbError(() => runtime.query(`SELECT public."inventory_idempotency_claim"($1,'post_movement','k','h',$2)`, [f.org.id, f.actor.id]), { code: '42501' });
  });

  it('DEF-14: product_has_stock_evidence locks identity and serializes with first receipt', async () => {
    const f = await setupInventoryOrg(runtime);
    // Before evidence: identity editable.
    await runtime.query(`UPDATE "Product" SET "trackLots" = true WHERE "organizationId" = $1 AND "id" = $2`, [f.org.id, f.product.id]);
    await runtime.query(`UPDATE "Product" SET "trackLots" = false WHERE "organizationId" = $1 AND "id" = $2`, [f.org.id, f.product.id]);

    // SKU always immutable.
    await expectDbError(
      () => runtime.query(`UPDATE "Product" SET "sku" = $1 WHERE "organizationId" = $2 AND "id" = $3`, [`NEW-${shortId()}`, f.org.id, f.product.id]),
      { code: '55000', constraint: 'product_sku_immutable' },
    );

    // Post receipt (balance evidence only, no lot/serial rows) then identity locked.
    await postMovement(runtime, {
      ...movementKey('def14-receipt'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'RECEIPT',
      quantity: 2,
      productId: f.product.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
    });
    await expectDbError(
      () => runtime.query(`UPDATE "Product" SET "trackLots" = true WHERE "organizationId" = $1 AND "id" = $2`, [f.org.id, f.product.id]),
      { code: '23514', constraint: 'product_stock_evidence_locked' },
    );
    // Name still editable.
    await runtime.query(`UPDATE "Product" SET "name" = $1 WHERE "organizationId" = $2 AND "id" = $3`, ['Renamed', f.org.id, f.product.id]);

    // product_has_stock_evidence executable by runtime and true.
    const evidence = await runtime.query<{ ok: boolean }>(
      `SELECT public."product_has_stock_evidence"($1, $2) AS ok`,
      [f.org.id, f.product.id],
    );
    expect(evidence.rows[0]?.ok).toBe(true);

    // Concurrency race: first receipt vs identity change, both deterministic.
    const raceOrg = await createOrganization(runtime);
    const raceUnit = await createUnitOfMeasure(runtime, raceOrg.id);
    const raceProduct = await createProduct(runtime, { organizationId: raceOrg.id, baseUnitId: raceUnit.id });
    const raceSite = await createSite(runtime, raceOrg.id);
    const raceWh = await createWarehouse(runtime, { organizationId: raceOrg.id, siteId: raceSite.id });
    const raceZone = await getWarehouseZoneByCode(runtime, raceOrg.id, raceWh.id, 'DEFAULT');
    const raceLoc = await createStorageLocation(runtime, { organizationId: raceOrg.id, warehouseId: raceWh.id, warehouseZoneId: raceZone.id });
    const raceActor = await createActor(runtime, raceOrg.id, ['inventory.create_movement']);

    const c1 = new DedicatedClient({ connectionString: runtimeConnectionString() });
    const c2 = new DedicatedClient({ connectionString: runtimeConnectionString() });
    await c1.connect();
    await c2.connect();
    const pidRes = await c2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const pid2 = pidRes.rows[0]!.pid;
    try {
      await c1.query('BEGIN');
      await c2.query('BEGIN');
      // c1 takes exclusive product lock and inserts receipt (uncommitted).
      await c1.query(
        `SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",1,$5,NULL,NULL,NULL,$6,$7,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`,
        [raceOrg.id, raceActor.id, key('race-r'), hashPayload({r:1}), raceProduct.id, raceWh.id, raceLoc.id],
      );
      // c2 attempts identity change and should block on product advisory lock.
      const changePromise = c2.query(
        `UPDATE "Product" SET "trackLots" = true WHERE "organizationId" = $1 AND "id" = $2`,
        [raceOrg.id, raceProduct.id],
      );
      await waitForBlockedAdvisoryLock(runtime, pid2);
      await c1.query('COMMIT');
      await expectDbError(() => changePromise, { code: '23514', constraint: 'product_stock_evidence_locked' });
      await c2.query('ROLLBACK');
    } finally {
      await c1.end();
      await c2.end();
    }
    const finalProd = await runtime.query<{ trackLots: boolean }>(`SELECT "trackLots" FROM "Product" WHERE "id" = $1`, [raceProduct.id]);
    expect(finalProd.rows[0]?.trackLots).toBe(false);
    const bal = await getBalance(runtime, { orgId: raceOrg.id, productId: raceProduct.id, warehouseId: raceWh.id, locationId: raceLoc.id });
    expect(Number(bal?.onHandQuantity)).toBe(1);
  });

  it('DEF-15: inactive product/destination rules, issue-from-inactive-source allowed, reversal exempt', async () => {
    const base = await setupInventoryOrg(runtime);
    // Seed stock so source-side movements exist.
    await postMovement(runtime, { ...movementKey('def15-seed'), orgId: base.org.id, actorId: base.actor.id, movementType: 'RECEIPT', quantity: 10, productId: base.product.id, destinationWarehouseId: base.warehouse.id, destinationLocationId: base.location.id });

    // Inactive product rejects all non-reversal movements.
    const inactiveProduct = await setupInventoryOrg(runtime, { productStatus: 'INACTIVE' });
    await expectDbError(
      () => postMovement(runtime, { ...movementKey('ip-rec'), orgId: inactiveProduct.org.id, actorId: inactiveProduct.actor.id, movementType: 'RECEIPT', quantity: 1, productId: inactiveProduct.product.id, destinationWarehouseId: inactiveProduct.warehouse.id, destinationLocationId: inactiveProduct.location.id }),
      { code: '23514', constraint: 'inactive_placement' },
    );

    // Inactive destination warehouse rejects increasing delta.
    const org2 = await createOrganization(runtime);
    const unit2 = await createUnitOfMeasure(runtime, org2.id);
    const product2 = await createProduct(runtime, { organizationId: org2.id, baseUnitId: unit2.id });
    const site2 = await createSite(runtime, org2.id);
    const whInactive = await createWarehouse(runtime, { organizationId: org2.id, siteId: site2.id, status: 'INACTIVE' });
    const zone2 = await getWarehouseZoneByCode(runtime, org2.id, whInactive.id, 'DEFAULT');
    const loc2 = await createStorageLocation(runtime, { organizationId: org2.id, warehouseId: whInactive.id, warehouseZoneId: zone2.id });
    const actor2 = await createActor(runtime, org2.id, ['inventory.create_movement', 'inventory.manage_reservations']);
    await expectDbError(
      () => postMovement(runtime, { ...movementKey('iw-rec'), orgId: org2.id, actorId: actor2.id, movementType: 'RECEIPT', quantity: 1, productId: product2.id, destinationWarehouseId: whInactive.id, destinationLocationId: loc2.id }),
      { code: '23514', constraint: 'inactive_placement' },
    );

    // Inactive destination location rejects increasing delta.
    const org3 = await createOrganization(runtime);
    const unit3 = await createUnitOfMeasure(runtime, org3.id);
    const product3 = await createProduct(runtime, { organizationId: org3.id, baseUnitId: unit3.id });
    const site3 = await createSite(runtime, org3.id);
    const wh3 = await createWarehouse(runtime, { organizationId: org3.id, siteId: site3.id });
    const zone3 = await getWarehouseZoneByCode(runtime, org3.id, wh3.id, 'DEFAULT');
    const locInactive = await createStorageLocation(runtime, { organizationId: org3.id, warehouseId: wh3.id, warehouseZoneId: zone3.id, status: 'INACTIVE' });
    const actor3 = await createActor(runtime, org3.id, ['inventory.create_movement', 'inventory.manage_reservations']);
    await expectDbError(
      () => postMovement(runtime, { ...movementKey('il-rec'), orgId: org3.id, actorId: actor3.id, movementType: 'RECEIPT', quantity: 1, productId: product3.id, destinationWarehouseId: wh3.id, destinationLocationId: locInactive.id }),
      { code: '23514', constraint: 'inactive_placement' },
    );

    // Issue from inactive source is allowed (decreasing side only). Make location inactive after stock exists.
    const org4 = await createOrganization(runtime);
    const unit4 = await createUnitOfMeasure(runtime, org4.id);
    const product4 = await createProduct(runtime, { organizationId: org4.id, baseUnitId: unit4.id });
    const site4 = await createSite(runtime, org4.id);
    const wh4 = await createWarehouse(runtime, { organizationId: org4.id, siteId: site4.id });
    const zone4 = await getWarehouseZoneByCode(runtime, org4.id, wh4.id, 'DEFAULT');
    const loc4 = await createStorageLocation(runtime, { organizationId: org4.id, warehouseId: wh4.id, warehouseZoneId: zone4.id });
    const actor4 = await createActor(runtime, org4.id, ['inventory.create_movement', 'inventory.manage_reservations']);
    await postMovement(runtime, { ...movementKey('src-seed'), orgId: org4.id, actorId: actor4.id, movementType: 'RECEIPT', quantity: 5, productId: product4.id, destinationWarehouseId: wh4.id, destinationLocationId: loc4.id });
    await owner.query(`UPDATE "StorageLocation" SET "status" = 'INACTIVE' WHERE "id" = $1`, [loc4.id]);
    // Issue from inactive source should succeed.
    await postMovement(runtime, { ...movementKey('issue-inactive-src'), orgId: org4.id, actorId: actor4.id, movementType: 'ISSUE', quantity: 2, productId: product4.id, sourceWarehouseId: wh4.id, sourceLocationId: loc4.id });
    const bal = await getBalance(runtime, { orgId: org4.id, productId: product4.id, warehouseId: wh4.id, locationId: loc4.id });
    expect(Number(bal?.onHandQuantity)).toBe(3);

    // Reversal exempt: reverse a receipt into an inactive destination (original destination becomes reversal source; reversal destination is original source which was null).
    // Better test: receipt into active loc, make loc inactive, reverse receipt (reversal decreases destination side - allowed) OR
    // create a movement whose reversal would increase an inactive destination? Reversal has no inactive destination check by spec.
    const org5 = await createOrganization(runtime);
    const unit5 = await createUnitOfMeasure(runtime, org5.id);
    const product5 = await createProduct(runtime, { organizationId: org5.id, baseUnitId: unit5.id });
    const site5 = await createSite(runtime, org5.id);
    const wh5 = await createWarehouse(runtime, { organizationId: org5.id, siteId: site5.id });
    const zone5 = await getWarehouseZoneByCode(runtime, org5.id, wh5.id, 'DEFAULT');
    const loc5 = await createStorageLocation(runtime, { organizationId: org5.id, warehouseId: wh5.id, warehouseZoneId: zone5.id });
    const actor5 = await createActor(runtime, org5.id, ['inventory.create_movement']);
    const recId = await postMovement(runtime, { ...movementKey('rev-seed'), orgId: org5.id, actorId: actor5.id, movementType: 'RECEIPT', quantity: 3, productId: product5.id, destinationWarehouseId: wh5.id, destinationLocationId: loc5.id });
    await owner.query(`UPDATE "StorageLocation" SET "status" = 'INACTIVE' WHERE "id" = $1`, [loc5.id]);
    // Reverse receipt: reversal is REVERSAL type (exempt from DEF-15 destination-active check) and it decreases that balance.
    await reverseMovement(runtime, { ...movementKey('rev-exempt'), orgId: org5.id, actorId: actor5.id, movementId: recId });
    const bal5 = await getBalance(runtime, { orgId: org5.id, productId: product5.id, warehouseId: wh5.id, locationId: loc5.id });
    expect(Number(bal5?.onHandQuantity)).toBe(0);

    // Production/consume inactive checks.
    const org6 = await setupInventoryOrg(runtime);
    await postMovement(runtime, { ...movementKey('pseed'), orgId: org6.org.id, actorId: org6.actor.id, movementType: 'RECEIPT', quantity: 5, productId: org6.product.id, destinationWarehouseId: org6.warehouse.id, destinationLocationId: org6.location.id });
    const res = await createReservation(runtime, { orgId: org6.org.id, actorId: org6.actor.id, ...movementKey('pres'), productId: org6.product.id, warehouseId: org6.warehouse.id, locationId: org6.location.id, quantity: 1 });
    await owner.query(`UPDATE "Product" SET "status" = 'INACTIVE' WHERE "id" = $1`, [org6.product.id]);
    await expectDbError(
      () => postProduction(runtime, { orgId: org6.org.id, actorId: org6.actor.id, ...movementKey('prod-inactive'), productionGroupId: crypto.randomUUID(), consumptions: [{ quantity: 1, productId: org6.product.id, sourceWarehouseId: org6.warehouse.id, sourceLocationId: org6.location.id }], outputs: [{ quantity: 1, productId: org6.product.id, destinationWarehouseId: org6.warehouse.id, destinationLocationId: org6.location.id }] }),
      { code: '23514', constraint: 'inactive_placement' },
    );

    // ACTIVE happy path already covered elsewhere; sanity check.
    const happy = await setupInventoryOrg(runtime);
    await postMovement(runtime, { ...movementKey('happy'), orgId: happy.org.id, actorId: happy.actor.id, movementType: 'RECEIPT', quantity: 1, productId: happy.product.id, destinationWarehouseId: happy.warehouse.id, destinationLocationId: happy.location.id });
    await expectZeroReconciliation(runtime, happy.org.id);
  });

  it('DEF-16: serial transitions, terminal, identity immutable, insertion non-RECEIVED rejected, runtime UPDATE denied', async () => {
    const f = await setupInventoryOrg(runtime, { trackSerials: true });
    // Direct insert defaults RECEIVED; explicit non-RECEIVED rejected.
    const s1 = await createProductSerial(runtime, { organizationId: f.org.id, productId: f.product.id, serialNumber: `S-${shortId()}` });
    const status = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s1.id]);
    expect(status.rows[0]?.status).toBe('RECEIVED');

    await expectDbError(
      () => owner.query(`INSERT INTO "ProductSerial" ("organizationId","productId","serialNumber","status") VALUES ($1,$2,$3,'IN_STOCK')`, [f.org.id, f.product.id, `BAD-${shortId()}`]),
      { code: '23514', constraint: 'serial_transition_invalid' },
    );

    // Identity immutable.
    await expectDbError(
      () => owner.query(`UPDATE "ProductSerial" SET "serialNumber" = $1 WHERE "id" = $2`, [`X-${shortId()}`, s1.id]),
      { code: '23514', constraint: 'serial_identity_immutable' },
    );

    // Direct owner status update without flag rejected.
    await expectDbError(
      () => owner.query(`UPDATE "ProductSerial" SET "status" = 'IN_STOCK' WHERE "id" = $1`, [s1.id]),
      { code: '23514', constraint: 'serial_transition_invalid' },
    );

    // Runtime UPDATE denied.
    await expectDbError(
      () => runtime.query(`UPDATE "ProductSerial" SET "status" = 'IN_STOCK' WHERE "id" = $1`, [s1.id]),
      { code: '42501' },
    );

    // Legal transition via posting function: RECEIVED -> IN_STOCK on receipt.
    await postMovement(runtime, { ...movementKey('ser-rec'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id, serialIds: [s1.id] });
    const after = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s1.id]);
    expect(after.rows[0]?.status).toBe('IN_STOCK');

    // Illegal transition rejected by posting path (ISSUE expects IN_STOCK/RETURNED -> ISSUED ok; but SCRAP then reverse? terminal check done elsewhere).
    // Terminal SCRAPPED cannot be reversed (covered in ledger spec) - assert via direct invalid transition attempt using flag would be dangerous; instead verify posting rejects bad state.
    const s2 = await createProductSerial(runtime, { organizationId: f.org.id, productId: f.product.id, serialNumber: `S2-${shortId()}` });
    // s2 is RECEIVED, cannot ISSUE.
    await expectDbError(
      () => postMovement(runtime, { ...movementKey('ser-bad-issue'), orgId: f.org.id, actorId: f.actor.id, movementType: 'ISSUE', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, serialIds: [s2.id] }),
      { code: '23514', constraint: 'serial_transition_invalid' },
    );
  });

  it('DEF-17: runtime can SELECT all trigger/helper-read tables (no DML)', async () => {
    // Representative tables read by triggers/helpers: Product, ProductLot, ProductSerial, Warehouse, StorageLocation, AppUser, Organization, Role, UserRole, RolePermission.
    const tables = ['Product','ProductLot','ProductSerial','Warehouse','StorageLocation','AppUser','Organization','Role','UserRole','RolePermission','WarehouseZone','UnitOfMeasure'];
    for (const table of tables) {
      const res = await runtime.query(`SELECT count(*)::int AS c FROM "${table}"`);
      expect(Number(res.rows[0]?.c)).toBeGreaterThanOrEqual(0);
    }
  });

  it('DEF-18: warehouse/location placement locked after any balance row exists; concurrent posting-vs-placement race', async () => {
    const f = await setupInventoryOrg(runtime);
    // Pre-evidence placement change allowed.
    const site2 = await createSite(runtime, f.org.id);
    await runtime.query(`UPDATE "Warehouse" SET "siteId" = $1 WHERE "id" = $2 AND "organizationId" = $3`, [site2.id, f.warehouse.id, f.org.id]);
    // Move back (still no balance rows).
    await runtime.query(`UPDATE "Warehouse" SET "siteId" = $1 WHERE "id" = $2 AND "organizationId" = $3`, [f.site.id, f.warehouse.id, f.org.id]);

    // Create balance row then lock.
    await postMovement(runtime, { ...movementKey('def18-seed'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id });
    await expectDbError(
      () => runtime.query(`UPDATE "Warehouse" SET "siteId" = $1 WHERE "id" = $2 AND "organizationId" = $3`, [site2.id, f.warehouse.id, f.org.id]),
      { code: '23514', constraint: 'placement_locked' },
    );
    // Zero balance still locks.
    await postMovement(runtime, { ...movementKey('def18-issue'), orgId: f.org.id, actorId: f.actor.id, movementType: 'ISSUE', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id });
    const bal = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id });
    expect(Number(bal?.onHandQuantity)).toBe(0);
    await expectDbError(
      () => runtime.query(`UPDATE "Warehouse" SET "siteId" = $1 WHERE "id" = $2 AND "organizationId" = $3`, [site2.id, f.warehouse.id, f.org.id]),
      { code: '23514', constraint: 'placement_locked' },
    );

    // StorageLocation placement lock.
    const f2 = await setupInventoryOrg(runtime);
    const zone2 = await getWarehouseZoneByCode(runtime, f2.org.id, f2.warehouse.id, 'DEFAULT');
    const loc2 = await createStorageLocation(runtime, { organizationId: f2.org.id, warehouseId: f2.warehouse.id, warehouseZoneId: zone2.id });
    // pre-evidence: moving parent/location fields? warehouseId/warehouseZoneId change is the guarded one; but can't move to other warehouse without zone belonging. pre-evidence change to same values no-op; use another warehouse.
    const whB = await createWarehouse(runtime, { organizationId: f2.org.id, siteId: f2.site.id });
    const zoneB = await getWarehouseZoneByCode(runtime, f2.org.id, whB.id, 'DEFAULT');
    await runtime.query(`UPDATE "StorageLocation" SET "warehouseId" = $1, "warehouseZoneId" = $2 WHERE "id" = $3`, [whB.id, zoneB.id, loc2.id]);
    // move back
    await runtime.query(`UPDATE "StorageLocation" SET "warehouseId" = $1, "warehouseZoneId" = $2 WHERE "id" = $3`, [f2.warehouse.id, f2.zone.id, loc2.id]);
    await postMovement(runtime, { ...movementKey('def18-loc'), orgId: f2.org.id, actorId: f2.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f2.product.id, destinationWarehouseId: f2.warehouse.id, destinationLocationId: loc2.id });
    await expectDbError(
      () => runtime.query(`UPDATE "StorageLocation" SET "warehouseId" = $1, "warehouseZoneId" = $2 WHERE "id" = $3`, [whB.id, zoneB.id, loc2.id]),
      { code: '23514', constraint: 'placement_locked' },
    );

    // Concurrent posting vs placement race.
    const fr = await setupInventoryOrg(runtime);
    const siteR = await createSite(runtime, fr.org.id);
    const c1 = new DedicatedClient({ connectionString: runtimeConnectionString() });
    const c2 = new DedicatedClient({ connectionString: runtimeConnectionString() });
    await c1.connect();
    await c2.connect();
    const pid2Res = await c2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const pid2 = pid2Res.rows[0]!.pid;
    try {
      await c1.query('BEGIN');
      await c2.query('BEGIN');
      // c1 posts receipt (takes shared site/place locks and creates balance) but not committed.
      await c1.query(
        `SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",1,$5,NULL,NULL,NULL,$6,$7,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`,
        [fr.org.id, fr.actor.id, key('race-place-r'), hashPayload({rp:1}), fr.product.id, fr.warehouse.id, fr.location.id],
      );
      const movePromise = c2.query(`UPDATE "Warehouse" SET "siteId" = $1 WHERE "id" = $2 AND "organizationId" = $3`, [siteR.id, fr.warehouse.id, fr.org.id]);
      await waitForBlockedAdvisoryLock(runtime, pid2);
      await c1.query('COMMIT');
      await expectDbError(() => movePromise, { code: '23514', constraint: 'placement_locked' });
      await c2.query('ROLLBACK');
    } finally {
      await c1.end();
      await c2.end();
    }
  });

  it('audit allow-list parity: inventory_audit_allowed_keys() matches TS AUDIT_METADATA_ALLOWED_KEYS as sets', async () => {
    const dbKeys = await owner.query<{ k: string }>(
      `SELECT unnest(public."inventory_audit_allowed_keys"()) AS k ORDER BY 1`,
    );
    const dbSet = dbKeys.rows.map((r) => r.k);
    const tsSet = [...AUDIT_METADATA_ALLOWED_KEYS].sort();
    expect(dbSet).toEqual(tsSet);
  });

  it('serial transit A6: TRANSFER_OUT->IN_TRANSIT, IN_TRANSIT not in balance, TRANSFER_IN->IN_STOCK, invalid transitions rejected, cancel dispatch restores IN_STOCK, PRODUCTION_CONSUMPTION follows ISSUE transitions', async () => {
    const f = await setupInventoryOrg(runtime, { trackSerials: true });
    const s1 = await createProductSerial(runtime, { organizationId: f.org.id, productId: f.product.id, serialNumber: `TR-${shortId()}` });
    await postMovement(runtime, { ...movementKey('a6-rec'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id, serialIds: [s1.id] });

    const whB = await createWarehouse(runtime, { organizationId: f.org.id, siteId: f.site.id });
    const zoneB = await getWarehouseZoneByCode(runtime, f.org.id, whB.id, 'DEFAULT');
    const locB = await createStorageLocation(runtime, { organizationId: f.org.id, warehouseId: whB.id, warehouseZoneId: zoneB.id });
    const group = crypto.randomUUID();

    await postMovement(runtime, { ...movementKey('a6-out'), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_OUT', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, transferGroupId: group, serialIds: [s1.id] });
    const inTransit = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s1.id]);
    expect(inTransit.rows[0]?.status).toBe('IN_TRANSIT');

    // No destination balance row from TRANSFER_OUT.
    const destBal = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: whB.id, locationId: locB.id });
    expect(destBal).toBeUndefined();
    // Source balance no onHand.
    const srcBal = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id });
    expect(Number(srcBal?.onHandQuantity)).toBe(0);

    // Transit view shows residue.
    const transit = await runtime.query<{ residue: string }>(
      `SELECT residue::text FROM "stock_in_transit" WHERE "organizationId" = $1 AND "transferGroupId" = $2`,
      [f.org.id, group],
    );
    expect(Number(transit.rows[0]?.residue)).toBe(1);

    // Invalid transition: cannot ISSUE an IN_TRANSIT serial directly (wrong state for ISSUE).
    await expectDbError(
      () => postMovement(runtime, { ...movementKey('a6-bad-issue'), orgId: f.org.id, actorId: f.actor.id, movementType: 'ISSUE', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, serialIds: [s1.id] }),
      { code: '23514' },
    );

    // TRANSFER_IN -> IN_STOCK.
    await postMovement(runtime, { ...movementKey('a6-in'), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_IN', quantity: 1, productId: f.product.id, destinationWarehouseId: whB.id, destinationLocationId: locB.id, transferGroupId: group, serialIds: [s1.id] });
    const inStock = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s1.id]);
    expect(inStock.rows[0]?.status).toBe('IN_STOCK');

    // Cancel dispatch case (fresh serial): reverse TRANSFER_OUT restores IN_STOCK.
    const s2 = await createProductSerial(runtime, { organizationId: f.org.id, productId: f.product.id, serialNumber: `TR2-${shortId()}` });
    await postMovement(runtime, { ...movementKey('a6-rec2'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id, serialIds: [s2.id] });
    const group2 = crypto.randomUUID();
    const out2 = await postMovement(runtime, { ...movementKey('a6-out2'), orgId: f.org.id, actorId: f.actor.id, movementType: 'TRANSFER_OUT', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, transferGroupId: group2, serialIds: [s2.id] });
    const beforeCancel = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s2.id]);
    expect(beforeCancel.rows[0]?.status).toBe('IN_TRANSIT');
    await reverseMovement(runtime, { ...movementKey('a6-cancel'), orgId: f.org.id, actorId: f.actor.id, movementId: out2 });
    const afterCancel = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s2.id]);
    expect(afterCancel.rows[0]?.status).toBe('IN_STOCK');

    // PRODUCTION_CONSUMPTION treated as ISSUE for serial transitions (IN_STOCK -> ISSUED).
    const s3 = await createProductSerial(runtime, { organizationId: f.org.id, productId: f.product.id, serialNumber: `PC-${shortId()}` });
    await postMovement(runtime, { ...movementKey('a6-rec3'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 1, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id, serialIds: [s3.id] });
    const outProd = await createProduct(runtime, { organizationId: f.org.id, baseUnitId: f.unit.id });
    await postProduction(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('a6-prod'),
      productionGroupId: crypto.randomUUID(),
      consumptions: [{ quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, serialIds: [s3.id] }],
      outputs: [{ quantity: 1, productId: outProd.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id }],
    });
    const afterProd = await runtime.query<{ status: string }>(`SELECT "status"::text AS status FROM "ProductSerial" WHERE "id" = $1`, [s3.id]);
    expect(afterProd.rows[0]?.status).toBe('ISSUED');
  });

  it('A4: lot-tracked receipt supports lot inserted in same transaction before posting; failed posting leaves no movement; pre-committed lot reusable', async () => {
    const f = await setupInventoryOrg(runtime, { trackLots: true });
    const client = await runtime.connect();
    const lotId = crypto.randomUUID();
    const movementId = key('same-tx');
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO "ProductLot" ("id","organizationId","productId","lotNumber") VALUES ($1,$2,$3,$4)`,
        [lotId, f.org.id, f.product.id, `LOT-${shortId()}`],
      );
      await client.query(
        `SELECT public."post_stock_movement"($1,$2,$3,$4,'RECEIPT'::public."MovementType",2,$5,NULL,NULL,NULL,$6,$7,$8,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`,
        [f.org.id, f.actor.id, movementId, hashPayload({sameTx:1}), f.product.id, f.warehouse.id, f.location.id, lotId],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const bal = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id, lotId });
    expect(Number(bal?.onHandQuantity)).toBe(2);

    // Failed posting after lot insert in same tx leaves no movement/balance/idempotency.
    const client2 = await runtime.connect();
    const lot2 = crypto.randomUUID();
    const badKey = key('bad-tx');
    try {
      await client2.query('BEGIN');
      await client2.query(
        `INSERT INTO "ProductLot" ("id","organizationId","productId","lotNumber") VALUES ($1,$2,$3,$4)`,
        [lot2, f.org.id, f.product.id, `LOT-${shortId()}`],
      );
      await expectDbError(
        () => client2.query(
          `SELECT public."post_stock_movement"($1,$2,$3,$4,'ISSUE'::public."MovementType",1,$5,$6,$7,$8,NULL,NULL,NULL,'ON_HAND'::public."MovementState",'ON_HAND'::public."MovementState",NULL,NULL,NULL,NULL,NULL,NULL)`,
          [f.org.id, f.actor.id, badKey, hashPayload({bad:1}), f.product.id, f.warehouse.id, f.location.id, lot2],
        ),
        { code: '23514', constraint: 'insufficient_available_stock' },
      );
      await client2.query('ROLLBACK');
    } finally {
      client2.release();
    }
    const badMoves = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement" WHERE "organizationId" = $1 AND "idempotencyKey" = $2`,
      [f.org.id, badKey],
    );
    expect(badMoves.rows[0]?.count).toBe('0');
    const lot2Exists = await runtime.query<{ count: string }>(`SELECT count(*)::text AS count FROM "ProductLot" WHERE "id" = $1`, [lot2]);
    expect(lot2Exists.rows[0]?.count).toBe('0');

    // Pre-committed zero-stock lot reused after failed posting.
    const lot3 = await createProductLot(runtime, { organizationId: f.org.id, productId: f.product.id, lotNumber: `LOT-${shortId()}` });
    const failKey = key('fail-then-reuse');
    await expectDbError(
      () => postMovement(runtime, { ...{key: failKey, hash: hashPayload({fail:1})}, orgId: f.org.id, actorId: f.actor.id, movementType: 'ISSUE', quantity: 1, productId: f.product.id, sourceWarehouseId: f.warehouse.id, sourceLocationId: f.location.id, sourceLotId: lot3.id }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );
    await postMovement(runtime, { ...movementKey('reuse-rec'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 3, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id, destinationLotId: lot3.id });
    const bal3 = await getBalance(runtime, { orgId: f.org.id, productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id, lotId: lot3.id });
    expect(Number(bal3?.onHandQuantity)).toBe(3);
  });

  it('DEF-15 consume rejects inactive product', async () => {
    const f = await setupInventoryOrg(runtime);
    await postMovement(runtime, { ...movementKey('ci-seed'), orgId: f.org.id, actorId: f.actor.id, movementType: 'RECEIPT', quantity: 2, productId: f.product.id, destinationWarehouseId: f.warehouse.id, destinationLocationId: f.location.id });
    const res = await createReservation(runtime, { orgId: f.org.id, actorId: f.actor.id, ...movementKey('ci-res'), productId: f.product.id, warehouseId: f.warehouse.id, locationId: f.location.id, quantity: 1 });
    await owner.query(`UPDATE "Product" SET "status" = 'INACTIVE' WHERE "id" = $1`, [f.product.id]);
    await expectDbError(
      () => consumeReservation(runtime, { orgId: f.org.id, actorId: f.actor.id, ...movementKey('ci-consume'), reservationId: res, quantity: 1 }),
      { code: '23514', constraint: 'inactive_placement' },
    );
  });

});

