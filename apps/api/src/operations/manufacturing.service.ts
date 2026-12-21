import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { optionalInt, optionalString, optionalUuid, requiredDecimalString, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { parseCursorPagination, applyCursorPagination } from '../common/pagination.js';

@Injectable()
export class ManufacturingService {
  constructor(private readonly prisma: PrismaService) {}

  async listBoms(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.billOfMaterial.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { createdAt: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async listOrders(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.productionOrder.findMany({
      where: { organizationId: user.organizationId },
      include: { components: true, outputSerials: true },
      orderBy: { createdAt: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }

  async createBom(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { bomNumber: requiredString(body?.bomNumber, 'bomNumber', 100), productId: requiredUuid(body?.productId, 'productId'), outputQuantity: requiredDecimalString(body?.outputQuantity, 'outputQuantity'), note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."create_bill_of_material"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_bill_of_material'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.bomNumber}::text, ${payload.productId}::uuid, ${payload.outputQuantity}::numeric, ${payload.note}::text) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async addBomLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { bomId: requiredUuid(body?.bomId, 'bomId'), lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), componentProductId: requiredUuid(body?.componentProductId, 'componentProductId'), quantity: requiredDecimalString(body?.quantity, 'quantity') };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."add_bill_of_material_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'add_bill_of_material_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.bomId}::uuid, ${payload.lineNo}::int, ${payload.componentProductId}::uuid, ${payload.quantity}::numeric) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async activateBom(user: RequestUser, body: any, idempotencyKey: string) {
    const bomId = requiredUuid(body?.bomId, 'bomId');
    const payload = { bomId, action: 'activate' };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."activate_bill_of_material"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'activate_bill_of_material'}::text, ${idempotencyKey}::text, ${ph}::text, ${bomId}::uuid) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async archiveBom(user: RequestUser, body: any, idempotencyKey: string) {
    const bomId = requiredUuid(body?.bomId, 'bomId');
    const ph = hashPayload({ bomId, action: 'archive' });
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."archive_bill_of_material"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'archive_bill_of_material'}::text, ${idempotencyKey}::text, ${ph}::text, ${bomId}::uuid) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async createOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { orderNumber: requiredString(body?.orderNumber, 'orderNumber', 100), bomId: requiredUuid(body?.bomId, 'bomId'), destinationWarehouseId: requiredUuid(body?.destinationWarehouseId, 'destinationWarehouseId'), destinationLocationId: requiredUuid(body?.destinationLocationId, 'destinationLocationId'), outputLotId: optionalUuid(body?.outputLotId, 'outputLotId') ?? null, destinationState: optionalString(body?.destinationState, 'destinationState', 50) ?? 'ON_HAND', note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."create_production_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_production_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.orderNumber}::text, ${payload.bomId}::uuid, ${payload.destinationWarehouseId}::uuid, ${payload.destinationLocationId}::uuid, ${payload.outputLotId}::uuid, ${payload.destinationState}::public."MovementState", ${payload.note}::text) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async recordComponent(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { orderId: requiredUuid(body?.orderId, 'orderId'), lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), componentProductId: requiredUuid(body?.componentProductId, 'componentProductId'), quantity: requiredDecimalString(body?.quantity, 'quantity'), sourceWarehouseId: requiredUuid(body?.sourceWarehouseId, 'sourceWarehouseId'), sourceLocationId: requiredUuid(body?.sourceLocationId, 'sourceLocationId'), lotId: optionalUuid(body?.lotId, 'lotId') ?? null, serialIds: Array.isArray(body?.serialIds) ? body.serialIds.map((s: unknown) => requiredUuid(s, 'serialIds')) : null };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."record_production_component"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'record_production_component'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.orderId}::uuid, ${payload.lineNo}::int, ${payload.componentProductId}::uuid, ${payload.quantity}::numeric, ${payload.sourceWarehouseId}::uuid, ${payload.sourceLocationId}::uuid, ${payload.lotId}::uuid, ${payload.serialIds}::uuid[]) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async postOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const orderId = requiredUuid(body?.orderId, 'orderId');
    const payload = { orderId, action: 'post' };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."post_production_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'post_production_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${orderId}::uuid) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async reverseOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const orderId = requiredUuid(body?.orderId, 'orderId');
    const payload = { orderId, action: 'reverse' };
    const ph = hashPayload(payload);
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."reverse_production_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reverse_production_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${orderId}::uuid) AS id`;
      return { id: rows[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
}
