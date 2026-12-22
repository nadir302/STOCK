import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Fixtures = { db: string; password: string; orgA: { slug: string; email: string; email2?: string; organizationId: string; siteId?: string }; orgB: { slug: string; email: string; email2?: string; organizationId: string; siteId?: string }; };
function loadFixtures(): Fixtures | null { const here = path.dirname(fileURLToPath(import.meta.url)); const p = path.resolve(here, '.auth/fixtures.json'); if (!fs.existsSync(p)) return null; return JSON.parse(fs.readFileSync(p, 'utf-8')) as Fixtures; }
async function login(page: Page, org: { slug: string; email: string }, password: string) { await page.goto('/login'); await page.getByLabel('Organization slug').fill(org.slug); await page.getByLabel('Email').fill(org.email); await page.getByLabel('Password').fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 }); }
async function apiLogin(base: string, org: { slug: string; email: string }, password: string) { const r = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organizationSlug: org.slug, email: org.email, password }) }); const j: any = await r.json(); return j.accessToken as string; }
async function api(token: string, method: string, url: string, body?: any, key?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json', authorization: 'Bearer ' + token };
  if (method !== 'GET') headers['Idempotency-Key'] = key || ('e2e-' + Date.now() + '-' + Math.random());
  const r = await fetch('http://localhost:3000' + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j, text: t };
}
function idOf(x: any) { return x?.id || x?.data?.id; }
function rowsOf(x: any) { return Array.isArray(x) ? x : (x?.items || []); }

