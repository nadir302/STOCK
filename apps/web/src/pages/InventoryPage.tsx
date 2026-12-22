import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { Search } from 'lucide-react';

type Balance = { productId: string; warehouseId: string; storageLocationId?: string; lotId?: string | null; onHandQuantity: string; reservedQuantity: string; quarantinedQuantity: string; availableQuantity?: string; product?: { sku: string; name: string }; warehouse?: { code: string; name: string } };

export function InventoryPage() {
  const [productId, setProductId] = useState('');
  const q = useQuery({ queryKey: ['balances', productId], queryFn: () => api.get<{items: Balance[]}|Balance[]>(`/api/v1/inventory/balances${productId ? `?productId=${encodeURIComponent(productId)}` : ''}`) });
  const rows: Balance[] = Array.isArray(q.data) ? q.data : (q.data?.items || []);

  return (
    <div className="page">
      <div className="page-header">
        <div><h1 className="page-title">Inventory</h1><p className="page-subtitle">On-hand, reserved and quarantined stock by product and location.</p></div>
      </div>
      <div className="card">
        <div style={{padding:'14px 16px',borderBottom:'1px solid var(--border)',display:'flex',gap:12,alignItems:'center',flexWrap:'wrap'}}>
          <div style={{position:'relative',width:'min(420px,100%)'}}>
            <Search size={15} style={{position:'absolute',left:10,top:10,color:'var(--text-muted)'}} />
            <input className="input" style={{paddingLeft:32}} placeholder="Filter by product ID (UUID)…" value={productId} onChange={e=>setProductId(e.target.value)} />
          </div>
          <div style={{fontSize:12,color:'var(--text-muted)'}}>{rows.length} balance row{rows.length===1?'':'s'}</div>
        </div>
        {q.isLoading ? <div style={{padding:20}}><div className="skeleton" style={{height:14,width:'50%',marginBottom:10}}/><div className="skeleton" style={{height:14,width:'70%'}}/></div> : null}
        {q.isError ? <div style={{padding:16}}><div className="alert alert-danger">Failed to load balances. {(q.error as ApiError)?.message}</div></div> : null}
        {!q.isLoading && !q.isError ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Product</th><th>Warehouse</th><th>Location</th><th className="num">On hand</th><th className="num">Reserved</th><th className="num">Quarantined</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td><div style={{fontWeight:500}}>{r.product?.name || <span className="mono">{r.productId.slice(0,8)}…</span>}</div><div className="mono muted" style={{marginTop:2}}>{r.product?.sku || r.productId}</div></td>
                  <td>{r.warehouse?.name || <span className="mono muted">{r.warehouseId.slice(0,8)}…</span>}</td>
                  <td className="mono muted">{r.storageLocationId ? r.storageLocationId.slice(0,8)+'…' : '—'}</td>
                  <td className="num mono">{r.onHandQuantity}</td>
                  <td className="num mono">{r.reservedQuantity}</td>
                  <td className="num mono">{r.quarantinedQuantity}</td>
                </tr>
              ))}
              {rows.length===0 ? <tr><td colSpan={6}><div className="empty-state"><div className="empty-state-title">No inventory balances</div><div className="empty-state-desc">Balances appear after stock movements are posted.</div></div></td></tr> : null}
            </tbody>
          </table></div>
        ) : null}
      </div>
    </div>
  );
}
