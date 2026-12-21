import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { ManufacturingService } from './manufacturing.service.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { ListBomsQuery, ListOrdersQuery } from './dto/list-queries.dto.js';
import { CreateBomDto } from './manufacturing/dto/create-bom.dto.js';
import { AddBomLineDto } from './manufacturing/dto/add-bom-line.dto.js';
import { ArchiveBomDto } from './manufacturing/dto/archive-bom.dto.js';
import { ActivateBomDto } from './manufacturing/dto/activate-bom.dto.js';
import { CreateProductionOrderDto } from './manufacturing/dto/create-production-order.dto.js';
import { RecordProductionComponentDto } from './manufacturing/dto/record-production-component.dto.js';
import { ProductionOrderIdDto } from './manufacturing/dto/production-order-id.dto.js';

@Controller('manufacturing')
@UseGuards(AuthGuard, PermissionsGuard)
export class ManufacturingController {
  constructor(private readonly svc: ManufacturingService) {}

  @Get('boms')
  @Permissions('manufacturing.read')
  async listBoms(
    @CurrentUser() user?: RequestUser,
    @Query() query?: ListBomsQuery,
  ) {
    return this.svc.listBoms(requireUser(user), query ?? {});
  }

  @Get('orders')
  @Permissions('manufacturing.read')
  async listOrders(
    @CurrentUser() user?: RequestUser,
    @Query() query?: ListOrdersQuery,
  ) {
    return this.svc.listOrders(requireUser(user), query ?? {});
  }

  @Post('boms')
  @Permissions('manufacturing.manage_bom')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createBom(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateBomDto, @IdempotencyKey() idemKey: string) { return this.svc.createBom(requireUser(user), body, idemKey); }

  @Post('boms/lines')
  @Permissions('manufacturing.manage_bom')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  addBomLine(@CurrentUser() user: RequestUser | undefined, @Body() body: AddBomLineDto, @IdempotencyKey() idemKey: string) { return this.svc.addBomLine(requireUser(user), body, idemKey); }

  @Post('boms/activate')
  @Permissions('manufacturing.manage_bom')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  activateBom(@CurrentUser() user: RequestUser | undefined, @Body() body: ActivateBomDto, @IdempotencyKey() idemKey: string) { return this.svc.activateBom(requireUser(user), body, idemKey); }

  @Post('boms/archive')
  @Permissions('manufacturing.manage_bom')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  archiveBom(@CurrentUser() user: RequestUser | undefined, @Body() body: ArchiveBomDto, @IdempotencyKey() idemKey: string) { return this.svc.archiveBom(requireUser(user), body, idemKey); }

  @Post('orders')
  @Permissions('manufacturing.manage_production')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createOrder(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateProductionOrderDto, @IdempotencyKey() idemKey: string) { return this.svc.createOrder(requireUser(user), body, idemKey); }

  @Post('orders/components')
  @Permissions('manufacturing.manage_production')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  recordComponent(@CurrentUser() user: RequestUser | undefined, @Body() body: RecordProductionComponentDto, @IdempotencyKey() idemKey: string) { return this.svc.recordComponent(requireUser(user), body, idemKey); }

  @Post('orders/post')
  @Permissions('manufacturing.manage_production', 'inventory.create_movement')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  postOrder(@CurrentUser() user: RequestUser | undefined, @Body() body: ProductionOrderIdDto, @IdempotencyKey() idemKey: string) { return this.svc.postOrder(requireUser(user), body, idemKey); }

  @Post('orders/reverse')
  @Permissions('manufacturing.manage_production', 'inventory.create_movement')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  reverseOrder(@CurrentUser() user: RequestUser | undefined, @Body() body: ProductionOrderIdDto, @IdempotencyKey() idemKey: string) { return this.svc.reverseOrder(requireUser(user), body, idemKey); }
}
