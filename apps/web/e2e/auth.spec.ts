import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { login as loginWithSession } from './helpers/auth.js';

type Fixtures = {
  db: string;
  password: string;
  orgA: { slug: string; email: string; organizationId: string; siteId?: string };
  orgB: { slug: string; email: string; organizationId: string; siteId?: string };
};

function loadFixtures(): Fixtures | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const p = path.resolve(here, '.auth/fixtures.json');
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf-8')) as Fixtures;
}

async function login(page: Page, org: { slug: string; email: string }, password: string) {
  await page.goto('/login');
  await page.getByLabel('Organization slug').fill(org.slug);
  await page.getByLabel('Email').fill(org.email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.describe('authenticated backend E2E', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures file apps/web/e2e/.auth/fixtures.json');

  test('org A can login and reach dashboard, then logout', async ({ page }) => {
    const f = fixtures!;
    await login(page, f.orgA, f.password);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 });
    await page.reload();
    await expect(page).not.toHaveURL(/\/login/);
    await page.getByRole('button', { name: /sign out|logout|déconnexion/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto('/products');
    await expect(page).toHaveURL(/\/login/);
  });

  test('org B can login (isolated tenant)', async ({ page }) => {
    const f = fixtures!;
    await login(page, f.orgB, f.password);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 });
  });

  test('invalid password shows error and does not authenticate', async ({ page }) => {
    const f = fixtures!;
    await page.goto('/login');
    await page.getByLabel('Organization slug').fill(f.orgA.slug);
    await page.getByLabel('Email').fill(f.orgA.email);
    await page.getByLabel('Password').fill('WrongPassword!123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('protected route redirects when unauthenticated', async ({ page }) => {
    await page.goto('/inventory');
    await expect(page).toHaveURL(/\/login/);
  });

  test('authenticated dashboard has no critical/serious axe violations', async ({ page }) => {
    const f = fixtures!;
    await loginWithSession(page, f.orgA, f.password);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 });
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const bad = results.violations.filter(v => ['critical', 'serious'].includes(v.impact || ''));
    expect(bad, JSON.stringify(bad.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })), null, 2)).toEqual([]);
  });

  test('authenticated key routes load and have no critical/serious axe violations', async ({ page }) => {
    const f = fixtures!;
    await loginWithSession(page, f.orgA, f.password);
    await expect(page.getByRole('button', { name: /sign out|logout|déconnexion/i })).toBeVisible({ timeout: 15000 });
    const routes = ['/products', '/inventory', '/reports', '/admin/users'];
    for (const route of routes) {
      await page.goto(route);
      await expect(page).not.toHaveURL(/\/login/);
      await expect(page.locator('main')).toBeVisible();
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const bad = results.violations.filter(v => ['critical', 'serious'].includes(v.impact || ''));
      expect(bad, `${route}: ${JSON.stringify(bad.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })), null, 2)}`).toEqual([]);
    }
  });
});
