import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { AppError } from '../common/errors.js';

type EntityType = 'product' | 'lot' | 'serial' | 'warehouse' | 'location' | 'document';
type AllowedEntityType = Exclude<EntityType, 'document'>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCAN_PREFIX = 'stockflow://scan/v1/';

function notFound() {
  return new AppError('RESOURCE_NOT_FOUND', { message: 'Scan target not found.' });
}

@Injectable()
export class ScanService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private requireAny(user: RequestUser, perms: string[]) {
    const ok = perms.some((p) => user.permissions.includes(p));
    if (!ok) throw new ForbiddenException({ error: { code: 'FORBIDDEN', message: 'Missing required permission for scan target.' } });
  }

  private parsePayload(payload: string): { entityType: AllowedEntityType; entityId: string } {
    const raw = payload.trim();
    if (!raw.toLowerCase().startsWith(SCAN_PREFIX)) {
      throw new BadRequestException({ error: { code: 'VALIDATION_FAILED', message: 'Invalid scan payload format.' } });
    }
    const rest = raw.slice(SCAN_PREFIX.length);
    const parts = rest.split('/').filter(Boolean);
    if (parts.length !== 2) {
      throw new BadRequestException({ error: { code: 'VALIDATION_FAILED', message: 'Invalid scan payload format.' } });
    }
    const [entityTypeRaw, entityId] = parts;
    const entityType = entityTypeRaw.toLowerCase() as EntityType;
    const allowed: AllowedEntityType[] = ['product', 'lot', 'serial', 'warehouse', 'location'];
    if (!allowed.includes(entityType as AllowedEntityType)) {
      throw new BadRequestException({ error: { code: 'VALIDATION_FAILED', message: 'Unsupported scan entity type.' } });
    }
    if (!UUID_RE.test(entityId)) {
      throw new BadRequestException({ error: { code: 'VALIDATION_FAILED', message: 'Invalid scan entity identifier.' } });
    }
    return { entityType: entityType as AllowedEntityType, entityId };
  }

  async resolve(user: RequestUser, body: { payload?: string; manual?: { entityType: 'product' | 'lot' | 'serial' | 'warehouse' | 'location'; code: string; warehouseId?: string } }) {
    const hasPayload = typeof body?.payload === 'string' && body.payload.trim().length > 0;
    const hasManual = !!body?.manual;
    if (hasPayload === hasManual) {
      throw new BadRequestException({ error: { code: 'VALIDATION_FAILED', message: 'Provide exactly one of payload or manual.' } });
    }

    if (hasPayload) {
      const parsed = this.parsePayload(body.payload!);
      return this.resolveById(user, parsed.entityType, parsed.entityId);
    }

    const manual = body.manual!;
    const code = manual.code.trim();
    if (!code) throw new BadRequestException({ error: { code: 'VALIDATION_FAILED', message: 'Manual code is required.' } });
    return this.resolveManual(user, manual.entityType, code, manual.warehouseId);
  }

  private async resolveById(user: RequestUser, entityType: AllowedEntityType, entityId: string) {
    switch (entityType) {
      case 'product': return this.resolveProductById(user, entityId);
      case 'lot': return this.resolveLotById(user, entityId);
      case 'serial': return this.resolveSerialById(user, entityId);
      case 'warehouse': return this.resolveWarehouseById(user, entityId);
      case 'location': return this.resolveLocationById(user, entityId);
    }
  }

  private async resolveProductById(user: RequestUser, id: string) {
    this.requireAny(user, ['products.read']);
    const row = await this.prisma.product.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true, sku: true, name: true, status: true, productType: true, minStockLevel: true, maxStockLevel: true, baseUnitId: true } });
    if (!row) throw notFound();
    return {
      entityType: 'product',
      entityId: row.id,
      resolvedBy: 'payload',
      entity: { ...row, minStockLevel: row.minStockLevel?.toString() ?? null, maxStockLevel: row.maxStockLevel?.toString() ?? null },
      actions: this.actions(user, 'product', row.id),
    };
  }

  private async resolveLotById(user: RequestUser, id: string) {
    this.requireAny(user, ['products.read']);
    const row = await this.prisma.productLot.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true, lotNumber: true, supplierLotNumber: true, manufacturedAt: true, expiresAt: true, productId: true, product: { select: { sku: true, name: true } } } });
    if (!row) throw notFound();
    return {
      entityType: 'lot',
      entityId: row.id,
      resolvedBy: 'payload',
      entity: { ...row, manufacturedAt: row.manufacturedAt?.toISOString() ?? null, expiresAt: row.expiresAt?.toISOString() ?? null },
      actions: this.actions(user, 'lot', row.id, row.productId),
    };
  }

  private async resolveSerialById(user: RequestUser, id: string) {
    this.requireAny(user, ['products.read']);
    const row = await this.prisma.productSerial.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true, serialNumber: true, status: true, productId: true, lotId: true, product: { select: { sku: true, name: true } }, lot: { select: { lotNumber: true } } } });
    if (!row) throw notFound();
    return {
      entityType: 'serial',
      entityId: row.id,
      resolvedBy: 'payload',
      entity: row,
      actions: this.actions(user, 'serial', row.id, row.productId),
    };
  }

  private async resolveWarehouseById(user: RequestUser, id: string) {
    this.requireAny(user, ['warehouses.read']);
    const row = await this.prisma.warehouse.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true, code: true, name: true, status: true, siteId: true } });
    if (!row) throw notFound();
    return { entityType: 'warehouse', entityId: row.id, resolvedBy: 'payload', entity: row, actions: this.actions(user, 'warehouse', row.id) };
  }

  private async resolveLocationById(user: RequestUser, id: string) {
    this.requireAny(user, ['warehouses.read']);
    const row = await this.prisma.storageLocation.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true, code: true, name: true, status: true, warehouseId: true, warehouseZoneId: true, locationType: true, warehouse: { select: { code: true, name: true } } } });
    if (!row) throw notFound();
    return { entityType: 'location', entityId: row.id, resolvedBy: 'payload', entity: row, actions: this.actions(user, 'location', row.id) };
  }

  private async resolveManual(user: RequestUser, entityType: AllowedEntityType, code: string, warehouseId?: string) {
    switch (entityType) {
      case 'product': {
        this.requireAny(user, ['products.read']);
        const row = await this.prisma.product.findFirst({ where: { organizationId: user.organizationId, sku: code }, select: { id: true, sku: true, name: true, status: true, productType: true, minStockLevel: true, maxStockLevel: true, baseUnitId: true } });
        if (!row) throw notFound();
        return { entityType, entityId: row.id, resolvedBy: 'manual', entity: { ...row, minStockLevel: row.minStockLevel?.toString() ?? null, maxStockLevel: row.maxStockLevel?.toString() ?? null }, actions: this.actions(user, 'product', row.id) };
      }
      case 'warehouse': {
        this.requireAny(user, ['warehouses.read']);
        const row = await this.prisma.warehouse.findFirst({ where: { organizationId: user.organizationId, code }, select: { id: true, code: true, name: true, status: true, siteId: true } });
        if (!row) throw notFound();
        return { entityType, entityId: row.id, resolvedBy: 'manual', entity: row, actions: this.actions(user, 'warehouse', row.id) };
      }
      case 'location': {
        this.requireAny(user, ['warehouses.read']);
        const where: any = { organizationId: user.organizationId, code };
        if (warehouseId) where.warehouseId = warehouseId;
        const rows = await this.prisma.storageLocation.findMany({ where, take: 6, select: { id: true, code: true, name: true, status: true, warehouseId: true, warehouseZoneId: true, locationType: true, warehouse: { select: { code: true, name: true } } } });
        if (rows.length === 0) throw notFound();
        if (rows.length > 1) {
          throw new AppError('CONFLICT', { message: 'Manual code is ambiguous. Provide warehouseId or use a scanned payload.', details: { code: 'AMBIGUOUS_CODE', candidates: rows.slice(0, 5).map((r: any) => ({ entityType: 'location', entityId: r.id, code: r.code, warehouseId: r.warehouseId, warehouseCode: r.warehouse?.code ?? null })) } });
        }
        const row = rows[0]!;
        return { entityType, entityId: row.id, resolvedBy: 'manual', entity: row, actions: this.actions(user, 'location', row.id) };
      }
      case 'lot': {
        this.requireAny(user, ['products.read']);
        const rows = await this.prisma.productLot.findMany({ where: { organizationId: user.organizationId, lotNumber: code }, take: 6, select: { id: true, lotNumber: true, supplierLotNumber: true, manufacturedAt: true, expiresAt: true, productId: true, product: { select: { sku: true, name: true } } } });
        if (rows.length === 0) throw notFound();
        if (rows.length > 1) {
          throw new AppError('CONFLICT', { message: 'Manual lot code is ambiguous. Use a scanned payload.', details: { code: 'AMBIGUOUS_CODE', candidates: rows.slice(0, 5).map((r: any) => ({ entityType: 'lot', entityId: r.id, lotNumber: r.lotNumber, productId: r.productId, sku: r.product?.sku ?? null })) } });
        }
        const row = rows[0]!;
        return { entityType, entityId: row.id, resolvedBy: 'manual', entity: { ...row, manufacturedAt: row.manufacturedAt?.toISOString() ?? null, expiresAt: row.expiresAt?.toISOString() ?? null }, actions: this.actions(user, 'lot', row.id, row.productId) };
      }
      case 'serial': {
        this.requireAny(user, ['products.read']);
        const rows = await this.prisma.productSerial.findMany({ where: { organizationId: user.organizationId, serialNumber: code }, take: 6, select: { id: true, serialNumber: true, status: true, productId: true, lotId: true, product: { select: { sku: true, name: true } }, lot: { select: { lotNumber: true } } } });
        if (rows.length === 0) throw notFound();
        if (rows.length > 1) {
          throw new AppError('CONFLICT', { message: 'Manual serial code is ambiguous. Use a scanned payload.', details: { code: 'AMBIGUOUS_CODE', candidates: rows.slice(0, 5).map((r: any) => ({ entityType: 'serial', entityId: r.id, serialNumber: r.serialNumber, productId: r.productId, sku: r.product?.sku ?? null })) } });
        }
        const row = rows[0]!;
        return { entityType, entityId: row.id, resolvedBy: 'manual', entity: row, actions: this.actions(user, 'serial', row.id, row.productId) };
      }
    }
  }

  private actions(user: RequestUser, entityType: string, entityId: string, productId?: string) {
    const can = (p: string) => user.permissions.includes(p);
    const out: Array<{ label: string; route: string; permission: string }> = [];
    if (entityType === 'product' || entityType === 'lot' || entityType === 'serial') {
      const pid = entityType === 'product' ? entityId : productId;
      if (pid && can('products.read')) out.push({ label: 'Open product', route: `/products/${pid}`, permission: 'products.read' });
      if (can('inventory.read')) out.push({ label: 'View inventory', route: `/inventory`, permission: 'inventory.read' });
    }
    if (entityType === 'warehouse' && can('warehouses.read')) out.push({ label: 'Open warehouses', route: `/warehouses`, permission: 'warehouses.read' });
    if (entityType === 'location' && can('warehouses.read')) out.push({ label: 'Open warehouses', route: `/warehouses`, permission: 'warehouses.read' });
    // Never return direct mutation actions. UI must use existing authorized workflows.
    return out;
  }
}
