import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;
export class AddBomLineDto {
  @IsUUID() bomId!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) lineNo?: number;
  @IsUUID() componentProductId!: string;
  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32) quantity!: string;
}
