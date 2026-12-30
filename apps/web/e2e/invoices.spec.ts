import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { login, requireFixtures } from './helpers/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

function loadFixtures() {
  return requireFixtures() as any;
}

async function uploadAndOpen(page: Page, fileName: string) {
  await page.goto('/invoices');
  await expect(page.getByRole('heading', { name: 'Supplier invoices' })).toBeVisible();
  const filePath = path.join(repoRoot, 'apps/api/test/fixtures/invoices', fileName);
  await page.getByTestId('invoice-upload-file').setInputFiles(filePath);
  await page.getByTestId('invoice-upload-submit').click();
  const notice = page.getByText(/Invoice uploaded/i).first();
  await expect(notice).toBeVisible({ timeout: 60_000 });
  // Open the exact invoice id from the upload notice (avoids clicking a stale row while the list refetches).
  const noticeText = await notice.innerText();
  const noticeId = noticeText.match(/Invoice uploaded \(([0-9a-f-]{36})\)/i)?.[1];
  const rowLink = noticeId
    ? page.getByTestId(`invoice-open-${noticeId}`)
    : page.locator('[data-testid^="invoice-open-"]').first();
  await expect(rowLink).toBeVisible();
  await rowLink.click();
  await expect(page.getByTestId('invoice-detail-status')).toBeVisible({ timeout: 60_000 });
}

test.describe('Supplier invoice OCR (real backend, local test DB)', () => {
  test('French PDF: upload, review/correct, SoD blocks uploader, second user validates', async ({ page }) => {
    const f = loadFixtures();

    await login(page, { slug: f.orgA.slug, email: f.orgA.email }, f.password);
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
    await login(page, { slug: f.orgA.slug, email: f.orgA.email2 }, f.password);
    await page.goto('/invoices');
    await page.locator('[data-testid^="invoice-open-"]').first().click();
    await expect(page.getByTestId('invoice-sod-warning')).toHaveCount(0);
    await expect(page.getByTestId('invoice-validate')).toBeEnabled();
    await page.getByTestId('invoice-validate').click();
    await expect(page.getByTestId('invoice-detail-status')).toHaveText('VALIDATED', { timeout: 30_000 });
  });

  test('Arabic scanned PNG: upload and extraction shows Arabic supplier/total', async ({ page }) => {
    const f = loadFixtures();
    await login(page, { slug: f.orgA.slug, email: f.orgA.email }, f.password);
    await uploadAndOpen(page, 'ar-scanned-invoice.png');

    await expect(page.getByTestId('invoice-field-invoiceNumber')).toHaveValue('FAC-2026-0043');
    await expect(page.getByTestId('invoice-field-total')).toHaveValue(/^240(\.0+)?$/);
    await expect(page.getByTestId('invoice-field-currencyCode')).toHaveValue('EUR');
    // Arabic supplier name should be extracted (exact value depends on OCR; assert non-empty and contains Arabic).
    const supplier = await page.getByTestId('invoice-field-supplierName').inputValue();
    expect(supplier).toMatch(/[\u0600-\u06FF]/);
    expect(supplier).toContain('النور');
  });
});
