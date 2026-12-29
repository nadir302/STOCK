import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IntelligencePage } from './IntelligencePage';

const mockGet = vi.fn();
const mockHasPermission = vi.fn();

vi.mock('../lib/api', () => ({ api: { get: (...args: unknown[]) => mockGet(...args) } }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ hasPermission: (perm: string) => mockHasPermission(perm) }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<any>('react-router-dom');
  return { ...actual, Link: ({ children, to }: any) => <a href={to}>{children}</a> };
});

const readiness = {
  meta: { generatedAt: '2027-01-31T00:00:00.000Z', timezone: 'UTC', policyStatus: 'UNAPPROVED', definitionVersion: 'UNAPPROVED', measurementDefinitionVersion: 'MEASUREMENT_ONLY_V1_UNAPPROVED', advisoryOnly: true, openDecisions: [{ id: 'D-01', area: 'DEMAND_DEFINITION', question: 'Demand date source and status filter.', status: 'OPEN' }] },
  policyBoundary: { approved: false, numericForecastAvailable: false, reason: 'DEMAND_POLICY_NOT_APPROVED', message: 'Numeric demand forecasts are unavailable until owner decisions are approved.' },
  summary: { totalOrderLines: 32, linesWithRequestedDate: 30, linesMissingRequestedDate: 2, pctLinesMissingRequestedDate: 6.25, returnedSeriesCount: 1, totalSeriesCount: 1, seriesTruncated: false, eligibility: { status: 'NEEDS_DATA', reason: 'DEMAND_POLICY_NOT_APPROVED', numericForecastAvailable: false, message: 'Numeric demand forecasts are unavailable until owner decisions are approved.' } },
  statusBreakdown: [{ status: 'APPROVED', totalLines: 30, missingRequestedDateLines: 2, datedLines: 28 }],
  issues: [{ code: 'DEMAND_POLICY_NOT_APPROVED', severity: 'BLOCKER', message: 'Policy not approved.', observedCount: 4, evidenceRefs: ['D-01'], remediation: 'Obtain owner approval.' }],
  series: [{ productId: 'p1', sku: 'SKU-1', productName: 'Product 1', warehouseId: 'w1', warehouseCode: 'WH1', warehouseName: 'Warehouse 1', measurement: { confirmedLineCount: 29, datedLineCount: 28, missingRequestedDateLineCount: 1, firstDemandDate: '2027-01-01', lastDemandDate: '2027-01-30', calendarDaysCovered: 30, daysWithDemand: 28, calendarDaysWithoutDemand: 2, datedOrderedQuantity: '56' }, eligibility: { status: 'NEEDS_DATA', reason: 'DEMAND_POLICY_NOT_APPROVED' } }],
};
const risk = { meta: { generatedAt: '2027-01-31T00:00:00.000Z', advisoryOnly: true, totalSeriesCount: 1, returnedItemCount: 1, seriesTruncated: false }, policyBoundary: { message: 'No lead time assumed.', openDecisions: [] }, summary: { lowStockRiskCount: 1, overstockRiskCount: 0, expiringLotCount: 0, needsPolicyCount: 1, projectedStockoutStatus: 'NEEDS_POLICY' }, items: [{ riskType: 'LOW_STOCK', status: 'RISK', severity: 'HIGH', sku: 'SKU-1', productName: 'Product 1', warehouseCode: 'WH1', available: '1.000000', minStockLevel: '5.000000', maxStockLevel: null, explanation: 'Below min.', productId: 'p1', warehouseId: 'w1' }] };
const alerts = { meta: { generatedAt: '2027-01-31T00:00:00.000Z', advisoryOnly: true, computedOnly: true, persistence: 'NOT_IMPLEMENTED' }, policyBoundary: { projectedStockout: { status: 'NEEDS_POLICY', message: 'No forecast.' } }, summary: { activeAlertCount: 1, highSeverityCount: 1, lowStockCount: 1, expiredLotCount: 0, projectedStockoutStatus: 'NEEDS_POLICY' }, items: [{ alertId: 'LOW_STOCK:p1:w1:NO_LOT', type: 'LOW_STOCK', severity: 'HIGH', sku: 'SKU-1', productName: 'Product 1', warehouseCode: 'WH1', message: 'Below min.', recommendedAction: 'Review reorder.' }] };
const reorder = { meta: { generatedAt: '2027-01-31T00:00:00.000Z', advisoryOnly: true, seriesTruncated: false }, policyBoundary: { message: 'No lead time assumed.', openDecisions: [] }, summary: { reorderCount: 1, noActionCount: 0, needsPolicyCount: 0 }, items: [{ suggestionId: 'REORDER:p1:w1', status: 'REORDER', sku: 'SKU-1', productName: 'Product 1', warehouseCode: 'WH1', available: '1.000000', openPoQty: '0.000000', minStockLevel: '5.000000', maxStockLevel: '10.000000', recommendedOrderQty: '9.000000', suggestedSupplierName: 'Acme', explanation: 'Reorder.' }] };
const signals = { meta: { generatedAt: '2027-01-31T00:00:00.000Z', advisoryOnly: true, ruleVersion: 'INTEL_SIGNALS_V1_HEURISTIC', notApprovedThresholds: true }, inventoryAnomalies: { count: 1, note: 'Heuristic observations only.', items: [{ type: 'NEGATIVE_AVAILABLE_BALANCE', severity: 'HIGH', productId: 'p1', sku: 'SKU-1', warehouseCode: 'WH1', observedValue: '-2.000000', explanation: 'Available balance is negative (-2.000000).' }] }, procurementIntelligence: { poStatusSummary: [{ status: 'APPROVED', count: 2 }], delayedOpenPurchaseOrders: [{ id: 'po1', poNumber: 'PO-1', supplierName: 'Acme', expectedDate: '2027-01-01', status: 'APPROVED', explanation: 'Expected date is in the past.' }], priceVariations: [{ productId: 'p1', sku: 'SKU-1', minPrice: '10.00', maxPrice: '12.00', samples: 2, explanation: 'Observed min/max.' }] }, manufacturingIntelligence: { productionStatusSummary: [{ status: 'DRAFT', count: 1 }], recentProductionOrders: [{ id: 'mo1', orderNumber: 'MO-1', status: 'DRAFT', outputQuantity: '5.000000', productSku: 'SKU-1', createdAt: '2027-01-10T00:00:00.000Z' }], note: 'Read-only summary.' }, limitations: ['No approved anomaly thresholds.'] };

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('IntelligencePage', () => {
  beforeEach(() => { mockGet.mockReset(); mockHasPermission.mockReset(); });

  it('shows permission notice and does not fetch without reports.read', () => {
    mockHasPermission.mockReturnValue(false);
    wrap(<IntelligencePage />);
    expect(screen.getByText(/reports\.read/i)).toBeInTheDocument();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('renders stock risk and readiness diagnostics without fabricated actions', async () => {
    mockHasPermission.mockReturnValue(true);
    mockGet.mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/forecasts/readiness')) return Promise.resolve(readiness);
      if (path.startsWith('/api/v1/forecasts/stock-risk')) return Promise.resolve(risk);
      if (path.startsWith('/api/v1/forecasts/alerts')) return Promise.resolve(alerts);
      if (path.startsWith('/api/v1/forecasts/reorder-suggestions')) return Promise.resolve(reorder);
      if (path.startsWith('/api/v1/forecasts/intelligence-signals')) return Promise.resolve(signals);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    wrap(<IntelligencePage />);
    expect(await screen.findByText(/Demand forecast policy: UNAPPROVED/i)).toBeInTheDocument();
    expect(await screen.findByText('Stock risk items')).toBeInTheDocument();
    expect(screen.getAllByText('SKU-1').length).toBeGreaterThan(0);
    expect(screen.getByText(/Below min\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Alerts' }));
    expect(await screen.findByText('Active computed alerts')).toBeInTheDocument();
    expect(screen.getByText(/Review reorder\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reorder suggestions' }));
    expect(await screen.findByText('Suggestions')).toBeInTheDocument();
    expect(screen.getByText('Acme')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Anomalies & signals' }));
    expect(await screen.findByText(/Inventory anomaly signals/i)).toBeInTheDocument();
    expect(screen.getByText(/Available balance is negative/i)).toBeInTheDocument();
    expect(screen.getByText(/Delayed open PO lines/i)).toBeInTheDocument();
    expect(screen.getByText('PO-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Forecast readiness' }));
    expect(await screen.findByText(/Data-quality summary/i)).toBeInTheDocument();
    expect(screen.getAllByText('NEEDS_DATA').length).toBeGreaterThan(0);
    expect(screen.getByText(/No automated actions are executed/i)).toBeInTheDocument();
  });
});

