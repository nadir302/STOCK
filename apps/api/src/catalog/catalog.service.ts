import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { asBoolean, optionalString, optionalUuid, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { claimIdempotency, completeIdempotency } from '../common/idempotency-db.js';
import { AppError } from '../common/errors.js';
import { applyCursorPagination, parseCursorPagination } from '../common/pagination.js';

type ListQuery = { cursor?: string; limit?: string; q?: string; status?: string };

function asQueryString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}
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
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async listUnits(user: RequestUser, query: ListQuery = {}) {
    const { q, status, paginated, cursor, limit } = listArgs(query);
    const where: Record<string, unknown> = { organizationId: user.organizationId };
    // UnitOfMeasure has no status field in schema; ignore status filter.
    if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }];
    const items = await this.prisma.unitOfMeasure.findMany({ where, orderBy: [{ code: 'asc' }, { id: 'asc' }], take: paginated ? limit + 1 : 500 });
    if (!paginated && !q) return items;
    const page = applyCursorPagination(items, limit, cursor, (i) => i.id);
    return paginated ? page : items;
  }

  async createUnit(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { code: requiredString(body?.code, 'code', 50), name: requiredString(body?.name, 'name', 200) };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'create_unit', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.unitOfMeasure.create({ data: { organizationId: user.organizationId, ...payload } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'create_unit', idempotencyKey, responseType: 'UnitOfMeasure', responseId: created.id });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async updateUnit(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const unitId = requiredUuid(id, 'id');
    const data: Record<string, unknown> = {};
    const code = optionalString(body?.code, 'code', 50); if (code !== undefined) data.code = code;
    const name = optionalString(body?.name, 'name', 200); if (name !== undefined) data.name = name;
    if (Object.keys(data).length === 0) throw new AppError('VALIDATION_FAILED', { message: 'No updatable fields provided' });
    const payloadHash = hashPayload({ id: unitId, ...data });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.unitOfMeasure.findFirst({ where: { id: unitId, organizationId: user.organizationId }, select: { id: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'update_unit', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.unitOfMeasure.update({ where: { id: unitId }, data });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'update_unit', idempotencyKey, responseType: 'UnitOfMeasure', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async listCategories(user: RequestUser, query: ListQuery = {}) {
    const { q, status, paginated, cursor, limit } = listArgs(query);
    const where: Record<string, unknown> = { organizationId: user.organizationId };
    if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }];
    const items = await this.prisma.productCategory.findMany({ where, orderBy: [{ code: 'asc' }, { id: 'asc' }], take: paginated ? limit + 1 : 500 });
    if (!paginated && !q) return items;
    const page = applyCursorPagination(items, limit, cursor, (i) => i.id);
    return paginated ? page : items;
  }

  async createCategory(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { code: requiredString(body?.code, 'code', 50), name: requiredString(body?.name, 'name', 200), parentCategoryId: optionalUuid(body?.parentCategoryId, 'parentCategoryId') ?? null };
    const payloadHash = hashPayload(payload);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (payload.parentCategoryId) {
          const parent = await tx.productCategory.findFirst({ where: { id: payload.parentCategoryId, organizationId: user.organizationId }, select: { id: true } });
          if (!parent) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'create_category', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.productCategory.create({ data: { organizationId: user.organizationId, ...payload } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'create_category', idempotencyKey, responseType: 'ProductCategory', responseId: created.id });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async updateCategory(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const catId = requiredUuid(id, 'id');
    const data: Record<string, unknown> = {};
    const code = optionalString(body?.code, 'code', 50); if (code !== undefined) data.code = code;
    const name = optionalString(body?.name, 'name', 200); if (name !== undefined) data.name = name;
    if (body?.parentCategoryId !== undefined) data.parentCategoryId = optionalUuid(body?.parentCategoryId, 'parentCategoryId') ?? null;
    if (Object.keys(data).length === 0) throw new AppError('VALIDATION_FAILED', { message: 'No updatable fields provided' });
    const payloadHash = hashPayload({ id: catId, ...data });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.productCategory.findFirst({ where: { id: catId, organizationId: user.organizationId }, select: { id: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        if (data.parentCategoryId && data.parentCategoryId === catId) throw new AppError('VALIDATION_FAILED', { message: 'Category cannot be its own parent' });
        if (data.parentCategoryId) {
          const parent = await tx.productCategory.findFirst({ where: { id: data.parentCategoryId as string, organizationId: user.organizationId }, select: { id: true } });
          if (!parent) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'update_category', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.productCategory.update({ where: { id: catId }, data });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'update_category', idempotencyKey, responseType: 'ProductCategory', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async listProducts(user: RequestUser, query: ListQuery = {}) {
    const { q, status, paginated, cursor, limit } = listArgs(query);
    const where: Record<string, unknown> = { organizationId: user.organizationId };
    if (status) where.status = status as any;
    if (q) where.OR = [{ sku: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }];
    const items = await this.prisma.product.findMany({ where, orderBy: [{ sku: 'asc' }, { id: 'asc' }], take: paginated ? limit + 1 : 500 });
    if (!paginated && !q && !status) return items;
    const page = applyCursorPagination(items, limit, cursor, (i) => i.id);
    return paginated ? page : items;
  }

  async getProduct(user: RequestUser, id: string) {
    const product = await this.prisma.product.findFirst({ where: { id: requiredUuid(id, 'id'), organizationId: user.organizationId } });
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
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'create_product', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const created = await tx.product.create({ data: { organizationId: user.organizationId, ...payload } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'create_product', idempotencyKey, responseType: 'Product', responseId: created.id });
        return created;
      });
    } catch (e) { mapDbError(e); }
  }

  async updateProduct(user: RequestUser, id: string, body: any, idempotencyKey: string) {
    const productId = requiredUuid(id, 'id');
    if (body?.sku !== undefined) {
      const sku = requiredString(body?.sku, 'sku', 100);
      // will compare against existing below; but rule is immutable
      if (sku !== undefined) {
        // check after load
      }
    }
    const data: Record<string, unknown> = {};
    const name = optionalString(body?.name, 'name', 200); if (name !== undefined) data.name = name;
    if (body?.description !== undefined) data.description = optionalString(body?.description, 'description', 2000) ?? null;
    const productType = optionalString(body?.productType, 'productType', 50); if (productType !== undefined) data.productType = productType as any;
    if (body?.categoryId !== undefined) data.categoryId = optionalUuid(body?.categoryId, 'categoryId') ?? null;
    const baseUnitId = optionalUuid(body?.baseUnitId, 'baseUnitId'); if (baseUnitId !== undefined) data.baseUnitId = baseUnitId;
    if (body?.trackLots !== undefined) data.trackLots = asBoolean(body?.trackLots, false);
    if (body?.trackSerials !== undefined) data.trackSerials = asBoolean(body?.trackSerials, false);
    if (body?.minStockLevel !== undefined) data.minStockLevel = body?.minStockLevel === null ? null : (body?.minStockLevel as any);
    if (body?.maxStockLevel !== undefined) data.maxStockLevel = body?.maxStockLevel === null ? null : (body?.maxStockLevel as any);
    const status = optionalString(body?.status, 'status', 30); if (status !== undefined) data.status = status as any;
    const requestedSku = body?.sku !== undefined ? requiredString(body?.sku, 'sku', 100) : undefined;
    if (Object.keys(data).length === 0 && requestedSku === undefined) throw new AppError('VALIDATION_FAILED', { message: 'No updatable fields provided' });
    const payloadHash = hashPayload({ id: productId, ...data, requestedSku: requestedSku ?? null });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.product.findFirst({ where: { id: productId, organizationId: user.organizationId } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        if (requestedSku !== undefined && requestedSku !== existing.sku) {
          throw new AppError('CONFLICT', { message: 'SKU is immutable and cannot be changed' });
        }
        if (body?.categoryId !== undefined && data.categoryId) {
          const category = await tx.productCategory.findFirst({ where: { id: data.categoryId as string, organizationId: user.organizationId }, select: { id: true } });
          if (!category) throw new AppError('RESOURCE_NOT_FOUND');
        }
        if (baseUnitId !== undefined) {
          const baseUnit = await tx.unitOfMeasure.findFirst({ where: { id: baseUnitId, organizationId: user.organizationId }, select: { id: true } });
          if (!baseUnit) throw new AppError('RESOURCE_NOT_FOUND');
        }
        const trackingChanged = (data.trackLots !== undefined && data.trackLots !== existing.trackLots)
          || (data.trackSerials !== undefined && data.trackSerials !== existing.trackSerials);
        if (trackingChanged) {
          const balance = await tx.stockBalance.findFirst({ where: { organizationId: user.organizationId, productId: productId }, select: { id: true } });
          const movement = balance ? null : await tx.stockMovement.findFirst({ where: { organizationId: user.organizationId, productId: productId }, select: { id: true } });
          if (balance || movement) {
            throw new AppError('CONFLICT', { message: 'Tracking flags cannot be changed once stock exists for the product' });
          }
        }
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'update_product', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.product.update({ where: { id: productId }, data });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'update_product', idempotencyKey, responseType: 'Product', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }

  async archiveProduct(user: RequestUser, id: string, idempotencyKey: string) {
    const productId = requiredUuid(id, 'id');
    const payloadHash = hashPayload({ id: productId, action: 'archive' });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.product.findFirst({ where: { id: productId, organizationId: user.organizationId }, select: { id: true, status: true } });
        if (!existing) throw new AppError('RESOURCE_NOT_FOUND');
        if (existing.status === 'INACTIVE') throw new AppError('CONFLICT', { message: 'Product is already archived/inactive' });
        const claim = await claimIdempotency(tx, { organizationId: user.organizationId, actorUserId: user.userId, operation: 'archive_product', idempotencyKey, payloadHash });
        if (!claim.claimed) return { id: claim.responseId };
        const updated = await tx.product.update({ where: { id: productId }, data: { status: 'INACTIVE' as never } });
        await completeIdempotency(tx, { organizationId: user.organizationId, operation: 'archive_product', idempotencyKey, responseType: 'Product', responseId: updated.id });
        return updated;
      });
    } catch (e) { mapDbError(e); }
  }
}



