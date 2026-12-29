import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

type OpenDecision = { id: string; area: string; question: string; status: string };
type ReadinessResponse = {
  meta: { generatedAt: string; timezone: string; policyStatus: string; definitionVersion: string; measurementDefinitionVersion: string; advisoryOnly: boolean; openDecisions: OpenDecision[] };
  policyBoundary: { approved: boolean; numericForecastAvailable: boolean; reason: string; message: string };
  summary: { totalOrderLines: number; linesWithRequestedDate: number; linesMissingRequestedDate: number; pctLinesMissingRequestedDate: number | null; returnedSeriesCount: number; totalSeriesCount: number; seriesTruncated: boolean; eligibility: { status: string; reason: string | null; numericForecastAvailable: boolean; message: string } };
  statusBreakdown: Array<{ status: string; totalLines: number; missingRequestedDateLines: number; datedLines: number }>;
  issues: Array<{ code: string; severity: string; message: string; observedCount: number; totalCount?: number; evidenceRefs: string[]; remediation: string }>;
  series: Array<{ productId: string; sku: string; productName: string; warehouseId: string; warehouseCode: string; warehouseName: string; measurement: { confirmedLineCount: number; datedLineCount: number; missingRequestedDateLineCount: number; firstDemandDate: string | null; lastDemandDate: string | null; calendarDaysCovered: number; daysWithDemand: number; calendarDaysWithoutDemand: number; datedOrderedQuantity: string }; eligibility: { status: string; reason: string | null } }>;
};
type StockRiskResponse = {
  meta: { generatedAt: string; advisoryOnly: boolean; totalSeriesCount: number; returnedItemCount: number; seriesTruncated: boolean };
  policyBoundary: { message: string; openDecisions: OpenDecision[] };
  summary: { lowStockRiskCount: number; overstockRiskCount: number; expiringLotCount: number; needsPolicyCount: number; projectedStockoutStatus: string };
  items: Array<Record<string, any>>;
};
type AlertsResponse = {
  meta: { generatedAt: string; advisoryOnly: boolean; computedOnly: boolean; persistence: string };
  policyBoundary: { projectedStockout: { status: string; message: string } };
  summary: { activeAlertCount: number; highSeverityCount: number; lowStockCount: number; expiredLotCount: number; projectedStockoutStatus: string };
  items: Array<Record<string, any>>;
};
type ReorderResponse = {
  meta: { generatedAt: string; advisoryOnly: boolean; seriesTruncated: boolean };
  policyBoundary: { message: string; openDecisions: OpenDecision[] };
  summary: { reorderCount: number; noActionCount: number; needsPolicyCount: number };
  items: Array<Record<string, any>>;
};
type SignalsResponse = {
  meta: { generatedAt: string; advisoryOnly: boolean; ruleVersion: string; notApprovedThresholds: boolean };
  inventoryAnomalies: { count: number; items: Array<Record<string, any>>; note: string };
  procurementIntelligence: { poStatusSummary: Array<{status:string;count:number}>; delayedOpenPurchaseOrders: Array<Record<string, any>>; priceVariations: Array<Record<string, any>> };
  manufacturingIntelligence: { productionStatusSummary: Array<{status:string;count:number}>; recentProductionOrders: Array<Record<string, any>>; note: string };
  limitations: string[];
};

function fmt(v: unknown) { if (v === null || v === undefined || v === '') return '-'; const num = Number(v); return Number.isFinite(num) ? num.toFixed(3).replace(/\.?0+$/, '') : String(v); }

