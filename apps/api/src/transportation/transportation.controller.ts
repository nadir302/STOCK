import { Body, Controller, Get, Param, Post, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { TransportationService } from './transportation.service.js';
import {
  CancelDeliveryShipmentDto,
  ConfirmDeliveryDto,
  CreateDeliveryShipmentDto,
  CreateDriverDto,
  CreateVehicleDto,
  DispatchDeliveryShipmentDto,
  ListFleetQueryDto,
  ListShipmentsQueryDto,
  ReportDeliveryExceptionDto,
  ResolveDeliveryExceptionDto,
  UpdateDriverDto,
  UpdateVehicleDto,
} from './dto/transportation.dto.js';

@Controller('transportation')
@UseGuards(AuthGuard, PermissionsGuard)
export class TransportationController {
  constructor(private readonly transportation: TransportationService) {}

  @Get('vehicles')
  @Permissions('transportation.read')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  listVehicles(@CurrentUser() user: RequestUser | undefined, @Query() q: ListFleetQueryDto) {
    return this.transportation.listVehicles(requireUser(user), q);
  }

  @Post('vehicles')
  @Permissions('transportation.manage_fleet')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createVehicle(
    @CurrentUser() user: RequestUser | undefined,
    @Body() body: CreateVehicleDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.createVehicle(requireUser(user), body, idempotencyKey);
  }

  @Get('vehicles/:id')
  @Permissions('transportation.read')
  getVehicle(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.transportation.getVehicleById(requireUser(user), id);
  }

  @Post('vehicles/:id/update')
  @Permissions('transportation.manage_fleet')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateVehicle(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: UpdateVehicleDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.updateVehicle(requireUser(user), id, body, idempotencyKey);
  }

  @Get('drivers')
  @Permissions('transportation.read')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  listDrivers(@CurrentUser() user: RequestUser | undefined, @Query() q: ListFleetQueryDto) {
    return this.transportation.listDrivers(requireUser(user), q);
  }

  @Post('drivers')
  @Permissions('transportation.manage_fleet')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createDriver(
    @CurrentUser() user: RequestUser | undefined,
    @Body() body: CreateDriverDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.createDriver(requireUser(user), body, idempotencyKey);
  }

  @Get('drivers/:id')
  @Permissions('transportation.read')
  getDriver(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.transportation.getDriverById(requireUser(user), id);
  }

  @Post('drivers/:id/update')
  @Permissions('transportation.manage_fleet')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateDriver(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: UpdateDriverDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.updateDriver(requireUser(user), id, body, idempotencyKey);
  }

  @Get('shipments')
  @Permissions('transportation.read')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  listShipments(@CurrentUser() user: RequestUser | undefined, @Query() q: ListShipmentsQueryDto) {
    return this.transportation.listShipments(requireUser(user), q);
  }

  @Post('shipments')
  @Permissions('transportation.manage_shipment')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createShipment(
    @CurrentUser() user: RequestUser | undefined,
    @Body() body: CreateDeliveryShipmentDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.createShipment(requireUser(user), body, idempotencyKey);
  }

  @Get('shipments/:id')
  @Permissions('transportation.read')
  getShipment(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.transportation.getShipmentById(requireUser(user), id);
  }

  @Post('shipments/:id/dispatch')
  @Permissions('transportation.manage_shipment')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  dispatchShipment(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: DispatchDeliveryShipmentDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.dispatchShipment(requireUser(user), id, body, idempotencyKey);
  }

  @Post('shipments/:id/report-exception')
  @Permissions('transportation.manage_shipment')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  reportException(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: ReportDeliveryExceptionDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.reportException(requireUser(user), id, body, idempotencyKey);
  }

  @Post('shipments/:id/resolve-exception')
  @Permissions('transportation.manage_shipment')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  resolveException(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: ResolveDeliveryExceptionDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.resolveException(requireUser(user), id, body, idempotencyKey);
  }

  @Post('shipments/:id/confirm-delivery')
  @Permissions('transportation.confirm_delivery')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  confirmDelivery(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: ConfirmDeliveryDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.confirmDelivery(requireUser(user), id, body, idempotencyKey);
  }

  @Post('shipments/:id/cancel')
  @Permissions('transportation.manage_shipment')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  cancelShipment(
    @CurrentUser() user: RequestUser | undefined,
    @Param('id') id: string,
    @Body() body: CancelDeliveryShipmentDto,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.transportation.cancelShipment(requireUser(user), id, body, idempotencyKey);
  }
}
