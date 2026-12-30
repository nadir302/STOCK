import { Body, Controller, Get, Param, Post, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { WarehousesService } from './warehouses.service.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { CreateWarehouseDto } from './dto/create-warehouse.dto.js';
import { CreateLocationDto } from './dto/create-location.dto.js';
import { CreateZoneDto, UpdateLocationDto, UpdateWarehouseDto, UpdateZoneDto } from './dto/update-warehouse.dto.js';

class ListWarehouseQueryDto { cursor?: string; limit?: string; q?: string; status?: string; }
class ListLocationQueryDto { warehouseId?: string; cursor?: string; limit?: string; q?: string; status?: string; }
class ListZoneQueryDto { warehouseId?: string; cursor?: string; limit?: string; q?: string; }

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Get('warehouses')
  @Permissions('warehouses.read')
  listWarehouses(@CurrentUser() user: RequestUser | undefined, @Query() query: ListWarehouseQueryDto) {
    return this.warehouses.listWarehouses(requireUser(user), query);
  }

  @Post('warehouses')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createWarehouse(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateWarehouseDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.createWarehouse(requireUser(user), body, idemKey);
  }

  @Get('warehouses/:id')
  @Permissions('warehouses.read')
  getWarehouse(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.warehouses.getWarehouse(requireUser(user), id);
  }

  @Post('warehouses/:id/update')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateWarehouse(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateWarehouseDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.updateWarehouse(requireUser(user), id, body, idemKey);
  }

  @Post('warehouses/:id/archive')
  @Permissions('warehouses.manage')
  archiveWarehouse(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idemKey: string) {
    return this.warehouses.archiveWarehouse(requireUser(user), id, idemKey);
  }

  @Get('warehouse-zones')
  @Permissions('warehouses.read')
  listZones(@CurrentUser() user: RequestUser | undefined, @Query() query: ListZoneQueryDto) {
    return this.warehouses.listZones(requireUser(user), query.warehouseId, query);
  }

  @Post('warehouse-zones')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createZone(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateZoneDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.createZone(requireUser(user), body, idemKey);
  }

  @Post('warehouse-zones/:id/update')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateZone(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateZoneDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.updateZone(requireUser(user), id, body, idemKey);
  }

  @Get('locations')
  @Permissions('warehouses.read')
  listLocations(@CurrentUser() user: RequestUser | undefined, @Query() query: ListLocationQueryDto) {
    return this.warehouses.listLocations(requireUser(user), query.warehouseId, query);
  }

  @Post('locations')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createLocation(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateLocationDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.createLocation(requireUser(user), body, idemKey);
  }

  @Post('locations/:id/update')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateLocation(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateLocationDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.updateLocation(requireUser(user), id, body, idemKey);
  }

  @Post('locations/:id/archive')
  @Permissions('warehouses.manage')
  archiveLocation(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idemKey: string) {
    return this.warehouses.archiveLocation(requireUser(user), id, idemKey);
  }
}
