import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';

function toSlug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function RegisterPage() {
  const { register } = useAuth();
  const nav = useNavigate();
  const [organizationName, setOrganizationName] = useState('');
  const [organizationSlug, setOrgSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function onOrganizationNameChange(value: string) {
    setOrganizationName(value);
    if (!slugTouched) setOrgSlug(toSlug(value));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setLoading(true);
    try {
      await register({
        organizationName: organizationName.trim(),
        organizationSlug: organizationSlug.trim().toLowerCase(),
        displayName: displayName.trim(),
        email: email.trim(),
        password,
      });
      nav('/', { replace: true });
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 409) setError('That organization slug is already taken. Choose another one.');
      else if (e.status === 429) setError('Too many registration attempts. Please wait and try again.');
      else if (e.status === 400) setError(e.message || 'Please check the form and try again.');
      else setError(e.message || 'Registration failed.');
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
        <h1 className="login-title">Create an account</h1>
        <p className="login-sub">Create a new organization workspace and become its administrator.</p>
        {error ? <div className="alert alert-danger" role="alert" style={{marginBottom:16}}>{error}</div> : null}
        <form onSubmit={onSubmit} className="login-form">
          <label className="field">
            <span className="field-label">Organization name</span>
            <input className="input" value={organizationName} onChange={(e)=>onOrganizationNameChange(e.target.value)} autoComplete="organization" required minLength={2} maxLength={200} placeholder="Acme Industries" />
          </label>
          <label className="field">
            <span className="field-label">Organization slug</span>
            <input className="input" value={organizationSlug} onChange={(e)=>{ setSlugTouched(true); setOrgSlug(e.target.value); }} autoComplete="off" required minLength={2} maxLength={80} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" title="Lowercase letters, digits, and hyphens" placeholder="acme-industries" />
          </label>
          <label className="field">
            <span className="field-label">Full name</span>
            <input className="input" value={displayName} onChange={(e)=>setDisplayName(e.target.value)} autoComplete="name" required maxLength={160} placeholder="Jane Doe" />
          </label>
          <label className="field">
            <span className="field-label">Email</span>
            <input className="input" type="email" value={email} onChange={(e)=>setEmail(e.target.value)} autoComplete="username" required maxLength={320} placeholder="name@company.com" />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input className="input" type="password" value={password} onChange={(e)=>setPassword(e.target.value)} autoComplete="new-password" required minLength={8} maxLength={200} placeholder="At least 8 characters" />
          </label>
          <button className="btn btn-primary" type="submit" disabled={loading} style={{width:'100%',justifyContent:'center',marginTop:8}}>
            {loading ? 'Creating account…' : 'Create account'}
          </button>
        </form>
        <div className="login-note">
          Already have an account? <Link to="/login">Sign in</Link>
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
