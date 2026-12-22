import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

type Inspection = { id: string; goodsReceiptId: string; status: string; createdAt?: string };

function errMsg(e: unknown): string {
  const er = e as ApiError;
  if (!er) return 'Request failed.';
  if (er.status === 403) return 'Permission denied / segregation-of-duties or role restriction (backend-authoritative).';
  if (er.status === 409) return `Conflict: ${er.message}`;
  if (er.status === 400) return `Validation: ${er.message}`;
  return er.message || 'Request failed.';
}

export function QualityReturnsPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); };
  const bad = (e: unknown) => { setErr(errMsg(e)); setMsg(null); };

  const inspQ = useQuery({ queryKey: ['inspections'], queryFn: () => api.get<Inspection[] | { items: Inspection[] }>('/api/v1/quality-inspections'), enabled: hasPermission('quality.read') });
  const returnsQ = useQuery({ queryKey: ['customer-returns'], queryFn: () => api.get<any[] | { items: any[] }>('/api/v1/customer-returns'), enabled: hasPermission('sales.read') });
  const inspections = Array.isArray(inspQ.data) ? inspQ.data : (inspQ.data?.items || []);
  const returns = Array.isArray(returnsQ.data) ? returnsQ.data : (returnsQ.data?.items || []);

  const [createInsp, setCreateInsp] = useState({ goodsReceiptId: '', note: '' });
  const [item, setItem] = useState({ inspectionItemId: '', status: 'PASSED', dispositionKind: '', note: '' });
  const [inspId, setInspId] = useState('');
  const [dispositionId, setDispositionId] = useState('');

  const mCreateInsp = useMutation({ mutationFn: () => api.post('/api/v1/quality-inspections', { goodsReceiptId: createInsp.goodsReceiptId.trim(), note: createInsp.note || undefined }), onSuccess: (res: any) => { const id = res?.id || res?.data?.id; ok('Inspection created.' + (id ? ' ID: ' + id : '')); if (id) setInspId(id); qc.invalidateQueries({ queryKey: ['inspections'] }); }, onError: bad });
  const mAddItem = useMutation({ mutationFn: () => api.post('/api/v1/quality-inspections/items', { inspectionItemId: item.inspectionItemId.trim(), status: item.status, ...(item.status === 'FAILED' && item.dispositionKind ? { dispositionKind: item.dispositionKind } : {}), note: item.note || undefined }), onSuccess: () => { ok('Inspection item recorded (immutable once recorded).'); qc.invalidateQueries({ queryKey: ['inspections'] }); }, onError: bad });
  const approveInsp = async () => { if (busy) return; setBusy('approve-insp'); try { await api.post('/api/v1/quality-inspections/approve', { qualityInspectionId: inspId.trim() }); ok('Inspection approved. Outcomes applied by backend (PASSED release / FAILED scrap or supplier-return inventory-side only / QUARANTINED no-release).'); qc.invalidateQueries({ queryKey: ['inspections'] }); } catch (e) { bad(e); } finally { setBusy(null); } };

  const [cr, setCr] = useState({ returnNumber: '', salesOrderId: '', note: '' });
  const [crLine, setCrLine] = useState({ customerReturnId: '', salesShipmentLineId: '', lineNo: '1', returnedQuantity: '', destinationState: 'QUARANTINED', note: '' });
  const [crId, setCrId] = useState('');
  const [disp, setDisp] = useState({ customerReturnLineId: '', dispositionKind: 'RESTOCK', note: '' });

  const mCreateCr = useMutation({ mutationFn: () => api.post('/api/v1/customer-returns', { returnNumber: cr.returnNumber.trim(), salesOrderId: cr.salesOrderId.trim(), note: cr.note || undefined }), onSuccess: (res: any) => { const id = res?.id || res?.data?.id; ok('Customer return created (DRAFT).' + (id ? ' ID: ' + id : '')); if (id) { setCrId(id); setCrLine(v => ({ ...v, customerReturnId: id })); } qc.invalidateQueries({ queryKey: ['customer-returns'] }); }, onError: bad });
  const mCrLine = useMutation({ mutationFn: () => api.post('/api/v1/customer-returns/lines', { customerReturnId: crLine.customerReturnId.trim(), salesShipmentLineId: crLine.salesShipmentLineId.trim(), lineNo: Number(crLine.lineNo || '1'), returnedQuantity: crLine.returnedQuantity.trim(), destinationState: crLine.destinationState, note: crLine.note || undefined }), onSuccess: (res: any) => { const id = res?.id || res?.data?.id; ok('Customer return line added.' + (id ? ' ID: ' + id : '')); if (id) setDisp(v => ({ ...v, customerReturnLineId: id })); qc.invalidateQueries({ queryKey: ['customer-returns'] }); }, onError: bad });
  const crAction = async (label: string, path: string) => { if (busy) return; setBusy(label); try { await api.post(path, { customerReturnId: crId.trim() }); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['customer-returns'] }); } catch (e) { bad(e); } finally { setBusy(null); } };
  const mDisp = useMutation({ mutationFn: () => api.post('/api/v1/customer-returns/dispositions', { customerReturnLineId: disp.customerReturnLineId.trim(), dispositionKind: disp.dispositionKind, note: disp.note || undefined }), onSuccess: (d: any) => { ok('Disposition created (PENDING). Approve to apply.'); if (d?.id) setDispositionId(d.id); qc.invalidateQueries({ queryKey: ['customer-returns'] }); }, onError: bad });
  const approveDisp = async () => { if (busy) return; setBusy('approve-disp'); try { await api.post('/api/v1/customer-returns/dispositions/approve', { dispositionId: dispositionId.trim() }); ok('Disposition approved (terminal). Inventory movement applied per backend rules.'); } catch (e) { bad(e); } finally { setBusy(null); } };

  const canQRead = hasPermission('quality.read');
  const canQManage = hasPermission('quality.inspect');
  const canQApprove = hasPermission('quality.approve');

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Quality Control & Returns</h1><p className="page-subtitle">Goods receipt inspections and customer return dispositions. Approved-scope only: full-line, terminal, no sampling/CAPA/reopen, no SupplierReturn doc linkage.</p></div></div>
      {msg ? <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div> : null}
      {err ? <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div> : null}

      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>Quality inspections (GRN)</div>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.6 }}>Rules enforced by backend: 1 inspection per POSTED GRN, QUARANTINED lines only, full quantity, terminal approval, segregation of duties. PASSED=release to stock; FAILED=scrap or supplier-return inventory-side only; QUARANTINED=no release.</p>
        {!canQRead ? <div className="alert alert-warning">Missing `quality.read`.</div> : (
          <div style={{ display: 'grid', gap: 12 }}>
            {canQManage && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
              <label className="field"><span className="field-label">Goods receipt ID (POSTED, QUARANTINED) *</span><input className="input mono" value={createInsp.goodsReceiptId} onChange={e => setCreateInsp({ ...createInsp, goodsReceiptId: e.target.value })} /></label>
              <label className="field"><span className="field-label">Note</span><input className="input" value={createInsp.note} onChange={e => setCreateInsp({ ...createInsp, note: e.target.value })} /></label>
              <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-primary" disabled={mCreateInsp.isPending || !createInsp.goodsReceiptId} onClick={() => mCreateInsp.mutate()}>{mCreateInsp.isPending ? 'Creating…' : 'Create inspection'}</button></div>
            </div>}
            {canQManage && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <label className="field"><span className="field-label">Inspection item ID *</span><input className="input mono" value={item.inspectionItemId} onChange={e => setItem({ ...item, inspectionItemId: e.target.value })} /></label>
              <label className="field"><span className="field-label">Result</span><select className="select" value={item.status} onChange={e => setItem({ ...item, status: e.target.value })}><option value="PASSED">PASSED</option><option value="FAILED">FAILED</option><option value="QUARANTINED">QUARANTINED</option></select></label>
              <label className="field"><span className="field-label">Disposition (FAILED only)</span><select className="select" value={item.dispositionKind} onChange={e => setItem({ ...item, dispositionKind: e.target.value })}><option value="">(none)</option><option value="SCRAP">SCRAP</option><option value="RETURN_TO_SUPPLIER">RETURN_TO_SUPPLIER</option></select></label>
              <label className="field"><span className="field-label">Note</span><input className="input" value={item.note} onChange={e => setItem({ ...item, note: e.target.value })} /></label>
              <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mAddItem.isPending || !item.inspectionItemId} onClick={() => mAddItem.mutate()}>Record item</button></div>
            </div>}
            <div className="field-hint" style={{ marginTop: 4, fontSize: 12, color: 'var(--text-muted)' }}>Inspection items are created by backend when inspection is created (one per GRN line). Use the inspection item ID from API/state for recording.</div>
            {canQApprove && <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
              <label className="field" style={{ minWidth: 320, flex: '1' }}><span className="field-label">Inspection ID to approve</span><input className="input mono" value={inspId} onChange={e => setInspId(e.target.value)} /></label>
              <button className="btn btn-primary" disabled={!inspId || !!busy} onClick={approveInsp}>Approve inspection</button>
            </div>}
            <div className="table-wrap"><table className="table"><thead><tr><th>ID</th><th>GRN ID</th><th>Status</th></tr></thead><tbody>
              {inspections.map(i => (<tr key={i.id}><td className="mono muted">{i.id}</td><td className="mono muted">{i.goodsReceiptId}</td><td><span className={"badge " + (i.status === 'APPROVED' ? 'badge-green' : 'badge-neutral')}>{i.status}</span></td></tr>))}
              {inspections.length === 0 && <tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No inspections</div></div></td></tr>}
            </tbody></table></div>
          </div>
        )}
      </div>

      <div className="card card-pad">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>Customer returns & disposition (approved scope)</div>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.6 }}>Supported: POSTED+QUARANTINED return lines, full line quantity, one disposition per line, immutable approval, RESTOCK=QUARANTINE_RELEASE, SCRAP=SCRAP, RETURN_TO_SUPPLIER=inventory-side SUPPLIER_RETURN only. Not supported: SupplierReturn doc, partial/multi, cancel/reopen.</p>
        {!hasPermission('sales.read') ? <div className="alert alert-warning">Missing `sales.read`.</div> : (
          <div style={{ display: 'grid', gap: 12 }}>
            {hasPermission('returns.manage_customer_return') && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <label className="field"><span className="field-label">Return # *</span><input className="input" value={cr.returnNumber} onChange={e => setCr({ ...cr, returnNumber: e.target.value })} /></label>
              <label className="field"><span className="field-label">Sales order ID *</span><input className="input mono" value={cr.salesOrderId} onChange={e => setCr({ ...cr, salesOrderId: e.target.value })} /></label>
              <label className="field"><span className="field-label">Note</span><input className="input" value={cr.note} onChange={e => setCr({ ...cr, note: e.target.value })} /></label>
              <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-primary" disabled={mCreateCr.isPending || !cr.returnNumber || !cr.salesOrderId} onClick={() => mCreateCr.mutate()}>Create return</button></div>
            </div>}
            {hasPermission('returns.manage_customer_return') && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <label className="field"><span className="field-label">Return ID *</span><input className="input mono" value={crLine.customerReturnId} onChange={e => setCrLine({ ...crLine, customerReturnId: e.target.value })} /></label>
              <label className="field"><span className="field-label">Sales shipment line ID *</span><input className="input mono" value={crLine.salesShipmentLineId} onChange={e => setCrLine({ ...crLine, salesShipmentLineId: e.target.value })} /></label>
              <label className="field"><span className="field-label">Line no</span><input className="input" value={crLine.lineNo} onChange={e => setCrLine({ ...crLine, lineNo: e.target.value })} /></label>
              <label className="field"><span className="field-label">Returned qty *</span><input className="input" value={crLine.returnedQuantity} onChange={e => setCrLine({ ...crLine, returnedQuantity: e.target.value })} /></label>
              <label className="field"><span className="field-label">Destination state</span><select className="select" value={crLine.destinationState} onChange={e => setCrLine({ ...crLine, destinationState: e.target.value })}><option value="QUARANTINED">QUARANTINED</option><option value="ON_HAND">ON_HAND</option></select></label>
              <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mCrLine.isPending || !crLine.customerReturnId || !crLine.salesShipmentLineId || !crLine.returnedQuantity} onClick={() => mCrLine.mutate()}>Add return line</button></div>
            </div>}
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
              <label className="field" style={{ minWidth: 300, flex: '1' }}><span className="field-label">Return ID (actions)</span><input className="input mono" value={crId} onChange={e => setCrId(e.target.value)} /></label>
              <button className="btn btn-secondary" disabled={!crId || !!busy} onClick={() => crAction('Submit return', '/api/v1/customer-returns/submit')}>Submit</button>
              <button className="btn btn-secondary" disabled={!crId || !!busy} onClick={() => crAction('Post return', '/api/v1/customer-returns/post')}>Post</button>
              <button className="btn btn-secondary" disabled={!crId || !!busy} onClick={() => crAction('Reverse return', '/api/v1/customer-returns/reverse')}>Reverse</button>
            </div>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, marginTop: 4 }}>
              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 13 }}>Disposition (POSTED return line, QUARANTINED)</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
                <label className="field"><span className="field-label">Return line ID *</span><input className="input mono" value={disp.customerReturnLineId} onChange={e => setDisp({ ...disp, customerReturnLineId: e.target.value })} /></label>
                <label className="field"><span className="field-label">Disposition *</span><select className="select" value={disp.dispositionKind} onChange={e => setDisp({ ...disp, dispositionKind: e.target.value })}><option value="RESTOCK">RESTOCK</option><option value="SCRAP">SCRAP</option><option value="RETURN_TO_SUPPLIER">RETURN_TO_SUPPLIER (inventory-side)</option></select></label>
                <label className="field"><span className="field-label">Note</span><input className="input" value={disp.note} onChange={e => setDisp({ ...disp, note: e.target.value })} /></label>
                <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mDisp.isPending || !disp.customerReturnLineId} onClick={() => mDisp.mutate()}>Create disposition</button></div>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end', marginTop: 10 }}>
                <label className="field" style={{ minWidth: 300, flex: '1' }}><span className="field-label">Disposition ID to approve</span><input className="input mono" value={dispositionId} onChange={e => setDispositionId(e.target.value)} /></label>
                <button className="btn btn-primary" disabled={!dispositionId || !!busy} onClick={approveDisp}>Approve disposition</button>
              </div>
            </div>
            <div className="table-wrap"><table className="table"><thead><tr><th>Return #</th><th>Status</th><th>ID</th></tr></thead><tbody>
              {returns.map((r: any) => (<tr key={r.id}><td className="mono">{r.returnNumber}</td><td><span className="badge badge-neutral">{r.status}</span></td><td className="mono muted">{r.id}</td></tr>))}
              {returns.length === 0 && <tr><td colSpan={3}><div className="empty-state"><div className="empty-state-title">No customer returns</div></div></td></tr>}
            </tbody></table></div>
          </div>
        )}
      </div>
    </div>
  );
}
