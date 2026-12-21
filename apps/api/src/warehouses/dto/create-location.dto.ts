import {
  IsString,
  IsUUID,
  IsOptional,
  Length,
  IsIn,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateLocationDto {
  @IsUUID()
  warehouseId: string;

  @IsUUID()
  warehouseZoneId: string;

  @IsOptional()
  @IsUUID()
  parentLocationId?: string | null;

  @IsString()
  @Length(1, 50)
  code: string;

  @IsString()
  @Length(1, 200)
  name: string;

  @IsOptional()
  @IsIn(['STORAGE', 'RECEIVING', 'STAGING', 'DISPATCH'])
  locationType?: string;

  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: string;
}

export class ListLocationsQuery {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}
