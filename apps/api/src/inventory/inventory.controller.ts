import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { InventoryService } from './inventory.service.js';
import { IdempotencyKey } from '../common/idempotency.js';

@Controller('inventory')
@UseGuards(AuthGuard, PermissionsGuard)
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('balances')
  @Permissions('inventory.read')
  balances(@CurrentUser() user: RequestUser | undefined, @Query() query: any) {
    return this.inventory.listBalances(requireUser(user), query ?? {});
  }

  @Get('movements')
  @Permissions('inventory.read')
  movements(@CurrentUser() user: RequestUser | undefined, @Query('limit') limit?: string) {
    return this.inventory.listMovements(requireUser(user), limit as any);
  }

  @Get('reservations')
  @Permissions('inventory.read')
  reservations(@CurrentUser() user: RequestUser | undefined) {
    return this.inventory.listReservations(requireUser(user));
  }

  @Post('movements/post')
  @Permissions('inventory.create_movement')
  postMovement(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.inventory.postMovement(requireUser(user), body ?? {}, idemKey);
  }

  @Post('reservations')
  @Permissions('inventory.manage_reservations')
  createReservation(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.inventory.createReservation(requireUser(user), body ?? {}, idemKey);
  }

  @Post('reservations/consume')
  @Permissions('inventory.manage_reservations')
  consumeReservation(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.inventory.consumeReservation(requireUser(user), body ?? {}, idemKey);
  }

  @Post('reservations/release')
  @Permissions('inventory.manage_reservations')
  releaseReservation(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.inventory.releaseReservation(requireUser(user), body ?? {}, idemKey);
  }

  @Get('reconciliation')
  @Permissions('inventory.read')
  reconcile(@CurrentUser() user: RequestUser | undefined) {
    return this.inventory.reconcile(requireUser(user));
  }
}
