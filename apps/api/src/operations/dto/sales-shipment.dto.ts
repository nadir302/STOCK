import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class CreateSalesShipmentDto {
  @IsUUID()
  salesOrderId!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  shipmentNumber!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class RecordShipmentLineDto {
  @IsUUID()
  shipmentId!: string;

  @IsUUID()
  salesOrderLineId!: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  lineNo?: number;

  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  shippedQuantity!: string;

  @IsOptional() @IsIn(['ON_HAND', 'QUARANTINED'])
  sourceState?: 'ON_HAND' | 'QUARANTINED';

  @IsOptional() @IsUUID()
  lotId?: string | null;

  @IsOptional() @IsUUID()
  reservationId?: string | null;

  @IsOptional() @IsArray() @IsUUID('4', { each: true })
  serialIds?: string[] | null;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class SalesShipmentIdDto {
  @IsOptional() @IsUUID()
  shipmentId?: string;

  @IsOptional() @IsUUID()
  salesShipmentId?: string;
}
