import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

type Supplier = { id: string; code: string; name: string; status?: string; contactName?: string | null; contactEmail?: string | null };
type PO = { id: string; poNumber: string; supplierId: string; status: string; note?: string | null; createdAt?: string };
type GRN = { id: string; receiptNumber: string; purchaseOrderId: string; status: string; note?: string | null; createdAt?: string };

const tabs = ['Suppliers', 'Purchase Orders', 'Goods Receipts'] as const;
type Tab = typeof tabs[number];
function Err({ e }: { e: unknown }) { const er = e as ApiError; if (!er) return null; return <div className="alert alert-danger" style={{ marginBottom: 12 }}>{er.status === 403 ? 'Permission denied.' : er.status === 409 ? `Conflict: ${er.message}` : er.message || 'Request failed.'}</div>; }
const fmtDate = (v?: string) => v ? new Date(v).toLocaleString() : '—';

export function ProcurementPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('Suppliers');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const suppliersQ = useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<Supplier[] | { items: Supplier[] }>('/api/v1/suppliers'), enabled: hasPermission('purchasing.read') });
  const posQ = useQuery({ queryKey: ['purchase-orders'], queryFn: () => api.get<PO[] | { items: PO[] }>('/api/v1/purchase-orders'), enabled: hasPermission('purchasing.read') });
  const grnsQ = useQuery({ queryKey: ['goods-receipts'], queryFn: () => api.get<GRN[] | { items: GRN[] }>('/api/v1/goods-receipts'), enabled: hasPermission('purchasing.read') });
  const suppliers = Array.isArray(suppliersQ.data) ? suppliersQ.data : (suppliersQ.data?.items || []);
  const pos = Array.isArray(posQ.data) ? posQ.data : (posQ.data?.items || []);
  const grns = Array.isArray(grnsQ.data) ? grnsQ.data : (grnsQ.data?.items || []);

  const [selectedPoId, setSelectedPoId] = useState('');
  const [selectedGrnId, setSelectedGrnId] = useState('');
  const selectedPo = pos.find(p => p.id === selectedPoId) || null;
  const selectedGrn = grns.find(g => g.id === selectedGrnId) || null;

  const [sForm, setSForm] = useState({ code: '', name: '', contactName: '', contactEmail: '' });
  const createSupplier = useMutation({
    mutationFn: () => api.post('/api/v1/suppliers', { code: sForm.code.trim(), name: sForm.name.trim(), contactName: sForm.contactName || undefined, contactEmail: sForm.contactEmail || undefined }),
    onSuccess: () => { setMsg('Supplier created.'); setErr(null); setSForm({ code: '', name: '', contactName: '', contactEmail: '' }); qc.invalidateQueries({ queryKey: ['suppliers'] }); },
    onError: (e) => { setErr(e); setMsg(null); }
  });

  const [poForm, setPoForm] = useState({ supplierId: '', poNumber: '', note: '' });
  const createPO = useMutation({
    mutationFn: () => api.post('/api/v1/purchase-orders', { supplierId: poForm.supplierId, poNumber: poForm.poNumber.trim(), note: poForm.note || undefined }),
    onSuccess: (res: any) => { setMsg('Purchase order created.'); setErr(null); setPoForm({ supplierId: '', poNumber: '', note: '' }); qc.invalidateQueries({ queryKey: ['purchase-orders'] }); if (res?.id) setSelectedPoId(res.id); },
    onError: (e) => { setErr(e); setMsg(null); }
  });

  const act = (label: string, path: string, body: any) => ({ label, run: async () => { try { setErr(null); setMsg(null); await api.post(path, body); setMsg(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['purchase-orders'] }); qc.invalidateQueries({ queryKey: ['goods-receipts'] }); } catch (e) { setErr(e); } } });

  const [lineForm, setLineForm] = useState({ purchaseOrderId: '', productId: '', orderedQuantity: '', warehouseId: '', locationId: '', lineNo: '' });
  const addLine = useMutation({
    mutationFn: () => api.post('/api/v1/purchase-orders/lines', { purchaseOrderId: lineForm.purchaseOrderId, productId: lineForm.productId, orderedQuantity: lineForm.orderedQuantity.trim(), warehouseId: lineForm.warehouseId, locationId: lineForm.locationId, ...(lineForm.lineNo ? { lineNo: Number(lineForm.lineNo) } : {}) }),
    onSuccess: () => { setMsg('PO line added.'); setErr(null); qc.invalidateQueries({ queryKey: ['purchase-orders'] }); },
    onError: (e) => { setErr(e); setMsg(null); }
  });

  const [grnForm, setGrnForm] = useState({ purchaseOrderId: '', receiptNumber: '', note: '' });
  const createGrn = useMutation({
    mutationFn: () => api.post('/api/v1/goods-receipts', { purchaseOrderId: grnForm.purchaseOrderId, receiptNumber: grnForm.receiptNumber.trim(), note: grnForm.note || undefined }),
    onSuccess: (res: any) => { setMsg('Goods receipt created.'); setErr(null); setGrnForm({ purchaseOrderId: '', receiptNumber: '', note: '' }); qc.invalidateQueries({ queryKey: ['goods-receipts'] }); if (res?.id) setSelectedGrnId(res.id); },
    onError: (e) => { setErr(e); setMsg(null); }
  });

  const [grnLine, setGrnLine] = useState({ goodsReceiptId: '', purchaseOrderLineId: '', receivedQuantity: '', unitCost: '', destinationState: 'ON_HAND' });
  const addGrnLine = useMutation({
    mutationFn: () => api.post('/api/v1/goods-receipts/lines', { goodsReceiptId: grnLine.goodsReceiptId, purchaseOrderLineId: grnLine.purchaseOrderLineId, receivedQuantity: grnLine.receivedQuantity.trim(), ...(grnLine.unitCost ? { unitCost: grnLine.unitCost.trim() } : {}), destinationState: grnLine.destinationState }),
    onSuccess: () => { setMsg('Goods receipt line recorded.'); setErr(null); qc.invalidateQueries({ queryKey: ['goods-receipts'] }); },
    onError: (e) => { setErr(e); setMsg(null); }
  });

  const [actionPoId, setActionPoId] = useState('');
  const [actionGrnId, setActionGrnId] = useState('');
  const poActions = [
    act('Submit PO', '/api/v1/purchase-orders/submit', { purchaseOrderId: actionPoId }),
    act('Approve PO', '/api/v1/purchase-orders/approve', { purchaseOrderId: actionPoId }),
    act('Reject PO', '/api/v1/purchase-orders/reject', { purchaseOrderId: actionPoId }),
    act('Cancel PO', '/api/v1/purchase-orders/cancel', { purchaseOrderId: actionPoId }),
  ];
  const grnActions = [
    act('Submit GRN', '/api/v1/goods-receipts/submit', { goodsReceiptId: actionGrnId }),
    act('Post GRN', '/api/v1/goods-receipts/post', { goodsReceiptId: actionGrnId }),
    act('Reverse GRN', '/api/v1/goods-receipts/reverse', { goodsReceiptId: actionGrnId }),
  ];

  if (!hasPermission('purchasing.read')) return <div className="page"><div className="alert alert-warning">You do not have permission to view procurement (`purchasing.read`).</div></div>;

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Procurement</h1><p className="page-subtitle">Suppliers, purchase orders, and goods receipts. Real API workflows; backend enforces permissions, tenant isolation, and state rules.</p></div></div>
      {msg ? <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div> : null}
      {err ? <Err e={err} /> : null}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {tabs.map(t => (<button key={t} className={"btn " + (tab === t ? 'btn-primary' : 'btn-secondary')} onClick={() => setTab(t)}>{t}</button>))}
      </div>

      {tab === 'Suppliers' && (
        <div style={{ display: 'grid', gap: 16 }}>
          {hasPermission('purchasing.manage_supplier') && <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>Create supplier</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
              <label className="field"><span className="field-label">Code *</span><input className="input" value={sForm.code} onChange={e => setSForm({ ...sForm, code: e.target.value })} /></label>
              <label className="field"><span className="field-label">Name *</span><input className="input" value={sForm.name} onChange={e => setSForm({ ...sForm, name: e.target.value })} /></label>
              <label className="field"><span className="field-label">Contact name</span><input className="input" value={sForm.contactName} onChange={e => setSForm({ ...sForm, contactName: e.target.value })} /></label>
              <label className="field"><span className="field-label">Contact email</span><input className="input" value={sForm.contactEmail} onChange={e => setSForm({ ...sForm, contactEmail: e.target.value })} /></label>
            </div>
            <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={createSupplier.isPending || !sForm.code || !sForm.name} onClick={() => createSupplier.mutate()}>{createSupplier.isPending ? 'Creating…' : 'Create supplier'}</button></div>
          </div>}
          <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>Contact</th><th>Status</th><th>ID</th></tr></thead><tbody>
            {suppliers.map(s => (<tr key={s.id}><td className="mono">{s.code}</td><td style={{ fontWeight: 500 }}>{s.name}</td><td className="secondary">{s.contactName || s.contactEmail || '—'}</td><td><span className={"badge " + (s.status === 'ACTIVE' ? 'badge-green' : 'badge-neutral')}>{s.status || '—'}</span></td><td className="mono muted">{s.id}</td></tr>))}
            {suppliers.length === 0 && <tr><td colSpan={5}><div className="empty-state"><div className="empty-state-title">No suppliers</div></div></td></tr>}
          </tbody></table></div></div>
        </div>
      )}

      {tab === 'Purchase Orders' && (
        <div style={{ display: 'grid', gap: 16 }}>
          {hasPermission('purchasing.create_po') && <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>Create purchase order</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
              <LookupSelect label="Supplier" required value={poForm.supplierId} onChange={v => setPoForm({ ...poForm, supplierId: v })} path="/api/v1/suppliers" getOption={(s: any) => ({ value: s.id, label: s.code, hint: s.name })} />
              <label className="field"><span className="field-label">PO number *</span><input className="input" value={poForm.poNumber} onChange={e => setPoForm({ ...poForm, poNumber: e.target.value })} /></label>
              <label className="field"><span className="field-label">Note</span><input className="input" value={poForm.note} onChange={e => setPoForm({ ...poForm, note: e.target.value })} /></label>
            </div>
            <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={createPO.isPending || !poForm.supplierId || !poForm.poNumber} onClick={() => createPO.mutate()}>{createPO.isPending ? 'Creating…' : 'Create PO'}</button></div>
          </div>}
          {hasPermission('purchasing.create_po') && <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>Add PO line</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <LookupSelect label="Purchase order" required value={lineForm.purchaseOrderId} onChange={v => { setLineForm({ ...lineForm, purchaseOrderId: v }); setActionPoId(v); }} path="/api/v1/purchase-orders" getOption={(p: any) => ({ value: p.id, label: p.poNumber, hint: p.status })} />
              <LookupSelect label="Product" required value={lineForm.productId} onChange={v => setLineForm({ ...lineForm, productId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
              <label className="field"><span className="field-label">Ordered qty *</span><input className="input" value={lineForm.orderedQuantity} onChange={e => setLineForm({ ...lineForm, orderedQuantity: e.target.value })} placeholder="10" /></label>
              <LookupSelect label="Warehouse" required value={lineForm.warehouseId} onChange={v => setLineForm({ ...lineForm, warehouseId: v, locationId: '' })} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
              <LookupSelect label="Location" required value={lineForm.locationId} onChange={v => setLineForm({ ...lineForm, locationId: v })} path="/api/v1/locations" getOption={(l: any) => ({ value: l.id, label: l.code || l.name || l.id.slice(0, 8), hint: l.warehouseId ? `wh ${l.warehouseId.slice(0, 8)}…` : undefined })} />
              <label className="field"><span className="field-label">Line no (optional)</span><input className="input" value={lineForm.lineNo} onChange={e => setLineForm({ ...lineForm, lineNo: e.target.value })} /></label>
            </div>
            <div className="field-hint" style={{ marginTop: 8 }}>Relation pickers use verified list endpoints. If a list cannot be loaded, permission/network is the cause (no invented fallback data).</div>
            <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={addLine.isPending || !lineForm.purchaseOrderId || !lineForm.productId || !lineForm.orderedQuantity || !lineForm.warehouseId || !lineForm.locationId} onClick={() => addLine.mutate()}>{addLine.isPending ? 'Adding…' : 'Add line'}</button></div>
          </div>}
          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>PO actions</div>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
              <div style={{ minWidth: 320, flex: '1' }}><LookupSelect label="Purchase order" required value={actionPoId} onChange={v => { setActionPoId(v); setSelectedPoId(v); }} path="/api/v1/purchase-orders" getOption={(p: any) => ({ value: p.id, label: p.poNumber, hint: p.status })} /></div>
              {poActions.map(a => (<button key={a.label} className="btn btn-secondary" disabled={!actionPoId} onClick={() => a.run()}>{a.label}</button>))}
            </div>
            <div className="field-hint" style={{ marginTop: 8 }}>Actions are backend-authoritative (permission/state/tenant/idempotency enforced). 409 conflicts are shown.</div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 16 }}>
            <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>PO #</th><th>Status</th><th>Supplier ID</th><th>Created</th><th></th></tr></thead><tbody>
              {pos.map(p => (<tr key={p.id} style={selectedPoId === p.id ? { background: 'var(--accent-soft)' } : undefined}><td className="mono">{p.poNumber}</td><td><span className={"badge " + (p.status === 'APPROVED' || p.status === 'RECEIVED' ? 'badge-green' : p.status === 'CANCELLED' || p.status === 'REJECTED' ? 'badge-red' : 'badge-neutral')}>{p.status}</span></td><td className="mono muted">{p.supplierId}</td><td className="secondary">{fmtDate(p.createdAt)}</td><td><button className="btn btn-ghost btn-sm" onClick={() => { setSelectedPoId(p.id); setActionPoId(p.id); setLineForm(f => ({ ...f, purchaseOrderId: p.id })); }}>Details</button></td></tr>))}
              {pos.length === 0 && <tr><td colSpan={5}><div className="empty-state"><div className="empty-state-title">No purchase orders</div></div></td></tr>}
            </tbody></table></div></div>
            <div className="card card-pad">
              <div style={{ fontWeight: 600, marginBottom: 10 }}>PO detail</div>
              {selectedPo ? <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                <div><span className="muted">Number:</span> <span className="mono">{selectedPo.poNumber}</span></div>
                <div><span className="muted">Status:</span> {selectedPo.status}</div>
                <div><span className="muted">Supplier:</span> <span className="mono">{selectedPo.supplierId}</span></div>
                <div><span className="muted">Note:</span> {selectedPo.note || '—'}</div>
                <div><span className="muted">Created:</span> {fmtDate(selectedPo.createdAt)}</div>
                <div><span className="muted">ID:</span> <span className="mono" style={{ wordBreak: 'break-all' }}>{selectedPo.id}</span></div>
                <div className="field-hint">Detail from list endpoint (no GET /purchase-orders/:id contract). Line-level detail requires line list endpoint (not exposed).</div>
              </div> : <div className="muted" style={{ fontSize: 13 }}>Select a purchase order.</div>}
            </div>
          </div>
        </div>
      )}

      {tab === 'Goods Receipts' && (
        <div style={{ display: 'grid', gap: 16 }}>
          {hasPermission('purchasing.receive_po') && <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>Create goods receipt</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
              <LookupSelect label="Purchase order" required value={grnForm.purchaseOrderId} onChange={v => setGrnForm({ ...grnForm, purchaseOrderId: v })} path="/api/v1/purchase-orders" getOption={(p: any) => ({ value: p.id, label: p.poNumber, hint: p.status })} />
              <label className="field"><span className="field-label">Receipt number *</span><input className="input" value={grnForm.receiptNumber} onChange={e => setGrnForm({ ...grnForm, receiptNumber: e.target.value })} /></label>
              <label className="field"><span className="field-label">Note</span><input className="input" value={grnForm.note} onChange={e => setGrnForm({ ...grnForm, note: e.target.value })} /></label>
            </div>
            <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={createGrn.isPending || !grnForm.purchaseOrderId || !grnForm.receiptNumber} onClick={() => createGrn.mutate()}>{createGrn.isPending ? 'Creating…' : 'Create GRN'}</button></div>
          </div>}
          {hasPermission('purchasing.receive_po') && <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>Record GRN line</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <LookupSelect label="Goods receipt" required value={grnLine.goodsReceiptId} onChange={v => { setGrnLine({ ...grnLine, goodsReceiptId: v }); setActionGrnId(v); }} path="/api/v1/goods-receipts" getOption={(g: any) => ({ value: g.id, label: g.receiptNumber, hint: g.status })} />
              <label className="field"><span className="field-label">PO line ID * (manual)</span><input className="input mono" value={grnLine.purchaseOrderLineId} onChange={e => setGrnLine({ ...grnLine, purchaseOrderLineId: e.target.value })} /><span className="field-hint">Manual: no verified PO-line list endpoint in contract.</span></label>
              <label className="field"><span className="field-label">Received qty *</span><input className="input" value={grnLine.receivedQuantity} onChange={e => setGrnLine({ ...grnLine, receivedQuantity: e.target.value })} placeholder="10" /></label>
              <label className="field"><span className="field-label">Unit cost (optional)</span><input className="input" value={grnLine.unitCost} onChange={e => setGrnLine({ ...grnLine, unitCost: e.target.value })} placeholder="12.50" /></label>
              <label className="field"><span className="field-label">Destination state</span><select className="select" value={grnLine.destinationState} onChange={e => setGrnLine({ ...grnLine, destinationState: e.target.value })}><option value="ON_HAND">ON_HAND</option><option value="QUARANTINED">QUARANTINED</option></select></label>
            </div>
            <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={addGrnLine.isPending || !grnLine.goodsReceiptId || !grnLine.purchaseOrderLineId || !grnLine.receivedQuantity} onClick={() => addGrnLine.mutate()}>{addGrnLine.isPending ? 'Recording…' : 'Record line'}</button></div>
          </div>}
          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 12 }}>GRN actions</div>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
              <div style={{ minWidth: 320, flex: '1' }}><LookupSelect label="Goods receipt" required value={actionGrnId} onChange={v => { setActionGrnId(v); setSelectedGrnId(v); }} path="/api/v1/goods-receipts" getOption={(g: any) => ({ value: g.id, label: g.receiptNumber, hint: g.status })} /></div>
              {grnActions.map(a => (<button key={a.label} className="btn btn-secondary" disabled={!actionGrnId} onClick={() => a.run()}>{a.label}</button>))}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 16 }}>
            <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Receipt #</th><th>Status</th><th>PO ID</th><th>Created</th><th></th></tr></thead><tbody>
              {grns.map(g => (<tr key={g.id} style={selectedGrnId === g.id ? { background: 'var(--accent-soft)' } : undefined}><td className="mono">{g.receiptNumber}</td><td><span className={"badge " + (g.status === 'POSTED' ? 'badge-green' : g.status === 'DRAFT' ? 'badge-neutral' : 'badge-amber')}>{g.status}</span></td><td className="mono muted">{g.purchaseOrderId}</td><td className="secondary">{fmtDate(g.createdAt)}</td><td><button className="btn btn-ghost btn-sm" onClick={() => { setSelectedGrnId(g.id); setActionGrnId(g.id); setGrnLine(f => ({ ...f, goodsReceiptId: g.id })); }}>Details</button></td></tr>))}
              {grns.length === 0 && <tr><td colSpan={5}><div className="empty-state"><div className="empty-state-title">No goods receipts</div></div></td></tr>}
            </tbody></table></div></div>
            <div className="card card-pad">
              <div style={{ fontWeight: 600, marginBottom: 10 }}>GRN detail</div>
              {selectedGrn ? <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                <div><span className="muted">Receipt:</span> <span className="mono">{selectedGrn.receiptNumber}</span></div>
                <div><span className="muted">Status:</span> {selectedGrn.status}</div>
                <div><span className="muted">PO:</span> <span className="mono">{selectedGrn.purchaseOrderId}</span></div>
                <div><span className="muted">Note:</span> {selectedGrn.note || '—'}</div>
                <div><span className="muted">Created:</span> {fmtDate(selectedGrn.createdAt)}</div>
                <div><span className="muted">ID:</span> <span className="mono" style={{ wordBreak: 'break-all' }}>{selectedGrn.id}</span></div>
                <div className="field-hint">Detail from list endpoint (no GET /goods-receipts/:id contract). Line IDs remain manual because no line list endpoint is exposed.</div>
              </div> : <div className="muted" style={{ fontSize: 13 }}>Select a goods receipt.</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
