import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api, clearSession, getStoredToken, getStoredUser, storeSession, type AuthUser, type LoginResponse } from './api';

type AuthState = {
  user: AuthUser | null;
  token: string | null;
  loading: boolean;
  login: (input: { organizationSlug: string; email: string; password: string }) => Promise<void>;
  register: (input: { organizationName: string; organizationSlug: string; displayName: string; email: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  hasPermission: (perm: string) => boolean;
  hasAnyPermission: (...perms: string[]) => boolean;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(getStoredUser());
  const [token, setToken] = useState<string | null>(getStoredToken());
  const [loading, setLoading] = useState<boolean>(!!getStoredToken());

  useEffect(() => {
    const t = getStoredToken();
    if (!t) { setLoading(false); return; }
    let cancelled = false;
    api.get<{ user: AuthUser }>('/api/v1/auth/me')
      .then((res) => { if (!cancelled) { setUser(res.user); storeSession(t, res.user); } })
      .catch(() => { if (!cancelled) { clearSession(); setUser(null); setToken(null); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const value = useMemo<AuthState>(() => ({
    user,
    token,
    loading,
    async login(input) {
      const res = await api.post<LoginResponse>('/api/v1/auth/login', input);
      storeSession(res.accessToken, res.user);
      setToken(res.accessToken);
      setUser(res.user);
    },
    async register(input) {
      const res = await api.post<LoginResponse>('/api/v1/auth/register', input);
      storeSession(res.accessToken, res.user);
      setToken(res.accessToken);
      setUser(res.user);
    },
    async logout() {
      try { if (getStoredToken()) await api.post('/api/v1/auth/logout'); } catch { /* ignore */ }
      clearSession();
      setToken(null);
      setUser(null);
    },
    hasPermission: (perm: string) => !!user?.permissions?.includes(perm),
    hasAnyPermission: (...perms: string[]) => !!user?.permissions?.some((p) => perms.includes(p)),
  }), [user, token, loading]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
