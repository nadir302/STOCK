import { test, expect } from '@playwright/test';

/**
 * Smoke E2E.
 * Frontend-only tests run against Vite dev server.
 * Backend-dependent tests require E2E_BACKEND=1 and a running approved local backend.
 * DB-touching setup (if ever needed): verify TEST_* DB name is exactly stockflow_test before ANY command.
 */

test('login page renders', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByLabel('Organization slug')).toBeVisible();
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByLabel('Password')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('protected route redirects to login', async ({ page }) => {
  await page.goto('/products');
  await expect(page).toHaveURL(/\/login/);
});

test('invalid login shows error (requires backend)', async ({ page }) => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  await page.goto('/login');
  await page.getByLabel('Organization slug').fill('demo');
  await page.getByLabel('Email').fill('nope@example.com');
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
});

test('theme attribute present on login page', async ({ page }) => {
  await page.goto('/login');
  const before = await page.locator('html').getAttribute('data-theme');
  expect(['light', 'dark']).toContain(before);
});

test('login page renders on mobile viewport', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await context.close();
});
