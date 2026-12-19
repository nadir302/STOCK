import {
  IsString,
  IsUUID,
  IsOptional,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class ListBomsQuery {
  @IsOptional()
  @IsUUID()
  productId?: string | null;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}

export class ListOrdersQuery {
  @IsOptional()
  @IsString()
  status?: string | null;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}
