import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class CreateTransferOrderDto {
  @IsString() @MaxLength(100) transferNumber!: string;
  @IsUUID() sourceWarehouseId!: string;
  @IsUUID() destinationWarehouseId!: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class AddTransferOrderLineDto {
  @IsInt() @Min(1) lineNo!: number;
  @IsUUID() productId!: string;
  @IsUUID() sourceLocationId!: string;
  @IsUUID() destinationLocationId!: string;
  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32) quantity!: string;
  @IsOptional() @IsUUID() lotId?: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class ReceiveTransferOrderLineDto {
  @IsUUID() lineId!: string;
  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32) receivedQuantity!: string;
  @IsOptional() @IsBoolean() createDiscrepancy?: boolean;
  @IsOptional() @IsString() @MaxLength(2000) discrepancyNote?: string;
}

export class CancelTransferOrderDto {
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
}

export class ListTransferOrdersQueryDto {
  @IsOptional() @IsString() cursor?: string;
  @IsOptional() @IsString() limit?: string;
  @IsOptional() @IsString() status?: string;
}
