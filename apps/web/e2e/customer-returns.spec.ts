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

test.describe('Customer return + disposition real workflow', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('customer return full-line disposition via UI (real backend)', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now();
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);
    const token2 = await apiLogin('http://localhost:3000', { ...f.orgA, email: f.orgA.email2 || f.orgA.email }, f.password);

    // Prereqs (real API): stock + customer + SO + approved + posted shipment
    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UCR' + stamp, name: 'Unit CR ' + stamp }, 'u-' + stamp);
    expect([200,201]).toContain(unit.status);
    const product = await api(token, 'POST', '/api/v1/products', { sku: 'CR' + stamp, name: 'CR Prod ' + stamp, baseUnitId: idOf(unit.json) }, 'p-' + stamp);
    expect([200,201]).toContain(product.status);
    const wh = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WCR' + stamp, name: 'WH CR ' + stamp }, 'w-' + stamp);
    expect([200,201]).toContain(wh.status);
    const zone = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(wh.json), code: 'ZCR' + stamp, name: 'Zone CR ' + stamp }, 'z-' + stamp);
    expect([200,201]).toContain(zone.status);
    const loc = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(wh.json), warehouseZoneId: idOf(zone.json), code: 'LCR' + stamp, name: 'Loc CR ' + stamp }, 'l-' + stamp);
    expect([200,201]).toContain(loc.status);
    const customer = await api(token, 'POST', '/api/v1/customers', { code: 'CCR' + stamp, name: 'Cust CR ' + stamp }, 'c-' + stamp);
    expect([200,201]).toContain(customer.status);

    // seed stock
    const mv = await api(token, 'POST', '/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '10', productId: idOf(product.json), destinationWarehouseId: idOf(wh.json), destinationLocationId: idOf(loc.json) }, 'mv-' + stamp);
    expect([200,201]).toContain(mv.status);

    // SO create (nested lines), submit, approve by distinct user
    const so = await api(token, 'POST', '/api/v1/sales-orders', { customerId: idOf(customer.json), soNumber: 'SOCR' + stamp, lines: [{ productId: idOf(product.json), orderedQuantity: '5', sourceWarehouseId: idOf(wh.json), sourceStorageLocationId: idOf(loc.json) }] }, 'so-' + stamp);
    expect([200,201]).toContain(so.status);
    const soId = idOf(so.json);
    const soSubmit = await api(token, 'POST', '/api/v1/sales-orders/submit', { salesOrderId: soId }, 'sos-' + stamp);
    expect([200,201]).toContain(soSubmit.status);
    const soApprove = await api(token2, 'POST', '/api/v1/sales-orders/approve', { salesOrderId: soId }, 'soa-' + stamp);
    expect([200,201]).toContain(soApprove.status);

    // find SO line id via API? No direct endpoint; but shipment line needs it. Use the list? Try GET sales-orders
    const soList = await api(token, 'GET', '/api/v1/sales-orders');
    const soRow = rowsOf(soList.json).find((x: any) => x.id === soId);
    // if no lines in list, fallback: create shipment line requires salesOrderLineId - we'll get from DB? no. But maybe sales-orders/:id? no endpoint.
    // Alternative: query via internal runtime? not allowed. Instead use the response from create? create returned id only.
    // Workaround: use the integration-like path via API by listing reservations? no.
    // We'll try to get line id by calling an endpoint that accepts it? No.
    // Practical: use the known DB read through a one-off node script is NOT allowed (DB-touching verification would be needed and it's a DB read).
    // Better: fetch via API route that might return lines: /api/v1/sales-orders? maybe includes lines. Or create shipment line by trying to discover.
    // Let's inspect soRow shape.
    const soLineId = soRow?.lines?.[0]?.id || soRow?.salesOrderLines?.[0]?.id;
    expect(soLineId).toBeTruthy();

    // create shipment, add line, submit, post
    const sh = await api(token, 'POST', '/api/v1/sales-shipments', { salesOrderId: soId, shipmentNumber: 'SHCR' + stamp }, 'sh-' + stamp);
    expect([200,201]).toContain(sh.status);
    const shId = idOf(sh.json);
    const shLine = await api(token, 'POST', '/api/v1/sales-shipments/lines', { shipmentId: shId, salesOrderLineId: soLineId, lineNo: 1, shippedQuantity: '5', sourceState: 'ON_HAND' }, 'shl-' + stamp);
    expect([200,201]).toContain(shLine.status);
    const shLineId = idOf(shLine.json);
    const shSubmit = await api(token, 'POST', '/api/v1/sales-shipments/submit', { salesShipmentId: shId }, 'shs-' + stamp);
    expect([200,201]).toContain(shSubmit.status);
    const shPost = await api(token, 'POST', '/api/v1/sales-shipments/post', { salesShipmentId: shId }, 'shp-' + stamp);
    expect([200,201]).toContain(shPost.status);

    // Browser workflow: create customer return
    await login(page, f.orgA, f.password);
    await page.goto('/quality');
    await expect(page.getByText('Customer returns & disposition (approved scope)')).toBeVisible({ timeout: 15000 });

    const retSection = page.locator('.card').filter({ hasText: 'Customer returns & disposition' });
    await retSection.getByLabel('Return # *').fill('CR-' + stamp);
    await retSection.getByLabel('Sales order ID *').fill(soId);
    await retSection.getByRole('button', { name: 'Create return' }).click();
    await expect(page.getByText(/Customer return created \(DRAFT\)\./)).toBeVisible({ timeout: 15000 });

    // find return id
    const returnsList = await api(token, 'GET', '/api/v1/customer-returns');
    const ret = rowsOf(returnsList.json).find((r: any) => r.returnNumber === 'CR-' + stamp);
    expect(ret?.id).toBeTruthy();
    const returnId = ret.id;

    // add return line via UI
    await retSection.getByLabel('Return ID *').first().fill(returnId);
    await retSection.getByLabel('Sales shipment line ID *').fill(shLineId);
    await retSection.getByLabel('Returned qty *').fill('5');
    await retSection.getByRole('button', { name: 'Add return line' }).click();
    await expect(page.getByText(/Customer return line added\./)).toBeVisible({ timeout: 15000 });

    // submit + post return via UI
    await retSection.getByLabel('Return ID (actions)').fill(returnId);
    await retSection.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText('Submit return succeeded.')).toBeVisible({ timeout: 15000 });
    await retSection.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByText('Post return succeeded.')).toBeVisible({ timeout: 15000 });

    // get return status + balance before disposition
    const returnsAfterPost = await api(token, 'GET', '/api/v1/customer-returns');
    const retAfterPost = rowsOf(returnsAfterPost.json).find((r: any) => r.id === returnId);
    expect(retAfterPost?.status).toBe('POSTED');
    const balBefore = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(product.json)}&warehouseId=${idOf(wh.json)}&locationId=${idOf(loc.json)}`);
    const balRowsBefore = rowsOf(balBefore.json);
    const qBefore = balRowsBefore.find((b: any) => b.productId === idOf(product.json) && b.storageLocationId === idOf(loc.json));
    const quarantinedBefore = Number(qBefore?.quarantinedQuantity ?? 0);
    const onHandBefore = Number(qBefore?.onHandQuantity ?? 0);
    const availableBefore = Number(qBefore?.availableQuantity ?? 0);
    expect(quarantinedBefore).toBe(5);

    // create disposition via UI (return line ID auto-filled by UI after add-line success)
    const dispLineInput = retSection.getByLabel('Return line ID *');
    await expect(dispLineInput).not.toHaveValue('', { timeout: 10000 });
    await retSection.getByLabel('Disposition *').selectOption('RESTOCK');
    await retSection.getByRole('button', { name: 'Create disposition' }).click();
    await expect(page.getByText('Disposition created (PENDING). Approve to apply.')).toBeVisible({ timeout: 15000 });

    // Capture disposition ID from UI (auto-set) for approver login
    const dispIdInput = retSection.getByLabel('Disposition ID to approve');
    await expect(dispIdInput).not.toHaveValue('', { timeout: 10000 });
    const dispositionId = await dispIdInput.inputValue();

    // Negative (SoD): same user cannot approve own disposition
    await retSection.getByRole('button', { name: 'Approve disposition' }).click();
    await expect(page.getByText(/conflict|denied|cannot|SoD|forbidden|invalid|error|failed/i).first()).toBeVisible({ timeout: 15000 });
    // No side effect after denied self-approval
    const balAfterDenied = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(product.json)}&warehouseId=${idOf(wh.json)}&locationId=${idOf(loc.json)}`);
    const qDenied = rowsOf(balAfterDenied.json).find((b: any) => b.productId === idOf(product.json) && b.storageLocationId === idOf(loc.json));
    expect(Number(qDenied?.quarantinedQuantity ?? 0)).toBe(quarantinedBefore);
    expect(Number(qDenied?.availableQuantity ?? 0)).toBe(availableBefore);

    // Logout and login as distinct approver
    await page.getByRole('button', { name: /sign out|logout|déconnexion/i }).click();
    await expect(page).toHaveURL(/\/login/);
    const approver = { ...f.orgA, email: f.orgA.email2 || f.orgA.email };
    await login(page, approver, f.password);
    await page.goto('/quality');
    await expect(page.getByText('Customer returns & disposition (approved scope)')).toBeVisible({ timeout: 15000 });

    // Approve via UI as distinct approver
    const retSection2 = page.locator('.card').filter({ hasText: 'Customer returns & disposition' });
    await retSection2.getByLabel('Disposition ID to approve').fill(dispositionId);
    await retSection2.getByRole('button', { name: 'Approve disposition' }).click();
    await expect(page.getByText(/Disposition approved/)).toBeVisible({ timeout: 15000 });

    // Persisted verification (real API)
    const returnsFinal = await api(token, 'GET', '/api/v1/customer-returns');
    const retFinal = rowsOf(returnsFinal.json).find((r: any) => r.id === returnId);
    expect(retFinal?.status).toBe('POSTED'); // return remains POSTED; disposition terminal
    // Balance/side-effect verification (RESTOCK from QUARANTINED => QUARANTINE_RELEASE)
    const balAfter = await api(token, 'GET', `/api/v1/inventory/balances?productId=${idOf(product.json)}&warehouseId=${idOf(wh.json)}&locationId=${idOf(loc.json)}`);
    const qAfter = rowsOf(balAfter.json).find((b: any) => b.productId === idOf(product.json) && b.storageLocationId === idOf(loc.json));
    const quarantinedAfter = Number(qAfter?.quarantinedQuantity ?? 0);
    const onHandAfter = Number(qAfter?.onHandQuantity ?? 0);
    const availableAfter = Number(qAfter?.availableQuantity ?? 0);
    // Core invariant: quarantined released to zero (RESTOCK disposition)
    expect(quarantinedAfter).toBe(quarantinedBefore - 5);
    expect(quarantinedAfter).toBe(0);
    // On-hand unchanged by RESTOCK disposition (quarantine release, not receipt)
    expect(onHandAfter).toBe(onHandBefore);
    // Available must not decrease after RESTOCK release
    expect(availableAfter).toBeGreaterThanOrEqual(availableBefore);
    console.log('CR-DISPOSITION-BALANCE ' + JSON.stringify({quarantinedBefore,onHandBefore,availableBefore,quarantinedAfter,onHandAfter,availableAfter}));

    // Negative: second disposition attempt for same line should fail (no side effect)
    // (use API to prove no second disposition / line already disposed; UI would need line id)
    // Reuse distinct approver session already on page: try create disposition again with same line id
    const dispLineId = retFinal?.lines?.[0]?.id;
    expect(dispLineId).toBeTruthy();
    await retSection2.getByLabel('Return line ID *').fill(dispLineId);
    await retSection2.getByLabel('Disposition *').selectOption('SCRAP');
    await retSection2.getByRole('button', { name: 'Create disposition' }).click();
    await expect(page.getByText(/conflict|already|denied|invalid|error|failed|disposed/i).first()).toBeVisible({ timeout: 15000 });
  });
});
