import { expect, test } from '@playwright/test';

test('document discourages automatic translation without relaxing stylesheet CSP', async ({ page }) => {
  const response = await page.goto('/');
  expect(response).not.toBeNull();
  expect(response?.ok()).toBe(true);

  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.locator('html')).toHaveAttribute('translate', 'no');
  await expect(page.locator('meta[name="google"]')).toHaveAttribute('content', 'notranslate');

  const policy = response?.headers()['content-security-policy'] ?? '';
  const directives = policy.split(';').map((directive) => directive.trim());
  expect(directives.filter((directive) => directive.startsWith('style-src '))).toEqual([
    "style-src 'self' 'unsafe-inline'",
  ]);
  expect(directives.some((directive) => directive.startsWith('style-src-elem '))).toBe(false);
});
