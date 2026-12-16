import { createHash, randomUUID } from 'node:crypto';
import type { DbClient } from './db.js';
import {
  assignRole,
  createOrganization,
  createProduct,
  createRole,
  createSite,
  createStorageLocation,
  createUnitOfMeasure,
  createUser,
  createWarehouse,
  getWarehouseZoneByCode,
} from './db.js';

export function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function key(prefix = 'key'): string {
  return `${prefix}-${randomUUID()}`;
}

export const INVENTORY_PERMISSIONS = [
  'inventory.read',
  'inventory.create_movement',
  'inventory.manage_reservations',
] as const;

export interface InventoryOrgFixture {
  org: { id: string; slug: string };
  unit: { id: string; code: string };
  product: { id: string; sku: string };
  site: { id: string; code: string };
  warehouse: { id: string; code: string };
  zone: { id: string; code: string };
  location: { id: string; code: string };
  actor: { id: string; email: string };
  role: { id: string; code: string };
}

export async function setupInventoryOrg(
  db: DbClient,
  options: {
    permissions?: readonly string[];
    productStatus?: 'ACTIVE' | 'INACTIVE';
    trackLots?: boolean;
    trackSerials?: boolean;
    orgStatus?: 'ACTIVE' | 'SUSPENDED';
    actorStatus?: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  } = {},
): Promise<InventoryOrgFixture> {
  const org = await createOrganization(db, { status: options.orgStatus });
  const unit = await createUnitOfMeasure(db, org.id);
  const product = await createProduct(db, {
    organizationId: org.id,
    baseUnitId: unit.id,
    status: options.productStatus,
    trackLots: options.trackLots,
    trackSerials: options.trackSerials,
  });
  const site = await createSite(db, org.id);
  const warehouse = await createWarehouse(db, {
    organizationId: org.id,
    siteId: site.id,
  });
  const zone = await getWarehouseZoneByCode(db, org.id, warehouse.id, 'DEFAULT');
  const location = await createStorageLocation(db, {
    organizationId: org.id,
    warehouseId: warehouse.id,
    warehouseZoneId: zone.id,
  });
  const role = await createRole(db, org.id);
  for (const permission of options.permissions ?? INVENTORY_PERMISSIONS) {
    await db.query(
      `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
       VALUES ($1, $2, $3)`,
      [org.id, role.id, permission],
    );
  }
  const actor = await createUser(db, {
    organizationId: org.id,
    status: options.actorStatus,
  });
  await assignRole(db, org.id, actor.id, role.id);
  return { org, unit, product, site, warehouse, zone, location, actor, role };
}

export async function createActor(
  db: DbClient,
  organizationId: string,
  permissions: readonly string[],
  options: {
    status?: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  } = {},
): Promise<{ id: string; email: string; roleId: string }> {
  const role = await createRole(db, organizationId);
  for (const permission of permissions) {
    await db.query(
      `INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionCode")
       VALUES ($1, $2, $3)`,
      [organizationId, role.id, permission],
    );
  }
  const user = await createUser(db, {
    organizationId,
    status: options.status,
  });
  await assignRole(db, organizationId, user.id, role.id);
  return { ...user, roleId: role.id };
}

export interface PostMovementInput {
  orgId: string;
  actorId: string;
  key: string;
  hash: string;
  movementType:
    | 'RECEIPT'
    | 'ISSUE'
    | 'TRANSFER_OUT'
    | 'TRANSFER_IN'
    | 'CUSTOMER_RETURN'
    | 'SUPPLIER_RETURN'
    | 'SCRAP'
    | 'QUARANTINE_HOLD'
    | 'QUARANTINE_RELEASE';
  quantity: string | number;
  productId: string;
  sourceWarehouseId?: string | null;
  sourceLocationId?: string | null;
  sourceLotId?: string | null;
  destinationWarehouseId?: string | null;
  destinationLocationId?: string | null;
  destinationLotId?: string | null;
  sourceState?: 'ON_HAND' | 'QUARANTINED';
  destinationState?: 'ON_HAND' | 'QUARANTINED';
  businessReferenceType?: string | null;
  businessReferenceId?: string | null;
  transferGroupId?: string | null;
  productionGroupId?: string | null;
  reservationId?: string | null;
  serialIds?: string[] | null;
}

