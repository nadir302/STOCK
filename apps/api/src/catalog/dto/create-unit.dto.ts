import { IsString, IsUUID, IsOptional, Length } from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateUnitDto {
  @IsString()
  @Length(1, 50)
  code: string;

  @IsString()
  @Length(1, 200)
  name: string;
}

export class ListUnitsQuery {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  limit?: number;
}
