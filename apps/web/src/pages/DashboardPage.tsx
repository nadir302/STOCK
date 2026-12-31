import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Package, AlertTriangle, ArrowLeftRight, DollarSign } from 'lucide-react';
import { Link } from 'react-router-dom';
import { MyTasks } from '../components/MyTasks';

function Stat({ label, value, sub, icon: Icon }: { label: string; value: string; sub: string; icon: any }) {
  return (
    <div className="card card-pad" style={{display:'flex',gap:14,alignItems:'flex-start'}}>
      <div style={{width:36,height:36,borderRadius:8,background:'var(--accent-soft)',color:'var(--accent)',display:'flex',alignItems:'center',justifyContent:'center',flex:'0 0 auto'}}><Icon size={18}/></div>
      <div><div style={{fontSize:12,color:'var(--text-muted)',fontWeight:500}}>{label}</div><div style={{fontSize:24,fontWeight:700,color:'var(--text)',marginTop:4,letterSpacing:'-0.01em'}}>{value}</div><div style={{fontSize:12,color:'var(--text-secondary)',marginTop:4}}>{sub}</div></div>
    </div>
  );
}

export function DashboardPage() {
  const { user, hasPermission } = useAuth();
  const canReports = hasPermission('reports.read');
  const canProducts = hasPermission('products.read');
  const canInventory = hasPermission('inventory.read');

  const products = useQuery({ queryKey:['products'], queryFn: () => api.get<any[]>('/api/v1/products'), enabled: canProducts });
  const balances = useQuery({ queryKey:['balances'], queryFn: () => api.get<any>('/api/v1/inventory/balances'), enabled: canInventory });
  const lowStock = useQuery({ queryKey:['report','low-stock'], queryFn: () => api.get<any>('/api/v1/reports/low-stock'), enabled: canReports });
  const valuation = useQuery({ queryKey:['report','valuation'], queryFn: () => api.get<any>('/api/v1/reports/inventory-valuation'), enabled: canReports });
  const movements = useQuery({ queryKey:['movements'], queryFn: () => api.get<any>('/api/v1/inventory/movements'), enabled: canInventory });

  const productCount = Array.isArray(products.data) ? products.data.length : '—';
  const balanceRows = Array.isArray(balances.data) ? balances.data : (balances.data?.items || []);
  const lowRows = Array.isArray(lowStock.data) ? lowStock.data : (lowStock.data?.items || []);
  const valRows = Array.isArray(valuation.data) ? valuation.data : (valuation.data?.items || []);
  const moveRows = Array.isArray(movements.data) ? movements.data : (movements.data?.items || []);
  const totalValue = valRows.reduce((s:number,r:any)=> s + (Number(r.valuationAmount ?? r.totalValue ?? 0) || 0), 0);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Dashboard</h1>
          <p className="page-subtitle">Operational overview for {user?.email}. Data shown only from authorized backend endpoints.</p>
        </div>
        <div style={{fontSize:12,color:'var(--text-muted)'}}>Live data · tenant scoped</div>
      </div>

      <MyTasks permissions={user?.permissions ?? []} />

      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:16,marginBottom:20}}>
        <Stat label="Products" value={canProducts ? String(productCount) : 'No access'} sub={canProducts ? 'In product catalog' : 'products.read required'} icon={Package} />
        <Stat label="Inventory rows" value={canInventory ? String(balanceRows.length) : 'No access'} sub={canInventory ? 'Balance records' : 'inventory.read required'} icon={ArrowLeftRight} />
        <Stat label="Low stock items" value={canReports ? String(lowRows.length) : 'No access'} sub={canReports ? 'From low-stock report' : 'reports.read required'} icon={AlertTriangle} />
        <Stat label="Valuation (sum)" value={canReports ? totalValue.toLocaleString(undefined,{maximumFractionDigits:2}) : 'No access'} sub={canReports ? 'Weighted-average report' : 'reports.read required'} icon={DollarSign} />
      </div>

      <div style={{display:'grid',gridTemplateColumns:'minmax(0,1.5fr) minmax(0,1fr)',gap:16}}>
        <div className="card">
          <div style={{padding:'14px 16px',borderBottom:'1px solid var(--border)',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <div><div style={{fontWeight:600}}>Recent movements</div><div style={{fontSize:12,color:'var(--text-muted)',marginTop:2}}>Latest inventory ledger activity</div></div>
            <Link className="btn btn-ghost btn-sm" to="/inventory/movements">View all</Link>
          </div>
          {!canInventory ? <div style={{padding:16}} className="muted">Inventory permission required.</div> : null}
          {canInventory && movements.isLoading ? <div style={{padding:16}}><div className="skeleton" style={{height:14,width:'60%'}}/></div> : null}
          {canInventory && !movements.isLoading ? (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Type</th><th className="num">Qty</th><th>Product</th><th>Time</th></tr></thead>
              <tbody>
                {moveRows.slice(0,8).map((m:any)=>(<tr key={m.id}><td><span className="badge badge-neutral">{m.movementType}</span></td><td className="num mono">{m.quantity}</td><td className="mono muted">{String(m.productId||'').slice(0,8)}…</td><td className="secondary">{m.occurredAt?new Date(m.occurredAt).toLocaleString():(m.createdAt?new Date(m.createdAt).toLocaleString():'—')}</td></tr>))}
                {moveRows.length===0 ? <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No movements yet</div></div></td></tr> : null}
              </tbody>
            </table></div>
          ) : null}
        </div>

        <div className="card">
          <div style={{padding:'14px 16px',borderBottom:'1px solid var(--border)'}}>
            <div style={{fontWeight:600}}>Low stock</div><div style={{fontSize:12,color:'var(--text-muted)',marginTop:2}}>Items reported below threshold</div>
          </div>
          {!canReports ? <div style={{padding:16}} className="muted">reports.read permission required.</div> : null}
          {canReports && lowStock.isLoading ? <div style={{padding:16}}><div className="skeleton" style={{height:14,width:'60%'}}/></div> : null}
          {canReports && !lowStock.isLoading ? (
            <div style={{padding:8}}>
              {lowRows.slice(0,8).map((r:any,i:number)=>(<div key={i} style={{display:'flex',justifyContent:'space-between',gap:12,padding:'10px 8px',borderBottom:'1px solid var(--border)'}}>
                <div><div style={{fontSize:13,fontWeight:500}}>{r.productName || r.sku || String(r.productId||'').slice(0,8)}</div><div style={{fontSize:12,color:'var(--text-muted)'}}>{r.sku || ''}</div></div>
                <div className="mono" style={{fontSize:12,color:'var(--warning)'}}>{String(r.onHandQuantity ?? r.quantity ?? '—')}</div>
              </div>))}
              {lowRows.length===0 ? <div className="empty-state"><div className="empty-state-title">No low-stock items</div><div className="empty-state-desc">No items currently reported below threshold.</div></div> : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
