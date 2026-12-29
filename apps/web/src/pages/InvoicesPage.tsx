import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

type InvoiceListItem = {
  id: string;
  status: string;
  supplierName: string | null;
  supplierId: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  currencyCode: string | null;
  total: string | null;
  blockerCount: number;
  warningCount: number;
  createdAt: string;
};

type ListResponse = { items: InvoiceListItem[]; nextCursor?: string | null; hasMore?: boolean };

const STATUS_OPTIONS = ['', 'DRAFT', 'EXTRACTION_PENDING', 'NEEDS_REVIEW', 'VALIDATED', 'REJECTED'] as const;
const SEVERITY_OPTIONS = ['', 'BLOCKER', 'WARNING', 'INFO'] as const;

function errMsg(e: unknown): string {
  const er = e as ApiError;
  if (!er) return 'Request failed.';
  if (er.status === 403) return 'Permission denied.';
  return er.message || 'Request failed.';
}

function fmtDate(v?: string | null) {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString();
}

export function InvoicesPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const canRead = hasPermission('invoices.read');
  const canManage = hasPermission('invoices.manage');
  const [status, setStatus] = useState('');
  const [severity, setSeverity] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploadSupplierId, setUploadSupplierId] = useState('');
  const [uploadPoId, setUploadPoId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const queryPath = useMemo(() => {
    const p = new URLSearchParams();
    if (status) p.set('status', status);
    if (severity) p.set('severity', severity);
    if (supplierId.trim()) p.set('supplierId', supplierId.trim());
    p.set('limit', '50');
    const qs = p.toString();
    return `/api/v1/supplier-invoices${qs ? `?${qs}` : ''}`;
  }, [status, severity, supplierId]);

  const list = useQuery({
    queryKey: ['supplier-invoices', queryPath],
    queryFn: () => api.get<ListResponse>(queryPath),
    enabled: canRead,
  });

  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Select a PDF, PNG, or JPG file.');
      const form = new FormData();
      form.append('file', file);
      if (uploadSupplierId.trim()) form.append('supplierId', uploadSupplierId.trim());
      if (uploadPoId.trim()) form.append('purchaseOrderId', uploadPoId.trim());
      return api.postForm<{ id: string; status: string }>('/api/v1/supplier-invoices', form);
    },
    onSuccess: (res) => {
      setError(null);
      setNotice(`Invoice uploaded (${res.id}). Status: ${res.status}. Review is required before validation.`);
      setFile(null);
      setUploadSupplierId('');
      setUploadPoId('');
      void qc.invalidateQueries({ queryKey: ['supplier-invoices'] });
    },
    onError: (e) => {
      setNotice(null);
      setError(errMsg(e));
    },
  });

  if (!canRead) {
    return <div className="alert alert-danger">You do not have permission to view invoices (requires invoices.read).</div>;
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', marginBottom: 16, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>Supplier invoices</h1>
          <div className="muted" style={{ marginTop: 4 }}>
            Local OCR extraction (Tesseract PDF/image). Human review and validation are mandatory. No accounting posting, payment, or stock mutation is performed.
          </div>
        </div>
      </div>

      {notice ? <div className="alert" style={{ marginBottom: 12, border: '1px solid #b7ebc6', background: '#f3fbf5' }}>{notice}</div> : null}
      {error ? <div className="alert alert-danger" style={{ marginBottom: 12 }}>{error}</div> : null}

      {canManage ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Upload supplier invoice (PDF/JPG/PNG, max 10 MB)</div>
          <div className="muted" style={{ marginBottom: 10, fontSize: 13 }}>
            Files are stored locally outside the public folder and scoped to your organization. Malware scanning is not implemented; only local/test-safe files should be used.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
            <label style={{ display: 'grid', gap: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>Invoice file *</span>
              <input data-testid="invoice-upload-file" type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>Supplier ID (optional)</span>
              <input data-testid="invoice-upload-supplier-id" value={uploadSupplierId} onChange={(e) => setUploadSupplierId(e.target.value)} placeholder="UUID" style={{ minWidth: 280 }} />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>Purchase order ID (optional)</span>
              <input data-testid="invoice-upload-po-id" value={uploadPoId} onChange={(e) => setUploadPoId(e.target.value)} placeholder="UUID" style={{ minWidth: 280 }} />
            </label>
            <button data-testid="invoice-upload-submit" className="btn" disabled={upload.isPending || !file} onClick={() => upload.mutate()}>
              {upload.isPending ? 'Uploading...' : 'Upload & extract'}
            </button>
          </div>
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>Status</span>
            <select data-testid="invoice-filter-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s || 'All statuses'}</option>)}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>Severity</span>
            <select data-testid="invoice-filter-severity" value={severity} onChange={(e) => setSeverity(e.target.value)}>
              {SEVERITY_OPTIONS.map((s) => <option key={s} value={s}>{s || 'Any severity'}</option>)}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>Supplier ID</span>
            <input data-testid="invoice-filter-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} placeholder="UUID" style={{ minWidth: 280 }} />
          </label>
          <button className="btn" onClick={() => void list.refetch()} disabled={list.isFetching}>{list.isFetching ? 'Refreshing...' : 'Refresh'}</button>
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 700, marginBottom: 8 }}>Invoices</div>
        {list.isLoading ? <div className="muted">Loading...</div> : null}
        {list.isError ? <div className="alert alert-danger">{errMsg(list.error)}</div> : null}
        {!list.isLoading && !list.isError ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="table" data-testid="invoice-list-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Supplier</th>
                  <th>Date</th>
                  <th>Total</th>
                  <th>Status</th>
                  <th>Findings</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {(list.data?.items ?? []).map((inv) => (
                  <tr key={inv.id}>
                    <td>
                      <Link to={`/invoices/${inv.id}`} data-testid={`invoice-open-${inv.id}`}>
                        {inv.invoiceNumber || inv.id.slice(0, 8)}
                      </Link>
                    </td>
                    <td>{inv.supplierName || inv.supplierId || '-'}</td>
                    <td>{inv.invoiceDate || '-'}</td>
                    <td>{inv.total ? `${inv.total} ${inv.currencyCode ?? ''}`.trim() : '-'}</td>
                    <td><span data-testid={`invoice-status-${inv.id}`}>{inv.status}</span></td>
                    <td>
                      {inv.blockerCount > 0 ? <span style={{ color: '#b42318', fontWeight: 600 }}>{inv.blockerCount} blocker(s)</span> : <span className="muted">0 blockers</span>}
                      {inv.warningCount > 0 ? <span className="muted"> · {inv.warningCount} warning(s)</span> : null}
                    </td>
                    <td>{fmtDate(inv.createdAt)}</td>
                  </tr>
                ))}
                {(list.data?.items ?? []).length === 0 ? (
                  <tr><td colSpan={7} className="muted">No invoices found.</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}
