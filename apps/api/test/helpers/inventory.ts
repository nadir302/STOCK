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
    businessReferenceType?: string | null;
    businessReferenceId?: string | null;
    expiresAt?: string | null;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT public."create_stock_reservation"(
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz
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
      input.businessReferenceType ?? null,
      input.businessReferenceId ?? null,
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


export const DB3B_PERMISSIONS = [
  ...INVENTORY_PERMISSIONS,
  'inventory.adjust',
  'inventory.approve_adjustment',
  'inventory.count',
] as const;

export async function createStockAdjustment(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string; operation?: string;
  productId: string; warehouseId: string; locationId: string; lotId?: string | null;
  state?: 'ON_HAND'|'QUARANTINED'; quantityDelta: string|number; reasonCode: string; note?: string|null;
}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."create_stock_adjustment"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::public."MovementState",$11,$12,$13) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'adjustment.create',input.key,input.hash,input.productId,input.warehouseId,input.locationId,input.lotId??null,input.state??'ON_HAND',String(input.quantityDelta),input.reasonCode,input.note??null]);
  if(!r.rows[0]?.id) throw new Error('create_stock_adjustment returned no id');
  return r.rows[0].id;
}
export async function approveStockAdjustment(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;adjustmentId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."approve_stock_adjustment"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'adjustment.approve',input.key,input.hash,input.adjustmentId]);
  if(!r.rows[0]?.id) throw new Error('approve_stock_adjustment returned no id');
  return r.rows[0].id;
}
export async function postStockAdjustment(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;adjustmentId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."post_stock_adjustment"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'adjustment.post',input.key,input.hash,input.adjustmentId]);
  if(!r.rows[0]?.id) throw new Error('post_stock_adjustment returned no id');
  return r.rows[0].id;
}
export async function createInventoryCount(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;warehouseId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."create_inventory_count"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'count.create',input.key,input.hash,input.warehouseId]);
  if(!r.rows[0]?.id) throw new Error('create_inventory_count returned no id');
  return r.rows[0].id;
}
export async function addInventoryCountLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;countId:string;productId:string;locationId:string;lotId?:string|null;bucket?:'UNQUARANTINED'|'QUARANTINED';expectedQuantity?:string|number;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."add_inventory_count_line"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::public."CountBucket",$11) AS id`,[input.orgId,input.actorId,input.operation ?? 'count.add_line',input.key,input.hash,input.countId,input.productId,input.locationId,input.lotId??null,input.bucket??'UNQUARANTINED',String(input.expectedQuantity ?? 0)]);
  if(!r.rows[0]?.id) throw new Error('add_inventory_count_line returned no id');
  return r.rows[0].id;
}
export async function recordInventoryCountLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;countLineId:string;countedQuantity:string|number;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."record_inventory_count_line"($1,$2,$3,$4,$5,$6,$7) AS id`,[input.orgId,input.actorId,input.operation ?? 'count.record',input.key,input.hash,input.countLineId,String(input.countedQuantity)]);
  if(!r.rows[0]?.id) throw new Error('record_inventory_count_line returned no id');
  return r.rows[0].id;
}
export async function submitInventoryCount(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;countId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."submit_inventory_count"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'count.submit',input.key,input.hash,input.countId]);
  if(!r.rows[0]?.id) throw new Error('submit_inventory_count returned no id');
  return r.rows[0].id;
}
export async function approveInventoryCount(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;countId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."approve_inventory_count"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'count.approve',input.key,input.hash,input.countId]);
  if(!r.rows[0]?.id) throw new Error('approve_inventory_count returned no id');
  return r.rows[0].id;
}
export async function postInventoryCount(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;countId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."post_inventory_count"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'count.post',input.key,input.hash,input.countId]);
  if(!r.rows[0]?.id) throw new Error('post_inventory_count returned no id');
  return r.rows[0].id;
}
export async function createTransferDiscrepancy(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;transferGroupId:string;productId:string;lotId?:string|null;quantity:string|number;resolutionNote?:string|null;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."create_transfer_discrepancy"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS id`,[input.orgId,input.actorId,input.operation ?? 'discrepancy.create',input.key,input.hash,input.transferGroupId,input.productId,input.lotId??null,String(input.quantity),input.resolutionNote??null]);
  if(!r.rows[0]?.id) throw new Error('create_transfer_discrepancy returned no id');
  return r.rows[0].id;
}
export async function decideTransferDiscrepancy(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;discrepancyId:string;approve:boolean;resolutionNote?:string|null;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."decide_transfer_discrepancy"($1,$2,$3,$4,$5,$6,$7,$8) AS id`,[input.orgId,input.actorId,input.operation ?? 'discrepancy.decide',input.key,input.hash,input.discrepancyId,input.approve,input.resolutionNote??null]);
  if(!r.rows[0]?.id) throw new Error('decide_transfer_discrepancy returned no id');
  return r.rows[0].id;
}
export async function cancelTransferDiscrepancy(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;discrepancyId:string;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."cancel_transfer_discrepancy"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'discrepancy.cancel',input.key,input.hash,input.discrepancyId]);
  if(!r.rows[0]?.id) throw new Error('cancel_transfer_discrepancy returned no id');
  return r.rows[0].id;
}
export async function resolveTransferDiscrepancy(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;discrepancyId:string;resolutionKind:'RETURN'|'WRITE_OFF';quantity:string|number;destinationLocationId?:string|null;destinationState?:'ON_HAND'|'QUARANTINED';note?:string|null;operation?:string;}): Promise<string> {
  const r = await db.query<{id:string}>(`SELECT public."resolve_transfer_discrepancy"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::public."MovementState",$11) AS id`,[input.orgId,input.actorId,input.operation ?? 'discrepancy.resolve',input.key,input.hash,input.discrepancyId,input.resolutionKind,String(input.quantity),input.destinationLocationId??null,input.destinationState??'ON_HAND',input.note??null]);
  if(!r.rows[0]?.id) throw new Error('resolve_transfer_discrepancy returned no id');
  return r.rows[0].id;
}


