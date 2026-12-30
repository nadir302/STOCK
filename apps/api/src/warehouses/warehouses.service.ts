import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { optionalString, optionalUuid, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { claimIdempotency, completeIdempotency } from '../common/idempotency-db.js';
import { AppError } from '../common/errors.js';
import { applyCursorPagination, parseCursorPagination } from '../common/pagination.js';

type ListQuery = { cursor?: string; limit?: string; q?: string; status?: string; warehouseId?: string };
function asQueryString(v: unknown): string | undefined { return typeof v === 'string' && v.trim() ? v.trim() : undefined; }
function listArgs(query: ListQuery) {
  const cursor = asQueryString(query?.cursor);
  const limit = asQueryString(query?.limit);
  const q = asQueryString(query?.q);
  const status = asQueryString(query?.status);
  const paginated = cursor !== undefined || limit !== undefined;
  const parsed = parseCursorPagination({ cursor: cursor ?? null, limit: limit ?? null });
  return { q, status, paginated, ...parsed };
}

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService) {}

  async listWarehouses(user: RequestUser, query: ListQuery = {}) {
    const { q, status, paginated, cursor, limit } = listArgs(query);
    const where: Record<string, unknown> = { organizationId: user.organizationId };
    if (status) where.status = status;
    if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }];
    const items = await this.prisma.warehouse.findMany({
      where: where as never,
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
      include: { zones: true },
      take: paginated ? limit + 1 : 500,
    });
    if (!paginated && !q && !status) return items;
    const page = applyCursorPagination(items, limit, cursor, (i) => i.id);
    return paginated ? page : items;
  }

  async createWarehouse(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      siteId: requiredUuid(body?.siteId, 'siteId'),
      code: requiredString(body?.code, 'code', 50),
      name: requiredString(body?.name, 'name', 200),
      status: (optionalString(body?.status, 'status', 30) ?? 'ACTIVE') as any,
    };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const site = await tx.site.findFirst({ where: { id: payload.siteId, organizationId: user.organizationId }, select: { id: true } });
        if (!site) throw new AppError('RESOURCE_NOT_FOUND');
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'create_warehouse',
          idempotencyKey,
          payloadHash,
        });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.warehouse.create({
          data: { organizationId: user.organizationId, ...payload },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'create_warehouse',
          idempotencyKey,
          responseType: 'Warehouse',
          responseId: created.id,
        });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async updateWarehouse(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const warehouseId = requiredUuid(id, 'id');
    const data: Record<string, unknown> = {};
    const code = optionalString(body?.code, 'code', 50); if (code !== undefined) data.code = code;
    const name = optionalString(body?.name, 'name', 200); if (name !== undefined) data.name = name;
    const status = optionalString(body?.status, 'status', 30); if (status !== undefined) data.status = status;
    if (Object.keys(data).length === 0) throw new AppError('VALIDATION_FAILED', { message: 'No updatable fields provided' });
    const payloadHash = hashPayload({ id: warehouseId, ...data });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.warehouse.findFirst({ where: { id: warehouseId, organizationId: user.organizationId }, select: { id: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'update_warehouse', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.warehouse.update({ where: { id: warehouseId }, data: data as never });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'update_warehouse', idempotencyKey, responseType: 'Warehouse', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async listZones(user: RequestUser, warehouseId: string | undefined, query: ListQuery = {}) {
    const whId = warehouseId ? requiredUuid(warehouseId, 'warehouseId') : undefined;
    if (whId) {
      const wh = await this.prisma.warehouse.findFirst({ where: { id: whId, organizationId: user.organizationId }, select: { id: true } });
      if (!wh) throw new AppError('RESOURCE_NOT_FOUND');
    }
    const { q, paginated, cursor, limit } = listArgs(query);
    const where: Record<string, unknown> = { organizationId: user.organizationId, ...(whId ? { warehouseId: whId } : {}) };
    if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }];
    const items = await this.prisma.warehouseZone.findMany({ where: where as never, orderBy: [{ code: 'asc' }, { id: 'asc' }], take: paginated ? limit + 1 : 500 });
    if (!paginated && !q) return items;
    const page = applyCursorPagination(items, limit, cursor, (i) => i.id);
    return paginated ? page : items;
  }

  async createZone(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      warehouseId: requiredUuid(body?.warehouseId, 'warehouseId'),
      code: requiredString(body?.code, 'code', 50),
      name: requiredString(body?.name, 'name', 200),
    };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const wh = await tx.warehouse.findFirst({ where: { id: payload.warehouseId, organizationId: user.organizationId }, select: { id: true } });
        if (!wh) throw new AppError('RESOURCE_NOT_FOUND');
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'create_zone', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.warehouseZone.create({ data: { organizationId: user.organizationId, ...payload } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'create_zone', idempotencyKey, responseType: 'WarehouseZone', responseId: created.id });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async updateZone(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const zoneId = requiredUuid(id, 'id');
    const data: Record<string, unknown> = {};
    const code = optionalString(body?.code, 'code', 50); if (code !== undefined) data.code = code;
    const name = optionalString(body?.name, 'name', 200); if (name !== undefined) data.name = name;
    if (Object.keys(data).length === 0) throw new AppError('VALIDATION_FAILED', { message: 'No updatable fields provided' });
    const payloadHash = hashPayload({ id: zoneId, ...data });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.warehouseZone.findFirst({ where: { id: zoneId, organizationId: user.organizationId }, select: { id: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'update_zone', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.warehouseZone.update({ where: { id: zoneId }, data: data as never });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'update_zone', idempotencyKey, responseType: 'WarehouseZone', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async listLocations(user: RequestUser, warehouseId: string | undefined, query: ListQuery = {}) {
    const whId = warehouseId ? requiredUuid(warehouseId, 'warehouseId') : undefined;
    if (whId) {
      const wh = await this.prisma.warehouse.findFirst({ where: { id: whId, organizationId: user.organizationId }, select: { id: true } });
      if (!wh) throw new AppError('RESOURCE_NOT_FOUND');
    }
    const { q, status, paginated, cursor, limit } = listArgs(query);
    const where: Record<string, unknown> = { organizationId: user.organizationId, ...(whId ? { warehouseId: whId } : {}) };
    if (status) where.status = status;
    if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }];
    const items = await this.prisma.storageLocation.findMany({
      where: where as never,
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
      take: paginated ? limit + 1 : 1000,
    });
    if (!paginated && !q && !status) return items;
    const page = applyCursorPagination(items, limit, cursor, (i) => i.id);
    return paginated ? page : items;
  }

  async createLocation(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      warehouseId: requiredUuid(body?.warehouseId, 'warehouseId'),
      warehouseZoneId: requiredUuid(body?.warehouseZoneId, 'warehouseZoneId'),
      parentLocationId: optionalUuid(body?.parentLocationId, 'parentLocationId') ?? null,
      code: requiredString(body?.code, 'code', 50),
      name: requiredString(body?.name, 'name', 200),
      locationType: (optionalString(body?.locationType, 'locationType', 50) ?? 'STORAGE') as any,
      status: (optionalString(body?.status, 'status', 30) ?? 'ACTIVE') as any,
    };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const wh = await tx.warehouse.findFirst({ where: { id: payload.warehouseId, organizationId: user.organizationId }, select: { id: true } });
        if (!wh) throw new AppError('RESOURCE_NOT_FOUND');
        const zone = await tx.warehouseZone.findFirst({ where: { id: payload.warehouseZoneId, organizationId: user.organizationId, warehouseId: payload.warehouseId }, select: { id: true } });
        if (!zone) throw new AppError('RESOURCE_NOT_FOUND');
        if (payload.parentLocationId) {
          const parent = await tx.storageLocation.findFirst({ where: { id: payload.parentLocationId, organizationId: user.organizationId, warehouseId: payload.warehouseId }, select: { id: true } });
          if (!parent) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'create_location',
          idempotencyKey,
          payloadHash,
        });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.storageLocation.create({
          data: { organizationId: user.organizationId, ...payload },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'create_location',
          idempotencyKey,
          responseType: 'StorageLocation',
          responseId: created.id,
        });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async updateLocation(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const locationId = requiredUuid(id, 'id');
    const data: Record<string, unknown> = {};
    const code = optionalString(body?.code, 'code', 50); if (code !== undefined) data.code = code;
    const name = optionalString(body?.name, 'name', 200); if (name !== undefined) data.name = name;
    const locationType = optionalString(body?.locationType, 'locationType', 50); if (locationType !== undefined) data.locationType = locationType;
    const status = optionalString(body?.status, 'status', 30); if (status !== undefined) data.status = status;
    if (body?.warehouseZoneId !== undefined) data.warehouseZoneId = requiredUuid(body?.warehouseZoneId, 'warehouseZoneId');
    if (body?.parentLocationId !== undefined) data.parentLocationId = optionalUuid(body?.parentLocationId, 'parentLocationId') ?? null;
    if (Object.keys(data).length === 0) throw new AppError('VALIDATION_FAILED', { message: 'No updatable fields provided' });
    const payloadHash = hashPayload({ id: locationId, ...data });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.storageLocation.findFirst({ where: { id: locationId, organizationId: user.organizationId } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        if (data.warehouseZoneId) {
          const zone = await tx.warehouseZone.findFirst({ where: { id: data.warehouseZoneId as string, organizationId: user.organizationId, warehouseId: existing.warehouseId }, select: { id: true } });
          if (!zone) throw new AppError('RESOURCE_NOT_FOUND');
        }
        if (body?.parentLocationId !== undefined && data.parentLocationId) {
          if (data.parentLocationId === locationId) throw new AppError('VALIDATION_FAILED', { message: 'Location cannot be its own parent' });
          const parent = await tx.storageLocation.findFirst({ where: { id: data.parentLocationId as string, organizationId: user.organizationId, warehouseId: existing.warehouseId }, select: { id: true } });
          if (!parent) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'update_location', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.storageLocation.update({ where: { id: locationId }, data: data as never });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'update_location', idempotencyKey, responseType: 'StorageLocation', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async getWarehouse(user: RequestUser, id: string) {
    const warehouse = await this.prisma.warehouse.findFirst({
      where: { id: requiredUuid(id, 'id'), organizationId: user.organizationId },
      include: { zones: true },
    });
    if (!warehouse) throw new AppError('RESOURCE_NOT_FOUND');
    return warehouse;
  }

  async archiveWarehouse(user: RequestUser, id: string, idempotencyKey: string) {
    const warehouseId = requiredUuid(id, 'id');
    const payloadHash = hashPayload({ id: warehouseId, action: 'archive' });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.warehouse.findFirst({ where: { id: warehouseId, organizationId: user.organizationId }, select: { id: true, status: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        if (existing.status === 'INACTIVE') throw new AppError('CONFLICT', { message: 'Warehouse is already archived/inactive' });
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'archive_warehouse', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.warehouse.update({ where: { id: warehouseId }, data: { status: 'INACTIVE' as never } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'archive_warehouse', idempotencyKey, responseType: 'Warehouse', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async archiveLocation(user: RequestUser, id: string, idempotencyKey: string) {
    const locationId = requiredUuid(id, 'id');
    const payloadHash = hashPayload({ id: locationId, action: 'archive' });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.storageLocation.findFirst({ where: { id: locationId, organizationId: user.organizationId }, select: { id: true, status: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        if (existing.status === 'INACTIVE') throw new AppError('CONFLICT', { message: 'Location is already archived/inactive' });
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'archive_location', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.storageLocation.update({ where: { id: locationId }, data: { status: 'INACTIVE' as never } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'archive_location', idempotencyKey, responseType: 'StorageLocation', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }
}

