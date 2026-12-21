import { IsArray, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class ConsumeReservationDto {
  @IsUUID()
  reservationId!: string;

  @IsString()
  @Matches(POSITIVE_DECIMAL)
  @MaxLength(32)
  quantity!: string;

  @IsOptional() @IsArray() @IsUUID('4', { each: true })
  serialIds?: string[] | null;
}

