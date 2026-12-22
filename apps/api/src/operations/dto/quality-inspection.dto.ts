import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'inspectionDispositionConsistent', async: false })
class InspectionDispositionConsistentConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const status = (args.object as { status?: unknown }).status;
    if (status === 'FAILED') {
      return value === 'SCRAP' || value === 'RETURN_TO_SUPPLIER';
    }
    return value === undefined;
  }

  defaultMessage(args: ValidationArguments): string {
    const status = (args.object as { status?: unknown }).status;
    if (status === 'FAILED') {
      return 'dispositionKind is required for FAILED items and must be SCRAP or RETURN_TO_SUPPLIER';
    }
    return 'dispositionKind is only allowed when status is FAILED';
  }
}

export class CreateQualityInspectionDto {
  @IsUUID()
  goodsReceiptId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class RecordInspectionItemDto {
  @IsUUID()
  inspectionItemId!: string;

  @IsString()
  @IsIn(['PASSED', 'FAILED', 'QUARANTINED'])
  status!: 'PASSED' | 'FAILED' | 'QUARANTINED';

  @Validate(InspectionDispositionConsistentConstraint)
  dispositionKind?: 'SCRAP' | 'RETURN_TO_SUPPLIER';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class ApproveQualityInspectionDto {
  @IsUUID()
  qualityInspectionId!: string;
}
