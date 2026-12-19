import {
  IsString,
  IsUUID,
  IsOptional,
  IsIn,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class ListBalancesQuery {
  @IsOptional()
  @IsUUID()
  productId?: string | null;

  @IsOptional()
  @IsUUID()
  warehouseId?: string | null;

  @IsOptional()
  @IsUUID()
  storageLocationId?: string | null;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}

export class ListMovementsQuery {
  @IsOptional()
  @IsUUID()
  productId?: string | null;

  @IsOptional()
  @IsIn([
    'RECEIPT', 'ISSUE', 'TRANSFER_OUT', 'TRANSFER_IN',
    'ADJUSTMENT', 'QUARANTINE_HOLD', 'QUARANTINE_RELEASE',
    'SUPPLIER_RETURN', 'CUSTOMER_RETURN', 'SCRAP',
  ])
  movementType?: string | null;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}

export class ListReservationsQuery {
  @IsOptional()
  @IsUUID()
  productId?: string | null;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}
