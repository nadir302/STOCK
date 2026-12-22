import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Fixtures = { db: string; password: string; orgA: { slug: string; email: string; organizationId: string; siteId?: string }; orgB: { slug: string; email: string; organizationId: string; siteId?: string }; };
function loadFixtures(): Fixtures | null { const here = path.dirname(fileURLToPath(import.meta.url)); const p = path.resolve(here, '.auth/fixtures.json'); if (!fs.existsSync(p)) return null; return JSON.parse(fs.readFileSync(p, 'utf-8')) as Fixtures; }
async function login(page: Page, org: { slug: string; email: string }, password: string) { await page.goto('/login'); await page.getByLabel('Organization slug').fill(org.slug); await page.getByLabel('Email').fill(org.email); await page.getByLabel('Password').fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 }); }
async function apiLogin(base: string, org: { slug: string; email: string }, password: string) { const r = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organizationSlug: org.slug, email: org.email, password }) }); const j: any = await r.json(); return j.accessToken as string; }
async function api(token: string, method: string, url: string, body?: any) { const r = await fetch('http://localhost:3000' + url, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...(method !== 'GET' ? { 'Idempotency-Key': 'e2e-' + Date.now() + '-' + Math.random() } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j }; }

test.describe('business workflow E2E (real backend)', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('admin users page shows real users list', async ({ page }) => {
    const f = fixtures!;
    await login(page, f.orgA, f.password);
    await page.goto('/admin/users');
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Users|Administration|Access/i }).first()).toBeVisible({ timeout: 15000 });
    // page loaded and shows table/content (seeded user may be present)
    await expect(page.locator('table, [role="table"]').first()).toBeVisible({ timeout: 15000 });
  });

  test('products: create product via UI and verify it appears', async ({ page }) => {
    const f = fixtures!;
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const stamp = Date.now();
    const unit = await api(token, 'POST', '/api/v1/units', { code: 'U' + stamp, name: 'Unit ' + stamp });
    expect([200, 201]).toContain(unit.status);

    await login(page, f.orgA, f.password);
    await page.goto('/products');
    await expect(page.getByRole('heading', { name: 'Products & Catalog' })).toBeVisible();
    await page.getByRole('button', { name: /New product/i }).click();
    const sku = 'SKU' + stamp;
    await page.getByLabel('SKU *').fill(sku);
    await page.getByLabel('Name *').fill('E2E Product ' + stamp);
    await page.getByLabel('Base unit *').selectOption(unit.json.id);
    await page.getByRole('button', { name: 'Create product' }).click();
    await expect(page.getByText(sku)).toBeVisible({ timeout: 15000 });
  });

  test('procurement page loads and shows supplier workflow', async ({ page }) => {
    const f = fixtures!;
    await login(page, f.orgA, f.password);
    await page.goto('/procurement');
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Procurement|Suppliers|Purchase/i }).first()).toBeVisible({ timeout: 15000 });
  });
});
