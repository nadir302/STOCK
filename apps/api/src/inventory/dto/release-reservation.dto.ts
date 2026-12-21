import { IsUUID } from 'class-validator';

export class ReleaseReservationDto {
  @IsUUID()
  reservationId!: string;
}
