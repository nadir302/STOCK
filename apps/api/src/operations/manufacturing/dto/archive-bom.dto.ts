import { IsUUID } from 'class-validator';
export class ArchiveBomDto {
  @IsUUID() bomId!: string;
}
