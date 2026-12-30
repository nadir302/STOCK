import { test, expect } from '@playwright/test';
import { apiLoginToken as apiLogin, login, loadFixtures } from './helpers/auth.js';

async function api(token: string, method: string, url: string, body?: any, key?: string) { const r = await fetch('http://localhost:3000' + url, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...(method !== 'GET' ? { 'Idempotency-Key': key || ('e2e-' + Date.now() + '-' + Math.random()) } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j }; }
function idOf(x: any) { return x?.id || x?.data?.id; }

test.describe('GRN -> Inventory real workflow', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('GRN post creates inventory balance (real UI + real backend)', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now();
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const token2 = await apiLogin('http://localhost:3000', { ...f.orgA, email: f.orgA.email2 || f.orgA.email }, f.password);

    // prerequisites via real API (authorized, stockflow_test runtime)
    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UG' + stamp, name: 'Unit GRN ' + stamp }, 'u-' + stamp);
    expect([200, 201]).toContain(unit.status);
    const product = await api(token, 'POST', '/api/v1/products', { sku: 'GRN' + stamp, name: 'GRN Product ' + stamp, baseUnitId: idOf(unit.json) }, 'p-' + stamp);
    expect([200, 201]).toContain(product.status);
    const supplier = await api(token, 'POST', '/api/v1/suppliers', { code: 'SG' + stamp, name: 'Supplier GRN ' + stamp }, 's-' + stamp);
    expect([200, 201]).toContain(supplier.status);
    const wh = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WG' + stamp, name: 'WH GRN ' + stamp }, 'w-' + stamp);
    expect([200, 201]).toContain(wh.status);
    const zone = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(wh.json), code: 'ZG' + stamp, name: 'Zone GRN ' + stamp }, 'z-' + stamp);
    expect([200, 201]).toContain(zone.status);
    const loc = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(wh.json), warehouseZoneId: idOf(zone.json), code: 'LG' + stamp, name: 'Loc GRN ' + stamp }, 'l-' + stamp);
    expect([200, 201]).toContain(loc.status);

    const po = await api(token, 'POST', '/api/v1/purchase-orders', { supplierId: idOf(supplier.json), poNumber: 'PO' + stamp }, 'po-' + stamp);
    expect([200, 201]).toContain(po.status);
    const poLine = await api(token, 'POST', '/api/v1/purchase-orders/lines', { purchaseOrderId: idOf(po.json), productId: idOf(product.json), orderedQuantity: '10', warehouseId: idOf(wh.json), locationId: idOf(loc.json) }, 'pol-' + stamp);
    expect([200, 201]).toContain(poLine.status);
    const poLineId = idOf(poLine.json);
    expect(poLineId).toBeTruthy();
    const submitPo = await api(token, 'POST', '/api/v1/purchase-orders/submit', { purchaseOrderId: idOf(po.json) }, 'pos-' + stamp);
    expect([200, 201]).toContain(submitPo.status);
    const approvePo = await api(token2, 'POST', '/api/v1/purchase-orders/approve', { purchaseOrderId: idOf(po.json) }, 'poa-' + stamp);
    expect([200, 201]).toContain(approvePo.status);

    // real UI workflow: create GRN, add line, submit, post
    await login(page, f.orgA, f.password);
    await page.goto('/procurement');
    await page.getByRole('button', { name: 'Goods Receipts' }).click();
    await expect(page.getByRole('button', { name: 'Create GRN' })).toBeVisible({ timeout: 15000 });

    // create GRN
    const receiptNo = 'GRN-' + stamp;
    const createCard = page.locator('.card').filter({ hasText: 'Create goods receipt' });
    await createCard.getByLabel('Purchase order *').selectOption(idOf(po.json));
    await createCard.getByLabel('Receipt number *').fill(receiptNo);
    await createCard.getByRole('button', { name: 'Create GRN' }).click();
    await expect(page.getByText('Goods receipt created.')).toBeVisible({ timeout: 15000 });

    // get GRN id via API (for line selection/verification)
    const grns = await api(token, 'GET', '/api/v1/goods-receipts');
    const grn = (Array.isArray(grns.json) ? grns.json : grns.json?.items || []).find((g: any) => g.receiptNumber === receiptNo);
    expect(grn?.id).toBeTruthy();

    // reload to refresh lookup options (LookupSelect uses its own query key)
    await page.goto('/procurement');
    await page.getByRole('button', { name: 'Goods Receipts' }).click();
    await expect(page.getByRole('button', { name: 'Create GRN' })).toBeVisible({ timeout: 15000 });

    // record GRN line via UI
    const lineCard = page.locator('.card').filter({ hasText: 'Record GRN line' });
    await lineCard.getByLabel('Goods receipt *').selectOption(grn.id);
    await lineCard.getByLabel('PO line ID * (manual)').fill(poLineId);
    await lineCard.getByLabel('Received qty *').fill('10');
    await lineCard.getByRole('button', { name: 'Record line' }).click();
    await expect(page.getByText('Goods receipt line recorded.')).toBeVisible({ timeout: 15000 });

    // submit GRN via UI
    const actionsCard = page.locator('.card').filter({ hasText: 'GRN actions' });
    await actionsCard.getByLabel('Goods receipt *').selectOption(grn.id);
    await actionsCard.getByRole('button', { name: 'Submit GRN' }).click();
    await expect(page.getByText('Submit GRN succeeded.')).toBeVisible({ timeout: 15000 });

    // post GRN via UI
    await actionsCard.getByRole('button', { name: 'Post GRN' }).click();
    await expect(page.getByText('Post GRN succeeded.')).toBeVisible({ timeout: 15000 });

    // verify GRN status in UI
    await expect(page.locator('table')).toContainText(receiptNo);
    await expect(page.locator('tr', { hasText: receiptNo })).toContainText('POSTED');

    // verify persisted state via real API
    const grnsAfter = await api(token, 'GET', '/api/v1/goods-receipts');
    const grnAfter = (Array.isArray(grnsAfter.json) ? grnsAfter.json : grnsAfter.json?.items || []).find((g: any) => g.id === grn.id);
    expect(grnAfter?.status).toBe('POSTED');

    // verify inventory balance via real API
    const balances = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(product.json)}`);
    const rows = Array.isArray(balances.json) ? balances.json : balances.json?.items || [];
    const match = rows.find((b: any) => (b.productId === idOf(product.json)) && (b.locationId === idOf(loc.json) || b.storageLocationId === idOf(loc.json)));
    expect(match).toBeTruthy();
    const qty = Number(match.onHandQuantity ?? match.quantity ?? match.qtyOnHand ?? 0);
    expect(qty).toBeGreaterThanOrEqual(10);
  });
});
