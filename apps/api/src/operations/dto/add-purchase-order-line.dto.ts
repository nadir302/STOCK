import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;
const NON_NEGATIVE_DECIMAL = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class AddPurchaseOrderLineDto {
  @IsUUID()
  purchaseOrderId!: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  lineNo?: number;

  @IsUUID()
  productId!: string;

  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  orderedQuantity!: string;

  @IsOptional() @IsString() @Matches(NON_NEGATIVE_DECIMAL) @MaxLength(32)
  overReceiptTolerance?: string;

  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  locationId!: string;

  @IsOptional() @IsString() @Matches(NON_NEGATIVE_DECIMAL) @MaxLength(32)
  unitPrice?: string | null;

  @IsOptional() @IsString() @MaxLength(10)
  currencyCode?: string | null;

  @IsOptional() @IsString() @MaxLength(64)
  expectedDate?: string | null;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}
