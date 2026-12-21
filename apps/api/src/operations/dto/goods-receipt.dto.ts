import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class CreateGoodsReceiptDto {
  @IsUUID()
  purchaseOrderId!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  receiptNumber!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}

export class RecordGoodsReceiptLineDto {
  @IsUUID()
  goodsReceiptId!: string;

  @IsUUID()
  purchaseOrderLineId!: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000)
  lineNo?: number;

  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  receivedQuantity!: string;

  @IsOptional() @IsIn(['ON_HAND', 'QUARANTINED'])
  destinationState?: 'ON_HAND' | 'QUARANTINED';

  @IsOptional() @IsUUID()
  lotId?: string | null;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;

  @IsOptional() @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32)
  unitCost?: string | null;
}

export class GoodsReceiptIdDto {
  @IsUUID()
  goodsReceiptId!: string;
}
