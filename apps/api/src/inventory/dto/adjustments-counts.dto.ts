import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
const QTY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;
const NONZERO = /^(?!0+(?:\.0+)?$)-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class CreateAdjustmentDto {
  @IsUUID() productId!: string;
  @IsUUID() warehouseId!: string;
  @IsUUID() locationId!: string;
  @IsOptional() @IsUUID() lotId?: string | null;
  @IsOptional() @IsIn(['ON_HAND', 'QUARANTINED']) state?: 'ON_HAND' | 'QUARANTINED';
  @IsString() @Matches(NONZERO) @MaxLength(32) quantityDelta!: string;
  @IsString() @MaxLength(100) reasonCode!: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
}

export class AdjustmentIdDto {
  @IsUUID() adjustmentId!: string;
}

export class CreateInventoryCountDto {
  @IsUUID() warehouseId!: string;
}

export class InventoryCountIdDto {
  @IsUUID() countId!: string;
}

export class AddInventoryCountLineDto {
  @IsUUID() countId!: string;
  @IsUUID() productId!: string;
  @IsUUID() locationId!: string;
  @IsOptional() @IsUUID() lotId?: string | null;
  @IsOptional() @IsIn(['UNQUARANTINED', 'QUARANTINED']) bucket?: 'UNQUARANTINED' | 'QUARANTINED';
  @IsOptional() @IsString() @Matches(QTY) @MaxLength(32) expectedQuantity?: string;
}

export class RecordInventoryCountLineDto {
  @IsUUID() countLineId!: string;
  @IsString() @Matches(QTY) @MaxLength(32) countedQuantity!: string;
}

export class CreateTransferDiscrepancyDto {
  @IsUUID() transferGroupId!: string;
  @IsUUID() productId!: string;
  @IsOptional() @IsUUID() lotId?: string | null;
  @IsString() @Matches(/^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/) @MaxLength(32) quantity!: string;
  @IsOptional() @IsString() @MaxLength(2000) resolutionNote?: string | null;
}

export class TransferDiscrepancyIdDto {
  @IsUUID() discrepancyId!: string;
}

export class ResolveTransferDiscrepancyDto {
  @IsUUID() discrepancyId!: string;
  @IsIn(['RETURN', 'WRITE_OFF']) resolutionKind!: 'RETURN' | 'WRITE_OFF';
  @IsString() @Matches(/^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/) @MaxLength(32) quantity!: string;
  @IsOptional() @IsUUID() destinationLocationId?: string | null;
  @IsOptional() @IsIn(['ON_HAND', 'QUARANTINED']) destinationState?: 'ON_HAND' | 'QUARANTINED';
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
}
