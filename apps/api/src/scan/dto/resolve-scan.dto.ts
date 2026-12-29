import { Type } from 'class-transformer';
import { IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from 'class-validator';

export class ScanPayloadDto {
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  payload!: string;
}

export class ScanManualDto {
  @IsIn(['product', 'lot', 'serial', 'warehouse', 'location'])
  entityType!: 'product' | 'lot' | 'serial' | 'warehouse' | 'location';

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  code!: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

export class ResolveScanDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  payload?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ScanManualDto)
  manual?: ScanManualDto;
}