test.describe('Quality inspection real workflow', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('inspection create+record+approve (distinct approver) via UI; invalid cases rejected', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now();
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const token2 = await apiLogin('http://localhost:3000', { ...f.orgA, email: f.orgA.email2 || f.orgA.email }, f.password);

    // Prerequisite: posted GRN with QUARANTINED line (eligible for inspection)
    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UQ' + stamp, name: 'Unit Q ' + stamp }, 'u-' + stamp);
    expect([200, 201]).toContain(unit.status);
    const product = await api(token, 'POST', '/api/v1/products', { sku: 'Q' + stamp, name: 'Quality ' + stamp, baseUnitId: idOf(unit.json) }, 'p-' + stamp);
    expect([200, 201]).toContain(product.status);
    const supplier = await api(token, 'POST', '/api/v1/suppliers', { code: 'SQ' + stamp, name: 'Supp Q ' + stamp }, 's-' + stamp);
    expect([200, 201]).toContain(supplier.status);
    const wh = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WQ' + stamp, name: 'WH Q ' + stamp }, 'w-' + stamp);
    expect([200, 201]).toContain(wh.status);
    const zone = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(wh.json), code: 'ZQ' + stamp, name: 'Zone Q ' + stamp }, 'z-' + stamp);
    expect([200, 201]).toContain(zone.status);
    const loc = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(wh.json), warehouseZoneId: idOf(zone.json), code: 'LQ' + stamp, name: 'Loc Q ' + stamp }, 'l-' + stamp);
    expect([200, 201]).toContain(loc.status);
    const po = await api(token, 'POST', '/api/v1/purchase-orders', { supplierId: idOf(supplier.json), poNumber: 'POQ' + stamp }, 'po-' + stamp);
    expect([200, 201]).toContain(po.status);
    const poLine = await api(token, 'POST', '/api/v1/purchase-orders/lines', { purchaseOrderId: idOf(po.json), productId: idOf(product.json), orderedQuantity: '5', warehouseId: idOf(wh.json), locationId: idOf(loc.json) }, 'pol-' + stamp);
    expect([200, 201]).toContain(poLine.status);
    const submitPo = await api(token, 'POST', '/api/v1/purchase-orders/submit', { purchaseOrderId: idOf(po.json) }, 'pos-' + stamp);
    expect([200, 201]).toContain(submitPo.status);
    const approvePo = await api(token2, 'POST', '/api/v1/purchase-orders/approve', { purchaseOrderId: idOf(po.json) }, 'poa-' + stamp);
    expect([200, 201]).toContain(approvePo.status);
    const grn = await api(token, 'POST', '/api/v1/goods-receipts', { purchaseOrderId: idOf(po.json), receiptNumber: 'GRNQ-' + stamp }, 'grn-' + stamp);
    expect([200, 201]).toContain(grn.status);
    const grnLine = await api(token, 'POST', '/api/v1/goods-receipts/lines', { goodsReceiptId: idOf(grn.json), purchaseOrderLineId: idOf(poLine.json), receivedQuantity: '5', destinationState: 'QUARANTINED' }, 'grnl-' + stamp);
    expect([200, 201]).toContain(grnLine.status);
    const submitGrn = await api(token, 'POST', '/api/v1/goods-receipts/submit', { goodsReceiptId: idOf(grn.json) }, 'grns-' + stamp);
    expect([200, 201]).toContain(submitGrn.status);
    const postGrn = await api(token, 'POST', '/api/v1/goods-receipts/post', { goodsReceiptId: idOf(grn.json) }, 'grnp-' + stamp);
    expect([200, 201]).toContain(postGrn.status);

    const grnId = idOf(grn.json);

    // Login as inspector (user 1) and create inspection via UI
    await login(page, f.orgA, f.password);
    await page.goto('/quality');
    await expect(page.getByText('Quality inspections (GRN)')).toBeVisible({ timeout: 15000 });

    const createCard = page.locator('.card').filter({ hasText: 'Quality inspections (GRN)' });
    await createCard.getByLabel('Goods receipt ID (POSTED, QUARANTINED) *').fill(grnId);
    await createCard.getByRole('button', { name: 'Create inspection' }).click();
    await expect(page.getByText(/Inspection created\./)).toBeVisible({ timeout: 15000 });

    // Get inspection + item IDs via real API (no UI list endpoint for item IDs)
    const inspections = await api(token, 'GET', '/api/v1/quality-inspections');
    const inspRows = rowsOf(inspections.json);
    const inspection = inspRows.find((i: any) => i.goodsReceiptId === grnId);
    expect(inspection?.id).toBeTruthy();
    expect(inspection?.status).toBe('PENDING');
    const items = inspection.items || [];
    expect(items.length).toBeGreaterThan(0);
    const itemId = items[0].id;
    expect(itemId).toBeTruthy();

    // Record inspection item via UI (real form submit)
    await createCard.getByLabel('Inspection item ID *').fill(itemId);
    await createCard.getByLabel('Result').selectOption('PASSED');
    await createCard.getByRole('button', { name: 'Record item' }).click();
    await expect(page.getByText('Inspection item recorded (immutable once recorded).')).toBeVisible({ timeout: 15000 });

    // Negative: same user (inspector) cannot approve (SoD) - real UI action
    const approveInput = page.getByLabel('Inspection ID to approve');
    await approveInput.fill(inspection.id);
    await page.getByRole('button', { name: 'Approve inspection' }).click();
    await expect(page.getByText(/denied|segregation|conflict|forbidden|not allowed|same user/i).first()).toBeVisible({ timeout: 15000 });

    // Verify not approved after failed self-approve
    const afterBad = await api(token, 'GET', '/api/v1/quality-inspections');
    const inspBad = rowsOf(afterBad.json).find((i: any) => i.id === inspection.id);
    expect(inspBad?.status).toBe('PENDING');

    // Approve as distinct user via UI
    await page.getByRole('button', { name: /sign out|logout|déconnexion/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await login(page, { ...f.orgA, email: f.orgA.email2 || f.orgA.email }, f.password);
    await page.goto('/quality');
    await expect(page.getByText('Quality inspections (GRN)')).toBeVisible({ timeout: 15000 });
    await page.getByLabel('Inspection ID to approve').fill(inspection.id);
    await page.getByRole('button', { name: 'Approve inspection' }).click();
    await expect(page.getByText(/Inspection approved\./)).toBeVisible({ timeout: 15000 });

    // Persisted state verification
    const after = await api(token, 'GET', '/api/v1/quality-inspections');
    const final = rowsOf(after.json).find((i: any) => i.id === inspection.id);
    // Terminal status is the inspection outcome (PASSED here) after approval; SoD enforced.
    expect(final?.status).toBe('PASSED');
    expect(final?.approvedByUserId).toBeTruthy();
    expect(final?.inspectedByUserId).toBeTruthy();
    expect(final?.approvedByUserId).not.toBe(final?.inspectedByUserId);

    // GRN consistency (still POSTED)
    const grns = await api(token, 'GET', '/api/v1/goods-receipts');
    const grnAfter = rowsOf(grns.json).find((g: any) => g.id === grnId);
    expect(grnAfter?.status).toBe('POSTED');
  });
});
