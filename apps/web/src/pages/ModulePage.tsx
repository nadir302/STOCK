import { Sparkles, ShoppingCart, Factory, ShieldCheck, ArrowLeftRight, Truck } from 'lucide-react';
const icons: Record<string, any> = { 'shopping-cart': ShoppingCart, factory: Factory, 'shield-check': ShieldCheck, 'arrow-left-right': ArrowLeftRight, truck: Truck, sparkles: Sparkles };
export function ModulePage({ title, subtitle, icon, planned }: { title: string; subtitle: string; icon: string; planned?: boolean }) {
  const Icon = icons[icon] || Sparkles;
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
        {planned ? <span className="badge badge-amber">Planned</span> : <span className="badge badge-neutral">Module overview</span>}
      </div>
      <div className="card card-pad" style={{maxWidth:860}}>
        <div style={{display:'flex',gap:16,alignItems:'flex-start'}}>
          <div style={{width:40,height:40,borderRadius:8,background:'var(--accent-soft)',color:'var(--accent)',display:'flex',alignItems:'center',justifyContent:'center',flex:'0 0 auto'}}><Icon size={20} /></div>
          <div>
            <div style={{fontWeight:600,color:'var(--text)',marginBottom:6}}>{planned ? 'This capability is planned and not yet operational.' : 'This module is available through the backend API.'}</div>
            <p style={{fontSize:13,color:'var(--text-secondary)',lineHeight:1.7}}>
              {planned
                ? 'The AI Intelligence Center is reserved for future, separately approved integrations. It will not display fabricated forecasts, recommendations, or automated actions. Core ERP workflows remain fully usable without AI.'
                : 'The backend endpoints for this domain exist in the approved scope. This screen is a structured entry point; use the API-backed screens (Products, Inventory, Warehouses, Movements, Reports, Admin) for fully wired workflows. Detailed workflow screens for this module should be wired endpoint-by-endpoint following the same patterns.'}
            </p>
            {planned ? (
              <ul style={{marginTop:14,display:'grid',gap:8,fontSize:13,color:'var(--text-secondary)'}}>
                <li>• AI Inventory Intelligence — demand/stock risk signals (planned).</li>
                <li>• AI Procurement Assistant — reorder suggestions (planned).</li>
                <li>• AI Manufacturing Intelligence — planning insights (planned).</li>
                <li>• AI Anomaly Detection — unusual movement/stock patterns (planned).</li>
                <li>• AI Business Assistant — grounded operational Q&A (planned).</li>
              </ul>
            ) : (
              <div className="alert alert-warning" style={{marginTop:14}}>Endpoint-by-endpoint wiring for this module is partially scaffolded in this pass. No fake data or simulated actions are shown.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
