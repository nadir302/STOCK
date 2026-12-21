import { IsUUID } from 'class-validator';

export class PurchaseOrderIdDto {
  @IsUUID()
  purchaseOrderId!: string;
}
