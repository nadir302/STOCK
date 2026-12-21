import {
  IsString,
  IsUUID,
  IsOptional,
  Length,
  IsIn,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateWarehouseDto {
  @IsUUID()
  siteId: string;

  @IsString()
  @Length(1, 50)
  code: string;

  @IsString()
  @Length(1, 200)
  name: string;

  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: string;
}

export class ListWarehousesQuery {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}
