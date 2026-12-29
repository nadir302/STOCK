import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, fetchAuthedBlob } from '../lib/api';
import { useAuth } from '../lib/auth';

type FieldView = {
  value: unknown;
  raw?: string | null;
  confidence?: number;
  confidenceBand?: string;
  status?: string;
  source?: string;
  evidence?: string | null;
};

type Line = {
  id: string;
  lineNo: number;
  productId?: string | null;
  extractedProductReference?: string | null;
  description: string;
  quantity: string | null;
  unitText?: string | null;
  baseUnitId?: string | null;
  unitPrice: string | null;
  discountAmount: string | null;
  taxRate?: string | null;
  taxAmount?: string | null;
  lineTotal: string | null;
};

type Finding = {
  id: string;
  severity: 'INFO' | 'WARNING' | 'BLOCKER';
  code: string;
  message: string;
  field?: string | null;
  expectedValue?: string | null;
  observedValue?: string | null;
  tolerance?: string | null;
  createdAt: string;
};

type AuditEvent = {
  id: string;
  action: string;
  outcome: string;
  actorUserId?: string | null;
  requestId?: string | null;
  metadata?: unknown;
  occurredAt: string;
};

type Extraction = {
  id: string;
  attemptNo: number;
  status: string;
  source: string;
  errorCode?: string | null;
  warnings?: string[];
  ocrConfidence?: number | null;
  createdAt: string;
  fieldExtractions?: Record<string, FieldView>;
};

type InvoiceDetail = {
  id: string;
  supplierId?: string | null;
  supplierNameRaw?: string | null;
  supplierName?: string | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  currencyCode?: string | null;
  poReference?: string | null;
  subtotal?: string | null;
  taxTotal?: string | null;
  total?: string | null;
  status: string;
  extractionStatus: string;
  matchingStatus: string;
  originalFilename: string;
  mimeType: string;
  uploadedByUserId?: string | null;
  validatedByUserId?: string | null;
  validatedAt?: string | null;
  rejectedByUserId?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  purchaseOrderId?: string | null;
  overrideReason?: string | null;
  lines: Line[];
  extractions: Extraction[];
  latestExtraction: Extraction | null;
  findings?: Finding[];
  match?: { id: string; summary?: unknown; findings?: Finding[] } | null;
  audit: AuditEvent[];
};

function errMsg(e: unknown): string {
  const er = e as ApiError;
  if (!er) return 'Request failed.';
  if (er.status === 403) return 'Permission denied (check role/permission).';
  if (er.status === 409) return `Conflict: ${er.message || er.code}`;
  return er.message || 'Request failed.';
}
function fmt(v?: string | null) { return v == null || v === '' ? '-' : v; }
function fmtDate(v?: string | null) {
  if (!v) return '-';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString();
}
function confLabel(f?: FieldView) {
  if (!f) return '';
  if (f.value === null || f.value === undefined) return 'not found';
  const pct = typeof f.confidence === 'number' ? ` ${(f.confidence * 100).toFixed(0)}%` : '';
  return `${(f.confidenceBand ?? f.status ?? 'unknown').toLowerCase()}${pct}`;
}

