import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

const tabs = ['Customers', 'Sales Orders', 'Shipments'] as const;
type Tab = typeof tabs[number];
function em(e: unknown) { const er = e as ApiError; return er?.status === 403 ? 'Permission denied.' : er?.status === 409 ? `Conflict: ${er?.message}` : (er?.message || 'Request failed.'); }

export function SalesPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('Customers');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); };
  const bad = (e: unknown) => { setErr(em(e)); setMsg(null); };
  const canRead = hasPermission('sales.read');

  const customersQ = useQuery({ queryKey: ['customers'], queryFn: () => api.get<any[]>('/api/v1/customers'), enabled: canRead });
  const ordersQ = useQuery({ queryKey: ['sales-orders'], queryFn: () => api.get<any[]>('/api/v1/sales-orders'), enabled: canRead });
  const shipsQ = useQuery({ queryKey: ['sales-shipments'], queryFn: () => api.get<any[]>('/api/v1/sales-shipments'), enabled: canRead });
  const rows = (q: any) => Array.isArray(q.data) ? q.data : (q.data?.items || []);

  const [cust, setCust] = useState({ code: '', name: '', email: '' });
  const mCust = useMutation({ mutationFn: () => api.post('/api/v1/customers', { code: cust.code.trim(), name: cust.name.trim(), ...(cust.email ? { email: cust.email.trim() } : {}) }), onSuccess: () => { ok('Customer created.'); setCust({ code: '', name: '', email: '' }); qc.invalidateQueries({ queryKey: ['customers'] }); }, onError: bad });

  const [so, setSo] = useState({ customerId: '', orderNumber: '', note: '' });
  const [soLine, setSoLine] = useState({ salesOrderId: '', productId: '', quantity: '', unitPrice: '' });
  const [soActionId, setSoActionId] = useState('');
  const mSo = useMutation({ mutationFn: () => api.post('/api/v1/sales-orders', { customerId: so.customerId, orderNumber: so.orderNumber.trim(), ...(so.note ? { note: so.note } : {}) }), onSuccess: (r: any) => { ok('Sales order created.'); qc.invalidateQueries({ queryKey: ['sales-orders'] }); if (r?.id) setSoActionId(r.id); }, onError: bad });
  // Sales-order line creation endpoint is not present in backend/OpenAPI (verified). No fake call.
  const soAct = async (label: string, path: string) => { if (busy) return; setBusy(label); try { await api.post(path, { salesOrderId: soActionId }); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['sales-orders'] }); } catch (e) { bad(e); } finally { setBusy(null); } };

  const [sh, setSh] = useState({ salesOrderId: '', shipmentNumber: '' });
  const [shLine, setShLine] = useState({ shipmentId: '', salesOrderLineId: '', shippedQuantity: '', sourceState: 'ON_HAND', note: '' });
  const [shActionId, setShActionId] = useState('');
  const mSh = useMutation({ mutationFn: () => api.post('/api/v1/sales-shipments', { salesOrderId: sh.salesOrderId, shipmentNumber: sh.shipmentNumber.trim() }), onSuccess: (r: any) => { ok('Shipment created.'); qc.invalidateQueries({ queryKey: ['sales-shipments'] }); if (r?.id) setShActionId(r.id); }, onError: bad });
  const mShLine = useMutation({ mutationFn: () => api.post('/api/v1/sales-shipments/lines', { shipmentId: shLine.shipmentId, salesOrderLineId: shLine.salesOrderLineId, shippedQuantity: shLine.shippedQuantity.trim(), sourceState: shLine.sourceState as 'ON_HAND'|'QUARANTINED', ...(shLine.note.trim()?{note:shLine.note.trim()}:{}) }), onSuccess: () => { ok('Shipment line added.'); qc.invalidateQueries({ queryKey: ['sales-shipments'] }); }, onError: bad });
  const shAct = async (label: string, path: string) => { if (busy) return; setBusy(label); try { await api.post(path, { salesShipmentId: shActionId }); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['sales-shipments'] }); } catch (e) { bad(e); } finally { setBusy(null); } };

  if (!canRead) return <div className="page"><div className="alert alert-warning">Missing `sales.read` permission.</div></div>;

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Sales</h1><p className="page-subtitle">Customers, sales orders, shipments, and supplier returns (approved backend scope).</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>{tabs.map(t => <button key={t} className={"btn " + (tab === t ? 'btn-primary' : 'btn-secondary')} onClick={() => setTab(t)}>{t}</button>)}</div>

      {tab === 'Customers' && <div style={{ display: 'grid', gap: 16 }}>
        {hasPermission('sales.manage_customers') && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Create customer</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <label className="field"><span className="field-label">Code *</span><input className="input" value={cust.code} onChange={e => setCust({ ...cust, code: e.target.value })} /></label>
            <label className="field"><span className="field-label">Name *</span><input className="input" value={cust.name} onChange={e => setCust({ ...cust, name: e.target.value })} /></label>
            <label className="field"><span className="field-label">Email</span><input className="input" value={cust.email} onChange={e => setCust({ ...cust, email: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={mCust.isPending || !cust.code || !cust.name} onClick={() => mCust.mutate()}>Create customer</button></div>
        </div>}
        <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>Email</th><th>ID</th></tr></thead><tbody>
          {rows(customersQ).map((c: any) => <tr key={c.id}><td className="mono">{c.code}</td><td>{c.name}</td><td className="secondary">{c.email || '—'}</td><td className="mono muted">{c.id}</td></tr>)}
          {rows(customersQ).length === 0 && <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No customers</div></div></td></tr>}
        </tbody></table></div></div>
      </div>}

      {tab === 'Sales Orders' && <div style={{ display: 'grid', gap: 16 }}>
        {hasPermission('sales.manage_orders') && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Create sales order</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <LookupSelect label="Customer" required value={so.customerId} onChange={v => setSo({ ...so, customerId: v })} path="/api/v1/customers" getOption={(c: any) => ({ value: c.id, label: c.code, hint: c.name })} />
            <label className="field"><span className="field-label">Order number *</span><input className="input" value={so.orderNumber} onChange={e => setSo({ ...so, orderNumber: e.target.value })} /></label>
            <label className="field"><span className="field-label">Note</span><input className="input" value={so.note} onChange={e => setSo({ ...so, note: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={mSo.isPending || !so.customerId || !so.orderNumber} onClick={() => mSo.mutate()}>Create order</button></div>
        </div>}
        {hasPermission('sales.manage_orders') && <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Add sales order line</div>
          <div className="alert alert-warning" style={{ marginBottom: 12 }}>Blocked by backend contract gap: no supported `POST /api/v1/sales-orders/lines` endpoint/DTO found in backend or OpenAPI. Action disabled (no fake call).</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
            <LookupSelect label="Sales order" required value={soLine.salesOrderId} onChange={v => { setSoLine({ ...soLine, salesOrderId: v }); setSoActionId(v); }} path="/api/v1/sales-orders" getOption={(o: any) => ({ value: o.id, label: o.orderNumber, hint: o.status })} />
            <LookupSelect label="Product" required value={soLine.productId} onChange={v => setSoLine({ ...soLine, productId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
            <label className="field"><span className="field-label">Quantity *</span><input className="input" value={soLine.quantity} onChange={e => setSoLine({ ...soLine, quantity: e.target.value })} /></label>
            <label className="field"><span className="field-label">Unit price</span><input className="input" value={soLine.unitPrice} onChange={e => setSoLine({ ...soLine, unitPrice: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-secondary" disabled title="Missing backend endpoint contract">Add line (blocked)</button></div>
        </div>}
        <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Order actions</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
            <div style={{ minWidth: 320, flex: '1' }}><LookupSelect label="Sales order" required value={soActionId} onChange={setSoActionId} path="/api/v1/sales-orders" getOption={(o: any) => ({ value: o.id, label: o.orderNumber, hint: o.status })} /></div>
            <button className="btn btn-secondary" disabled={!soActionId || !!busy} onClick={() => soAct('Submit SO', '/api/v1/sales-orders/submit')}>{busy==='Submit SO'?'Submitting…':'Submit'}</button>
            <button className="btn btn-secondary" disabled={!soActionId || !!busy} onClick={() => soAct('Approve SO', '/api/v1/sales-orders/approve')}>{busy==='Approve SO'?'Approving…':'Approve'}</button>
            <button className="btn btn-secondary" disabled={!soActionId || !!busy} onClick={() => soAct('Reject SO', '/api/v1/sales-orders/reject')}>{busy==='Reject SO'?'Rejecting…':'Reject'}</button>
            <button className="btn btn-danger" disabled={!soActionId || !!busy} onClick={() => soAct('Cancel SO', '/api/v1/sales-orders/cancel')}>{busy==='Cancel SO'?'Cancelling…':'Cancel'}</button>
          </div>
        </div>
        <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Order #</th><th>Status</th><th>Customer</th><th>ID</th></tr></thead><tbody>
          {rows(ordersQ).map((o: any) => <tr key={o.id}><td className="mono">{o.orderNumber}</td><td><span className="badge badge-neutral">{o.status}</span></td><td className="mono muted">{o.customerId}</td><td className="mono muted">{o.id}</td></tr>)}
          {rows(ordersQ).length === 0 && <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No sales orders</div></div></td></tr>}
        </tbody></table></div></div>
      </div>}

      {tab === 'Shipments' && <div style={{ display: 'grid', gap: 16 }}>
        <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Create sales shipment</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <LookupSelect label="Sales order" required value={sh.salesOrderId} onChange={v => setSh({ ...sh, salesOrderId: v })} path="/api/v1/sales-orders" getOption={(o: any) => ({ value: o.id, label: o.orderNumber, hint: o.status })} />
            <label className="field"><span className="field-label">Shipment number *</span><input className="input" value={sh.shipmentNumber} onChange={e => setSh({ ...sh, shipmentNumber: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={mSh.isPending || !sh.salesOrderId || !sh.shipmentNumber} onClick={() => mSh.mutate()}>Create shipment</button></div>
        </div>
        <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Add shipment line</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
            <LookupSelect label="Sales shipment" required value={shLine.shipmentId} onChange={v => { setShLine({ ...shLine, shipmentId: v }); setShActionId(v); }} path="/api/v1/sales-shipments" getOption={(s: any) => ({ value: s.id, label: s.shipmentNumber, hint: s.status })} />
            <label className="field"><span className="field-label">Sales order line ID * (manual)</span><input className="input mono" value={shLine.salesOrderLineId} onChange={e => setShLine({ ...shLine, salesOrderLineId: e.target.value })} /><span className="field-hint">Manual: no sales-order-line list endpoint exposed.</span></label>
            <label className="field"><span className="field-label">Shipped quantity *</span><input className="input" value={shLine.shippedQuantity} onChange={e => setShLine({ ...shLine, shippedQuantity: e.target.value })} /></label>
            <label className="field"><span className="field-label">Source state</span><select className="select" value={shLine.sourceState} onChange={e => setShLine({ ...shLine, sourceState: e.target.value })}><option value="ON_HAND">ON_HAND</option><option value="QUARANTINED">QUARANTINED</option></select></label>
            <label className="field"><span className="field-label">Note</span><input className="input" value={shLine.note} onChange={e => setShLine({ ...shLine, note: e.target.value })} /></label>
          </div>
          <div style={{ marginTop: 12 }}><button className="btn btn-secondary" disabled={mShLine.isPending || !shLine.shipmentId || !shLine.salesOrderLineId || !shLine.shippedQuantity.trim()} onClick={() => mShLine.mutate()}>Add line</button></div>
          <div className="field-hint" style={{ marginTop: 8 }}>Contract: shipmentId, salesOrderLineId, shippedQuantity (+ optional sourceState/lotId/note). Product/warehouse/location are derived by backend from the sales order line/contract context.</div>
        </div>
        <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 12 }}>Shipment actions</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
            <div style={{ minWidth: 320, flex: '1' }}><LookupSelect label="Shipment" required value={shActionId} onChange={setShActionId} path="/api/v1/sales-shipments" getOption={(s: any) => ({ value: s.id, label: s.shipmentNumber, hint: s.status })} /></div>
            <button className="btn btn-secondary" disabled={!shActionId || !!busy} onClick={() => shAct('Submit shipment', '/api/v1/sales-shipments/submit')}>{busy==='Submit shipment'?'Submitting…':'Submit'}</button>
            <button className="btn btn-primary" disabled={!shActionId || !!busy} onClick={() => shAct('Post shipment', '/api/v1/sales-shipments/post')}>{busy==='Post shipment'?'Posting…':'Post'}</button>
            <button className="btn btn-danger" disabled={!shActionId || !!busy} onClick={() => shAct('Reverse shipment', '/api/v1/sales-shipments/reverse')}>{busy==='Reverse shipment'?'Reversing…':'Reverse'}</button>
          </div>
        </div>
        <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Shipment #</th><th>Status</th><th>Order ID</th><th>ID</th></tr></thead><tbody>
          {rows(shipsQ).map((s: any) => <tr key={s.id}><td className="mono">{s.shipmentNumber}</td><td><span className="badge badge-neutral">{s.status}</span></td><td className="mono muted">{s.salesOrderId}</td><td className="mono muted">{s.id}</td></tr>)}
          {rows(shipsQ).length === 0 && <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No sales shipments</div></div></td></tr>}
        </tbody></table></div></div>
      </div>}

    </div>
  );
}
