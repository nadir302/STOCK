import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

type Product = { id: string; sku: string; name: string; productType: string; status: string; baseUnitId: string; categoryId?: string | null; trackLots: boolean; trackSerials: boolean; };
type Unit = { id: string; code: string; name: string };
type Category = { id: string; code: string; name: string };

export function ProductsPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [show, setShow] = useState(false);
  const [form, setForm] = useState({ sku: '', name: '', productType: 'RAW_MATERIAL', baseUnitId: '', categoryId: '', trackLots: false, trackSerials: false });
  const [err, setErr] = useState<string | null>(null);

  const productsQ = useQuery({ queryKey: ['products'], queryFn: () => api.get<Product[]>('/api/v1/products') });
  const unitsQ = useQuery({ queryKey: ['units'], queryFn: () => api.get<Unit[]>('/api/v1/units') });
  const catsQ = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/api/v1/categories') });

  const create = useMutation({
    mutationFn: () => api.post<Product>('/api/v1/products', { sku: form.sku.trim(), name: form.name.trim(), productType: form.productType, baseUnitId: form.baseUnitId, categoryId: form.categoryId || undefined, trackLots: form.trackLots, trackSerials: form.trackSerials, status: 'ACTIVE' }),
    onSuccess: () => { setShow(false); setForm({ sku:'',name:'',productType:'RAW_MATERIAL',baseUnitId:'',categoryId:'',trackLots:false,trackSerials:false }); setErr(null); qc.invalidateQueries({queryKey:['products']}); },
    onError: (e: ApiError) => setErr(e.message || 'Failed to create product.'),
  });

  const rows = useMemo(() => {
    const list = Array.isArray(productsQ.data) ? productsQ.data : [];
    const s = q.trim().toLowerCase();
    if (!s) return list;
    return list.filter((p) => [p.sku,p.name,p.productType,p.status].some((v) => String(v||'').toLowerCase().includes(s)));
  }, [productsQ.data, q]);

  return (
    <div className="page">
      <div className="page-header">
        <div><h1 className="page-title">Products & Catalog</h1><p className="page-subtitle">Manage product master data used across inventory, procurement, manufacturing and sales.</p></div>
        {hasPermission('products.manage') ? <button className="btn btn-primary" onClick={()=>setShow(v=>!v)}><Plus size={15}/> New product</button> : null}
      </div>

      {show ? (
        <div className="card card-pad" style={{marginBottom:16}}>
          <div style={{fontWeight:600,marginBottom:12}}>Create product</div>
          {err ? <div className="alert alert-danger" style={{marginBottom:12}}>{err}</div> : null}
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}>
            <label className="field"><span className="field-label">SKU *</span><input className="input" value={form.sku} onChange={e=>setForm({...form,sku:e.target.value})} placeholder="RM-001" /></label>
            <label className="field"><span className="field-label">Name *</span><input className="input" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Product name" /></label>
            <label className="field"><span className="field-label">Type *</span>
              <select className="select" value={form.productType} onChange={e=>setForm({...form,productType:e.target.value})}>
                <option value="RAW_MATERIAL">Raw material</option><option value="FINISHED_GOOD">Finished good</option><option value="SEMI_FINISHED">Semi-finished</option><option value="PACKAGING">Packaging</option><option value="SPARE_PART">Spare part</option>
              </select>
            </label>
            <label className="field"><span className="field-label">Base unit *</span>
              <select className="select" value={form.baseUnitId} onChange={e=>setForm({...form,baseUnitId:e.target.value})}>
                <option value="">Select unit</option>
                {(unitsQ.data||[]).map(u=><option key={u.id} value={u.id}>{u.code} — {u.name}</option>)}
              </select>
            </label>
            <label className="field"><span className="field-label">Category</span>
              <select className="select" value={form.categoryId} onChange={e=>setForm({...form,categoryId:e.target.value})}>
                <option value="">None</option>
                {(catsQ.data||[]).map(c=><option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
              </select>
            </label>
          </div>
          <div style={{display:'flex',gap:16,marginTop:12,alignItems:'center'}}>
            <label style={{display:'flex',gap:8,alignItems:'center',fontSize:13,color:'var(--text-secondary)'}}><input type="checkbox" checked={form.trackLots} onChange={e=>setForm({...form,trackLots:e.target.checked})}/> Track lots</label>
            <label style={{display:'flex',gap:8,alignItems:'center',fontSize:13,color:'var(--text-secondary)'}}><input type="checkbox" checked={form.trackSerials} onChange={e=>setForm({...form,trackSerials:e.target.checked})}/> Track serials</label>
          </div>
          <div style={{display:'flex',gap:8,marginTop:16}}>
            <button className="btn btn-primary" disabled={create.isPending || !form.sku || !form.name || !form.baseUnitId} onClick={()=>{setErr(null); create.mutate();}}>{create.isPending ? 'Creating…' : 'Create product'}</button>
            <button className="btn btn-secondary" onClick={()=>setShow(false)}>Cancel</button>
          </div>
        </div>
      ) : null}

      <div className="card">
        <div style={{padding:'14px 16px',borderBottom:'1px solid var(--border)',display:'flex',gap:12,alignItems:'center',justifyContent:'space-between',flexWrap:'wrap'}}>
          <div style={{position:'relative',width:'min(360px,100%)'}}>
            <Search size={15} style={{position:'absolute',left:10,top:10,color:'var(--text-muted)'}} />
            <input className="input" style={{paddingLeft:32}} placeholder="Search SKU, name, type, status…" value={q} onChange={e=>setQ(e.target.value)} />
          </div>
          <div style={{fontSize:12,color:'var(--text-muted)'}}>{rows.length} product{rows.length===1?'':'s'}</div>
        </div>
        {productsQ.isLoading ? <div style={{padding:20}}><div className="skeleton" style={{height:14,width:'40%',marginBottom:10}}/><div className="skeleton" style={{height:14,width:'70%',marginBottom:10}}/><div className="skeleton" style={{height:14,width:'55%'}}/></div> : null}
        {productsQ.isError ? <div style={{padding:16}}><div className="alert alert-danger">Failed to load products. {(productsQ.error as ApiError)?.message || ''}</div></div> : null}
        {!productsQ.isLoading && !productsQ.isError ? (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>SKU</th><th>Name</th><th>Type</th><th>Status</th><th>Tracking</th><th></th></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="mono" style={{color:'var(--text)'}}>{p.sku}</td>
                    <td style={{fontWeight:500}}>{p.name}</td>
                    <td className="secondary">{p.productType.replace(/_/g,' ')}</td>
                    <td><span className={"badge " + (p.status==='ACTIVE'?'badge-green':'badge-neutral')}>{p.status}</span></td>
                    <td className="secondary">{[p.trackLots?'Lots':null,p.trackSerials?'Serials':null].filter(Boolean).join(', ') || '—'}</td>
                    <td style={{textAlign:'right'}}><Link className="btn btn-ghost btn-sm" to={`/products/${p.id}`}>View</Link></td>
                  </tr>
                ))}
                {rows.length === 0 ? <tr><td colSpan={6}><div className="empty-state"><div className="empty-state-title">No products found</div><div className="empty-state-desc">Create a product or adjust your search filter.</div></div></td></tr> : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}
