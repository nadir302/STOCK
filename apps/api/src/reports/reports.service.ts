import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { optionalString, optionalUuid } from '../common/validate.js';

function optInt(v: unknown, def: number, min: number, max: number): number {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(String(v));
  if (!Number.isInteger(n) || n < min || n > max) return def;
  return n;
}
function optDate(v: unknown): Date | undefined {
  const s = optionalString(v, 'date', 64);
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async lowStock(user: RequestUser, q: Record<string, unknown>) {
    const warehouseId = optionalUuid(q.warehouseId, 'warehouseId');
    const limit = optInt(q.limit, 100, 1, 500);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT p."id" AS "productId", p."sku", p."name" AS "productName",
             p."minStockLevel", p."maxStockLevel",
             COALESCE(SUM(sb."onHandQuantity"), 0)::text AS "onHandQuantity",
             COALESCE(SUM(sb."reservedQuantity"), 0)::text AS "reservedQuantity",
             COALESCE(SUM(sb."quarantinedQuantity"), 0)::text AS "quarantinedQuantity",
             (COALESCE(SUM(sb."onHandQuantity"), 0) - COALESCE(SUM(sb."reservedQuantity"), 0) - COALESCE(SUM(sb."quarantinedQuantity"), 0))::text AS "availableQuantity"
      FROM "Product" p
      LEFT JOIN "StockBalance" sb
        ON sb."organizationId" = p."organizationId" AND sb."productId" = p."id"
        AND (${warehouseId}::uuid IS NULL OR sb."warehouseId" = ${warehouseId}::uuid)
      WHERE p."organizationId" = ${user.organizationId}::uuid
        AND p."status" = 'ACTIVE'
        AND p."minStockLevel" IS NOT NULL
      GROUP BY p."id", p."sku", p."name", p."minStockLevel", p."maxStockLevel"
      HAVING COALESCE(SUM(sb."onHandQuantity"), 0) - COALESCE(SUM(sb."reservedQuantity"), 0) - COALESCE(SUM(sb."quarantinedQuantity"), 0) < p."minStockLevel"
      ORDER BY p."sku" ASC
      LIMIT ${limit}`;
    return { items: rows };
  }

  async stockByWarehouseLot(user: RequestUser, q: Record<string, unknown>) {
    const warehouseId = optionalUuid(q.warehouseId, 'warehouseId');
    const productId = optionalUuid(q.productId, 'productId');
    const limit = optInt(q.limit, 200, 1, 1000);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT sb."warehouseId", w."name" AS "warehouseName",
             sb."productId", p."sku", p."name" AS "productName",
             sb."lotId", l."lotNumber",
             sb."onHandQuantity"::text AS "onHandQuantity",
             sb."reservedQuantity"::text AS "reservedQuantity",
             sb."quarantinedQuantity"::text AS "quarantinedQuantity",
             (sb."onHandQuantity" - sb."reservedQuantity" - sb."quarantinedQuantity")::text AS "availableQuantity"
      FROM "StockBalance" sb
      JOIN "Warehouse" w ON w."id" = sb."warehouseId" AND w."organizationId" = sb."organizationId"
      JOIN "Product" p ON p."id" = sb."productId" AND p."organizationId" = sb."organizationId"
      LEFT JOIN "ProductLot" l ON l."id" = sb."lotId" AND l."organizationId" = sb."organizationId"
      WHERE sb."organizationId" = ${user.organizationId}::uuid
        AND (${warehouseId}::uuid IS NULL OR sb."warehouseId" = ${warehouseId}::uuid)
        AND (${productId}::uuid IS NULL OR sb."productId" = ${productId}::uuid)
      ORDER BY w."code" ASC, p."sku" ASC, l."lotNumber" ASC NULLS FIRST
      LIMIT ${limit}`;
    return { items: rows };
  }

  async movementHistory(user: RequestUser, q: Record<string, unknown>) {
    const productId = optionalUuid(q.productId, 'productId');
    const warehouseId = optionalUuid(q.warehouseId, 'warehouseId');
    const limit = optInt(q.limit, 200, 1, 1000);
    const from = optDate(q.from);
    const to = optDate(q.to);
    const conditions: Prisma.Sql[] = [Prisma.sql`sm."organizationId" = ${user.organizationId}::uuid`];
    if (productId) conditions.push(Prisma.sql`sm."productId" = ${productId}::uuid`);
    if (warehouseId) conditions.push(Prisma.sql`(sm."sourceWarehouseId" = ${warehouseId}::uuid OR sm."destinationWarehouseId" = ${warehouseId}::uuid)`);
    if (from) conditions.push(Prisma.sql`sm."createdAt" >= ${from}`);
    if (to) conditions.push(Prisma.sql`sm."createdAt" <= ${to}`);
    const where = Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(
      Prisma.sql`
        SELECT sm."id", sm."movementType"::text AS "movementType", sm."quantity"::text AS "quantity",
               sm."productId", p."sku", p."name" AS "productName",
               sm."sourceWarehouseId", sm."destinationWarehouseId",
               sm."businessReferenceType" AS "referenceType", sm."businessReferenceId" AS "referenceId",
               sm."createdAt"
        FROM "StockMovement" sm
        JOIN "Product" p ON p."id" = sm."productId" AND p."organizationId" = sm."organizationId"
        ${where}
        ORDER BY sm."createdAt" DESC, sm."id" DESC
        LIMIT ${limit}`,
    );
    return { items: rows };
  }

  async supplierPerformance(user: RequestUser, q: Record<string, unknown>) {
    const limit = optInt(q.limit, 100, 1, 500);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT s."id" AS "supplierId", s."code" AS "supplierCode", s."name" AS "supplierName",
             COUNT(DISTINCT po."id")::int AS "purchaseOrderCount",
             COUNT(DISTINCT gr."id") FILTER (WHERE gr."status" = 'POSTED')::int AS "postedReceiptCount",
             COUNT(DISTINCT gr."id") FILTER (WHERE gr."status" = 'REVERSED')::int AS "reversedReceiptCount"
      FROM "Supplier" s
      LEFT JOIN "PurchaseOrder" po ON po."supplierId" = s."id" AND po."organizationId" = s."organizationId"
      LEFT JOIN "GoodsReceipt" gr ON gr."purchaseOrderId" = po."id" AND gr."organizationId" = s."organizationId"
      WHERE s."organizationId" = ${user.organizationId}::uuid
      GROUP BY s."id", s."code", s."name"
      ORDER BY s."code" ASC
      LIMIT ${limit}`;
    return { items: rows };
  }

  async productionConsumptionVariance(user: RequestUser, q: Record<string, unknown>) {
    const limit = optInt(q.limit, 200, 1, 1000);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT
        po."id" AS "productionOrderId",
        po."orderNumber",
        po."status"::text AS "status",
        p."sku" AS "productSku",
        p."name" AS "productName",
        po."outputQuantity"::text AS "outputQuantity",
        poc."componentProductId",
        cp."sku" AS "componentSku",
        cp."name" AS "componentName",
        (bl."quantity" * (po."outputQuantity" / NULLIF(bom."outputQuantity", 0)))::text AS "plannedQuantity",
        poc."requiredQuantity"::text AS "actualConsumedQuantity",
        (poc."requiredQuantity" - (bl."quantity" * (po."outputQuantity" / NULLIF(bom."outputQuantity", 0))))::text AS "varianceQuantity"
      FROM "ProductionOrder" po
      JOIN "Product" p ON p."id" = po."productId" AND p."organizationId" = po."organizationId"
      JOIN "BillOfMaterial" bom ON bom."id" = po."billOfMaterialId" AND bom."organizationId" = po."organizationId"
      JOIN "ProductionOrderComponent" poc ON poc."productionOrderId" = po."id" AND poc."organizationId" = po."organizationId"
      JOIN "Product" cp ON cp."id" = poc."componentProductId" AND cp."organizationId" = po."organizationId"
      LEFT JOIN "BillOfMaterialLine" bl
        ON bl."billOfMaterialId" = po."billOfMaterialId"
       AND bl."organizationId" = po."organizationId"
       AND bl."componentProductId" = poc."componentProductId"
      WHERE po."organizationId" = ${user.organizationId}::uuid
      ORDER BY po."createdAt" DESC, poc."lineNo" ASC
      LIMIT ${limit}`;
    return { items: rows };
  }

  async transferDiscrepancies(user: RequestUser, q: Record<string, unknown>) {
    const status = optionalString(q.status, 'status', 30);
    const limit = optInt(q.limit, 100, 1, 500);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT d."id", d."transferGroupId", d."productId", p."sku", p."name" AS "productName",
             d."lotId", d."quantity"::text AS "quantity",
             d."resolvedQuantity"::text AS "resolvedQuantity",
             (d."quantity" - d."resolvedQuantity")::text AS "remainingQuantity",
             d."status", d."createdAt", d."updatedAt"
      FROM "TransferDiscrepancy" d
      JOIN "Product" p ON p."id" = d."productId" AND p."organizationId" = d."organizationId"
      WHERE d."organizationId" = ${user.organizationId}::uuid
        AND (${status ?? null}::text IS NULL OR d."status"::text = ${status ?? null}::text)
      ORDER BY d."createdAt" DESC
      LIMIT ${limit}`;
    return { items: rows };
  }

  async returnsSummary(user: RequestUser, _q: Record<string, unknown>) {
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT 'CUSTOMER'::text AS "returnType", cr."status"::text AS "status", COUNT(*)::int AS "count"
      FROM "CustomerReturn" cr
      WHERE cr."organizationId" = ${user.organizationId}::uuid
      GROUP BY cr."status"
      UNION ALL
      SELECT 'SUPPLIER'::text AS "returnType", sr."status"::text AS "status", COUNT(*)::int AS "count"
      FROM "SupplierReturn" sr
      WHERE sr."organizationId" = ${user.organizationId}::uuid
      GROUP BY sr."status"
      ORDER BY "returnType" ASC, "status" ASC`;
    return { items: rows };
  }

  async expiringLots(user: RequestUser, q: Record<string, unknown>) {
    const days = optInt(q.days, 30, 1, 3650);
    const limit = optInt(q.limit, 100, 1, 500);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT l."id" AS "lotId", l."lotNumber", l."productId", p."sku", p."name" AS "productName",
             l."expiresAt",
             (l."expiresAt"::date - CURRENT_DATE)::int AS "daysUntilExpiry"
      FROM "ProductLot" l
      JOIN "Product" p ON p."id" = l."productId" AND p."organizationId" = l."organizationId"
      WHERE l."organizationId" = ${user.organizationId}::uuid
        AND l."expiresAt" IS NOT NULL
        AND l."expiresAt" <= (CURRENT_DATE + (${days} * INTERVAL '1 day'))
      ORDER BY l."expiresAt" ASC
      LIMIT ${limit}`;
    return { items: rows };
  }

  async inventoryValuation(user: RequestUser, q: Record<string, unknown>) {
    const limit = optInt(q.limit, 100, 1, 500);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT
        p."id" AS "productId",
        p."sku",
        p."name" AS "productName",
        COALESCE(SUM(sb."onHandQuantity"), 0)::text AS "onHandQuantity",
        COALESCE(pc."averageCost", 0)::text AS "averageCost",
        (COALESCE(SUM(sb."onHandQuantity"), 0) * COALESCE(pc."averageCost", 0))::text AS "valuationAmount"
      FROM "Product" p
      LEFT JOIN "StockBalance" sb
        ON sb."organizationId" = p."organizationId" AND sb."productId" = p."id"
      LEFT JOIN "ProductCost" pc
        ON pc."organizationId" = p."organizationId" AND pc."productId" = p."id"
      WHERE p."organizationId" = ${user.organizationId}::uuid
      GROUP BY p."id", p."sku", p."name", pc."averageCost"
      ORDER BY p."sku" ASC
      LIMIT ${limit}`;
    return { items: rows };
  }
}
