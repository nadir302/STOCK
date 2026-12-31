/**
 * Phase 1B: machine-readable OpenAPI drift checks.
 * Compares docs/api/openapi.json against the NestJS controller metadata.
 * No database access required.
 */
// @ts-ignore
import { describe, expect, it } from '@jest/globals';
import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AuthController } from '../src/auth/auth.controller.js';
import { CatalogController } from '../src/catalog/catalog.controller.js';
import { HealthController } from '../src/health/health.controller.js';
import { InventoryController } from '../src/inventory/inventory.controller.js';
import { ManufacturingController } from '../src/operations/manufacturing.controller.js';
import { SupplyChainController } from '../src/operations/supply-chain.controller.js';
import { WarehousesController } from '../src/warehouses/warehouses.controller.js';
import { ReportsController } from '../src/reports/reports.controller.js';
import { ForecastsController } from '../src/forecasts/forecasts.controller.js';
import { ScanController } from '../src/scan/scan.controller.js';
import { AssistantController } from '../src/assistant/assistant.controller.js';
import { InvoiceRagController } from '../src/assistant/rag/invoice-rag.controller.js';
import { InvoicesController } from '../src/invoices/invoices.controller.js';
import { TransfersController } from '../src/transfers/transfers.controller.js';
import { AdminController } from '../src/admin/admin.controller.js';
import { InvitationAcceptController } from '../src/admin/invitation-accept.controller.js';
import { TransportationController } from '../src/transportation/transportation.controller.js';

