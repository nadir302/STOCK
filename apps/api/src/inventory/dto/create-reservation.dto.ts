import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class CreateReservationDto {
  @IsUUID()
  productId!: string;

  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  locationId!: string;

  @IsOptional() @IsUUID()
  lotId?: string | null;

  @IsString()
  @Matches(POSITIVE_DECIMAL)
  @MaxLength(32)
  quantity!: string;

  @IsOptional() @IsString() @MaxLength(100)
  businessReferenceType?: string | null;

  @IsOptional() @IsString() @MaxLength(100)
  businessReferenceId?: string | null;

  @IsOptional() @IsString() @MaxLength(64)
  expiresAt?: string | null;
}

