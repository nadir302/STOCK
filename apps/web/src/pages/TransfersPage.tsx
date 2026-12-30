import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

type Transfer = { id: string; transferNumber: string; status: string; sourceWarehouseId?: string; destinationWarehouseId?: string };
function em(e: unknown) { const er = e as ApiError; return er?.status === 409 ? `Conflict: ${er.message}` : er?.status === 403 ? 'Permission denied.' : (er?.message || 'Request failed.'); }

export function TransfersPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); };
  const bad = (e: unknown) => { setErr(em(e)); setMsg(null); };
  const q = useQuery({ queryKey: ['transfers'], queryFn: () => api.get<Transfer[] | { items: Transfer[] }>('/api/v1/transfer-orders'), enabled: hasPermission('inventory.read') });
  const rows = Array.isArray(q.data) ? q.data : (q.data?.items || []);
  const [f, setF] = useState({ transferNumber: '', sourceWarehouseId: '', destinationWarehouseId: '', note: '' });
  const [line, setLine] = useState({ id: '', productId: '', quantity: '', sourceLocationId: '', destinationLocationId: '', lineNo: '1' });
  const [actId, setActId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [receiveLine, setReceiveLine] = useState({ lineId: '', receivedQuantity: '' });
  const [disc, setDisc] = useState({ transferGroupId: '', productId: '', quantity: '', note: '' });
  const [discId, setDiscId] = useState('');
  const [discRes, setDiscRes] = useState({ resolutionKind: 'RETURN', quantity: '', destinationLocationId: '', destinationState: 'ON_HAND', note: '' });
  const detailQ = useQuery({ queryKey: ['transfer', actId], queryFn: () => api.get<any>(`/api/v1/transfer-orders/${actId}`), enabled: hasPermission('inventory.read') && !!actId });
  const create = useMutation({ mutationFn: () => api.post('/api/v1/transfer-orders', { transferNumber: f.transferNumber.trim(), sourceWarehouseId: f.sourceWarehouseId.trim(), destinationWarehouseId: f.destinationWarehouseId.trim(), ...(f.note ? { note: f.note } : {}) }), onSuccess: (res: any) => { ok('Transfer order created (DRAFT).'); qc.invalidateQueries({ queryKey: ['transfers'] }); if (res?.id) setActId(res.id); }, onError: bad });
  const addLine = useMutation({ mutationFn: () => api.post(`/api/v1/transfer-orders/${line.id.trim()}/lines`, { lineNo: Number(line.lineNo || '1'), productId: line.productId.trim(), quantity: line.quantity.trim(), sourceLocationId: line.sourceLocationId.trim(), destinationLocationId: line.destinationLocationId.trim() }), onSuccess: (res: any) => { const id = res?.id || res?.data?.id; ok('Transfer line added.' + (id ? ` ID: ${id}` : '')); if (id) setReceiveLine(v => ({ ...v, lineId: id })); qc.invalidateQueries({ queryKey: ['transfers'] }); qc.invalidateQueries({ queryKey: ['transfer', actId] }); }, onError: bad });
  const run = async (label: string, path: string) => { setBusy(label); try { await api.post(path, {}); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['transfers'] }); qc.invalidateQueries({ queryKey: ['transfer', actId] }); } catch (e) { bad(e); } finally { setBusy(null); } };

  if (!hasPermission('inventory.read')) return <div className="page"><div className="alert alert-warning">Missing `inventory.read`.</div></div>;
  const canCreate = hasPermission('inventory.create_movement');
  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Transfers & Movements</h1><p className="page-subtitle">Warehouse transfer orders. Backend-authoritative state machine, permissions, tenant isolation, and idempotency.</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}
      {canCreate && <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Create transfer order</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
          <label className="field"><span className="field-label">Transfer number *</span><input className="input" value={f.transferNumber} onChange={e => setF({ ...f, transferNumber: e.target.value })} /></label>
          <LookupSelect label="Source warehouse" required value={f.sourceWarehouseId} onChange={v => setF({ ...f, sourceWarehouseId: v })} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
          <LookupSelect label="Destination warehouse" required value={f.destinationWarehouseId} onChange={v => setF({ ...f, destinationWarehouseId: v })} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
          <label className="field"><span className="field-label">Note</span><input className="input" value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></label>
        </div>
        <div style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={create.isPending || !f.transferNumber || !f.sourceWarehouseId || !f.destinationWarehouseId} onClick={() => create.mutate()}>Create transfer</button></div>
      </div>}
      {canCreate && <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Add transfer line</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <LookupSelect label="Transfer order" required value={line.id} onChange={v => { setLine({ ...line, id: v }); setActId(v); }} path="/api/v1/transfer-orders" getOption={(t: any) => ({ value: t.id, label: t.transferNumber, hint: t.status })} />
          <LookupSelect label="Product" required value={line.productId} onChange={v => setLine({ ...line, productId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
          <label className="field"><span className="field-label">Line no *</span><input className="input" value={line.lineNo} onChange={e => setLine({ ...line, lineNo: e.target.value })} /></label>
          <label className="field"><span className="field-label">Quantity *</span><input className="input" value={line.quantity} onChange={e => setLine({ ...line, quantity: e.target.value })} /></label>
          <LookupSelect label="Source location" required value={line.sourceLocationId} onChange={v => setLine({ ...line, sourceLocationId: v })} path={detailQ.data?.sourceWarehouseId ? `/api/v1/locations?warehouseId=${encodeURIComponent(detailQ.data.sourceWarehouseId)}` : '/api/v1/locations'} enabled={!!detailQ.data?.sourceWarehouseId} getOption={(l: any) => ({ value: l.id, label: l.code || l.name || l.id.slice(0, 8), hint: l.warehouseId ? `wh ${l.warehouseId.slice(0, 8)}…` : undefined })} />
          <LookupSelect label="Destination location" required value={line.destinationLocationId} onChange={v => setLine({ ...line, destinationLocationId: v })} path={detailQ.data?.destinationWarehouseId ? `/api/v1/locations?warehouseId=${encodeURIComponent(detailQ.data.destinationWarehouseId)}` : '/api/v1/locations'} enabled={!!detailQ.data?.destinationWarehouseId} getOption={(l: any) => ({ value: l.id, label: l.code || l.name || l.id.slice(0, 8), hint: l.warehouseId ? `wh ${l.warehouseId.slice(0, 8)}…` : undefined })} />
        </div>
        <div style={{ marginTop: 12 }}><button className="btn btn-secondary" disabled={addLine.isPending || !line.id || !line.productId || !line.quantity || !line.sourceLocationId || !line.destinationLocationId} onClick={() => addLine.mutate()}>Add line</button></div>
      </div>}
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Transfer actions</div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
          <div style={{ minWidth: 320, flex: '1' }}><LookupSelect label="Transfer order" required value={actId} onChange={v => { setActId(v); setLine(l => ({ ...l, id: v })); }} path="/api/v1/transfer-orders" getOption={(t: any) => ({ value: t.id, label: t.transferNumber, hint: t.status })} /></div>
          <button className="btn btn-secondary" disabled={!actId || !!busy} onClick={() => run('Approve', `/api/v1/transfer-orders/${actId}/approve`)}>Approve</button>
          <button className="btn btn-secondary" disabled={!actId || !!busy} onClick={() => run('Dispatch', `/api/v1/transfer-orders/${actId}/dispatch`)}>Dispatch</button>
          <button className="btn btn-danger" disabled={!actId || !!busy} onClick={() => run('Cancel', `/api/v1/transfer-orders/${actId}/cancel`)}>Cancel</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
          <label className="field"><span className="field-label">Receive line ID *</span><input className="input mono" value={receiveLine.lineId} onChange={e => setReceiveLine({ ...receiveLine, lineId: e.target.value })} /><span className="field-hint">Use line ID from transfer detail / add-line result.</span></label>
          <label className="field"><span className="field-label">Received quantity *</span><input className="input" value={receiveLine.receivedQuantity} onChange={e => setReceiveLine({ ...receiveLine, receivedQuantity: e.target.value })} /></label>
          <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={!actId || !!busy || !receiveLine.lineId.trim() || !receiveLine.receivedQuantity.trim()} onClick={async () => { if (busy) return; setBusy('Receive'); try { setMsg(null); await api.post(`/api/v1/transfer-orders/${actId}/receive`, { lineId: receiveLine.lineId.trim(), receivedQuantity: receiveLine.receivedQuantity.trim() }); ok('Receive succeeded.'); qc.invalidateQueries({ queryKey: ['transfers'] }); qc.invalidateQueries({ queryKey: ['transfer', actId] }); } catch (e) { bad(e); } finally { setBusy(null); } }}>Receive line</button></div>
        </div>
      </div>
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Transfer discrepancies (supported)</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <label className="field"><span className="field-label">Transfer group ID *</span><input className="input mono" value={disc.transferGroupId} onChange={e => setDisc({ ...disc, transferGroupId: e.target.value })} /><span className="field-hint">Manual: no transfer-group list endpoint exposed.</span></label>
          <LookupSelect label="Product" required value={disc.productId} onChange={v => setDisc({ ...disc, productId: v })} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />
          <label className="field"><span className="field-label">Quantity *</span><input className="input" value={disc.quantity} onChange={e => setDisc({ ...disc, quantity: e.target.value })} /></label>
          <label className="field"><span className="field-label">Note</span><input className="input" value={disc.note} onChange={e => setDisc({ ...disc, note: e.target.value })} /></label>
        </div>
        <div style={{ marginTop: 12, display:'flex', gap:8, flexWrap:'wrap' }}>
          <button className="btn btn-secondary" disabled={!disc.transferGroupId || !disc.productId || !disc.quantity || !!busy} onClick={async ()=>{ if(busy) return; setBusy('create-disc'); try{ setMsg(null); await api.post('/api/v1/inventory/transfer-discrepancies',{ transferGroupId:disc.transferGroupId.trim(), productId:disc.productId, quantity:disc.quantity.trim(), ...(disc.note?{resolutionNote:disc.note}:{}) }); ok('Discrepancy created.'); } catch(e){ bad(e);} finally { setBusy(null);} }}>Create discrepancy</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
          <label className="field"><span className="field-label">Discrepancy ID</span><input className="input mono" value={discId} onChange={e => setDiscId(e.target.value)} /><span className="field-hint">Manual: no discrepancy list endpoint exposed.</span></label>
          <label className="field"><span className="field-label">Resolution kind</span><select className="select" value={discRes.resolutionKind} onChange={e => setDiscRes({ ...discRes, resolutionKind: e.target.value })}><option value="RETURN">RETURN</option><option value="WRITE_OFF">WRITE_OFF</option></select></label>
          <label className="field"><span className="field-label">Quantity *</span><input className="input" value={discRes.quantity} onChange={e => setDiscRes({ ...discRes, quantity: e.target.value })} /></label>
          <LookupSelect label="Destination location (optional)" value={discRes.destinationLocationId} onChange={v => setDiscRes({ ...discRes, destinationLocationId: v })} path={detailQ.data?.destinationWarehouseId ? `/api/v1/locations?warehouseId=${encodeURIComponent(detailQ.data.destinationWarehouseId)}` : '/api/v1/locations'} enabled={!!detailQ.data?.destinationWarehouseId} getOption={(l: any) => ({ value: l.id, label: l.code || l.name || l.id.slice(0, 8) })} />
          <label className="field"><span className="field-label">Destination state</span><select className="select" value={discRes.destinationState} onChange={e => setDiscRes({ ...discRes, destinationState: e.target.value })}><option value="ON_HAND">ON_HAND</option><option value="QUARANTINED">QUARANTINED</option></select></label>
        </div>
        <div style={{ marginTop: 12, display:'flex', gap:8, flexWrap:'wrap' }}>
          <button className="btn btn-secondary" disabled={!discId || !discRes.quantity || !!busy} onClick={async ()=>{ if(busy) return; setBusy('resolve-disc'); try{ setMsg(null); await api.post('/api/v1/inventory/transfer-discrepancies/resolve',{ discrepancyId:discId.trim(), resolutionKind:discRes.resolutionKind, quantity:discRes.quantity.trim(), ...(discRes.destinationLocationId?{destinationLocationId:discRes.destinationLocationId}:{}) , destinationState:discRes.destinationState, ...(discRes.note?{note:discRes.note}:{}) }); ok('Discrepancy resolved.'); } catch(e){ bad(e);} finally { setBusy(null);} }}>Resolve</button>
          <button className="btn btn-secondary" disabled={!discId || !!busy} onClick={async ()=>{ if(busy) return; setBusy('approve-disc'); try{ setMsg(null); await api.post('/api/v1/inventory/transfer-discrepancies/approve',{ discrepancyId:discId.trim() }); ok('Discrepancy approved.'); } catch(e){ bad(e);} finally { setBusy(null);} }}>Approve</button>
          <button className="btn btn-danger" disabled={!discId || !!busy} onClick={async ()=>{ if(busy) return; setBusy('cancel-disc'); try{ setMsg(null); await api.post('/api/v1/inventory/transfer-discrepancies/cancel',{ discrepancyId:discId.trim() }); ok('Discrepancy cancelled.'); } catch(e){ bad(e);} finally { setBusy(null);} }}>Cancel</button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', gap: 16 }}>
        <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Number</th><th>Status</th><th>Source</th><th>Destination</th><th></th></tr></thead><tbody>
          {rows.map(t => (<tr key={t.id} style={actId === t.id ? { background: 'var(--accent-soft)' } : undefined}><td className="mono">{t.transferNumber}</td><td><span className="badge badge-neutral">{t.status}</span></td><td className="mono muted">{t.sourceWarehouseId || '—'}</td><td className="mono muted">{t.destinationWarehouseId || '—'}</td><td><button className="btn btn-ghost btn-sm" onClick={() => { setActId(t.id); setLine(l => ({ ...l, id: t.id })); }}>Details</button></td></tr>))}
          {rows.length === 0 && <tr><td colSpan={5}><div className="empty-state"><div className="empty-state-title">No transfer orders</div></div></td></tr>}
        </tbody></table></div></div>
        <div className="card card-pad"><div style={{ fontWeight: 600, marginBottom: 10 }}>Transfer detail (GET /transfer-orders/:id)</div>
          {detailQ.isLoading && <div className="muted">Loading…</div>}
          {detailQ.isError && <div className="alert alert-danger">{(detailQ.error as ApiError)?.message || 'Failed to load detail.'}</div>}
          {detailQ.data && <pre style={{ margin: 0, fontSize: 12, fontFamily: 'var(--mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--text-secondary)' }}>{JSON.stringify(detailQ.data, null, 2)}</pre>}
          {!actId && <div className="muted" style={{ fontSize: 13 }}>Select a transfer order.</div>}
        </div>
      </div>
    </div>
  );
}
