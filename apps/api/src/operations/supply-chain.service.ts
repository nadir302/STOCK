import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { mapDbError } from '../common/db-error.js';
import { optionalInt, optionalString, optionalUuid, requiredDecimalString, requiredString, requiredUuid } from '../common/validate.js';
import { hashPayload } from '../common/canonical-json.js';
import { parseCursorPagination, applyCursorPagination } from '../common/pagination.js';
import type { ApproveQualityInspectionDto, CreateQualityInspectionDto, RecordInspectionItemDto } from './dto/quality-inspection.dto.js';


@Injectable()
export class SupplyChainService {
  constructor(private readonly prisma: PrismaService) {}

  // Purchasing
  async listSuppliers(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.supplier.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async listPurchaseOrders(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.purchaseOrder.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async listGoodsReceipts(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.goodsReceipt.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async createSupplier(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { code: requiredString(body?.code, 'code', 100), name: requiredString(body?.name, 'name', 200), contactName: optionalString(body?.contactName, 'contactName', 200) ?? null, contactEmail: optionalString(body?.contactEmail, 'contactEmail', 200) ?? null, contactPhone: optionalString(body?.contactPhone, 'contactPhone', 50) ?? null, taxId: optionalString(body?.taxId, 'taxId', 100) ?? null, currencyCode: optionalString(body?.currencyCode, 'currencyCode', 10) ?? null, paymentTerms: optionalString(body?.paymentTerms, 'paymentTerms', 200) ?? null };
    const ph = hashPayload({ code: payload.code, name: payload.name });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_supplier"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_supplier'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.code}::text, ${payload.name}::text, ${payload.contactName}::text, ${payload.contactEmail}::text, ${payload.contactPhone}::text, ${payload.taxId}::text, ${payload.currencyCode}::text, ${payload.paymentTerms}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async createPurchaseOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { supplierId: requiredUuid(body?.supplierId, 'supplierId'), poNumber: requiredString(body?.poNumber, 'poNumber', 100), note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload({ supplierId: payload.supplierId, poNumber: payload.poNumber, note: payload.note });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_purchase_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_purchase_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.supplierId}::uuid, ${payload.poNumber}::text, ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitPurchaseOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const poId = requiredUuid(body?.purchaseOrderId, 'purchaseOrderId');
    const ph = hashPayload({ purchaseOrderId: poId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."submit_purchase_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'submit_purchase_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${poId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async approvePurchaseOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const poId = requiredUuid(body?.purchaseOrderId, 'purchaseOrderId');
    const ph = hashPayload({ purchaseOrderId: poId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."approve_purchase_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'approve_purchase_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${poId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async rejectPurchaseOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const poId = requiredUuid(body?.purchaseOrderId, 'purchaseOrderId');
    const ph = hashPayload({ purchaseOrderId: poId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."reject_purchase_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reject_purchase_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${poId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async cancelPurchaseOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const poId = requiredUuid(body?.purchaseOrderId, 'purchaseOrderId');
    const ph = hashPayload({ purchaseOrderId: poId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."cancel_purchase_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'cancel_purchase_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${poId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async addPurchaseOrderLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { purchaseOrderId: requiredUuid(body?.purchaseOrderId, 'purchaseOrderId'), lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), productId: requiredUuid(body?.productId, 'productId'), orderedQuantity: requiredDecimalString(body?.orderedQuantity, 'orderedQuantity'), overReceiptTolerance: requiredDecimalString(body?.overReceiptTolerance ?? '0', 'overReceiptTolerance'), warehouseId: requiredUuid(body?.warehouseId, 'warehouseId'), locationId: requiredUuid(body?.locationId, 'locationId'), unitPrice: optionalString(body?.unitPrice, 'unitPrice', 50) ?? null, currencyCode: optionalString(body?.currencyCode, 'currencyCode', 10) ?? null, expectedDate: optionalString(body?.expectedDate, 'expectedDate', 64) ?? null, note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."add_purchase_order_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'add_purchase_order_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.purchaseOrderId}::uuid, ${payload.lineNo}::int, ${payload.productId}::uuid, ${payload.orderedQuantity}::numeric, ${payload.overReceiptTolerance}::numeric, ${payload.warehouseId}::uuid, ${payload.locationId}::uuid, ${payload.unitPrice}::numeric, ${payload.currencyCode}::text, ${payload.expectedDate}::date, ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async createGoodsReceipt(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { purchaseOrderId: requiredUuid(body?.purchaseOrderId, 'purchaseOrderId'), receiptNumber: requiredString(body?.receiptNumber, 'receiptNumber', 100), note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_goods_receipt"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_goods_receipt'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.purchaseOrderId}::uuid, ${payload.receiptNumber}::text, ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async recordGoodsReceiptLine(user: RequestUser, body: any, idempotencyKey: string) {
    const unitCostRaw = body?.unitCost;
    const unitCost = (unitCostRaw === undefined || unitCostRaw === null || unitCostRaw === '') ? null : requiredDecimalString(unitCostRaw, 'unitCost');
    const payload = { goodsReceiptId: requiredUuid(body?.goodsReceiptId, 'goodsReceiptId'), purchaseOrderLineId: requiredUuid(body?.purchaseOrderLineId, 'purchaseOrderLineId'), lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), receivedQuantity: requiredDecimalString(body?.receivedQuantity, 'receivedQuantity'), destinationState: optionalString(body?.destinationState, 'destinationState', 50) ?? 'ON_HAND', lotId: optionalUuid(body?.lotId, 'lotId') ?? null, note: optionalString(body?.note, 'note', 2000) ?? null, unitCost };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."record_goods_receipt_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'record_goods_receipt_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.goodsReceiptId}::uuid, ${payload.purchaseOrderLineId}::uuid, ${payload.lineNo}::int, ${payload.receivedQuantity}::numeric, ${payload.destinationState}::public."MovementState", ${payload.lotId}::uuid, ${payload.note}::text, ${payload.unitCost}::numeric) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitGoodsReceipt(user: RequestUser, body: any, idempotencyKey: string) {
    const goodsReceiptId = requiredUuid(body?.goodsReceiptId, 'goodsReceiptId');
    const ph = hashPayload({ goodsReceiptId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."submit_goods_receipt"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'submit_goods_receipt'}::text, ${idempotencyKey}::text, ${ph}::text, ${goodsReceiptId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async postGoodsReceipt(user: RequestUser, body: any, idempotencyKey: string) {
    const goodsReceiptId = requiredUuid(body?.goodsReceiptId, 'goodsReceiptId');
    const ph = hashPayload({ goodsReceiptId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."post_goods_receipt"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'post_goods_receipt'}::text, ${idempotencyKey}::text, ${ph}::text, ${goodsReceiptId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async reverseGoodsReceipt(user: RequestUser, body: any, idempotencyKey: string) {
    const goodsReceiptId = requiredUuid(body?.goodsReceiptId, 'goodsReceiptId');
    const ph = hashPayload({ goodsReceiptId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."reverse_goods_receipt"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reverse_goods_receipt'}::text, ${idempotencyKey}::text, ${ph}::text, ${goodsReceiptId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  // Sales
  async listCustomers(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.customer.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async listSalesOrders(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.salesOrder.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async listSalesShipments(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.salesShipment.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async createCustomer(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { code: requiredString(body?.code, 'code', 100), name: requiredString(body?.name, 'name', 200), contactName: optionalString(body?.contactName, 'contactName', 200) ?? null, contactEmail: optionalString(body?.contactEmail, 'contactEmail', 200) ?? null, contactPhone: optionalString(body?.contactPhone, 'contactPhone', 50) ?? null, taxId: optionalString(body?.taxId, 'taxId', 100) ?? null, currencyCode: optionalString(body?.currencyCode, 'currencyCode', 10) ?? null, paymentTerms: optionalString(body?.paymentTerms, 'paymentTerms', 200) ?? null };
    const ph = hashPayload({ code: payload.code, name: payload.name });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_customer"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_customer'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.code}::text, ${payload.name}::text, ${payload.contactName}::text, ${payload.contactEmail}::text, ${payload.contactPhone}::text, ${payload.taxId}::text, ${payload.currencyCode}::text, ${payload.paymentTerms}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async createSalesOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const customerId = requiredUuid(body?.customerId, 'customerId');
    const soNumber = requiredString(body?.soNumber, 'soNumber', 100);
    const lines = body?.lines ?? [];
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > 500) throw new BadRequestException('Invalid lines');
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const ph = hashPayload({ customerId, soNumber, lines, note });
    try {
      const r = await this.prisma.$queryRaw<Array<{id:string}>>`
        SELECT public."create_sales_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_sales_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${customerId}::uuid, ${soNumber}::text, ${JSON.stringify(lines)}::jsonb, ${note}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
  async addSalesOrderLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = {
      salesOrderId: requiredUuid(body?.salesOrderId, 'salesOrderId'),
      lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000),
      productId: requiredUuid(body?.productId, 'productId'),
      orderedQuantity: requiredDecimalString(body?.orderedQuantity, 'orderedQuantity'),
      overShipmentTolerance: requiredDecimalString(body?.overShipmentTolerance ?? '0', 'overShipmentTolerance'),
      sourceWarehouseId: requiredUuid(body?.sourceWarehouseId, 'sourceWarehouseId'),
      sourceStorageLocationId: requiredUuid(body?.sourceStorageLocationId, 'sourceStorageLocationId'),
      unitPrice: optionalString(body?.unitPrice, 'unitPrice', 50) ?? null,
      currencyCode: optionalString(body?.currencyCode, 'currencyCode', 10) ?? null,
      requestedDate: optionalString(body?.requestedDate, 'requestedDate', 64) ?? null,
      note: optionalString(body?.note, 'note', 2000) ?? null,
    };
    const ph = hashPayload(payload);
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT public."add_sales_order_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'add_sales_order_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.salesOrderId}::uuid, ${payload.lineNo}::int, ${payload.productId}::uuid, ${payload.orderedQuantity}::numeric, ${payload.overShipmentTolerance}::numeric, ${payload.sourceWarehouseId}::uuid, ${payload.sourceStorageLocationId}::uuid, ${payload.unitPrice}::numeric, ${payload.currencyCode}::text, ${payload.requestedDate}::date, ${payload.note}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
  async createSalesShipment(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { salesOrderId: requiredUuid(body?.salesOrderId, 'salesOrderId'), shipmentNumber: requiredString(body?.shipmentNumber, 'shipmentNumber', 100), note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_sales_shipment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_sales_shipment'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.salesOrderId}::uuid, ${payload.shipmentNumber}::text, ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async recordShipmentLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { shipmentId: requiredUuid(body?.shipmentId, 'shipmentId'), salesOrderLineId: requiredUuid(body?.salesOrderLineId, 'salesOrderLineId'), lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), shippedQuantity: requiredDecimalString(body?.shippedQuantity, 'shippedQuantity'), sourceState: optionalString(body?.sourceState, 'sourceState', 50) ?? 'ON_HAND', lotId: optionalUuid(body?.lotId, 'lotId') ?? null, reservationId: optionalUuid(body?.reservationId, 'reservationId') ?? null, serialIds: Array.isArray(body?.serialIds) ? body.serialIds.map((s: unknown) => requiredUuid(s, 'serialIds')) : null, note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."record_shipment_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'record_shipment_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.shipmentId}::uuid, ${payload.salesOrderLineId}::uuid, ${payload.lineNo}::int, ${payload.shippedQuantity}::numeric, ${payload.sourceState}::public."MovementState", ${payload.lotId}::uuid, ${payload.reservationId}::uuid, ${payload.serialIds}::uuid[], ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitSalesShipment(user: RequestUser, body: any, idempotencyKey: string) {
    const shipmentId = requiredUuid(body?.shipmentId ?? body?.salesShipmentId, 'shipmentId');
    const ph = hashPayload({ shipmentId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."submit_sales_shipment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'submit_sales_shipment'}::text, ${idempotencyKey}::text, ${ph}::text, ${shipmentId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitSalesOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const soId = requiredUuid(body?.salesOrderId, 'salesOrderId');
    const ph = hashPayload({ salesOrderId: soId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."submit_sales_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'submit_sales_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${soId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async approveSalesOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const soId = requiredUuid(body?.salesOrderId, 'salesOrderId');
    const ph = hashPayload({ salesOrderId: soId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."approve_sales_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'approve_sales_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${soId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async rejectSalesOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const soId = requiredUuid(body?.salesOrderId, 'salesOrderId');
    const ph = hashPayload({ salesOrderId: soId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."reject_sales_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reject_sales_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${soId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async cancelSalesOrder(user: RequestUser, body: any, idempotencyKey: string) {
    const soId = requiredUuid(body?.salesOrderId, 'salesOrderId');
    const ph = hashPayload({ salesOrderId: soId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."cancel_sales_order"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'cancel_sales_order'}::text, ${idempotencyKey}::text, ${ph}::text, ${soId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async postSalesShipment(user: RequestUser, body: any, idempotencyKey: string) {
    const salesShipmentId = requiredUuid(body?.salesShipmentId ?? body?.shipmentId, 'shipmentId');
    const ph = hashPayload({ salesShipmentId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."post_sales_shipment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'post_sales_shipment'}::text, ${idempotencyKey}::text, ${ph}::text, ${salesShipmentId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async reverseSalesShipment(user: RequestUser, body: any, idempotencyKey: string) {
    const salesShipmentId = requiredUuid(body?.salesShipmentId ?? body?.shipmentId, 'shipmentId');
    const ph = hashPayload({ salesShipmentId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."reverse_sales_shipment"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reverse_sales_shipment'}::text, ${idempotencyKey}::text, ${ph}::text, ${salesShipmentId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  // Returns
  async listCustomerReturns(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.customerReturn.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async listSupplierReturns(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.supplierReturn.findMany({
      where: { organizationId: user.organizationId },
      include: { lines: true },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }
  async createCustomerReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { salesOrderId: requiredUuid(body?.salesOrderId, 'salesOrderId'), returnNumber: requiredString(body?.returnNumber, 'returnNumber', 100), note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload({ salesOrderId: payload.salesOrderId, returnNumber: payload.returnNumber });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_customer_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_customer_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.salesOrderId}::uuid, ${payload.returnNumber}::text, ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async postCustomerReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const customerReturnId = requiredUuid(body?.customerReturnId, 'customerReturnId');
    const ph = hashPayload({ customerReturnId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."post_customer_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'post_customer_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${customerReturnId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async recordCustomerReturnLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { customerReturnId: requiredUuid(body?.customerReturnId, 'customerReturnId'), salesShipmentLineId: requiredUuid(body?.salesShipmentLineId, 'salesShipmentLineId'), lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), returnedQuantity: requiredDecimalString(body?.returnedQuantity, 'returnedQuantity'), destinationState: optionalString(body?.destinationState, 'destinationState', 50) ?? 'ON_HAND', lotId: optionalUuid(body?.lotId, 'lotId') ?? null, serialIds: Array.isArray(body?.serialIds) ? body.serialIds.map((s: unknown) => requiredUuid(s, 'serialIds')) : null, note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."record_customer_return_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'record_customer_return_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.customerReturnId}::uuid, ${payload.salesShipmentLineId}::uuid, ${payload.lineNo}::int, ${payload.returnedQuantity}::numeric, ${payload.destinationState}::public."MovementState", ${payload.lotId}::uuid, ${payload.serialIds}::uuid[], ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitCustomerReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const customerReturnId = requiredUuid(body?.customerReturnId, 'customerReturnId');
    const ph = hashPayload({ customerReturnId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."submit_customer_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'submit_customer_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${customerReturnId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async reverseCustomerReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const customerReturnId = requiredUuid(body?.customerReturnId, 'customerReturnId');
    const ph = hashPayload({ customerReturnId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."reverse_customer_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reverse_customer_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${customerReturnId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async createSupplierReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { purchaseOrderId: requiredUuid(body?.purchaseOrderId, 'purchaseOrderId'), returnNumber: requiredString(body?.returnNumber, 'returnNumber', 100), note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload({ purchaseOrderId: payload.purchaseOrderId, returnNumber: payload.returnNumber });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."create_supplier_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'create_supplier_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.purchaseOrderId}::uuid, ${payload.returnNumber}::text, ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async recordSupplierReturnLine(user: RequestUser, body: any, idempotencyKey: string) {
    const payload = { supplierReturnId: requiredUuid(body?.supplierReturnId, 'supplierReturnId'), purchaseOrderLineId: requiredUuid(body?.purchaseOrderLineId, 'purchaseOrderLineId'), goodsReceiptLineId: optionalUuid(body?.goodsReceiptLineId, 'goodsReceiptLineId') ?? null, lineNo: optionalInt(body?.lineNo, 'lineNo', 0, 1, 100000), returnedQuantity: requiredDecimalString(body?.returnedQuantity, 'returnedQuantity'), sourceState: optionalString(body?.sourceState, 'sourceState', 50) ?? 'ON_HAND', lotId: optionalUuid(body?.lotId, 'lotId') ?? null, serialIds: Array.isArray(body?.serialIds) ? body.serialIds.map((s: unknown) => requiredUuid(s, 'serialIds')) : null, note: optionalString(body?.note, 'note', 2000) ?? null };
    const ph = hashPayload(payload);
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."record_supplier_return_line"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'record_supplier_return_line'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.supplierReturnId}::uuid, ${payload.purchaseOrderLineId}::uuid, ${payload.goodsReceiptLineId}::uuid, ${payload.lineNo}::int, ${payload.returnedQuantity}::numeric, ${payload.sourceState}::public."MovementState", ${payload.lotId}::uuid, ${payload.serialIds}::uuid[], ${payload.note}::text) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async submitSupplierReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const supplierReturnId = requiredUuid(body?.supplierReturnId, 'supplierReturnId');
    const ph = hashPayload({ supplierReturnId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."submit_supplier_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'submit_supplier_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${supplierReturnId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async postSupplierReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const supplierReturnId = requiredUuid(body?.supplierReturnId, 'supplierReturnId');
    const ph = hashPayload({ supplierReturnId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."post_supplier_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'post_supplier_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${supplierReturnId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }
  async reverseSupplierReturn(user: RequestUser, body: any, idempotencyKey: string) {
    const supplierReturnId = requiredUuid(body?.supplierReturnId, 'supplierReturnId');
    const ph = hashPayload({ supplierReturnId });
    try { const r = await this.prisma.$queryRaw<Array<{id:string}>>`SELECT public."reverse_supplier_return"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'reverse_supplier_return'}::text, ${idempotencyKey}::text, ${ph}::text, ${supplierReturnId}::uuid) AS id`; return { id: r[0]?.id, idempotencyKey }; } catch (e) { mapDbError(e); }
  }

  async createReturnDisposition(user: RequestUser, body: any, idempotencyKey: string) {
    const customerReturnLineId = requiredUuid(body?.customerReturnLineId, 'customerReturnLineId');
    const dispositionKind = requiredString(body?.dispositionKind, 'dispositionKind', 50);
    const allowed = ['RESTOCK', 'SCRAP', 'RETURN_TO_SUPPLIER'];
    if (!allowed.includes(dispositionKind)) throw new BadRequestException({ error: { code: 'BAD_REQUEST', message: 'dispositionKind must be RESTOCK, SCRAP, or RETURN_TO_SUPPLIER' } });
    const note = optionalString(body?.note, 'note', 2000) ?? null;
    const ph = hashPayload({ customerReturnLineId, dispositionKind, note });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."create_customer_return_disposition"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'return_disposition.create'}::text, ${idempotencyKey}::text, ${ph}::text, ${customerReturnLineId}::uuid, ${dispositionKind}::text, ${note}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async approveReturnDisposition(user: RequestUser, body: any, idempotencyKey: string) {
    const dispositionId = requiredUuid(body?.dispositionId, 'dispositionId');
    const ph = hashPayload({ dispositionId });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."approve_customer_return_disposition"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'return_disposition.approve'}::text, ${idempotencyKey}::text, ${ph}::text, ${dispositionId}::uuid) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  // Quality inspection (Slice E)
  async listQualityInspections(user: RequestUser, query: { cursor?: string | null; limit?: number }) {
    const { cursor, limit } = parseCursorPagination(query);
    const items = await this.prisma.qualityInspection.findMany({
      where: { organizationId: user.organizationId },
      include: { items: { orderBy: { goodsReceiptLineId: 'asc' } } },
      orderBy: { id: 'desc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
    });
    return applyCursorPagination(items, limit, cursor, (item) => item.id);
  }

  async createQualityInspection(user: RequestUser, body: CreateQualityInspectionDto, idempotencyKey: string) {
    const payload = {
      goodsReceiptId: requiredUuid(body.goodsReceiptId, 'goodsReceiptId'),
      note: optionalString(body.note, 'note', 2000) ?? null,
    };
    const ph = hashPayload(payload);
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."create_quality_inspection"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'quality_inspection.create'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.goodsReceiptId}::uuid, ${payload.note}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async recordInspectionItem(user: RequestUser, body: RecordInspectionItemDto, idempotencyKey: string) {
    const inspectionItemId = requiredUuid(body.inspectionItemId, 'inspectionItemId');
    const status = requiredString(body.status, 'status', 50);
    if (status !== 'PASSED' && status !== 'FAILED' && status !== 'QUARANTINED') {
      throw new BadRequestException({
        error: { code: 'BAD_REQUEST', message: 'status must be PASSED, FAILED, or QUARANTINED' },
      });
    }
    const dispositionKind = body.dispositionKind;
    if (status === 'FAILED') {
      if (dispositionKind !== 'SCRAP' && dispositionKind !== 'RETURN_TO_SUPPLIER') {
        throw new BadRequestException({
          error: { code: 'BAD_REQUEST', message: 'FAILED item requires dispositionKind SCRAP or RETURN_TO_SUPPLIER' },
        });
      }
    } else if (dispositionKind !== undefined) {
      throw new BadRequestException({
        error: { code: 'BAD_REQUEST', message: 'dispositionKind is only allowed when status is FAILED' },
      });
    }
    const payload = {
      inspectionItemId,
      status,
      dispositionKind: status === 'FAILED' ? dispositionKind ?? null : null,
      note: optionalString(body.note, 'note', 2000) ?? null,
    };
    const ph = hashPayload(payload);
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."record_inspection_item"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'quality_inspection.record_item'}::text, ${idempotencyKey}::text, ${ph}::text, ${payload.inspectionItemId}::uuid, ${payload.status}::text, ${payload.dispositionKind}::text, ${payload.note}::text) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }

  async approveQualityInspection(user: RequestUser, body: ApproveQualityInspectionDto, idempotencyKey: string) {
    const qualityInspectionId = requiredUuid(body.qualityInspectionId, 'qualityInspectionId');
    const ph = hashPayload({ qualityInspectionId });
    try {
      const r = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT public."approve_quality_inspection"(${user.organizationId}::uuid, ${user.userId}::uuid, ${'quality_inspection.approve'}::text, ${idempotencyKey}::text, ${ph}::text, ${qualityInspectionId}::uuid) AS id`;
      return { id: r[0]?.id, idempotencyKey };
    } catch (e) { mapDbError(e); }
  }
}
