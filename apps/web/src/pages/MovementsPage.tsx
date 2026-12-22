import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
type Movement = { id: string; movementType: string; operation?: string; quantity: string; productId: string; occurredAt?: string; createdAt?: string; referenceType?: string | null; referenceId?: string | null; };
export function MovementsPage() {
  const q = useQuery({ queryKey: ['movements'], queryFn: () => api.get<{items: Movement[]}|Movement[]>('/api/v1/inventory/movements') });
  const rows: Movement[] = Array.isArray(q.data) ? q.data : (q.data?.items || []);
  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Stock Movements</h1><p className="page-subtitle">Ledger of inventory movements posted by authorized operations.</p></div></div>
      <div className="card">
        {q.isLoading ? <div style={{padding:20}}><div className="skeleton" style={{height:14,width:'60%'}}/></div> : null}
        {q.isError ? <div style={{padding:16}}><div className="alert alert-danger">Failed to load movements. {(q.error as ApiError)?.message}</div></div> : null}
        {!q.isLoading && !q.isError ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Type</th><th>Product</th><th className="num">Quantity</th><th>Reference</th><th>Occurred</th><th>ID</th></tr></thead>
            <tbody>
              {rows.map(m => (
                <tr key={m.id}>
                  <td><span className="badge badge-neutral">{m.movementType}</span></td>
                  <td className="mono muted">{m.productId.slice(0,8)}…</td>
                  <td className="num mono">{m.quantity}</td>
                  <td className="secondary">{m.referenceType ? `${m.referenceType}` : '—'}</td>
                  <td className="secondary">{m.occurredAt ? new Date(m.occurredAt).toLocaleString() : (m.createdAt ? new Date(m.createdAt).toLocaleString() : '—')}</td>
                  <td className="mono muted">{m.id.slice(0,8)}…</td>
                </tr>
              ))}
              {rows.length===0 ? <tr><td colSpan={6}><div className="empty-state"><div className="empty-state-title">No movements</div><div className="empty-state-desc">Posted inventory movements will appear here.</div></div></td></tr> : null}
            </tbody>
          </table></div>
        ) : null}
      </div>
    </div>
  );
}
