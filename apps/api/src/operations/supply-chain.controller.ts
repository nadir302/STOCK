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
import { SupplyChainService } from './supply-chain.service.js';
import { IdempotencyKey } from '../common/idempotency.js';
import { ListSupplyChainQuery } from './dto/list-supply-chain.query.js';
import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { CreatePurchaseOrderDto } from './dto/create-purchase-order.dto.js';
import { PurchaseOrderIdDto } from './dto/purchase-order-id.dto.js';
import { AddPurchaseOrderLineDto } from './dto/add-purchase-order-line.dto.js';

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class SupplyChainController {
  constructor(private readonly svc: SupplyChainService) {}

  @Get('suppliers') @Permissions('purchasing.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listSuppliers(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listSuppliers(requireUser(u), query ?? {}); }
  @Post('suppliers') @Permissions('purchasing.manage_supplier') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) createSupplier(@CurrentUser() u: RequestUser | undefined, @Body() body: CreateSupplierDto, @IdempotencyKey() idemKey: string) { return this.svc.createSupplier(requireUser(u), body, idemKey); }
  @Get('purchase-orders') @Permissions('purchasing.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listPurchaseOrders(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listPurchaseOrders(requireUser(u), query ?? {}); }
  @Post('purchase-orders') @Permissions('purchasing.create_po') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) createPurchaseOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: CreatePurchaseOrderDto, @IdempotencyKey() idemKey: string) { return this.svc.createPurchaseOrder(requireUser(u), body, idemKey); }
  @Post('purchase-orders/submit') @Permissions('purchasing.create_po') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) submitPurchaseOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: PurchaseOrderIdDto, @IdempotencyKey() idemKey: string) { return this.svc.submitPurchaseOrder(requireUser(u), body, idemKey); }
  @Post('purchase-orders/approve') @Permissions('purchasing.approve_po') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) approvePurchaseOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: PurchaseOrderIdDto, @IdempotencyKey() idemKey: string) { return this.svc.approvePurchaseOrder(requireUser(u), body, idemKey); }
  @Post('purchase-orders/lines') @Permissions('purchasing.create_po') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) addPurchaseOrderLine(@CurrentUser() u: RequestUser | undefined, @Body() body: AddPurchaseOrderLineDto, @IdempotencyKey() idemKey: string) { return this.svc.addPurchaseOrderLine(requireUser(u), body, idemKey); }
  @Get('goods-receipts') @Permissions('purchasing.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listGoodsReceipts(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listGoodsReceipts(requireUser(u), query ?? {}); }
  @Post('goods-receipts') @Permissions('purchasing.receive_po') createGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createGoodsReceipt(requireUser(u), body, idemKey); }
  @Post('goods-receipts/lines') @Permissions('purchasing.receive_po') recordGoodsReceiptLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordGoodsReceiptLine(requireUser(u), body, idemKey); }
  @Post('goods-receipts/submit') @Permissions('purchasing.receive_po') submitGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitGoodsReceipt(requireUser(u), body, idemKey); }
  @Post('goods-receipts/post') @Permissions('purchasing.receive_po') postGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postGoodsReceipt(requireUser(u), body, idemKey); }
  @Post('goods-receipts/reverse') @Permissions('purchasing.receive_po') reverseGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseGoodsReceipt(requireUser(u), body, idemKey); }

  @Get('customers') @Permissions('sales.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listCustomers(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listCustomers(requireUser(u), query ?? {}); }
  @Post('customers') @Permissions('sales.manage_customer') createCustomer(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createCustomer(requireUser(u), body, idemKey); }
  @Get('sales-orders') @Permissions('sales.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listSalesOrders(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listSalesOrders(requireUser(u), query ?? {}); }
  @Post('sales-orders') @Permissions('sales.create_order') createSalesOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSalesOrder(requireUser(u), body, idemKey); }
  @Post('sales-orders/submit') @Permissions('sales.create_order') submitSalesOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitSalesOrder(requireUser(u), body, idemKey); }
  @Post('sales-orders/approve') @Permissions('sales.approve_order') approveSalesOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.approveSalesOrder(requireUser(u), body, idemKey); }
  @Get('sales-shipments') @Permissions('sales.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listSalesShipments(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listSalesShipments(requireUser(u), query ?? {}); }
  @Post('sales-shipments') @Permissions('sales.ship') createSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSalesShipment(requireUser(u), body, idemKey); }
  @Post('sales-shipments/lines') @Permissions('sales.ship') recordShipmentLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordShipmentLine(requireUser(u), body, idemKey); }
  @Post('sales-shipments/submit') @Permissions('sales.ship') submitSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitSalesShipment(requireUser(u), body, idemKey); }
  @Post('sales-shipments/post') @Permissions('sales.ship') postSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postSalesShipment(requireUser(u), body, idemKey); }
  @Post('sales-shipments/reverse') @Permissions('sales.ship') reverseSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseSalesShipment(requireUser(u), body, idemKey); }

  @Get('customer-returns') @Permissions('returns.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listCustomerReturns(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listCustomerReturns(requireUser(u), query ?? {}); }
  @Post('customer-returns') @Permissions('returns.manage_customer_return') createCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createCustomerReturn(requireUser(u), body, idemKey); }
  @Post('customer-returns/lines') @Permissions('returns.manage_customer_return') recordCustomerReturnLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordCustomerReturnLine(requireUser(u), body, idemKey); }
  @Post('customer-returns/submit') @Permissions('returns.manage_customer_return') submitCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitCustomerReturn(requireUser(u), body, idemKey); }
  @Post('customer-returns/post') @Permissions('returns.manage_customer_return') postCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postCustomerReturn(requireUser(u), body, idemKey); }
  @Post('customer-returns/reverse') @Permissions('returns.manage_customer_return') reverseCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseCustomerReturn(requireUser(u), body, idemKey); }
  @Get('supplier-returns') @Permissions('returns.read') @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) async listSupplierReturns(@CurrentUser() u?: RequestUser, @Query() query?: ListSupplyChainQuery) { return this.svc.listSupplierReturns(requireUser(u), query ?? {}); }
  @Post('supplier-returns') @Permissions('returns.manage_supplier_return') createSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSupplierReturn(requireUser(u), body, idemKey); }
  @Post('supplier-returns/lines') @Permissions('returns.manage_supplier_return') recordSupplierReturnLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordSupplierReturnLine(requireUser(u), body, idemKey); }
  @Post('supplier-returns/submit') @Permissions('returns.manage_supplier_return') submitSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitSupplierReturn(requireUser(u), body, idemKey); }
  @Post('supplier-returns/post') @Permissions('returns.manage_supplier_return') postSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postSupplierReturn(requireUser(u), body, idemKey); }
  @Post('supplier-returns/reverse') @Permissions('returns.manage_supplier_return') reverseSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseSupplierReturn(requireUser(u), body, idemKey); }
}