describe('Phase 1B OpenAPI contract drift', () => {
  const specPath = path.resolve(process.cwd(), '..', '..', 'docs', 'api', 'openapi.json');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as any;

  function controllerRoutes(): string[] {
    const controllers = [
      AuthController, HealthController, CatalogController, WarehousesController,
      InventoryController, ManufacturingController, SupplyChainController,
      ReportsController, ForecastsController, ScanController, AssistantController, InvoiceRagController, InvoicesController, TransfersController, AdminController,
      InvitationAcceptController, TransportationController,
    ];
    const routes: string[] = [];
    for (const ctrl of controllers) {
      const ctor = ctrl as unknown as { prototype: Record<string, unknown> };
      const prefix = Reflect.getMetadata(PATH_METADATA, ctrl) ?? '';
      const proto = ctor.prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const handler = proto[name];
        if (typeof handler !== 'function') continue;
        const methodPath = Reflect.getMetadata(PATH_METADATA, handler);
        const methodCode = Reflect.getMetadata(METHOD_METADATA, handler);
        if (methodPath === undefined || methodCode === undefined) continue;
        const segments = ['api/v1', String(prefix), String(methodPath)]
          .flatMap((part) => part.split('/'))
          .filter(Boolean);
        const fullPath = `/${segments.join('/')}`;
        const method = String(RequestMethod[methodCode as number]).toUpperCase();
        routes.push(`${method} ${fullPath}`);
      }
    }
    return routes.sort();
  }

  function specOperations(): string[] {
    const ops: string[] = [];
    for (const [p, item] of Object.entries(spec.paths as Record<string, any>)) {
      for (const method of Object.keys(item)) {
        if (['parameters', 'summary', 'description'].includes(method)) continue;
        ops.push(`${method.toUpperCase()} ${p}`);
      }
    }
    return ops.sort();
  }

  function collectRefs(node: unknown, refs: string[] = []): string[] {
    if (!node || typeof node !== 'object') return refs;
    if (Array.isArray(node)) {
      for (const v of node) collectRefs(v, refs);
      return refs;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === '$ref' && typeof v === 'string') refs.push(v);
      else collectRefs(v, refs);
    }
    return refs;
  }

  it('covers exactly the registered controller routes (no missing/extra operations)', () => {
    expect(spec.openapi).toBe('3.0.3');
    const actual = controllerRoutes();
    expect(actual.length).toBeGreaterThan(60);
    expect(specOperations()).toEqual(actual);
  });

  it('all $ref targets resolve and referenced schemas have properties', () => {
    for (const ref of collectRefs(spec)) {
      expect(ref.startsWith('#/components/schemas/')).toBe(true);
      const name = ref.split('/').pop() as string;
      expect(spec.components.schemas[name]).toBeDefined();
    }
    for (const [p, item] of Object.entries(spec.paths as Record<string, any>)) {
      for (const [method, op] of Object.entries(item) as Array<[string, any]>) {
        if (!op.requestBody) continue;
        const bodySchema = op.requestBody.content['application/json'].schema;
        if (bodySchema.$ref) {
          const schema = spec.components.schemas[bodySchema.$ref.split('/').pop() as string];
          expect(schema).toBeDefined();
          expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThan(0);
        } else {
          // inline schema is allowed; must still be a typed object
          expect(bodySchema.type).toBe('object');
        }
        // every POST route is expected to have a typed request body
        expect(method).toBe('post');
        expect(p).toBeTruthy();
      }
    }
  });

  it('encodes key DTO constraints, idempotency headers and auth', () => {
    const s = spec.components.schemas;
    expect(s.CreateSalesOrderDto.required).toEqual(expect.arrayContaining(['customerId', 'soNumber', 'lines']));
    expect(s.SalesOrderLineDto.required).toEqual(expect.arrayContaining(['productId', 'orderedQuantity', 'sourceWarehouseId', 'sourceStorageLocationId']));
    expect(s.RecordGoodsReceiptLineDto.properties.destinationState).toMatchObject({ type: 'string', enum: ['ON_HAND', 'QUARANTINED'] });
    expect(s.ListSupplyChainQuery.properties.limit).toMatchObject({ type: 'integer', minimum: 1, maximum: 200 });
    expect(s.RecordShipmentLineDto.properties.serialIds).toMatchObject({ type: 'array' });
    expect(s.CreateSupplierDto.additionalProperties).toBe(false);
    expect(s.CreateQualityInspectionDto.required).toEqual(expect.arrayContaining(['goodsReceiptId']));
    expect(s.RecordInspectionItemDto.required).toEqual(expect.arrayContaining(['inspectionItemId', 'status']));
    expect(s.RecordInspectionItemDto.required).not.toContain('dispositionKind');
    expect(s.RecordInspectionItemDto.properties.status).toMatchObject({ type: 'string', enum: ['PASSED', 'FAILED', 'QUARANTINED'] });
    expect(s.RecordInspectionItemDto.properties.dispositionKind).toMatchObject({ type: 'string', enum: ['SCRAP', 'RETURN_TO_SUPPLIER'] });
    expect(s.ApproveQualityInspectionDto.required).toEqual(expect.arrayContaining(['qualityInspectionId']));

    const createQualityInspection = spec.paths['/api/v1/quality-inspections'].post;
    expect(createQualityInspection['x-idempotency-required']).toBe(true);
    expect(createQualityInspection['x-required-permissions']).toEqual(['quality.inspect']);
    expect(createQualityInspection.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/CreateQualityInspectionDto');
    expect(spec.paths['/api/v1/quality-inspections'].get['x-required-permissions']).toEqual(['quality.read']);
    expect(spec.paths['/api/v1/quality-inspections/items'].post['x-required-permissions']).toEqual(['quality.inspect']);
    const approveQualityInspection = spec.paths['/api/v1/quality-inspections/approve'].post;
    expect(approveQualityInspection['x-required-permissions']).toEqual(['quality.approve']);
    expect(approveQualityInspection['x-idempotency-required']).toBe(true);
    expect(approveQualityInspection.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/ApproveQualityInspectionDto');

    const createShipment = spec.paths['/api/v1/sales-shipments'].post;
    expect(createShipment['x-idempotency-required']).toBe(true);
    expect(createShipment.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
    ]));

    // Supplier invoice OCR (local/test-only): routes, permissions, idempotency, DTOs, pagination.
    expect(spec.paths['/api/v1/invoices/readiness'].get['x-required-permissions']).toEqual(['invoices.read']);
    const listInvoices = spec.paths['/api/v1/supplier-invoices'].get;
    expect(listInvoices['x-required-permissions']).toEqual(['invoices.read']);
    expect(listInvoices.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'status', in: 'query' }),
      expect.objectContaining({ name: 'supplierId', in: 'query' }),
      expect.objectContaining({ name: 'severity', in: 'query' }),
      expect.objectContaining({ name: 'limit', in: 'query' }),
      expect.objectContaining({ name: 'cursor', in: 'query' }),
    ]));
    expect(listInvoices.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/PaginatedEnvelope');

    const uploadInvoice = spec.paths['/api/v1/supplier-invoices'].post;
    expect(uploadInvoice['x-required-permissions']).toEqual(['invoices.manage']);
    expect(uploadInvoice['x-idempotency-required']).toBe(true);
    expect(uploadInvoice.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
    ]));
    expect(uploadInvoice.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/UploadSupplierInvoiceDto');

    expect(spec.paths['/api/v1/supplier-invoices/:id'].get['x-required-permissions']).toEqual(['invoices.read']);
    expect(spec.paths['/api/v1/supplier-invoices/:id/file'].get['x-required-permissions']).toEqual(['invoices.read']);

    for (const [p, perm] of [
      ['/api/v1/supplier-invoices/:id/extract', 'invoices.manage'],
      ['/api/v1/supplier-invoices/:id/update', 'invoices.manage'],
      ['/api/v1/supplier-invoices/:id/match', 'invoices.manage'],
      ['/api/v1/supplier-invoices/:id/validate', 'invoices.validate'],
      ['/api/v1/supplier-invoices/:id/reject', 'invoices.validate'],
    ] as const) {
      const op = spec.paths[p].post;
      expect(op['x-required-permissions']).toEqual([perm]);
      expect(op['x-idempotency-required']).toBe(true);
      expect(op.parameters).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
      ]));
    }
    expect(spec.paths['/api/v1/supplier-invoices/:id/extract'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/ExtractSupplierInvoiceDto');
    expect(spec.paths['/api/v1/supplier-invoices/:id/update'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/UpdateSupplierInvoiceDto');
    expect(spec.paths['/api/v1/supplier-invoices/:id/match'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/MatchSupplierInvoiceDto');
    expect(spec.paths['/api/v1/supplier-invoices/:id/validate'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/ValidateSupplierInvoiceDto');
    expect(spec.paths['/api/v1/supplier-invoices/:id/reject'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/RejectSupplierInvoiceDto');

    expect(s.UploadSupplierInvoiceDto.additionalProperties).toBe(false);
    expect(s.UploadSupplierInvoiceDto.properties.supplierId).toMatchObject({ type: 'string', format: 'uuid' });
    expect(s.UploadSupplierInvoiceDto.properties.purchaseOrderId).toMatchObject({ type: 'string', format: 'uuid' });
    expect(s.RejectSupplierInvoiceDto.required).toEqual(['reason']);
    expect(s.RejectSupplierInvoiceDto.additionalProperties).toBe(false);
    expect(s.ValidateSupplierInvoiceDto.additionalProperties).toBe(false);
    expect(s.InvoiceLineCorrectionDto.required).toEqual(expect.arrayContaining(['lineNo', 'quantity', 'unitPrice', 'lineTotal']));
    expect(s.UpdateSupplierInvoiceDto.properties.lines).toMatchObject({ type: 'array' });
    expect(createShipment.security).toEqual([{ bearerAuth: [] }]);
    expect(createShipment.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/CreateSalesShipmentDto');

    const listSuppliers = spec.paths['/api/v1/suppliers'].get;
    expect(listSuppliers.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'cursor', in: 'query' }),
      expect.objectContaining({ name: 'limit', in: 'query' }),
    ]));
    expect(listSuppliers.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/PaginatedEnvelope');

    const login = spec.paths['/api/v1/auth/login'].post;
    expect(login.security).toEqual([]);
    expect(login.responses['429']).toBeDefined();
    expect(login.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/LoginDto');

    const register = spec.paths['/api/v1/auth/register'].post;
    expect(register.security).toEqual([]);
    expect(register.responses['201']).toBeDefined();
    expect(register.responses['429']).toBeDefined();
    expect(register.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/RegisterDto');

    const health = spec.paths['/api/v1/health'].get;
    expect(health.security).toEqual([]);

    // Slice H: Transportation and Delivery
    expect(s.CreateVehicleDto.required).toEqual(expect.arrayContaining(['code', 'name']));
    expect(s.CreateDriverDto.required).toEqual(expect.arrayContaining(['code', 'fullName']));
    expect(s.CreateDeliveryShipmentDto.required).toEqual(expect.arrayContaining(['salesShipmentId']));
    expect(s.ConfirmDeliveryDto.required).toEqual(expect.arrayContaining(['recipientName', 'deliveredAt']));

    const createVehicle = spec.paths['/api/v1/transportation/vehicles'].post;
    expect(createVehicle['x-idempotency-required']).toBe(true);
    expect(createVehicle['x-required-permissions']).toEqual(['transportation.manage_fleet']);
    expect(createVehicle.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/CreateVehicleDto');
    expect(spec.paths['/api/v1/transportation/vehicles'].get['x-required-permissions']).toEqual(['transportation.read']);
    expect(spec.paths['/api/v1/transportation/drivers'].post['x-required-permissions']).toEqual(['transportation.manage_fleet']);

    const createDeliveryShipment = spec.paths['/api/v1/transportation/shipments'].post;
    expect(createDeliveryShipment['x-idempotency-required']).toBe(true);
    expect(createDeliveryShipment['x-required-permissions']).toEqual(['transportation.manage_shipment']);
    expect(spec.paths['/api/v1/transportation/shipments/:id/dispatch'].post['x-required-permissions']).toEqual(['transportation.manage_shipment']);
    expect(spec.paths['/api/v1/transportation/shipments/:id/report-exception'].post['x-required-permissions']).toEqual(['transportation.manage_shipment']);
    expect(spec.paths['/api/v1/transportation/shipments/:id/resolve-exception'].post['x-required-permissions']).toEqual(['transportation.manage_shipment']);
    expect(spec.paths['/api/v1/transportation/shipments/:id/cancel'].post['x-required-permissions']).toEqual(['transportation.manage_shipment']);
    const confirmDelivery = spec.paths['/api/v1/transportation/shipments/:id/confirm-delivery'].post;
    expect(confirmDelivery['x-idempotency-required']).toBe(true);
    expect(confirmDelivery['x-required-permissions']).toEqual(['transportation.confirm_delivery']);
    expect(confirmDelivery.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/ConfirmDeliveryDto');
    expect(spec.paths['/api/v1/transportation/shipments'].get.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/PaginatedEnvelope');
  });
});
