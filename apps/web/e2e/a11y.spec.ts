import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('login page has no critical axe violations', async ({ page }) => {
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .disableRules(['color-contrast']) // checked separately / theme tokens
    .analyze();
  const serious = results.violations.filter(v => ['critical', 'serious'].includes(v.impact || ''));
  expect(serious, JSON.stringify(serious.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })), null, 2)).toEqual([]);
});
