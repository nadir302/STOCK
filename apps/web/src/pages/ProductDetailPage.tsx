import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArrowLeft } from 'lucide-react';

type Product = { id: string; sku: string; name: string; productType: string; status: string; baseUnitId: string; categoryId?: string | null; trackLots: boolean; trackSerials: boolean; };

export function ProductDetailPage() {
  const { id = '' } = useParams();
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['product', id], queryFn: () => api.get<Product>(`/api/v1/products/${id}`), enabled: !!id });
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (q.data) setName(q.data.name); }, [q.data]);

  const save = useMutation({
    mutationFn: () => api.post<Product>(`/api/v1/products/${id}/update`, { name: name.trim() }),
    onSuccess: () => { setMsg('Product updated.'); setErr(null); qc.invalidateQueries({queryKey:['product',id]}); qc.invalidateQueries({queryKey:['products']}); },
    onError: (e: ApiError) => { setErr(e.message); setMsg(null); },
  });
  const archive = useMutation({
    mutationFn: () => api.post<Product>(`/api/v1/products/${id}/archive`),
    onSuccess: () => { setMsg('Product archived.'); setErr(null); qc.invalidateQueries({queryKey:['product',id]}); qc.invalidateQueries({queryKey:['products']}); },
    onError: (e: ApiError) => { setErr(e.message); setMsg(null); },
  });

  if (q.isLoading) return <div className="page"><div className="skeleton" style={{height:120}} /></div>;
  if (q.isError) return <div className="page"><div className="alert alert-danger">Failed to load product. {(q.error as ApiError).message}</div></div>;
  const p = q.data!;

  return (
    <div className="page">
      <div style={{marginBottom:16}}><Link to="/products" className="btn btn-ghost btn-sm" style={{paddingLeft:0}}><ArrowLeft size={14}/> Back to products</Link></div>
      <div className="page-header">
        <div><h1 className="page-title">{p.name}</h1><p className="page-subtitle"><span className="mono">{p.sku}</span> · {p.productType.replace(/_/g,' ')}</p></div>
        <span className={"badge " + (p.status==='ACTIVE'?'badge-green':'badge-neutral')}>{p.status}</span>
      </div>
      {msg ? <div className="alert alert-success" style={{marginBottom:16}}>{msg}</div> : null}
      {err ? <div className="alert alert-danger" style={{marginBottom:16}}>{err}</div> : null}
      <div style={{display:'grid',gridTemplateColumns:'minmax(0,2fr) minmax(0,1fr)',gap:16}}>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:14}}>Product details</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:14}}>
            <label className="field"><span className="field-label">Name</span><input className="input" value={name} onChange={e=>setName(e.target.value)} disabled={!hasPermission('products.manage') || p.status!=='ACTIVE'} /></label>
            <div className="field"><span className="field-label">SKU (immutable)</span><div className="input" style={{display:'flex',alignItems:'center',background:'var(--surface-2)',color:'var(--text-secondary)'}}><span className="mono">{p.sku}</span></div></div>
            <div className="field"><span className="field-label">Type</span><div className="input" style={{display:'flex',alignItems:'center',background:'var(--surface-2)',color:'var(--text-secondary)'}}>{p.productType}</div></div>
            <div className="field"><span className="field-label">Tracking</span><div className="input" style={{display:'flex',alignItems:'center',background:'var(--surface-2)',color:'var(--text-secondary)'}}>{[p.trackLots?'Lots':null,p.trackSerials?'Serials':null].filter(Boolean).join(', ')||'None'}</div></div>
          </div>
          {hasPermission('products.manage') && p.status==='ACTIVE' ? (
            <div style={{display:'flex',gap:8,marginTop:16}}>
              <button className="btn btn-primary" onClick={()=>save.mutate()} disabled={save.isPending || !name.trim()}>{save.isPending?'Saving…':'Save changes'}</button>
              <button className="btn btn-danger" onClick={()=>{ if(confirm('Archive this product? This action is controlled by backend rules.')) archive.mutate(); }} disabled={archive.isPending}>Archive</button>
            </div>
          ) : <div style={{marginTop:16,fontSize:12,color:'var(--text-muted)'}}>{!hasPermission('products.manage') ? 'You do not have permission to modify products.' : 'Archived products cannot be edited.'}</div>}
        </div>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:14}}>Identifiers</div>
          <div style={{display:'grid',gap:10,fontSize:13}}>
            <div><div className="field-label">Product ID</div><div className="mono" style={{color:'var(--text-secondary)',marginTop:4,wordBreak:'break-all'}}>{p.id}</div></div>
            <div><div className="field-label">Base unit ID</div><div className="mono" style={{color:'var(--text-secondary)',marginTop:4,wordBreak:'break-all'}}>{p.baseUnitId}</div></div>
            <div><div className="field-label">Category ID</div><div className="mono" style={{color:'var(--text-secondary)',marginTop:4,wordBreak:'break-all'}}>{p.categoryId || '—'}</div></div>
          </div>
        </div>
      </div>
    </div>
  );
}
