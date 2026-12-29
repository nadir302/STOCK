import { IsOptional, IsString, IsUUID } from 'class-validator';

export class RagReindexDto {
  @IsOptional()
  @IsUUID()
  invoiceId?: string;
}
