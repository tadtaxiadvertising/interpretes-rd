import { expect, test } from '@playwright/test';

// Capture only anonymous, unfilled pages from the isolated local test server.
// These are review artifacts, not screenshot baselines or a visual approval.
for (const width of [320, 390, 768, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`public visual evidence: ${width}px ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width >= 768 ? 900 : 844 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript((value) => {
        localStorage.setItem('interpretes-rd-theme', value);
      }, theme);

      for (const [path, name] of [['/', 'home'], ['/postular', 'application']] as const) {
        const response = await page.goto(path, { waitUntil: 'load' });
        expect(response?.ok()).toBe(true);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        if (path === '/postular') {
          const form = page.getByRole('region', { name: 'Formulario de postulación' });
          await expect(form.getByRole('textbox', { name: 'Nombre completo' })).toHaveValue('');
          await expect(form.getByRole('textbox', { name: 'Correo electrónico' })).toHaveValue('');
        }
        await page.evaluate(() => document.fonts.ready);
        const screenshot = testInfo.outputPath(`public-visual-${name}-${width}-${theme}.png`);
        await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled', caret: 'hide' });
        await testInfo.attach(`public-visual-${name}-${width}-${theme}`, { path: screenshot, contentType: 'image/png' });
        await expect.poll(() => page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        )).toBeLessThanOrEqual(1);
      }
    });
  }
}
