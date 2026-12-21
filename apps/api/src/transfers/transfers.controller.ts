import { Body, Controller, Get, Param, Post, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { TransfersService } from './transfers.service.js';
import { AddTransferOrderLineDto, CancelTransferOrderDto, CreateTransferOrderDto, ListTransferOrdersQueryDto, ReceiveTransferOrderLineDto } from './dto/transfer-order.dto.js';

@Controller('transfer-orders')
@UseGuards(AuthGuard, PermissionsGuard)
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Get()
  @Permissions('inventory.read')
  list(@CurrentUser() user: RequestUser | undefined, @Query() q: ListTransferOrdersQueryDto) {
    return this.transfers.list(requireUser(user), q as any);
  }

  @Get(':id')
  @Permissions('inventory.read')
  get(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.transfers.getById(requireUser(user), id);
  }

  @Post()
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Permissions('inventory.create_movement')
  create(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateTransferOrderDto, @IdempotencyKey() idem: string) {
    return this.transfers.create(requireUser(user), body, idem);
  }

  @Post(':id/lines')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Permissions('inventory.create_movement')
  addLine(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: AddTransferOrderLineDto, @IdempotencyKey() idem: string) {
    return this.transfers.addLine(requireUser(user), id, body, idem);
  }

  @Post(':id/approve')
  @Permissions('inventory.create_movement')
  approve(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idem: string) {
    return this.transfers.approve(requireUser(user), id, idem);
  }

  @Post(':id/dispatch')
  @Permissions('inventory.create_movement')
  dispatch(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idem: string) {
    return this.transfers.dispatch(requireUser(user), id, idem);
  }

  @Post(':id/receive')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Permissions('inventory.create_movement')
  receive(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: ReceiveTransferOrderLineDto, @IdempotencyKey() idem: string) {
    return this.transfers.receive(requireUser(user), id, body, idem);
  }

  @Post(':id/cancel')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Permissions('inventory.create_movement')
  cancel(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: CancelTransferOrderDto, @IdempotencyKey() idem: string) {
    return this.transfers.cancel(requireUser(user), id, body, idem);
  }
}
