import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { AppError } from '../common/errors.js';
import { optionalInt, optionalString, optionalUuid, requiredDecimalString, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { parseCursorPagination, applyCursorPagination } from '../common/pagination.js';

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listBalances(user: RequestUser, query: { cursor?: string | null; limit?: number; productId?: string | null; warehouseId?: string | null; storageLocationId?: string | null }) {
    const { cursor, limit } = parseCursorPagination(query);
    const where: any = { organizationId: user.organizationId };
    if (query.productId) where.productId = query.productId;
    if (query.warehouseId) where.warehouseId = query.warehouseId;
    if (query.storageLocationId) where.storageLocationId = query.storageLocationId;
    const items = await this.prisma.stockBalance.findMany({
      where,
      orderBy: [{ productId: 'asc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }

  async listMovements(user: RequestUser, query: { cursor?: string | null; limit?: number; movementType?: string | null }) {
    const { cursor, limit } = parseCursorPagination(query);
    const where: any = { organizationId: user.organizationId };
    if (query.movementType) where.movementType = query.movementType;
    const items = await this.prisma.stockMovement.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }

  async listReservations(user: RequestUser, query: { cursor?: string | null; limit?: number; productId?: string | null }) {
    const { cursor, limit } = parseCursorPagination(query);
    const where: any = { organizationId: user.organizationId };
    if (query.productId) where.productId = query.productId;
    const items = await this.prisma.stockReservation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }

  async postMovement(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      movementType: requiredString(body?.movementType, 'movementType', 50),
      quantity: requiredDecimalString(body?.quantity, 'quantity'),
      productId: requiredUuid(body?.productId, 'productId'),
      sourceWarehouseId: optionalUuid(body?.sourceWarehouseId, 'sourceWarehouseId') ?? null,
      sourceLocationId: optionalUuid(body?.sourceLocationId, 'sourceLocationId') ?? null,
      sourceLotId: optionalUuid(body?.sourceLotId, 'sourceLotId') ?? null,
      destinationWarehouseId: optionalUuid(body?.destinationWarehouseId, 'destinationWarehouseId') ?? null,
      destinationLocationId: optionalUuid(body?.destinationLocationId, 'destinationLocationId') ?? null,
      destinationLotId: optionalUuid(body?.destinationLotId, 'destinationLotId') ?? null,
      sourceState: optionalString(body?.sourceState, 'sourceState', 50) ?? 'ON_HAND',
      destinationState: optionalString(body?.destinationState, 'destinationState', 50) ?? 'ON_HAND',
      transferGroupId: optionalUuid(body?.transferGroupId, 'transferGroupId') ?? null,
      productionGroupId: optionalUuid(body?.productionGroupId, 'productionGroupId') ?? null,
      reservationId: optionalUuid(body?.reservationId, 'reservationId') ?? null,
      serialIds: Array.isArray(body?.serialIds) ? body.serialIds.map((s: unknown) => requiredUuid(s, 'serialIds')) : null,
      businessReferenceType: optionalString(body?.businessReferenceType, 'businessReferenceType', 100) ?? null,
      businessReferenceId: optionalString(body?.businessReferenceId, 'businessReferenceId', 100) ?? null,
    };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."post_stock_movement"(
          ${user.organizationId}::uuid,
          ${user.userId}::uuid,
          ${idempotencyKey}::text,
          ${hash}::text,
          ${payload.movementType}::public."MovementType",
          ${payload.quantity}::numeric,
          ${payload.productId}::uuid,
          ${payload.sourceWarehouseId}::uuid,
          ${payload.sourceLocationId}::uuid,
          ${payload.sourceLotId}::uuid,
          ${payload.destinationWarehouseId}::uuid,
          ${payload.destinationLocationId}::uuid,
          ${payload.destinationLotId}::uuid,
          ${payload.sourceState}::public."MovementState",
          ${payload.destinationState}::public."MovementState",
          ${payload.businessReferenceType}::text,
          ${payload.businessReferenceId}::text,
          ${payload.transferGroupId}::uuid,
          ${payload.productionGroupId}::uuid,
          ${payload.reservationId}::uuid,
          ${payload.serialIds}::uuid[]
        ) AS id
      `;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async createReservation(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      productId: requiredUuid(body?.productId, 'productId'),
      warehouseId: requiredUuid(body?.warehouseId, 'warehouseId'),
      locationId: requiredUuid(body?.locationId, 'locationId'),
      lotId: optionalUuid(body?.lotId, 'lotId') ?? null,
      quantity: requiredDecimalString(body?.quantity, 'quantity'),
      referenceType: optionalString(body?.businessReferenceType, 'businessReferenceType', 100) ?? null,
      referenceId: optionalString(body?.businessReferenceId, 'businessReferenceId', 100) ?? null,
      expiresAt: optionalString(body?.expiresAt, 'expiresAt', 64) ?? null,
    };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."create_stock_reservation"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${idempotencyKey}::text, ${hash}::text,
          ${payload.productId}::uuid, ${payload.warehouseId}::uuid, ${payload.locationId}::uuid,
          ${payload.lotId}::uuid, ${payload.quantity}::numeric,
          ${payload.referenceType}::text, ${payload.referenceId}::text,
          ${payload.expiresAt}::timestamptz
        ) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async consumeReservation(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      reservationId: requiredUuid(body?.reservationId, 'reservationId'),
      quantity: requiredDecimalString(body?.quantity, 'quantity'),
      serialIds: Array.isArray(body?.serialIds) ? body.serialIds.map((s: unknown) => requiredUuid(s, 'serialIds')) : null,
    };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."consume_stock_reservation"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${idempotencyKey}::text, ${hash}::text,
          ${payload.reservationId}::uuid, ${payload.quantity}::numeric, ${payload.serialIds}::uuid[], NULL::text, NULL::text
        ) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async releaseReservation(user: RequestUser, body: any, idempotencyKey: string) {
    const reservationId = requiredUuid(body?.reservationId, 'reservationId');
    const payload = { reservationId };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."release_stock_reservation"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${idempotencyKey}::text, ${hash}::text,
          ${reservationId}::uuid
        ) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async reverseMovement(user: RequestUser, body: any, idempotencyKey: string) {
    const movementId = requiredUuid(body?.movementId, 'movementId');
    const hash = hashPayload({ movementId });
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."reverse_stock_movement"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${idempotencyKey}::text, ${hash}::text, ${movementId}::uuid
        ) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async reverseTransferGroup(user: RequestUser, body: any, idempotencyKey: string) {
    const transferGroupId = requiredUuid(body?.transferGroupId, 'transferGroupId');
    const hash = hashPayload({ transferGroupId });
    try {
      const rows = await this.prisma.$queryRaw<Array<{ ids: string[] }>>`
        SELECT public."reverse_transfer_group"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${idempotencyKey}::text, ${hash}::text, ${transferGroupId}::uuid
        ) AS ids`;
      return { ids: rows[0]?.ids ?? [], idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async expireReservations(user: RequestUser, idempotencyKey: string) {
    const hash = hashPayload({ action: 'expire_reservations' });
    try {
      const rows = await this.prisma.$queryRaw<Array<{ cnt: number }>>`
        SELECT public."expire_stock_reservations"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${idempotencyKey}::text, ${hash}::text
        ) AS cnt`;
      return { expiredCount: Number(rows[0]?.cnt ?? 0), idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async createAdjustment(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      productId: requiredUuid(body?.productId, 'productId'),
      warehouseId: requiredUuid(body?.warehouseId, 'warehouseId'),
      locationId: requiredUuid(body?.locationId, 'locationId'),
      lotId: optionalUuid(body?.lotId, 'lotId') ?? null,
      state: (optionalString(body?.state, 'state', 30) ?? 'ON_HAND'),
      quantityDelta: requiredDecimalString(body?.quantityDelta, 'quantityDelta'),
      reasonCode: requiredString(body?.reasonCode, 'reasonCode', 100),
      note: optionalString(body?.note, 'note', 2000) ?? null,
    };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."create_stock_adjustment"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'adjustment.create'}::text,
          ${idempotencyKey}::text, ${hash}::text,
          ${payload.productId}::uuid, ${payload.warehouseId}::uuid, ${payload.locationId}::uuid,
          ${payload.lotId}::uuid, ${payload.state}::public."MovementState",
          ${payload.quantityDelta}::numeric, ${payload.reasonCode}::text, ${payload.note}::text
        ) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
  async submitAdjustment(user: RequestUser, body: any, idempotencyKey: string) {
    const adjustmentId = requiredUuid(body?.adjustmentId, 'adjustmentId');
    const hash = hashPayload({ adjustmentId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."submit_stock_adjustment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'adjustment.submit'}::text, ${idempotencyKey}::text, ${hash}::text, ${adjustmentId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async approveAdjustment(user: RequestUser, body: any, idempotencyKey: string) {
    const adjustmentId = requiredUuid(body?.adjustmentId, 'adjustmentId');
    const hash = hashPayload({ adjustmentId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."approve_stock_adjustment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'adjustment.approve'}::text, ${idempotencyKey}::text, ${hash}::text, ${adjustmentId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async rejectAdjustment(user: RequestUser, body: any, idempotencyKey: string) {
    const adjustmentId = requiredUuid(body?.adjustmentId, 'adjustmentId');
    const hash = hashPayload({ adjustmentId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."reject_stock_adjustment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'adjustment.reject'}::text, ${idempotencyKey}::text, ${hash}::text, ${adjustmentId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async postAdjustment(user: RequestUser, body: any, idempotencyKey: string) {
    const adjustmentId = requiredUuid(body?.adjustmentId, 'adjustmentId');
    const hash = hashPayload({ adjustmentId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."post_stock_adjustment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'adjustment.post'}::text, ${idempotencyKey}::text, ${hash}::text, ${adjustmentId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  async createInventoryCount(user: RequestUser, body: any, idempotencyKey: string) {
    const warehouseId = requiredUuid(body?.warehouseId, 'warehouseId');
    const hash = hashPayload({ warehouseId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."create_inventory_count"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'count.create'}::text, ${idempotencyKey}::text, ${hash}::text, ${warehouseId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async addInventoryCountLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      countId: requiredUuid(body?.countId, 'countId'),
      productId: requiredUuid(body?.productId, 'productId'),
      locationId: requiredUuid(body?.locationId, 'locationId'),
      lotId: optionalUuid(body?.lotId, 'lotId') ?? null,
      bucket: (optionalString(body?.bucket, 'bucket', 30) ?? 'UNQUARANTINED'),
      expectedQuantity: requiredDecimalString(body?.expectedQuantity ?? '0', 'expectedQuantity'),
    };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."add_inventory_count_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'count.add_line'}::text, ${idempotencyKey}::text, ${hash}::text,
          ${payload.countId}::uuid, ${payload.productId}::uuid, ${payload.locationId}::uuid, ${payload.lotId}::uuid, ${payload.bucket}::public."CountBucket", ${payload.expectedQuantity}::numeric) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
  async recordInventoryCountLine(user: RequestUser, body: any, idempotencyKey: string) {
    const countLineId = requiredUuid(body?.countLineId, 'countLineId');
    const countedQuantity = requiredDecimalString(body?.countedQuantity, 'countedQuantity');
    const hash = hashPayload({ countLineId, countedQuantity });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."record_inventory_count_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'count.record'}::text, ${idempotencyKey}::text, ${hash}::text, ${countLineId}::uuid, ${countedQuantity}::numeric) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitInventoryCount(user: RequestUser, body: any, idempotencyKey: string) {
    const countId = requiredUuid(body?.countId, 'countId');
    const hash = hashPayload({ countId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."submit_inventory_count"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'count.submit'}::text, ${idempotencyKey}::text, ${hash}::text, ${countId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async approveInventoryCount(user: RequestUser, body: any, idempotencyKey: string) {
    const countId = requiredUuid(body?.countId, 'countId');
    const hash = hashPayload({ countId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."approve_inventory_count"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'count.approve'}::text, ${idempotencyKey}::text, ${hash}::text, ${countId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async postInventoryCount(user: RequestUser, body: any, idempotencyKey: string) {
    const countId = requiredUuid(body?.countId, 'countId');
    const hash = hashPayload({ countId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."post_inventory_count"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'count.post'}::text, ${idempotencyKey}::text, ${hash}::text, ${countId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  async createTransferDiscrepancy(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      transferGroupId: requiredUuid(body?.transferGroupId, 'transferGroupId'),
      productId: requiredUuid(body?.productId, 'productId'),
      lotId: optionalUuid(body?.lotId, 'lotId') ?? null,
      quantity: requiredDecimalString(body?.quantity, 'quantity'),
      resolutionNote: optionalString(body?.resolutionNote, 'resolutionNote', 2000) ?? null,
    };
    const hash = hashPayload(payload);
    try {
      const exists = await this.prisma.$queryRaw<Array<{ ok: boolean }>>`
        SELECT EXISTS(
          SELECT 1 FROM "StockMovement"
          WHERE "organizationId" = ${user.organizationId}::uuid AND "transferGroupId" = ${payload.transferGroupId}::uuid
        ) AS ok`;
      if (!exists[0]?.ok) throw new AppError('RESOURCE_NOT_FOUND');
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."create_transfer_discrepancy"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'discrepancy.create'}::text, ${idempotencyKey}::text, ${hash}::text,
          ${payload.transferGroupId}::uuid, ${payload.productId}::uuid, ${payload.lotId}::uuid, ${payload.quantity}::numeric, ${payload.resolutionNote}::text) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
  async approveTransferDiscrepancy(user: RequestUser, body: any, idempotencyKey: string) {
    const discrepancyId = requiredUuid(body?.discrepancyId, 'discrepancyId');
    const resolutionNote = optionalString(body?.resolutionNote, 'resolutionNote', 2000) ?? null;
    const hash = hashPayload({ discrepancyId, approve: true, resolutionNote });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."decide_transfer_discrepancy"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'discrepancy.decide'}::text, ${idempotencyKey}::text, ${hash}::text, ${discrepancyId}::uuid, ${true}::boolean, ${resolutionNote}::text) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async cancelTransferDiscrepancy(user: RequestUser, body: any, idempotencyKey: string) {
    const discrepancyId = requiredUuid(body?.discrepancyId, 'discrepancyId');
    const hash = hashPayload({ discrepancyId });
    try { const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."cancel_transfer_discrepancy"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'discrepancy.cancel'}::text, ${idempotencyKey}::text, ${hash}::text, ${discrepancyId}::uuid) AS id`; return { id: rows[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async resolveTransferDiscrepancy(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      discrepancyId: requiredUuid(body?.discrepancyId, 'discrepancyId'),
      resolutionKind: requiredString(body?.resolutionKind, 'resolutionKind', 20),
      quantity: requiredDecimalString(body?.quantity, 'quantity'),
      destinationLocationId: optionalUuid(body?.destinationLocationId, 'destinationLocationId') ?? null,
      destinationState: (optionalString(body?.destinationState, 'destinationState', 30) ?? 'ON_HAND'),
      note: optionalString(body?.note, 'note', 2000) ?? null,
    };
    const hash = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."resolve_transfer_discrepancy"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'discrepancy.resolve'}::text, ${idempotencyKey}::text, ${hash}::text,
          ${payload.discrepancyId}::uuid, ${payload.resolutionKind}::text, ${payload.quantity}::numeric,
          ${payload.destinationLocationId}::uuid, ${payload.destinationState}::public."MovementState", ${payload.note}::text) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }


  async reconcile(user: RequestUser) {
    try {
      const rows = await this.prisma.$queryRaw<any[]>`
        SELECT * FROM public."reconcile_stock_balances"(${user.organizationId}::uuid)`;
      return { driftRows: rows, ok: rows.length === 0 };
    } catch (e) { mapDbError(e); }
  }

  async lotGenealogy(user: RequestUser, lotId: string) {
    try {
      const id = requiredUuid(lotId, 'lotId');
      const lot = await this.prisma.productLot.findFirst({
        where: { id, organizationId: user.organizationId },
        select: { id: true, productId: true, lotNumber: true, manufacturedAt: true, expiresAt: true, supplierLotNumber: true },
      });
      if (!lot) throw new AppError('RESOURCE_NOT_FOUND');

      const [movements, receiptLines, shipmentLines, customerReturnLines, supplierReturnLines, productionComponents] = await Promise.all([
        this.prisma.stockMovement.findMany({
          where: { organizationId: user.organizationId, OR: [{ sourceLotId: id }, { destinationLotId: id }] },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          select: { id: true, movementType: true, quantity: true, productId: true, sourceWarehouseId: true, sourceLocationId: true, sourceLotId: true, destinationWarehouseId: true, destinationLocationId: true, destinationLotId: true, businessReferenceType: true, businessReferenceId: true, occurredAt: true, reversalOfMovementId: true },
        }),
        this.prisma.goodsReceiptLine.findMany({
          where: { organizationId: user.organizationId, lotId: id },
          select: { id: true, goodsReceiptId: true, purchaseOrderLineId: true, receivedQuantity: true, movementId: true },
        }),
        this.prisma.salesShipmentLine.findMany({
          where: { organizationId: user.organizationId, lotId: id },
          select: { id: true, salesShipmentId: true, salesOrderLineId: true, shippedQuantity: true, movementId: true },
        }),
        this.prisma.customerReturnLine.findMany({
          where: { organizationId: user.organizationId, lotId: id },
          select: { id: true, customerReturnId: true, salesShipmentLineId: true, returnedQuantity: true, movementId: true },
        }),
        this.prisma.supplierReturnLine.findMany({
          where: { organizationId: user.organizationId, lotId: id },
          select: { id: true, supplierReturnId: true, purchaseOrderLineId: true, returnedQuantity: true, movementId: true },
        }),
        this.prisma.productionOrderComponent.findMany({
          where: { organizationId: user.organizationId, lotId: id },
          select: { id: true, productionOrderId: true, componentProductId: true, requiredQuantity: true, movementId: true },
        }),
      ]);

      // Upstream: movements that brought/produced this lot (destination is this lot).
      // Downstream: movements that consumed/shipped this lot (source is this lot).
      const upstream = movements.filter((m) => m.destinationLotId === id || (m.destinationLotId == null && m.sourceLotId !== id));
      const downstream = movements.filter((m) => m.sourceLotId === id);

      return {
        lot,
        upstream: { movements: upstream, receiptLines, customerReturnLines },
        downstream: { movements: downstream, shipmentLines, supplierReturnLines, productionComponents },
      };
    } catch (e) {
      if (e instanceof AppError) throw e;
      mapDbError(e);
    }
  }

  async serialGenealogy(user: RequestUser, serialId: string) {
    try {
      const id = requiredUuid(serialId, 'serialId');
      const serial = await this.prisma.productSerial.findFirst({
        where: { id, organizationId: user.organizationId },
        select: {
          id: true,
          productId: true,
          lotId: true,
          serialNumber: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          lot: { select: { id: true, productId: true, lotNumber: true, manufacturedAt: true, expiresAt: true } },
          stockMovementLinks: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              movementId: true,
              serialStatusBefore: true,
              serialStatusAfter: true,
              createdAt: true,
              movement: {
                select: {
                  id: true,
                  movementType: true,
                  quantity: true,
                  productId: true,
                  sourceWarehouseId: true,
                  sourceLocationId: true,
                  sourceLotId: true,
                  destinationWarehouseId: true,
                  destinationLocationId: true,
                  destinationLotId: true,
                  sourceState: true,
                  destinationState: true,
                  businessReferenceType: true,
                  businessReferenceId: true,
                  occurredAt: true,
                  reversalOfMovementId: true,
                  transferGroupId: true,
                  productionGroupId: true,
                },
              },
            },
          },
          goodsReceiptLineSerials: {
            select: {
              id: true,
              goodsReceiptLineId: true,
              goodsReceiptLine: {
                select: {
                  id: true,
                  goodsReceiptId: true,
                  lineNo: true,
                  receivedQuantity: true,
                  destinationState: true,
                  lotId: true,
                  movementId: true,
                  goodsReceipt: { select: { id: true, receiptNumber: true, status: true, purchaseOrderId: true } },
                },
              },
            },
          },
          salesShipmentLineSerials: {
            select: {
              id: true,
              salesShipmentLineId: true,
              salesShipmentLine: {
                select: {
                  id: true,
                  salesShipmentId: true,
                  lineNo: true,
                  shippedQuantity: true,
                  lotId: true,
                  movementId: true,
                  salesShipment: { select: { id: true, shipmentNumber: true, status: true, salesOrderId: true } },
                },
              },
            },
          },
          customerReturnLineSerials: {
            select: {
              id: true,
              customerReturnLineId: true,
              customerReturnLine: {
                select: {
                  id: true,
                  customerReturnId: true,
                  lineNo: true,
                  returnedQuantity: true,
                  destinationState: true,
                  lotId: true,
                  movementId: true,
                  customerReturn: { select: { id: true, returnNumber: true, status: true, salesOrderId: true } },
                },
              },
            },
          },
          supplierReturnLineSerials: {
            select: {
              id: true,
              supplierReturnLineId: true,
              supplierReturnLine: {
                select: {
                  id: true,
                  supplierReturnId: true,
                  lineNo: true,
                  returnedQuantity: true,
                  sourceState: true,
                  lotId: true,
                  movementId: true,
                  supplierReturn: { select: { id: true, returnNumber: true, status: true, purchaseOrderId: true } },
                },
              },
            },
          },
          productionComponentSerials: {
            select: {
              id: true,
              productionComponentId: true,
              productionComponent: {
                select: {
                  id: true,
                  productionOrderId: true,
                  lineNo: true,
                  componentProductId: true,
                  requiredQuantity: true,
                  lotId: true,
                  movementId: true,
                  productionOrder: { select: { id: true, orderNumber: true, status: true, productId: true } },
                },
              },
            },
          },
          productionOutputSerials: {
            select: {
              id: true,
              productionOrderId: true,
              productionOrder: {
                select: { id: true, orderNumber: true, status: true, productId: true, outputLotId: true, outputMovementId: true },
              },
            },
          },
        },
      });
      if (!serial) throw new AppError('RESOURCE_NOT_FOUND');

      return {
        serial: {
          id: serial.id,
          productId: serial.productId,
          lotId: serial.lotId,
          serialNumber: serial.serialNumber,
          status: serial.status,
          createdAt: serial.createdAt,
          updatedAt: serial.updatedAt,
          lot: serial.lot,
        },
        movements: serial.stockMovementLinks,
        documents: {
          goodsReceiptLines: serial.goodsReceiptLineSerials,
          salesShipmentLines: serial.salesShipmentLineSerials,
          customerReturnLines: serial.customerReturnLineSerials,
          supplierReturnLines: serial.supplierReturnLineSerials,
          productionComponents: serial.productionComponentSerials,
          productionOutputs: serial.productionOutputSerials,
        },
      };
    } catch (e) {
      if (e instanceof AppError) throw e;
      mapDbError(e);
    }
  }

  async documentTraceability(user: RequestUser, rawDocumentType: string, rawDocumentId: string) {
    try {
      const documentType = requiredString(rawDocumentType, 'documentType', 50);
      const id = requiredUuid(rawDocumentId, 'documentId');
      const orgId = user.organizationId;

      if (documentType === 'goods-receipt') {
        const doc = await this.prisma.goodsReceipt.findFirst({
          where: { id, organizationId: orgId },
          select: {
            id: true, purchaseOrderId: true, receiptNumber: true, status: true, note: true, createdAt: true, postedAt: true, reversedAt: true,
            purchaseOrder: { select: { id: true, poNumber: true, supplierId: true, status: true } },
            lines: {
              orderBy: { lineNo: 'asc' },
              select: {
                id: true, lineNo: true, purchaseOrderLineId: true, receivedQuantity: true, destinationState: true, lotId: true, movementId: true, note: true,
                lot: { select: { id: true, productId: true, lotNumber: true, expiresAt: true } },
                movement: true,
                serials: { select: { productSerial: { select: { id: true, productId: true, lotId: true, serialNumber: true, status: true } } } },
              },
            },
          },
        });
        if (!doc) throw new AppError('RESOURCE_NOT_FOUND');
        return this.buildDocumentTrace(documentType, doc, doc.lines.map((l) => ({ lot: l.lot, movement: l.movement, serials: l.serials.map((s) => s.productSerial) })));
      }

      if (documentType === 'sales-shipment') {
        const doc = await this.prisma.salesShipment.findFirst({
          where: { id, organizationId: orgId },
          select: {
            id: true, salesOrderId: true, shipmentNumber: true, status: true, note: true, createdAt: true, postedAt: true, reversedAt: true,
            salesOrder: { select: { id: true, soNumber: true, customerId: true, status: true } },
            lines: {
              orderBy: { lineNo: 'asc' },
              select: {
                id: true, lineNo: true, salesOrderLineId: true, shippedQuantity: true, sourceState: true, lotId: true, movementId: true, note: true,
                lot: { select: { id: true, productId: true, lotNumber: true, expiresAt: true } },
                movement: true,
                serials: { select: { productSerial: { select: { id: true, productId: true, lotId: true, serialNumber: true, status: true } } } },
              },
            },
          },
        });
        if (!doc) throw new AppError('RESOURCE_NOT_FOUND');
        return this.buildDocumentTrace(documentType, doc, doc.lines.map((l) => ({ lot: l.lot, movement: l.movement, serials: l.serials.map((s) => s.productSerial) })));
      }

      if (documentType === 'customer-return') {
        const doc = await this.prisma.customerReturn.findFirst({
          where: { id, organizationId: orgId },
          select: {
            id: true, salesOrderId: true, returnNumber: true, status: true, note: true, createdAt: true, postedAt: true, reversedAt: true,
            salesOrder: { select: { id: true, soNumber: true, customerId: true, status: true } },
            lines: {
              orderBy: { lineNo: 'asc' },
              select: {
                id: true, lineNo: true, salesShipmentLineId: true, returnedQuantity: true, destinationState: true, lotId: true, movementId: true, note: true,
                lot: { select: { id: true, productId: true, lotNumber: true, expiresAt: true } },
                movement: true,
                serials: { select: { productSerial: { select: { id: true, productId: true, lotId: true, serialNumber: true, status: true } } } },
              },
            },
          },
        });
        if (!doc) throw new AppError('RESOURCE_NOT_FOUND');
        return this.buildDocumentTrace(documentType, doc, doc.lines.map((l) => ({ lot: l.lot, movement: l.movement, serials: l.serials.map((s) => s.productSerial) })));
      }

      if (documentType === 'supplier-return') {
        const doc = await this.prisma.supplierReturn.findFirst({
          where: { id, organizationId: orgId },
          select: {
            id: true, purchaseOrderId: true, returnNumber: true, status: true, note: true, createdAt: true, postedAt: true, reversedAt: true,
            purchaseOrder: { select: { id: true, poNumber: true, supplierId: true, status: true } },
            lines: {
              orderBy: { lineNo: 'asc' },
              select: {
                id: true, lineNo: true, purchaseOrderLineId: true, goodsReceiptLineId: true, returnedQuantity: true, sourceState: true, lotId: true, movementId: true, note: true,
                lot: { select: { id: true, productId: true, lotNumber: true, expiresAt: true } },
                movement: true,
                serials: { select: { productSerial: { select: { id: true, productId: true, lotId: true, serialNumber: true, status: true } } } },
              },
            },
          },
        });
        if (!doc) throw new AppError('RESOURCE_NOT_FOUND');
        return this.buildDocumentTrace(documentType, doc, doc.lines.map((l) => ({ lot: l.lot, movement: l.movement, serials: l.serials.map((s) => s.productSerial) })));
      }

      if (documentType === 'production-order') {
        const doc = await this.prisma.productionOrder.findFirst({
          where: { id, organizationId: orgId },
          select: {
            id: true, orderNumber: true, billOfMaterialId: true, productId: true, outputQuantity: true, productionGroupId: true,
            destinationWarehouseId: true, destinationLocationId: true, outputLotId: true, destinationState: true, status: true,
            outputMovementId: true, note: true, createdAt: true, postedAt: true, reversedAt: true,
            outputLot: { select: { id: true, productId: true, lotNumber: true, expiresAt: true } },
            outputMovement: true,
            outputSerials: { select: { productSerial: { select: { id: true, productId: true, lotId: true, serialNumber: true, status: true } } } },
            components: {
              orderBy: { lineNo: 'asc' },
              select: {
                id: true, lineNo: true, componentProductId: true, requiredQuantity: true, lotId: true, movementId: true,
                lot: { select: { id: true, productId: true, lotNumber: true, expiresAt: true } },
                movement: true,
                serials: { select: { productSerial: { select: { id: true, productId: true, lotId: true, serialNumber: true, status: true } } } },
              },
            },
          },
        });
        if (!doc) throw new AppError('RESOURCE_NOT_FOUND');
        const flattened = [
          { lot: doc.outputLot, movement: doc.outputMovement, serials: doc.outputSerials.map((s) => s.productSerial) },
          ...doc.components.map((c) => ({ lot: c.lot, movement: c.movement, serials: c.serials.map((s) => s.productSerial) })),
        ];
        return this.buildDocumentTrace(documentType, doc, flattened);
      }

      throw new AppError('VALIDATION_FAILED', {
        message: 'Invalid documentType',
        details: { field: 'documentType', allowed: ['goods-receipt', 'sales-shipment', 'customer-return', 'supplier-return', 'production-order'] },
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      mapDbError(e);
    }
  }

  private buildDocumentTrace(
    documentType: string,
    document: unknown,
    entries: Array<{ lot: unknown; movement: unknown; serials: unknown[] }>,
  ) {
    const lots = new Map<string, unknown>();
    const serials = new Map<string, unknown>();
    const movements = new Map<string, unknown>();
    for (const entry of entries) {
      if (entry.lot && typeof entry.lot === 'object' && 'id' in entry.lot) {
        lots.set(String((entry.lot as { id: string }).id), entry.lot);
      }
      if (entry.movement && typeof entry.movement === 'object' && 'id' in entry.movement) {
        movements.set(String((entry.movement as { id: string }).id), entry.movement);
      }
      for (const s of entry.serials) {
        if (s && typeof s === 'object' && 'id' in s) serials.set(String((s as { id: string }).id), s);
      }
    }
    return {
      documentType,
      document,
      lots: [...lots.values()],
      serials: [...serials.values()],
      movements: [...movements.values()],
    };
  }
}