export const DB4_PERMISSIONS = [
  ...DB3B_PERMISSIONS,
  'purchasing.read',
  'purchasing.manage_supplier',
  'purchasing.create_po',
  'purchasing.approve_po',
  'purchasing.receive_po',
  'purchasing.cancel_po',
] as const;

export async function createSupplier(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;code:string;name:string;operation?:string;contactName?:string|null;currencyCode?:string|null;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_supplier"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_supplier',input.key,input.hash,input.code,input.name,input.contactName ?? null,null,null,null,input.currencyCode ?? null,null]);
  if(!r.rows[0]?.id) throw new Error('create_supplier returned no id'); return r.rows[0].id;
}
export async function updateSupplierStatus(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;supplierId:string;name:string;status:'ACTIVE'|'INACTIVE';operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."update_supplier"($1,$2,$3,$4,$5,$6,$7,$8::public."SupplierStatus",$9,$10,$11,$12,$13,$14) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'update_supplier',input.key,input.hash,input.supplierId,input.name,input.status,null,null,null,null,null,null]);
  if(!r.rows[0]?.id) throw new Error('update_supplier returned no id'); return r.rows[0].id;
}
export async function createPurchaseOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;supplierId:string;poNumber:string;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_purchase_order"($1,$2,$3,$4,$5,$6,$7,$8) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_purchase_order',input.key,input.hash,input.supplierId,input.poNumber,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('create_purchase_order returned no id'); return r.rows[0].id;
}
export async function addPurchaseOrderLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;poId:string;lineNo:number;productId:string;orderedQuantity:string|number;overReceiptTolerance?:string|number;warehouseId:string;locationId:string;unitPrice?:string|number|null;currencyCode?:string|null;expectedDate?:string|null;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."add_purchase_order_line"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'add_purchase_order_line',input.key,input.hash,input.poId,input.lineNo,input.productId,String(input.orderedQuantity),String(input.overReceiptTolerance ?? 0),input.warehouseId,input.locationId,input.unitPrice==null?null:String(input.unitPrice),input.currencyCode ?? null,input.expectedDate ?? null,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('add_purchase_order_line returned no id'); return r.rows[0].id;
}
export async function submitPurchaseOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;poId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."submit_purchase_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'submit_purchase_order',input.key,input.hash,input.poId]);
  if(!r.rows[0]?.id) throw new Error('submit_purchase_order returned no id'); return r.rows[0].id;
}
export async function approvePurchaseOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;poId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."approve_purchase_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'approve_purchase_order',input.key,input.hash,input.poId]);
  if(!r.rows[0]?.id) throw new Error('approve_purchase_order returned no id'); return r.rows[0].id;
}
export async function rejectPurchaseOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;poId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."reject_purchase_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'reject_purchase_order',input.key,input.hash,input.poId]);
  if(!r.rows[0]?.id) throw new Error('reject_purchase_order returned no id'); return r.rows[0].id;
}
export async function cancelPurchaseOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;poId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."cancel_purchase_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'cancel_purchase_order',input.key,input.hash,input.poId]);
  if(!r.rows[0]?.id) throw new Error('cancel_purchase_order returned no id'); return r.rows[0].id;
}
export async function createGoodsReceipt(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;purchaseOrderId:string;receiptNumber:string;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_goods_receipt"($1,$2,$3,$4,$5,$6,$7,$8) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_goods_receipt',input.key,input.hash,input.purchaseOrderId,input.receiptNumber,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('create_goods_receipt returned no id'); return r.rows[0].id;
}
export async function recordGoodsReceiptLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;goodsReceiptId:string;purchaseOrderLineId:string;lineNo:number;receivedQuantity:string|number;destinationState?:'ON_HAND'|'QUARANTINED';lotId?:string|null;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."record_goods_receipt_line"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::public."MovementState",$11,$12) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'record_goods_receipt_line',input.key,input.hash,input.goodsReceiptId,input.purchaseOrderLineId,input.lineNo,String(input.receivedQuantity),input.destinationState ?? 'ON_HAND',input.lotId ?? null,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('record_goods_receipt_line returned no id'); return r.rows[0].id;
}
export async function submitGoodsReceipt(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;goodsReceiptId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."submit_goods_receipt"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'submit_goods_receipt',input.key,input.hash,input.goodsReceiptId]);
  if(!r.rows[0]?.id) throw new Error('submit_goods_receipt returned no id'); return r.rows[0].id;
}
export async function postGoodsReceipt(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;goodsReceiptId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."post_goods_receipt"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'post_goods_receipt',input.key,input.hash,input.goodsReceiptId]);
  if(!r.rows[0]?.id) throw new Error('post_goods_receipt returned no id'); return r.rows[0].id;
}
export async function reverseGoodsReceipt(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;goodsReceiptId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."reverse_goods_receipt"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'reverse_goods_receipt',input.key,input.hash,input.goodsReceiptId]);
  if(!r.rows[0]?.id) throw new Error('reverse_goods_receipt returned no id'); return r.rows[0].id;
}

