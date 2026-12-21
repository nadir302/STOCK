import { Body, Controller, Get, Param, Post, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { CatalogService } from './catalog.service.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { CreateUnitDto } from './dto/create-unit.dto.js';
import { CreateCategoryDto } from './dto/create-category.dto.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateCategoryDto, UpdateProductDto, UpdateUnitDto } from './dto/update-catalog.dto.js';

class ListCatalogQueryDto {
  cursor?: string;
  limit?: string;
  q?: string;
  status?: string;
}

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('units')
  @Permissions('products.read')
  listUnits(@CurrentUser() user: RequestUser | undefined, @Query() query: ListCatalogQueryDto) {
    return this.catalog.listUnits(requireUser(user), query);
  }

  @Post('units')
  @Permissions('products.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createUnit(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateUnitDto, @IdempotencyKey() idemKey: string) {
    return this.catalog.createUnit(requireUser(user), body, idemKey);
  }

  @Post('units/:id/update')
  @Permissions('products.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateUnit(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateUnitDto, @IdempotencyKey() idemKey: string) {
    return this.catalog.updateUnit(requireUser(user), id, body, idemKey);
  }

  @Get('categories')
  @Permissions('products.read')
  listCategories(@CurrentUser() user: RequestUser | undefined, @Query() query: ListCatalogQueryDto) {
    return this.catalog.listCategories(requireUser(user), query);
  }

  @Post('categories')
  @Permissions('products.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createCategory(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateCategoryDto, @IdempotencyKey() idemKey: string) {
    return this.catalog.createCategory(requireUser(user), body, idemKey);
  }

  @Post('categories/:id/update')
  @Permissions('products.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateCategory(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateCategoryDto, @IdempotencyKey() idemKey: string) {
    return this.catalog.updateCategory(requireUser(user), id, body, idemKey);
  }

  @Get('products')
  @Permissions('products.read')
  listProducts(@CurrentUser() user: RequestUser | undefined, @Query() query: ListCatalogQueryDto) {
    return this.catalog.listProducts(requireUser(user), query);
  }

  @Get('products/:id')
  @Permissions('products.read')
  getProduct(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string) {
    return this.catalog.getProduct(requireUser(user), id);
  }

  @Post('products')
  @Permissions('products.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  createProduct(@CurrentUser() user: RequestUser | undefined, @Body() body: CreateProductDto, @IdempotencyKey() idemKey: string) {
    return this.catalog.createProduct(requireUser(user), body, idemKey);
  }

  @Post('products/:id/update')
  @Permissions('products.manage')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  updateProduct(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @Body() body: UpdateProductDto, @IdempotencyKey() idemKey: string) {
    return this.catalog.updateProduct(requireUser(user), id, body, idemKey);
  }

  @Post('products/:id/archive')
  @Permissions('products.manage')
  archiveProduct(@CurrentUser() user: RequestUser | undefined, @Param('id') id: string, @IdempotencyKey() idemKey: string) {
    return this.catalog.archiveProduct(requireUser(user), id, idemKey);
  }
}