export function IntelligencePage() {
  const { hasPermission } = useAuth();
  const canRead = hasPermission('reports.read');
  const [tab, setTab] = useState<'risk' | 'alerts' | 'reorder' | 'signals' | 'forecast' | 'readiness'>('risk');
  const [productId, setProductId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (productId.trim()) p.set('productId', productId.trim());
    if (warehouseId.trim()) p.set('warehouseId', warehouseId.trim());
    if (statusFilter) {
      if (tab === 'reorder') p.set('status', statusFilter);
      if (tab === 'risk') p.set('riskType', statusFilter);
      if (tab === 'alerts') p.set('type', statusFilter);
    }
    const s = p.toString();
    return s ? `?${s}` : '';
  }, [productId, warehouseId, statusFilter, tab]);

  const readiness = useQuery({ queryKey: ['forecast-readiness'], queryFn: () => api.get<ReadinessResponse>('/api/v1/forecasts/readiness'), enabled: canRead });
  const risk = useQuery({ queryKey: ['stock-risk', qs], queryFn: () => api.get<StockRiskResponse>(`/api/v1/forecasts/stock-risk${qs}`), enabled: canRead && tab === 'risk' });
  const alerts = useQuery({ queryKey: ['alerts', qs], queryFn: () => api.get<AlertsResponse>(`/api/v1/forecasts/alerts${qs}`), enabled: canRead && tab === 'alerts' });
  const reorder = useQuery({ queryKey: ['reorder', qs], queryFn: () => api.get<ReorderResponse>(`/api/v1/forecasts/reorder-suggestions${qs}`), enabled: canRead && tab === 'reorder' });
  const signals = useQuery({ queryKey: ['intel-signals'], queryFn: () => api.get<SignalsResponse>('/api/v1/forecasts/intelligence-signals?limit=50'), enabled: canRead && tab === 'signals' });
  const preview = useQuery({ queryKey: ['forecast-preview'], queryFn: () => api.get<any>('/api/v1/forecasts/preview?limit=10'), enabled: canRead && tab === 'forecast' });

  const active = tab === 'risk' ? risk : tab === 'alerts' ? alerts : tab === 'reorder' ? reorder : tab === 'signals' ? signals : tab === 'forecast' ? preview : readiness;
  const data = readiness.data;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">AI Intelligence Center</h1>
          <p className="page-subtitle">Advisory stock risk, alerts, reorder suggestions, and forecast readiness. No automated actions are executed.</p>
        </div>
        <span className="badge badge-amber">Advisory only</span>
      </div>

      {!canRead ? <div className="alert alert-warning" style={{ maxWidth: 1100 }}>The <span className="mono">reports.read</span> permission is required to view intelligence diagnostics.</div> : null}

      {canRead && data ? (
        <div className="alert alert-warning" style={{ maxWidth: 1100, marginBottom: 16 }}>
          <strong>Demand forecast policy: {data.meta.policyStatus}.</strong> {data.policyBoundary.message}
        </div>
      ) : null}

      {canRead ? (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
            {([
              ['risk', 'Stock risk'],
              ['alerts', 'Alerts'],
              ['reorder', 'Reorder suggestions'],
              ['signals', 'Anomalies & signals'],
              ['forecast', 'Forecast preview'],
              ['readiness', 'Forecast readiness'],
            ] as const).map(([id, label]) => (
              <button key={id} className={`btn ${tab === id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setTab(id); setStatusFilter(''); }}>{label}</button>
            ))}
          </div>

          <div className="card card-pad" style={{ maxWidth: 1100, marginBottom: 16 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, alignItems: 'end' }}>
              <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                Product ID filter
                <input className="input" value={productId} onChange={(e) => setProductId(e.target.value)} placeholder="UUID (optional)" />
              </label>
              <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                Warehouse ID filter
                <input className="input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} placeholder="UUID (optional)" />
              </label>
              <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                {tab === 'reorder' ? 'Status' : tab === 'alerts' ? 'Alert type' : tab === 'risk' ? 'Risk type' : 'Filter'}
                <select className="input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} disabled={tab === 'readiness' || tab === 'signals' || tab === 'forecast'}>
                  <option value="">All</option>
                  {tab === 'risk' ? <><option value="LOW_STOCK">LOW_STOCK</option><option value="OVERSTOCK">OVERSTOCK</option><option value="EXPIRED">EXPIRED</option><option value="PROJECTED_STOCKOUT">PROJECTED_STOCKOUT</option></> : null}
                  {tab === 'alerts' ? <><option value="LOW_STOCK">LOW_STOCK</option><option value="EXPIRED_LOT">EXPIRED_LOT</option></> : null}
                  {tab === 'reorder' ? <><option value="REORDER">REORDER</option><option value="NO_ACTION">NO_ACTION</option><option value="NEEDS_POLICY">NEEDS_POLICY</option></> : null}
                </select>
              </label>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Read-only. Suggestions require human confirmation in existing workflows (e.g. <Link to="/procurement">Procurement</Link>).
              </div>
            </div>
          </div>

          {active.isLoading ? <div className="card card-pad" style={{ maxWidth: 1100 }}><div className="skeleton" style={{ height: 14, width: '45%' }} /></div> : null}
          {active.isError ? <div className="alert alert-danger" style={{ maxWidth: 1100 }}>Failed to load data. {(active.error as Error)?.message}</div> : null}

          {tab === 'risk' && risk.data ? (
            <>
              <div className="card card-pad" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Stock risk summary</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Low-stock risks</div><div style={{ fontSize: 20, fontWeight: 600 }}>{risk.data.summary.lowStockRiskCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Overstock risks</div><div style={{ fontSize: 20, fontWeight: 600 }}>{risk.data.summary.overstockRiskCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Expiring lots</div><div style={{ fontSize: 20, fontWeight: 600 }}>{risk.data.summary.expiringLotCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Needs policy/config</div><div style={{ fontSize: 20, fontWeight: 600 }}>{risk.data.summary.needsPolicyCount}</div></div>
                </div>
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>{risk.data.policyBoundary.message}</div>
              </div>
              <div className="card" style={{ maxWidth: 1100 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Stock risk items</div>
                {risk.data.items.length === 0 ? <div className="empty-state"><div className="empty-state-title">No risk rows</div><div className="empty-state-desc">No active product/warehouse rows matched the current filter.</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Type</th><th>Status</th><th>Product</th><th>Warehouse</th><th>Available</th><th>Min/Max</th><th>Explanation</th></tr></thead><tbody>
                    {risk.data.items.map((item, idx) => (
                      <tr key={String(item.suggestionId ?? item.alertId ?? `${item.productId}-${item.warehouseId}-${item.riskType}-${idx}`)}>
                        <td><span className="mono">{String(item.riskType)}</span></td>
                        <td><span className={`badge ${item.status === 'RISK' ? 'badge-danger' : item.status === 'NEEDS_POLICY' ? 'badge-amber' : 'badge-green'}`}>{String(item.status)}</span></td>
                        <td><div><Link to={'/products/' + String(item.productId)}>{String(item.sku)}</Link></div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{String(item.productName ?? '')}</div></td>
                        <td>{String(item.warehouseCode ?? '-')}</td>
                        <td>{fmt(item.available)}{item.openPoQty !== undefined ? <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>open PO {fmt(item.openPoQty)}</div> : null}</td>
                        <td>{fmt(item.minStockLevel)} / {fmt(item.maxStockLevel)}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 260 }}>{String(item.explanation ?? '')}</td>
                      </tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
            </>
          ) : null}

          {tab === 'alerts' && alerts.data ? (
            <>
              <div className="card card-pad" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Alerts summary (computed, not persisted)</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Active alerts</div><div style={{ fontSize: 20, fontWeight: 600 }}>{alerts.data.summary.activeAlertCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>High severity</div><div style={{ fontSize: 20, fontWeight: 600 }}>{alerts.data.summary.highSeverityCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Low stock</div><div style={{ fontSize: 20, fontWeight: 600 }}>{alerts.data.summary.lowStockCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Expiring lots</div><div style={{ fontSize: 20, fontWeight: 600 }}>{alerts.data.summary.expiredLotCount}</div></div>
                </div>
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>Projected stockout: {alerts.data.summary.projectedStockoutStatus}. {alerts.data.policyBoundary.projectedStockout.message}</div>
              </div>
              <div className="card" style={{ maxWidth: 1100 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Active computed alerts</div>
                {alerts.data.items.length === 0 ? <div className="empty-state"><div className="empty-state-title">No active alerts</div><div className="empty-state-desc">No low-stock or expiring-lot risks were detected for the current filter.</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Severity</th><th>Type</th><th>Product</th><th>Warehouse</th><th>Message</th><th>Action</th></tr></thead><tbody>
                    {alerts.data.items.map((item) => (
                      <tr key={String(item.alertId)}>
                        <td><span className={`badge ${item.severity === 'HIGH' ? 'badge-danger' : item.severity === 'MEDIUM' ? 'badge-amber' : 'badge-green'}`}>{String(item.severity)}</span></td>
                        <td><span className="mono">{String(item.type)}</span></td>
                        <td><div>{String(item.sku)}</div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{String(item.productName ?? '')}</div></td>
                        <td>{String(item.warehouseCode ?? '-')}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 260 }}>{String(item.message ?? '')}</td>
                        <td style={{ fontSize: 12 }}>{String(item.recommendedAction ?? '')}</td>
                      </tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
            </>
          ) : null}

          {tab === 'signals' && signals.data ? (
            <>
              <div className="alert alert-warning" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <strong>Heuristic observations only.</strong> No approved anomaly thresholds/policies. Results are advisory and require human review.
              </div>
              <div className="card" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Inventory anomaly signals ({signals.data.inventoryAnomalies.count})</div>
                <div style={{ padding: '0 16px 10px', fontSize: 12, color: 'var(--text-muted)' }}>{signals.data.inventoryAnomalies.note}</div>
                {signals.data.inventoryAnomalies.items.length === 0 ? <div className="empty-state"><div className="empty-state-title">No anomaly signals observed</div><div className="empty-state-desc">No negative-availability or frequent-adjustment observations in the scanned window.</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Type</th><th>Severity</th><th>Product</th><th>Warehouse</th><th>Observed</th><th>Explanation</th></tr></thead><tbody>
                    {signals.data.inventoryAnomalies.items.map((item: any, idx: number) => (
                      <tr key={String(item.productId) + String(item.type) + idx}>
                        <td><span className="mono">{String(item.type)}</span></td>
                        <td><span className={`badge ${item.severity === 'HIGH' ? 'badge-danger' : 'badge-amber'}`}>{String(item.severity)}</span></td>
                        <td><Link to={'/products/' + String(item.productId)}>{String(item.sku)}</Link></td>
                        <td>{String(item.warehouseCode ?? '-')}</td>
                        <td>{String(item.observedValue ?? '-')}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 260 }}>{String(item.explanation ?? '')}</td>
                      </tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
              <div className="card" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Procurement intelligence (read-only)</div>
                <div style={{ padding: '0 16px 12px', fontSize: 12, color: 'var(--text-muted)' }}>PO status: {signals.data.procurementIntelligence.poStatusSummary.map((x: any) => x.status + ':' + x.count).join(' | ') || 'No data'}</div>
                <div style={{ padding: '0 16px 8px', fontWeight: 600, fontSize: 13 }}>Delayed open PO lines (expected date passed)</div>
                {signals.data.procurementIntelligence.delayedOpenPurchaseOrders.length === 0 ? <div className="empty-state"><div className="empty-state-title">No delayed open PO lines observed</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>PO</th><th>Supplier</th><th>Expected</th><th>Status</th><th>Explanation</th></tr></thead><tbody>
                    {signals.data.procurementIntelligence.delayedOpenPurchaseOrders.map((r: any) => (
                      <tr key={String(r.id) + String(r.expectedDate)}><td><span className="mono">{String(r.poNumber)}</span></td><td>{String(r.supplierName ?? '-')}</td><td>{String(r.expectedDate ?? '-')}</td><td>{String(r.status ?? '-')}</td><td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{String(r.explanation ?? '')}</td></tr>
                    ))}
                  </tbody></table></div>
                )}
                <div style={{ padding: '12px 16px 8px', fontWeight: 600, fontSize: 13 }}>Observed price variations (same product, different unit prices)</div>
                {signals.data.procurementIntelligence.priceVariations.length === 0 ? <div className="empty-state"><div className="empty-state-title">No price variations observed</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>SKU</th><th>Min price</th><th>Max price</th><th>Samples</th><th>Explanation</th></tr></thead><tbody>
                    {signals.data.procurementIntelligence.priceVariations.map((r: any) => (
                      <tr key={String(r.productId)}><td><Link to={'/products/' + String(r.productId)}>{String(r.sku)}</Link></td><td>{String(r.minPrice)}</td><td>{String(r.maxPrice)}</td><td>{String(r.samples)}</td><td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{String(r.explanation ?? '')}</td></tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
              <div className="card" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Manufacturing intelligence (read-only)</div>
                <div style={{ padding: '0 16px 12px', fontSize: 12, color: 'var(--text-muted)' }}>{signals.data.manufacturingIntelligence.note} Status: {signals.data.manufacturingIntelligence.productionStatusSummary.map((x: any) => x.status + ':' + x.count).join(' | ') || 'No data'}</div>
                {signals.data.manufacturingIntelligence.recentProductionOrders.length === 0 ? <div className="empty-state"><div className="empty-state-title">No production orders found</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Order</th><th>Product</th><th>Status</th><th>Output qty</th><th>Created</th></tr></thead><tbody>
                    {signals.data.manufacturingIntelligence.recentProductionOrders.map((r: any) => (
                      <tr key={String(r.id)}><td><span className="mono">{String(r.orderNumber)}</span></td><td>{String(r.productSku ?? '-')}</td><td>{String(r.status ?? '-')}</td><td>{String(r.outputQuantity ?? '-')}</td><td>{String(r.createdAt ?? '-').slice(0, 19).replace('T', ' ')}</td></tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
            </>
          ) : null}

          {tab === 'forecast' && preview.data ? (
            <>
              <div className="alert alert-warning" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <strong>{preview.data.meta?.label || 'PREVIEW - UNAPPROVED'}.</strong> Local test only (provisional D-01..D-05). Not approved for production decisions. {preview.data.items?.some((i: any) => i.isSynthetic) ? 'Contains SYNTHETIC/no-history rows.' : ''}
              </div>
              <div className="card" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Forecast preview (lead time + review period)</div>
                <div style={{ padding: '0 16px 12px', fontSize: 12, color: 'var(--text-muted)' }}>Lead time: {String(preview.data.summary?.leadTimeDays ?? '-')} days ({String(preview.data.summary?.leadTimeSource ?? '-')}). Review period: {String(preview.data.summary?.reviewPeriodDays ?? 7)} days. Formula: suggestedQty = max(0, forecastDemand(leadTime+reviewPeriod) + safetyStock - availableStock - incomingQty).</div>
                {(!preview.data.items || preview.data.items.length === 0) ? <div className="empty-state"><div className="empty-state-title">No forecast candidates</div><div className="empty-state-desc">No eligible product/warehouse demand series found.</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Label</th><th>Product</th><th>WH</th><th>Stock</th><th>Incoming</th><th>Lead/Review/Horizon</th><th>Expected stockout</th><th>Suggested qty</th><th>Method/Backtest</th><th>Warnings</th></tr></thead><tbody>
                    {preview.data.items.map((it: any) => (
                      <tr key={String(it.productId) + String(it.warehouseId)}>
                        <td><span className={`badge ${it.isSynthetic ? 'badge-amber' : 'badge-blue'}`}>{String(it.label)}</span></td>
                        <td><Link to={'/products/' + String(it.productId)}>{String(it.sku)}</Link><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{String(it.productName ?? '')}</div></td>
                        <td>{String(it.warehouseCode ?? '-')}</td>
                        <td data-testid={`forecast-stock-${it.sku}`}>{fmt(it.availableStock)}</td>
                        <td data-testid={`forecast-incoming-${it.sku}`}>{fmt(it.incomingQty)}</td>
                        <td>{fmt(it.leadTimeDays)}/{fmt(it.reviewPeriodDays)}/{fmt(it.horizonDays)}d</td>
                        <td data-testid={`forecast-stockout-${it.sku}`}>{String(it.expectedStockoutDate ?? 'No stockout in horizon / N/A')}</td>
                        <td data-testid={`forecast-suggested-${it.sku}`}>{it.suggestedQty == null ? 'N/A' : fmt(it.suggestedQty)}</td>
                        <td style={{ fontSize: 12 }}>{String(it.selectedMethod ?? 'N/A')} {it.backtest?.status ? `(backtest: ${String(it.backtest.status)})` : ''}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 220 }}>{Array.isArray(it.warnings) ? it.warnings.join(' ') : ''}</td>
                      </tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
              <div className="card card-pad" style={{ maxWidth: 1100 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Forecast values (first series)</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Advisory PREVIEW - UNAPPROVED values only.</div>
                {preview.data.items?.[0]?.forecast && Array.isArray(preview.data.items[0].forecast) ? (
                  <div className="table-wrap" style={{ marginTop: 8 }}><table className="table"><thead><tr><th>Date</th><th>Predicted qty</th><th>Method</th></tr></thead><tbody>
                    {preview.data.items[0].forecast.map((p: any) => (<tr key={String(p.date)}><td>{String(p.date)}</td><td>{fmt(p.quantity)}</td><td>{String(p.method)}</td></tr>))}
                  </tbody></table></div>
                ) : <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>No numeric forecast available for first series (insufficient history / synthetic label).</div>}
              </div>
            </>
          ) : null}

          {tab === 'reorder' && reorder.data ? (
            <>
              <div className="card card-pad" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Reorder suggestions (advisory)</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Reorder</div><div style={{ fontSize: 20, fontWeight: 600 }}>{reorder.data.summary.reorderCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No action</div><div style={{ fontSize: 20, fontWeight: 600 }}>{reorder.data.summary.noActionCount}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Needs policy/config</div><div style={{ fontSize: 20, fontWeight: 600 }}>{reorder.data.summary.needsPolicyCount}</div></div>
                </div>
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>{reorder.data.policyBoundary.message}</div>
              </div>
              <div className="card" style={{ maxWidth: 1100 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Suggestions</div>
                {reorder.data.items.length === 0 ? <div className="empty-state"><div className="empty-state-title">No suggestions</div><div className="empty-state-desc">No product/warehouse rows matched the current filter.</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Status</th><th>Product</th><th>Warehouse</th><th>Available / Open PO</th><th>Min/Max</th><th>Suggested qty</th><th>Supplier</th><th>Explanation</th></tr></thead><tbody>
                    {reorder.data.items.map((item) => (
                      <tr key={String(item.suggestionId)}>
                        <td><span className={`badge ${item.status === 'REORDER' ? 'badge-danger' : item.status === 'NEEDS_POLICY' ? 'badge-amber' : 'badge-green'}`}>{String(item.status)}</span></td>
                        <td><div>{String(item.sku)}</div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{String(item.productName ?? '')}</div></td>
                        <td>{String(item.warehouseCode ?? '-')}</td>
                        <td>{fmt(item.available)} / {fmt(item.openPoQty)}</td>
                        <td>{fmt(item.minStockLevel)} / {fmt(item.maxStockLevel)}</td>
                        <td>{fmt(item.recommendedOrderQty)}</td>
                        <td style={{ fontSize: 12 }}>{String(item.suggestedSupplierName ?? '-')}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 260 }}>{String(item.explanation ?? '')}</td>
                      </tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
            </>
          ) : null}

          {tab === 'readiness' && data ? (
            <>
              <div className="card card-pad" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>Open owner decisions</div>
                <ul style={{ display: 'grid', gap: 6, fontSize: 13, color: 'var(--text-secondary)' }}>
                  {data.meta.openDecisions.map((decision) => (<li key={decision.id}><span className="mono">{decision.id}</span> - {decision.area} ({decision.status}): {decision.question}</li>))}
                </ul>
              </div>
              <div className="card card-pad" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: 10 }}>Data-quality summary</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Sales-order lines</div><div style={{ fontSize: 20, fontWeight: 600 }}>{data.summary.totalOrderLines}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Missing requestedDate</div><div style={{ fontSize: 20, fontWeight: 600 }}>{data.summary.linesMissingRequestedDate}{data.summary.pctLinesMissingRequestedDate !== null ? ` (${data.summary.pctLinesMissingRequestedDate}%)` : ''}</div></div>
                  <div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Dated series</div><div style={{ fontSize: 20, fontWeight: 600 }}>{data.summary.returnedSeriesCount}{data.summary.seriesTruncated ? ` of ${data.summary.totalSeriesCount}` : ''}</div></div>
                </div>
              </div>
              <div className="card" style={{ maxWidth: 1100, marginBottom: 16 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Data-quality issues</div>
                <div style={{ borderTop: '1px solid var(--border)' }}>
                  {data.issues.map((issue) => (
                    <div key={issue.code} style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                        <span className={`badge ${issue.severity === 'BLOCKER' ? 'badge-danger' : 'badge-amber'}`}>{issue.severity}</span>
                        <span className="mono" style={{ fontSize: 12 }}>{issue.code}</span>
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{issue.message}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{issue.remediation}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="card" style={{ maxWidth: 1100 }}>
                <div style={{ padding: '14px 16px', fontWeight: 600 }}>Product / warehouse readiness</div>
                {data.series.length === 0 ? <div className="empty-state"><div className="empty-state-title">No confirmed sales-order lines</div><div className="empty-state-desc">Readiness cannot be evaluated without confirmed demand history.</div></div> : (
                  <div className="table-wrap"><table className="table"><thead><tr><th>Product</th><th>Warehouse</th><th>Confirmed lines</th><th>Dated days</th><th>Missing dates</th><th>Eligibility</th><th>Reason</th></tr></thead><tbody>
                    {data.series.map((row) => (
                      <tr key={`${row.productId}-${row.warehouseId}`}>
                        <td><div>{row.sku}</div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{row.productName}</div></td>
                        <td>{row.warehouseCode}</td><td>{row.measurement.confirmedLineCount}</td><td>{row.measurement.daysWithDemand}</td><td>{row.measurement.missingRequestedDateLineCount}</td><td>{row.eligibility.status}</td><td>{row.eligibility.reason ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody></table></div>
                )}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

