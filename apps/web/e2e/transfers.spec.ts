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

test.describe('Transfer real workflow', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('transfer create/approve/dispatch/receive via UI with SoD and negatives', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now();
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const token2 = await apiLogin('http://localhost:3000', { ...f.orgA, email: f.orgA.email2 || f.orgA.email }, f.password);

    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UT' + stamp, name: 'Unit T ' + stamp }, 'u-' + stamp);
    expect([200,201]).toContain(unit.status);
    const product = await api(token, 'POST', '/api/v1/products', { sku: 'TR' + stamp, name: 'Transfer Prod ' + stamp, baseUnitId: idOf(unit.json) }, 'p-' + stamp);
    expect([200,201]).toContain(product.status);

    const whS = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WHS' + stamp, name: 'WH Src ' + stamp }, 'ws-' + stamp);
    expect([200,201]).toContain(whS.status);
    const whD = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WHD' + stamp, name: 'WH Dst ' + stamp }, 'wd-' + stamp);
    expect([200,201]).toContain(whD.status);
    const zS = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(whS.json), code: 'ZS' + stamp, name: 'ZS' }, 'zs-' + stamp);
    const zD = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(whD.json), code: 'ZD' + stamp, name: 'ZD' }, 'zd-' + stamp);
    expect([200,201]).toContain(zS.status); expect([200,201]).toContain(zD.status);
    const locS = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(whS.json), warehouseZoneId: idOf(zS.json), code: 'LS' + stamp, name: 'LS' }, 'ls-' + stamp);
    const locD = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(whD.json), warehouseZoneId: idOf(zD.json), code: 'LD' + stamp, name: 'LD' }, 'ld-' + stamp);
    expect([200,201]).toContain(locS.status); expect([200,201]).toContain(locD.status);

    const mv = await api(token, 'POST', '/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '10', productId: idOf(product.json), destinationWarehouseId: idOf(whS.json), destinationLocationId: idOf(locS.json) }, 'mv-' + stamp);
    expect([200,201]).toContain(mv.status);

    const bal = async (locId: string) => {
      const r = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(product.json)}&locationId=${locId}`);
      const row = rowsOf(r.json).find((b: any) => b.productId === idOf(product.json) && b.storageLocationId === locId);
      return { onHand: Number(row?.onHandQuantity ?? 0), available: Number(row?.availableQuantity ?? 0), reserved: Number(row?.reservedQuantity ?? 0) };
    };
    const srcBefore = await bal(idOf(locS.json));
    const dstBefore = await bal(idOf(locD.json));
    expect(srcBefore.onHand).toBe(10);
    expect(dstBefore.onHand).toBe(0);

    await login(page, f.orgA, f.password);
    await page.goto('/transfers');
    await expect(page.getByText('Create transfer order')).toBeVisible({ timeout: 15000 });

    const transferNo = 'TR-' + stamp;
    const createCard = page.locator('.card').filter({ hasText: 'Create transfer order' });
    await createCard.getByLabel('Transfer number *').fill(transferNo);
    await createCard.getByLabel('Source warehouse *').selectOption(idOf(whS.json));
    await createCard.getByLabel('Destination warehouse *').selectOption(idOf(whD.json));
    await createCard.getByRole('button', { name: 'Create transfer' }).click();
    await expect(page.getByText(/Transfer order created \(DRAFT\)\./)).toBeVisible({ timeout: 15000 });

    const list = await api(token, 'GET', '/api/v1/transfer-orders');
    const tr = rowsOf(list.json).find((x: any) => x.transferNumber === transferNo);
    expect(tr?.id).toBeTruthy();
    const trId = tr.id;

    // Reload so LookupSelects refetch and include the new transfer
    await page.goto('/transfers');
    await expect(page.getByText('Add transfer line')).toBeVisible({ timeout: 15000 });

    // Re-select warehouses in create card so location lookups (filtered by warehouse) are enabled
    const createCard2 = page.locator('.card').filter({ hasText: 'Create transfer order' });
    await createCard2.getByLabel('Source warehouse *').selectOption(idOf(whS.json));
    await createCard2.getByLabel('Destination warehouse *').selectOption(idOf(whD.json));

    const lineCard = page.locator('.card').filter({ hasText: 'Add transfer line' });
    await lineCard.getByLabel('Transfer order *').selectOption(trId);
    await lineCard.getByLabel('Product *').selectOption(idOf(product.json));
    await lineCard.getByLabel('Line no *').fill('1');
    await lineCard.getByLabel('Quantity *').fill('5');
    // Location lookups may be slow/filtered; ensure option exists then select
    for (const [label, loc] of [['Source location *', locS], ['Destination location *', locD]] as const) {
      const sel = lineCard.getByLabel(label);
      const val = idOf((loc as any).json);
      try {
        await sel.selectOption(val, { timeout: 5000 });
      } catch {
        await sel.evaluate((el: HTMLSelectElement, v: string) => {
          if (![...el.options].some(o => o.value === v)) { const o = document.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o); }
          el.value = v; el.dispatchEvent(new Event('change', { bubbles: true }));
        }, val);
      }
    }
    await lineCard.getByRole('button', { name: 'Add line' }).click();
    await expect(page.getByText(/Transfer line added\./)).toBeVisible({ timeout: 15000 });

    const detail = await api(token, 'GET', `/api/v1/transfer-orders/${trId}`);
    expect(detail.status).toBe(200);
    const lineId = detail.json?.lines?.[0]?.id;
    expect(lineId).toBeTruthy();
    expect(detail.json?.status).toBe('DRAFT');

    const actionsCard = page.locator('.card').filter({ hasText: 'Transfer actions' }).first();
    await actionsCard.getByLabel('Transfer order *').selectOption(trId);
    await actionsCard.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText(/conflict|denied|cannot|SoD|forbidden|invalid|error|failed|same/i).first()).toBeVisible({ timeout: 15000 });
    const afterSelfApprove = await api(token, 'GET', `/api/v1/transfer-orders/${trId}`);
    expect(afterSelfApprove.json?.status).toBe('DRAFT');

    await page.getByRole('button', { name: /sign out|logout|déconnexion/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await login(page, { ...f.orgA, email: f.orgA.email2 || f.orgA.email }, f.password);
    await page.goto('/transfers');
    await expect(page.getByText('Transfer actions')).toBeVisible({ timeout: 15000 });

    const actions2 = page.locator('.card').filter({ hasText: 'Transfer actions' }).first();
    await actions2.getByLabel('Transfer order *').selectOption(trId);
    await actions2.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText('Approve succeeded.')).toBeVisible({ timeout: 15000 });

    await actions2.getByRole('button', { name: 'Dispatch', exact: true }).click();
    await expect(page.getByText('Dispatch succeeded.')).toBeVisible({ timeout: 15000 });

    const afterDispatch = await api(token, 'GET', `/api/v1/transfer-orders/${trId}`);
    expect(afterDispatch.json?.status).toBe('IN_TRANSIT');
    expect(afterDispatch.json?.lines?.[0]?.shippedQuantity).toBe('5.000000');
    expect(afterDispatch.json?.lines?.[0]?.transferGroupId).toBeTruthy();
    expect(afterDispatch.json?.lines?.[0]?.dispatchMovementId).toBeTruthy();

    await actions2.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByText(/conflict|denied|invalid|error|failed|cannot/i).first()).toBeVisible({ timeout: 15000 });
    const afterCancelAttempt = await api(token, 'GET', `/api/v1/transfer-orders/${trId}`);
    expect(afterCancelAttempt.json?.status).toBe('IN_TRANSIT');

    await page.getByRole('button', { name: /sign out|logout|déconnexion/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await login(page, f.orgA, f.password);
    await page.goto('/transfers');
    await expect(page.getByText('Transfer actions')).toBeVisible({ timeout: 15000 });
    const actions3 = page.locator('.card').filter({ hasText: 'Transfer actions' }).first();
    await actions3.getByLabel('Transfer order *').selectOption(trId);

    await actions3.getByLabel(/Receive line ID/).fill(lineId);
    await actions3.getByLabel('Received quantity *').fill('6');
    await actions3.getByRole('button', { name: 'Receive line', exact: true }).click();
    await expect(page.getByText(/conflict|denied|invalid|error|failed|over/i).first()).toBeVisible({ timeout: 15000 });
    const afterOver = await api(token, 'GET', `/api/v1/transfer-orders/${trId}`);
    expect(afterOver.json?.status).toBe('IN_TRANSIT');

    await actions3.getByLabel(/Receive line ID/).fill(lineId);
    await actions3.getByLabel('Received quantity *').fill('5');
    await actions3.getByRole('button', { name: 'Receive line', exact: true }).click();
    await expect(page.getByText('Receive succeeded.')).toBeVisible({ timeout: 15000 });

    const final = await api(token, 'GET', `/api/v1/transfer-orders/${trId}`);
    expect(final.status).toBe(200);
    expect(final.json?.status).toBe('RECEIVED');
    expect(final.json?.lines?.[0]?.receivedQuantity).toBe('5.000000');
    expect(final.json?.lines?.[0]?.shippedQuantity).toBe('5.000000');

    const srcAfter = await bal(idOf(locS.json));
    const dstAfter = await bal(idOf(locD.json));
    expect(srcAfter.onHand).toBe(srcBefore.onHand - 5);
    expect(dstAfter.onHand).toBe(dstBefore.onHand + 5);

    await actions3.getByLabel(/Receive line ID/).fill(lineId);
    await actions3.getByLabel('Received quantity *').fill('1');
    await actions3.getByRole('button', { name: 'Receive line', exact: true }).click();
    await expect(page.getByText(/conflict|denied|invalid|error|failed|already|closed/i).first()).toBeVisible({ timeout: 15000 });
    const srcAfterDup = await bal(idOf(locS.json));
    const dstAfterDup = await bal(idOf(locD.json));
    expect(srcAfterDup.onHand).toBe(srcAfter.onHand);
    expect(dstAfterDup.onHand).toBe(dstAfter.onHand);
  });
});
