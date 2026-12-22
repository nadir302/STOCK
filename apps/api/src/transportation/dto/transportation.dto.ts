import { IsEmail, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const FLEET_STATUSES = ['ACTIVE', 'INACTIVE'] as const;

function trim(v: unknown): unknown {
  return typeof v === 'string' ? v.trim() : v;
}

export class ListFleetQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsIn(FLEET_STATUSES)
  status?: 'ACTIVE' | 'INACTIVE';
}

export class CreateVehicleDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  code!: string;

  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trim(value)))
  @IsString()
  @MaxLength(100)
  plateNumber?: string | null;

  @IsOptional()
  @IsIn(FLEET_STATUSES)
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class UpdateVehicleDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  code!: string;

  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trim(value)))
  @IsString()
  @MaxLength(100)
  plateNumber?: string | null;

  @IsOptional()
  @IsIn(FLEET_STATUSES)
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class CreateDriverDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  code!: string;

  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullName!: string;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trim(value)))
  @IsString()
  @MaxLength(100)
  phone?: string | null;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trim(value)))
  @IsEmail()
  @MaxLength(320)
  email?: string | null;

  @IsOptional()
  @IsIn(FLEET_STATUSES)
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class UpdateDriverDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  code!: string;

  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullName!: string;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trim(value)))
  @IsString()
  @MaxLength(100)
  phone?: string | null;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trim(value)))
  @IsEmail()
  @MaxLength(320)
  email?: string | null;

  @IsOptional()
  @IsIn(FLEET_STATUSES)
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class ListShipmentsQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsIn(['DRAFT', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION', 'CANCELLED'])
  status?: 'DRAFT' | 'IN_TRANSIT' | 'DELIVERED' | 'EXCEPTION' | 'CANCELLED';
}

export class CreateDeliveryShipmentDto {
  @IsUUID()
  salesShipmentId!: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string | null;

  @IsOptional()
  @IsUUID()
  driverId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class DispatchDeliveryShipmentDto {
  @IsOptional()
  @IsUUID()
  vehicleId?: string | null;

  @IsOptional()
  @IsUUID()
  driverId?: string | null;
}

export class ReportDeliveryExceptionDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class ResolveDeliveryExceptionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resolutionNote?: string | null;
}

export class ConfirmDeliveryDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName!: string;

  @IsString()
  @MinLength(1)
  deliveredAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  proofReference?: string | null;
}

export class CancelDeliveryShipmentDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string | null;
}
