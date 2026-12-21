import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
const DECIMAL = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;

export class UpdateUnitDto {
  @IsOptional() @IsString() @MaxLength(50) code?: string;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
}

export class UpdateCategoryDto {
  @IsOptional() @IsString() @MaxLength(50) code?: string;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsUUID() parentCategoryId?: string | null;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MaxLength(100) sku?: string;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(50) productType?: string;
  @IsOptional() @IsUUID() categoryId?: string | null;
  @IsOptional() @IsUUID() baseUnitId?: string;
  @IsOptional() @IsBoolean() trackLots?: boolean;
  @IsOptional() @IsBoolean() trackSerials?: boolean;
  @IsOptional() @IsString() @Matches(DECIMAL) @MaxLength(32) minStockLevel?: string | null;
  @IsOptional() @IsString() @Matches(DECIMAL) @MaxLength(32) maxStockLevel?: string | null;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
}


