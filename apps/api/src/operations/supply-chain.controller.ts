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
import { SupplyChainService } from './supply-chain.service.js';
import { IdempotencyKey } from '../common/idempotency.js';

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class SupplyChainController {
  constructor(private readonly svc: SupplyChainService) {}

  @Get('suppliers') @Permissions('purchasing.read') async listSuppliers(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listSuppliers(requireUser(u), query ?? {}); return result.items; }
  @Post('suppliers') @Permissions('purchasing.manage_supplier') createSupplier(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSupplier(requireUser(u), body, idemKey); }
  @Get('purchase-orders') @Permissions('purchasing.read') async listPurchaseOrders(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listPurchaseOrders(requireUser(u), query ?? {}); return result.items; }
  @Post('purchase-orders') @Permissions('purchasing.create_po') createPurchaseOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createPurchaseOrder(requireUser(u), body, idemKey); }
  @Post('purchase-orders/submit') @Permissions('purchasing.create_po') submitPurchaseOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitPurchaseOrder(requireUser(u), body, idemKey); }
  @Post('purchase-orders/approve') @Permissions('purchasing.approve_po') approvePurchaseOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.approvePurchaseOrder(requireUser(u), body, idemKey); }
  @Post('purchase-orders/lines') @Permissions('purchasing.create_po') addPurchaseOrderLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.addPurchaseOrderLine(requireUser(u), body, idemKey); }
  @Get('goods-receipts') @Permissions('purchasing.read') async listGoodsReceipts(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listGoodsReceipts(requireUser(u), query ?? {}); return result.items; }
  @Post('goods-receipts') @Permissions('purchasing.receive_po') createGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createGoodsReceipt(requireUser(u), body, idemKey); }
  @Post('goods-receipts/lines') @Permissions('purchasing.receive_po') recordGoodsReceiptLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordGoodsReceiptLine(requireUser(u), body, idemKey); }
  @Post('goods-receipts/submit') @Permissions('purchasing.receive_po') submitGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitGoodsReceipt(requireUser(u), body, idemKey); }
  @Post('goods-receipts/post') @Permissions('purchasing.receive_po') postGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postGoodsReceipt(requireUser(u), body, idemKey); }
  @Post('goods-receipts/reverse') @Permissions('purchasing.receive_po') reverseGoodsReceipt(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseGoodsReceipt(requireUser(u), body, idemKey); }

  @Get('customers') @Permissions('sales.read') async listCustomers(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listCustomers(requireUser(u), query ?? {}); return result.items; }
  @Post('customers') @Permissions('sales.manage_customer') createCustomer(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createCustomer(requireUser(u), body, idemKey); }
  @Get('sales-orders') @Permissions('sales.read') async listSalesOrders(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listSalesOrders(requireUser(u), query ?? {}); return result.items; }
  @Post('sales-orders') @Permissions('sales.create_order') createSalesOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSalesOrder(requireUser(u), body, idemKey); }
  @Post('sales-orders/submit') @Permissions('sales.create_order') submitSalesOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitSalesOrder(requireUser(u), body, idemKey); }
  @Post('sales-orders/approve') @Permissions('sales.approve_order') approveSalesOrder(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.approveSalesOrder(requireUser(u), body, idemKey); }
  @Get('sales-shipments') @Permissions('sales.read') async listSalesShipments(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listSalesShipments(requireUser(u), query ?? {}); return result.items; }
  @Post('sales-shipments') @Permissions('sales.ship') createSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSalesShipment(requireUser(u), body, idemKey); }
  @Post('sales-shipments/lines') @Permissions('sales.ship') recordShipmentLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordShipmentLine(requireUser(u), body, idemKey); }
  @Post('sales-shipments/submit') @Permissions('sales.ship') submitSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitSalesShipment(requireUser(u), body, idemKey); }
  @Post('sales-shipments/post') @Permissions('sales.ship') postSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postSalesShipment(requireUser(u), body, idemKey); }
  @Post('sales-shipments/reverse') @Permissions('sales.ship') reverseSalesShipment(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseSalesShipment(requireUser(u), body, idemKey); }

  @Get('customer-returns') @Permissions('returns.read') async listCustomerReturns(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listCustomerReturns(requireUser(u), query ?? {}); return result.items; }
  @Post('customer-returns') @Permissions('returns.manage_customer_return') createCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createCustomerReturn(requireUser(u), body, idemKey); }
  @Post('customer-returns/lines') @Permissions('returns.manage_customer_return') recordCustomerReturnLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordCustomerReturnLine(requireUser(u), body, idemKey); }
  @Post('customer-returns/submit') @Permissions('returns.manage_customer_return') submitCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitCustomerReturn(requireUser(u), body, idemKey); }
  @Post('customer-returns/post') @Permissions('returns.manage_customer_return') postCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postCustomerReturn(requireUser(u), body, idemKey); }
  @Post('customer-returns/reverse') @Permissions('returns.manage_customer_return') reverseCustomerReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseCustomerReturn(requireUser(u), body, idemKey); }
  @Get('supplier-returns') @Permissions('returns.read') async listSupplierReturns(@CurrentUser() u?: RequestUser, @Query() query?: any) { const result = await this.svc.listSupplierReturns(requireUser(u), query ?? {}); return result.items; }
  @Post('supplier-returns') @Permissions('returns.manage_supplier_return') createSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.createSupplierReturn(requireUser(u), body, idemKey); }
  @Post('supplier-returns/lines') @Permissions('returns.manage_supplier_return') recordSupplierReturnLine(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.recordSupplierReturnLine(requireUser(u), body, idemKey); }
  @Post('supplier-returns/submit') @Permissions('returns.manage_supplier_return') submitSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.submitSupplierReturn(requireUser(u), body, idemKey); }
  @Post('supplier-returns/post') @Permissions('returns.manage_supplier_return') postSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.postSupplierReturn(requireUser(u), body, idemKey); }
  @Post('supplier-returns/reverse') @Permissions('returns.manage_supplier_return') reverseSupplierReturn(@CurrentUser() u: RequestUser | undefined, @Body() body: any, @IdempotencyKey() idemKey: string) { return this.svc.reverseSupplierReturn(requireUser(u), body, idemKey); }
}
