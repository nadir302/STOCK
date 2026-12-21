import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { asBoolean, optionalString, optionalUuid, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { claimIdempotency, completeIdempotency } from '../common/idempotency-db.js';
import { AppError } from '../common/errors.js';

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async listUnits(user: RequestUser) {
    return this.prisma.unitOfMeasure.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { code: 'asc' },
      take: 500,
    });
  }

  async createUnit(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      code: requiredString(body?.code, 'code', 50),
      name: requiredString(body?.name, 'name', 200),
    };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'create_unit',
          idempotencyKey,
          payloadHash,
        });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.unitOfMeasure.create({
          data: { organizationId: user.organizationId, ...payload },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'create_unit',
          idempotencyKey,
          responseType: 'UnitOfMeasure',
          responseId: created.id,
        });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async listCategories(user: RequestUser) {
    return this.prisma.productCategory.findMany({
      where: { organizationId: user.organizationId },
      orderBy: [{ code: 'asc' }],
      take: 500,
    });
  }

  async createCategory(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      code: requiredString(body?.code, 'code', 50),
      name: requiredString(body?.name, 'name', 200),
      parentCategoryId: optionalUuid(body?.parentCategoryId, 'parentCategoryId') ?? null,
    };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'create_category',
          idempotencyKey,
          payloadHash,
        });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.productCategory.create({
          data: { organizationId: user.organizationId, ...payload },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'create_category',
          idempotencyKey,
          responseType: 'ProductCategory',
          responseId: created.id,
        });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async listProducts(user: RequestUser) {
    return this.prisma.product.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { sku: 'asc' },
      take: 500,
    });
  }

  async getProduct(user: RequestUser, id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: requiredUuid(id, 'id'), organizationId: user.organizationId },
    });
    if (!product) throw new AppError('RESOURCE_NOT_FOUND');
    return product;
  }

  async createProduct(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      sku: requiredString(body?.sku, 'sku', 100),
      name: requiredString(body?.name, 'name', 200),
      description: optionalString(body?.description, 'description', 2000) ?? null,
      productType: (optionalString(body?.productType, 'productType', 50) ?? 'FINISHED_GOOD') as any,
      categoryId: optionalUuid(body?.categoryId, 'categoryId') ?? null,
      baseUnitId: requiredUuid(body?.baseUnitId, 'baseUnitId'),
      trackLots: asBoolean(body?.trackLots, false),
      trackSerials: asBoolean(body?.trackSerials, false),
      minStockLevel: body?.minStockLevel ?? null,
      maxStockLevel: body?.maxStockLevel ?? null,
      status: (optionalString(body?.status, 'status', 30) ?? 'ACTIVE') as any,
    };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const baseUnit = await tx.unitOfMeasure.findFirst({ where: { id: payload.baseUnitId, organizationId: user.organizationId }, select: { id: true } });
        if (!baseUnit) throw new AppError('RESOURCE_NOT_FOUND');
        if (payload.categoryId) {
          const category = await tx.productCategory.findFirst({ where: { id: payload.categoryId, organizationId: user.organizationId }, select: { id: true } });
          if (!category) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, {
          organizationId: user.organizationId,
          actorUserId: user.userId,
          operation: 'create_product',
          idempotencyKey,
          payloadHash,
        });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.product.create({
          data: { organizationId: user.organizationId, ...payload },
        });
        await completeIdempotency(tx, {
          organizationId: user.organizationId,
          operation: 'create_product',
          idempotencyKey,
          responseType: 'Product',
          responseId: created.id,
        });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }
}
