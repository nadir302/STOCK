import { Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { ForecastsService } from './forecasts.service.js';
import { ReadinessQueryDto } from './dto/readiness-query.dto.js';
import { AlertsQueryDto, ReorderSuggestionQueryDto, StockRiskQueryDto } from './dto/stock-intelligence.dto.js';

@Controller('forecasts')
@UseGuards(AuthGuard, PermissionsGuard)
export class ForecastsController {
  constructor(private readonly forecasts: ForecastsService) {}

  /**
   * Read-only demand data-quality, coverage and forecast-readiness diagnostics.
   * Always returns NEEDS_DATA/unapproved policy boundary until an owner approves
   * the demand definition; never fabricates numeric forecasts or zero demand.
   */
  @Get('readiness')
  @Permissions('reports.read')
  readiness(@CurrentUser() user: RequestUser | undefined, @Query() query: ReadinessQueryDto) {
    return this.forecasts.readiness(requireUser(user), query ?? {});
  }

  /** Read-only stock risk analysis (advisory). Uses configured min/max only; no lead-time/forecast assumptions. */
  @Get('stock-risk')
  @Permissions('reports.read')
  stockRisk(@CurrentUser() user: RequestUser | undefined, @Query() query: StockRiskQueryDto) {
    return this.forecasts.stockRisk(requireUser(user), query ?? {});
  }

  /** Read-only computed alerts derived from stock risk (advisory, no persistence). */
  @Get('alerts')
  @Permissions('reports.read')
  alerts(@CurrentUser() user: RequestUser | undefined, @Query() query: AlertsQueryDto) {
    return this.forecasts.alerts(requireUser(user), query ?? {});
  }

  /** Read-only reorder suggestions (advisory). No POs created. */
  @Get('reorder-suggestions')
  @Permissions('reports.read')
  reorderSuggestions(@CurrentUser() user: RequestUser | undefined, @Query() query: ReorderSuggestionQueryDto) {
    return this.forecasts.reorderSuggestions(requireUser(user), query ?? {});
  }

  /** Read-only anomaly/heuristic signals + procurement/manufacturing intelligence (advisory). */
  @Get('intelligence-signals')
  @Permissions('reports.read')
  intelligenceSignals(@CurrentUser() user: RequestUser | undefined, @Query('limit') limit?: string) {
    const n = limit ? Number(limit) : undefined;
    return this.forecasts.anomalySignals(requireUser(user), { limit: Number.isFinite(n as number) ? (n as number) : undefined });
  }

  /** Read-only PREVIEW - UNAPPROVED forecast (local test policy D-01..D-05 provisional). No writes. */
  @Get('preview')
  @Permissions('reports.read')
  preview(
    @CurrentUser() user: RequestUser | undefined,
    @Query('productId') productId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('limit') limit?: string,
  ) {
    const n = limit ? Number(limit) : undefined;
    return this.forecasts.preview(requireUser(user), {
      productId: typeof productId === 'string' ? productId : undefined,
      warehouseId: typeof warehouseId === 'string' ? warehouseId : undefined,
      limit: Number.isFinite(n as number) ? (n as number) : undefined,
    });
  }

  /** Generate and store PREVIEW - UNAPPROVED forecast runs (local test only). No business mutations. */
  @Post('preview/run')
  @Permissions('roles.manage')
  previewRun(
    @CurrentUser() user: RequestUser | undefined,
    @Query('productId') productId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('limit') limit?: string,
  ) {
    const n = limit ? Number(limit) : undefined;
    return this.forecasts.preview(requireUser(user), {
      productId: typeof productId === 'string' ? productId : undefined,
      warehouseId: typeof warehouseId === 'string' ? warehouseId : undefined,
      limit: Number.isFinite(n as number) ? (n as number) : undefined,
      store: true,
    });
  }
}
