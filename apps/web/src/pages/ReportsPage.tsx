import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useState } from 'react';

const REPORTS = [
  { id:'inventory-valuation', path:'/api/v1/reports/inventory-valuation', label:'Inventory valuation', desc:'On-hand quantity and weighted-average value by product.' },
  { id:'movement-history', path:'/api/v1/reports/movement-history', label:'Movement history', desc:'Recent stock movement history.' },
  { id:'low-stock', path:'/api/v1/reports/low-stock', label:'Low stock', desc:'Products below minimum stock threshold.' },
  { id:'stock-by-warehouse-lot', path:'/api/v1/reports/stock-by-warehouse-lot', label:'Stock by warehouse/lot', desc:'Stock position grouped by warehouse and lot.' },
  { id:'expiring-lots', path:'/api/v1/reports/expiring-lots', label:'Expiring lots', desc:'Lots approaching expiration.' },
  { id:'production-consumption-variance', path:'/api/v1/reports/production-consumption-variance', label:'Production consumption variance', desc:'Planned vs actual production consumption.' },
  { id:'transfer-discrepancies', path:'/api/v1/reports/transfer-discrepancies', label:'Transfer discrepancies', desc:'Transfer discrepancies and resolution state.' },
  { id:'returns-summary', path:'/api/v1/reports/returns-summary', label:'Returns summary', desc:'Customer and supplier returns summary.' },
  { id:'supplier-performance', path:'/api/v1/reports/supplier-performance', label:'Supplier performance', desc:'Supplier delivery/receipt performance.' },
];

function ReportBlock({ path, label, desc }: { path: string; label: string; desc: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['report', path], queryFn: () => api.get<any>(path), enabled: open });
  const rows = Array.isArray(q.data) ? q.data : (q.data?.items || []);
  return (
    <div className="card" style={{marginBottom:12}}>
      <div style={{padding:'14px 16px',display:'flex',justifyContent:'space-between',gap:12,alignItems:'center',flexWrap:'wrap'}}>
        <div><div style={{fontWeight:600,color:'var(--text)'}}>{label}</div><div style={{fontSize:12,color:'var(--text-muted)',marginTop:2}}>{desc}</div></div>
        <button className="btn btn-secondary btn-sm" onClick={()=>setOpen(v=>!v)}>{open ? 'Hide' : 'Load report'}</button>
      </div>
      {open ? <div style={{borderTop:'1px solid var(--border)'}}>
        {q.isLoading ? <div style={{padding:16}}><div className="skeleton" style={{height:14,width:'50%'}}/></div> : null}
        {q.isError ? <div style={{padding:16}}><div className="alert alert-danger">Failed to load report. {(q.error as ApiError)?.message}</div></div> : null}
        {!q.isLoading && !q.isError ? (
          rows.length === 0 ? <div className="empty-state"><div className="empty-state-title">No data</div><div className="empty-state-desc">No records returned for this report.</div></div> :
          <div className="table-wrap"><table className="table"><thead><tr>{Object.keys(rows[0]).slice(0,8).map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>
            {rows.slice(0,25).map((r:any,i:number)=>(<tr key={i}>{Object.keys(rows[0]).slice(0,8).map(k=><td key={k} className={typeof r[k]==='string' && r[k].length>24 ? 'mono muted' : ''}>{String(r[k] ?? '—')}</td>)}</tr>))}
          </tbody></table>{rows.length>25 ? <div style={{padding:12,fontSize:12,color:'var(--text-muted)'}}>Showing first 25 rows.</div> : null}</div>
        ) : null}
      </div> : null}
    </div>
  );
}

export function ReportsPage() {
  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Reports</h1><p className="page-subtitle">Read-only operational reports from authorized backend endpoints.</p></div></div>
      {REPORTS.map(r => <ReportBlock key={r.id} {...r} />)}
    </div>
  );
}
