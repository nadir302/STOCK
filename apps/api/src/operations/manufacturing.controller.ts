import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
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
    const result = await this.svc.listBoms(requireUser(user), query ?? {});
    return result.items;
  }

  @Get('orders')
  @Permissions('manufacturing.read')
  async listOrders(
    @CurrentUser() user?: RequestUser,
    @Query() query?: ListOrdersQuery,
  ) {
    const result = await this.svc.listOrders(requireUser(user), query ?? {});
    return result.items;
  }

  @Post('boms')
  @Permissions('manufacturing.manage_bom')
  createBom(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createBom(requireUser(user), body, idemKey); }

  @Post('boms/lines')
  @Permissions('manufacturing.manage_bom')
  addBomLine(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.addBomLine(requireUser(user), body, idemKey); }

  @Post('boms/activate')
  @Permissions('manufacturing.manage_bom')
  activateBom(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.activateBom(requireUser(user), body, idemKey); }

  @Post('orders')
  @Permissions('manufacturing.manage_production')
  createOrder(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createOrder(requireUser(user), body, idemKey); }

  @Post('orders/components')
  @Permissions('manufacturing.manage_production')
  recordComponent(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordComponent(requireUser(user), body, idemKey); }

  @Post('orders/post')
  @Permissions('manufacturing.manage_production', 'inventory.create_movement')
  postOrder(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postOrder(requireUser(user), body, idemKey); }

  @Post('orders/reverse')
  @Permissions('manufacturing.manage_production', 'inventory.create_movement')
  reverseOrder(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseOrder(requireUser(user), body, idemKey); }
}
