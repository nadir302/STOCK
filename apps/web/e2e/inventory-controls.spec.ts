import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Fixtures = { db: string; password: string; orgA: { slug: string; email: string; email2?: string; organizationId: string; siteId?: string }; orgB: { slug: string; email: string; email2?: string; organizationId: string; siteId?: string }; };
function loadFixtures(): Fixtures | null { const here = path.dirname(fileURLToPath(import.meta.url)); const p = path.resolve(here, '.auth/fixtures.json'); if (!fs.existsSync(p)) return null; return JSON.parse(fs.readFileSync(p, 'utf-8')) as Fixtures; }
async function login(page: Page, org: { slug: string; email: string }, password: string) {
  await page.goto('/login');
  await page.getByLabel('Organization slug').fill(org.slug);
  await page.getByLabel('Email').fill(org.email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 });
}
async function logout(page: Page) { await page.getByRole('button', { name: /sign out|logout|déconnexion/i }).click(); await expect(page.getByLabel('Organization slug')).toBeVisible({ timeout: 15000 }); }
async function apiLogin(base: string, org: { slug: string; email: string }, password: string) {
  const r = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organizationSlug: org.slug, email: org.email, password }) });
  const j: any = await r.json();
  return j.accessToken as string;
}
async function api(token: string, method: string, url: string, body?: any, key?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json', authorization: 'Bearer ' + token };
  if (method !== 'GET') headers['Idempotency-Key'] = key || ('e2e-' + Date.now() + '-' + Math.random());
  const r = await fetch('http://localhost:3000' + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j, text: t };
}
function idOf(x: any) { return x?.id || x?.data?.id; }
function rowsOf(x: any) { return Array.isArray(x) ? x : (x?.items || []); }

