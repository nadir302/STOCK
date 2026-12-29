import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class StockRiskQueryDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsIn(['LOW_STOCK', 'PROJECTED_STOCKOUT', 'OVERSTOCK', 'EXPIRED', 'SLOW_MOVING'])
  riskType?: 'LOW_STOCK' | 'PROJECTED_STOCKOUT' | 'OVERSTOCK' | 'EXPIRED' | 'SLOW_MOVING';

  @IsOptional()
  @IsIn(['HIGH', 'MEDIUM', 'LOW'])
  severity?: 'HIGH' | 'MEDIUM' | 'LOW';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ReorderSuggestionQueryDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsIn(['REORDER', 'NO_ACTION', 'NEEDS_POLICY', 'NEEDS_DATA'])
  status?: 'REORDER' | 'NO_ACTION' | 'NEEDS_POLICY' | 'NEEDS_DATA';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class AlertsQueryDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsIn(['LOW_STOCK', 'PROJECTED_STOCKOUT', 'EXPIRED_LOT'])
  type?: 'LOW_STOCK' | 'PROJECTED_STOCKOUT' | 'EXPIRED_LOT';

  @IsOptional()
  @IsIn(['HIGH', 'MEDIUM', 'LOW'])
  severity?: 'HIGH' | 'MEDIUM' | 'LOW';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
