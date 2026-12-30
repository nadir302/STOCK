import { expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Fixtures = {
  db: string;
  password: string;
  orgA: { slug: string; email: string; email2?: string; organizationId: string; siteId?: string };
  orgB: { slug: string; email: string; email2?: string; organizationId: string; siteId?: string };
};

const here = path.dirname(fileURLToPath(import.meta.url));
const authDir = path.resolve(here, '../.auth');
const fixturesPath = path.join(authDir, 'fixtures.json');
const tokenCachePath = path.join(authDir, 'token-cache.json');

type CachedAuth = { accessToken: string; user: any; cachedAt: number };
type AuthCache = Record<string, CachedAuth>;

function readTokenCache(): AuthCache {
  try {
    return JSON.parse(fs.readFileSync(tokenCachePath, 'utf8')) as AuthCache;
  } catch {
    return {};
  }
}

function writeTokenCache(cache: AuthCache): void {
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(tokenCachePath, JSON.stringify(cache, null, 2));
}

export function loadFixtures(): Fixtures | null {
  if (!fs.existsSync(fixturesPath)) return null;
  return JSON.parse(fs.readFileSync(fixturesPath, 'utf-8')) as Fixtures;
}

export function requireFixtures(): Fixtures {
  const f = loadFixtures();
  if (!f) {
    throw new Error('Missing apps/web/e2e/.auth/fixtures.json. Run with E2E_BACKEND=1 (global-setup seeds fixtures) or run seed-e2e-fixtures.mjs.');
  }
  if (f.db !== 'stockflow_test') throw new Error('E2E fixtures must target stockflow_test');
  return f;
}

async function loginRequest(base: string, org: { slug: string; email: string }, password: string): Promise<{ accessToken: string; user: any; status: number }> {
  const r = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ organizationSlug: org.slug, email: org.email, password }),
  });
  const text = await r.text();
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  // NestJS @Post returns 201 Created on success. Any other status must fail loudly
  // so setup errors (e.g. 401/429) are never silently turned into a broken token.
  if (r.status !== 201) {
    const code = j?.error?.code || j?.code || j?.error || 'HTTP_' + r.status;
    const msg = j?.error?.message || j?.message || text.slice(0, 300);
    throw new Error(`apiLogin failed: status=${r.status} code=${code} slug=${org.slug} email=${org.email} message=${msg}`);
  }
  const accessToken = j?.accessToken as string;
  const user = j?.user;
  if (!accessToken || !user) {
    throw new Error(`apiLogin failed: missing accessToken/user status=${r.status} slug=${org.slug} email=${org.email}`);
  }
  return { accessToken, user, status: r.status };
}

export async function apiLogin(base: string, org: { slug: string; email: string }, password: string): Promise<{ accessToken: string; user: any; status: number }> {
  // Reuse cached API session tokens to avoid repeated /auth/login calls during E2E setup.
  const cacheKey = `api|${base}|${org.slug}|${org.email}`;
  const cache = readTokenCache();
  const cached = cache[cacheKey];
  if (cached?.accessToken) return { ...cached, status: 200 };

  const result = await loginRequest(base, org, password);
  cache[cacheKey] = { ...result, cachedAt: Date.now() };
  writeTokenCache(cache);
  return result;
}

export async function apiLoginToken(base: string, org: { slug: string; email: string }, password: string): Promise<string> {
  return (await apiLogin(base, org, password)).accessToken;
}

async function injectSession(page: Page, auth: { accessToken: string; user: any }): Promise<boolean> {
  // Set the session before any app script runs so the app never boots with a previous user's
  // token or races a client-side redirect from /login while a session is already present.
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('stockflow_access_token', token);
    localStorage.setItem('stockflow_user', JSON.stringify(user));
  }, { token: auth.accessToken, user: auth.user });
  await page.goto('/');
  const outcome = await Promise.race([
    page.waitForURL(/\/login/, { timeout: 10_000 }).then(() => 'login').catch(() => 'timeout'),
    page.getByRole('button', { name: /sign out|logout|d[ée]connexion/i }).waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'ok').catch(() => 'timeout'),
  ]);
  return outcome === 'ok';
}

export async function login(page: Page, org: { slug: string; email: string }, password: string) {
  // Reuse UI session tokens via localStorage injection (avoids repeated UI logins / rate limit).
  // UI sessions are cached separately from API tokens because logout revokes the UI token.
  const base = process.env.E2E_API_URL?.replace(/\/api\/v1\/health$/, '') || 'http://localhost:3000';
  const cacheKey = `ui|${base}|${org.slug}|${org.email}`;
  const cache = readTokenCache();
  const cached = cache[cacheKey];
  if (cached?.accessToken && (await injectSession(page, cached))) return;

  const result = await loginRequest(base, org, password);
  cache[cacheKey] = { ...result, cachedAt: Date.now() };
  writeTokenCache(cache);
  const ok = await injectSession(page, result);
  if (!ok) throw new Error(`login failed after session injection: slug=${org.slug} email=${org.email}`);
}
