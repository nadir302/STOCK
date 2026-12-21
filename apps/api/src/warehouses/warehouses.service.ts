import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { optionalString, optionalUuid, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { claimIdempotency, completeIdempotency } from '../common/idempotency-db.js';
import { AppError } from '../common/errors.js';

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService) {}

  listWarehouses(user: RequestUser) {
    return this.prisma.warehouse.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { code: 'asc' },
      include: { zones: true },
      take: 500,
    });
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

  async listLocations(user: RequestUser, warehouseId: string) {
    const whId = requiredUuid(warehouseId, 'warehouseId');
    const wh = await this.prisma.warehouse.findFirst({ where: { id: whId, organizationId: user.organizationId }, select: { id: true } });
    if (!wh) throw new AppError('RESOURCE_NOT_FOUND');
    return this.prisma.storageLocation.findMany({
      where: { organizationId: user.organizationId, warehouseId: whId },
      orderBy: { code: 'asc' },
      take: 1000,
    });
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

  async getWarehouse(user: RequestUser, id: string) {
    const warehouse = await this.prisma.warehouse.findFirst({
      where: { id: requiredUuid(id, 'id'), organizationId: user.organizationId },
      include: { zones: true },
    });
    if (!warehouse) throw new AppError('RESOURCE_NOT_FOUND');
    return warehouse;
  }
}
