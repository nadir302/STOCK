import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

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

async function selectOrInject(sel: ReturnType<Page['locator']>, value: string) {
  try {
    await sel.selectOption(value, { timeout: 5000 });
  } catch {
    await sel.evaluate((el: HTMLSelectElement, v: string) => {
      if (![...el.options].some(o => o.value === v)) { const o = document.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o); }
      el.value = v; el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  }
}

function insertValidProductCost(orgId: string, productId: string, qty: string) {
  // DB-touching test setup ONLY. Verifies stockflow_test before any DB work. Prints DB name only.
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const apiRoot = path.join(repoRoot, 'apps/api');
  const script = [
    "import fs from 'node:fs';",
    "import pg from 'pg';",
        "const env = fs.readFileSync('../../.env','utf8');",,
    "const line = env.split(/\\r?\\n/).find(l=>l.startsWith('TEST_MIGRATION_DATABASE_URL='));",
    "if(!line) throw new Error('NO_TEST_MIGRATION_DATABASE_URL');",
    "const url = line.slice('TEST_MIGRATION_DATABASE_URL='.length).trim();",
    "const dbName = new URL(url).pathname.replace(/^\\//,'');",
    "console.log('TEST_DBNAME=' + dbName);",
    "if(dbName !== 'stockflow_test') throw new Error('ABORT_NOT_TEST_DB');",
    "const pool = new pg.Pool({ connectionString: url });",
    "try {",
    "  await pool.query(`INSERT INTO \"ProductCost\" (\"organizationId\",\"productId\",\"averageCost\",\"lastReceiptCost\",\"totalQty\",\"totalValue\") VALUES ($1,$2,10,10,$3::numeric,($3::numeric * 10)) ON CONFLICT (\"organizationId\",\"productId\") DO UPDATE SET \"totalQty\" = EXCLUDED.\"totalQty\", \"totalValue\" = EXCLUDED.\"totalValue\", \"averageCost\" = EXCLUDED.\"averageCost\", \"lastReceiptCost\" = EXCLUDED.\"lastReceiptCost\", \"updatedAt\" = CURRENT_TIMESTAMP`, [process.env.ORG_ID, process.env.PRODUCT_ID, process.env.QTY]);",
    "} finally { await pool.end(); }",
  ].join('\n');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: apiRoot,
    env: { ...process.env, ORG_ID: orgId, PRODUCT_ID: productId, QTY: qty },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!out.includes('TEST_DBNAME=stockflow_test')) throw new Error('DB safety check failed: ' + out);
  return out.trim();
}

