import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';

export function LoginPage() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [organizationSlug, setOrg] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setLoading(true);
    try {
      await login({ organizationSlug: organizationSlug.trim(), email: email.trim(), password });
      nav('/', { replace: true });
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) setError('Invalid organization, email, or password.');
      else if (e.status === 429) setError('Too many login attempts. Please wait and try again.');
      else setError(e.message || 'Sign-in failed.');
    } finally { setLoading(false); }
  }

  return (
    <main className="login-wrap">
      <div className="login-card card">
        <div className="login-brand">
          <div className="brand-mark" style={{width:40,height:40,fontSize:14}}>SF</div>
          <div>
            <div style={{fontSize:20,fontWeight:700,color:'var(--text)'}}>StockFlow 360</div>
            <div style={{fontSize:13,color:'var(--text-secondary)'}}>Industrial ERP Platform</div>
          </div>
        </div>
        <h1 className="login-title">Sign in</h1>
        <p className="login-sub">Use your organization credentials to access the workspace.</p>
        {error ? <div className="alert alert-danger" role="alert" style={{marginBottom:16}}>{error}</div> : null}
        <form onSubmit={onSubmit} className="login-form">
          <label className="field">
            <span className="field-label">Organization slug</span>
            <input className="input" value={organizationSlug} onChange={(e)=>setOrg(e.target.value)} autoComplete="organization" required placeholder="your-organization" />
          </label>
          <label className="field">
            <span className="field-label">Email</span>
            <input className="input" type="email" value={email} onChange={(e)=>setEmail(e.target.value)} autoComplete="username" required placeholder="name@company.com" />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input className="input" type="password" value={password} onChange={(e)=>setPassword(e.target.value)} autoComplete="current-password" required placeholder="••••••••" />
          </label>
          <button className="btn btn-primary" type="submit" disabled={loading} style={{width:'100%',justifyContent:'center',marginTop:8}}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <div className="login-note">
          Access is controlled by your organization administrator. Contact your admin if you need an invitation.
          <div style={{marginTop:8}}>New to StockFlow? <Link to="/register">Create an account</Link></div>
        </div>
      </div>
      <style>{`
        .login-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);}
        .login-card{width:100%;max-width:440px;padding:32px;}
        .login-brand{display:flex;align-items:center;gap:12px;margin-bottom:28px;padding-bottom:20px;border-bottom:1px solid var(--border);}
        .login-title{font-size:22px;font-weight:700;color:var(--text);margin-bottom:4px;}
        .login-sub{font-size:13px;color:var(--text-secondary);margin-bottom:20px;}
        .login-form{display:flex;flex-direction:column;gap:14px;}
        .login-note{margin-top:18px;font-size:12px;color:var(--text-muted);line-height:1.6;}
      `}</style>
    </main>
  );
}
