import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { RequestUser } from '../auth/auth.types.js';
import { optionalInt } from '../common/validate.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  MEASUREMENT_DEFINITION_VERSION,
  OPEN_DEMAND_DECISIONS,
  PROPOSED_COVERAGE_THRESHOLDS,
  getUnapprovedDemandPolicyBoundary,
} from './demand-policy.js';
import {
  addDays,
  evaluateForecastEligibility,
  type DataCoverageMetrics,
} from './coverage.js';
import { movingAverage7, seasonalNaive7, type BaselinePoint } from './baselines.js';

const STOCK_RISK_OPEN_DECISIONS = [
  { id: 'D-04', area: 'STOCK_RISK_THRESHOLDS', question: 'Safety stock, reorder point, min/max, review period and projected-stockout thresholds.', status: 'OPEN' },
  { id: 'D-05', area: 'RETURNS_AND_LEAD_TIME', question: 'Returns matching/netting semantics and observed lead-time assumptions.', status: 'OPEN' },
] as const;

type StatusBreakdownRow = {
  status: string;
  totalLines: number;
  missingRequestedDateLines: number;
  datedLines: number;
};

type SeriesRow = {
  productId: string;
  warehouseId: string;
  sku: string;
  productName: string;
  productStatus: string;
  unitId: string | null;
  warehouseCode: string;
  warehouseName: string;
  warehouseStatus: string;
  confirmedLineCount: number;
  missingRequestedDateLineCount: number;
  datedLineCount: number;
  daysWithDemand: number;
  firstDemandDate: string | null;
  lastDemandDate: string | null;
  calendarDaysCovered: number;
  datedOrderedQuantity: string;
  totalSeriesCount: number;
};

type ReadinessSeries = {
  productId: string;
  sku: string;
  productName: string;
  productStatus: string;
  baseUnitId: string | null;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  warehouseStatus: string;
  measurement: {
    measurementDefinitionVersion: typeof MEASUREMENT_DEFINITION_VERSION;
    confirmedLineCount: number;
    datedLineCount: number;
    missingRequestedDateLineCount: number;
    firstDemandDate: string | null;
    lastDemandDate: string | null;
    calendarDaysCovered: number;
    daysWithDemand: number;
    calendarDaysWithoutDemand: number;
    datedOrderedQuantity: string;
    note: string;
  };
  eligibility: ReturnType<typeof evaluateForecastEligibility>;
};

@Injectable()
export class ForecastsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async readiness(user: RequestUser, q: { limit?: number }) {
    const limit = optionalInt(q.limit, 'limit', 100, 1, 200);
    const organizationId = user.organizationId;
    const policyBoundary = getUnapprovedDemandPolicyBoundary();

    const settingsRows = await this.prisma.$queryRaw<Array<{ timezone: string }>>`
      SELECT COALESCE(
        (SELECT "timezone" FROM "OrganizationSettings" WHERE "organizationId" = ${organizationId}::uuid),
        'UTC'
      ) AS "timezone"`;

    const statusBreakdown = await this.prisma.$queryRaw<StatusBreakdownRow[]>`
      SELECT so."status"::text AS "status",
             COUNT(*)::int AS "totalLines",
             COUNT(*) FILTER (WHERE sol."requestedDate" IS NULL)::int AS "missingRequestedDateLines",
             COUNT(*) FILTER (WHERE sol."requestedDate" IS NOT NULL)::int AS "datedLines"
      FROM "SalesOrderLine" sol
      JOIN "SalesOrder" so
        ON so."organizationId" = sol."organizationId"
       AND so."id" = sol."salesOrderId"
      WHERE sol."organizationId" = ${organizationId}::uuid
      GROUP BY so."status"
      ORDER BY so."status"::text ASC`;

    // Measurement-only definition matching docs/stockflow-intelligence-suite/history-check.sql.
    // This is NOT an approved forecast demand definition; all eligibility rows stay
    // NEEDS_DATA because policyBoundary.approved is false.
    const seriesRows = await this.prisma.$queryRaw<SeriesRow[]>`
      WITH confirmed AS (
        SELECT sol."productId", sol."sourceWarehouseId", sol."requestedDate", sol."orderedQuantity"
        FROM "SalesOrderLine" sol
        JOIN "SalesOrder" so
          ON so."organizationId" = sol."organizationId"
         AND so."id" = sol."salesOrderId"
        WHERE sol."organizationId" = ${organizationId}::uuid
          AND so."status" IN ('APPROVED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'CLOSED')
      ),
      agg AS (
        SELECT "productId",
               "sourceWarehouseId" AS "warehouseId",
               COUNT(*)::int AS "confirmedLineCount",
               COUNT(*) FILTER (WHERE "requestedDate" IS NULL)::int AS "missingRequestedDateLineCount",
               COUNT(*) FILTER (WHERE "requestedDate" IS NOT NULL)::int AS "datedLineCount",
               COUNT(DISTINCT "requestedDate")::int AS "daysWithDemand",
               MIN("requestedDate")::text AS "firstDemandDate",
               MAX("requestedDate")::text AS "lastDemandDate",
               CASE
                 WHEN MIN("requestedDate") IS NOT NULL
                   THEN (MAX("requestedDate") - MIN("requestedDate") + 1)::int
                 ELSE 0
               END AS "calendarDaysCovered",
               COALESCE(SUM("orderedQuantity") FILTER (WHERE "requestedDate" IS NOT NULL), 0)::text AS "datedOrderedQuantity"
        FROM confirmed
        GROUP BY "productId", "sourceWarehouseId"
      )
      SELECT agg."productId",
             agg."warehouseId",
             p."sku",
             p."name" AS "productName",
             p."status"::text AS "productStatus",
             p."baseUnitId"::text AS "unitId",
             w."code" AS "warehouseCode",
             w."name" AS "warehouseName",
             w."status"::text AS "warehouseStatus",
             agg."confirmedLineCount",
             agg."missingRequestedDateLineCount",
             agg."datedLineCount",
             agg."daysWithDemand",
             agg."firstDemandDate",
             agg."lastDemandDate",
             agg."calendarDaysCovered",
             agg."datedOrderedQuantity",
             COUNT(*) OVER()::int AS "totalSeriesCount"
      FROM agg
      JOIN "Product" p
        ON p."organizationId" = ${organizationId}::uuid
       AND p."id" = agg."productId"
      JOIN "Warehouse" w
        ON w."organizationId" = ${organizationId}::uuid
       AND w."id" = agg."warehouseId"
      ORDER BY p."sku" ASC, w."code" ASC
      LIMIT ${limit + 1}`;

    const totalSeriesCount = seriesRows[0]?.totalSeriesCount ?? 0;
    const truncated = seriesRows.length > limit;
    const visibleRows = truncated ? seriesRows.slice(0, limit) : seriesRows;

    const series: ReadinessSeries[] = visibleRows.map((row) => {
      const coverage: DataCoverageMetrics = {
        requestedDays: row.calendarDaysCovered,
        observedDays: row.daysWithDemand,
        nonzeroDays: row.daysWithDemand,
        missingObservationDays: Math.max(0, row.calendarDaysCovered - row.daysWithDemand),
        daysWithoutObservedDemand: Math.max(0, row.calendarDaysCovered - row.daysWithDemand),
        firstDemandDate: row.firstDemandDate,
        lastDemandDate: row.lastDemandDate,
        totalQuantity: row.datedOrderedQuantity,
        sourceCoverageComplete: false,
      };

      const eligibility = evaluateForecastEligibility({
        policyApproved: policyBoundary.approved,
        productActive: row.productStatus === 'ACTIVE',
        hasBaseUnit: !!row.unitId,
        hasWarehouse: !!row.warehouseId,
        coverage,
        thresholds: PROPOSED_COVERAGE_THRESHOLDS,
        completeBacktestWindows: 0,
      });

      return {
        productId: row.productId,
        sku: row.sku,
        productName: row.productName,
        productStatus: row.productStatus,
        baseUnitId: row.unitId,
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        warehouseName: row.warehouseName,
        warehouseStatus: row.warehouseStatus,
        measurement: {
          measurementDefinitionVersion: MEASUREMENT_DEFINITION_VERSION,
          confirmedLineCount: row.confirmedLineCount,
          datedLineCount: row.datedLineCount,
          missingRequestedDateLineCount: row.missingRequestedDateLineCount,
          firstDemandDate: row.firstDemandDate,
          lastDemandDate: row.lastDemandDate,
          calendarDaysCovered: row.calendarDaysCovered,
          daysWithDemand: row.daysWithDemand,
          calendarDaysWithoutDemand: Math.max(0, row.calendarDaysCovered - row.daysWithDemand),
          datedOrderedQuantity: row.datedOrderedQuantity,
          note:
            'Measurement-only facts using requestedDate on current confirmed statuses (same as history-check.sql). ' +
            'Calendar span is not proof of complete source coverage and days without demand are not filled.',
        },
        eligibility,
      };
    });