test.describe('Manufacturing real workflow', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('production order post consumes materials with ProductCost; missing cost blocks with zero side effects', async ({ page }) => {
    const f = fixtures!;
    const stamp = Date.now();
    const token = await apiLogin('http://localhost:3000', f.orgA, f.password);

    // Prereqs (real API)
    const unit = await api(token, 'POST', '/api/v1/units', { code: 'UM' + stamp, name: 'Unit M ' + stamp }, 'u-' + stamp);
    expect([200,201]).toContain(unit.status);
    const finished = await api(token, 'POST', '/api/v1/products', { sku: 'FG' + stamp, name: 'Finished ' + stamp, baseUnitId: idOf(unit.json) }, 'pf-' + stamp);
    const comp = await api(token, 'POST', '/api/v1/products', { sku: 'RM' + stamp, name: 'Raw ' + stamp, baseUnitId: idOf(unit.json) }, 'pc-' + stamp);
    expect([200,201]).toContain(finished.status);
    expect([200,201]).toContain(comp.status);
    const wh = await api(token, 'POST', '/api/v1/warehouses', { siteId: f.orgA.siteId, code: 'WM' + stamp, name: 'WH Mfg ' + stamp }, 'w-' + stamp);
    const zone = await api(token, 'POST', '/api/v1/warehouse-zones', { warehouseId: idOf(wh.json), code: 'ZM' + stamp, name: 'Zone M ' + stamp }, 'z-' + stamp);
    const loc = await api(token, 'POST', '/api/v1/locations', { warehouseId: idOf(wh.json), warehouseZoneId: idOf(zone.json), code: 'LM' + stamp, name: 'Loc M ' + stamp }, 'l-' + stamp);
    expect([200,201]).toContain(wh.status); expect([200,201]).toContain(zone.status); expect([200,201]).toContain(loc.status);

    // Seed component stock (no ProductCost row created by API) - natural "missing cost" state
    const mv = await api(token, 'POST', '/api/v1/inventory/movements/post', { movementType: 'RECEIPT', quantity: '10', productId: idOf(comp.json), destinationWarehouseId: idOf(wh.json), destinationLocationId: idOf(loc.json) }, 'mv-' + stamp);
    expect([200,201]).toContain(mv.status);

    const bal = async (productId: string) => {
      const r = await api(token, 'GET', `/api/v1/inventory/balances?productId=${productId}&warehouseId=${idOf(wh.json)}&locationId=${idOf(loc.json)}`);
      const row = rowsOf(r.json).find((b: any) => b.productId === productId && b.storageLocationId === idOf(loc.json));
      return { onHand: Number(row?.onHandQuantity ?? 0), available: Number(row?.availableQuantity ?? 0), reserved: Number(row?.reservedQuantity ?? 0) };
    };
    const compBefore = await bal(idOf(comp.json));
    const finBefore = await bal(idOf(finished.json));
    expect(compBefore.onHand).toBe(10);
    expect(finBefore.onHand).toBe(0);

    await login(page, f.orgA, f.password);
    await page.goto('/manufacturing');
    await expect(page.getByRole('heading', { name: 'Manufacturing' })).toBeVisible({ timeout: 15000 });

    // Create BOM (UI)
    const bomNo = 'BOM-' + stamp;
    await page.getByLabel('BOM number *').fill(bomNo);
    await selectOrInject(page.getByLabel('Finished product *'), idOf(finished.json));
    await page.getByLabel('Output quantity *').fill('1');
    await page.getByRole('button', { name: 'Create BOM' }).click();
    await expect(page.getByText(/BOM created \(DRAFT\)\./)).toBeVisible({ timeout: 15000 });

    // Add BOM line (UI)
    const boms = await api(token, 'GET', '/api/v1/manufacturing/boms');
    const bom = rowsOf(boms.json).find((b: any) => b.bomNumber === bomNo);
    expect(bom?.id).toBeTruthy();

    await page.goto('/manufacturing');
    await expect(page.getByRole('heading', { name: 'Manufacturing' })).toBeVisible({ timeout: 15000 });
    const bomCard = page.locator('.card').filter({ hasText: 'Add BOM line' });
    await selectOrInject(bomCard.getByLabel('BOM *'), bom.id);
    await selectOrInject(bomCard.getByLabel('Component product *'), idOf(comp.json));
    await bomCard.getByLabel('Quantity *').fill('2');
    await bomCard.getByRole('button', { name: 'Add line' }).click();
    await expect(page.getByText('BOM line added.')).toBeVisible({ timeout: 15000 });

    // Activate BOM (UI)
    const actionsCard = page.locator('.card').filter({ hasText: 'BOM actions' });
    await selectOrInject(actionsCard.getByLabel('BOM *'), bom.id);
    await actionsCard.getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByText('Activate BOM succeeded.')).toBeVisible({ timeout: 15000 });

    // Create production order (UI)
    await page.getByRole('button', { name: 'Production Orders' }).click();
    await expect(page.getByText('Create production order')).toBeVisible({ timeout: 15000 });
    const moNo = 'MO-' + stamp;
    const moCard = page.locator('.card').filter({ hasText: 'Create production order' });
    await moCard.getByLabel('Order number *').fill(moNo);
    await selectOrInject(moCard.getByLabel('BOM *'), bom.id);
    await selectOrInject(moCard.getByLabel('Destination warehouse *'), idOf(wh.json));
    await selectOrInject(moCard.getByLabel('Destination location *'), idOf(loc.json));
    await moCard.getByRole('button', { name: 'Create order' }).click();
    await expect(page.getByText('Production order created.')).toBeVisible({ timeout: 15000 });

    const orders = await api(token, 'GET', '/api/v1/manufacturing/orders');
    const mo = rowsOf(orders.json).find((o: any) => o.orderNumber === moNo);
    expect(mo?.id).toBeTruthy();

    // Record component (UI)
    await page.goto('/manufacturing');
    await expect(page.getByRole('heading', { name: 'Manufacturing' })).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Production Orders' }).click();
    await expect(page.getByText('Create production order')).toBeVisible({ timeout: 15000 });
    const compCard = page.locator('.card').filter({ hasText: 'Record component consumption' });
    await selectOrInject(compCard.getByLabel('Production order *'), mo.id);
    await selectOrInject(compCard.getByLabel('Component product *'), idOf(comp.json));
    await compCard.getByLabel('Quantity *').fill('2');
    await selectOrInject(compCard.getByLabel('Source warehouse *'), idOf(wh.json));
    await selectOrInject(compCard.getByLabel('Source location *'), idOf(loc.json));
    await compCard.getByRole('button', { name: 'Record component' }).click();
    await expect(page.getByText('Production component recorded.')).toBeVisible({ timeout: 15000 });

    // NEGATIVE: missing ProductCost -> post blocked, zero side effects
    await page.getByRole('button', { name: 'Post / Reverse' }).click();
    await expect(page.getByText('Post or reverse a production order')).toBeVisible({ timeout: 15000 });
    const postCard = page.locator('.card').filter({ hasText: 'Post or reverse a production order' });
    await selectOrInject(postCard.getByLabel('Production order *'), mo.id);
    await postCard.getByRole('button', { name: 'Post order', exact: true }).click();
    await expect(page.getByText(/cost basis|conflict|blocked/i).first()).toBeVisible({ timeout: 15000 });

    // Zero side effects (missing cost)
    const compAfterBlocked = await bal(idOf(comp.json));
    const finAfterBlocked = await bal(idOf(finished.json));
    expect(compAfterBlocked.onHand).toBe(compBefore.onHand);
    expect(finAfterBlocked.onHand).toBe(finBefore.onHand);
    const ordersAfterBlocked = await api(token, 'GET', '/api/v1/manufacturing/orders');
    const moBlocked = rowsOf(ordersAfterBlocked.json).find((o: any) => o.id === mo.id);
    expect(moBlocked?.status).not.toBe('POSTED');

    // Authorized test setup: insert valid ProductCost in stockflow_test only (DB name verified inside script)
    const dbOut = insertValidProductCost(f.orgA.organizationId, idOf(comp.json), '10');
    expect(dbOut).toContain('TEST_DBNAME=stockflow_test');

    // POSITIVE: post succeeds after valid ProductCost exists
    await postCard.getByRole('button', { name: 'Post order', exact: true }).click();
    await expect(page.getByText('Post production order succeeded.')).toBeVisible({ timeout: 15000 });

    const ordersAfter = await api(token, 'GET', '/api/v1/manufacturing/orders');
    const moPosted = rowsOf(ordersAfter.json).find((o: any) => o.id === mo.id);
    expect(moPosted?.status).toBe('POSTED');

    const compAfter = await bal(idOf(comp.json));
    const finAfter = await bal(idOf(finished.json));
    expect(compAfter.onHand).toBe(compBefore.onHand - 2);
    expect(finAfter.onHand).toBe(finBefore.onHand + 1);

    // Negative: duplicate post / invalid transition
    await postCard.getByRole('button', { name: 'Post order', exact: true }).click();
    await expect(page.getByText(/conflict|invalid|already|error|denied|failed/i).first()).toBeVisible({ timeout: 15000 });
    const compAfterDup = await bal(idOf(comp.json));
    const finAfterDup = await bal(idOf(finished.json));
    expect(compAfterDup.onHand).toBe(compAfter.onHand);
    expect(finAfterDup.onHand).toBe(finAfter.onHand);
  });
});
