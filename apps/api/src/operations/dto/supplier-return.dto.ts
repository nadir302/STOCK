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

export class CreateSupplierReturnDto {
  @IsUUID()
  purchaseOrderId!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  returnNumber!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class RecordSupplierReturnLineDto {
  @IsUUID()
  supplierReturnId!: string;

  @IsUUID()
  purchaseOrderLineId!: string;

  @IsOptional() @IsUUID()
  goodsReceiptLineId?: string | null;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  lineNo?: number;

  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  returnedQuantity!: string;

  @IsOptional() @IsIn(['ON_HAND', 'QUARANTINED'])
  sourceState?: 'ON_HAND' | 'QUARANTINED';

  @IsOptional() @IsUUID()
  lotId?: string | null;

  @IsOptional() @IsArray() @IsUUID('4', { each: true })
  serialIds?: string[] | null;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class SupplierReturnIdDto {
  @IsUUID()
  supplierReturnId!: string;
}
