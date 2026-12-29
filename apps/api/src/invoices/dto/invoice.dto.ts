import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ListSupplierInvoicesQueryDto {
  @IsOptional()
  @IsIn(['DRAFT', 'EXTRACTION_PENDING', 'NEEDS_REVIEW', 'VALIDATED', 'REJECTED'])
  status?: string;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsIn(['INFO', 'WARNING', 'BLOCKER'])
  severity?: string;

  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsUUID()
  cursor?: string;
}

const DECIMAL_18_6 = /^\d{1,12}(\.\d{1,6})?$/;
const DECIMAL_9_4 = /^\d{1,5}(\.\d{1,4})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;

export class UploadSupplierInvoiceDto {
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsUUID()
  purchaseOrderId?: string;
}

export class ExtractSupplierInvoiceDto {
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class InvoiceLineCorrectionDto {
  @IsInt()
  @Min(1)
  @Max(1000)
  lineNo!: number;

  @IsOptional()
  @IsUUID()
  productId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  extractedProductReference?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsString()
  @Matches(DECIMAL_18_6)
  quantity!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  unitText?: string | null;

  @IsOptional()
  @IsUUID()
  baseUnitId?: string | null;

  @IsString()
  @Matches(DECIMAL_18_6)
  unitPrice!: string;

  @IsOptional()
  @IsString()
  @Matches(DECIMAL_18_6)
  discountAmount?: string;

  @IsOptional()
  @IsString()
  @Matches(DECIMAL_9_4)
  taxRate?: string | null;

  @IsOptional()
  @IsString()
  @Matches(DECIMAL_18_6)
  taxAmount?: string | null;

  @IsString()
  @Matches(DECIMAL_18_6)
  lineTotal!: string;
}

export class UpdateSupplierInvoiceDto {
  @IsOptional()
  @IsUUID()
  supplierId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  supplierName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  invoiceNumber?: string | null;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  invoiceDate?: string | null;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  dueDate?: string | null;

  @IsOptional()
  @IsString()
  @Matches(CURRENCY)
  currencyCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  poReference?: string | null;

  @IsOptional()
  @IsString()
  @Matches(DECIMAL_18_6)
  subtotal?: string | null;

  @IsOptional()
  @IsString()
  @Matches(DECIMAL_18_6)
  taxTotal?: string | null;

  @IsOptional()
  @IsString()
  @Matches(DECIMAL_18_6)
  total?: string | null;

  @IsOptional()
  @IsUUID()
  purchaseOrderId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineCorrectionDto)
  lines?: InvoiceLineCorrectionDto[];
}

export class MatchSupplierInvoiceDto {
  @IsOptional()
  @IsUUID()
  purchaseOrderId?: string | null;

  @IsOptional()
  @IsBoolean()
  auto?: boolean;
}

export class ValidateSupplierInvoiceDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsNotEmpty()
  overrideReason?: string;
}

export class RejectSupplierInvoiceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}
