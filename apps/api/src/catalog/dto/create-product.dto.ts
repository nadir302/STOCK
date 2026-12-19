import {
  IsString,
  IsUUID,
  IsOptional,
  Length,
  IsBoolean,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateProductDto {
  @IsString()
  @Length(1, 100)
  sku: string;

  @IsString()
  @Length(1, 200)
  name: string;

  @IsOptional()
  @IsString()
  @Length(0, 2000)
  description?: string | null;

  @IsOptional()
  @IsString()
  productType?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @IsUUID()
  baseUnitId: string;

  @IsOptional()
  @IsBoolean()
  trackLots?: boolean;

  @IsOptional()
  @IsBoolean()
  trackSerials?: boolean;

  @IsOptional()
  @IsString()
  minStockLevel?: string | null;

  @IsOptional()
  @IsString()
  maxStockLevel?: string | null;

  @IsOptional()
  @IsString()
  status?: string;
}

export class ListProductsQuery {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}
