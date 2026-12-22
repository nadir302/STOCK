import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

type Bom = { id: string; bomNumber: string; productId: string; status: string; outputQuantity: string };
type Order = { id: string; orderNumber: string; bomId: string; status: string; destinationWarehouseId: string };

const tabs = ['BOMs', 'Production Orders', 'Post / Reverse'] as const;
type Tab = typeof tabs[number];

function showErr(e: unknown): string {
  const er = e as ApiError;
  if (!er) return 'Request failed.';
  if (er.status === 403) return 'Permission denied. Your role does not allow this action.';
  if (er.status === 409) {
    const msg = er.message || 'Conflict.';
    if (msg.toLowerCase().includes('cost basis') || msg.toLowerCase().includes('production_cost_basis')) {
      return `Posting blocked (I1-A cost-basis rule): ${msg}. Set a valid ProductCost (averageCost >= 0, row present) for each consumed component before posting. No stock/cost/status was changed.`;
    }
    return `Conflict (409): ${msg}`;
  }
  if (er.status === 400) return `Validation error: ${er.message}`;
  return er.message || 'Request failed.';
}

export function ManufacturingPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('BOMs');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); };
  const bad = (e: unknown) => { setErr(showErr(e)); setMsg(null); };

  const bomsQ = useQuery({ queryKey: ['boms'], queryFn: () => api.get<Bom[] | { items: Bom[] }>('/api/v1/manufacturing/boms'), enabled: hasPermission('manufacturing.read') });
  const ordersQ = useQuery({ queryKey: ['mfg-orders'], queryFn: () => api.get<Order[] | { items: Order[] }>('/api/v1/manufacturing/orders'), enabled: hasPermission('manufacturing.read') });
  const boms = Array.isArray(bomsQ.data) ? bomsQ.data : (bomsQ.data?.items || []);
  const orders = Array.isArray(ordersQ.data) ? ordersQ.data : (ordersQ.data?.items || []);

  const [selectedBomId, setSelectedBomId] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const selectedBom = boms.find(b => b.id === selectedBomId) || null;
  const selectedOrder = orders.find(o => o.id === selectedOrderId) || null;

  const [bom, setBom] = useState({ bomNumber: '', productId: '', outputQuantity: '1', note: '' });
  const createBom = useMutation({ mutationFn: () => api.post('/api/v1/manufacturing/boms', { bomNumber: bom.bomNumber.trim(), productId: bom.productId.trim(), outputQuantity: bom.outputQuantity.trim(), note: bom.note || undefined }), onSuccess: (res: any) => { ok('BOM created (DRAFT).'); setBom({ bomNumber: '', productId: '', outputQuantity: '1', note: '' }); qc.invalidateQueries({ queryKey: ['boms'] }); if (res?.id) setSelectedBomId(res.id); }, onError: bad });
  const [line, setLine] = useState({ bomId: '', componentProductId: '', quantity: '', lineNo: '1' });
  const addLine = useMutation({ mutationFn: () => api.post('/api/v1/manufacturing/boms/lines', { bomId: line.bomId.trim(), componentProductId: line.componentProductId.trim(), quantity: line.quantity.trim(), lineNo: Number(line.lineNo || '1') }), onSuccess: () => { ok('BOM line added.'); qc.invalidateQueries({ queryKey: ['boms'] }); }, onError: bad });
  const [bomActionId, setBomActionId] = useState('');
  const actBom = (label: string, path: string) => api.post(path, { bomId: bomActionId.trim() }).then(() => { ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['boms'] }); }).catch(bad);

  const [mo, setMo] = useState({ orderNumber: '', bomId: '', destinationWarehouseId: '', destinationLocationId: '', outputLotId: '', destinationState: 'ON_HAND', note: '' });
  const createOrder = useMutation({ mutationFn: () => api.post('/api/v1/manufacturing/orders', { orderNumber: mo.orderNumber.trim(), bomId: mo.bomId.trim(), destinationWarehouseId: mo.destinationWarehouseId.trim(), destinationLocationId: mo.destinationLocationId.trim(), ...(mo.outputLotId ? { outputLotId: mo.outputLotId.trim() } : {}), destinationState: mo.destinationState, ...(mo.note ? { note: mo.note } : {}) }), onSuccess: (res: any) => { ok('Production order created.'); qc.invalidateQueries({ queryKey: ['mfg-orders'] }); if (res?.id) setSelectedOrderId(res.id); }, onError: bad });
  const [comp, setComp] = useState({ orderId: '', componentProductId: '', quantity: '', sourceWarehouseId: '', sourceLocationId: '', lotId: '', lineNo: '1' });
  const addComp = useMutation({ mutationFn: () => api.post('/api/v1/manufacturing/orders/components', { orderId: comp.orderId.trim(), componentProductId: comp.componentProductId.trim(), quantity: comp.quantity.trim(), sourceWarehouseId: comp.sourceWarehouseId.trim(), sourceLocationId: comp.sourceLocationId.trim(), ...(comp.lotId ? { lotId: comp.lotId.trim() } : {}), lineNo: Number(comp.lineNo || '1') }), onSuccess: () => { ok('Production component recorded.'); qc.invalidateQueries({ queryKey: ['mfg-orders'] }); }, onError: bad });

  const [postOrderId, setPostOrderId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const runOrder = async (label: string, path: string) => {
    if (busy) return;
    setBusy(label); setErr(null); setMsg(null);
    try { await api.post(path, { orderId: postOrderId.trim() }); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['mfg-orders'] }); }
    catch (e) { bad(e); }
    finally { setBusy(null); }
  };

  if (!hasPermission('manufacturing.read')) return <div className="page"><div className="alert alert-warning">You do not have permission to view manufacturing (`manufacturing.read`).</div></div>;

  const canManageBom = hasPermission('manufacturing.manage_bom');
  const canManageProd = hasPermission('manufacturing.manage_production');
  const canPost = hasPermission('manufacturing.manage_production') && hasPermission('inventory.create_movement');

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Manufacturing</h1><p className="page-subtitle">Bills of materials and production orders. Posting is backend-authoritative; missing/invalid component cost basis is blocked (I1-A).</p></div></div>
      {msg ? <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div> : null}
      {err ? <div className="alert alert-danger" style={{ marginBottom: 12, whiteSpace: 'pre-wrap' }}>{err}</div> : null}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>{tabs.map(t => (<button key={t} className={"btn " + (tab === t ? 'btn-primary' : 'btn-secondary')} onClick={() => setTab(t)}>{t}</button>))}</div>

      {tab === 'BOMs' && (<div style={{ display: 'grid', gap: 16 }}>
        {canManageBom && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Create BOM</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <label className="field"><span className="field-label">BOM number *</span><input className="input" value={bom.bomNumber} onChange={e => setBom({ ...bom, bomNumber: e.target.value })} /></label>
            <LookupSelect label="Finished product" required value={bom.productId} onChange={v => setBom({ ...bom, productId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
            <label className="field"><span className="field-label">Output quantity *</span><input className="input" value={bom.outputQuantity} onChange={e => setBom({ ...bom, outputQuantity: e.target.value })} /></label>
            <label className="field"><span className="field-label">Note</span><input className="input" value={bom.note} onChange={e => setBom({ ...bom, note: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={createBom.isPending || !bom.bomNumber || !bom.productId || !bom.outputQuantity} onClick={() => createBom.mutate()}>{createBom.isPending ? 'Creating…' : 'Create BOM'}</button></div>
        </div>}
        {canManageBom && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Add BOM line</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <LookupSelect label="BOM" required value={line.bomId} onChange={v => { setLine({ ...line, bomId: v }); setBomActionId(v); setSelectedBomId(v); }} path="/api/v1/manufacturing/boms" getOption={(b: any) => ({ value: b.id, label: b.bomNumber, hint: b.status })} />
            <LookupSelect label="Component product" required value={line.componentProductId} onChange={v => setLine({ ...line, componentProductId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
            <label className="field"><span className="field-label">Quantity *</span><input className="input" value={line.quantity} onChange={e => setLine({ ...line, quantity: e.target.value })} /></label>
            <label className="field"><span className="field-label">Line no</span><input className="input" value={line.lineNo} onChange={e => setLine({ ...line, lineNo: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={addLine.isPending || !line.bomId || !line.componentProductId || !line.quantity} onClick={() => addLine.mutate()}>{addLine.isPending ? 'Adding…' : 'Add line'}</button></div>
        </div>}
        {canManageBom && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>BOM actions</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
            <div style={{ minWidth: 320, flex: '1' }}><LookupSelect label="BOM" required value={bomActionId} onChange={v => { setBomActionId(v); setSelectedBomId(v); }} path="/api/v1/manufacturing/boms" getOption={(b: any) => ({ value: b.id, label: b.bomNumber, hint: b.status })} /></div>
            <button className="btn btn-secondary" disabled={!bomActionId} onClick={() => actBom('Activate BOM', '/api/v1/manufacturing/boms/activate')}>Activate</button>
            <button className="btn btn-secondary" disabled={!bomActionId} onClick={() => actBom('Archive BOM', '/api/v1/manufacturing/boms/archive')}>Archive</button>
          </div>
        </div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 16 }}>
          <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>BOM #</th><th>Status</th><th>Output qty</th><th>Product ID</th><th></th></tr></thead><tbody>
            {boms.map(b => (<tr key={b.id} style={selectedBomId === b.id ? { background: 'var(--accent-soft)' } : undefined}><td className="mono">{b.bomNumber}</td><td><span className={"badge " + (b.status === 'ACTIVE' ? 'badge-green' : b.status === 'ARCHIVED' ? 'badge-neutral' : 'badge-amber')}>{b.status}</span></td><td className="mono">{b.outputQuantity}</td><td className="mono muted">{b.productId}</td><td><button className="btn btn-ghost btn-sm" onClick={() => { setSelectedBomId(b.id); setBomActionId(b.id); setLine(l => ({ ...l, bomId: b.id })); }}>Details</button></td></tr>))}
            {boms.length === 0 && <tr><td colSpan={5}><div className="empty-state"><div className="empty-state-title">No BOMs</div></div></td></tr>}
          </tbody></table></div></div>
          <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 10 }}>BOM detail</div>
            {selectedBom ? <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
              <div><span className="muted">BOM:</span> <span className="mono">{selectedBom.bomNumber}</span></div>
              <div><span className="muted">Status:</span> {selectedBom.status}</div>
              <div><span className="muted">Output qty:</span> {selectedBom.outputQuantity}</div>
              <div><span className="muted">Product:</span> <span className="mono">{selectedBom.productId}</span></div>
              <div><span className="muted">ID:</span> <span className="mono" style={{ wordBreak: 'break-all' }}>{selectedBom.id}</span></div>
              <div className="field-hint">Detail from list endpoint (no GET /manufacturing/boms/:id contract). Line list endpoint not exposed; line IDs remain manual where needed.</div>
            </div> : <div className="muted" style={{ fontSize: 13 }}>Select a BOM.</div>}
          </div>
        </div>
      </div>)}

      {tab === 'Production Orders' && (<div style={{ display: 'grid', gap: 16 }}>
        {canManageProd && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Create production order</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <label className="field"><span className="field-label">Order number *</span><input className="input" value={mo.orderNumber} onChange={e => setMo({ ...mo, orderNumber: e.target.value })} /></label>
            <LookupSelect label="BOM" required value={mo.bomId} onChange={v => setMo({ ...mo, bomId: v })} path="/api/v1/manufacturing/boms" getOption={(b: any) => ({ value: b.id, label: b.bomNumber, hint: b.status })} />
            <LookupSelect label="Destination warehouse" required value={mo.destinationWarehouseId} onChange={v => setMo({ ...mo, destinationWarehouseId: v, destinationLocationId: '' })} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
            <LookupSelect label="Destination location" required value={mo.destinationLocationId} onChange={v => setMo({ ...mo, destinationLocationId: v })} path="/api/v1/locations" getOption={(l: any) => ({ value: l.id, label: l.code || l.name || l.id.slice(0, 8), hint: l.warehouseId ? `wh ${l.warehouseId.slice(0, 8)}…` : undefined })} />
            <label className="field"><span className="field-label">Destination state</span><select className="select" value={mo.destinationState} onChange={e => setMo({ ...mo, destinationState: e.target.value })}><option value="ON_HAND">ON_HAND</option><option value="QUARANTINED">QUARANTINED</option></select></label>
            <label className="field"><span className="field-label">Output lot ID (optional, manual)</span><input className="input mono" value={mo.outputLotId} onChange={e => setMo({ ...mo, outputLotId: e.target.value })} /><span className="field-hint">Manual: no lot picker endpoint wired in this screen.</span></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={createOrder.isPending || !mo.orderNumber || !mo.bomId || !mo.destinationWarehouseId || !mo.destinationLocationId} onClick={() => createOrder.mutate()}>{createOrder.isPending ? 'Creating…' : 'Create order'}</button></div>
        </div>}
        {canManageProd && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Record component consumption</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
            <LookupSelect label="Production order" required value={comp.orderId} onChange={v => { setComp({ ...comp, orderId: v }); setPostOrderId(v); setSelectedOrderId(v); }} path="/api/v1/manufacturing/orders" getOption={(o: any) => ({ value: o.id, label: o.orderNumber, hint: o.status })} />
            <LookupSelect label="Component product" required value={comp.componentProductId} onChange={v => setComp({ ...comp, componentProductId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
            <label className="field"><span className="field-label">Quantity *</span><input className="input" value={comp.quantity} onChange={e => setComp({ ...comp, quantity: e.target.value })} /></label>
            <LookupSelect label="Source warehouse" required value={comp.sourceWarehouseId} onChange={v => setComp({ ...comp, sourceWarehouseId: v, sourceLocationId: '' })} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
            <LookupSelect label="Source location" required value={comp.sourceLocationId} onChange={v => setComp({ ...comp, sourceLocationId: v })} path="/api/v1/locations" getOption={(l: any) => ({ value: l.id, label: l.code || l.name || l.id.slice(0, 8), hint: l.warehouseId ? `wh ${l.warehouseId.slice(0, 8)}…` : undefined })} />
            <label className="field"><span className="field-label">Lot ID (optional, manual)</span><input className="input mono" value={comp.lotId} onChange={e => setComp({ ...comp, lotId: e.target.value })} /><span className="field-hint">Manual: no lot picker endpoint wired in this screen.</span></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={addComp.isPending || !comp.orderId || !comp.componentProductId || !comp.quantity || !comp.sourceWarehouseId || !comp.sourceLocationId} onClick={() => addComp.mutate()}>{addComp.isPending ? 'Recording…' : 'Record component'}</button></div>
        </div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 16 }}>
          <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Order #</th><th>Status</th><th>BOM ID</th><th></th></tr></thead><tbody>
            {orders.map(o => (<tr key={o.id} style={selectedOrderId === o.id ? { background: 'var(--accent-soft)' } : undefined}><td className="mono">{o.orderNumber}</td><td><span className={"badge " + (o.status === 'POSTED' ? 'badge-green' : o.status === 'REVERSED' ? 'badge-red' : 'badge-neutral')}>{o.status}</span></td><td className="mono muted">{o.bomId}</td><td><button className="btn btn-ghost btn-sm" onClick={() => { setSelectedOrderId(o.id); setPostOrderId(o.id); setComp(c => ({ ...c, orderId: o.id })); }}>Details</button></td></tr>))}
            {orders.length === 0 && <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No production orders</div></div></td></tr>}
          </tbody></table></div></div>
          <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 10 }}>Order detail</div>
            {selectedOrder ? <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
              <div><span className="muted">Order:</span> <span className="mono">{selectedOrder.orderNumber}</span></div>
              <div><span className="muted">Status:</span> {selectedOrder.status}</div>
              <div><span className="muted">BOM:</span> <span className="mono">{selectedOrder.bomId}</span></div>
              <div><span className="muted">Destination WH:</span> <span className="mono">{selectedOrder.destinationWarehouseId}</span></div>
              <div><span className="muted">ID:</span> <span className="mono" style={{ wordBreak: 'break-all' }}>{selectedOrder.id}</span></div>
              <div className="field-hint">Detail from list endpoint (no GET /manufacturing/orders/:id contract).</div>
            </div> : <div className="muted" style={{ fontSize: 13 }}>Select a production order.</div>}
          </div>
        </div>
      </div>)}

      {tab === 'Post / Reverse' && (<div className="card card-pad" style={{ maxWidth: 920 }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>Post or reverse a production order</div>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16, lineHeight: 1.7 }}>Posting consumes recorded components and receives finished output. Backend enforces idempotency, tenant isolation, permissions, and business state. <strong>I1-A:</strong> if a component has no valid ProductCost basis (missing row or null/negative average cost), posting is blocked with a 409 conflict and no partial side effects are committed.</p>
        <LookupSelect label="Production order" required value={postOrderId} onChange={v => { setPostOrderId(v); setSelectedOrderId(v); }} path="/api/v1/manufacturing/orders" getOption={(o: any) => ({ value: o.id, label: o.orderNumber, hint: o.status })} />
        <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" disabled={!postOrderId || !!busy || !canPost} onClick={() => runOrder('Post production order', '/api/v1/manufacturing/orders/post')}>{busy === 'Post production order' ? 'Posting…' : 'Post order'}</button>
          <button className="btn btn-danger" disabled={!postOrderId || !!busy || !canPost} onClick={() => { if (confirm('Reverse this posted production order? Backend will enforce state/permission rules.')) runOrder('Reverse production order', '/api/v1/manufacturing/orders/reverse'); }}>Reverse order</button>
        </div>
        {!canPost && <div className="field-hint" style={{ marginTop: 10 }}>Requires `manufacturing.manage_production` and `inventory.create_movement`.</div>}
        <div className="alert alert-warning" style={{ marginTop: 16 }}>If you see a cost-basis conflict, create/update the ProductCost record for the affected component (authorized admin/catalog workflow) with a valid average cost, then retry posting. Do not expect the UI to bypass this rule.</div>
      </div>)}
    </div>
  );
}
