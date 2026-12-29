import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type DemoFixtures = {
  db: string;
  orgSlug: string;
  email: string;
  password: string;
  productSku: string;
  warehouseCode: string;
  productId: string;
  warehouseId: string;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(here, '../../api');

function addDaysUtc(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function loadDemoFixtures(): DemoFixtures {
  const p = path.resolve(here, '.auth/demo-forecast.json');
  if (!fs.existsSync(p)) {
    throw new Error('Missing apps/web/e2e/.auth/demo-forecast.json. Run: node apps/api/scripts/seed-forecast-demo.mjs');
  }
  const f = JSON.parse(fs.readFileSync(p, 'utf-8')) as DemoFixtures;
  if (f.db !== 'stockflow_test') throw new Error('Demo fixtures must target stockflow_test');
  return f;
}

async function loginDemoOrg(page: Page, f: DemoFixtures) {
  await page.goto('/login');
  await page.getByLabel('Organization slug').fill(f.orgSlug);
  await page.getByLabel('Email').fill(f.email);
  await page.getByLabel('Password').fill(f.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Must authenticate; a redirect back/stay on /login fails the test.
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0);
}

test.describe('AI Assistant and Intelligence Center (real local app, demo org)', () => {
  test('logs in as demo org and shows real forecast values on /ai', async ({ page }) => {
    const f = loadDemoFixtures();
    await loginDemoOrg(page, f);

    await page.goto('/ai');
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /ai intelligence center/i })).toBeVisible();
    await expect(page.getByText(/advisory only/i).first()).toBeVisible();

    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/forecasts/preview') && r.request().method() === 'GET'),
      page.getByRole('button', { name: /forecast preview/i }).click(),
    ]);
    expect(resp.status()).toBe(200);
    const body = await resp.json();
    expect(body.meta?.label).toBe('PREVIEW - UNAPPROVED');
    const item = (body.items || []).find((i: any) => i.sku === f.productSku);
    expect(item, `forecast item for ${f.productSku}`).toBeTruthy();
    expect(item.label).toContain('PREVIEW - UNAPPROVED');
    expect(item.availableStock).toBe(12);
    expect(item.safetyStock).toBe(10);
    expect(item.leadTimeDays).toBe(7);
    expect(item.reviewPeriodDays).toBe(7);
    expect(item.horizonDays).toBe(14);
    expect(item.selectedMethod).toBe('MA7');
    expect(item.suggestedQty).toBeCloseTo(73.999994, 5);

    // Seed demand ends yesterday (relative to today), so history is fresh and the
    // computed stock-out date must be in the future (never a fixed date).
    const todayUtc = new Date().toISOString().slice(0, 10);
    const yesterdayUtc = addDaysUtc(todayUtc, -1);
    expect(item.historyEndDate).toBe(yesterdayUtc);
    expect(item.lastObservedDemandDate).toBe(yesterdayUtc);
    expect(item.staleHistory).toBe(false);
    expect((item.warnings || []).some((w: string) => /STALE DATA/.test(w))).toBe(false);
    expect(typeof item.expectedStockoutDate).toBe('string');
    expect(item.expectedStockoutDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(item.expectedStockoutDate > todayUtc).toBe(true);
    expect(item.expectedStockoutDate).toBe(addDaysUtc(todayUtc, 2));

    // Real UI values rendered from the database/calculation (not placeholders).
    await expect(page.getByText(/PREVIEW - UNAPPROVED/).first()).toBeVisible();
    await expect(page.getByTestId(`forecast-stock-${f.productSku}`)).toHaveText('12');
    await expect(page.getByTestId(`forecast-incoming-${f.productSku}`)).toHaveText('0');
    await expect(page.getByTestId(`forecast-stockout-${f.productSku}`)).toHaveText(item.expectedStockoutDate);
    await expect(page.getByTestId(`forecast-suggested-${f.productSku}`)).toHaveText('74');
    await expect(page.getByRole('link', { name: f.productSku })).toBeVisible();
  });

  test('logs in as demo org and gets a real Ollama answer on /assistant matching DB figures', async ({ page }) => {
    test.setTimeout(120_000);
    const f = loadDemoFixtures();
    await loginDemoOrg(page, f);

    await page.goto('/assistant');
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /local ai assistant/i })).toBeVisible();
    await expect(page.getByText(/read-only assistant/i).first()).toBeVisible();

    await page.getByLabel('Message').fill('Which products are at stock risk?');
    const [resp] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/v1/assistant/chat') && r.request().method() === 'POST',
        { timeout: 90_000 },
      ),
      page.getByRole('button', { name: /^Send$/ }).click(),
    ]);
    expect([200, 201]).toContain(resp.status());
    const body = await resp.json();
    expect(body.toolCalls?.some((t: any) => t.name === 'stock_risk_summary' && t.ok)).toBe(true);
    expect(body.status).toBe('OK');
    expect(body.llm?.used).toBe(true);
    expect(body.llm?.model || body.model).toBe('qwen2.5:1.5b');
    expect(typeof body.answer).toBe('string');
    expect(body.answer.trim().length).toBeGreaterThan(10);

    // Query the actual test database (read-only helper, stockflow_test-guarded)
    // and verify the assistant answer only uses real DB figures.
    const db = JSON.parse(execFileSync(process.execPath, ['scripts/demo-db-figures.mjs'], {
      cwd: apiRoot,
      encoding: 'utf8',
    }).trim());
    expect(db.db).toBe('stockflow_test');
    expect(db.sku).toBe(f.productSku);
    expect(db.available).toBe(12);
    expect(db.minStockLevel).toBe(10);
    expect(db.maxStockLevel).toBe(50);
    const todayUtc = new Date().toISOString().slice(0, 10);
    const yesterdayUtc = addDaysUtc(todayUtc, -1);
    expect(db.latestDemandDate).toBe(yesterdayUtc);
    expect(db.yesterdayDemandLines).toBeGreaterThan(0);
    expect(db.yesterdayDemandQty).toBeGreaterThan(0);

    const answerForNumbers = body.answer
      .replace(/SKU-[A-Z0-9._-]+/gi, ' ')
      .replace(/\bD-\d+\b/gi, ' ')
      .replace(/StockFlow\s*360/gi, ' ');
    const answerFigures = (answerForNumbers.match(/\b\d+(?:\.\d+)?\b/g) || [])
      .map(Number)
      .filter((n: number) => Number.isFinite(n) && n >= 10);
    const allowedDbFigures = [db.available, db.onHand, db.minStockLevel, db.maxStockLevel]
      .filter((n: number | null): n is number => typeof n === 'number' && Number.isFinite(n));
    expect(answerFigures.length, `assistant answer should contain DB figures: ${body.answer}`).toBeGreaterThan(0);
    const unknownFigures = answerFigures.filter(
      (n: number) => !allowedDbFigures.some((a: number) => Math.abs(a - n) < 1e-6),
    );
    expect(unknownFigures, `assistant figures must match DB ${JSON.stringify(allowedDbFigures)}; answer: ${body.answer}`).toEqual([]);
    expect(
      answerFigures.some((n: number) => Math.abs(n - db.available) < 1e-6),
      `assistant answer should include DB available stock ${db.available}; answer: ${body.answer}`,
    ).toBe(true);

    // The real Ollama answer and its metadata are rendered in the UI.
    await expect(page.getByText(/Assistant \(advisory\)/)).toBeVisible();
    await expect(page.getByText(/Status: OK/).first()).toBeVisible();
    await expect(page.getByText(/model: qwen2\.5:1\.5b/).first()).toBeVisible();
    const snippet = body.answer.replace(/\s+/g, ' ').trim().slice(0, 30);
    await expect(page.getByText(snippet, { exact: false }).first()).toBeVisible();
  });
});
