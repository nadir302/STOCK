import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

function em(e: unknown) {
  const er = e as ApiError;
  return er?.status === 409 ? `Conflict: ${er.message}` : er?.status === 403 ? 'Permission denied.' : (er?.message || 'Request failed.');
}

export function TransportationPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); };
  const bad = (e: unknown) => { setErr(em(e)); setMsg(null); };
  const canRead = hasPermission('transportation.read');
  const canManageFleet = hasPermission('transportation.manage_fleet');
  const canManageShipments = hasPermission('transportation.manage_shipment');
  const canConfirmDelivery = hasPermission('transportation.confirm_delivery');
  const shipmentsQ = useQuery({ queryKey: ['t-shipments'], queryFn: () => api.get<any[] | { items: any[] }>('/api/v1/transportation/shipments'), enabled: canRead });
  const vehiclesQ = useQuery({ queryKey: ['t-vehicles'], queryFn: () => api.get<any[] | { items: any[] }>('/api/v1/transportation/vehicles'), enabled: canRead });
  const driversQ = useQuery({ queryKey: ['t-drivers'], queryFn: () => api.get<any[] | { items: any[] }>('/api/v1/transportation/drivers'), enabled: canRead });
  const rows = (q: any) => Array.isArray(q.data) ? q.data : (q.data?.items || []);

  const [v, setV] = useState({ code: '', plateNumber: '', name: '' });
  const [d, setD] = useState({ code: '', fullName: '' });
  const [s, setS] = useState({ salesShipmentId: '', vehicleId: '', driverId: '' });
  const [actionId, setActionId] = useState('');
  const [proof, setProof] = useState({ recipientName: '', deliveredAt: '' });
  const [vEditId, setVEditId] = useState('');
  const [vEditPlate, setVEditPlate] = useState('');
  const [dEditId, setDEditId] = useState('');
  const [dEditName, setDEditName] = useState('');

  const detailQ = useQuery({ queryKey: ['t-shipment', actionId], queryFn: () => api.get<any>(`/api/v1/transportation/shipments/${actionId}`), enabled: canRead && !!actionId });

  const mV = useMutation({ mutationFn: () => api.post('/api/v1/transportation/vehicles', { code: v.code.trim(), plateNumber: v.plateNumber.trim(), name: v.name || undefined }), onSuccess: () => { ok('Vehicle created.'); qc.invalidateQueries({ queryKey: ['t-vehicles'] }); }, onError: bad });
  const mD = useMutation({ mutationFn: () => api.post('/api/v1/transportation/drivers', { code: d.code.trim(), fullName: d.fullName.trim() }), onSuccess: () => { ok('Driver created.'); qc.invalidateQueries({ queryKey: ['t-drivers'] }); }, onError: bad });
  const mS = useMutation({ mutationFn: () => api.post('/api/v1/transportation/shipments', { salesShipmentId: s.salesShipmentId.trim(), ...(s.vehicleId ? { vehicleId: s.vehicleId.trim() } : {}), ...(s.driverId ? { driverId: s.driverId.trim() } : {}) }), onSuccess: (res: any) => { ok('Delivery shipment created (DRAFT).'); qc.invalidateQueries({ queryKey: ['t-shipments'] }); if (res?.id) setActionId(res.id); }, onError: bad });
  const run = async (label: string, path: string, body: any = {}) => { if (busy) return; setBusy(label); try { await api.post(path, body); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['t-shipments'] }); qc.invalidateQueries({ queryKey: ['t-shipment', actionId] }); } catch (e) { bad(e); } finally { setBusy(null); } };

  if (!canRead) return <div className="page"><div className="alert alert-warning">Missing `transportation.read`.</div></div>;
  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Transportation & Delivery</h1><p className="page-subtitle">Delivery shipments linked 1:1 to POSTED sales shipments. Approved scope only: DRAFT cancel only, exception workflow for post-dispatch issues, no auto return-to-stock, no partial/multi-leg/GPS/carrier.</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}

      {canManageFleet && <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Vehicles & drivers</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <label className="field"><span className="field-label">Vehicle code</span><input className="input" value={v.code} onChange={e => setV({ ...v, code: e.target.value })} /></label>
          <label className="field"><span className="field-label">Plate number</span><input className="input" value={v.plateNumber} onChange={e => setV({ ...v, plateNumber: e.target.value })} /></label>
          <label className="field"><span className="field-label">Name</span><input className="input" value={v.name} onChange={e => setV({ ...v, name: e.target.value })} /></label>
          <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mV.isPending || !v.code || !v.plateNumber} onClick={() => mV.mutate()}>Add vehicle</button></div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
          <label className="field"><span className="field-label">Driver code</span><input className="input" value={d.code} onChange={e => setD({ ...d, code: e.target.value })} /></label>
          <label className="field"><span className="field-label">Full name</span><input className="input" value={d.fullName} onChange={e => setD({ ...d, fullName: e.target.value })} /></label>
          <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mD.isPending || !d.code || !d.fullName} onClick={() => mD.mutate()}>Add driver</button></div>
        </div>
      </div>}

      {canManageShipments && <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Create delivery shipment (linked to POSTED sales shipment)</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
          <LookupSelect label="Sales shipment" required value={s.salesShipmentId} onChange={v => setS({ ...s, salesShipmentId: v })} path="/api/v1/sales-shipments" getOption={(x: any) => ({ value: x.id, label: x.shipmentNumber || x.id.slice(0, 8), hint: x.status })} />
          <LookupSelect label="Vehicle (optional)" value={s.vehicleId} onChange={v => setS({ ...s, vehicleId: v })} path="/api/v1/transportation/vehicles" getOption={(x: any) => ({ value: x.id, label: x.code, hint: `${x.plateNumber || ''} ${x.status || ''}`.trim() })} />
          <LookupSelect label="Driver (optional)" value={s.driverId} onChange={v => setS({ ...s, driverId: v })} path="/api/v1/transportation/drivers" getOption={(x: any) => ({ value: x.id, label: x.code, hint: `${x.fullName || ''} ${x.status || ''}`.trim() })} />
          <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-primary" disabled={mS.isPending || !s.salesShipmentId} onClick={() => mS.mutate()}>Create shipment</button></div>
        </div>
      </div>}

      {canManageFleet && <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Update vehicle / driver</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <LookupSelect label="Vehicle" value={vEditId} onChange={setVEditId} path="/api/v1/transportation/vehicles" getOption={(x: any) => ({ value: x.id, label: x.code, hint: x.plateNumber })} />
          <label className="field"><span className="field-label">New plate number</span><input className="input" value={vEditPlate} onChange={e => setVEditPlate(e.target.value)} /></label>
          <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={!vEditId || !vEditPlate.trim()} onClick={() => run('Update vehicle', `/api/v1/transportation/vehicles/${vEditId}/update`, { plateNumber: vEditPlate.trim() })}>Update vehicle</button></div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
          <LookupSelect label="Driver" value={dEditId} onChange={setDEditId} path="/api/v1/transportation/drivers" getOption={(x: any) => ({ value: x.id, label: x.code, hint: x.fullName })} />
          <label className="field"><span className="field-label">New full name</span><input className="input" value={dEditName} onChange={e => setDEditName(e.target.value)} /></label>
          <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={!dEditId || !dEditName.trim()} onClick={() => run('Update driver', `/api/v1/transportation/drivers/${dEditId}/update`, { fullName: dEditName.trim() })}>Update driver</button></div>
        </div>
      </div>}

      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 12 }}>Shipment actions / detail</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
          <LookupSelect label="Delivery shipment" required value={actionId} onChange={v => setActionId(v)} path="/api/v1/transportation/shipments" getOption={(x: any) => ({ value: x.id, label: x.id.slice(0, 8) + '…', hint: x.status })} />
          <label className="field"><span className="field-label">Recipient name (for delivery)</span><input className="input" value={proof.recipientName} onChange={e => setProof({ ...proof, recipientName: e.target.value })} /></label>
          <label className="field"><span className="field-label">Delivered at (ISO, for delivery)</span><input className="input" value={proof.deliveredAt} onChange={e => setProof({ ...proof, deliveredAt: e.target.value })} placeholder="2026-12-22T10:00:00Z" /></label>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" disabled={!actionId || !canManageShipments || !!busy} onClick={() => run('Dispatch', `/api/v1/transportation/shipments/${actionId}/dispatch`, {})}>Dispatch</button>
          <button className="btn btn-primary" disabled={!actionId || !canConfirmDelivery || !proof.recipientName || !proof.deliveredAt || !!busy} onClick={() => run('Confirm delivery', `/api/v1/transportation/shipments/${actionId}/confirm-delivery`, { recipientName: proof.recipientName.trim(), deliveredAt: proof.deliveredAt.trim() })}>Confirm delivery</button>
          <button className="btn btn-secondary" disabled={!actionId || !canManageShipments || !!busy} onClick={() => run('Report exception', `/api/v1/transportation/shipments/${actionId}/report-exception`, { reason: 'DELIVERY_ISSUE', note: 'Reported from UI' })}>Report exception</button>
          <button className="btn btn-secondary" disabled={!actionId || !canManageShipments || !!busy} onClick={() => run('Resolve exception', `/api/v1/transportation/shipments/${actionId}/resolve-exception`, { note: 'Resolved from UI' })}>Resolve exception</button>
          <button className="btn btn-danger" disabled={!actionId || !canManageShipments || !!busy} onClick={() => run('Cancel (DRAFT only)', `/api/v1/transportation/shipments/${actionId}/cancel`, { reason: 'Cancelled from UI' })}>Cancel (DRAFT only)</button>
        </div>
        <div className="field-hint" style={{ marginTop: 8 }}>Dispatch requires assigned ACTIVE vehicle+driver. Cancel only before dispatch. Post-dispatch issues use exception workflow (no auto stock reversal).</div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', gap: 16 }}>
        <div className="card"><div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 600 }}>Shipments</div><div className="table-wrap"><table className="table"><thead><tr><th>ID</th><th>Status</th><th>Sales shipment</th><th></th></tr></thead><tbody>
          {rows(shipmentsQ).map((x: any) => (<tr key={x.id} style={actionId === x.id ? { background: 'var(--accent-soft)' } : undefined}><td className="mono muted">{x.id}</td><td><span className="badge badge-neutral">{x.status}</span></td><td className="mono muted">{x.salesShipmentId}</td><td><button className="btn btn-ghost btn-sm" onClick={() => setActionId(x.id)}>Details</button></td></tr>))}
          {rows(shipmentsQ).length === 0 && <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No delivery shipments</div></div></td></tr>}
        </tbody></table></div></div>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 10 }}>Shipment detail (GET /transportation/shipments/:id)</div>
          {detailQ.isLoading && <div className="muted">Loading…</div>}
          {detailQ.isError && <div className="alert alert-danger">{(detailQ.error as ApiError)?.message || 'Failed to load detail.'}</div>}
          {detailQ.data && <pre style={{ margin: 0, fontSize: 12, fontFamily: 'var(--mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--text-secondary)' }}>{JSON.stringify(detailQ.data, null, 2)}</pre>}
          {!actionId && <div className="muted" style={{ fontSize: 13 }}>Select a shipment.</div>}
          <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Vehicles / Drivers</div>
            {rows(vehiclesQ).map((x: any) => <div key={x.id} className="mono muted" style={{ marginBottom: 4 }}>{x.code} · {x.plateNumber} · {x.status}</div>)}{rows(vehiclesQ).length === 0 && <div className="muted">No vehicles.</div>}
            <div style={{ marginTop: 8 }}>{rows(driversQ).map((x: any) => <div key={x.id} className="mono muted" style={{ marginBottom: 4 }}>{x.code} · {x.fullName} · {x.status}</div>)}{rows(driversQ).length === 0 && <div className="muted">No drivers.</div>}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