export const DB5_PERMISSIONS = [
  ...DB4_PERMISSIONS,
  'sales.read',
  'sales.manage_customer',
  'sales.create_order',
  'sales.approve_order',
  'sales.ship',
  'sales.cancel_order',
] as const;

export interface SalesOrderLineInput {
  productId: string;
  orderedQuantity: string | number;
  sourceWarehouseId: string;
  sourceStorageLocationId: string;
  overShipmentTolerance?: string | number;
  unitPrice?: string | number | null;
  currencyCode?: string | null;
  requestedDate?: string | null;
  note?: string | null;
  lineNo?: number;
}

export async function createCustomer(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;code:string;name:string;operation?:string;contactName?:string|null;currencyCode?:string|null;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_customer"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_customer',input.key,input.hash,input.code,input.name,input.contactName ?? null,null,null,null,input.currencyCode ?? null,null]);
  if(!r.rows[0]?.id) throw new Error('create_customer returned no id'); return r.rows[0].id;
}
export async function updateCustomerStatus(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;customerId:string;name:string;status:'ACTIVE'|'INACTIVE';operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."update_customer"($1,$2,$3,$4,$5,$6,$7,$8::public."CustomerStatus",$9,$10,$11,$12,$13,$14) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'update_customer',input.key,input.hash,input.customerId,input.name,input.status,null,null,null,null,null,null]);
  if(!r.rows[0]?.id) throw new Error('update_customer returned no id'); return r.rows[0].id;
}
export async function createSalesOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;customerId:string;soNumber:string;lines:SalesOrderLineInput[];note?:string|null;operation?:string;}) {
  const lines = input.lines.map((l) => ({
    ...l,
    orderedQuantity: String(l.orderedQuantity),
    overShipmentTolerance: l.overShipmentTolerance == null ? undefined : String(l.overShipmentTolerance),
    unitPrice: l.unitPrice == null ? undefined : String(l.unitPrice),
  }));
  const r = await db.query<{id:string}>(`SELECT public."create_sales_order"($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_sales_order',input.key,input.hash,input.customerId,input.soNumber,JSON.stringify(lines),input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('create_sales_order returned no id'); return r.rows[0].id;
}
export async function addSalesOrderLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;salesOrderId:string;lineNo:number;productId:string;orderedQuantity:string|number;overShipmentTolerance?:string|number;sourceWarehouseId:string;sourceStorageLocationId:string;unitPrice?:string|null;currencyCode?:string|null;requestedDate?:string|null;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."add_sales_order_line"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'add_sales_order_line',input.key,input.hash,input.salesOrderId,input.lineNo,input.productId,String(input.orderedQuantity),String(input.overShipmentTolerance ?? '0'),input.sourceWarehouseId,input.sourceStorageLocationId,input.unitPrice ?? null,input.currencyCode ?? null,input.requestedDate ?? null,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('add_sales_order_line returned no id'); return r.rows[0].id;
}
export async function submitSalesOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;soId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."submit_sales_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'submit_sales_order',input.key,input.hash,input.soId]);
  if(!r.rows[0]?.id) throw new Error('submit_sales_order returned no id'); return r.rows[0].id;
}
export async function approveSalesOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;soId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."approve_sales_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'approve_sales_order',input.key,input.hash,input.soId]);
  if(!r.rows[0]?.id) throw new Error('approve_sales_order returned no id'); return r.rows[0].id;
}
export async function rejectSalesOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;soId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."reject_sales_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'reject_sales_order',input.key,input.hash,input.soId]);
  if(!r.rows[0]?.id) throw new Error('reject_sales_order returned no id'); return r.rows[0].id;
}
export async function cancelSalesOrder(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;soId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."cancel_sales_order"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'cancel_sales_order',input.key,input.hash,input.soId]);
  if(!r.rows[0]?.id) throw new Error('cancel_sales_order returned no id'); return r.rows[0].id;
}
export async function createSalesShipment(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;salesOrderId:string;shipmentNumber:string;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_sales_shipment"($1,$2,$3,$4,$5,$6,$7,$8) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_sales_shipment',input.key,input.hash,input.salesOrderId,input.shipmentNumber,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('create_sales_shipment returned no id'); return r.rows[0].id;
}
export async function recordShipmentLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;shipmentId:string;soLineId:string;lineNo:number;shippedQuantity:string|number;sourceState?:'ON_HAND'|'QUARANTINED';lotId?:string|null;reservationId?:string|null;serialIds?:string[]|null;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."record_shipment_line"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::public."MovementState",$11,$12,$13::uuid[],$14) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'record_shipment_line',input.key,input.hash,input.shipmentId,input.soLineId,input.lineNo,String(input.shippedQuantity),input.sourceState ?? 'ON_HAND',input.lotId ?? null,input.reservationId ?? null,input.serialIds ?? null,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('record_shipment_line returned no id'); return r.rows[0].id;
}
export async function submitSalesShipment(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;shipmentId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."submit_sales_shipment"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'submit_sales_shipment',input.key,input.hash,input.shipmentId]);
  if(!r.rows[0]?.id) throw new Error('submit_sales_shipment returned no id'); return r.rows[0].id;
}
export async function postSalesShipment(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;shipmentId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."post_sales_shipment"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'post_sales_shipment',input.key,input.hash,input.shipmentId]);
  if(!r.rows[0]?.id) throw new Error('post_sales_shipment returned no id'); return r.rows[0].id;
}
export async function reverseSalesShipment(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;shipmentId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."reverse_sales_shipment"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'reverse_sales_shipment',input.key,input.hash,input.shipmentId]);
  if(!r.rows[0]?.id) throw new Error('reverse_sales_shipment returned no id'); return r.rows[0].id;
}

export const DB5B_PERMISSIONS = [
  ...DB5_PERMISSIONS,
  'returns.read',
  'returns.manage_customer_return',
  'returns.manage_supplier_return',
] as const;

export async function createCustomerReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;salesOrderId:string;returnNumber:string;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_customer_return"($1,$2,$3,$4,$5,$6,$7,$8) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_customer_return',input.key,input.hash,input.salesOrderId,input.returnNumber,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('create_customer_return returned no id'); return r.rows[0].id;
}
export async function recordCustomerReturnLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;customerReturnId:string;salesShipmentLineId:string;lineNo:number;returnedQuantity:string|number;destinationState?:'ON_HAND'|'QUARANTINED';lotId?:string|null;serialIds?:string[]|null;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."record_customer_return_line"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::public."MovementState",$11::uuid,$12::uuid[],$13) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'record_customer_return_line',input.key,input.hash,input.customerReturnId,input.salesShipmentLineId,input.lineNo,String(input.returnedQuantity),input.destinationState ?? 'ON_HAND',input.lotId ?? null,input.serialIds ?? null,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('record_customer_return_line returned no id'); return r.rows[0].id;
}
export async function submitCustomerReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;customerReturnId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."submit_customer_return"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'submit_customer_return',input.key,input.hash,input.customerReturnId]);
  if(!r.rows[0]?.id) throw new Error('submit_customer_return returned no id'); return r.rows[0].id;
}
export async function postCustomerReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;customerReturnId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."post_customer_return"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'post_customer_return',input.key,input.hash,input.customerReturnId]);
  if(!r.rows[0]?.id) throw new Error('post_customer_return returned no id'); return r.rows[0].id;
}
export async function reverseCustomerReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;customerReturnId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."reverse_customer_return"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'reverse_customer_return',input.key,input.hash,input.customerReturnId]);
  if(!r.rows[0]?.id) throw new Error('reverse_customer_return returned no id'); return r.rows[0].id;
}
export async function createSupplierReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;purchaseOrderId:string;returnNumber:string;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."create_supplier_return"($1,$2,$3,$4,$5,$6,$7,$8) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'create_supplier_return',input.key,input.hash,input.purchaseOrderId,input.returnNumber,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('create_supplier_return returned no id'); return r.rows[0].id;
}
export async function recordSupplierReturnLine(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;supplierReturnId:string;purchaseOrderLineId:string;goodsReceiptLineId?:string|null;lineNo:number;returnedQuantity:string|number;sourceState?:'ON_HAND'|'QUARANTINED';lotId?:string|null;serialIds?:string[]|null;note?:string|null;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."record_supplier_return_line"($1,$2,$3,$4,$5,$6,$7,$8::uuid,$9::int,$10::numeric,$11::public."MovementState",$12::uuid,$13::uuid[],$14) AS id`,
    [input.orgId,input.actorId,input.operation ?? 'record_supplier_return_line',input.key,input.hash,input.supplierReturnId,input.purchaseOrderLineId,input.goodsReceiptLineId ?? null,input.lineNo,String(input.returnedQuantity),input.sourceState ?? 'ON_HAND',input.lotId ?? null,input.serialIds ?? null,input.note ?? null]);
  if(!r.rows[0]?.id) throw new Error('record_supplier_return_line returned no id'); return r.rows[0].id;
}
export async function submitSupplierReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;supplierReturnId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."submit_supplier_return"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'submit_supplier_return',input.key,input.hash,input.supplierReturnId]);
  if(!r.rows[0]?.id) throw new Error('submit_supplier_return returned no id'); return r.rows[0].id;
}
export async function postSupplierReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;supplierReturnId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."post_supplier_return"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'post_supplier_return',input.key,input.hash,input.supplierReturnId]);
  if(!r.rows[0]?.id) throw new Error('post_supplier_return returned no id'); return r.rows[0].id;
}
export async function reverseSupplierReturn(db: DbClient, input: {orgId:string;actorId:string;key:string;hash:string;supplierReturnId:string;operation?:string;}) {
  const r = await db.query<{id:string}>(`SELECT public."reverse_supplier_return"($1,$2,$3,$4,$5,$6) AS id`,[input.orgId,input.actorId,input.operation ?? 'reverse_supplier_return',input.key,input.hash,input.supplierReturnId]);
  if(!r.rows[0]?.id) throw new Error('reverse_supplier_return returned no id'); return r.rows[0].id;
}
export const DB6_PERMISSIONS = [
  ...DB5B_PERMISSIONS,
  'manufacturing.read',
  'manufacturing.manage_bom',
  'manufacturing.manage_production',
] as const;

