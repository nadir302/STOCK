import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { optionalString, optionalUuid, requiredDecimalString, requiredString, requiredUuid } from '../common/validate.js';
import { AppError } from '../common/errors.js';

function hashPayload(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex');
}
function asInt(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`Invalid ${field}`);
  return n;
}

@Injectable()
export class TransfersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: RequestUser, query: { cursor?: string; limit?: string; status?: string }) {
    const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
    const cursor = optionalUuid(query.cursor, 'cursor');
    const status = optionalString(query.status, 'status', 40);
    try {
      const items = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT t."id", t."transferNumber", t."sourceWarehouseId", t."destinationWarehouseId", t."status"::text AS "status",
               t."createdByUserId", t."approvedByUserId", t."dispatchedByUserId", t."cancelledByUserId",
               t."approvedAt", t."dispatchedAt", t."cancelledAt", t."note", t."createdAt", t."updatedAt"
        FROM "TransferOrder" t
        WHERE t."organizationId" = ${user.organizationId}::uuid
          AND (${status ?? null}::text IS NULL OR t."status"::text = ${status ?? null}::text)
          AND (${cursor ?? null}::uuid IS NULL OR t."id" < ${cursor ?? null}::uuid)
        ORDER BY t."id" DESC
        LIMIT ${limit + 1}`;
      const hasMore = items.length > limit;
      const slice = hasMore ? items.slice(0, limit) : items;
      return { items: slice, nextCursor: hasMore ? (slice[slice.length - 1]?.id as string ?? null) : null };
    } catch (e) { mapDbError(e); }
  }

  async getById(user: RequestUser, id: string) {
    const transferId = requiredUuid(id, 'id');
    try {
      const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT t."id", t."transferNumber", t."sourceWarehouseId", t."destinationWarehouseId", t."status"::text AS "status",
               t."createdByUserId", t."approvedByUserId", t."dispatchedByUserId", t."cancelledByUserId",
               t."approvedAt", t."dispatchedAt", t."cancelledAt", t."note", t."createdAt", t."updatedAt"
        FROM "TransferOrder" t
        WHERE t."organizationId" = ${user.organizationId}::uuid AND t."id" = ${transferId}::uuid`;
      const order = rows[0];
      if (!order) throw new AppError('RESOURCE_NOT_FOUND');
      const lines = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT l."id", l."lineNo", l."productId", l."sourceLocationId", l."destinationLocationId", l."lotId",
               l."quantity"::text AS "quantity", l."shippedQuantity"::text AS "shippedQuantity", l."receivedQuantity"::text AS "receivedQuantity",
               l."dispatchMovementId", l."receiptMovementId", l."transferGroupId", l."note", l."createdAt", l."updatedAt"
        FROM "TransferOrderLine" l
        WHERE l."organizationId" = ${user.organizationId}::uuid AND l."transferOrderId" = ${transferId}::uuid
        ORDER BY l."lineNo" ASC`;
      return { ...order, lines };
    } catch (e) { mapDbError(e); }
  }

  async create(user: RequestUser, body: any, idempotencyKey: string) {
    const transferNumber = requiredString(body?.transferNumber, 'transferNumber', 100);
    const sourceWarehouseId = requiredUuid(body?.sourceWarehouseId, 'sourceWarehouseId');
    const destinationWarehouseId = requiredUuid(body?.destinationWarehouseId, 'destinationWarehouseId');
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const ph = hashPayload({ transferNumber, sourceWarehouseId, destinationWarehouseId, note });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."create_transfer_order"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_transfer_order'}::text, ${idempotencyKey}::text, ${ph}::text,
          ${transferNumber}::text, ${sourceWarehouseId}::uuid, ${destinationWarehouseId}::uuid, ${note}::text
        ) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async addLine(user: RequestUser, transferOrderId: string, body: any, idempotencyKey: string) {
    const orderId = requiredUuid(transferOrderId, 'id');
    const lineNo = Number(body?.lineNo);
    if (!Number.isInteger(lineNo) || lineNo < 1) throw new AppError('VALIDATION_FAILED', { message: 'Invalid lineNo' });
    const productId = requiredUuid(body?.productId, 'productId');
    const sourceLocationId = requiredUuid(body?.sourceLocationId, 'sourceLocationId');
    const destinationLocationId = requiredUuid(body?.destinationLocationId, 'destinationLocationId');
    const quantity = requiredDecimalString(body?.quantity, 'quantity');
    const lotId = optionalUuid(body?.lotId, 'lotId') ?? null;
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const ph = hashPayload({ transferOrderId: orderId, lineNo, productId, sourceLocationId, destinationLocationId, quantity, lotId, note });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."add_transfer_order_line"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'add_transfer_order_line'}::text, ${idempotencyKey}::text, ${ph}::text,
          ${orderId}::uuid, ${lineNo}::int, ${productId}::uuid, ${sourceLocationId}::uuid, ${destinationLocationId}::uuid,
          ${quantity}::numeric, ${lotId}::uuid, ${note}::text
        ) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async approve(user: RequestUser, transferOrderId: string, idempotencyKey: string) {
    const orderId = requiredUuid(transferOrderId, 'id');
    const ph = hashPayload({ transferOrderId: orderId });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."approve_transfer_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'approve_transfer_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${orderId}::uuid) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async dispatch(user: RequestUser, transferOrderId: string, idempotencyKey: string) {
    const orderId = requiredUuid(transferOrderId, 'id');
    const ph = hashPayload({ transferOrderId: orderId });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."dispatch_transfer_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'dispatch_transfer_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${orderId}::uuid) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async receive(user: RequestUser, transferOrderId: string, body: any, idempotencyKey: string) {
    const orderId = requiredUuid(transferOrderId, 'id');
    const lineId = requiredUuid(body?.lineId, 'lineId');
    const receivedQuantity = requiredDecimalString(body?.receivedQuantity, 'receivedQuantity');
    const createDiscrepancy = body?.createDiscrepancy === true;
    const discrepancyNote = optionalString(body?.discrepancyNote, 'discrepancyNote', 2000) ?? null;
    const ph = hashPayload({ transferOrderId: orderId, lineId, receivedQuantity, createDiscrepancy, discrepancyNote });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."receive_transfer_order"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'receive_transfer_order'}::text, ${idempotencyKey}::text, ${ph}::text,
          ${orderId}::uuid, ${lineId}::uuid, ${receivedQuantity}::numeric, ${createDiscrepancy}::boolean, ${discrepancyNote}::text
        ) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async cancel(user: RequestUser, transferOrderId: string, body: any, idempotencyKey: string) {
    const orderId = requiredUuid(transferOrderId, 'id');
    const reason = optionalString(body?.reason, 'reason', 2000) ?? null;
    const ph = hashPayload({ transferOrderId: orderId, reason });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."cancel_transfer_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'cancel_transfer_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${orderId}::uuid, ${reason}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
}

