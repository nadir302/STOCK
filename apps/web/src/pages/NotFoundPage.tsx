import { Link } from 'react-router-dom';
export function NotFoundPage() {
  return (
    <div className="page"><div className="card card-pad" style={{maxWidth:520}}>
      <div style={{fontSize:12,color:'var(--text-muted)',fontWeight:600}}>404</div>
      <h1 className="page-title" style={{marginTop:8}}>Page not found</h1>
      <p className="page-subtitle">The page you requested does not exist or has been moved.</p>
      <div style={{marginTop:16}}><Link className="btn btn-primary" to="/">Go to dashboard</Link></div>
    </div></div>
  );
}
