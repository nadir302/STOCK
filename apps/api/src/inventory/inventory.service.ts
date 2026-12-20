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
}