export async function createBillOfMaterial(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string;
  bomNumber: string; productId: string; outputQuantity: string | number; note?: string | null; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."create_bill_of_material"($1,$2,$3,$4,$5,$6,$7,$8,$9) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'create_bill_of_material', input.key, input.hash,
      input.bomNumber, input.productId, String(input.outputQuantity), input.note ?? null],
  );
  if (!r.rows[0]?.id) throw new Error('create_bill_of_material returned no id');
  return r.rows[0].id;
}

export async function addBillOfMaterialLine(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string;
  bomId: string; lineNo: number; componentProductId: string; quantity: string | number; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."add_bill_of_material_line"($1,$2,$3,$4,$5,$6,$7,$8,$9) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'add_bill_of_material_line', input.key, input.hash,
      input.bomId, input.lineNo, input.componentProductId, String(input.quantity)],
  );
  if (!r.rows[0]?.id) throw new Error('add_bill_of_material_line returned no id');
  return r.rows[0].id;
}

export async function activateBillOfMaterial(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string; bomId: string; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."activate_bill_of_material"($1,$2,$3,$4,$5,$6) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'activate_bill_of_material', input.key, input.hash, input.bomId],
  );
  if (!r.rows[0]?.id) throw new Error('activate_bill_of_material returned no id');
  return r.rows[0].id;
}

