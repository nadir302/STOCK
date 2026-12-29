// @ts-ignore
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { hashPassword } from '../src/access/password.js';
import {
  assignRole,
  createOrganization,
  createOwnerPool,
  createProduct,
  createRole,
  createRuntimePool,
  createUser,
} from './helpers/db.js';
import {
  DB5_PERMISSIONS,
  createActor,
  setupInventoryOrg,
  type InventoryOrgFixture,
} from './helpers/inventory.js';
import {
  fixedDateRange,
  seedApprovedSalesOrder,
  seedCancelledAfterApprovalSalesOrder,
  seedDatedCustomer,
  seedDraftSalesOrder,
} from './helpers/demand-fixtures.js';

describe('Forecast readiness / data-quality endpoint (integration)', () => {
  let owner: Pool;
  let runtime: Pool;
  let app: INestApplication;
  const password = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function setPassword(userId: string): Promise<void> {
    await owner.query(`UPDATE "AppUser" SET "passwordHash"=$1 WHERE "id"=$2`, [
      await hashPassword(password),
      userId,
    ]);
  }

  async function login(slug: string, email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/login').send({ organizationSlug: slug, email, password });
    expect(res.status).toBe(201);
    return res.body.accessToken as string;
  }

  let fxA: InventoryOrgFixture;
  let fxB: InventoryOrgFixture;
  let approverA: { id: string; email: string };
  let productA2: { id: string; sku: string };
  let tokenA = '';
  let tokenB = '';
  let tokenNoPerm = '';

  beforeAll(async () => {
    owner = createOwnerPool();
    runtime = createRuntimePool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();

    // Fixed dates: no wall-clock dependency. 30-day span with 2 zero-demand days.
    const dates = fixedDateRange('2027-01-01', 30, ['2027-01-15', '2027-01-16']);
    expect(dates).toHaveLength(28);

    fxA = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read'] });
    approverA = await createActor(owner, fxA.org.id, DB5_PERMISSIONS);
    const customerA = await seedDatedCustomer(runtime, {
      orgId: fxA.org.id,
      actorId: fxA.actor.id,
      label: 'A',
    });
    productA2 = await createProduct(owner, {
      organizationId: fxA.org.id,
      baseUnitId: fxA.unit.id,
      sku: `SKU-MISS-${Date.now().toString(36).toUpperCase()}`,
    });

    await seedApprovedSalesOrder(runtime, {
      orgId: fxA.org.id,
      creatorId: fxA.actor.id,
      approverId: approverA.id,
      customerId: customerA,
      soNumber: `SO-A1-${Date.now().toString(36)}`,
      lines: [
        ...dates.map((date, i) => ({
          lineNo: i + 1,
          productId: fxA.product.id,
          orderedQuantity: '2',
          sourceWarehouseId: fxA.warehouse.id,
          sourceStorageLocationId: fxA.location.id,
          requestedDate: date,
        })),
        {
          lineNo: 29,
          productId: fxA.product.id,
          orderedQuantity: '5',
          sourceWarehouseId: fxA.warehouse.id,
          sourceStorageLocationId: fxA.location.id,
          requestedDate: null,
        },
      ],
    });

    await seedDraftSalesOrder(runtime, {
      orgId: fxA.org.id,
      actorId: fxA.actor.id,
      customerId: customerA,
      soNumber: `SO-A2-${Date.now().toString(36)}`,
      lines: [{
        lineNo: 1,
        productId: fxA.product.id,
        orderedQuantity: '7',
        sourceWarehouseId: fxA.warehouse.id,
        sourceStorageLocationId: fxA.location.id,
        requestedDate: '2027-02-01',
      }],
    });

    await seedCancelledAfterApprovalSalesOrder(runtime, {
      orgId: fxA.org.id,
      creatorId: fxA.actor.id,
      approverId: approverA.id,
      customerId: customerA,
      soNumber: `SO-A3-${Date.now().toString(36)}`,
      lines: [{
        lineNo: 1,
        productId: fxA.product.id,
        orderedQuantity: '9',
        sourceWarehouseId: fxA.warehouse.id,
        sourceStorageLocationId: fxA.location.id,
        requestedDate: '2027-02-02',
      }],
    });

    await seedApprovedSalesOrder(runtime, {
      orgId: fxA.org.id,
      creatorId: fxA.actor.id,
      approverId: approverA.id,
      customerId: customerA,
      soNumber: `SO-A4-${Date.now().toString(36)}`,
      lines: [{
        lineNo: 1,
        productId: productA2.id,
        orderedQuantity: '3',
        sourceWarehouseId: fxA.warehouse.id,
        sourceStorageLocationId: fxA.location.id,
        requestedDate: null,
      }],
    });

    fxB = await setupInventoryOrg(owner, { permissions: [...DB5_PERMISSIONS, 'reports.read'] });
    const approverB = await createActor(owner, fxB.org.id, DB5_PERMISSIONS);
    const customerB = await seedDatedCustomer(runtime, {
      orgId: fxB.org.id,
      actorId: fxB.actor.id,
      label: 'B',
    });
    await seedApprovedSalesOrder(runtime, {
      orgId: fxB.org.id,
      creatorId: fxB.actor.id,
      approverId: approverB.id,
      customerId: customerB,
      soNumber: `SO-B1-${Date.now().toString(36)}`,
      lines: [{
        lineNo: 1,
        productId: fxB.product.id,
        orderedQuantity: '11',
        sourceWarehouseId: fxB.warehouse.id,
        sourceStorageLocationId: fxB.location.id,
        requestedDate: '2027-01-10',
      }],
    });

    const noPermActor = await createActor(owner, fxA.org.id, ['products.read']);
    await setPassword(fxA.actor.id);
    await setPassword(fxB.actor.id);
    await setPassword(noPermActor.id);
    tokenA = await login(fxA.org.slug, fxA.actor.email);
    tokenB = await login(fxB.org.slug, fxB.actor.email);
    tokenNoPerm = await login(fxA.org.slug, noPermActor.email);
  });

  afterAll(async () => {
    await app?.close();
    await runtime?.end();
    await owner?.end();
  });

  it('returns 401 without auth and 403 without reports.read', async () => {
    expect((await api().get('/api/v1/forecasts/readiness')).status).toBe(401);
    expect(
      (await api().get('/api/v1/forecasts/readiness').set(auth(tokenNoPerm))).status,
    ).toBe(403);
  });

  it('returns tenant-scoped measurement diagnostics and explicit NEEDS_DATA policy boundary', async () => {
    const beforeCount = (await owner.query(
      `SELECT COUNT(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1`,
      [fxA.org.id],
    )).rows[0].c as number;

    const res = await api().get('/api/v1/forecasts/readiness').set(auth(tokenA));
    expect(res.status).toBe(200);

    expect(res.body.meta.policyStatus).toBe('UNAPPROVED');
    expect(res.body.meta.definitionVersion).toBe('UNAPPROVED');
    expect(res.body.meta.measurementDefinitionVersion).toBe('MEASUREMENT_ONLY_V1_UNAPPROVED');
    expect(res.body.meta.advisoryOnly).toBe(true);
    expect(res.body.meta.timezone).toBe('UTC');
    expect(res.body.meta.openDecisions.map((d: { id: string }) => d.id)).toEqual(
      expect.arrayContaining(['D-01', 'D-02', 'D-03', 'D-05']),
    );

    expect(res.body.policyBoundary).toMatchObject({
      approved: false,
      numericForecastAvailable: false,
      reason: 'DEMAND_POLICY_NOT_APPROVED',
    });
    expect(res.body.summary).toMatchObject({
      totalOrderLines: 32,
      linesWithRequestedDate: 30,
      linesMissingRequestedDate: 2,
      pctLinesMissingRequestedDate: 6.25,
      returnedSeriesCount: 2,
      totalSeriesCount: 2,
      seriesTruncated: false,
      eligibility: {
        status: 'NEEDS_DATA',
        reason: 'DEMAND_POLICY_NOT_APPROVED',
        numericForecastAvailable: false,
      },
    });

    const byStatus = Object.fromEntries(
      res.body.statusBreakdown.map((row: Record<string, unknown>) => [row.status, row]),
    );
    expect(byStatus.APPROVED).toMatchObject({ totalLines: 30, missingRequestedDateLines: 2, datedLines: 28 });
    expect(byStatus.DRAFT).toMatchObject({ totalLines: 1, missingRequestedDateLines: 0, datedLines: 1 });
    expect(byStatus.CANCELLED).toMatchObject({ totalLines: 1, missingRequestedDateLines: 0, datedLines: 1 });

    expect(res.body.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'DEMAND_POLICY_NOT_APPROVED', severity: 'BLOCKER' }),
        expect.objectContaining({
          code: 'MISSING_REQUESTED_DATE',
          severity: 'WARNING',
          observedCount: 2,
          totalCount: 32,
        }),
      ]),
    );

    const seriesA1 = res.body.series.find(
      (row: { productId: string; warehouseId: string }) =>
        row.productId === fxA.product.id && row.warehouseId === fxA.warehouse.id,
    );
    expect(seriesA1).toBeDefined();
    expect(seriesA1.measurement).toMatchObject({
      measurementDefinitionVersion: 'MEASUREMENT_ONLY_V1_UNAPPROVED',
      confirmedLineCount: 29,
      datedLineCount: 28,
      missingRequestedDateLineCount: 1,
      firstDemandDate: '2027-01-01',
      lastDemandDate: '2027-01-30',
      calendarDaysCovered: 30,
      daysWithDemand: 28,
      calendarDaysWithoutDemand: 2,
    });
    expect(Number(seriesA1.measurement.datedOrderedQuantity)).toBe(56);
    expect(seriesA1.eligibility).toMatchObject({
      status: 'NEEDS_DATA',
      reason: 'DEMAND_POLICY_NOT_APPROVED',
      baselineEligible: false,
      mlEligible: false,
    });

    const seriesA2 = res.body.series.find((row: { productId: string }) => row.productId === productA2.id);
    expect(seriesA2).toBeDefined();
    expect(seriesA2.measurement).toMatchObject({
      confirmedLineCount: 1,
      datedLineCount: 0,
      missingRequestedDateLineCount: 1,
      firstDemandDate: null,
      lastDemandDate: null,
      calendarDaysCovered: 0,
      daysWithDemand: 0,
      calendarDaysWithoutDemand: 0,
    });
    expect(Number(seriesA2.measurement.datedOrderedQuantity)).toBe(0);
    expect(seriesA2.eligibility.status).toBe('NEEDS_DATA');

    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain(fxB.product.id);
    expect(raw).not.toContain(fxB.warehouse.id);
    expect(raw).not.toContain(fxB.product.sku);

    const afterCount = (await owner.query(
      `SELECT COUNT(*)::int AS c FROM "SalesOrderLine" WHERE "organizationId"=$1`,
      [fxA.org.id],
    )).rows[0].c as number;
    expect(afterCount).toBe(beforeCount);
  });

  it('isolates tenants: org B sees only its own single-line series', async () => {
    const res = await api().get('/api/v1/forecasts/readiness').set(auth(tokenB));
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({
      totalOrderLines: 1,
      linesWithRequestedDate: 1,
      linesMissingRequestedDate: 0,
      returnedSeriesCount: 1,
      totalSeriesCount: 1,
    });
    expect(res.body.series[0].productId).toBe(fxB.product.id);
    expect(res.body.series[0].warehouseId).toBe(fxB.warehouse.id);
    expect(JSON.stringify(res.body)).not.toContain(fxA.product.id);
  });

  it('bounds limit validation and reports truncation without leaking more rows', async () => {
    const bad = await api().get('/api/v1/forecasts/readiness?limit=0').set(auth(tokenA));
    expect(bad.status).toBe(400);
    expect(bad.body.error?.code).toBe('VALIDATION_FAILED');

    const limited = await api().get('/api/v1/forecasts/readiness?limit=1').set(auth(tokenA));
    expect(limited.status).toBe(200);
    expect(limited.body.series).toHaveLength(1);
    expect(limited.body.summary.returnedSeriesCount).toBe(1);
    expect(limited.body.summary.totalSeriesCount).toBe(2);
    expect(limited.body.summary.seriesTruncated).toBe(true);
  });
});
