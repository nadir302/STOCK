// @ts-ignore - resolved by Jest ESM runtime
import { jest } from '@jest/globals';
import type { Pool } from 'pg';
import {
  createOwnerPool,
  createProductLot,
  createRuntimePool,
  expectDbError,
  shortId,
} from './helpers/db.js';
import {
  consumeReservation,
  createReservation,
  expectZeroReconciliation,
  expireReservations,
  getBalance,
  hashPayload,
  movementKey,
  postMovement,
  releaseReservation,
  setupInventoryOrg,
  type InventoryOrgFixture,
} from './helpers/inventory.js';

jest.setTimeout(120000);

async function receipt(
  db: Pool,
  f: InventoryOrgFixture,
  quantity: number,
  options: {
    locationId?: string;
    warehouseId?: string;
    lotId?: string | null;
    destinationState?: 'ON_HAND' | 'QUARANTINED';
  } = {},
): Promise<string> {
  return postMovement(db, {
    ...movementKey('receipt'),
    orgId: f.org.id,
    actorId: f.actor.id,
    movementType: 'RECEIPT',
    quantity,
    productId: f.product.id,
    destinationWarehouseId: options.warehouseId ?? f.warehouse.id,
    destinationLocationId: options.locationId ?? f.location.id,
    destinationLotId: options.lotId ?? null,
    destinationState: options.destinationState ?? 'ON_HAND',
  });
}

async function expectBalance(
  db: Pool,
  f: InventoryOrgFixture,
  expected: {
    onHand: number;
    reserved: number;
    quarantined: number;
    lotId?: string | null;
  },
): Promise<void> {
  const row = await getBalance(db, {
    orgId: f.org.id,
    productId: f.product.id,
    warehouseId: f.warehouse.id,
    locationId: f.location.id,
    lotId: expected.lotId ?? null,
  });
  expect(row).toBeDefined();
  expect(Number(row?.onHandQuantity)).toBe(expected.onHand);
  expect(Number(row?.reservedQuantity)).toBe(expected.reserved);
  expect(Number(row?.quarantinedQuantity)).toBe(expected.quarantined);
  expect(Number(row?.availableQuantity)).toBe(
    expected.onHand - expected.reserved - expected.quarantined,
  );
}

async function reservationState(
  db: Pool,
  reservationId: string,
): Promise<{
  status: string;
  quantity: number;
  quantityConsumed: number;
  events: { eventType: string; quantityDelta: number; movementId: string | null }[];
}> {
  const result = await db.query<{
    status: string;
    quantity: string;
    quantityConsumed: string;
  }>(
    `SELECT "status"::text, "quantity"::text, "quantityConsumed"::text
     FROM "StockReservation" WHERE "id" = $1`,
    [reservationId],
  );
  const row = result.rows[0];
  if (!row) throw new Error(`Reservation ${reservationId} not found`);
  const events = await db.query<{
    eventType: string;
    quantityDelta: string;
    movementId: string | null;
  }>(
    `SELECT "eventType"::text, "quantityDelta"::text, "movementId"
     FROM "StockReservationEvent"
     WHERE "reservationId" = $1 ORDER BY "occurredAt", "id"`,
    [reservationId],
  );
  return {
    status: row.status,
    quantity: Number(row.quantity),
    quantityConsumed: Number(row.quantityConsumed),
    events: events.rows.map((event) => ({
      eventType: event.eventType,
      quantityDelta: Number(event.quantityDelta),
      movementId: event.movementId,
    })),
  };
}

async function expectNoInvariantViolations(db: Pool, orgId: string): Promise<void> {
  const violations = await db.query(
    'SELECT * FROM public."stock_reservation_invariant_violations"($1::uuid)',
    [orgId],
  );
  expect(violations.rows).toHaveLength(0);
}

