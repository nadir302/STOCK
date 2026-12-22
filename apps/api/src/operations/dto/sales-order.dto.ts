import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;
const NON_NEGATIVE_DECIMAL = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class SalesOrderLineDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  lineNo?: number;

  @IsUUID()
  productId!: string;

  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  orderedQuantity!: string;

  @IsOptional() @IsString() @Matches(NON_NEGATIVE_DECIMAL) @MaxLength(32)
  overShipmentTolerance?: string;

  @IsOptional() @IsString() @Matches(NON_NEGATIVE_DECIMAL) @MaxLength(32)
  unitPrice?: string | null;

  @IsOptional() @IsString() @MaxLength(10)
  currencyCode?: string | null;

  @IsOptional() @IsString() @MaxLength(64)
  requestedDate?: string | null;

  @IsUUID()
  sourceWarehouseId!: string;

  @IsUUID()
  sourceStorageLocationId!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class CreateSalesOrderDto {
  @IsUUID()
  customerId!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  soNumber!: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => SalesOrderLineDto)
  lines!: SalesOrderLineDto[];

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class SalesOrderIdDto {
  @IsUUID()
  salesOrderId!: string;
}

export class AddSalesOrderLineDto {
  @IsUUID()
  salesOrderId!: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  lineNo?: number;

  @IsUUID()
  productId!: string;

  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  orderedQuantity!: string;

  @IsOptional() @IsString() @Matches(NON_NEGATIVE_DECIMAL) @MaxLength(32)
  overShipmentTolerance?: string;

  @IsOptional() @IsString() @Matches(NON_NEGATIVE_DECIMAL) @MaxLength(32)
  unitPrice?: string | null;

  @IsOptional() @IsString() @MaxLength(10)
  currencyCode?: string | null;

  @IsOptional() @IsString() @MaxLength(64)
  requestedDate?: string | null;

  @IsUUID()
  sourceWarehouseId!: string;

  @IsUUID()
  sourceStorageLocationId!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}
