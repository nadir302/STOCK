import { IsUUID } from 'class-validator';

export class ReverseMovementDto {
  @IsUUID()
  movementId!: string;
}

export class ReverseTransferGroupDto {
  @IsUUID()
  transferGroupId!: string;
}
