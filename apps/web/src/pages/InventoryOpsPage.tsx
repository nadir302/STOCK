import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';

const tabs = ['Reservations','Adjustments','Counts','Movements / Reconciliation','Traceability'] as const;
type Tab = typeof tabs[number];
function em(e: unknown) { const er = e as ApiError; return er?.status === 403 ? 'Permission denied.' : er?.status === 409 ? `Conflict: ${er?.message}` : (er?.message || 'Request failed.'); }

export function InventoryOpsPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('Reservations');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); }; const bad = (e: unknown) => { setErr(em(e)); setMsg(null); };
  const canRead = hasPermission('inventory.read');

  const resQ = useQuery({ queryKey: ['reservations'], queryFn: () => api.get<any[]>('/api/v1/inventory/reservations'), enabled: canRead && tab==='Reservations' });
  const rows = (q: any) => Array.isArray(q.data) ? q.data : (q.data?.items || []);

  // Reservations
  const [r, setR] = useState({ productId:'', warehouseId:'', locationId:'', quantity:'', businessReferenceType:'SALES_ORDER', businessReferenceId:'' });
  const [rAct, setRAct] = useState({ reservationId:'', quantity:'' });
  const mRes = useMutation({ mutationFn: () => api.post('/api/v1/inventory/reservations', { productId:r.productId, warehouseId:r.warehouseId, locationId:r.locationId, quantity:r.quantity.trim(), ...(r.businessReferenceType.trim()?{businessReferenceType:r.businessReferenceType.trim()}:{}), ...(r.businessReferenceId.trim()?{businessReferenceId:r.businessReferenceId.trim()}:{}) }), onSuccess: ()=>{ok('Reservation created.'); qc.invalidateQueries({queryKey:['reservations']});}, onError: bad });
  const resAct = async (label:string, path:string, body:any) => { if (busy) return; setBusy(label); try { await api.post(path, body); ok(label+' succeeded.'); qc.invalidateQueries({queryKey:['reservations']}); } catch(e){ bad(e);} finally { setBusy(null);} };

  // Adjustments
  const [adj, setAdj] = useState({ productId:'', warehouseId:'', locationId:'', quantityDelta:'', reasonCode:'', note:'', state:'ON_HAND' });
  const [adjId, setAdjId] = useState('');
  const mAdj = useMutation({ mutationFn: () => api.post('/api/v1/inventory/adjustments', { productId:adj.productId, warehouseId:adj.warehouseId, locationId:adj.locationId, quantityDelta:adj.quantityDelta.trim(), reasonCode:adj.reasonCode.trim(), state:adj.state, ...(adj.note.trim()?{note:adj.note.trim()}:{}) }), onSuccess: (res:any)=>{ok('Adjustment created.'); if(res?.id) setAdjId(res.id);}, onError: bad });
  const adjAct = async (label:string, path:string) => { if (busy) return; setBusy(label); try { await api.post(path, { adjustmentId:adjId }); ok(label+' succeeded.'); } catch(e){ bad(e);} finally { setBusy(null);} };

  // Counts
  const [cnt, setCnt] = useState({ warehouseId:'', note:'' });
  const [cntId, setCntId] = useState('');
  const [cntStatus, setCntStatus] = useState<string>('');
  const [cntLine, setCntLine] = useState({ countId:'', productId:'', locationId:'', countedQuantity:'', countLineId:'', expectedQuantity:'' });

  // Rehydrate selected count/line IDs from URL after reload (no GET count endpoint exists in approved contract).
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const urlCountId = sp.get('countId') || '';
    const urlLineId = sp.get('countLineId') || '';
    if (urlCountId) { setCntId(urlCountId); setCntLine(v => ({ ...v, countId: urlCountId })); }
    if (urlLineId) setCntLine(v => ({ ...v, countLineId: urlLineId }));
  }, []);

  const persistCountIds = (nextCountId: string, nextLineId?: string) => {
    const sp = new URLSearchParams(window.location.search);
    if (nextCountId) sp.set('countId', nextCountId); else sp.delete('countId');
    const lineId = nextLineId ?? cntLine.countLineId;
    if (lineId) sp.set('countLineId', lineId); else sp.delete('countLineId');
    const qs = sp.toString();
    const next = window.location.pathname + (qs ? `?${qs}` : '');
    window.history.replaceState(null, '', next);
  };

  const selectCountId = (value: string) => {
    setCntId(value);
    setCntLine(v => ({ ...v, countId: value }));
    persistCountIds(value);
  };

  const mCnt = useMutation({ mutationFn: () => api.post('/api/v1/inventory/counts', { warehouseId:cnt.warehouseId }), onSuccess:(res:any)=>{ const id = res?.id || res?.data?.id || ''; ok('Count created.'); if(id){ setCntId(id); setCntLine(v=>({...v,countId:id})); setCntStatus('DRAFT'); persistCountIds(id, cntLine.countLineId); } }, onError: bad });
  const mCntLine = useMutation({ mutationFn: () => api.post('/api/v1/inventory/counts/lines', { countId:(cntLine.countId || cntId), productId:cntLine.productId, locationId:cntLine.locationId, ...(cntLine.expectedQuantity.trim()?{expectedQuantity:cntLine.expectedQuantity.trim()}:{}) }), onSuccess:(res:any)=>{ const id = res?.id || res?.data?.id || ''; ok('Count line added.'); if(id){ setCntLine(v=>({...v,countLineId:id})); persistCountIds(cntLine.countId || cntId, id); } }, onError: bad });
  const cntAct = async (label:string, path:string, body:any, nextStatus?: string) => { if (busy) return; setBusy(label); try { await api.post(path, body); ok(label+' succeeded.'); if (nextStatus) setCntStatus(nextStatus); } catch(e){ bad(e);} finally { setBusy(null);} };

  // Movement post/reverse + reconciliation
  const [mv, setMv] = useState({ productId:'', warehouseId:'', locationId:'', quantity:'', movementType:'ADJUSTMENT_IN', referenceType:'MANUAL', referenceId:'' });
  const [rev, setRev] = useState({ movementId:'' });
  const reconQ = useQuery({ queryKey: ['reconciliation'], queryFn: () => api.get<any>('/api/v1/inventory/reconciliation'), enabled: canRead && tab==='Movements / Reconciliation' });
  const mMv = useMutation({ mutationFn: () => {
    const base:any = { productId:mv.productId, quantity:mv.quantity.trim(), movementType:mv.movementType };
    if (mv.referenceType.trim()) base.businessReferenceType = mv.referenceType.trim();
    if (mv.referenceId.trim()) base.businessReferenceId = mv.referenceId.trim();
    // Map single warehouse/location to source+destination as appropriate for simple manual movements.
    if (['RECEIPT','TRANSFER_IN','PRODUCTION_OUTPUT','CUSTOMER_RETURN','QUARANTINE_RELEASE','ADJUSTMENT','TRANSFER_RETURN'].includes(mv.movementType)) {
      if (mv.warehouseId) base.destinationWarehouseId = mv.warehouseId;
      if (mv.locationId) base.destinationLocationId = mv.locationId;
    }
    if (['ISSUE','TRANSFER_OUT','PRODUCTION_CONSUMPTION','SUPPLIER_RETURN','SCRAP','QUARANTINE_HOLD','TRANSFER_WRITE_OFF'].includes(mv.movementType)) {
      if (mv.warehouseId) base.sourceWarehouseId = mv.warehouseId;
      if (mv.locationId) base.sourceLocationId = mv.locationId;
    }
    if (mv.movementType === 'REVERSAL') {
      if (mv.warehouseId) { base.sourceWarehouseId = mv.warehouseId; base.destinationWarehouseId = mv.warehouseId; }
      if (mv.locationId) { base.sourceLocationId = mv.locationId; base.destinationLocationId = mv.locationId; }
    }
    return api.post('/api/v1/inventory/movements/post', base);
  }, onSuccess: ()=>{ok('Movement posted.'); qc.invalidateQueries({queryKey:['movements']});}, onError: bad });
  const mRev = useMutation({ mutationFn: () => api.post('/api/v1/inventory/movements/reverse', { movementId:rev.movementId.trim() }), onSuccess: ()=>{ok('Movement reversed.'); qc.invalidateQueries({queryKey:['movements']});}, onError: bad });

  // Traceability
  const [trace, setTrace] = useState({ documentType:'GOODS_RECEIPT', documentId:'' });
  const [lotId, setLotId] = useState('');
  const [serialId, setSerialId] = useState('');
  const traceQ = useQuery({ queryKey:['trace',trace.documentType,trace.documentId], queryFn:()=>api.get<any>(`/api/v1/inventory/traceability/${encodeURIComponent(trace.documentType)}/${encodeURIComponent(trace.documentId)}`), enabled:false });
  const lotQ = useQuery({ queryKey:['lot',lotId], queryFn:()=>api.get<any>(`/api/v1/inventory/lots/${encodeURIComponent(lotId)}/genealogy`), enabled:false });
  const serialQ = useQuery({ queryKey:['serial',serialId], queryFn:()=>api.get<any>(`/api/v1/inventory/serials/${encodeURIComponent(serialId)}/genealogy`), enabled:false });

  if (!canRead) return <div className="page"><div className="alert alert-warning">Missing `inventory.read` permission.</div></div>;

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Inventory Operations</h1><p className="page-subtitle">Reservations, adjustments, counts, movement posting/reversal, reconciliation, and traceability (approved scope).</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>{tabs.map(t => <button key={t} className={"btn " + (tab===t?'btn-primary':'btn-secondary')} onClick={()=>setTab(t)}>{t}</button>)}</div>

      {tab==='Reservations' && <div style={{display:'grid',gap:16}}>
        <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Create reservation</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
            <LookupSelect label="Product" required value={r.productId} onChange={v=>setR({...r,productId:v})} path="/api/v1/products" getOption={(p:any)=>({value:p.id,label:p.sku,hint:p.name})} />
            <LookupSelect label="Warehouse" required value={r.warehouseId} onChange={v=>setR({...r,warehouseId:v,locationId:''})} path="/api/v1/warehouses" getOption={(w:any)=>({value:w.id,label:w.code,hint:w.name})} />
            <LookupSelect label="Location" required value={r.locationId} onChange={v=>setR({...r,locationId:v})} path={r.warehouseId ? `/api/v1/locations?warehouseId=${r.warehouseId}` : ''} enabled={!!r.warehouseId} getOption={(l:any)=>({value:l.id,label:l.code||l.name||l.id.slice(0,8)})} placeholder="Select warehouse first" />
            <label className="field"><span className="field-label">Quantity *</span><input className="input" value={r.quantity} onChange={e=>setR({...r,quantity:e.target.value})} /></label>
            <label className="field"><span className="field-label">Business ref type</span><input className="input" value={r.businessReferenceType} onChange={e=>setR({...r,businessReferenceType:e.target.value})} /></label>
            <label className="field"><span className="field-label">Business ref ID</span><input className="input mono" value={r.businessReferenceId} onChange={e=>setR({...r,businessReferenceId:e.target.value})} /></label>
          </div>
          <div style={{marginTop:12}}><button className="btn btn-primary" disabled={mRes.isPending||!r.productId||!r.warehouseId||!r.locationId||!r.quantity} onClick={()=>mRes.mutate()}>Create reservation</button></div>
        </div>
        <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Reservation actions</div>
          <div style={{display:'flex',gap:12,flexWrap:'wrap',alignItems:'end'}}>
            <label className="field" style={{minWidth:260,flex:'1'}}><span className="field-label">Reservation ID *</span><input className="input mono" value={rAct.reservationId} onChange={e=>setRAct({...rAct,reservationId:e.target.value})} /></label>
            <label className="field" style={{width:160}}><span className="field-label">Qty (consume) *</span><input className="input" value={rAct.quantity} onChange={e=>setRAct({...rAct,quantity:e.target.value})} /></label>
            <button className="btn btn-secondary" disabled={!rAct.reservationId||!rAct.quantity||!!busy} onClick={()=>resAct('Consume reservation','/api/v1/inventory/reservations/consume',{reservationId:rAct.reservationId, quantity:rAct.quantity.trim()})}>Consume</button>
            <button className="btn btn-secondary" disabled={!rAct.reservationId||!!busy} onClick={()=>resAct('Release reservation','/api/v1/inventory/reservations/release',{reservationId:rAct.reservationId})}>Release</button>
            <button className="btn btn-secondary" disabled={!rAct.reservationId||!!busy} onClick={()=>resAct('Expire reservation','/api/v1/inventory/reservations/expire',{reservationId:rAct.reservationId})}>Expire</button>
          </div>
        </div>
        <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>ID</th><th>Status</th><th>Product</th><th>Qty</th></tr></thead><tbody>
          {rows(resQ).map((x:any)=><tr key={x.id}><td className="mono muted">{x.id}</td><td><span className="badge badge-neutral">{x.status}</span></td><td className="mono muted">{x.productId}</td><td className="mono">{x.quantity}</td></tr>)}
          {rows(resQ).length===0 && <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No reservations</div></div></td></tr>}
        </tbody></table></div></div>
      </div>}

      {tab==='Adjustments' && <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Adjustment (create + submit/approve/reject/post)</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
          <LookupSelect label="Product" required value={adj.productId} onChange={v=>setAdj({...adj,productId:v})} path="/api/v1/products" getOption={(p:any)=>({value:p.id,label:p.sku,hint:p.name})} />
          <LookupSelect label="Warehouse" required value={adj.warehouseId} onChange={v=>setAdj({...adj,warehouseId:v,locationId:''})} path="/api/v1/warehouses" getOption={(w:any)=>({value:w.id,label:w.code,hint:w.name})} />
          <LookupSelect label="Location" required value={adj.locationId} onChange={v=>setAdj({...adj,locationId:v})} path={adj.warehouseId ? `/api/v1/locations?warehouseId=${adj.warehouseId}` : ''} enabled={!!adj.warehouseId} getOption={(l:any)=>({value:l.id,label:l.code||l.name||l.id.slice(0,8)})} placeholder="Select warehouse first" />
          <label className="field"><span className="field-label">Quantity delta *</span><input className="input" value={adj.quantityDelta} onChange={e=>setAdj({...adj,quantityDelta:e.target.value})} placeholder="-2 or 5" /></label>
          <label className="field"><span className="field-label">Reason code *</span><input className="input" value={adj.reasonCode} onChange={e=>setAdj({...adj,reasonCode:e.target.value})} placeholder="DAMAGE" /></label>
          <label className="field"><span className="field-label">State</span><select className="select" value={adj.state} onChange={e=>setAdj({...adj,state:e.target.value})}><option value="ON_HAND">ON_HAND</option><option value="QUARANTINED">QUARANTINED</option></select></label>
          <label className="field"><span className="field-label">Note</span><input className="input" value={adj.note} onChange={e=>setAdj({...adj,note:e.target.value})} /></label>
        </div>
        <div style={{marginTop:12, display:'flex', gap:8, flexWrap:'wrap'}}>
          <button className="btn btn-primary" disabled={mAdj.isPending||!adj.productId||!adj.warehouseId||!adj.locationId||!adj.quantityDelta||!adj.reasonCode.trim()} onClick={()=>mAdj.mutate()}>Create adjustment</button>
        </div>
        <div style={{marginTop:16, display:'grid', gridTemplateColumns:'minmax(260px,1fr) auto', gap:12, alignItems:'end'}}>
          <label className="field"><span className="field-label">Adjustment ID</span><input className="input mono" value={adjId} onChange={e=>setAdjId(e.target.value)} /></label>
          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <button className="btn btn-secondary" disabled={!adjId||!!busy} onClick={()=>adjAct('Submit adjustment','/api/v1/inventory/adjustments/submit')}>Submit</button>
            <button className="btn btn-secondary" disabled={!adjId||!!busy} onClick={()=>adjAct('Approve adjustment','/api/v1/inventory/adjustments/approve')}>Approve</button>
            <button className="btn btn-secondary" disabled={!adjId||!!busy} onClick={()=>adjAct('Reject adjustment','/api/v1/inventory/adjustments/reject')}>Reject</button>
            <button className="btn btn-primary" disabled={!adjId||!!busy} onClick={()=>adjAct('Post adjustment','/api/v1/inventory/adjustments/post')}>Post</button>
          </div>
        </div>
      </div>}

      {tab==='Counts' && <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Inventory count (create/add lines/record/submit/approve/post)</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
          <LookupSelect label="Warehouse" required value={cnt.warehouseId} onChange={v=>setCnt({...cnt,warehouseId:v})} path="/api/v1/warehouses" getOption={(w:any)=>({value:w.id,label:w.code,hint:w.name})} />
          <div style={{display:'flex',alignItems:'end'}}><button className="btn btn-primary" disabled={mCnt.isPending||!cnt.warehouseId} onClick={()=>mCnt.mutate()}>Create count</button></div>
        </div>
        <div className="field-hint" style={{marginTop:8}}>Create count contract accepts warehouseId. Count lines are added/recorded below.</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12,marginTop:12}}>
          <label className="field"><span className="field-label">Count ID *</span><input className="input mono" value={cntId} onChange={e=>selectCountId(e.target.value.trim())} /><span className="field-hint">Stable count ID (persisted in URL for reload/re-select). No GET count endpoint exists; status shown is last known UI action.</span></label>
          <LookupSelect label="Product" required value={cntLine.productId} onChange={v=>setCntLine({...cntLine,productId:v})} path="/api/v1/products" getOption={(p:any)=>({value:p.id,label:p.sku,hint:p.name})} />
          <LookupSelect label="Location" required value={cntLine.locationId} onChange={v=>setCntLine({...cntLine,locationId:v})} path={cnt.warehouseId ? `/api/v1/locations?warehouseId=${cnt.warehouseId}` : ''} enabled={!!cnt.warehouseId} getOption={(l:any)=>({value:l.id,label:l.code||l.name||l.id.slice(0,8)})} placeholder="Select warehouse first" />
          <label className="field"><span className="field-label">Expected qty (optional)</span><input className="input" value={cntLine.expectedQuantity} onChange={e=>setCntLine({...cntLine,expectedQuantity:e.target.value})} /></label>
          <label className="field"><span className="field-label">Count line ID (for record)</span><input className="input mono" value={cntLine.countLineId} onChange={e=>{ const v=e.target.value.trim(); setCntLine({...cntLine,countLineId:v}); persistCountIds(cntId, v); }} /></label>
          <label className="field"><span className="field-label">Counted qty (for record) *</span><input className="input" value={cntLine.countedQuantity} onChange={e=>setCntLine({...cntLine,countedQuantity:e.target.value})} /></label>
        </div>
        <div style={{marginTop:12, display:'flex', gap:8, flexWrap:'wrap'}}>
          <button className="btn btn-secondary" disabled={mCntLine.isPending||!(cntLine.countId||cntId)||!cntLine.productId||!cntLine.locationId||!!busy} onClick={()=>mCntLine.mutate()}>Add line</button>
          <button className="btn btn-secondary" disabled={!cntLine.countLineId||!cntLine.countedQuantity.trim()||!!busy} onClick={()=>cntAct('Record count line','/api/v1/inventory/counts/lines/record',{countLineId:cntLine.countLineId, countedQuantity:cntLine.countedQuantity.trim()})}>Record line</button>
          <button className="btn btn-secondary" disabled={!cntId||!!busy} onClick={()=>cntAct('Submit count','/api/v1/inventory/counts/submit',{countId:cntId}, 'SUBMITTED')}>Submit</button>
          <button className="btn btn-secondary" disabled={!cntId||!!busy} onClick={()=>cntAct('Approve count','/api/v1/inventory/counts/approve',{countId:cntId}, 'APPROVED')}>Approve</button>
          <button className="btn btn-primary" disabled={!cntId||!!busy} onClick={()=>cntAct('Post count','/api/v1/inventory/counts/post',{countId:cntId}, 'POSTED')}>Post</button>
        </div>
        <div style={{marginTop:8, display:'flex', gap:8, alignItems:'center', flexWrap:'wrap'}}>
          <span className="field-hint">Add line uses contract fields (countId/productId/locationId + optional expectedQuantity). Record uses countLineId + countedQuantity.</span>
          {cntId && <span className="badge badge-neutral">Selected count: <span className="mono">{cntId.slice(0,8)}...</span>{cntStatus ? ` (${cntStatus})` : ''}</span>}
        </div>
      </div>}

      {tab==='Movements / Reconciliation' && <div style={{display:'grid',gap:16}}>
        <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Post manual movement</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
            <LookupSelect label="Product" required value={mv.productId} onChange={v=>setMv({...mv,productId:v})} path="/api/v1/products" getOption={(p:any)=>({value:p.id,label:p.sku,hint:p.name})} />
            <LookupSelect label="Warehouse" required value={mv.warehouseId} onChange={v=>setMv({...mv,warehouseId:v,locationId:''})} path="/api/v1/warehouses" getOption={(w:any)=>({value:w.id,label:w.code,hint:w.name})} />
            <LookupSelect label="Location" required value={mv.locationId} onChange={v=>setMv({...mv,locationId:v})} path={mv.warehouseId ? `/api/v1/locations?warehouseId=${mv.warehouseId}` : ''} enabled={!!mv.warehouseId} getOption={(l:any)=>({value:l.id,label:l.code||l.name||l.id.slice(0,8)})} placeholder="Select warehouse first" />
            <label className="field"><span className="field-label">Quantity *</span><input className="input" value={mv.quantity} onChange={e=>setMv({...mv,quantity:e.target.value})} /></label>
            <label className="field"><span className="field-label">Movement type *</span><input className="input" value={mv.movementType} onChange={e=>setMv({...mv,movementType:e.target.value})} placeholder="ADJUSTMENT" /></label>
            <label className="field"><span className="field-label">Business ref type</span><input className="input" value={mv.referenceType} onChange={e=>setMv({...mv,referenceType:e.target.value})} /></label>
            <label className="field"><span className="field-label">Business ref ID</span><input className="input mono" value={mv.referenceId} onChange={e=>setMv({...mv,referenceId:e.target.value})} /></label>
          </div>
          <div style={{marginTop:12}}><button className="btn btn-primary" disabled={mMv.isPending||!mv.productId||!mv.warehouseId||!mv.locationId||!mv.quantity||!mv.movementType} onClick={()=>mMv.mutate()}>Post movement</button></div>
        </div>
        <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Reverse movement</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}>
            <label className="field"><span className="field-label">Movement ID * (manual)</span><input className="input mono" value={rev.movementId} onChange={e=>setRev({movementId:e.target.value})} /><span className="field-hint">Contract requires movementId (UUID). No movement picker endpoint wired here.</span></label>
          </div>
          <div style={{marginTop:12}}><button className="btn btn-danger" disabled={mRev.isPending||!rev.movementId.trim()} onClick={()=>{ if(confirm('Reverse this movement?')) mRev.mutate(); }}>Reverse movement</button></div>
        </div>
        <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Reconciliation</div>
          <button className="btn btn-secondary" onClick={()=>reconQ.refetch()}>Load reconciliation</button>
          {reconQ.data && <pre style={{marginTop:12,fontSize:12,fontFamily:'var(--mono)',whiteSpace:'pre-wrap'}}>{JSON.stringify(reconQ.data,null,2)}</pre>}
          {reconQ.isError && <div className="alert alert-danger" style={{marginTop:12}}>{(reconQ.error as ApiError)?.message || 'Failed to load reconciliation.'}</div>}
        </div>
      </div>}

      {tab==='Traceability' && <div className="card card-pad"><div style={{fontWeight:600,marginBottom:12}}>Traceability / genealogy lookups</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}>
          <label className="field"><span className="field-label">Document type</span><input className="input" value={trace.documentType} onChange={e=>setTrace({...trace,documentType:e.target.value})} placeholder="GOODS_RECEIPT" /></label>
          <label className="field"><span className="field-label">Document ID</span><input className="input mono" value={trace.documentId} onChange={e=>setTrace({...trace,documentId:e.target.value})} /></label>
          <div style={{display:'flex',alignItems:'end'}}><button className="btn btn-secondary" disabled={!trace.documentType||!trace.documentId} onClick={()=>traceQ.refetch()}>Load traceability</button></div>
        </div>
        {traceQ.data && <pre style={{marginTop:12,fontSize:12,fontFamily:'var(--mono)',whiteSpace:'pre-wrap'}}>{JSON.stringify(traceQ.data,null,2)}</pre>}
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12,marginTop:16}}>
          <label className="field"><span className="field-label">Lot ID</span><input className="input mono" value={lotId} onChange={e=>setLotId(e.target.value)} /></label>
          <div style={{display:'flex',alignItems:'end'}}><button className="btn btn-secondary" disabled={!lotId} onClick={()=>lotQ.refetch()}>Load lot genealogy</button></div>
          <label className="field"><span className="field-label">Serial ID</span><input className="input mono" value={serialId} onChange={e=>setSerialId(e.target.value)} /></label>
          <div style={{display:'flex',alignItems:'end'}}><button className="btn btn-secondary" disabled={!serialId} onClick={()=>serialQ.refetch()}>Load serial genealogy</button></div>
        </div>
        {lotQ.data && <pre style={{marginTop:12,fontSize:12,fontFamily:'var(--mono)',whiteSpace:'pre-wrap'}}>{JSON.stringify(lotQ.data,null,2)}</pre>}
        {serialQ.data && <pre style={{marginTop:12,fontSize:12,fontFamily:'var(--mono)',whiteSpace:'pre-wrap'}}>{JSON.stringify(serialQ.data,null,2)}</pre>}
        {(traceQ.isError||lotQ.isError||serialQ.isError) && <div className="alert alert-danger" style={{marginTop:12}}>Lookup failed (permission/not found/invalid input).</div>}
      </div>}
    </div>
  );
}
