import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { AppError } from '../common/errors.js';
import { mapDbError } from '../common/db-error.js';
import { hashPayload } from '../common/canonical-json.js';
import { applyCursorPagination, parseCursorPagination } from '../common/pagination.js';
import { optionalString, optionalUuid, requiredString, requiredUuid } from '../common/validate.js';

type ListFleetQuery = { cursor?: string; limit?: string; q?: string; status?: string };
type ListShipmentsQuery = { cursor?: string; limit?: string; status?: string };

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function listArgs(query: ListFleetQuery) {
  const cursor = asString(query?.cursor) ?? null;
  const limit = asString(query?.limit) ?? null;
  const q = asString(query?.q);
  const status = asString(query?.status);
  const paginated = cursor !== null || limit !== null;
  const parsed = parseCursorPagination({ cursor, limit });
  return { q, status, paginated, cursor: parsed.cursor, limit: parsed.limit };
}

function parseDeliveredAt(value: unknown): string {
  const raw = requiredString(value, 'deliveredAt', 100);
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new AppError('VALIDATION_FAILED', { message: 'Invalid deliveredAt' });
  }
  return d.toISOString();
}

@Injectable()
export class TransportationService {
  constructor(private readonly prisma: PrismaService) {}

  async listVehicles(user: RequestUser, query: ListFleetQuery) {
    const { q, status, paginated, cursor, limit } = listArgs(query);
    try {
      const items = await this.prisma.vehicle.findMany({
        where: {
          organizationId: user.organizationId,
          ...(status ? { status: status as 'ACTIVE' | 'INACTIVE' } : {}),
          ...(q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }, { plateNumber: { contains: q, mode: 'insensitive' } }] } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (!paginated) return items;
      return applyCursorPagination(items, limit, cursor, (item) => item.id);
    } catch (e) {
      mapDbError(e);
    }
  }

  async getVehicleById(user: RequestUser, id: string) {
    const vehicleId = requiredUuid(id, 'id');
    const row = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, organizationId: user.organizationId } });
    if (!row) throw new AppError('RESOURCE_NOT_FOUND');
    return row;
  }

  async createVehicle(user: RequestUser, body: any, idempotencyKey: string) {
    const code = requiredString(body?.code, 'code', 100);
    const name = requiredString(body?.name, 'name', 200);
    const plateNumber = optionalString(body?.plateNumber, 'plateNumber', 100) ?? null;
    const status = optionalString(body?.status, 'status', 20) ?? 'ACTIVE';
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const payloadHash = hashPayload({ code, name, plateNumber, status, note });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."create_vehicle"(
          ${user.organizationId}::uuid,
          ${user.userId}::uuid,
          ${'vehicle.create'}::text,
          ${idempotencyKey}::text,
          ${payloadHash}::text,
          ${code}::text,
          ${name}::text,
          ${plateNumber}::text,
          ${status}::text,
          ${note}::text
        ) AS id
      ` as Array<{ id: string }>;
      const id = rows[0]?.id;
      if (!id) throw new Error('create_vehicle returned no id');
      return { id, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async updateVehicle(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const vehicleId = requiredUuid(id, 'id');
    const code = requiredString(body?.code, 'code', 100);
    const name = requiredString(body?.name, 'name', 200);
    const plateNumber = optionalString(body?.plateNumber, 'plateNumber', 100) ?? null;
    const status = optionalString(body?.status, 'status', 20) ?? 'ACTIVE';
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const payloadHash = hashPayload({ vehicleId, code, name, plateNumber, status, note });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."update_vehicle"(
          ${user.organizationId}::uuid,
          ${user.userId}::uuid,
          ${'vehicle.update'}::text,
          ${idempotencyKey}::text,
          ${payloadHash}::text,
          ${vehicleId}::uuid,
          ${code}::text,
          ${name}::text,
          ${plateNumber}::text,
          ${status}::text,
          ${note}::text
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('update_vehicle returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async listDrivers(user: RequestUser, query: ListFleetQuery) {
    const { q, status, paginated, cursor, limit } = listArgs(query);
    try {
      const items = await this.prisma.driver.findMany({
        where: {
          organizationId: user.organizationId,
          ...(status ? { status: status as 'ACTIVE' | 'INACTIVE' } : {}),
          ...(q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }, { phone: { contains: q, mode: 'insensitive' } }] } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (!paginated) return items;
      return applyCursorPagination(items, limit, cursor, (item) => item.id);
    } catch (e) {
      mapDbError(e);
    }
  }

  async getDriverById(user: RequestUser, id: string) {
    const driverId = requiredUuid(id, 'id');
    const row = await this.prisma.driver.findFirst({ where: { id: driverId, organizationId: user.organizationId } });
    if (!row) throw new AppError('RESOURCE_NOT_FOUND');
    return row;
  }

  async createDriver(user: RequestUser, body: any, idempotencyKey: string) {
    const code = requiredString(body?.code, 'code', 100);
    const fullName = requiredString(body?.fullName, 'fullName', 200);
    const phone = optionalString(body?.phone, 'phone', 100) ?? null;
    const email = optionalString(body?.email, 'email', 320) ?? null;
    const status = optionalString(body?.status, 'status', 20) ?? 'ACTIVE';
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const payloadHash = hashPayload({ code, fullName, phone, email, status, note });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."create_driver"(
          ${user.organizationId}::uuid,
          ${user.userId}::uuid,
          ${'driver.create'}::text,
          ${idempotencyKey}::text,
          ${payloadHash}::text,
          ${code}::text,
          ${fullName}::text,
          ${phone}::text,
          ${email}::text,
          ${status}::text,
          ${note}::text
        ) AS id
      ` as Array<{ id: string }>;
      const id = rows[0]?.id;
      if (!id) throw new Error('create_driver returned no id');
      return { id, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async updateDriver(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const driverId = requiredUuid(id, 'id');
    const code = requiredString(body?.code, 'code', 100);
    const fullName = requiredString(body?.fullName, 'fullName', 200);
    const phone = optionalString(body?.phone, 'phone', 100) ?? null;
    const email = optionalString(body?.email, 'email', 320) ?? null;
    const status = optionalString(body?.status, 'status', 20) ?? 'ACTIVE';
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const payloadHash = hashPayload({ driverId, code, fullName, phone, email, status, note });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."update_driver"(
          ${user.organizationId}::uuid,
          ${user.userId}::uuid,
          ${'driver.update'}::text,
          ${idempotencyKey}::text,
          ${payloadHash}::text,
          ${driverId}::uuid,
          ${code}::text,
          ${fullName}::text,
          ${phone}::text,
          ${email}::text,
          ${status}::text,
          ${note}::text
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('update_driver returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async listShipments(user: RequestUser, query: ListShipmentsQuery) {
    const cursor = asString(query?.cursor) ?? null;
    const limit = asString(query?.limit) ?? null;
    const status = asString(query?.status);
    const paginated = cursor !== null || limit !== null;
    const parsed = parseCursorPagination({ cursor, limit });
    try {
      const items = await this.prisma.deliveryShipment.findMany({
        where: {
          organizationId: user.organizationId,
          ...(status ? { status: status as 'DRAFT' | 'IN_TRANSIT' | 'DELIVERED' | 'EXCEPTION' | 'CANCELLED' } : {}),
        },
        include: {
          salesShipment: { select: { id: true, shipmentNumber: true, status: true, salesOrderId: true } },
          vehicle: { select: { id: true, code: true, name: true, plateNumber: true, status: true } },
          driver: { select: { id: true, code: true, fullName: true, status: true } },
          proof: true,
          exceptions: { orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }], take: 5 },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (!paginated) return items;
      return applyCursorPagination(items, parsed.limit, parsed.cursor, (item) => item.id);
    } catch (e) {
      mapDbError(e);
    }
  }

  async getShipmentById(user: RequestUser, id: string) {
    const shipmentId = requiredUuid(id, 'id');
    const row = await this.prisma.deliveryShipment.findFirst({
      where: { id: shipmentId, organizationId: user.organizationId },
      include: {
        salesShipment: { select: { id: true, shipmentNumber: true, status: true, salesOrderId: true } },
        vehicle: true,
        driver: true,
        proof: true,
        exceptions: { orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }] },
        events: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!row) throw new AppError('RESOURCE_NOT_FOUND');
    return row;
  }

  async createShipment(user: RequestUser, body: any, idempotencyKey: string) {
    const salesShipmentId = requiredUuid(body?.salesShipmentId, 'salesShipmentId');
    const vehicleId = optionalUuid(body?.vehicleId, 'vehicleId') ?? null;
    const driverId = optionalUuid(body?.driverId, 'driverId') ?? null;
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const payloadHash = hashPayload({ salesShipmentId, vehicleId, driverId, note });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."create_delivery_shipment"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'delivery_shipment.create'}::text,
          ${idempotencyKey}::text, ${payloadHash}::text,
          ${salesShipmentId}::uuid, ${vehicleId}::uuid, ${driverId}::uuid, ${note}::text
        ) AS id
      ` as Array<{ id: string }>;
      const id = rows[0]?.id;
      if (!id) throw new Error('create_delivery_shipment returned no id');
      return { id, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async dispatchShipment(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const shipmentId = requiredUuid(id, 'id');
    const vehicleId = optionalUuid(body?.vehicleId, 'vehicleId') ?? null;
    const driverId = optionalUuid(body?.driverId, 'driverId') ?? null;
    const payloadHash = hashPayload({ shipmentId, vehicleId, driverId });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."dispatch_delivery_shipment"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'delivery_shipment.dispatch'}::text,
          ${idempotencyKey}::text, ${payloadHash}::text,
          ${shipmentId}::uuid, ${vehicleId}::uuid, ${driverId}::uuid
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('dispatch_delivery_shipment returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async reportException(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const shipmentId = requiredUuid(id, 'id');
    const reason = requiredString(body?.reason, 'reason', 2000);
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const payloadHash = hashPayload({ shipmentId, reason, note });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."report_delivery_exception"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'delivery_shipment.report_exception'}::text,
          ${idempotencyKey}::text, ${payloadHash}::text,
          ${shipmentId}::uuid, ${reason}::text, ${note}::text
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('report_delivery_exception returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async resolveException(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const shipmentId = requiredUuid(id, 'id');
    const resolutionNote = optionalString(body?.resolutionNote, 'resolutionNote', 2000) ?? null;
    const payloadHash = hashPayload({ shipmentId, resolutionNote });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."resolve_delivery_exception"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'delivery_shipment.resolve_exception'}::text,
          ${idempotencyKey}::text, ${payloadHash}::text,
          ${shipmentId}::uuid, ${resolutionNote}::text
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('resolve_delivery_exception returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async confirmDelivery(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const shipmentId = requiredUuid(id, 'id');
    const recipientName = requiredString(body?.recipientName, 'recipientName', 200);
    const deliveredAt = parseDeliveredAt(body?.deliveredAt);
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const proofReference = optionalString(body?.proofReference, 'proofReference', 200) ?? null;
    const payloadHash = hashPayload({ shipmentId, recipientName, deliveredAt, note, proofReference });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."confirm_delivery_shipment"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'delivery_shipment.confirm_delivery'}::text,
          ${idempotencyKey}::text, ${payloadHash}::text,
          ${shipmentId}::uuid, ${recipientName}::text, ${deliveredAt}::timestamptz, ${note}::text, ${proofReference}::text
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('confirm_delivery_shipment returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }

  async cancelShipment(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const shipmentId = requiredUuid(id, 'id');
    const reason = optionalString(body?.reason, 'reason', 2000) ?? null;
    const payloadHash = hashPayload({ shipmentId, reason });
    try {
      const rows = await this.prisma.$queryRaw`
        SELECT public."cancel_delivery_shipment"(
          ${user.organizationId}::uuid, ${user.userId}::uuid, ${'delivery_shipment.cancel'}::text,
          ${idempotencyKey}::text, ${payloadHash}::text,
          ${shipmentId}::uuid, ${reason}::text
        ) AS id
      ` as Array<{ id: string }>;
      const resultId = rows[0]?.id;
      if (!resultId) throw new Error('cancel_delivery_shipment returned no id');
      return { id: resultId, idempotencyKey };
    } catch (e) {
      mapDbError(e);
    }
  }
}
