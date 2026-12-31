/**
 * Phase 1D route-security audit (integration; DB read only).
 * Ensures every registered route is explicitly authenticated + permission-gated
 * (except public/self routes) and that every permission code exists in the catalog.
 */
// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AuthGuard } from '../src/auth/auth.guard.js';
import { AuthController } from '../src/auth/auth.controller.js';
import { PermissionsGuard } from '../src/auth/permissions.guard.js';
import { PERMISSIONS_KEY } from '../src/auth/permissions.decorator.js';
import { CatalogController } from '../src/catalog/catalog.controller.js';
import { HealthController } from '../src/health/health.controller.js';
import { InventoryController } from '../src/inventory/inventory.controller.js';
import { ManufacturingController } from '../src/operations/manufacturing.controller.js';
import { SupplyChainController } from '../src/operations/supply-chain.controller.js';
import { WarehousesController } from '../src/warehouses/warehouses.controller.js';
import { TransportationController } from '../src/transportation/transportation.controller.js';
import { ForecastsController } from '../src/forecasts/forecasts.controller.js';
import { ScanController } from '../src/scan/scan.controller.js';
import { AssistantController } from '../src/assistant/assistant.controller.js';
import { InvoicesController } from '../src/invoices/invoices.controller.js';
import { createOwnerPool } from './helpers/db.js';
import type { Pool } from 'pg';

type GuardCtor = unknown;

describe('Phase 1D route security metadata audit', () => {
  const controllers = [
    AuthController, HealthController, CatalogController, WarehousesController,
    InventoryController, ManufacturingController, SupplyChainController,
    TransportationController, ForecastsController, ScanController, AssistantController, InvoicesController,
  ];
  const publicRoutes = new Set(['GET /api/v1/health', 'POST /api/v1/auth/login', 'POST /api/v1/auth/register']);
  const selfRoutes = new Set(['GET /api/v1/auth/me', 'POST /api/v1/auth/logout']);
  // Scan resolve enforces entity-specific read permissions in service (product/warehouse scope depends on target type).
  const servicePermissionRoutes = new Set(['POST /api/v1/scan/resolve']);
  let owner: Pool;

  beforeAll(() => { owner = createOwnerPool(); });
  afterAll(async () => { await owner?.end(); });

  function collectRoutes() {
    const routes: Array<{ key: string; guards: GuardCtor[]; permissions: string[] }> = [];
    for (const ctrl of controllers) {
      const ctor = ctrl as unknown as { prototype: Record<string, unknown> };
      const prefix = Reflect.getMetadata(PATH_METADATA, ctrl) ?? '';
      const classGuards = (Reflect.getMetadata(GUARDS_METADATA, ctrl) ?? []) as GuardCtor[];
      const classPermissions = (Reflect.getMetadata(PERMISSIONS_KEY, ctrl) ?? []) as string[];
      for (const name of Object.getOwnPropertyNames(ctor.prototype)) {
        if (name === 'constructor') continue;
        const handler = ctor.prototype[name];
        if (typeof handler !== 'function') continue;
        const methodPath = Reflect.getMetadata(PATH_METADATA, handler);
        const methodCode = Reflect.getMetadata(METHOD_METADATA, handler);
        if (methodPath === undefined || methodCode === undefined) continue;
        const fullPath = '/' + ['api/v1', String(prefix), String(methodPath)]
          .flatMap((part) => part.split('/')).filter(Boolean).join('/');
        const method = String(RequestMethod[methodCode as number]).toUpperCase();
        const handlerGuards = (Reflect.getMetadata(GUARDS_METADATA, handler) ?? []) as GuardCtor[];
        const handlerPermissions = (Reflect.getMetadata(PERMISSIONS_KEY, handler) ?? []) as string[];
        routes.push({
          key: `${method} ${fullPath}`,
          guards: [...classGuards, ...handlerGuards],
          permissions: handlerPermissions.length ? handlerPermissions : classPermissions,
        });
      }
    }
    return routes.sort((a, b) => a.key.localeCompare(b.key));
  }

  it('every route is public, self-scoped, or guarded with AuthGuard + PermissionsGuard and catalog permissions', async () => {
    const routes = collectRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(70);
    const catalog = new Set(
      (await owner.query(`SELECT code FROM "Permission"`)).rows.map((r: { code: string }) => r.code),
    );

    const missingGuards: string[] = [];
    const missingPermissions: string[] = [];
    const unknownPermissions: string[] = [];
    for (const route of routes) {
      if (publicRoutes.has(route.key)) continue;
      if (!route.guards.includes(AuthGuard)) missingGuards.push(route.key);
      if (selfRoutes.has(route.key)) continue;
      if (servicePermissionRoutes.has(route.key)) {
        // Must still be authenticated; service checks entity-specific read permission.
        continue;
      }
      if (!route.guards.includes(PermissionsGuard)) missingGuards.push(route.key);
      if (route.permissions.length === 0) missingPermissions.push(route.key);
      for (const p of route.permissions) {
        if (!catalog.has(p)) unknownPermissions.push(`${route.key}: ${p}`);
      }
    }
    expect({ missingGuards, missingPermissions, unknownPermissions }).toEqual({
      missingGuards: [], missingPermissions: [], unknownPermissions: [],
    });
  });

  it('public/self allowlist is exactly the expected routes and no business route is public', () => {
    const routes = collectRoutes();
    const ungated = routes.filter((r) => r.guards.length === 0).map((r) => r.key);
    expect(ungated.sort()).toEqual([...publicRoutes].sort());
    const self = routes
      .filter((r) => !publicRoutes.has(r.key) && r.permissions.length === 0)
      .map((r) => r.key);
    expect(self.sort()).toEqual([...selfRoutes, ...servicePermissionRoutes].sort());
  });
});