describe('DB-3a stock reservations and expiry (integration)', () => {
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

  it('manages reservation lifecycle, partial and full consumption, release, and event ledger invariants', async () => {
    const f = await setupInventoryOrg(runtime);
    await receipt(runtime, f, 20);
    await expectBalance(runtime, f, { onHand: 20, reserved: 0, quarantined: 0 });

    const reservationId = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('create-res'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 12,
    });
    await expectBalance(runtime, f, { onHand: 20, reserved: 12, quarantined: 0 });
    let state = await reservationState(runtime, reservationId);
    expect(state).toMatchObject({
      status: 'ACTIVE',
      quantity: 12,
      quantityConsumed: 0,
    });
    expect(state.events).toEqual([
      { eventType: 'CREATED', quantityDelta: 12, movementId: null },
    ]);

    const consumeKey = movementKey('consume-partial');
    const movementId = await consumeReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...consumeKey,
      reservationId,
      quantity: 5,
    });
    const retryMovement = await consumeReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...consumeKey,
      reservationId,
      quantity: 5,
    });
    expect(retryMovement).toBe(movementId);
    await expectDbError(
      () =>
        consumeReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          key: consumeKey.key,
          hash: hashPayload({ different: true }),
          reservationId,
          quantity: 5,
        }),
      { code: '23514', constraint: 'idempotency_payload_mismatch' },
    );

    const movement = await runtime.query<{
      movementType: string;
      quantity: string;
      reservationId: string | null;
      sourceWarehouseId: string | null;
      sourceLocationId: string | null;
    }>(
      `SELECT "movementType"::text, "quantity"::text, "reservationId",
              "sourceWarehouseId", "sourceLocationId"
       FROM "StockMovement" WHERE "id" = $1`,
      [movementId],
    );
    expect(movement.rows[0]).toEqual({
      movementType: 'ISSUE',
      quantity: '5.000000',
      reservationId,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
    });

    await expectBalance(runtime, f, { onHand: 15, reserved: 7, quarantined: 0 });
    state = await reservationState(runtime, reservationId);
    expect(state).toMatchObject({
      status: 'ACTIVE',
      quantity: 12,
      quantityConsumed: 5,
    });
    expect(state.events).toEqual([
      { eventType: 'CREATED', quantityDelta: 12, movementId: null },
      { eventType: 'CONSUMED', quantityDelta: -5, movementId },
    ]);

    const releasedId = await releaseReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('release-res'),
      reservationId,
    });
    expect(releasedId).toBe(reservationId);
    await expectBalance(runtime, f, { onHand: 15, reserved: 0, quarantined: 0 });
    state = await reservationState(runtime, reservationId);
    expect(state).toMatchObject({
      status: 'RELEASED',
      quantity: 12,
      quantityConsumed: 5,
    });
    expect(state.events).toEqual([
      { eventType: 'CREATED', quantityDelta: 12, movementId: null },
      { eventType: 'CONSUMED', quantityDelta: -5, movementId },
      { eventType: 'RELEASED', quantityDelta: -7, movementId: null },
    ]);

    await expectDbError(
      () =>
        releaseReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('release-again'),
          reservationId,
        }),
      { code: '23514', constraint: 'reservation_not_active' },
    );
    await expectDbError(
      () =>
        consumeReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('consume-released'),
          reservationId,
          quantity: 1,
        }),
      { code: '23514', constraint: 'reservation_not_active' },
    );

    const fullId = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('create-full'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 3,
    });
    const fullMovement = await consumeReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('consume-full'),
      reservationId: fullId,
      quantity: 3,
    });
    await expectBalance(runtime, f, { onHand: 12, reserved: 0, quarantined: 0 });
    const fullState = await reservationState(runtime, fullId);
    expect(fullState).toMatchObject({
      status: 'CONSUMED',
      quantity: 3,
      quantityConsumed: 3,
    });
    expect(fullState.events).toEqual([
      { eventType: 'CREATED', quantityDelta: 3, movementId: null },
      { eventType: 'CONSUMED', quantityDelta: -3, movementId: fullMovement },
    ]);
    await expectDbError(
      () =>
        consumeReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('consume-consumed'),
          reservationId: fullId,
          quantity: 1,
        }),
      { code: '23514', constraint: 'reservation_not_active' },
    );

    // Reserved quantity rebuilds from the append-only event ledger per key.
    const keyDrift = await runtime.query<{
      stored: string;
      event_sum: string;
    }>(
      `SELECT b."reservedQuantity"::text AS stored,
              COALESCE((
                SELECT SUM(e."quantityDelta")
                FROM "StockReservationEvent" e
                JOIN "StockReservation" r
                  ON r."organizationId" = e."organizationId"
                 AND r."id" = e."reservationId"
                WHERE r."organizationId" = b."organizationId"
                  AND r."productId" = b."productId"
                  AND r."warehouseId" = b."warehouseId"
                  AND r."storageLocationId" = b."storageLocationId"
                  AND r."lotId" IS NOT DISTINCT FROM b."lotId"
              ), 0)::text AS event_sum
       FROM "StockBalance" b
       WHERE b."organizationId" = $1`,
      [f.org.id],
    );
    for (const row of keyDrift.rows) {
      expect(Number(row.stored)).toBe(Number(row.event_sum));
    }
    await expectNoInvariantViolations(runtime, f.org.id);
    await expectZeroReconciliation(runtime, f.org.id);

    const auditActions = await runtime.query<{ action: string; count: string }>(
      `SELECT "action", count(*)::text AS count FROM "AuditLog"
       WHERE "organizationId" = $1 GROUP BY "action" ORDER BY "action"`,
      [f.org.id],
    );
    const actions = Object.fromEntries(
      auditActions.rows.map((row) => [row.action, Number(row.count)]),
    );
    expect(actions['inventory.reservation.created']).toBeGreaterThanOrEqual(2);
    expect(actions['inventory.reservation.consumed']).toBeGreaterThanOrEqual(2);
    expect(actions['inventory.reservation.released']).toBeGreaterThanOrEqual(1);
    expect(actions['inventory.movement.posted']).toBeGreaterThanOrEqual(3);

    // Reservation events are append-only even for the owner.
    await expectDbError(
      () =>
        owner.query(
          'UPDATE "StockReservationEvent" SET "quantityDelta" = "quantityDelta" WHERE "reservationId" = $1',
          [reservationId],
        ),
      { code: '55000', constraint: 'inventory_ledger_append_only' },
    );
    await expectDbError(
      () =>
        owner.query('DELETE FROM "StockReservationEvent" WHERE "reservationId" = $1', [
          reservationId,
        ]),
      { code: '55000', constraint: 'inventory_ledger_append_only' },
    );
    await expectDbError(
      () => owner.query('TRUNCATE "StockReservationEvent"'),
      { code: '55000', constraint: 'inventory_ledger_append_only' },
    );
  });

  it('enforces available and quarantine rules, validation constraints, and lot-tracked reservations', async () => {
    const f = await setupInventoryOrg(runtime);

    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('no-stock'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: 1,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );

    await receipt(runtime, f, 10);
    await postMovement(runtime, {
      ...movementKey('hold'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'QUARANTINE_HOLD',
      quantity: 6,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
      destinationWarehouseId: f.warehouse.id,
      destinationLocationId: f.location.id,
      sourceState: 'ON_HAND',
      destinationState: 'QUARANTINED',
    });
    await expectBalance(runtime, f, { onHand: 10, reserved: 0, quarantined: 6 });

    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('too-much'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: 5,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );
    await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('exact-available'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 4,
    });
    await expectBalance(runtime, f, { onHand: 10, reserved: 4, quarantined: 6 });
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('none-left'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: 1,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );

    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('zero-qty'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: 0,
        }),
      { code: '23514', constraint: 'reservation_quantity_invalid' },
    );
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('negative-qty'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: -2,
        }),
      { code: '23514', constraint: 'reservation_quantity_invalid' },
    );
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          ...movementKey('past-expiry'),
          productId: f.product.id,
          warehouseId: f.warehouse.id,
          locationId: f.location.id,
          quantity: 1,
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      { code: '23514', constraint: 'reservation_expiry_in_past' },
    );

    await expectDbError(
      () =>
        runtime.query(
          `SELECT public."create_stock_reservation"(
             $1, $2, $3, $4, NULL, $5, $6, NULL, 1
           )`,
          [
            f.org.id,
            f.actor.id,
            movementKey('missing-product').key,
            hashPayload({ missing: 'product' }),
            f.warehouse.id,
            f.location.id,
          ],
        ),
      { code: '23514', constraint: 'reservation_shape_invalid' },
    );

    // Direct-to-quarantined stock is never reservable.
    const fq = await setupInventoryOrg(runtime);
    await receipt(runtime, fq, 5, { destinationState: 'QUARANTINED' });
    await expectBalance(runtime, fq, { onHand: 5, reserved: 0, quarantined: 5 });
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: fq.org.id,
          actorId: fq.actor.id,
          ...movementKey('quarantined'),
          productId: fq.product.id,
          warehouseId: fq.warehouse.id,
          locationId: fq.location.id,
          quantity: 1,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );

    // Lot-tracked products require a lot on the balance, reservation, and events.
    const fl = await setupInventoryOrg(runtime, { trackLots: true });
    const lot = await createProductLot(runtime, {
      organizationId: fl.org.id,
      productId: fl.product.id,
      lotNumber: `LOT-${shortId()}`,
    });
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: fl.org.id,
          actorId: fl.actor.id,
          ...movementKey('lot-missing'),
          productId: fl.product.id,
          warehouseId: fl.warehouse.id,
          locationId: fl.location.id,
          quantity: 1,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );
    await receipt(runtime, fl, 7, { lotId: lot.id });
    await expectDbError(
      () =>
        createReservation(runtime, {
          orgId: fl.org.id,
          actorId: fl.actor.id,
          ...movementKey('lot-missing-2'),
          productId: fl.product.id,
          warehouseId: fl.warehouse.id,
          locationId: fl.location.id,
          quantity: 1,
        }),
      { code: '23514', constraint: 'insufficient_available_stock' },
    );
    // A lot-less owner-side StockReservation is rejected by the tracking trigger.
    await expectDbError(
      () =>
        owner.query(
          `INSERT INTO "StockReservation"
             ("organizationId", "productId", "warehouseId", "storageLocationId",
              "quantity", "createdByUserId")
           VALUES ($1, $2, $3, $4, 1, $5)`,
          [fl.org.id, fl.product.id, fl.warehouse.id, fl.location.id, fl.actor.id],
        ),
      { code: '23514', constraint: 'balance_lot_tracking_invalid' },
    );
    const lotReservation = await createReservation(runtime, {
      orgId: fl.org.id,
      actorId: fl.actor.id,
      ...movementKey('lot-res'),
      productId: fl.product.id,
      warehouseId: fl.warehouse.id,
      locationId: fl.location.id,
      lotId: lot.id,
      quantity: 2,
    });
    await expectBalance(runtime, fl, {
      onHand: 7,
      reserved: 2,
      quarantined: 0,
      lotId: lot.id,
    });
    await consumeReservation(runtime, {
      orgId: fl.org.id,
      actorId: fl.actor.id,
      ...movementKey('lot-consume'),
      reservationId: lotReservation,
      quantity: 2,
    });
    await expectBalance(runtime, fl, {
      onHand: 5,
      reserved: 0,
      quarantined: 0,
      lotId: lot.id,
    });
    await expectNoInvariantViolations(runtime, fl.org.id);
    await expectZeroReconciliation(runtime, fl.org.id);
  });

  it('expires due reservations with sweep keys, partial consumption, and stored count idempotency', async () => {
    const f = await setupInventoryOrg(runtime);
    await receipt(runtime, f, 20);

    const res1 = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('expire-res-1'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 8,
    });
    await consumeReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('expire-consume'),
      reservationId: res1,
      quantity: 3,
    });
    const res2 = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('expire-res-2'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 5,
    });
    // Test setup: move both expiries into the past as owner. The runtime sweep
    // itself never accepts a past expiresAt on create.
    await owner.query(
      `UPDATE "StockReservation"
       SET "expiresAt" = clock_timestamp() - interval '1 minute'
       WHERE "id" = ANY($1::uuid[])`,
      [[res1, res2]],
    );

    const sweepKey = movementKey('sweep');
    const firstCount = await expireReservations(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...sweepKey,
    });
    expect(firstCount).toBe(2);
    await expectBalance(runtime, f, { onHand: 17, reserved: 0, quarantined: 0 });

    const state1 = await reservationState(runtime, res1);
    expect(state1).toMatchObject({
      status: 'EXPIRED',
      quantity: 8,
      quantityConsumed: 3,
    });
    expect(state1.events).toEqual([
      { eventType: 'CREATED', quantityDelta: 8, movementId: null },
      {
        eventType: 'CONSUMED',
        quantityDelta: -3,
        movementId: expect.any(String),
      },
      { eventType: 'EXPIRED', quantityDelta: -5, movementId: null },
    ]);
    const state2 = await reservationState(runtime, res2);
    expect(state2).toMatchObject({
      status: 'EXPIRED',
      quantity: 5,
      quantityConsumed: 0,
    });
    expect(state2.events).toEqual([
      { eventType: 'CREATED', quantityDelta: 5, movementId: null },
      { eventType: 'EXPIRED', quantityDelta: -5, movementId: null },
    ]);

    const expiredAudit = await runtime.query<{
      metadata: { operation?: string; reservationId?: string };
    }>(
      `SELECT "metadata" FROM "AuditLog"
       WHERE "organizationId" = $1
         AND "action" = 'inventory.reservation.expired'
       ORDER BY "occurredAt", "id"`,
      [f.org.id],
    );
    expect(expiredAudit.rows).toHaveLength(2);
    for (const row of expiredAudit.rows) {
      expect(row.metadata.operation).toBe('expire_reservations');
    }

    const idempotency = await runtime.query<{
      status: string;
      responseType: string | null;
      responseId: string | null;
    }>(
      `SELECT "status"::text, "responseType", "responseId" FROM "IdempotencyRecord"
       WHERE "organizationId" = $1 AND "operation" = 'expire_reservations'
         AND "idempotencyKey" = $2`,
      [f.org.id, sweepKey.key],
    );
    expect(idempotency.rows[0]).toEqual({
      status: 'COMPLETED',
      responseType: 'reservation_count',
      responseId: '2',
    });

    // Stored response on retry: a newly due reservation is not swept by the
    // same key, proving the stored count is returned without touching state.
    const res3 = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('expire-res-3'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 2,
    });
    await owner.query(
      `UPDATE "StockReservation"
       SET "expiresAt" = clock_timestamp() - interval '1 minute'
       WHERE "id" = $1`,
      [res3],
    );
    const replayCount = await expireReservations(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...sweepKey,
    });
    expect(replayCount).toBe(2);
    expect((await reservationState(runtime, res3)).status).toBe('ACTIVE');
    await expectDbError(
      () =>
        expireReservations(runtime, {
          orgId: f.org.id,
          actorId: f.actor.id,
          key: sweepKey.key,
          hash: hashPayload({ different: true }),
        }),
      { code: '23514', constraint: 'idempotency_payload_mismatch' },
    );

    // Each sweep run needs a unique idempotency key.
    const secondSweepCount = await expireReservations(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('sweep-2'),
    });
    expect(secondSweepCount).toBe(1);
    expect((await reservationState(runtime, res3)).status).toBe('EXPIRED');
    await expectBalance(runtime, f, { onHand: 17, reserved: 0, quarantined: 0 });

    const emptySweep = await expireReservations(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('sweep-empty'),
    });
    expect(emptySweep).toBe(0);
    await expectNoInvariantViolations(runtime, f.org.id);
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('lazily expires due reservations on create and ISSUE and serializes concurrent lazy-expiry callers', async () => {
    const f = await setupInventoryOrg(runtime);
    await receipt(runtime, f, 10);

    const res1 = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('lazy-res-1'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 6,
    });
    await owner.query(
      `UPDATE "StockReservation"
       SET "expiresAt" = clock_timestamp() - interval '1 minute'
       WHERE "id" = $1`,
      [res1],
    );
    const res2 = await createReservation(runtime, {
      orgId: f.org.id,
      actorId: f.actor.id,
      ...movementKey('lazy-create'),
      productId: f.product.id,
      warehouseId: f.warehouse.id,
      locationId: f.location.id,
      quantity: 4,
    });
    expect((await reservationState(runtime, res1)).status).toBe('EXPIRED');
    expect((await reservationState(runtime, res1)).events).toEqual([
      { eventType: 'CREATED', quantityDelta: 6, movementId: null },
      { eventType: 'EXPIRED', quantityDelta: -6, movementId: null },
    ]);
    expect((await reservationState(runtime, res2)).status).toBe('ACTIVE');
    await expectBalance(runtime, f, { onHand: 10, reserved: 4, quarantined: 0 });
    const lazyAudit = await runtime.query<{ metadata: { operation?: string } }>(
      `SELECT "metadata" FROM "AuditLog"
       WHERE "organizationId" = $1 AND "action" = 'inventory.reservation.expired'
         AND "targetId" = $2
       ORDER BY "occurredAt", "id"`,
      [f.org.id, res1],
    );
    expect(lazyAudit.rows).toHaveLength(1);
    expect(lazyAudit.rows[0]?.metadata.operation).toBe('create_reservation');

    await owner.query(
      `UPDATE "StockReservation"
       SET "expiresAt" = clock_timestamp() - interval '1 minute'
       WHERE "id" = $1`,
      [res2],
    );
    const issueId = await postMovement(runtime, {
      ...movementKey('lazy-issue'),
      orgId: f.org.id,
      actorId: f.actor.id,
      movementType: 'ISSUE',
      quantity: 2,
      productId: f.product.id,
      sourceWarehouseId: f.warehouse.id,
      sourceLocationId: f.location.id,
    });
    expect(issueId).toBeTruthy();
    expect((await reservationState(runtime, res2)).status).toBe('EXPIRED');
    await expectBalance(runtime, f, { onHand: 8, reserved: 0, quarantined: 0 });
    const issueAudit = await runtime.query<{ metadata: { operation?: string } }>(
      `SELECT "metadata" FROM "AuditLog"
       WHERE "organizationId" = $1 AND "action" = 'inventory.reservation.expired'
         AND "targetId" = $2
       ORDER BY "occurredAt", "id"`,
      [f.org.id, res2],
    );
    expect(issueAudit.rows).toHaveLength(1);
    expect(issueAudit.rows[0]?.metadata.operation).toBe('post_movement');

    // Two concurrent lazy-expiry callers produce exactly one EXPIRED event.
    const fc = await setupInventoryOrg(runtime);
    await receipt(runtime, fc, 5);
    const due = await createReservation(runtime, {
      orgId: fc.org.id,
      actorId: fc.actor.id,
      ...movementKey('lazy-race-res'),
      productId: fc.product.id,
      warehouseId: fc.warehouse.id,
      locationId: fc.location.id,
      quantity: 3,
    });
    await owner.query(
      `UPDATE "StockReservation"
       SET "expiresAt" = clock_timestamp() - interval '1 minute'
       WHERE "id" = $1`,
      [due],
    );
    const results = await Promise.allSettled([
      postMovement(runtime, {
        ...movementKey('lazy-race-issue-1'),
        orgId: fc.org.id,
        actorId: fc.actor.id,
        movementType: 'ISSUE',
        quantity: 1,
        productId: fc.product.id,
        sourceWarehouseId: fc.warehouse.id,
        sourceLocationId: fc.location.id,
      }),
      postMovement(runtime, {
        ...movementKey('lazy-race-issue-2'),
        orgId: fc.org.id,
        actorId: fc.actor.id,
        movementType: 'ISSUE',
        quantity: 1,
        productId: fc.product.id,
        sourceWarehouseId: fc.warehouse.id,
        sourceLocationId: fc.location.id,
      }),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    const expiredEvents = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockReservationEvent"
       WHERE "reservationId" = $1 AND "eventType" = 'EXPIRED'`,
      [due],
    );
    expect(expiredEvents.rows[0]?.count).toBe('1');
    expect((await reservationState(runtime, due)).status).toBe('EXPIRED');
    await expectBalance(runtime, fc, { onHand: 3, reserved: 0, quarantined: 0 });
    await expectNoInvariantViolations(runtime, fc.org.id);
    await expectZeroReconciliation(runtime, fc.org.id);
    await expectNoInvariantViolations(runtime, f.org.id);
    await expectZeroReconciliation(runtime, f.org.id);
  });

  it('serializes double consume, consume vs expire, and reserve vs issue races safely', async () => {
    // Double consume race.
    const f1 = await setupInventoryOrg(runtime);
    await receipt(runtime, f1, 10);
    const res1 = await createReservation(runtime, {
      orgId: f1.org.id,
      actorId: f1.actor.id,
      ...movementKey('race-double-res'),
      productId: f1.product.id,
      warehouseId: f1.warehouse.id,
      locationId: f1.location.id,
      quantity: 5,
    });
    const doubleConsume = await Promise.allSettled([
      consumeReservation(runtime, {
        orgId: f1.org.id,
        actorId: f1.actor.id,
        ...movementKey('race-consume-1'),
        reservationId: res1,
        quantity: 5,
      }),
      consumeReservation(runtime, {
        orgId: f1.org.id,
        actorId: f1.actor.id,
        ...movementKey('race-consume-2'),
        reservationId: res1,
        quantity: 5,
      }),
    ]);
    expect(
      doubleConsume.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejectedConsume = doubleConsume.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejectedConsume).toBeDefined();
    const consumeError = rejectedConsume?.reason as {
      code?: string;
      constraint?: string;
    };
    expect(consumeError.code).toBe('23514');
    expect(['reservation_not_active', 'reservation_quantity_exceeded']).toContain(
      consumeError.constraint,
    );
    const issueMovements = await runtime.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "StockMovement"
       WHERE "reservationId" = $1`,
      [res1],
    );
    expect(issueMovements.rows[0]?.count).toBe('1');
    expect((await reservationState(runtime, res1)).events.filter(
      (event) => event.eventType === 'CONSUMED',
    )).toHaveLength(1);
    await expectBalance(runtime, f1, { onHand: 5, reserved: 0, quarantined: 0 });
    await expectNoInvariantViolations(runtime, f1.org.id);
    await expectZeroReconciliation(runtime, f1.org.id);

    // Consume vs expire race.
    const f2 = await setupInventoryOrg(runtime);
    await receipt(runtime, f2, 10);
    const res2 = await createReservation(runtime, {
      orgId: f2.org.id,
      actorId: f2.actor.id,
      ...movementKey('race-expire-res'),
      productId: f2.product.id,
      warehouseId: f2.warehouse.id,
      locationId: f2.location.id,
      quantity: 4,
    });
    await owner.query(
      `UPDATE "StockReservation"
       SET "expiresAt" = clock_timestamp() - interval '1 minute'
       WHERE "id" = $1`,
      [res2],
    );
    const [consumeOutcome, expireOutcome] = await Promise.allSettled([
      consumeReservation(runtime, {
        orgId: f2.org.id,
        actorId: f2.actor.id,
        ...movementKey('race-consume-expire'),
        reservationId: res2,
        quantity: 4,
      }),
      expireReservations(runtime, {
        orgId: f2.org.id,
        actorId: f2.actor.id,
        ...movementKey('race-sweep'),
      }),
    ]);
    expect(expireOutcome.status).toBe('fulfilled');
    const sweepCount =
      expireOutcome.status === 'fulfilled' ? expireOutcome.value : -1;
    const finalState = await reservationState(runtime, res2);
    const consumedEvents = finalState.events.filter(
      (event) => event.eventType === 'CONSUMED',
    );
    const expiredEvents = finalState.events.filter(
      (event) => event.eventType === 'EXPIRED',
    );
    if (consumeOutcome.status === 'fulfilled') {
      expect(finalState.status).toBe('CONSUMED');
      expect(sweepCount).toBe(0);
      expect(consumedEvents).toHaveLength(1);
      expect(expiredEvents).toHaveLength(0);
      await expectBalance(runtime, f2, { onHand: 6, reserved: 0, quarantined: 0 });
    } else {
      const error = consumeOutcome.reason as {
        code?: string;
        constraint?: string;
      };
      expect(error.code).toBe('23514');
      expect(error.constraint).toBe('reservation_not_active');
      expect(finalState.status).toBe('EXPIRED');
      expect(sweepCount).toBe(1);
      expect(consumedEvents).toHaveLength(0);
      expect(expiredEvents).toHaveLength(1);
      await expectBalance(runtime, f2, { onHand: 10, reserved: 0, quarantined: 0 });
    }
    await expectNoInvariantViolations(runtime, f2.org.id);
    await expectZeroReconciliation(runtime, f2.org.id);

    // Reserve vs issue race on the same available quantity.
    const f3 = await setupInventoryOrg(runtime);
    await receipt(runtime, f3, 10);
    const [reserveOutcome, issueOutcome] = await Promise.allSettled([
      createReservation(runtime, {
        orgId: f3.org.id,
        actorId: f3.actor.id,
        ...movementKey('race-reserve'),
        productId: f3.product.id,
        warehouseId: f3.warehouse.id,
        locationId: f3.location.id,
        quantity: 7,
      }),
      postMovement(runtime, {
        ...movementKey('race-issue'),
        orgId: f3.org.id,
        actorId: f3.actor.id,
        movementType: 'ISSUE',
        quantity: 7,
        productId: f3.product.id,
        sourceWarehouseId: f3.warehouse.id,
        sourceLocationId: f3.location.id,
      }),
    ]);
    expect(
      [reserveOutcome, issueOutcome].filter(
        (result) => result.status === 'fulfilled',
      ),
    ).toHaveLength(1);
    const rejected = [reserveOutcome, issueOutcome].find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    const error = rejected?.reason as { code?: string; constraint?: string };
    expect(error.code).toBe('23514');
    expect(error.constraint).toBe('insufficient_available_stock');
    if (reserveOutcome.status === 'fulfilled') {
      await expectBalance(runtime, f3, { onHand: 10, reserved: 7, quarantined: 0 });
    } else {
      await expectBalance(runtime, f3, { onHand: 3, reserved: 0, quarantined: 0 });
    }
    await expectNoInvariantViolations(runtime, f3.org.id);
    await expectZeroReconciliation(runtime, f3.org.id);
  });
});

