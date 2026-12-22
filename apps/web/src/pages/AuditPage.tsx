import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
type Audit = { id: string; action: string; entityType?: string; entityId?: string; actorUserId?: string; createdAt?: string; };
export function AuditPage() {
  const q = useQuery({ queryKey: ['audit'], queryFn: () => api.get<{items: Audit[]}|Audit[]>('/api/v1/admin/audit-logs') });
  const rows: Audit[] = Array.isArray(q.data) ? q.data : (q.data?.items || []);
  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Audit History</h1><p className="page-subtitle">Tenant-scoped audit trail of administrative and operational actions.</p></div></div>
      <div className="card">
        {q.isLoading ? <div style={{padding:20}}><div className="skeleton" style={{height:14,width:'50%'}}/></div> : null}
        {q.isError ? <div style={{padding:16}}><div className="alert alert-danger">Failed to load audit logs. {(q.error as ApiError)?.status===403 ? 'You do not have permission to view audit logs.' : (q.error as ApiError)?.message}</div></div> : null}
        {!q.isLoading && !q.isError ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Action</th><th>Entity</th><th>Actor</th><th>Time</th></tr></thead>
            <tbody>
              {rows.map(a => (<tr key={a.id}><td style={{fontWeight:500}}>{a.action}</td><td className="secondary">{a.entityType || '—'} {a.entityId ? <span className="mono muted">{a.entityId.slice(0,8)}…</span> : null}</td><td className="mono muted">{a.actorUserId ? a.actorUserId.slice(0,8)+'…' : '—'}</td><td className="secondary">{a.createdAt ? new Date(a.createdAt).toLocaleString() : '—'}</td></tr>))}
              {rows.length===0 ? <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No audit events</div><div className="empty-state-desc">Audit events will appear as actions are performed.</div></div></td></tr> : null}
            </tbody>
          </table></div>
        ) : null}
      </div>
    </div>
  );
}
