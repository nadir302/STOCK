import { AssistantService } from './assistant.service.js';

const jest = import.meta.jest;

describe('AssistantService', () => {
  const originalFetch = global.fetch;
  beforeEach(() => { (global as any).fetch = jest.fn(); });
  afterEach(() => { (global as any).fetch = originalFetch; });

  it('returns degraded fallback when Ollama is unavailable but tools run', async () => {
    (global.fetch as any).mockRejectedValue(new Error('connect failed'));
    const svc = new AssistantService({ product: { findMany: jest.fn(async () => []) } } as any, {
      stockRisk: jest.fn(async () => ({ summary: { lowStockRiskCount: 1 }, policyBoundary: { message: 'x' }, items: [] })),
      reorderSuggestions: jest.fn(async () => ({ summary: {}, policyBoundary: {}, items: [] })),
      readiness: jest.fn(async () => ({ meta: {}, summary: {}, policyBoundary: {}, issues: [] })),
    } as any, {} as any);
    const res: any = await svc.chat({ organizationId: 'org', userId: 'u', permissions: ['reports.read'] } as any, { message: 'show stock risk' });
    expect(res.status).toBe('DEGRADED');
    expect(res.toolCalls[0].name).toBe('stock_risk_summary');
    expect(res.llm.used).toBe(false);
    expect(String(res.answer)).toContain('Local LLM summarization unavailable');
  });

  it('uses Ollama summary when available', async () => {
    (global.fetch as any).mockResolvedValue({ ok: true, json: async () => ({ response: 'Résumé: risque faible.' }) });
    const svc = new AssistantService({} as any, {
      stockRisk: jest.fn(async () => ({ summary: { lowStockRiskCount: 0 }, policyBoundary: { message: 'ok' }, items: [] })),
      reorderSuggestions: jest.fn(), readiness: jest.fn(),
    } as any, {} as any);
    const res: any = await svc.chat({ organizationId: 'org', userId: 'u', permissions: ['reports.read'] } as any, { message: 'risque stock' });
    expect(res.status).toBe('OK');
    expect(res.answer).toContain('Résumé');
    expect(res.llm.used).toBe(true);
  });

  it('returns NO_TOOL_MATCH for unknown question', async () => {
    const svc = new AssistantService({} as any, {} as any, {} as any);
    const res: any = await svc.chat({ organizationId: 'org', userId: 'u', permissions: ['reports.read'] } as any, { message: 'hello' });
    expect(res.status).toBe('NO_TOOL_MATCH');
    expect(String(res.answer)).toMatch(/lecture seule/);
  });

  it('routes delivery/goods receipt question to read-only tools', async () => {
    (global.fetch as any).mockResolvedValue({ ok: true, json: async () => ({ response: 'Deliveries ok.' }) });
    const svc = new AssistantService({
      goodsReceipt: { findMany: jest.fn(async () => [{ receiptNumber: 'GR-1', status: 'POSTED', createdAt: new Date('2027-01-01'), postedAt: new Date('2027-01-01'), purchaseOrder: { poNumber: 'PO-1' } }]) },
      deliveryShipment: { findMany: jest.fn(async () => [{ status: 'DELIVERED', createdAt: new Date('2027-01-01'), dispatchedAt: null, deliveredAt: new Date('2027-01-02'), salesShipment: { shipmentNumber: 'SHP-1' } }]) },
      salesShipment: { findMany: jest.fn(async () => []) },
    } as any, { anomalySignals: jest.fn(), stockRisk: jest.fn(async()=>({summary:{},policyBoundary:{},items:[]})), reorderSuggestions: jest.fn(async()=>({summary:{},policyBoundary:{},items:[]})), readiness: jest.fn(async()=>({meta:{},summary:{},policyBoundary:{},issues:[]})) } as any, {} as any);
    const res: any = await svc.chat({ organizationId: 'org', userId: 'u', permissions: ['sales.read','purchasing.read','reports.read'] } as any, { message: 'Show recent deliveries and goods receipts' });
    const names = res.toolCalls.map((t: any) => t.name);
    expect(names).toContain('deliveries_summary');
    expect(names).toContain('goods_receipts_summary');
    expect(res.toolCalls.every((t:any)=>t.ok)).toBe(true);
  });

  it('routes anomaly question to intelligence_signals_summary tool (read-only)', async () => {
    (global.fetch as any).mockResolvedValue({ ok: true, json: async () => ({ response: 'Aucune anomalie critique.' }) });
    const anomalySignals = jest.fn(async () => ({
      meta: { advisoryOnly: true },
      inventoryAnomalies: { count: 1, items: [{ type: 'NEGATIVE_AVAILABLE_BALANCE', sku: 'SKU-1' }] },
      procurementIntelligence: { delayedOpenPurchaseOrders: [], priceVariations: [], poStatusSummary: [] },
      manufacturingIntelligence: { productionStatusSummary: [], recentProductionOrders: [] },
      limitations: [],
    }));
    const svc = new AssistantService({} as any, {
      anomalySignals,
      stockRisk: jest.fn(async () => ({})),
      reorderSuggestions: jest.fn(async () => ({})),
      readiness: jest.fn(async () => ({})),
    } as any, {} as any);
    const res: any = await svc.chat({ organizationId: 'org', userId: 'u', permissions: ['reports.read'] } as any, { message: 'show inventory anomalies and delayed purchase orders' });
    expect(res.toolCalls.some((t: any) => t.name === 'intelligence_signals_summary' && t.ok === true)).toBe(true);
    expect(anomalySignals).toHaveBeenCalled();
    expect(res.status).toBe('OK');
  });
});
