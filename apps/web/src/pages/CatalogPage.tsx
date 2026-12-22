import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

function em(e: unknown) { const er = e as ApiError; return er?.status === 403 ? 'Permission denied.' : er?.status === 409 ? `Conflict: ${er?.message}` : (er?.message || 'Request failed.'); }

export function CatalogPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); }; const bad = (e: unknown) => { setErr(em(e)); setMsg(null); };
  const unitsQ = useQuery({ queryKey: ['units'], queryFn: () => api.get<any[]>('/api/v1/units'), enabled: hasPermission('products.read') });
  const catsQ = useQuery({ queryKey: ['categories'], queryFn: () => api.get<any[]>('/api/v1/categories'), enabled: hasPermission('products.read') });
  const rows = (q: any) => Array.isArray(q.data) ? q.data : (q.data?.items || []);

  const [unit, setUnit] = useState({ code: '', name: '' });
  const [cat, setCat] = useState({ code: '', name: '' });
  const [editUnitId, setEditUnitId] = useState(''); const [editUnit, setEditUnit] = useState({ code: '', name: '' });
  const [editCatId, setEditCatId] = useState(''); const [editCat, setEditCat] = useState({ code: '', name: '' });
  const mUnit = useMutation({ mutationFn: () => api.post('/api/v1/units', { code: unit.code.trim(), name: unit.name.trim() }), onSuccess: () => { ok('Unit created.'); setUnit({ code: '', name: '' }); qc.invalidateQueries({ queryKey: ['units'] }); }, onError: bad });
  const mCat = useMutation({ mutationFn: () => api.post('/api/v1/categories', { code: cat.code.trim(), name: cat.name.trim() }), onSuccess: () => { ok('Category created.'); setCat({ code: '', name: '' }); qc.invalidateQueries({ queryKey: ['categories'] }); }, onError: bad });
  const mUnitUpd = useMutation({ mutationFn: () => api.post(`/api/v1/units/${editUnitId}/update`, { ...(editUnit.code.trim()?{code:editUnit.code.trim()}:{}), ...(editUnit.name.trim()?{name:editUnit.name.trim()}:{}) }), onSuccess: () => { ok('Unit updated.'); qc.invalidateQueries({ queryKey: ['units'] }); }, onError: bad });
  const mCatUpd = useMutation({ mutationFn: () => api.post(`/api/v1/categories/${editCatId}/update`, { ...(editCat.code.trim()?{code:editCat.code.trim()}:{}), ...(editCat.name.trim()?{name:editCat.name.trim()}:{}) }), onSuccess: () => { ok('Category updated.'); qc.invalidateQueries({ queryKey: ['categories'] }); }, onError: bad });

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Catalog Master Data</h1><p className="page-subtitle">Units and categories used by products. Backend-authoritative.</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(340px,1fr))', gap: 16 }}>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Units</div>
          {hasPermission('products.manage') && <div style={{ display: 'grid', gap: 10, marginBottom: 12 }}>
            <label className="field"><span className="field-label">Code *</span><input className="input" value={unit.code} onChange={e => setUnit({ ...unit, code: e.target.value })} /></label>
            <label className="field"><span className="field-label">Name *</span><input className="input" value={unit.name} onChange={e => setUnit({ ...unit, name: e.target.value })} /></label>
            <div><button className="btn btn-primary" disabled={mUnit.isPending || !unit.code || !unit.name} onClick={() => mUnit.mutate()}>Create unit</button></div>
          </div>}
          {hasPermission('products.manage') && <div style={{display:'grid',gap:8,marginBottom:12,borderTop:'1px solid var(--border)',paddingTop:12}}>
            <div className="field-label">Update selected unit</div>
            <select className="select" value={editUnitId} onChange={e=>{const id=e.target.value; setEditUnitId(id); const u=rows(unitsQ).find((x:any)=>x.id===id); if(u) setEditUnit({code:u.code||'',name:u.name||''});}}><option value="">Select unit</option>{rows(unitsQ).map((u:any)=><option key={u.id} value={u.id}>{u.code} — {u.name}</option>)}</select>
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}><input className="input" placeholder="Code" value={editUnit.code} onChange={e=>setEditUnit({...editUnit,code:e.target.value})} /><input className="input" placeholder="Name" value={editUnit.name} onChange={e=>setEditUnit({...editUnit,name:e.target.value})} /></div>
            <div><button className="btn btn-secondary" disabled={!editUnitId||mUnitUpd.isPending} onClick={()=>mUnitUpd.mutate()}>Update unit</button></div>
          </div>}
          <div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>ID</th></tr></thead><tbody>
            {rows(unitsQ).map((u: any) => <tr key={u.id}><td className="mono">{u.code}</td><td>{u.name}</td><td className="mono muted">{u.id}</td></tr>)}
            {rows(unitsQ).length === 0 && <tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No units</div></div></td></tr>}
          </tbody></table></div>
        </div>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Categories</div>
          {hasPermission('products.manage') && <div style={{ display: 'grid', gap: 10, marginBottom: 12 }}>
            <label className="field"><span className="field-label">Code *</span><input className="input" value={cat.code} onChange={e => setCat({ ...cat, code: e.target.value })} /></label>
            <label className="field"><span className="field-label">Name *</span><input className="input" value={cat.name} onChange={e => setCat({ ...cat, name: e.target.value })} /></label>
            <div><button className="btn btn-primary" disabled={mCat.isPending || !cat.code || !cat.name} onClick={() => mCat.mutate()}>Create category</button></div>
          </div>}
          {hasPermission('products.manage') && <div style={{display:'grid',gap:8,marginBottom:12,borderTop:'1px solid var(--border)',paddingTop:12}}>
            <div className="field-label">Update selected category</div>
            <select className="select" value={editCatId} onChange={e=>{const id=e.target.value; setEditCatId(id); const c=rows(catsQ).find((x:any)=>x.id===id); if(c) setEditCat({code:c.code||'',name:c.name||''});}}><option value="">Select category</option>{rows(catsQ).map((c:any)=><option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</select>
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}><input className="input" placeholder="Code" value={editCat.code} onChange={e=>setEditCat({...editCat,code:e.target.value})} /><input className="input" placeholder="Name" value={editCat.name} onChange={e=>setEditCat({...editCat,name:e.target.value})} /></div>
            <div><button className="btn btn-secondary" disabled={!editCatId||mCatUpd.isPending} onClick={()=>mCatUpd.mutate()}>Update category</button></div>
          </div>}
          <div className="table-wrap"><table className="table"><thead><tr><th>Code</th><th>Name</th><th>ID</th></tr></thead><tbody>
            {rows(catsQ).map((c: any) => <tr key={c.id}><td className="mono">{c.code}</td><td>{c.name}</td><td className="mono muted">{c.id}</td></tr>)}
            {rows(catsQ).length === 0 && <tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No categories</div></div></td></tr>}
          </tbody></table></div>
        </div>
      </div>
    </div>
  );
}
