import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError, getStoredToken, getStoredUser } from './api';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('api client contract behavior', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('adds Authorization and Idempotency-Key for mutating requests (except auth login/logout)', async () => {
    localStorage.setItem('stockflow_access_token', 't1');
    let captured: RequestInit | undefined;
    globalThis.fetch = vi.fn(async (_url: any, init?: RequestInit) => { captured = init; return jsonResponse({ ok: true }); }) as any;
    await api.post('/api/v1/products', { name: 'X' });
    const headers = (captured?.headers as Record<string, string>);
    expect(headers['Authorization']).toBe('Bearer t1');
    expect(headers['Idempotency-Key']).toBeTruthy();
  });

  it('does not add Idempotency-Key for login', async () => {
    let captured: RequestInit | undefined;
    globalThis.fetch = vi.fn(async (_url: any, init?: RequestInit) => { captured = init; return jsonResponse({ token: 'x' }); }) as any;
    await api.post('/api/v1/auth/login', { orgSlug:'o', email:'a@b.com', password:'pw' });
    const headers = (captured?.headers as Record<string, string>);
    expect(headers['Idempotency-Key']).toBeUndefined();
  });

  it('does not add Idempotency-Key for register', async () => {
    let captured: RequestInit | undefined;
    globalThis.fetch = vi.fn(async (_url: any, init?: RequestInit) => { captured = init; return jsonResponse({ token: 'x' }); }) as any;
    await api.post('/api/v1/auth/register', { organizationName:'Org', organizationSlug:'org', displayName:'A', email:'a@b.com', password:'password123' });
    const headers = (captured?.headers as Record<string, string>);
    expect(headers['Idempotency-Key']).toBeUndefined();
  });

  it('clears session on 401 ApiError', async () => {
    localStorage.setItem('stockflow_access_token', 't1');
    localStorage.setItem('stockflow_user', JSON.stringify({ id: 'u1' }));
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401)) as any;
    await expect(api.get('/api/v1/products')).rejects.toBeInstanceOf(ApiError);
    expect(getStoredToken()).toBeNull();
    expect(getStoredUser()).toBeNull();
  });

  it('maps 409 conflict message from API error envelope', async () => {
    localStorage.setItem('stockflow_access_token', 't1');
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: { code: 'CONFLICT', message: 'Missing cost basis' } }, 409)) as any;
    try {
      await api.post('/api/v1/manufacturing/orders/post', { manufacturingOrderId: 'x' });
      throw new Error('should have thrown');
    } catch (e: any) {
      expect(e).toBeInstanceOf(ApiError);
      expect(e.status).toBe(409);
      expect(e.message).toContain('Missing cost basis');
    }
  });
});
