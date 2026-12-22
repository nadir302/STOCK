import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
type Warehouse = { id: string; code: string; name: string; status: string; siteId: string };
export function WarehousesPage() {
  const q = useQuery({ queryKey: ['warehouses'], queryFn: () => api.get<Warehouse[]>('/api/v1/warehouses') });
  const rows = Array.isArray(q.data) ? q.data : [];
  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Warehouses</h1><p className="page-subtitle">Physical storage locations used for stock, receiving and production.</p></div></div>
      <div className="card">
        {q.isLoading ? <div style={{padding:20}}><div className="skeleton" style={{height:14,width:'50%'}}/></div> : null}
        {q.isError ? <div style={{padding:16}}><div className="alert alert-danger">Failed to load warehouses. {(q.error as ApiError)?.message}</div></div> : null}
        {!q.isLoading && !q.isError ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Code</th><th>Name</th><th>Status</th><th>ID</th></tr></thead>
            <tbody>
              {rows.map(w => (<tr key={w.id}><td className="mono">{w.code}</td><td style={{fontWeight:500}}>{w.name}</td><td><span className={"badge "+(w.status==='ACTIVE'?'badge-green':'badge-neutral')}>{w.status}</span></td><td className="mono muted">{w.id}</td></tr>))}
              {rows.length===0 ? <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No warehouses</div><div className="empty-state-desc">Warehouses will appear here once created.</div></div></td></tr> : null}
            </tbody>
          </table></div>
        ) : null}
      </div>
    </div>
  );
}
