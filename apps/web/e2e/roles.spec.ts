import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { apiLoginToken, login, loadFixtures } from './helpers/auth.js';

const API_BASE = process.env.E2E_API_URL?.replace(/\/api\/v1\/health$/, '') || 'http://localhost:3000';

async function api(token: string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (method !== 'GET') headers['Idempotency-Key'] = 'e2e-roles-' + randomUUID();
  const r = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: r.status, json };
}

test.describe('role management E2E (real backend)', () => {
  test.skip(!process.env.E2E_BACKEND, 'Requires running approved local backend (E2E_BACKEND=1).');
  const fixtures = loadFixtures();
  test.skip(!fixtures, 'Missing gitignored fixtures');

  test('create role with code, grant permission, assign to user, verify user access', async ({ page }) => {
    const f = fixtures!;
    const adminToken = await apiLoginToken(API_BASE, f.orgA, f.password);
    const stamp = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    const code = 'E2E_PROD_READ_' + stamp.toUpperCase();
    const name = 'E2E Product Reader ' + stamp;
    const email = `e2e-role-${stamp}@example.test`;
    const password = 'E2e!Role' + stamp + 'aA1';

    // Create a target user with no roles through the real invite/accept flow.
    const invite = await api(adminToken, 'POST', '/api/v1/admin/users/invite', { email, displayName: 'E2E Role User' });
    expect(invite.status, JSON.stringify(invite.json)).toBe(201);
    expect(invite.json?.token).toBeTruthy();
    const accept = await api(null, 'POST', '/api/v1/admin/invitations/accept', {
      organizationSlug: f.orgA.slug,
      token: invite.json.token,
      password,
    });
    expect(accept.status, JSON.stringify(accept.json)).toBe(201);
    const userId = accept.json?.id as string;
    expect(userId).toBeTruthy();

    // Admin creates a role through the UI, including the required role code.
    await login(page, f.orgA, f.password);
    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: /Users & Access/i })).toBeVisible();
    await page.getByRole('button', { name: 'Roles', exact: true }).click();
    await page.getByLabel('Role code *').fill(code);
    await page.getByLabel('Role name *').fill(name);
    await page.getByRole('button', { name: 'Create role', exact: true }).click();
    await expect(page.getByText('Role created.')).toBeVisible();
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();

    // Resolve the created role id through the API (also verifies the code was persisted).
    const rolesRes = await api(adminToken, 'GET', '/api/v1/admin/roles');
    expect(rolesRes.status).toBe(200);
    const role = (rolesRes.json as any[]).find((r) => r.code === code);
    expect(role, `role ${code} should exist`).toBeTruthy();
    expect(role.name).toBe(name);
    const roleId = role.id as string;

    // Grant products.read to the new role through the UI.
    await page.getByLabel('Role (permission action) *').selectOption(roleId);
    await page.getByLabel('Permission code').fill('products.read');
    await page.getByRole('button', { name: 'Grant', exact: true }).click();
    await expect(page.getByText('Permission granted.')).toBeVisible();

    // Assign the role to the target user through the UI.
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await page.getByLabel('User *').selectOption(userId);
    await page.getByLabel('Role *').selectOption(roleId);
    await page.getByRole('button', { name: 'Assign role', exact: true }).click();
    await expect(page.getByText('Role assigned.')).toBeVisible();

    // The target user signs in and should have products.read only.
    await login(page, { slug: f.orgA.slug, email }, password);
    const userToken = await page.evaluate(() => localStorage.getItem('stockflow_access_token'));
    expect(userToken).toBeTruthy();

    const me = await api(userToken, 'GET', '/api/v1/auth/me');
    expect(me.status).toBe(200);
    const perms: string[] = me.json?.user?.permissions ?? [];
    expect(perms).toContain('products.read');
    expect(perms).not.toContain('users.read');
    expect(perms).not.toContain('roles.read');

    const products = await api(userToken, 'GET', '/api/v1/products');
    expect(products.status).toBe(200);
    const adminUsers = await api(userToken, 'GET', '/api/v1/admin/users');
    expect(adminUsers.status).toBe(403);

    await page.goto('/products');
    await expect(page.getByRole('heading', { name: 'Products & Catalog' })).toBeVisible();
    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
  });
});
