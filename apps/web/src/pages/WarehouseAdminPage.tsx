import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

function em(e: unknown) { const er = e as ApiError; return er?.status === 403 ? 'Permission denied.' : er?.status === 409 ? `Conflict: ${er?.message}` : (er?.message || 'Request failed.'); }

export function WarehouseAdminPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); }; const bad = (e: unknown) => { setErr(em(e)); setMsg(null); };
  const whQ = useQuery({ queryKey: ['warehouses'], queryFn: () => api.get<any[]>('/api/v1/warehouses'), enabled: hasPermission('warehouses.read') });
  const rows = (q: any) => Array.isArray(q.data) ? q.data : (q.data?.items || []);

  const [wh, setWh] = useState({ code: '', name: '' });
  const [zone, setZone] = useState({ warehouseId: '', code: '', name: '' });
  const [loc, setLoc] = useState({ warehouseId: '', zoneId: '', code: '', name: '' });
  const [filterWarehouseId, setFilterWarehouseId] = useState('');
  const effectiveFilterWarehouseId = filterWarehouseId || zone.warehouseId || loc.warehouseId || (rows(whQ)[0]?.id ?? '');
  const locQ = useQuery({ queryKey: ['locations', effectiveFilterWarehouseId], queryFn: () => api.get<any[]>(`/api/v1/locations?warehouseId=${encodeURIComponent(effectiveFilterWarehouseId)}`), enabled: hasPermission('warehouses.read') && !!effectiveFilterWarehouseId });
  const zoneQ = useQuery({ queryKey: ['zones', effectiveFilterWarehouseId], queryFn: () => api.get<any[]>(`/api/v1/warehouse-zones?warehouseId=${encodeURIComponent(effectiveFilterWarehouseId)}`), enabled: hasPermission('warehouses.read') && !!effectiveFilterWarehouseId });
  const [editWhId, setEditWhId] = useState(''); const [editWh, setEditWh] = useState({ code:'', name:'', status:'ACTIVE' });
  const [editZoneId, setEditZoneId] = useState(''); const [editZone, setEditZone] = useState({ code:'', name:'' });
  const [editLocId, setEditLocId] = useState(''); const [editLoc, setEditLoc] = useState({ code:'', name:'', status:'ACTIVE' });
  const mWh = useMutation({ mutationFn: () => api.post('/api/v1/warehouses', { code: wh.code.trim(), name: wh.name.trim() }), onSuccess: () => { ok('Warehouse created.'); setWh({ code: '', name: '' }); qc.invalidateQueries({ queryKey: ['warehouses'] }); }, onError: bad });
  const mZone = useMutation({ mutationFn: () => api.post('/api/v1/warehouse-zones', { warehouseId: zone.warehouseId, code: zone.code.trim(), name: zone.name.trim() }), onSuccess: () => { ok('Zone created.'); setZone({ warehouseId: '', code: '', name: '' }); qc.invalidateQueries({ queryKey: ['zones'] }); }, onError: bad });
  const mLoc = useMutation({ mutationFn: () => api.post('/api/v1/locations', { warehouseId: loc.warehouseId, ...(loc.zoneId ? { zoneId: loc.zoneId } : {}), code: loc.code.trim(), name: loc.name.trim() }), onSuccess: () => { ok('Location created.'); setLoc({ warehouseId: '', zoneId: '', code: '', name: '' }); qc.invalidateQueries({ queryKey: ['locations'] }); }, onError: bad });
  const mWhUpd = useMutation({ mutationFn: () => api.post(`/api/v1/warehouses/${editWhId}/update`, { ...(editWh.code.trim()?{code:editWh.code.trim()}:{}), ...(editWh.name.trim()?{name:editWh.name.trim()}:{}), status: editWh.status }), onSuccess: () => { ok('Warehouse updated.'); qc.invalidateQueries({ queryKey: ['warehouses'] }); }, onError: bad });
  const mWhArch = useMutation({ mutationFn: () => api.post(`/api/v1/warehouses/${editWhId}/archive`, {}), onSuccess: () => { ok('Warehouse archived.'); qc.invalidateQueries({ queryKey: ['warehouses'] }); }, onError: bad });
  const mZoneUpd = useMutation({ mutationFn: () => api.post(`/api/v1/warehouse-zones/${editZoneId}/update`, { ...(editZone.code.trim()?{code:editZone.code.trim()}:{}), ...(editZone.name.trim()?{name:editZone.name.trim()}:{}) }), onSuccess: () => { ok('Zone updated.'); qc.invalidateQueries({ queryKey: ['zones'] }); }, onError: bad });
  const mLocUpd = useMutation({ mutationFn: () => api.post(`/api/v1/locations/${editLocId}/update`, { ...(editLoc.code.trim()?{code:editLoc.code.trim()}:{}), ...(editLoc.name.trim()?{name:editLoc.name.trim()}:{}), status: editLoc.status }), onSuccess: () => { ok('Location updated.'); qc.invalidateQueries({ queryKey: ['locations'] }); }, onError: bad });
  const mLocArch = useMutation({ mutationFn: () => api.post(`/api/v1/locations/${editLocId}/archive`, {}), onSuccess: () => { ok('Location archived.'); qc.invalidateQueries({ queryKey: ['locations'] }); }, onError: bad });

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Warehouses & Locations</h1><p className="page-subtitle">Warehouse structure: warehouses, zones, and locations.</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}
      <div style={{ display: 'grid', gap: 16 }}>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Create warehouse</div>
          {hasPermission('warehouses.manage') && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <label className="field"><span className="field-label">Code *</span><input className="input" value={wh.code} onChange={e => setWh({ ...wh, code: e.target.value })} /></label>
            <label className="field"><span className="field-label">Name *</span><input className="input" value={wh.name} onChange={e => setWh({ ...wh, name: e.target.value })} /></label>
            <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-primary" disabled={mWh.isPending || !wh.code || !wh.name} onClick={() => mWh.mutate()}>Create warehouse</button></div>
          </div>}
        </div>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Create zone / location</div>
          {hasPermission('warehouses.manage') && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
            <LookupSelect label="Warehouse" required value={zone.warehouseId} onChange={v => { setZone({ ...zone, warehouseId: v }); setLoc(l => ({ ...l, warehouseId: v })); }} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
            <label className="field"><span className="field-label">Zone code</span><input className="input" value={zone.code} onChange={e => setZone({ ...zone, code: e.target.value })} /></label>
            <label className="field"><span className="field-label">Zone name</span><input className="input" value={zone.name} onChange={e => setZone({ ...zone, name: e.target.value })} /></label>
            <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mZone.isPending || !zone.warehouseId || !zone.code || !zone.name} onClick={() => mZone.mutate()}>Create zone</button></div>
          </div>}
          {hasPermission('warehouses.manage') && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
            <LookupSelect label="Warehouse (for location)" required value={loc.warehouseId} onChange={v => setLoc({ ...loc, warehouseId: v })} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
            <LookupSelect label="Zone (optional)" value={loc.zoneId} onChange={v => setLoc({ ...loc, zoneId: v })} path={loc.warehouseId ? `/api/v1/warehouse-zones?warehouseId=${encodeURIComponent(loc.warehouseId)}` : '/api/v1/warehouse-zones'} enabled={!!loc.warehouseId} getOption={(z: any) => ({ value: z.id, label: z.code, hint: z.name })} />
            <label className="field"><span className="field-label">Location code</span><input className="input" value={loc.code} onChange={e => setLoc({ ...loc, code: e.target.value })} /></label>
            <label className="field"><span className="field-label">Location name</span><input className="input" value={loc.name} onChange={e => setLoc({ ...loc, name: e.target.value })} /></label>
            <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mLoc.isPending || !loc.warehouseId || !loc.code || !loc.name} onClick={() => mLoc.mutate()}>Create location</button></div>
          </div>}
        </div>
        {hasPermission('warehouses.manage') && <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Update / archive (supported)</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
            <label className="field"><span className="field-label">Warehouse</span><select className="select" value={editWhId} onChange={e=>{const id=e.target.value; setEditWhId(id); const w=rows(whQ).find((x:any)=>x.id===id); if(w) setEditWh({code:w.code||'',name:w.name||'',status:w.status||'ACTIVE'});}}><option value="">Select</option>{rows(whQ).map((w:any)=><option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</select></label>
            <label className="field"><span className="field-label">Code</span><input className="input" value={editWh.code} onChange={e=>setEditWh({...editWh,code:e.target.value})} /></label>
            <label className="field"><span className="field-label">Name</span><input className="input" value={editWh.name} onChange={e=>setEditWh({...editWh,name:e.target.value})} /></label>
            <label className="field"><span className="field-label">Status</span><select className="select" value={editWh.status} onChange={e=>setEditWh({...editWh,status:e.target.value})}><option value="ACTIVE">ACTIVE</option><option value="INACTIVE">INACTIVE</option></select></label>
            <div style={{display:'flex',alignItems:'end',gap:8}}><button className="btn btn-secondary" disabled={!editWhId||mWhUpd.isPending} onClick={()=>mWhUpd.mutate()}>Update</button><button className="btn btn-danger" disabled={!editWhId||mWhArch.isPending} onClick={()=>{if(confirm('Archive this warehouse?')) mWhArch.mutate();}}>Archive</button></div>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12,marginTop:12}}>
            <label className="field"><span className="field-label">Zone</span><select className="select" value={editZoneId} onChange={e=>{const id=e.target.value; setEditZoneId(id); const z=rows(zoneQ).find((x:any)=>x.id===id); if(z) setEditZone({code:z.code||'',name:z.name||''});}}><option value="">Select</option>{rows(zoneQ).map((z:any)=><option key={z.id} value={z.id}>{z.code} — {z.name}</option>)}</select></label>
            <label className="field"><span className="field-label">Code</span><input className="input" value={editZone.code} onChange={e=>setEditZone({...editZone,code:e.target.value})} /></label>
            <label className="field"><span className="field-label">Name</span><input className="input" value={editZone.name} onChange={e=>setEditZone({...editZone,name:e.target.value})} /></label>
            <div style={{display:'flex',alignItems:'end'}}><button className="btn btn-secondary" disabled={!editZoneId||mZoneUpd.isPending} onClick={()=>mZoneUpd.mutate()}>Update zone</button></div>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12,marginTop:12}}>
            <label className="field"><span className="field-label">Location</span><select className="select" value={editLocId} onChange={e=>{const id=e.target.value; setEditLocId(id); const l=rows(locQ).find((x:any)=>x.id===id); if(l) setEditLoc({code:l.code||'',name:l.name||'',status:l.status||'ACTIVE'});}}><option value="">Select</option>{rows(locQ).map((l:any)=><option key={l.id} value={l.id}>{l.code} — {l.name}</option>)}</select></label>
            <label className="field"><span className="field-label">Code</span><input className="input" value={editLoc.code} onChange={e=>setEditLoc({...editLoc,code:e.target.value})} /></label>
            <label className="field"><span className="field-label">Name</span><input className="input" value={editLoc.name} onChange={e=>setEditLoc({...editLoc,name:e.target.value})} /></label>
            <label className="field"><span className="field-label">Status</span><select className="select" value={editLoc.status} onChange={e=>setEditLoc({...editLoc,status:e.target.value})}><option value="ACTIVE">ACTIVE</option><option value="INACTIVE">INACTIVE</option></select></label>
            <div style={{display:'flex',alignItems:'end',gap:8}}><button className="btn btn-secondary" disabled={!editLocId||mLocUpd.isPending} onClick={()=>mLocUpd.mutate()}>Update</button><button className="btn btn-danger" disabled={!editLocId||mLocArch.isPending} onClick={()=>{if(confirm('Archive this location?')) mLocArch.mutate();}}>Archive</button></div>
          </div>
        </div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 16 }}>
          <div className="card"><div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 600 }}>Warehouses</div><div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>Status</th></tr></thead><tbody>{rows(whQ).map((w:any)=><tr key={w.id}><td className="mono">{w.code}</td><td>{w.name}</td><td><span className={"badge "+(w.status==='ACTIVE'?'badge-green':'badge-neutral')}>{w.status||'—'}</span></td></tr>)}{rows(whQ).length===0&&<tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No warehouses</div></div></td></tr>}</tbody></table></div></div>
          <div className="card card-pad" style={{ maxWidth: 420 }}>
            <LookupSelect label="View zones/locations for warehouse" value={effectiveFilterWarehouseId} onChange={v => setFilterWarehouseId(v)} path="/api/v1/warehouses" getOption={(w: any) => ({ value: w.id, label: w.code, hint: w.name })} />
          </div>
          <div className="card"><div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 600 }}>Zones</div><div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>Warehouse</th></tr></thead><tbody>{rows(zoneQ).map((z:any)=><tr key={z.id}><td className="mono">{z.code}</td><td>{z.name}</td><td className="mono muted">{z.warehouseId}</td></tr>)}{rows(zoneQ).length===0&&<tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No zones</div></div></td></tr>}</tbody></table></div></div>
          <div className="card"><div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 600 }}>Locations</div><div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>Warehouse</th></tr></thead><tbody>{rows(locQ).map((l:any)=><tr key={l.id}><td className="mono">{l.code}</td><td>{l.name}</td><td className="mono muted">{l.warehouseId}</td></tr>)}{rows(locQ).length===0&&<tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No locations</div></div></td></tr>}</tbody></table></div></div>
        </div>
      </div>
    </div>
  );
}