    const totalOrderLines = statusBreakdown.reduce((sum, row) => sum + row.totalLines, 0);
    const missingRequestedDateLines = statusBreakdown.reduce(
      (sum, row) => sum + row.missingRequestedDateLines,
      0,
    );
    const datedLines = statusBreakdown.reduce((sum, row) => sum + row.datedLines, 0);
    const pctMissing =
      totalOrderLines > 0
        ? Math.round((missingRequestedDateLines * 10000) / totalOrderLines) / 100
        : null;

    const issues: Array<Record<string, unknown>> = [
      {
        code: 'DEMAND_POLICY_NOT_APPROVED',
        severity: 'BLOCKER',
        message: policyBoundary.message,
        observedCount: policyBoundary.openDecisions.length,
        evidenceRefs: policyBoundary.openDecisions.map((decision) => decision.id),
        remediation:
          'Obtain owner approval for the demand definition (D-01/D-02/D-03/D-05) before enabling numeric forecasts.',
      },
    ];

    if (missingRequestedDateLines > 0) {
      issues.push({
        code: 'MISSING_REQUESTED_DATE',
        severity: 'WARNING',
        message: `${missingRequestedDateLines} of ${totalOrderLines} sales-order lines have no requestedDate and are excluded from dated measurement aggregates.`,
        observedCount: missingRequestedDateLines,
        totalCount: totalOrderLines,
        evidenceRefs: ['SalesOrderLine.requestedDate'],
        remediation:
          'Capture requestedDate through the normal sales-order workflow; do not backfill production data or invent dates.',
      });
    }

    if (datedLines === 0) {
      issues.push({
        code: 'NO_DATED_SALES_ORDER_LINES',
        severity: 'WARNING',
        message: 'No sales-order lines have a requestedDate; dated coverage metrics are empty (not zero demand).',
        observedCount: 0,
        totalCount: totalOrderLines,
        evidenceRefs: ['SalesOrderLine.requestedDate'],
        remediation: 'Capture requestedDate on new order lines; legacy rows require an owner-approved date policy.',
      });
    }

    const sortedBreakdown = [...statusBreakdown].sort((a, b) => a.status.localeCompare(b.status));

