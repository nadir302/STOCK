import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { CatalogService } from './catalog.service.js';
import { IdempotencyKey } from '../common/idempotency.js';

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('units')
  @Permissions('products.read')
  listUnits(@CurrentUser() user?: RequestUser) {
    return this.catalog.listUnits(requireUser(user));
  }

  @Post('units')
  @Permissions('products.manage')
  createUnit(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.catalog.createUnit(requireUser(user), body, idemKey);
  }

  @Get('categories')
  @Permissions('products.read')
  listCategories(@CurrentUser() user?: RequestUser) {
    return this.catalog.listCategories(requireUser(user));
  }

  @Post('categories')
  @Permissions('products.manage')
  createCategory(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.catalog.createCategory(requireUser(user), body, idemKey);
  }

  @Get('products')
  @Permissions('products.read')
  listProducts(@CurrentUser() user?: RequestUser) {
    return this.catalog.listProducts(requireUser(user));
  }

  @Get('products/:id')
  @Permissions('products.read')
  getProduct(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.catalog.getProduct(requireUser(user), id);
  }

  @Post('products')
  @Permissions('products.manage')
  createProduct(@CurrentUser() user: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) {
    return this.catalog.createProduct(requireUser(user), body, idemKey);
  }
}