export async function archiveBillOfMaterial(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string; bomId: string; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."archive_bill_of_material"($1,$2,$3,$4,$5,$6) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'archive_bill_of_material', input.key, input.hash, input.bomId],
  );
  if (!r.rows[0]?.id) throw new Error('archive_bill_of_material returned no id');
  return r.rows[0].id;
}

export async function createProductionOrder(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string;
  orderNumber: string; bomId: string;
  destinationWarehouseId: string; destinationLocationId: string;
  outputLotId?: string | null; destinationState?: 'ON_HAND' | 'QUARANTINED';
  note?: string | null; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."create_production_order"(
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::public."MovementState",$12
     ) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'create_production_order', input.key, input.hash,
      input.orderNumber, input.bomId, input.destinationWarehouseId, input.destinationLocationId,
      input.outputLotId ?? null, input.destinationState ?? 'ON_HAND', input.note ?? null],
  );
  if (!r.rows[0]?.id) throw new Error('create_production_order returned no id');
  return r.rows[0].id;
}

export async function recordProductionComponent(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string;
  orderId: string; lineNo: number; componentProductId: string;
  quantity: string | number;
  sourceWarehouseId: string; sourceLocationId: string;
  lotId?: string | null; serialIds?: string[] | null; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."record_production_component"(
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::uuid[]
     ) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'record_production_component', input.key, input.hash,
      input.orderId, input.lineNo, input.componentProductId, String(input.quantity),
      input.sourceWarehouseId, input.sourceLocationId, input.lotId ?? null, input.serialIds ?? null],
  );
  if (!r.rows[0]?.id) throw new Error('record_production_component returned no id');
  return r.rows[0].id;
}

export async function postProductionOrder(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string; orderId: string; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."post_production_order"($1,$2,$3,$4,$5,$6) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'post_production_order', input.key, input.hash, input.orderId],
  );
  if (!r.rows[0]?.id) throw new Error('post_production_order returned no id');
  return r.rows[0].id;
}

export async function reverseProductionOrder(db: DbClient, input: {
  orgId: string; actorId: string; key: string; hash: string; orderId: string; operation?: string;
}): Promise<string> {
  const r = await db.query<{ id: string }>(
    `SELECT public."reverse_production_order"($1,$2,$3,$4,$5,$6) AS id`,
    [input.orgId, input.actorId, input.operation ?? 'reverse_production_order', input.key, input.hash, input.orderId],
  );
  if (!r.rows[0]?.id) throw new Error('reverse_production_order returned no id');
  return r.rows[0].id;
}
