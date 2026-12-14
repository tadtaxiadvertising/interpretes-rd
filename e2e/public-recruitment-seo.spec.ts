import { expect, test } from '@playwright/test';

const origin = 'https://interpretes.rd.ibusiness.com.do';

test('public recruitment metadata and canonical URLs', async ({ page }) => {
  for (const path of ['/', '/postular']) {
    await page.goto(path);
    await expect(page).toHaveTitle(/intérprete remoto/i);
    // Next may serialize the root URL without the trailing slash.
    // Match the exact HTTPS origin and path; permit only that root equivalence.
    const expectedUrl = path === '/'
      ? /^https:\/\/interpretes\.rd\.ibusiness\.com\.do\/?$/
      : origin + path;
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', expectedUrl);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /(^|,\s*)index(,|$)/);
    await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute('content', 'es_DO');
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', expectedUrl);
  }

  for (const path of ['/login', '/register', '/forgot-password']) {
    await page.goto(path);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  }
});

test('sitemap exposes only public landing routes and robots references it', async ({ request }) => {
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.ok()).toBe(true);
  const xml = await sitemap.text();
  expect(Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/g), match => match[1])).toEqual([
    origin + '/', origin + '/postular',
  ]);
  const robots = await request.get('/robots.txt');
  expect(robots.ok()).toBe(true);
  const rules = await robots.text();
  expect(rules).toContain('Disallow: /api/');
  expect(rules).toContain('Sitemap: ' + origin + '/sitemap.xml');
});
