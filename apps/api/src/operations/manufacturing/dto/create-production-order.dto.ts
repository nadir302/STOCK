import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
export class CreateProductionOrderDto {
  @IsString() @MaxLength(100) orderNumber!: string;
  @IsUUID() bomId!: string;
  @IsUUID() destinationWarehouseId!: string;
  @IsUUID() destinationLocationId!: string;
  @IsOptional() @IsUUID() outputLotId?: string | null;
  @IsOptional() @IsIn(['ON_HAND','QUARANTINED']) destinationState?: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
}