export async function postMovement(
  db: DbClient,
  input: PostMovementInput,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT public."post_stock_movement"(
       $1, $2, $3, $4, $5::public."MovementType", $6, $7,
       $8, $9, $10, $11, $12, $13,
       $14::public."MovementState", $15::public."MovementState",
       $16, $17, $18, $19, $20, $21
     ) AS id`,
    [
      input.orgId,
      input.actorId,
      input.key,
      input.hash,
      input.movementType,
      String(input.quantity),
      input.productId,
      input.sourceWarehouseId ?? null,
      input.sourceLocationId ?? null,
      input.sourceLotId ?? null,
      input.destinationWarehouseId ?? null,
      input.destinationLocationId ?? null,
      input.destinationLotId ?? null,
      input.sourceState ?? 'ON_HAND',
      input.destinationState ?? 'ON_HAND',
      input.businessReferenceType ?? null,
      input.businessReferenceId ?? null,
      input.transferGroupId ?? null,
      input.productionGroupId ?? null,
      input.reservationId ?? null,
      input.serialIds ?? null,
    ],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('post_stock_movement returned no id');
  return id;
}

export async function createReservation(
  db: DbClient,
  input: {
    orgId: string;
    actorId: string;
    key: string;
    hash: string;
    productId: string;
    warehouseId: string;
    locationId: string;
    lotId?: string | null;
    quantity: string | number;
    expiresAt?: string | null;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT public."create_stock_reservation"(
       $1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, NULL, $10::timestamptz
     ) AS id`,
    [
      input.orgId,
      input.actorId,
      input.key,
      input.hash,
      input.productId,
      input.warehouseId,
      input.locationId,
      input.lotId ?? null,
      String(input.quantity),
      input.expiresAt ?? null,
    ],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('create_stock_reservation returned no id');
  return id;
}

export async function consumeReservation(
  db: DbClient,
  input: {
    orgId: string;
    actorId: string;
    key: string;
    hash: string;
    reservationId: string;
    quantity: string | number;
    serialIds?: string[] | null;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT public."consume_stock_reservation"(
       $1, $2, $3, $4, $5, $6, $7, NULL, NULL
     ) AS id`,
    [
      input.orgId,
      input.actorId,
      input.key,
      input.hash,
      input.reservationId,
      String(input.quantity),
      input.serialIds ?? null,
    ],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('consume_stock_reservation returned no id');
  return id;
}

export async function releaseReservation(
  db: DbClient,
  input: {
    orgId: string;
    actorId: string;
    key: string;
    hash: string;
    reservationId: string;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT public."release_stock_reservation"($1, $2, $3, $4, $5) AS id`,
    [
      input.orgId,
      input.actorId,
      input.key,
      input.hash,
      input.reservationId,
    ],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('release_stock_reservation returned no id');
  return id;
}

export async function expireReservations(
  db: DbClient,
  input: { orgId: string; actorId: string; key: string; hash: string },
): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT public."expire_stock_reservations"($1, $2, $3, $4) AS count`,
    [input.orgId, input.actorId, input.key, input.hash],
  );
  const count = result.rows[0]?.count;
  if (count === undefined) throw new Error('expire_stock_reservations returned no count');
  return count;
}

export async function reverseMovement(
  db: DbClient,
  input: {
    orgId: string;
    actorId: string;
    key: string;
    hash: string;
    movementId: string;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT public."reverse_stock_movement"($1, $2, $3, $4, $5) AS id`,
    [input.orgId, input.actorId, input.key, input.hash, input.movementId],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('reverse_stock_movement returned no id');
  return id;
}

export async function postProduction(
  db: DbClient,
  input: {
    orgId: string;
    actorId: string;
    key: string;
    hash: string;
    productionGroupId: string;
    consumptions: unknown;
    outputs: unknown;
  },
): Promise<string[]> {
  const result = await db.query<{ ids: string[] }>(
    `SELECT public."post_production"(
       $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb
     ) AS ids`,
    [
      input.orgId,
      input.actorId,
      input.key,
      input.hash,
      input.productionGroupId,
      JSON.stringify(input.consumptions),
      JSON.stringify(input.outputs),
    ],
  );
  const ids = result.rows[0]?.ids;
  if (!ids) throw new Error('post_production returned no ids');
  return ids;
}

export function movementKey(prefix: string): { key: string; hash: string } {
  return { key: key(prefix), hash: hashPayload({ prefix, nonce: randomUUID() }) };
}

export interface BalanceRow {
  onHandQuantity: string;
  reservedQuantity: string;
  quarantinedQuantity: string;
  availableQuantity: string;
}

export async function getBalance(
  db: DbClient,
  input: {
    orgId: string;
    productId: string;
    warehouseId: string;
    locationId: string;
    lotId?: string | null;
  },
): Promise<BalanceRow | undefined> {
  const result = await db.query<BalanceRow>(
    `SELECT "onHandQuantity"::text, "reservedQuantity"::text,
            "quarantinedQuantity"::text, "availableQuantity"::text
     FROM public."stock_balance_available"
     WHERE "organizationId" = $1 AND "productId" = $2
       AND "warehouseId" = $3 AND "storageLocationId" = $4
       AND "lotId" IS NOT DISTINCT FROM $5::uuid`,
    [
      input.orgId,
      input.productId,
      input.warehouseId,
      input.locationId,
      input.lotId ?? null,
    ],
  );
  return result.rows[0];
}

export async function expectZeroReconciliation(
  db: DbClient,
  orgId?: string,
): Promise<void> {
  const result = await db.query(
    `SELECT * FROM public."reconcile_stock_balances"($1::uuid)`,
    [orgId ?? null],
  );
  if (result.rows.length > 0) {
    throw new Error(
      `Expected zero reconciliation drift, received ${JSON.stringify(result.rows)}`,
    );
  }
}
