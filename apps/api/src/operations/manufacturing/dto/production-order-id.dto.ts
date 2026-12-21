import { IsUUID } from 'class-validator';
export class ProductionOrderIdDto {
  @IsUUID() orderId!: string;
}
