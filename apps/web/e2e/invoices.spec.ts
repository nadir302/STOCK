import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Fixtures = {
  db: string;
  password: string;
  orgA: { slug: string; email: string; email2: string };
};

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

function loadFixtures(): Fixtures {
  const p = path.resolve(here, '.auth/fixtures.json');
  if (!fs.existsSync(p)) {
    throw new Error('Missing apps/web/e2e/.auth/fixtures.json. Run with E2E_BACKEND=1 (global-setup seeds fixtures) or run seed-e2e-fixtures.mjs.');
  }
  const f = JSON.parse(fs.readFileSync(p, 'utf-8')) as Fixtures;
  if (f.db !== 'stockflow_test') throw new Error('E2E fixtures must target stockflow_test');
  return f;
}

async function login(page: Page, orgSlug: string, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Organization slug').fill(orgSlug);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0);
}

async function uploadAndOpen(page: Page, fileName: string) {
  await page.goto('/invoices');
  await expect(page.getByRole('heading', { name: 'Supplier invoices' })).toBeVisible();
  const filePath = path.join(repoRoot, 'apps/api/test/fixtures/invoices', fileName);
  await page.getByTestId('invoice-upload-file').setInputFiles(filePath);
  await page.getByTestId('invoice-upload-submit').click();
  await expect(page.getByText(/Invoice uploaded/i)).toBeVisible({ timeout: 60_000 });
  // Open the first row (most recent).
  const firstLink = page.locator('[data-testid^="invoice-open-"]').first();
  await expect(firstLink).toBeVisible();
  await firstLink.click();
  await expect(page.getByTestId('invoice-detail-status')).toBeVisible({ timeout: 60_000 });
}

test.describe('Supplier invoice OCR (real backend, local test DB)', () => {
  test('French PDF: upload, review/correct, SoD blocks uploader, second user validates', async ({ page }) => {
    const f = loadFixtures();

    await login(page, f.orgA.slug, f.orgA.email, f.password);
    await uploadAndOpen(page, 'fr-digital-invoice.pdf');

    // Extraction/review screen shows key extracted values.
    await expect(page.getByTestId('invoice-field-invoiceNumber')).toHaveValue('FAC-2026-0042');
    await expect(page.getByTestId('invoice-field-total')).toHaveValue(/^480(.0+)?$/);
    await expect(page.getByTestId('invoice-field-currencyCode')).toHaveValue('EUR');

    // Human correction.
    await page.getByTestId('invoice-field-poReference').fill('PO-E2E-001');
    await page.getByTestId('invoice-save').click();
    await expect(page.getByText(/Corrections saved/i)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('invoice-field-poReference')).toHaveValue('PO-E2E-001');

    // Uploader cannot validate (SoD).
    await expect(page.getByTestId('invoice-sod-warning')).toBeVisible();
    await expect(page.getByTestId('invoice-validate')).toBeDisabled();

    // Second admin in same org validates.
    await page.getByRole('button', { name: /Déconnexion|Logout|Sign out/i }).click().catch(() => {});
    await page.goto('/login');
    await login(page, f.orgA.slug, f.orgA.email2, f.password);
    await page.goto('/invoices');
    await page.locator('[data-testid^="invoice-open-"]').first().click();
    await expect(page.getByTestId('invoice-sod-warning')).toHaveCount(0);
    await expect(page.getByTestId('invoice-validate')).toBeEnabled();
    await page.getByTestId('invoice-validate').click();
    await expect(page.getByTestId('invoice-detail-status')).toHaveText('VALIDATED', { timeout: 30_000 });
  });

  test('Arabic scanned PNG: upload and extraction shows Arabic supplier/total', async ({ page }) => {
    const f = loadFixtures();
    await login(page, f.orgA.slug, f.orgA.email, f.password);
    await uploadAndOpen(page, 'ar-scanned-invoice.png');

    await expect(page.getByTestId('invoice-field-invoiceNumber')).toHaveValue('FAC-2026-0043');
    await expect(page.getByTestId('invoice-field-total')).toHaveValue('240.00');
    await expect(page.getByTestId('invoice-field-currencyCode')).toHaveValue('EUR');
    // Arabic supplier name should be extracted (exact value depends on OCR; assert non-empty and contains Arabic).
    const supplier = await page.getByTestId('invoice-field-supplierName').inputValue();
    expect(supplier).toMatch(/[\u0600-\u06FF]/);
    expect(supplier).toContain('النور');
  });
});
