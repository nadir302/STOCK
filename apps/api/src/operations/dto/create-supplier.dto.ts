import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateSupplierDto {
  @IsString() @MinLength(1) @MaxLength(100)
  code!: string;

  @IsString() @MinLength(1) @MaxLength(200)
  name!: string;

  @IsOptional() @IsString() @MaxLength(200)
  contactName?: string | null;

  @IsOptional() @IsString() @MaxLength(200)
  contactEmail?: string | null;

  @IsOptional() @IsString() @MaxLength(50)
  contactPhone?: string | null;

  @IsOptional() @IsString() @MaxLength(100)
  taxId?: string | null;

  @IsOptional() @IsString() @MaxLength(10)
  currencyCode?: string | null;

  @IsOptional() @IsString() @MaxLength(200)
  paymentTerms?: string | null;
}

