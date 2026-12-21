import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
const POSITIVE_DECIMAL = /^(?!0+(?:\.0+)?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/;
export class CreateBomDto {
  @IsString() @MaxLength(100) bomNumber!: string;
  @IsUUID() productId!: string;
  @IsString() @Matches(POSITIVE_DECIMAL) @MaxLength(32) outputQuantity!: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
}