export function InvoiceDetailPage() {
  const { id = '' } = useParams();
  const { hasPermission, user } = useAuth();
  const qc = useQueryClient();
  const canRead = hasPermission('invoices.read');
  const canManage = hasPermission('invoices.manage');
  const canValidate = hasPermission('invoices.validate');

  const q = useQuery({
    queryKey: ['supplier-invoice', id],
    queryFn: () => api.get<InvoiceDetail>(`/api/v1/supplier-invoices/${id}`),
    enabled: canRead && !!id,
  });

  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [fileType, setFileType] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  useEffect(() => {
    let revoke: string | null = null;
    async function load() {
      if (!canRead || !id) return;
      try {
        const r = await fetchAuthedBlob(`/api/v1/supplier-invoices/${id}/file`);
        const url = URL.createObjectURL(r.blob);
        revoke = url;
        setFileUrl(url);
        setFileType(r.contentType ?? r.blob.type ?? null);
      } catch (e) {
        setFileErr(errMsg(e));
      }
    }
    void load();
    return () => { if (revoke) URL.revokeObjectURL(revoke); };
  }, [canRead, id]);

  const inv = q.data;
  const [form, setForm] = useState({
    supplierId: '', supplierName: '', invoiceNumber: '', invoiceDate: '', dueDate: '',
    currencyCode: '', poReference: '', subtotal: '', taxTotal: '', total: '', purchaseOrderId: '',
  });
  const [lines, setLines] = useState<Line[]>([]);
  const [matchPoId, setMatchPoId] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inv) return;
    setForm({
      supplierId: inv.supplierId ?? '',
      supplierName: inv.supplierNameRaw ?? inv.supplierName ?? '',
      invoiceNumber: inv.invoiceNumber ?? '',
      invoiceDate: inv.invoiceDate ?? '',
      dueDate: inv.dueDate ?? '',
      currencyCode: inv.currencyCode ?? '',
      poReference: inv.poReference ?? '',
      subtotal: inv.subtotal ?? '',
      taxTotal: inv.taxTotal ?? '',
      total: inv.total ?? '',
      purchaseOrderId: inv.purchaseOrderId ?? '',
    });
    setLines(inv.lines.map((l) => ({ ...l })));
    setMatchPoId(inv.purchaseOrderId ?? '');
  }, [inv]);

  const refresh = async () => { await qc.invalidateQueries({ queryKey: ['supplier-invoice', id] }); await qc.invalidateQueries({ queryKey: ['supplier-invoices'] }); };

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        supplierId: form.supplierId.trim() || null,
        supplierName: form.supplierName.trim() || null,
        invoiceNumber: form.invoiceNumber.trim() || null,
        invoiceDate: form.invoiceDate || null,
        dueDate: form.dueDate || null,
        currencyCode: form.currencyCode.trim().toUpperCase() || null,
        poReference: form.poReference.trim() || null,
        subtotal: form.subtotal.trim() || null,
        taxTotal: form.taxTotal.trim() || null,
        total: form.total.trim() || null,
        purchaseOrderId: form.purchaseOrderId.trim() || null,
        lines: lines.map((l, i) => ({
          lineNo: i + 1,
          productId: l.productId || null,
          extractedProductReference: l.extractedProductReference || null,
          description: l.description ?? '',
          quantity: String(l.quantity ?? '0'),
          unitText: l.unitText || null,
          baseUnitId: l.baseUnitId || null,
          unitPrice: String(l.unitPrice ?? '0'),
          discountAmount: String(l.discountAmount ?? '0'),
          taxRate: l.taxRate || null,
          taxAmount: l.taxAmount || null,
          lineTotal: String(l.lineTotal ?? '0'),
        })),
      };
      return api.post(`/api/v1/supplier-invoices/${id}/update`, payload);
    },
    onSuccess: async () => { setNotice('Corrections saved. Matching was refreshed.'); setError(null); await refresh(); },
    onError: (e) => { setError(errMsg(e)); setNotice(null); },
  });

  const runMatch = useMutation({
    mutationFn: async () => api.post(`/api/v1/supplier-invoices/${id}/match`, { purchaseOrderId: matchPoId.trim() || null, auto: !matchPoId.trim() }),
    onSuccess: async () => { setNotice('Matching run completed.'); setError(null); await refresh(); },
    onError: (e) => { setError(errMsg(e)); setNotice(null); },
  });

  const extract = useMutation({
    mutationFn: async () => api.post(`/api/v1/supplier-invoices/${id}/extract`, { force: true }),
    onSuccess: async () => { setNotice('Extraction re-run completed. Review the result before validation.'); setError(null); await refresh(); },
    onError: (e) => { setError(errMsg(e)); setNotice(null); },
  });

  const validate = useMutation({
    mutationFn: async () => api.post(`/api/v1/supplier-invoices/${id}/validate`, overrideReason.trim() ? { overrideReason: overrideReason.trim() } : {}),
    onSuccess: async () => { setNotice('Invoice validated. No accounting/payment/stock posting was performed.'); setError(null); await refresh(); },
    onError: (e) => { setError(errMsg(e)); setNotice(null); },
  });

  const reject = useMutation({
    mutationFn: async () => api.post(`/api/v1/supplier-invoices/${id}/reject`, { reason: rejectReason.trim() }),
    onSuccess: async () => { setNotice('Invoice rejected.'); setError(null); await refresh(); },
    onError: (e) => { setError(errMsg(e)); setNotice(null); },
  });

  const isUploader = !!inv?.uploadedByUserId && inv.uploadedByUserId === user?.userId;
  const canActOnValidation = canValidate && !isUploader && inv?.status !== 'VALIDATED' && inv?.status !== 'REJECTED';
  const findings = inv?.match?.findings ?? inv?.findings ?? [];
  const blockers = useMemo(() => findings.filter((f) => f.severity === 'BLOCKER'), [findings]);
  const warnings = useMemo(() => findings.filter((f) => f.severity === 'WARNING'), [findings]);
  const latest = inv?.latestExtraction;
  const fieldMeta = latest?.fieldExtractions ?? {};

  function updateLine(i: number, key: keyof Line, value: string) {
    setLines((prev) => prev.map((l, idx) => idx === i ? { ...l, [key]: value } : l));
  }
  function addLine() {
    setLines((prev) => [...prev, { id: `new-${prev.length + 1}`, lineNo: prev.length + 1, description: '', quantity: '1', unitPrice: '0', discountAmount: '0', lineTotal: '0' }]);
  }
  function removeLine(i: number) {
    setLines((prev) => prev.filter((_, idx) => idx !== i).map((l, idx) => ({ ...l, lineNo: idx + 1 })));
  }

  if (!canRead) return <div className="alert alert-danger">You do not have permission to view invoices (requires invoices.read).</div>;
  if (q.isLoading) return <div className="muted">Loading invoice...</div>;
  if (q.isError || !inv) return <div className="alert alert-danger">{q.isError ? errMsg(q.error) : 'Invoice not found.'}</div>;

  return (
    <div>
      <div style={{ marginBottom: 12 }}>
        <Link to="/invoices">← Back to invoices</Link>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>Invoice {inv.invoiceNumber || inv.id.slice(0, 8)}</h1>
          <div className="muted" style={{ marginTop: 4 }}>
            Status: <strong data-testid="invoice-detail-status">{inv.status}</strong> · Extraction: {inv.extractionStatus} · Matching: {inv.matchingStatus}
          </div>
          <div className="muted" style={{ marginTop: 4, fontSize: 12 }}>
            Local/test OCR only. Validation is a human control. No accounting posting, payment, or stock change happens here.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'start', flexWrap: 'wrap' }}>
          {canManage && inv.status !== 'VALIDATED' && inv.status !== 'REJECTED' ? (
            <button className="btn" data-testid="invoice-extract" onClick={() => extract.mutate()} disabled={extract.isPending}>{extract.isPending ? 'Extracting...' : 'Re-run extraction'}</button>
          ) : null}
        </div>
      </div>

      {notice ? <div className="alert" style={{ marginBottom: 12, border: '1px solid #b7ebc6', background: '#f3fbf5' }}>{notice}</div> : null}
      {error ? <div className="alert alert-danger" style={{ marginBottom: 12 }} data-testid="invoice-detail-error">{error}</div> : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div className="card">
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Original file</div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{inv.originalFilename} ({inv.mimeType})</div>
          {fileErr ? <div className="alert alert-danger">{fileErr}</div> : null}
          {!fileUrl && !fileErr ? <div className="muted">Loading file...</div> : null}
          {fileUrl && fileType?.includes('pdf') ? (
            <iframe title="Invoice file" src={fileUrl} style={{ width: '100%', height: 520, border: '1px solid #ddd', borderRadius: 8, background: '#fff' }} />
          ) : null}
          {fileUrl && !fileType?.includes('pdf') ? (
            <img src={fileUrl} alt="Invoice" style={{ width: '100%', maxHeight: 720, objectFit: 'contain', border: '1px solid #ddd', borderRadius: 8, background: '#fff' }} />
          ) : null}
          {fileUrl ? <div style={{ marginTop: 8 }}><a href={fileUrl} download={inv.originalFilename}>Download file</a></div> : null}
        </div>

        <div className="card">
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Extracted fields (review/correct)</div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>Confidence is shown from the latest extraction. Correct values before validation.</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {([
              ['supplierName', 'Supplier name'],
              ['invoiceNumber', 'Invoice number'],
              ['invoiceDate', 'Invoice date (YYYY-MM-DD)'],
              ['dueDate', 'Due date (YYYY-MM-DD)'],
              ['currencyCode', 'Currency'],
              ['poReference', 'PO reference'],
              ['subtotal', 'Subtotal'],
              ['taxTotal', 'Tax total'],
              ['total', 'Total'],
              ['supplierId', 'Supplier ID (UUID)'],
              ['purchaseOrderId', 'Purchase order ID (UUID)'],
            ] as const).map(([key, label]) => (
              <label key={key} style={{ display: 'grid', gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  {label}
                  {fieldMeta[key as string] ? <span style={{ marginLeft: 6, color: '#666' }}>({confLabel(fieldMeta[key as string])})</span> : null}
                </span>
                <input
                  data-testid={`invoice-field-${key}`}
                  value={(form as any)[key] ?? ''}
                  onChange={(e) => setForm((p) => ({ ...p, [key]: e.target.value }))}
                  disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'}
                />
              </label>
            ))}
          </div>
          {canManage && inv.status !== 'VALIDATED' && inv.status !== 'REJECTED' ? (
            <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
              <button className="btn" data-testid="invoice-save" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Saving...' : 'Save corrections'}</button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', marginBottom: 8 }}>
          <div style={{ fontWeight: 700 }}>Line items</div>
          {canManage && inv.status !== 'VALIDATED' && inv.status !== 'REJECTED' ? <button className="btn" onClick={addLine}>Add line</button> : null}
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="table" data-testid="invoice-lines-table">
            <thead>
              <tr>
                <th>#</th><th>Product ref</th><th>Description</th><th>Qty</th><th>Unit price</th><th>Discount</th><th>Tax</th><th>Line total</th><th></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.id || i}>
                  <td>{i + 1}</td>
                  <td><input value={l.extractedProductReference ?? ''} onChange={(e) => updateLine(i, 'extractedProductReference', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ width: 110 }} /></td>
                  <td><input value={l.description ?? ''} onChange={(e) => updateLine(i, 'description', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ minWidth: 220 }} /></td>
                  <td><input value={l.quantity ?? ''} onChange={(e) => updateLine(i, 'quantity', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ width: 80 }} /></td>
                  <td><input value={l.unitPrice ?? ''} onChange={(e) => updateLine(i, 'unitPrice', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ width: 90 }} /></td>
                  <td><input value={l.discountAmount ?? ''} onChange={(e) => updateLine(i, 'discountAmount', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ width: 80 }} /></td>
                  <td><input value={l.taxAmount ?? ''} onChange={(e) => updateLine(i, 'taxAmount', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ width: 80 }} /></td>
                  <td><input value={l.lineTotal ?? ''} onChange={(e) => updateLine(i, 'lineTotal', e.target.value)} disabled={!canManage || inv.status === 'VALIDATED' || inv.status === 'REJECTED'} style={{ width: 90 }} /></td>
                  <td>{canManage && inv.status !== 'VALIDATED' && inv.status !== 'REJECTED' ? <button className="btn" onClick={() => removeLine(i)}>Remove</button> : null}</td>
                </tr>
              ))}
              {lines.length === 0 ? <tr><td colSpan={9} className="muted">No lines extracted. Add lines manually if needed.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 16, marginTop: 16 }}>
        <div className="card">
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Matching / differences</div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>Compare against a purchase order and received goods. This does not post stock or accounting.</div>
          <label style={{ display: 'grid', gap: 4, marginBottom: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Purchase order ID (leave empty to auto-detect by PO reference)</span>
            <input data-testid="invoice-match-po-id" value={matchPoId} onChange={(e) => setMatchPoId(e.target.value)} placeholder="UUID" />
          </label>
          {canManage && inv.status !== 'VALIDATED' && inv.status !== 'REJECTED' ? (
            <button className="btn" data-testid="invoice-run-match" onClick={() => runMatch.mutate()} disabled={runMatch.isPending}>{runMatch.isPending ? 'Matching...' : 'Run match'}</button>
          ) : null}
          <div style={{ marginTop: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Blockers ({blockers.length})</div>
            {blockers.length === 0 ? <div className="muted">No blockers.</div> : (
              <ul data-testid="invoice-blockers">
                {blockers.map((f) => <li key={f.id} style={{ marginBottom: 6 }}><strong>{f.code}</strong>: {f.message}{f.field ? <span className="muted"> ({f.field})</span> : null}{f.expectedValue || f.observedValue ? <div className="muted" style={{ fontSize: 12 }}>expected: {fmt(f.expectedValue)} · observed: {fmt(f.observedValue)}</div> : null}</li>)}
              </ul>
            )}
            <div style={{ fontWeight: 600, margin: '10px 0 6px' }}>Warnings ({warnings.length})</div>
            {warnings.length === 0 ? <div className="muted">No warnings.</div> : (
              <ul data-testid="invoice-warnings">
                {warnings.map((f) => <li key={f.id} style={{ marginBottom: 6 }}><strong>{f.code}</strong>: {f.message}{f.field ? <span className="muted"> ({f.field})</span> : null}</li>)}
              </ul>
            )}
          </div>
        </div>

        <div className="card">
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Validation decision</div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
            Validation requires <code>invoices.validate</code> and cannot be performed by the uploader (SoD). Duplicate exact matches are always blocked.
          </div>
          {isUploader ? <div className="alert alert-danger" style={{ marginBottom: 8 }} data-testid="invoice-sod-warning">You uploaded this invoice. A different user must validate or reject it.</div> : null}
          {inv.status === 'VALIDATED' ? <div className="alert" style={{ marginBottom: 8, border: '1px solid #b7ebc6', background: '#f3fbf5' }}>Validated at {fmtDate(inv.validatedAt)}.</div> : null}
          {inv.status === 'REJECTED' ? <div className="alert alert-danger" style={{ marginBottom: 8 }}>Rejected: {inv.rejectionReason || '-'}</div> : null}

          <label style={{ display: 'grid', gap: 4, marginBottom: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Override reason (only for non-duplicate blockers when policy allows)</span>
            <input data-testid="invoice-override-reason" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} disabled={!canActOnValidation} />
          </label>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <button className="btn" data-testid="invoice-validate" onClick={() => validate.mutate()} disabled={!canActOnValidation || validate.isPending}>{validate.isPending ? 'Validating...' : 'Validate (human)'}</button>
          </div>

          <label style={{ display: 'grid', gap: 4, marginBottom: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Reject reason</span>
            <input data-testid="invoice-reject-reason" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} disabled={!canActOnValidation} />
          </label>
          <button className="btn" data-testid="invoice-reject" onClick={() => reject.mutate()} disabled={!canActOnValidation || reject.isPending || !rejectReason.trim()}>{reject.isPending ? 'Rejecting...' : 'Reject'}</button>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div style={{ fontWeight: 700, marginBottom: 8 }}>Audit timeline</div>
        <div style={{ overflowX: 'auto' }}>
          <table className="table" data-testid="invoice-audit-table">
            <thead><tr><th>Time</th><th>Action</th><th>Outcome</th><th>Actor</th><th>Details</th></tr></thead>
            <tbody>
              {(inv.audit ?? []).map((a) => (
                <tr key={a.id}>
                  <td>{fmtDate(a.occurredAt)}</td>
                  <td>{a.action}</td>
                  <td>{a.outcome}</td>
                  <td style={{ fontSize: 12 }}>{a.actorUserId || '-'}</td>
                  <td style={{ fontSize: 12, maxWidth: 420, whiteSpace: 'pre-wrap' }}>{a.metadata ? JSON.stringify(a.metadata) : '-'}</td>
                </tr>
              ))}
              {(inv.audit ?? []).length === 0 ? <tr><td colSpan={5} className="muted">No audit events.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
