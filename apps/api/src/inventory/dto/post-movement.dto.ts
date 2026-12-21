import { IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class PostMovementDto {
  @IsIn(['RECEIPT','ISSUE','PRODUCTION_CONSUMPTION','PRODUCTION_OUTPUT','TRANSFER_OUT','TRANSFER_IN','CUSTOMER_RETURN','SUPPLIER_RETURN','SCRAP','QUARANTINE_HOLD','QUARANTINE_RELEASE','REVERSAL','ADJUSTMENT','TRANSFER_RETURN','TRANSFER_WRITE_OFF'])
  movementType!: string;

  @IsString()
  @Matches(POSITIVE_DECIMAL)
  @MaxLength(32)
  quantity!: string;

  @IsUUID()
  productId!: string;

  @IsOptional() @IsUUID()
  sourceWarehouseId?: string | null;

  @IsOptional() @IsUUID()
  sourceLocationId?: string | null;

  @IsOptional() @IsUUID()
  sourceLotId?: string | null;

  @IsOptional() @IsUUID()
  destinationWarehouseId?: string | null;

  @IsOptional() @IsUUID()
  destinationLocationId?: string | null;

  @IsOptional() @IsUUID()
  destinationLotId?: string | null;

  @IsOptional() @IsIn(['ON_HAND','QUARANTINED'])
  sourceState?: string;

  @IsOptional() @IsIn(['ON_HAND','QUARANTINED'])
  destinationState?: string;

  @IsOptional() @IsUUID()
  transferGroupId?: string | null;

  @IsOptional() @IsUUID()
  productionGroupId?: string | null;

  @IsOptional() @IsUUID()
  reservationId?: string | null;

  @IsOptional() @IsArray() @IsUUID('4', { each: true })
  serialIds?: string[] | null;

  @IsOptional() @IsString() @MaxLength(100)
  businessReferenceType?: string | null;

  @IsOptional() @IsString() @MaxLength(100)
  businessReferenceId?: string | null;
}

