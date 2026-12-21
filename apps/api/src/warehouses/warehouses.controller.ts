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

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Get('warehouses')
  @Permissions('warehouses.read')
  listWarehouses(@CurrentUser() user?: RequestUser) {
    return this.warehouses.listWarehouses(requireUser(user));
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

  @Get('locations')
  @Permissions('warehouses.read')
  listLocations(@CurrentUser() user: RequestUser | undefined, @Query('warehouseId') warehouseId: string) {
    return this.warehouses.listLocations(requireUser(user), warehouseId);
  }

  @Post('locations')
  @Permissions('warehouses.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createLocation(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateLocationDto, @IdempotencyKey() idemKey: string) {
    return this.warehouses.createLocation(requireUser(user), body, idemKey);
  }
}
