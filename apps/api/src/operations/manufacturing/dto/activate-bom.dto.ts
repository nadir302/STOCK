import { IsUUID } from 'class-validator';
export class ActivateBomDto {
  @IsUUID() bomId!: string;
}