    return {
      meta: {
        generatedAt: new Date().toISOString(),
        timezone: settingsRows[0]?.timezone ?? 'UTC',
        policyStatus: policyBoundary.approved ? 'APPROVED' : 'UNAPPROVED',
        definitionVersion: policyBoundary.definitionVersion,
        measurementDefinitionVersion: policyBoundary.measurementDefinitionVersion,
        advisoryOnly: true,
        openDecisions: policyBoundary.openDecisions,
      },
      policyBoundary,
      summary: {
        totalOrderLines,
        linesWithRequestedDate: datedLines,
        linesMissingRequestedDate: missingRequestedDateLines,
        pctLinesMissingRequestedDate: pctMissing,
        returnedSeriesCount: series.length,
        totalSeriesCount,
        seriesTruncated: truncated,
        eligibility: {
          status: policyBoundary.approved ? 'EVALUATED' : 'NEEDS_DATA',
          reason: policyBoundary.approved ? null : policyBoundary.reason,
          numericForecastAvailable: false,
          message: policyBoundary.message,
        },
      },
      statusBreakdown: sortedBreakdown,
      issues,
      series,
    };
  }

  private stockRiskBoundary() {
    return {
      ruleVersion: 'STOCK_RISK_V1_READ_ONLY',
      advisoryOnly: true,
      policyStatus: 'PARTIALLY_CONFIGURED',
      message:
        'Stock risk uses configured product min/max thresholds and current inventory balances only. ' +
        'Safety stock, review period, lead time, returns netting, and numeric demand forecasts are not assumed (D-04/D-05 unresolved).',
      openDecisions: STOCK_RISK_OPEN_DECISIONS,
      formulas: {
        available: 'onHand - reserved - quarantined',
        lowStock: 'minStockLevel != null AND available < minStockLevel',
        overstock: 'maxStockLevel != null AND available > maxStockLevel',
        projectedStockout: 'NEEDS_POLICY (numeric demand forecast unavailable)',
      },
    };
  }

  async stockRisk(
    user: RequestUser,
    q: { productId?: string; warehouseId?: string; riskType?: string; severity?: string; limit?: number },
  ) {
    const limit = optionalInt(q.limit, 'limit', 100, 1, 200);
    const organizationId = user.organizationId;
    const now = new Date();
    const nowIso = now.toISOString();
    const filters: Prisma.Sql[] = [Prisma.sql`p."organizationId" = ${organizationId}::uuid`, Prisma.sql`p."status" = 'ACTIVE'`];
    if (q.productId) filters.push(Prisma.sql`p."id" = ${q.productId}::uuid`);
    if (q.warehouseId) filters.push(Prisma.sql`w."id" = ${q.warehouseId}::uuid`);
    const where = Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}`;

    const rows = await this.prisma.$queryRaw<Array<{
      productId: string; sku: string; productName: string; unitCode: string | null;
      minStockLevel: string | null; maxStockLevel: string | null;
      warehouseId: string; warehouseCode: string; warehouseName: string;
      onHand: string; reserved: string; quarantined: string; available: string;
      openPoQty: string; totalCount: number;
    }>>(
      Prisma.sql`
      WITH stock AS (
        SELECT sb."productId", sb."warehouseId",
               COALESCE(SUM(sb."onHandQuantity"), 0)::numeric(18,6) AS "onHand",
               COALESCE(SUM(sb."reservedQuantity"), 0)::numeric(18,6) AS "reserved",
               COALESCE(SUM(sb."quarantinedQuantity"), 0)::numeric(18,6) AS "quarantined",
               (COALESCE(SUM(sb."onHandQuantity"), 0) - COALESCE(SUM(sb."reservedQuantity"), 0) - COALESCE(SUM(sb."quarantinedQuantity"), 0))::numeric(18,6) AS "available"
        FROM "StockBalance" sb
        WHERE sb."organizationId" = ${organizationId}::uuid
        GROUP BY sb."productId", sb."warehouseId"
      ),
      open_po AS (
        SELECT pol."productId", pol."destinationWarehouseId" AS "warehouseId",
               COALESCE(SUM(GREATEST(pol."orderedQuantity" - pol."receivedQuantity", 0)), 0)::numeric(18,6) AS "openPoQty"
        FROM "PurchaseOrderLine" pol
        JOIN "PurchaseOrder" po ON po."organizationId" = pol."organizationId" AND po."id" = pol."purchaseOrderId"
        WHERE pol."organizationId" = ${organizationId}::uuid
          AND po."status" IN ('APPROVED', 'PARTIALLY_RECEIVED')
        GROUP BY pol."productId", pol."destinationWarehouseId"
      ),
      scoped AS (
        SELECT p."id" AS "productId", p."sku", p."name" AS "productName", u."code" AS "unitCode",
               p."minStockLevel"::text AS "minStockLevel", p."maxStockLevel"::text AS "maxStockLevel",
               w."id" AS "warehouseId", w."code" AS "warehouseCode", w."name" AS "warehouseName",
               COALESCE(s."onHand", 0)::numeric(18,6)::text AS "onHand",
               COALESCE(s."reserved", 0)::numeric(18,6)::text AS "reserved",
               COALESCE(s."quarantined", 0)::numeric(18,6)::text AS "quarantined",
               COALESCE(s."available", 0)::numeric(18,6)::text AS "available",
               COALESCE(op."openPoQty", 0)::numeric(18,6)::text AS "openPoQty"
        FROM "Product" p
        JOIN "Warehouse" w ON w."organizationId" = p."organizationId" AND w."status" = 'ACTIVE'
        LEFT JOIN stock s ON s."productId" = p."id" AND s."warehouseId" = w."id"
        LEFT JOIN open_po op ON op."productId" = p."id" AND op."warehouseId" = w."id"
        LEFT JOIN "UnitOfMeasure" u ON u."organizationId" = p."organizationId" AND u."id" = p."baseUnitId"
        ${where}
      )
      SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped
      ORDER BY "sku" ASC, "warehouseCode" ASC
      LIMIT ${limit + 1}`,
    );

    const totalCount = rows[0]?.totalCount ?? 0;
    const truncated = rows.length > limit;
    const visible = truncated ? rows.slice(0, limit) : rows;
    const boundary = this.stockRiskBoundary();

    const items = visible.flatMap((r) => {
      const available = Number(r.available);
      const onHand = Number(r.onHand);
      const reserved = Number(r.reserved);
      const quarantined = Number(r.quarantined);
      const min = r.minStockLevel === null ? null : Number(r.minStockLevel);
      const max = r.maxStockLevel === null ? null : Number(r.maxStockLevel);
      const base = {
        productId: r.productId,
        sku: r.sku,
        productName: r.productName,
        warehouseId: r.warehouseId,
        warehouseCode: r.warehouseCode,
        warehouseName: r.warehouseName,
        unitCode: r.unitCode,
        onHand: r.onHand,
        reserved: r.reserved,
        quarantined: r.quarantined,
        available: r.available,
        minStockLevel: r.minStockLevel,
        maxStockLevel: r.maxStockLevel,
        openPoQty: r.openPoQty,
        computedAt: nowIso,
        formula: boundary.formulas.available,
      };

      const out: Array<Record<string, unknown>> = [];

      if (min !== null) {
        const isLow = available < min;
        const shortage = isLow ? (min - available).toFixed(6) : '0.000000';
        const severity = !isLow ? 'LOW' : available <= 0 ? 'HIGH' : available < min * 0.5 ? 'HIGH' : 'MEDIUM';
        out.push({
          ...base,
          riskType: 'LOW_STOCK',
          status: isLow ? 'RISK' : 'OK',
          severity,
          ruleId: 'LOW_STOCK_MIN_LEVEL_V1',
          ruleVersion: boundary.ruleVersion,
          threshold: r.minStockLevel,
          observedValue: r.available,
          shortageQty: shortage,
          explanation: isLow
            ? `Available (${r.available}) is below configured minStockLevel (${r.minStockLevel}) by ${shortage}.`
            : `Available (${r.available}) meets configured minStockLevel (${r.minStockLevel}).`,
          evidenceRefs: ['StockBalance.onHandQuantity', 'StockBalance.reservedQuantity', 'StockBalance.quarantinedQuantity', 'Product.minStockLevel'],
        });
      } else {
        out.push({
          ...base,
          riskType: 'LOW_STOCK',
          status: 'NEEDS_POLICY',
          severity: 'LOW',
          ruleId: 'LOW_STOCK_MIN_LEVEL_V1',
          ruleVersion: boundary.ruleVersion,
          threshold: null,
          observedValue: r.available,
          shortageQty: null,
          explanation: 'No configured minStockLevel; low-stock evaluation cannot be computed without an approved/configured threshold (D-04).',
          evidenceRefs: ['Product.minStockLevel'],
        });
      }

      if (max !== null) {
        const isOver = available > max;
        out.push({
          ...base,
          riskType: 'OVERSTOCK',
          status: isOver ? 'RISK' : 'OK',
          severity: isOver ? 'MEDIUM' : 'LOW',
          ruleId: 'OVERSTOCK_MAX_LEVEL_V1',
          ruleVersion: boundary.ruleVersion,
          threshold: r.maxStockLevel,
          observedValue: r.available,
          excessQty: isOver ? (available - max).toFixed(6) : '0.000000',
          explanation: isOver
            ? `Available (${r.available}) exceeds configured maxStockLevel (${r.maxStockLevel}).`
            : `Available (${r.available}) is within configured maxStockLevel (${r.maxStockLevel}).`,
          evidenceRefs: ['StockBalance.onHandQuantity', 'StockBalance.reservedQuantity', 'StockBalance.quarantinedQuantity', 'Product.maxStockLevel'],
        });
      }

      out.push({
        ...base,
        riskType: 'PROJECTED_STOCKOUT',
        status: 'NEEDS_POLICY',
        severity: 'LOW',
        ruleId: 'PROJECTED_STOCKOUT_FORECAST_V1',
        ruleVersion: boundary.ruleVersion,
        threshold: null,
        observedValue: r.available,
        explanation:
          'Projected stockout cannot be computed because numeric demand forecast is unavailable (D-01/D-02/D-03/D-05 unresolved). No demand rate was assumed.',
        evidenceRefs: ['forecasts.readiness.policyBoundary'],
      });

      void onHand; void reserved; void quarantined;
      return out;
    }).filter((item) => {
      if (q.riskType && item.riskType !== q.riskType) return false;
      if (q.severity && item.severity !== q.severity) return false;
      return true;
    });

    // Expiring lots as stock-risk rows (real data).
    const expiringWhere: Prisma.Sql[] = [Prisma.sql`pl."organizationId" = ${organizationId}::uuid`, Prisma.sql`pl."expiresAt" IS NOT NULL`, Prisma.sql`pl."expiresAt" <= (${nowIso}::timestamptz + interval '30 days')`];
    if (q.productId) expiringWhere.push(Prisma.sql`pl."productId" = ${q.productId}::uuid`);
    if (q.warehouseId) expiringWhere.push(Prisma.sql`sb."warehouseId" = ${q.warehouseId}::uuid`);
    const expiringRows = (!q.riskType || q.riskType === 'EXPIRED') ? await this.prisma.$queryRaw<Array<{
      lotId: string; lotNumber: string; expiresAt: Date; productId: string; sku: string; productName: string;
      warehouseId: string; warehouseCode: string; warehouseName: string; onHand: string; reserved: string; quarantined: string; available: string;
    }>>(
      Prisma.sql`
      SELECT pl."id" AS "lotId", pl."lotNumber", pl."expiresAt",
             p."id" AS "productId", p."sku", p."name" AS "productName",
             w."id" AS "warehouseId", w."code" AS "warehouseCode", w."name" AS "warehouseName",
             COALESCE(SUM(sb."onHandQuantity"),0)::numeric(18,6)::text AS "onHand",
             COALESCE(SUM(sb."reservedQuantity"),0)::numeric(18,6)::text AS "reserved",
             COALESCE(SUM(sb."quarantinedQuantity"),0)::numeric(18,6)::text AS "quarantined",
             (COALESCE(SUM(sb."onHandQuantity"),0)-COALESCE(SUM(sb."reservedQuantity"),0)-COALESCE(SUM(sb."quarantinedQuantity"),0))::numeric(18,6)::text AS "available"
      FROM "ProductLot" pl
      JOIN "Product" p ON p."organizationId" = pl."organizationId" AND p."id" = pl."productId"
      JOIN "StockBalance" sb ON sb."organizationId" = pl."organizationId" AND sb."lotId" = pl."id"
      JOIN "Warehouse" w ON w."organizationId" = sb."organizationId" AND w."id" = sb."warehouseId"
      WHERE ${Prisma.join(expiringWhere, ' AND ')}
      GROUP BY pl."id", pl."lotNumber", pl."expiresAt", p."id", p."sku", p."name", w."id", w."code", w."name"
      HAVING (COALESCE(SUM(sb."onHandQuantity"),0)-COALESCE(SUM(sb."reservedQuantity"),0)-COALESCE(SUM(sb."quarantinedQuantity"),0)) > 0
      ORDER BY pl."expiresAt" ASC
      LIMIT ${limit}`,
    ) : [];

    const expiringItems = expiringRows.map((r) => {
      const expired = new Date(r.expiresAt).getTime() <= now.getTime();
      return {
        riskType: 'EXPIRED' as const,
        status: 'RISK' as const,
        severity: expired ? 'HIGH' : 'MEDIUM',
        ruleId: 'EXPIRING_LOT_V1',
        ruleVersion: boundary.ruleVersion,
        computedAt: nowIso,
        productId: r.productId,
        sku: r.sku,
        productName: r.productName,
        warehouseId: r.warehouseId,
        warehouseCode: r.warehouseCode,
        warehouseName: r.warehouseName,
        lotId: r.lotId,
        lotNumber: r.lotNumber,
        expiresAt: r.expiresAt.toISOString(),
        onHand: r.onHand,
        reserved: r.reserved,
        quarantined: r.quarantined,
        available: r.available,
        threshold: nowIso,
        observedValue: r.expiresAt.toISOString(),
        explanation: expired
          ? `Lot ${r.lotNumber} is expired (${r.expiresAt.toISOString().slice(0, 10)}) with available ${r.available}.`
          : `Lot ${r.lotNumber} expires on ${r.expiresAt.toISOString().slice(0, 10)} with available ${r.available}.`,
        formula: 'expiresAt <= now + 30 days AND available > 0',
        evidenceRefs: ['ProductLot.expiresAt', 'StockBalance.onHandQuantity', 'StockBalance.reservedQuantity', 'StockBalance.quarantinedQuantity'],
      };
    }).filter((item) => (!q.severity || item.severity === q.severity));

    const allItems = [...items, ...expiringItems];
    return {
      meta: {
        generatedAt: nowIso,
        advisoryOnly: true,
        ruleVersion: boundary.ruleVersion,
        policyStatus: boundary.policyStatus,
        totalSeriesCount: totalCount,
        returnedSeriesCount: visible.length,
        seriesTruncated: truncated,
        returnedItemCount: allItems.length,
      },
      policyBoundary: boundary,
      summary: {
        lowStockRiskCount: allItems.filter((i) => i.riskType === 'LOW_STOCK' && i.status === 'RISK').length,
        overstockRiskCount: allItems.filter((i) => i.riskType === 'OVERSTOCK' && i.status === 'RISK').length,
        expiringLotCount: expiringItems.length,
        needsPolicyCount: allItems.filter((i) => i.status === 'NEEDS_POLICY').length,
        projectedStockoutStatus: 'NEEDS_POLICY',
      },
      items: allItems,
    };
  }

  async alerts(
    user: RequestUser,
    q: { productId?: string; warehouseId?: string; type?: string; severity?: string; limit?: number },
  ) {
    const limit = optionalInt(q.limit, 'limit', 100, 1, 200);
    const risk = await this.stockRisk(user, { productId: q.productId, warehouseId: q.warehouseId, limit });
    const mapped = (risk.items as Array<Record<string, unknown>>)
      .filter((i) => i.status === 'RISK')
      .filter((i) => i.riskType === 'LOW_STOCK' || i.riskType === 'EXPIRED')
      .map((i) => {
        const type = i.riskType === 'EXPIRED' ? 'EXPIRED_LOT' : (i.riskType as string);
        return {
          alertId: `${String(type)}:${String(i.productId)}:${String(i.warehouseId)}:${String(i.lotId ?? 'NO_LOT')}`,
          type,
          severity: i.severity,
          status: 'ACTIVE_COMPUTED',
          advisoryOnly: true,
          computedAt: i.computedAt,
          productId: i.productId,
          sku: i.sku,
          productName: i.productName,
          warehouseId: i.warehouseId,
          warehouseCode: i.warehouseCode,
          warehouseName: i.warehouseName,
          lotId: (i.lotId as string | undefined) ?? null,
          lotNumber: (i.lotNumber as string | undefined) ?? null,
          observedValue: i.observedValue,
          threshold: i.threshold,
          message: i.explanation,
          ruleId: i.ruleId,
          ruleVersion: i.ruleVersion,
          formula: i.formula,
          evidenceRefs: i.evidenceRefs,
          recommendedAction:
            type === 'LOW_STOCK'
              ? 'Review reorder suggestion and create/adjust purchasing through the existing procurement workflow (human confirmation required).'
              : 'Review expiring lot and quarantine/dispose/sell through existing authorized workflows (human confirmation required).',
        };
      })
      .filter((a) => (!q.type || a.type === q.type))
      .filter((a) => (!q.severity || a.severity === q.severity))
      .slice(0, limit);

    const projectedStockout = {
      type: 'PROJECTED_STOCKOUT',
      status: 'NEEDS_POLICY',
      severity: 'LOW',
      advisoryOnly: true,
      message: 'Projected-stockout alerts are unavailable because numeric demand forecasts are not policy-approved (D-01/D-02/D-03/D-05).',
      ruleId: 'PROJECTED_STOCKOUT_FORECAST_V1',
      ruleVersion: (risk.policyBoundary as any).ruleVersion,
      evidenceRefs: ['forecasts.readiness.policyBoundary'],
    };

    return {
      meta: { generatedAt: new Date().toISOString(), advisoryOnly: true, computedOnly: true, persistence: 'NOT_IMPLEMENTED', totalReturned: mapped.length, limit },
      policyBoundary: { ...(risk.policyBoundary as any), projectedStockout },
      summary: {
        activeAlertCount: mapped.length,
        highSeverityCount: mapped.filter((a) => a.severity === 'HIGH').length,
        lowStockCount: mapped.filter((a) => a.type === 'LOW_STOCK').length,
        expiredLotCount: mapped.filter((a) => a.type === 'EXPIRED_LOT').length,
        projectedStockoutCount: 0,
        projectedStockoutStatus: 'NEEDS_POLICY',
      },
      items: mapped,
    };
  }

  async reorderSuggestions(
    user: RequestUser,
    q: { productId?: string; warehouseId?: string; status?: string; limit?: number },
  ) {
    const limit = optionalInt(q.limit, 'limit', 100, 1, 200);
    const organizationId = user.organizationId;
    const nowIso = new Date().toISOString();
    const filters: Prisma.Sql[] = [Prisma.sql`p."organizationId" = ${organizationId}::uuid`, Prisma.sql`p."status" = 'ACTIVE'`];
    if (q.productId) filters.push(Prisma.sql`p."id" = ${q.productId}::uuid`);
    if (q.warehouseId) filters.push(Prisma.sql`w."id" = ${q.warehouseId}::uuid`);
    const where = Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}`;

    const rows = await this.prisma.$queryRaw<Array<{ productId: string; sku: string; productName: string; unitCode: string | null; minStockLevel: string | null; maxStockLevel: string | null; warehouseId: string; warehouseCode: string; warehouseName: string; available: string; openPoQty: string; supplierId: string | null; supplierName: string | null; supplierLeadTimeDays: number | null; totalCount: number }>>(
      Prisma.sql`
      WITH stock AS (
        SELECT sb."productId", sb."warehouseId",
               (COALESCE(SUM(sb."onHandQuantity"), 0) - COALESCE(SUM(sb."reservedQuantity"), 0) - COALESCE(SUM(sb."quarantinedQuantity"), 0))::numeric(18,6) AS "available"
        FROM "StockBalance" sb
        WHERE sb."organizationId" = ${organizationId}::uuid
        GROUP BY sb."productId", sb."warehouseId"
      ),
      open_po AS (
        SELECT pol."productId", pol."destinationWarehouseId" AS "warehouseId",
               COALESCE(SUM(GREATEST(pol."orderedQuantity" - pol."receivedQuantity", 0)), 0)::numeric(18,6) AS "openPoQty"
        FROM "PurchaseOrderLine" pol
        JOIN "PurchaseOrder" po ON po."organizationId" = pol."organizationId" AND po."id" = pol."purchaseOrderId"
        WHERE pol."organizationId" = ${organizationId}::uuid
          AND po."status" IN ('APPROVED', 'PARTIALLY_RECEIVED')
        GROUP BY pol."productId", pol."destinationWarehouseId"
      ),
      last_supplier AS (
        SELECT DISTINCT ON (pol."productId")
          pol."productId", s."id" AS "supplierId", s."name" AS "supplierName", NULL::int AS "supplierLeadTimeDays"
        FROM "PurchaseOrderLine" pol
        JOIN "PurchaseOrder" po ON po."organizationId" = pol."organizationId" AND po."id" = pol."purchaseOrderId"
        JOIN "Supplier" s ON s."organizationId" = po."organizationId" AND s."id" = po."supplierId"
        WHERE pol."organizationId" = ${organizationId}::uuid
        ORDER BY pol."productId", po."createdAt" DESC
      ),
      scoped AS (
        SELECT p."id" AS "productId", p."sku", p."name" AS "productName", u."code" AS "unitCode",
               p."minStockLevel"::text AS "minStockLevel", p."maxStockLevel"::text AS "maxStockLevel",
               w."id" AS "warehouseId", w."code" AS "warehouseCode", w."name" AS "warehouseName",
               COALESCE(st."available", 0)::numeric(18,6)::text AS "available",
               COALESCE(op."openPoQty", 0)::numeric(18,6)::text AS "openPoQty",
               ls."supplierId"::text AS "supplierId", ls."supplierName", ls."supplierLeadTimeDays"
        FROM "Product" p
        JOIN "Warehouse" w ON w."organizationId" = p."organizationId" AND w."status" = 'ACTIVE'
        LEFT JOIN stock st ON st."productId" = p."id" AND st."warehouseId" = w."id"
        LEFT JOIN open_po op ON op."productId" = p."id" AND op."warehouseId" = w."id"
        LEFT JOIN last_supplier ls ON ls."productId" = p."id"
        LEFT JOIN "UnitOfMeasure" u ON u."organizationId" = p."organizationId" AND u."id" = p."baseUnitId"
        ${where}
      )
      SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped
      ORDER BY "sku" ASC, "warehouseCode" ASC
      LIMIT ${limit + 1}`,
    );

    const totalCount = rows[0]?.totalCount ?? 0;
    const truncated = rows.length > limit;
    const visible = truncated ? rows.slice(0, limit) : rows;
    const items = visible.map((r) => {
      const available = Number(r.available);
      const openPo = Number(r.openPoQty);
      const min = r.minStockLevel === null ? null : Number(r.minStockLevel);
      const max = r.maxStockLevel === null ? null : Number(r.maxStockLevel);
      const effectiveSupply = available + openPo;
      let status: 'REORDER' | 'NO_ACTION' | 'NEEDS_POLICY' = 'NEEDS_POLICY';
      let recommendedQty: string | null = null;
      let explanation = '';
      let formula = '';
      let ruleId = 'REORDER_POLICY_UNCONFIGURED_V1';
      const evidenceRefs = ['StockBalance.onHandQuantity', 'StockBalance.reservedQuantity', 'StockBalance.quarantinedQuantity', 'PurchaseOrderLine.orderedQuantity', 'PurchaseOrderLine.receivedQuantity'];
      if (min === null && max === null) {
        status = 'NEEDS_POLICY';
        explanation = 'No minStockLevel/maxStockLevel configured; reorder suggestion cannot be computed safely (D-04 unresolved).';
        formula = 'NEEDS_POLICY';
      } else {
        const target = max ?? min ?? 0;
        const threshold = min ?? 0;
        const reorderNeeded = effectiveSupply < threshold;
        const qty = reorderNeeded ? Math.max(target - effectiveSupply, threshold - effectiveSupply, 0) : 0;
        status = reorderNeeded ? 'REORDER' : 'NO_ACTION';
        recommendedQty = qty.toFixed(6);
        ruleId = 'REORDER_MIN_MAX_V1';
        formula = 'recommendedQty = max(targetLevel - (available + openPoQty), minLevel - (available + openPoQty), 0) when effectiveSupply < minLevel; targetLevel=maxStockLevel||minStockLevel';
        explanation = reorderNeeded
          ? `Effective supply (${effectiveSupply.toFixed(6)} = available ${r.available} + open PO ${r.openPoQty}) is below minStockLevel (${r.minStockLevel ?? 'n/a'}); suggested reorder ${recommendedQty}. Safety stock/review period/lead-time demand not applied (D-04/D-05 unresolved).`
          : `Effective supply (${effectiveSupply.toFixed(6)}) meets minStockLevel (${r.minStockLevel ?? 'n/a'}); no reorder suggested by configured threshold.`;
        if (r.minStockLevel != null) evidenceRefs.push('Product.minStockLevel');
        if (r.maxStockLevel != null) evidenceRefs.push('Product.maxStockLevel');
      }
      return {
        suggestionId: `REORDER:${r.productId}:${r.warehouseId}`,
        status, advisoryOnly: true, computedAt: nowIso, ruleId, ruleVersion: 'REORDER_V1_READ_ONLY',
        productId: r.productId, sku: r.sku, productName: r.productName, warehouseId: r.warehouseId, warehouseCode: r.warehouseCode, warehouseName: r.warehouseName, unitCode: r.unitCode,
        available: r.available, openPoQty: r.openPoQty, effectiveSupply: effectiveSupply.toFixed(6), minStockLevel: r.minStockLevel, maxStockLevel: r.maxStockLevel,
        recommendedOrderQty: recommendedQty, suggestedSupplierId: r.supplierId, suggestedSupplierName: r.supplierName, supplierLeadTimeDays: r.supplierLeadTimeDays,
        leadTimeAssumption: 'NOT_APPLIED_D05_OPEN', safetyStockAssumption: 'NOT_APPLIED_D04_OPEN', formula, explanation, evidenceRefs,
        recommendedAction: status === 'REORDER' ? 'Review and create a purchase order through existing procurement workflow if appropriate. No PO was created.' : status === 'NEEDS_POLICY' ? 'Configure min/max stock thresholds or obtain D-04 policy approval before using reorder automation.' : 'No action suggested.',
      };
    }).filter((item) => !q.status || item.status === q.status);

    return {
      meta: { generatedAt: nowIso, advisoryOnly: true, ruleVersion: 'REORDER_V1_READ_ONLY', totalSeriesCount: totalCount, returnedSeriesCount: visible.length, seriesTruncated: truncated, returnedItemCount: items.length },
      policyBoundary: { policyStatus: 'PARTIALLY_CONFIGURED', approved: false, message: 'Reorder suggestions use configured product min/max levels and current available/open-PO quantities only. Safety stock, lead-time demand, review period, MOQ/pack rounding, and returns netting are not assumed (D-04/D-05 open).', openDecisions: STOCK_RISK_OPEN_DECISIONS },
      summary: { reorderCount: items.filter((i) => i.status === 'REORDER').length, noActionCount: items.filter((i) => i.status === 'NO_ACTION').length, needsPolicyCount: items.filter((i) => i.status === 'NEEDS_POLICY').length },
      items,
    };
  }

  async anomalySignals(user: RequestUser, q: { limit?: number }) {
    const limit = optionalInt(q.limit, 'limit', 50, 1, 100);
    const org = user.organizationId;
    const nowIso = new Date().toISOString();
    const recentAdjustments = await this.prisma.$queryRaw<Array<{ productId: string; sku: string; warehouseId: string; warehouseCode: string; movementCount: number; totalQty: string; lastOccurredAt: Date }>>(
      Prisma.sql`SELECT sm."productId", p."sku", sm."destinationWarehouseId" AS "warehouseId", w."code" AS "warehouseCode",
        COUNT(*)::int AS "movementCount", COALESCE(SUM(ABS(sm."quantity")),0)::text AS "totalQty", MAX(sm."occurredAt") AS "lastOccurredAt"
        FROM "StockMovement" sm
        JOIN "Product" p ON p."organizationId"=sm."organizationId" AND p."id"=sm."productId"
        LEFT JOIN "Warehouse" w ON w."organizationId"=sm."organizationId" AND w."id"=sm."destinationWarehouseId"
        WHERE sm."organizationId"=${org}::uuid AND sm."movementType"='ADJUSTMENT' AND sm."occurredAt" >= (NOW() - interval '30 days')
        GROUP BY sm."productId", p."sku", sm."destinationWarehouseId", w."code"
        ORDER BY COUNT(*) DESC, MAX(sm."occurredAt") DESC LIMIT ${limit}`
    );
    const negativeLike = await this.prisma.$queryRaw<Array<{ productId: string; sku: string; warehouseId: string; warehouseCode: string; available: string }>>(
      Prisma.sql`SELECT sb."productId", p."sku", sb."warehouseId", w."code" AS "warehouseCode",
        (COALESCE(SUM(sb."onHandQuantity"),0)-COALESCE(SUM(sb."reservedQuantity"),0)-COALESCE(SUM(sb."quarantinedQuantity"),0))::text AS "available"
        FROM "StockBalance" sb
        JOIN "Product" p ON p."organizationId"=sb."organizationId" AND p."id"=sb."productId"
        JOIN "Warehouse" w ON w."organizationId"=sb."organizationId" AND w."id"=sb."warehouseId"
        WHERE sb."organizationId"=${org}::uuid
        GROUP BY sb."productId", p."sku", sb."warehouseId", w."code"
        HAVING (COALESCE(SUM(sb."onHandQuantity"),0)-COALESCE(SUM(sb."reservedQuantity"),0)-COALESCE(SUM(sb."quarantinedQuantity"),0)) < 0
        LIMIT ${limit}`
    );
    const inventoryAnomalies = [
      ...recentAdjustments.map((r) => ({
        type: 'FREQUENT_ADJUSTMENTS_30D', severity: 'MEDIUM', ruleType: 'HEURISTIC_OBSERVATION', notApprovedThreshold: true,
        productId: r.productId, sku: r.sku, warehouseId: r.warehouseId, warehouseCode: r.warehouseCode,
        observedValue: r.movementCount, window: '30d', evidence: { movementCount: r.movementCount, totalAbsQuantity: r.totalQty, lastOccurredAt: r.lastOccurredAt?.toISOString?.() ?? null },
        explanation: `Observed ${r.movementCount} ADJUSTMENT movements in last 30 days (total abs qty ${r.totalQty}). Factual observation, not an approved anomaly threshold.`,
      })),
      ...negativeLike.map((r) => ({
        type: 'NEGATIVE_AVAILABLE_BALANCE', severity: 'HIGH', ruleType: 'DATA_INCONSISTENCY_OBSERVATION', notApprovedThreshold: true,
        productId: r.productId, sku: r.sku, warehouseId: r.warehouseId, warehouseCode: r.warehouseCode,
        observedValue: r.available, window: 'current', evidence: { available: r.available },
        explanation: `Available balance is negative (${r.available}). Data/operation inconsistency to review; no automatic correction performed.`,
      })),
    ];
    const poStatus = await this.prisma.$queryRaw<Array<{ status: string; count: number }>>(Prisma.sql`SELECT "status"::text as status, COUNT(*)::int as count FROM "PurchaseOrder" WHERE "organizationId"=${org}::uuid GROUP BY "status" ORDER BY "status"`);
    const delayedPos = await this.prisma.$queryRaw<Array<{ id: string; poNumber: string; supplierName: string; expectedDate: Date; status: string }>>(
      Prisma.sql`SELECT po."id", po."poNumber", s."name" AS "supplierName", pol."expectedDate", po."status"::text as status
        FROM "PurchaseOrderLine" pol JOIN "PurchaseOrder" po ON po."organizationId"=pol."organizationId" AND po."id"=pol."purchaseOrderId"
        JOIN "Supplier" s ON s."organizationId"=po."organizationId" AND s."id"=po."supplierId"
        WHERE pol."organizationId"=${org}::uuid AND pol."expectedDate" IS NOT NULL AND pol."expectedDate" < CURRENT_DATE
          AND po."status" IN ('APPROVED','PARTIALLY_RECEIVED')
        ORDER BY pol."expectedDate" ASC LIMIT ${limit}`
    );
    const priceVariance = await this.prisma.$queryRaw<Array<{ productId: string; sku: string; minPrice: string; maxPrice: string; samples: number }>>(
      Prisma.sql`SELECT pol."productId", p."sku", MIN(pol."unitPrice")::text AS "minPrice", MAX(pol."unitPrice")::text AS "maxPrice", COUNT(*)::int AS "samples"
        FROM "PurchaseOrderLine" pol JOIN "Product" p ON p."organizationId"=pol."organizationId" AND p."id"=pol."productId"
        WHERE pol."organizationId"=${org}::uuid AND pol."unitPrice" IS NOT NULL
        GROUP BY pol."productId", p."sku" HAVING COUNT(*) >= 2 AND MIN(pol."unitPrice") <> MAX(pol."unitPrice")
        ORDER BY (MAX(pol."unitPrice")-MIN(pol."unitPrice")) DESC LIMIT ${limit}`
    );
    const productionStatus = await this.prisma.$queryRaw<Array<{ status: string; count: number }>>(Prisma.sql`SELECT "status"::text as status, COUNT(*)::int as count FROM "ProductionOrder" WHERE "organizationId"=${org}::uuid GROUP BY "status" ORDER BY "status"`);
    const recentProduction = await this.prisma.$queryRaw<Array<{ id: string; orderNumber: string; status: string; outputQuantity: string; productSku: string; createdAt: Date }>>(
      Prisma.sql`SELECT po."id", po."orderNumber", po."status"::text as status, po."outputQuantity"::text as "outputQuantity", p."sku" AS "productSku", po."createdAt"
        FROM "ProductionOrder" po JOIN "Product" p ON p."organizationId"=po."organizationId" AND p."id"=po."productId"
        WHERE po."organizationId"=${org}::uuid ORDER BY po."createdAt" DESC LIMIT ${limit}`
    );
    return {
      meta: { generatedAt: nowIso, advisoryOnly: true, ruleVersion: 'INTEL_SIGNALS_V1_HEURISTIC', notApprovedThresholds: true },
      inventoryAnomalies: { count: inventoryAnomalies.length, items: inventoryAnomalies, note: 'Heuristic observations only; no approved anomaly thresholds. Review before action.' },
      procurementIntelligence: {
        poStatusSummary: poStatus,
        delayedOpenPurchaseOrders: delayedPos.map((r) => ({ ...r, expectedDate: r.expectedDate?.toISOString?.()?.slice(0, 10) ?? null, explanation: 'Expected date is in the past and PO remains open (APPROVED/PARTIALLY_RECEIVED). Factual observation, not an approved SLA breach.' })),
        priceVariations: priceVariance.map((r) => ({ ...r, explanation: 'Observed min/max unit price difference for same product across PO lines. No supplier contract/threshold policy applied.' })),
      },
      manufacturingIntelligence: {
        productionStatusSummary: productionStatus,
        recentProductionOrders: recentProduction.map((r) => ({ ...r, createdAt: r.createdAt?.toISOString?.() ?? null })),
        note: 'Read-only summary from existing production orders. No standard cycle time/efficiency thresholds assumed.',
      },
      limitations: ['No approved anomaly thresholds/policies (D-04/D-05 related).', 'Signals are advisory observations from available data.', 'Insufficient history is reported as empty/limited results, not as anomalies.'],
    };
  }

  async preview(user: RequestUser, q: { productId?: string; warehouseId?: string; limit?: number; store?: boolean }) {
    const limit = optionalInt(q.limit, 'limit', 10, 1, 20);
    const org = user.organizationId;
    const nowIso = new Date().toISOString();
    // D-01 provisional: orderedQuantity by requestedDate, excluding DRAFT/PENDING_APPROVAL/CANCELLED; skip/count null dates.
    // D-02 provisional: returns not subtracted.
    // D-03 provisional: per-product lead time = median for the product's supplier (supplier of the latest
    //   APPROVED/PARTIALLY_RECEIVED/RECEIVED/CLOSED PO line for the product), falling back to organization
    //   median, then 7 days. Only POSTED goods receipts count.
    // D-04 provisional: safety stock = minStockLevel; if missing, 0 with warning.
    // D-05 provisional: review period = 7 days.
    const reviewPeriodDays = 7;
    const median = (values: number[]): number | null => {
      if (!values.length) return null;
      const sorted = [...values].sort((a, b) => a - b);
      return sorted.length % 2 === 1
        ? sorted[(sorted.length - 1) / 2]!
        : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
    };
    const orgLeadRows = await this.prisma.$queryRaw<Array<{ days: number }>>(Prisma.sql`
      SELECT EXTRACT(EPOCH FROM (gr."postedAt" - po."approvedAt"))/86400.0 AS days
      FROM "GoodsReceipt" gr
      JOIN "PurchaseOrder" po ON po."organizationId"=gr."organizationId" AND po."id"=gr."purchaseOrderId"
      WHERE gr."organizationId"=${org}::uuid AND gr."status"='POSTED'
        AND po."approvedAt" IS NOT NULL AND gr."postedAt" IS NOT NULL AND gr."postedAt" >= po."approvedAt"
    `);
    const orgLeadVals = orgLeadRows.map(r => Number(r.days)).filter(n => Number.isFinite(n) && n >= 0);
    const organizationMedianLeadTimeDays = median(orgLeadVals);
    const organizationLeadTimeSource = organizationMedianLeadTimeDays != null
      ? 'MEDIAN_ORG_PO_APPROVAL_TO_GR_POSTED'
      : 'DEFAULT_7_DAYS_NO_HISTORY';
    const summaryLeadTimeDays = organizationMedianLeadTimeDays ?? 7;

    const filters: Prisma.Sql[] = [Prisma.sql`p."organizationId"=${org}::uuid`, Prisma.sql`so."status" NOT IN ('DRAFT','PENDING_APPROVAL','CANCELLED')`];
    if (q.productId) filters.push(Prisma.sql`p."id"=${q.productId}::uuid`);
    if (q.warehouseId) filters.push(Prisma.sql`w."id"=${q.warehouseId}::uuid`);
    const where = Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}`;

    const candidates = await this.prisma.$queryRaw<Array<{ productId: string; warehouseId: string; sku: string; productName: string; warehouseCode: string; unitCode: string | null; minStockLevel: string | null; datedLines: number; nullDateLines: number }>>(Prisma.sql`
      SELECT p."id" AS "productId", w."id" AS "warehouseId", p."sku", p."name" AS "productName", w."code" AS "warehouseCode",
             u."code" AS "unitCode", p."minStockLevel"::text AS "minStockLevel",
             COUNT(*) FILTER (WHERE sol."requestedDate" IS NOT NULL)::int AS "datedLines",
             COUNT(*) FILTER (WHERE sol."requestedDate" IS NULL)::int AS "nullDateLines"
      FROM "SalesOrderLine" sol
      JOIN "SalesOrder" so ON so."organizationId"=sol."organizationId" AND so."id"=sol."salesOrderId"
      JOIN "Product" p ON p."organizationId"=sol."organizationId" AND p."id"=sol."productId"
      JOIN "Warehouse" w ON w."organizationId"=sol."organizationId" AND w."id"=sol."sourceWarehouseId"
      LEFT JOIN "UnitOfMeasure" u ON u."organizationId"=p."organizationId" AND u."id"=p."baseUnitId"
      ${where}
      GROUP BY p."id", w."id", p."sku", p."name", w."code", u."code", p."minStockLevel"
      ORDER BY COUNT(*) FILTER (WHERE sol."requestedDate" IS NOT NULL) DESC, p."sku" ASC
      LIMIT ${limit}
    `);

    const items: any[] = [];
    for (const c of candidates) {
      const demandRows = await this.prisma.$queryRaw<Array<{ d: Date; qty: string }>>(Prisma.sql`
        SELECT sol."requestedDate"::date AS d, SUM(sol."orderedQuantity")::text AS qty
        FROM "SalesOrderLine" sol
        JOIN "SalesOrder" so ON so."organizationId"=sol."organizationId" AND so."id"=sol."salesOrderId"
        WHERE sol."organizationId"=${org}::uuid AND sol."productId"=${c.productId}::uuid AND sol."sourceWarehouseId"=${c.warehouseId}::uuid
          AND so."status" NOT IN ('DRAFT','PENDING_APPROVAL','CANCELLED') AND sol."requestedDate" IS NOT NULL
        GROUP BY sol."requestedDate"::date
        ORDER BY sol."requestedDate"::date ASC
      `);
      // Product's supplier = supplier of the most recent PO line for this product on an
      // eligible PO (draft/pending/cancelled excluded; tie-break: PO createdAt DESC, PO id DESC).
      const supplierRows = await this.prisma.$queryRaw<Array<{ supplierId: string }>>(Prisma.sql`
        SELECT po."supplierId"::text AS "supplierId"
        FROM "PurchaseOrderLine" pol
        JOIN "PurchaseOrder" po ON po."organizationId"=pol."organizationId" AND po."id"=pol."purchaseOrderId"
        WHERE pol."organizationId"=${org}::uuid AND pol."productId"=${c.productId}::uuid
          AND po."status" IN ('APPROVED','PARTIALLY_RECEIVED','RECEIVED','CLOSED')
        ORDER BY po."createdAt" DESC, po."id" DESC
        LIMIT 1
      `);
      const productSupplierId = supplierRows[0]?.supplierId ?? null;
      let leadVals: number[] = [];
      let leadTimeSource = organizationLeadTimeSource;
      if (productSupplierId) {
        const supplierLeadRows = await this.prisma.$queryRaw<Array<{ days: number }>>(Prisma.sql`
          SELECT EXTRACT(EPOCH FROM (gr."postedAt" - po."approvedAt"))/86400.0 AS days
          FROM "GoodsReceipt" gr
          JOIN "PurchaseOrder" po ON po."organizationId"=gr."organizationId" AND po."id"=gr."purchaseOrderId"
          WHERE gr."organizationId"=${org}::uuid AND gr."status"='POSTED'
            AND po."supplierId"=${productSupplierId}::uuid
            AND po."approvedAt" IS NOT NULL AND gr."postedAt" IS NOT NULL AND gr."postedAt" >= po."approvedAt"
        `);
        const supplierVals = supplierLeadRows.map(r => Number(r.days)).filter(n => Number.isFinite(n) && n >= 0);
        const supplierMedian = median(supplierVals);
        if (supplierMedian != null) {
          leadVals = supplierVals;
          leadTimeSource = 'MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED';
        }
      }
      const supplierMedianLeadTimeDays = leadTimeSource === 'MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED' ? median(leadVals) : null;
      const leadTimeDays = supplierMedianLeadTimeDays ?? organizationMedianLeadTimeDays ?? 7;
      const leadTimeObservationCount = leadTimeSource === 'MEDIAN_SUPPLIER_PO_APPROVAL_TO_GR_POSTED'
        ? leadVals.length
        : leadTimeSource === 'MEDIAN_ORG_PO_APPROVAL_TO_GR_POSTED'
          ? orgLeadVals.length
          : 0;
      const rawPoints: BaselinePoint[] = demandRows.map(r => ({ date: r.d.toISOString().slice(0,10), quantity: String(r.qty) }));
      const todayDate = nowIso.slice(0,10);
      const yesterdayDate = addDays(todayDate, -1);
      const lastObservedDemandDate = rawPoints.length ? rawPoints[rawPoints.length - 1]!.date : null;
      const staleHistory = lastObservedDemandDate !== null && lastObservedDemandDate < yesterdayDate;
      const staleHistoryWarning = staleHistory
        ? `STALE DATA: last observed demand ${lastObservedDemandDate} is before yesterday (${yesterdayDate}); missing days filled with 0 up to yesterday.`
        : null;
      // Fill calendar days without orders with 0 up to yesterday so baselines see a
      // complete daily history and stale series get an explicit warning.
      let filledZeroDays = 0;
      const points: BaselinePoint[] = [];
      if (rawPoints.length > 0) {
        const rawByDate = new Map(rawPoints.map(p => [p.date, p.quantity]));
        for (let d = rawPoints[0]!.date; d <= yesterdayDate; d = addDays(d, 1)) {
          const qty = rawByDate.get(d);
          if (qty !== undefined) points.push({ date: d, quantity: qty });
          else { points.push({ date: d, quantity: '0' }); filledZeroDays += 1; }
        }
      }
      const historyValues = points.map(p => Number(p.quantity));
      const horizonDays = Math.max(7, Math.ceil(leadTimeDays) + reviewPeriodDays);
      // simple 4x7 rolling-origin backtest (deterministic)
      let backtest: any = { status: 'INSUFFICIENT_HISTORY' };
      const needed = 7 + 7*4;
      if (historyValues.length >= needed) {
        const calc = (actual:number[], pred:number[]) => {
          const abs = actual.map((a,i)=>Math.abs(a-pred[i]));
          const mae = abs.reduce((s,v)=>s+v,0)/actual.length;
          const denom = actual.reduce((s,v)=>s+Math.abs(v),0);
          const wape = denom===0 ? null : abs.reduce((s,v)=>s+v,0)/denom;
          const bias = actual.reduce((s,a,i)=>s+(pred[i]-a),0)/actual.length;
          return { mae, wape, bias };
        };
        const winMetrics: any = { MA7: [] as any[], SNAIVE7: [] as any[] };
        for (let w=0; w<4; w++) {
          const testEnd = historyValues.length - w*7;
          const testStart = testEnd - 7;
          const train = historyValues.slice(0, testStart);
          const actual = historyValues.slice(testStart, testEnd);
          const maP = Array(7).fill(train.slice(-7).reduce((s,v)=>s+v,0)/7);
          const snP = Array.from({length:7}, (_,i)=> train[train.length-7 + (i%7)]);
          winMetrics.MA7.push(calc(actual, maP));
          winMetrics.SNAIVE7.push(calc(actual, snP));
        }
        const avg = (arr:any[],k:string)=>{ const v=arr.map(x=>x[k]).filter((x:any)=>typeof x==='number'); return v.length? v.reduce((s:number,x:number)=>s+x,0)/v.length : null; };
        backtest = { status:'OK', windowCount:4, mae:{MA7:avg(winMetrics.MA7,'mae'), SNAIVE7:avg(winMetrics.SNAIVE7,'mae')}, wape:{MA7:avg(winMetrics.MA7,'wape'), SNAIVE7:avg(winMetrics.SNAIVE7,'wape')}, bias:{MA7:avg(winMetrics.MA7,'bias'), SNAIVE7:avg(winMetrics.SNAIVE7,'bias')} };
      }
      const originDate = points.length ? addDays(points[points.length-1]!.date, 1) : todayDate;
      const ma = movingAverage7({ points, originDate, horizonDays });
      const sn = seasonalNaive7({ points, originDate, horizonDays });
      const methods: any = { MA7: ma, SNAIVE7: sn, _backtest: backtest };
      let selectedMethod = 'SNAIVE7';
      if (backtest.status === 'OK') {
        const maW = backtest.wape.MA7; const snW = backtest.wape.SNAIVE7;
        selectedMethod = (snW != null && (maW == null || snW <= maW)) ? 'SNAIVE7' : 'MA7';
      }
      // A horizon longer than 7 days (lead time + review period) can exceed SNAIVE7's
      // known lag-7 window. Fall back to the other deterministic baseline when the
      // preferred method cannot produce values for the full horizon.
      if (methods[selectedMethod].status !== 'OK') {
        const fallback = selectedMethod === 'SNAIVE7' ? 'MA7' : 'SNAIVE7';
        if (methods[fallback].status === 'OK') selectedMethod = fallback;
      }
      const selected = methods[selectedMethod];

      const stock = await this.prisma.$queryRaw<Array<{ available: string }>>(Prisma.sql`
        SELECT (COALESCE(SUM("onHandQuantity"),0)-COALESCE(SUM("reservedQuantity"),0)-COALESCE(SUM("quarantinedQuantity"),0))::text AS available
        FROM "StockBalance" WHERE "organizationId"=${org}::uuid AND "productId"=${c.productId}::uuid AND "warehouseId"=${c.warehouseId}::uuid
      `);
      const available = Number(stock[0]?.available ?? 0);
      const incoming = await this.prisma.$queryRaw<Array<{ qty: string }>>(Prisma.sql`
        SELECT COALESCE(SUM(pol."orderedQuantity" - pol."receivedQuantity"),0)::text AS qty
        FROM "PurchaseOrderLine" pol JOIN "PurchaseOrder" po ON po."organizationId"=pol."organizationId" AND po."id"=pol."purchaseOrderId"
        WHERE pol."organizationId"=${org}::uuid AND pol."productId"=${c.productId}::uuid AND pol."destinationWarehouseId"=${c.warehouseId}::uuid
          AND po."status" IN ('APPROVED','PARTIALLY_RECEIVED') AND pol."receivedQuantity" < pol."orderedQuantity"
      `);
      const incomingQty = Number(incoming[0]?.qty ?? 0);
      const safetyStock = c.minStockLevel == null ? 0 : Number(c.minStockLevel);
      const safetyStockWarning = c.minStockLevel == null ? 'minStockLevel missing; safety stock defaulted to 0 (D-04 provisional).' : null;
      const demandOverHorizon = selected.status === 'OK' ? selected.values.reduce((sum: number, v: any) => sum + Number(v.quantity), 0) : null;
      const suggestedQty = demandOverHorizon == null ? null : Math.max(0, demandOverHorizon + safetyStock - available - incomingQty);
      let expectedStockoutDate: string | null = null;
      if (selected.status === 'OK') {
        let bal = available;
        for (const v of selected.values) { bal -= Number(v.quantity); if (bal <= 0) { expectedStockoutDate = v.date; break; } }
      }
      items.push({
        productId: c.productId, warehouseId: c.warehouseId, sku: c.sku, productName: c.productName, warehouseCode: c.warehouseCode,
        label: points.length > 0 ? 'PREVIEW - UNAPPROVED' : 'PREVIEW - UNAPPROVED - SYNTHETIC',
        isSynthetic: points.length === 0,
        demandDefinition: 'D-01 provisional: orderedQuantity by requestedDate, excluding DRAFT/PENDING_APPROVAL/CANCELLED; null requestedDate skipped/counted.',
        returnsSubtracted: false,
        datedLines: c.datedLines, nullDateLines: c.nullDateLines,
        historyPoints: points.length,
        historyStartDate: points.length ? points[0]!.date : null,
        historyEndDate: points.length ? points[points.length - 1]!.date : null,
        lastObservedDemandDate,
        filledZeroDays,
        staleHistory,
        leadTimeDays, leadTimeSource, leadTimeObservationCount,
        leadTimeSupplierId: productSupplierId,
        reviewPeriodDays, horizonDays,
        safetyStock, safetyStockWarning,
        availableStock: available, incomingQty,
        selectedMethod: selected.status === 'OK' ? selectedMethod : null,
        backtest: methods._backtest,
        forecast: selected.status === 'OK' ? selected.values : { status: selected.status, reason: selected.reason },
        expectedStockoutDate,
        suggestedQty: suggestedQty == null ? null : Number(suggestedQty.toFixed(6)),
        formula: 'suggestedQty = max(0, forecastDemand(leadTime+reviewPeriod) + safetyStock - availableStock - incomingQty)',
        warnings: [staleHistoryWarning, safetyStockWarning, points.length === 0 ? 'No dated demand history; forecast unavailable (insufficient history).' : null, leadTimeSource === 'DEFAULT_7_DAYS_NO_HISTORY' ? 'No PO approval->goods receipt history; lead time defaulted to 7 days.' : null].filter(Boolean),
      });
    }

    let storedRunIds: string[] = [];
    if (q.store) {
      for (const it of items) {
        const run = await this.prisma.forecastRun.create({
          data: {
            organizationId: org,
            productId: it.productId,
            warehouseId: it.warehouseId,
            horizonDays: it.horizonDays,
            method: it.selectedMethod ?? 'NONE',
            status: Array.isArray(it.forecast) ? 'OK' : 'INSUFFICIENT_HISTORY',
            label: it.label,
            isSynthetic: !!it.isSynthetic,
            demandDefinition: it.demandDefinition,
            params: { leadTimeDays: it.leadTimeDays, leadTimeSource: it.leadTimeSource, leadTimeObservationCount: it.leadTimeObservationCount, leadTimeSupplierId: it.leadTimeSupplierId, reviewPeriodDays: it.reviewPeriodDays, safetyStock: it.safetyStock, availableStock: it.availableStock, incomingQty: it.incomingQty, suggestedQty: it.suggestedQty, expectedStockoutDate: it.expectedStockoutDate, backtest: it.backtest, provisionalPolicy: 'D01-D05_LOCAL_TEST_ONLY' } as any,
          },
        });
        storedRunIds.push(run.id);
        if (Array.isArray(it.forecast)) {
          for (const p of it.forecast) {
            await this.prisma.forecastPoint.create({ data: { forecastRunId: run.id, forecastDate: new Date(p.date + 'T00:00:00.000Z'), predictedQty: String(p.quantity) } });
          }
        }
      }
    }

    return {
      meta: { generatedAt: nowIso, label: 'PREVIEW - UNAPPROVED', advisoryOnly: true, noWrites: !q.store, stored: !!q.store, provisionalPolicy: { D01: 'orderedQuantity by requestedDate excluding DRAFT/PENDING_APPROVAL/CANCELLED; null dates skipped/counted', D02: 'returns not subtracted', D03: 'lead time per product: median for product supplier (latest APPROVED/PARTIALLY_RECEIVED/RECEIVED/CLOSED PO), fallback organization median, then 7 days; POSTED receipts only', D04: 'safety stock=minStockLevel else 0 warning', D05: 'review period 7 days' } },
      summary: { candidateSeries: candidates.length, leadTimeDays: summaryLeadTimeDays, leadTimeSource: organizationLeadTimeSource, leadTimeBasis: 'ORGANIZATION_MEDIAN_OR_DEFAULT', reviewPeriodDays, storedRunCount: storedRunIds.length },
      items,
      storedRunIds,
    };
  }
}