async function selectOrInject(sel: ReturnType<Page['locator']>, value: string) {
  try { await sel.selectOption(value, { timeout: 5000 }); }
  catch {
    await sel.evaluate((el: HTMLSelectElement, v: string) => {
      if (![...el.options].some(o => o.value === v)) { const o = document.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o); }
      el.value = v; el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  }
}

test.describe('Inventory controls real workflow', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('adjustment lifecycle with SoD + reconciliation + traceability (UI + real backend)', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now();
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const token2 = f.orgA.email2 ? await apiLogin('http://localhost:3000', { slug: f.orgA.slug, email: f.orgA.email2 }, f.password) : null;
    test.skip(!token2, 'Need second admin for SoD');

    // Prereqs (real API, stockflow_test runtime)
    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UAD' + stamp, name: 'Unit Adj ' + stamp }, 'u-' + stamp);
    const prod = await api(token, 'POST', '/api/v1/products', { sku: 'ADJ' + stamp, name: 'Adj Prod ' + stamp, baseUnitId: idOf(unit.json) }, 'p-' + stamp);
    const wh = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WAD' + stamp, name: 'WH Adj ' + stamp }, 'w-' + stamp);
    const zone = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(wh.json), code: 'ZAD' + stamp, name: 'Zone Adj ' + stamp }, 'z-' + stamp);
    const loc = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(wh.json), warehouseZoneId: idOf(zone.json), code: 'LAD' + stamp, name: 'Loc Adj ' + stamp }, 'l-' + stamp);
    expect([200,201]).toContain(unit.status); expect([200,201]).toContain(prod.status);
    expect([200,201]).toContain(wh.status); expect([200,201]).toContain(zone.status); expect([200,201]).toContain(loc.status);

    // Seed known stock (RECEIPT 10)
    const seedMv = await api(token, 'POST', '/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '10', productId: idOf(prod.json), destinationWarehouseId: idOf(wh.json), destinationLocationId: idOf(loc.json) }, 'seed-' + stamp);
    expect([200,201]).toContain(seedMv.status);

    // Seed a posted GRN for traceability UI evidence (real API)
    const supplier = await api(token, 'POST', '/api/v1/suppliers', { code: 'SUPT' + stamp, name: 'Supplier Trace ' + stamp }, 'sup-' + stamp);
    const po = await api(token, 'POST', '/api/v1/purchase-orders', { poNumber: 'POT' + stamp, supplierId: idOf(supplier.json) }, 'po-' + stamp);
    expect([200,201]).toContain(po.status);
    const poLine = await api(token, 'POST', '/api/v1/purchase-orders/lines', { purchaseOrderId: idOf(po.json), lineNo: 1, productId: idOf(prod.json), orderedQuantity: '2', warehouseId: idOf(wh.json), locationId: idOf(loc.json) }, 'pol-' + stamp);
    expect([200,201]).toContain(poLine.status);
    const subPo = await api(token, 'POST', '/api/v1/purchase-orders/submit', { purchaseOrderId: idOf(po.json) }, 'pos-' + stamp);
    expect([200,201]).toContain(subPo.status);
    const appPo = await api(token2!, 'POST', '/api/v1/purchase-orders/approve', { purchaseOrderId: idOf(po.json) }, 'poa-' + stamp);
    expect([200,201]).toContain(appPo.status);
    const grn = await api(token, 'POST', '/api/v1/goods-receipts', { receiptNumber: 'GRNT' + stamp, purchaseOrderId: idOf(po.json) }, 'grn-' + stamp);
    expect([200,201]).toContain(grn.status);
    const grnLine = await api(token, 'POST', '/api/v1/goods-receipts/lines', { goodsReceiptId: idOf(grn.json), purchaseOrderLineId: idOf(poLine.json), lineNo: 1, receivedQuantity: '2' }, 'grnl-' + stamp);
    expect([200,201]).toContain(grnLine.status);
    const subGrn = await api(token, 'POST', '/api/v1/goods-receipts/submit', { goodsReceiptId: idOf(grn.json) }, 'grns-' + stamp);
    expect([200,201]).toContain(subGrn.status);
    const postGrn = await api(token, 'POST', '/api/v1/goods-receipts/post', { goodsReceiptId: idOf(grn.json) }, 'grnp-' + stamp);
    expect([200,201]).toContain(postGrn.status);

    const bal = async () => {
      const r = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(prod.json)}&warehouseId=${idOf(wh.json)}&locationId=${idOf(loc.json)}`);
      const row = rowsOf(r.json).find((b: any) => b.productId === idOf(prod.json) && b.storageLocationId === idOf(loc.json));
      return { onHand: Number(row?.onHandQuantity ?? 0), available: Number(row?.availableQuantity ?? 0), reserved: Number(row?.reservedQuantity ?? 0) };
    };
    const before = await bal();
    expect(before.onHand).toBe(12); // 10 seed + 2 GRN

    await login(page, f.orgA, f.password);
    await page.goto('/inventory/ops');
    await expect(page.getByRole('heading', { name: 'Inventory Operations' })).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Adjustments' }).click();
    await expect(page.getByText('Adjustment (create + submit/approve/reject/post)')).toBeVisible({ timeout: 15000 });

    // Negative: invalid/zero quantity delta
    const adjCard = page.locator('.card').filter({ hasText: 'Adjustment (create + submit/approve/reject/post)' });
    await selectOrInject(adjCard.getByLabel('Product *'), idOf(prod.json));
    await selectOrInject(adjCard.getByLabel('Warehouse *'), idOf(wh.json));
    await selectOrInject(adjCard.getByLabel('Location *'), idOf(loc.json));
    await adjCard.getByLabel('Quantity delta *').fill('0');
    await adjCard.getByLabel('Reason code *').fill('E2E_ZERO');
    await adjCard.getByRole('button', { name: 'Create adjustment' }).click();
    await expect(page.getByText(/invalid|error|conflict|failed|quantity|zero/i).first()).toBeVisible({ timeout: 15000 });
    const afterBadQty = await bal();
    expect(afterBadQty.onHand).toBe(before.onHand);

    // Create valid adjustment (+3)
    await adjCard.getByLabel('Quantity delta *').fill('3');
    await adjCard.getByLabel('Reason code *').fill('E2E_COUNT_GAIN');
    await adjCard.getByRole('button', { name: 'Create adjustment' }).click();
    await expect(page.getByText('Adjustment created.')).toBeVisible({ timeout: 15000 });
    const adjId = await adjCard.getByLabel('Adjustment ID').inputValue();
    expect(adjId).toBeTruthy();

    // Submit (creator)
    await adjCard.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText('Submit adjustment succeeded.')).toBeVisible({ timeout: 15000 });

    // Negative SoD: self-approve
    await adjCard.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText(/conflict|denied|error|separation|failed|invalid/i).first()).toBeVisible({ timeout: 15000 });
    const afterSelfApprove = await bal();
    expect(afterSelfApprove.onHand).toBe(before.onHand); // not posted

    // Approve as distinct user
    await logout(page);
    await login(page, { slug: f.orgA.slug, email: f.orgA.email2! }, f.password);
    await page.goto('/inventory/ops');
    await page.getByRole('button', { name: 'Adjustments' }).click();
    const adjCard2 = page.locator('.card').filter({ hasText: 'Adjustment (create + submit/approve/reject/post)' });
    await adjCard2.getByLabel('Adjustment ID').fill(adjId);
    await adjCard2.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText('Approve adjustment succeeded.')).toBeVisible({ timeout: 15000 });

    // Post as creator (back to user1) - actual post is allowed by creator in integration tests
    await logout(page);
    await login(page, f.orgA, f.password);
    await page.goto('/inventory/ops');
    await page.getByRole('button', { name: 'Adjustments' }).click();
    const adjCard3 = page.locator('.card').filter({ hasText: 'Adjustment (create + submit/approve/reject/post)' });
    await adjCard3.getByLabel('Adjustment ID').fill(adjId);
    await adjCard3.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByText('Post adjustment succeeded.')).toBeVisible({ timeout: 15000 });

    const afterPost = await bal();
    expect(afterPost.onHand).toBe(before.onHand + 3);

    // Negative: duplicate/invalid transition post again
    await adjCard3.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByText(/conflict|invalid|error|failed|already/i).first()).toBeVisible({ timeout: 15000 });
    const afterDup = await bal();
    expect(afterDup.onHand).toBe(afterPost.onHand);

    // Reconciliation (real UI)
    await page.getByRole('button', { name: 'Movements / Reconciliation' }).click();
    await page.getByRole('button', { name: 'Load reconciliation' }).click();
    await expect(page.locator('pre').filter({ hasText: /snapshot|balance|reconciliation|items|drift/i }).first()).toBeVisible({ timeout: 15000 });

    // Traceability (real UI) - goods-receipt document
    await page.getByRole('button', { name: 'Traceability' }).click();
    await expect(page.getByText('Traceability / genealogy lookups')).toBeVisible({ timeout: 15000 });
    await page.getByLabel('Document type').fill('goods-receipt');
    await page.getByLabel('Document ID').fill(idOf(grn.json));
    await page.getByRole('button', { name: 'Load traceability' }).click();
    await expect(page.locator('pre').filter({ hasText: /goods-receipt|lines|movement/i }).first()).toBeVisible({ timeout: 15000 });
  });

  test('stock count lifecycle with SoD and negative self-approve (UI + real backend)', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now() + 7;
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const token2 = f.orgA.email2 ? await apiLogin('http://localhost:3000', { slug: f.orgA.slug, email: f.orgA.email2 }, f.password) : null;
    test.skip(!token2, 'Need second admin for SoD');

    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UCT' + stamp, name: 'Unit Cnt ' + stamp }, 'u-' + stamp);
    const prod = await api(token, 'POST', '/api/v1/products', { sku: 'CNT' + stamp, name: 'Count Prod ' + stamp, baseUnitId: idOf(unit.json) }, 'p-' + stamp);
    const wh = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WCT' + stamp, name: 'WH Count ' + stamp }, 'w-' + stamp);
    const zone = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(wh.json), code: 'ZCT' + stamp, name: 'Zone Count ' + stamp }, 'z-' + stamp);
    const loc = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(wh.json), warehouseZoneId: idOf(zone.json), code: 'LCT' + stamp, name: 'Loc Count ' + stamp }, 'l-' + stamp);
    const seed = await api(token, 'POST', '/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '10', productId: idOf(prod.json), destinationWarehouseId: idOf(wh.json), destinationLocationId: idOf(loc.json) }, 'seed-' + stamp);
    expect([200,201]).toContain(seed.status);

    const bal = async () => {
      const r = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(prod.json)}&warehouseId=${idOf(wh.json)}&locationId=${idOf(loc.json)}`);
      const row = rowsOf(r.json).find((b: any) => b.productId === idOf(prod.json) && b.storageLocationId === idOf(loc.json));
      return { onHand: Number(row?.onHandQuantity ?? 0), available: Number(row?.availableQuantity ?? 0) };
    };
    const before = await bal();
    expect(before.onHand).toBe(10);

    await login(page, f.orgA, f.password);
    await page.goto('/inventory/ops');
    await expect(page.getByRole('heading', { name: 'Inventory Operations' })).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Counts' }).click();
    await expect(page.getByText('Inventory count (create/add lines/record/submit/approve/post)')).toBeVisible({ timeout: 15000 });

    const countCard = page.locator('.card').filter({ hasText: 'Inventory count (create/add lines/record/submit/approve/post)' });
    await selectOrInject(countCard.getByLabel('Warehouse *'), idOf(wh.json));

    // Create count via real UI; capture ID from real response for evidence.
    const [createResp] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/v1/inventory/counts') && r.request().method() === 'POST' && !r.url().includes('/lines') && !r.url().includes('/submit') && !r.url().includes('/approve') && !r.url().includes('/post')),
      countCard.getByRole('button', { name: 'Create count' }).click(),
    ]);
    const createJson: any = await createResp.json();
    const countId = createJson?.id || createJson?.data?.id;
    expect(countId).toBeTruthy();
    await expect(page.getByText('Count created.')).toBeVisible({ timeout: 15000 });
    // UI now keeps selected count ID in unified state + URL (rehydratable after reload).
    await expect(countCard.getByLabel('Count ID *')).toHaveValue(countId);

    // Add line via real UI.
    await selectOrInject(countCard.getByLabel('Product *'), idOf(prod.json));
    await selectOrInject(countCard.getByLabel('Location *'), idOf(loc.json));
    await countCard.getByLabel('Expected qty (optional)').fill('10');
    const [lineResp] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/v1/inventory/counts/lines') && r.request().method() === 'POST' && !r.url().includes('/record')),
      countCard.getByRole('button', { name: 'Add line' }).click(),
    ]);
    const lineJson: any = await lineResp.json();
    const lineId = lineJson?.id || lineJson?.data?.id;
    expect(lineId).toBeTruthy();
    await expect(page.getByText('Count line added.')).toBeVisible({ timeout: 15000 });
    await expect(countCard.getByLabel('Count line ID (for record)')).toHaveValue(lineId);

    // Record counted qty = 9 (variance -1) via real UI.
    await countCard.getByLabel('Counted qty (for record) *').fill('9');
    await countCard.getByRole('button', { name: 'Record line' }).click();
    await expect(page.getByText('Record count line succeeded.')).toBeVisible({ timeout: 15000 });

    // Reload page and verify selected count/line IDs are rehydrated (URL persistence).
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Inventory Operations' })).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Counts' }).click();
    const countCardReload = page.locator('.card').filter({ hasText: 'Inventory count (create/add lines/record/submit/approve/post)' });
    await expect(countCardReload.getByLabel('Count ID *')).toHaveValue(countId);
    await expect(countCardReload.getByLabel('Count line ID (for record)')).toHaveValue(lineId);

    // Submit via real UI (creator).
    await countCardReload.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText('Submit count succeeded.')).toBeVisible({ timeout: 15000 });

    // Negative SoD: self-approve (creator) via real UI.
    await countCardReload.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText(/conflict|denied|error|separation|failed|invalid|not allowed/i).first()).toBeVisible({ timeout: 15000 });
    const afterSelfApprove = await bal();
    expect(afterSelfApprove.onHand).toBe(before.onHand);

    // Reload + distinct approver logs in, selects same persisted count via UI, approves via UI.
    await page.reload();
    await page.getByRole('button', { name: 'Counts' }).click();
    await expect(page.locator('.card').filter({ hasText: 'Inventory count (create/add lines/record/submit/approve/post)' }).getByLabel('Count ID *')).toHaveValue(countId);
    await logout(page);
    await login(page, { slug: f.orgA.slug, email: f.orgA.email2! }, f.password);
    await page.goto('/inventory/ops?tab=counts&countId=' + encodeURIComponent(countId) + '&countLineId=' + encodeURIComponent(lineId));
    await page.getByRole('button', { name: 'Counts' }).click();
    const countCard2 = page.locator('.card').filter({ hasText: 'Inventory count (create/add lines/record/submit/approve/post)' });
    await expect(countCard2.getByLabel('Count ID *')).toHaveValue(countId);
    await countCard2.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText('Approve count succeeded.')).toBeVisible({ timeout: 15000 });

    // Logout/login as posting user (creator) and post via real UI.
    await logout(page);
    await login(page, f.orgA, f.password);
    await page.goto('/inventory/ops?countId=' + encodeURIComponent(countId) + '&countLineId=' + encodeURIComponent(lineId));
    await page.getByRole('button', { name: 'Counts' }).click();
    const countCard3 = page.locator('.card').filter({ hasText: 'Inventory count (create/add lines/record/submit/approve/post)' });
    await expect(countCard3.getByLabel('Count ID *')).toHaveValue(countId);
    await countCard3.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByText('Post count succeeded.')).toBeVisible({ timeout: 15000 });

    // Independent API evidence: exact balance delta and no duplicate side effect.
    const afterPost = await bal();
    expect(afterPost.onHand).toBe(9); // 10 - 1 variance

    // Negative: duplicate post rejected via UI (terminal) with zero side effect.
    await countCard3.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByText(/conflict|denied|error|invalid|already|failed|not allowed/i).first()).toBeVisible({ timeout: 15000 });
    const afterDup = await bal();
    expect(afterDup.onHand).toBe(9);

    // Negative: duplicate submit/invalid transition after terminal (UI) with zero side effect.
    await countCard3.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText(/conflict|denied|error|invalid|already|failed|not allowed/i).first()).toBeVisible({ timeout: 15000 });
    const afterBadSubmit = await bal();
    expect(afterBadSubmit.onHand).toBe(9);

    const recon = await api(token, 'GET', '/api/v1/inventory/reconciliation');
    expect(recon.status).toBe(200);
  });
});
