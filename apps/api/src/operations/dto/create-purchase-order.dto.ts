import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreatePurchaseOrderDto {
  @IsUUID()
  supplierId!: string;

  @IsString() @MinLength(1) @MaxLength(100)
  poNumber!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string | null;
}
