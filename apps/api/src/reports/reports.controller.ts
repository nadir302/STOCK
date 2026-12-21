import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
@UseGuards(AuthGuard, PermissionsGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('low-stock')
  @Permissions('reports.read')
  lowStock(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.lowStock(requireUser(user), q); }

  @Get('stock-by-warehouse-lot')
  @Permissions('reports.read')
  stockByWarehouseLot(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.stockByWarehouseLot(requireUser(user), q); }

  @Get('movement-history')
  @Permissions('reports.read')
  movementHistory(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.movementHistory(requireUser(user), q); }

  @Get('supplier-performance')
  @Permissions('reports.read')
  supplierPerformance(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.supplierPerformance(requireUser(user), q); }

  @Get('production-consumption-variance')
  @Permissions('reports.read')
  productionConsumptionVariance(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.productionConsumptionVariance(requireUser(user), q); }

  @Get('transfer-discrepancies')
  @Permissions('reports.read')
  transferDiscrepancies(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.transferDiscrepancies(requireUser(user), q); }

  @Get('returns-summary')
  @Permissions('reports.read')
  returnsSummary(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.returnsSummary(requireUser(user), q); }

  @Get('expiring-lots')
  @Permissions('reports.read')
  expiringLots(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.expiringLots(requireUser(user), q); }

  @Get('inventory-valuation')
  @Permissions('reports.read')
  inventoryValuation(@CurrentUser() user: RequestUser | undefined, @Query() q: Record<string, unknown>) { return this.reports.inventoryValuation(requireUser(user), q ?? {}); }
}
