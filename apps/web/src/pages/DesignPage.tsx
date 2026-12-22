import { useTheme } from '../lib/theme';
export function DesignPage() {
  const { theme, toggle } = useTheme();
  return (
    <div className="page">
      <div className="page-header">
        <div><h1 className="page-title">Design Reference</h1><p className="page-subtitle">Development-only reference for StockFlow 360 UI tokens and components.</p></div>
        <button className="btn btn-secondary" onClick={toggle}>Theme: {theme}</button>
      </div>
      <div style={{display:'grid',gap:16}}>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:12}}>Colors</div>
          <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
            {[['--bg','Background'],['--surface','Surface'],['--border','Border'],['--text','Text'],['--text-secondary','Secondary'],['--accent','Accent'],['--success','Success'],['--warning','Warning'],['--danger','Danger']].map(([v,l])=>(
              <div key={v} style={{width:110}}><div style={{height:44,borderRadius:6,background:`var(${v})`,border:'1px solid var(--border)'}}></div><div style={{fontSize:11,color:'var(--text-muted)',marginTop:6}}>{l}</div><div className="mono" style={{fontSize:10,color:'var(--text-muted)'}}>{v}</div></div>
            ))}
          </div>
        </div>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:12}}>Buttons</div>
          <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'center'}}>
            <button className="btn btn-primary">Primary</button>
            <button className="btn btn-secondary">Secondary</button>
            <button className="btn btn-ghost">Ghost</button>
            <button className="btn btn-danger">Danger</button>
            <button className="btn btn-primary" disabled>Disabled</button>
            <button className="btn btn-primary btn-sm">Small</button>
          </div>
        </div>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:12}}>Inputs & states</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12,maxWidth:900}}>
            <label className="field"><span className="field-label">Default</span><input className="input" placeholder="Placeholder" /></label>
            <label className="field"><span className="field-label">Error</span><input className="input input-error" defaultValue="Bad value" /><span className="field-error">Field is invalid.</span></label>
            <label className="field"><span className="field-label">Select</span><select className="select"><option>Option</option></select></label>
          </div>
        </div>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:12}}>Badges</div>
          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <span className="badge badge-green">Active</span><span className="badge badge-neutral">Draft</span><span className="badge badge-amber">Warning</span><span className="badge badge-red">Error</span><span className="badge badge-accent">Accent</span>
          </div>
        </div>
        <div className="card card-pad">
          <div style={{fontWeight:600,marginBottom:12}}>States</div>
          <div style={{display:'grid',gap:10}}>
            <div className="alert alert-success">Success — operation completed.</div>
            <div className="alert alert-warning">Warning — business rule requires attention.</div>
            <div className="alert alert-danger">Error — action could not be completed.</div>
            <div className="skeleton" style={{height:14,width:'40%'}} />
          </div>
        </div>
      </div>
    </div>
  );
}
