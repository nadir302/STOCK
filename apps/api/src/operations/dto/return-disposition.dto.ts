import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateReturnDispositionDto {
  @IsUUID()
  customerReturnLineId!: string;

  @IsString()
  @IsIn(['RESTOCK', 'SCRAP', 'RETURN_TO_SUPPLIER'])
  dispositionKind!: 'RESTOCK' | 'SCRAP' | 'RETURN_TO_SUPPLIER';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class ApproveReturnDispositionDto {
  @IsUUID()
  dispositionId!: string;
}
