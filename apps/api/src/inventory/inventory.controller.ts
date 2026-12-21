import {
  Body,
  Controller,
  Get,
  Param,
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
import { InventoryService } from './inventory.service.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { ListBalancesQuery, ListMovementsQuery, ListReservationsQuery } from './dto/list-queries.dto.js';
import { PostMovementDto } from './dto/post-movement.dto.js';
import { CreateReservationDto } from './dto/create-reservation.dto.js';
import { ConsumeReservationDto } from './dto/consume-reservation.dto.js';
import { ReleaseReservationDto } from './dto/release-reservation.dto.js';
import { ReverseMovementDto, ReverseTransferGroupDto } from './dto/reverse-movement.dto.js';

@Controller('inventory')
@UseGuards(AuthGuard, PermissionsGuard)
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('balances')
  @Permissions('inventory.read')
  async balances(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query?: ListBalancesQuery,
  ) {
    return this.inventory.listBalances(requireUser(user), query ?? {});
  }

  @Get('movements')
  @Permissions('inventory.read')
  async movements(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query?: ListMovementsQuery,
  ) {
    return this.inventory.listMovements(requireUser(user), query ?? {});
  }

  @Get('reservations')
  @Permissions('inventory.read')
  async reservations(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query?: ListReservationsQuery,
  ) {
    return this.inventory.listReservations(requireUser(user), query ?? {});
  }

  @Get('lots/:lotId/genealogy')
  @Permissions('inventory.read')
  lotGenealogy(@CurrentUser() user: RequestUser | undefined, @Param('lotId') lotId: string) {
    return this.inventory.lotGenealogy(requireUser(user), lotId);
  }

  @Get('serials/:serialId/genealogy')
  @Permissions('inventory.read')
  serialGenealogy(@CurrentUser() user: RequestUser | undefined, @Param('serialId') serialId: string) {
    return this.inventory.serialGenealogy(requireUser(user), serialId);
  }

  @Get('traceability/:documentType/:documentId')
  @Permissions('inventory.read')
  documentTraceability(
    @CurrentUser() user: RequestUser | undefined,
    @Param('documentType') documentType: string,
    @Param('documentId') documentId: string,
  ) {
    return this.inventory.documentTraceability(requireUser(user), documentType, documentId);
  }

  @Post('movements/post')
  @Permissions('inventory.create_movement')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  postMovement(@CurrentUser() user: RequestUser | undefined, @Body() body: PostMovementDto, @IdempotencyKey() idemKey: string) {
    return this.inventory.postMovement(requireUser(user), body, idemKey);
  }

  @Post('reservations')
  @Permissions('inventory.manage_reservations')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createReservation(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateReservationDto, @IdempotencyKey() idemKey: string) {
    return this.inventory.createReservation(requireUser(user), body, idemKey);
  }

  @Post('reservations/consume')
  @Permissions('inventory.manage_reservations')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  consumeReservation(@CurrentUser() user: RequestUser | undefined, @Body() body: ConsumeReservationDto, @IdempotencyKey() idemKey: string) {
    return this.inventory.consumeReservation(requireUser(user), body, idemKey);
  }

  @Post('reservations/release')
  @Permissions('inventory.manage_reservations')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  releaseReservation(@CurrentUser() user: RequestUser | undefined, @Body() body: ReleaseReservationDto, @IdempotencyKey() idemKey: string) {
    return this.inventory.releaseReservation(requireUser(user), body, idemKey);
  }

  @Post('movements/reverse')
  @Permissions('inventory.create_movement')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  reverseMovement(@CurrentUser() user: RequestUser | undefined, @Body() body: ReverseMovementDto, @IdempotencyKey() idemKey: string) {
    return this.inventory.reverseMovement(requireUser(user), body, idemKey);
  }

  @Post('transfer-groups/reverse')
  @Permissions('inventory.create_movement')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  reverseTransferGroup(@CurrentUser() user: RequestUser | undefined, @Body() body: ReverseTransferGroupDto, @IdempotencyKey() idemKey: string) {
    return this.inventory.reverseTransferGroup(requireUser(user), body, idemKey);
  }

  @Post('reservations/expire')
  @Permissions('inventory.manage_reservations')
  expireReservations(@CurrentUser() user: RequestUser | undefined, @IdempotencyKey() idemKey: string) {
    return this.inventory.expireReservations(requireUser(user), idemKey);
  }

  @Get('reconciliation')
  @Permissions('inventory.read')
  reconcile(@CurrentUser() user: RequestUser | undefined) {
    return this.inventory.reconcile(requireUser(user));
  }
}

