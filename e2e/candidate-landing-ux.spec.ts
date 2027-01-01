import { expect, test, type Page } from '@playwright/test';

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(async () => {
    const result = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const overflow = document.documentElement.scrollWidth - width;
      const offenders = Array.from(document.querySelectorAll('body *'))
        .filter(el => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.right > width + 1;
        })
        .slice(0, 12)
        .map(el => ({ tag: el.tagName, id: el.id, className: el.getAttribute('class'), right: Math.round(el.getBoundingClientRect().right) }));
      return { overflow, offenders };
    });
    return result.overflow > 1 ? result : { overflow: result.overflow, offenders: [] };
  }).toEqual({ overflow: expect.any(Number), offenders: [] });
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  )).toBeLessThanOrEqual(1);
}

test.describe('Public candidate landing (read-only)', () => {
  test('desktop: historical figures, FAQ and application navigation', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Tu inglés puede abrirte');
    const highlights = page.getByRole('region', { name: 'Trayectoria y pagos' });
    await expect(highlights.getByText('+6,000', { exact: true })).toBeVisible();
    await expect(highlights.getByText('+2,500', { exact: true })).toBeVisible();
    await expect(highlights.getByText('Mensuales', { exact: true })).toBeVisible();
    await expect(highlights.getByText(/Cifras históricas informadas/)).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.getByRole('link', { name: 'Preguntas', exact: true }).click();
    await expect(page).toHaveURL(/#preguntas$/);
    await page.getByText('¿Qué necesito para postularme?', { exact: true }).click();
    await expect(page.getByText(/Tus datos de contacto, provincia, nivel de inglés/)).toBeVisible();

    await page.getByRole('link', { name: 'Comenzar mi postulación', exact: true }).click();
    await expect(page).toHaveURL(/\/postular$/);
    await expect(page.getByRole('region', { name: 'Formulario de postulación' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Nombre completo' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ya tengo una cuenta' })).toHaveAttribute('href', '/login');
    await expectNoHorizontalOverflow(page);
  });

  test('mobile: requirements, direct form access and both appearances', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expectNoHorizontalOverflow(page);
    await page.getByRole('link', { name: 'Comenzar mi postulación', exact: true }).click();
    await expect(page).toHaveURL(/\/postular$/);

    await page.getByText('¿Qué necesito para postularme?', { exact: true }).click();
    await expect(page.getByText('Enlace HTTPS a tu certificado EFSET.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Ir a mi postulación' }).click();
    await expect(page).toHaveURL(/#formulario$/);
    const form = page.getByRole('region', { name: 'Formulario de postulación' });
    await expect(form.getByRole('textbox', { name: 'Nombre completo' })).toBeVisible();
    await expect(form.getByRole('button', { name: 'Enviar Postulación' })).toBeEnabled();

    for (const theme of ['claro', 'oscuro'] as const) {
      await page.getByRole('button', { name: 'Modo ' + theme }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'claro' ? 'light' : 'dark');
      await expectNoHorizontalOverflow(page);
      await expect(form.getByRole('textbox', { name: 'Nombre completo' })).toBeVisible();
      const background = await form.getByRole('textbox', { name: 'Nombre completo' })
        .evaluate(el => getComputedStyle(el).backgroundColor);
      expect(background).not.toBe('rgba(0, 0, 0, 0)');
    }
  });

  test('scroll motion is progressive and respects reduced motion', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    const card = page.locator('.candidate-scroll-reveal').first();
    await expect(card).toBeVisible();
    const supports = await page.evaluate(() =>
      CSS.supports('animation-timeline: view()') && CSS.supports('animation-range: entry 0% entry 100%')
    );
    if (supports) {
      await expect(card).toHaveCSS('animation-name', 'candidate-scroll-enter');
    }
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeInViewport();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(card).toHaveCSS('animation-name', 'none');
    await expect(card).toHaveCSS('transform', 'none');
    await expect(card).toBeVisible();
  });

  test('form labels, browser autofill and current stage are accessible', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/postular');
    const form = page.getByRole('region', { name: 'Formulario de postulación' });
    await expect(form.getByText('Etapa 1 de 4', { exact: true })).toBeVisible();
    await expect(form.getByRole('listitem').filter({ hasText: 'Postulación' })).toHaveAttribute('aria-current', 'step');
    for (const [name, autocomplete] of [
      ['Nombre completo', 'name'], ['Correo electrónico', 'email'], ['Teléfono', 'tel'],
    ] as const) {
      const field = form.getByRole('textbox', { name, exact: true });
      await expect(field).toHaveAttribute('autocomplete', autocomplete);
      await expect(field).toHaveAttribute('required', '');
      const label = form.locator('label').filter({ has: page.getByRole('textbox', { name, exact: true }) });
      await expect(label).toBeVisible();
      await expect(label).toHaveText(name);
      await expect.poll(() => field.evaluate(el => (el as HTMLInputElement).labels?.length ?? 0)).toBe(1);
    }
    await expect(form.getByRole('textbox', { name: 'Enlace al currículum' })).not.toHaveAttribute('required', '');
    await expect(form.getByRole('link', { name: 'Inicia sesión para continuar tu proceso.' })).toHaveAttribute('href', '/login?next=%2Fcandidate');
    await form.getByRole('button', { name: 'Enviar Postulación' }).click();
    await expect(form.getByRole('alert')).toContainText('El nombre completo es obligatorio.', { timeout: 15000 });
    await expectNoHorizontalOverflow(page);
  });


  test('interpreter hero explains OPI and VRI and links to the selection process', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'De postulante a intérprete' })).toBeVisible();
    await expect(page.getByText('OPI', { exact: true })).toBeVisible();
    await expect(page.getByText('VRI', { exact: true })).toBeVisible();
    for (const mode of ['Modo claro', 'Modo oscuro']) {
      await page.getByRole('button', { name: mode }).click();
      await expectNoHorizontalOverflow(page);
    }
    await page.getByRole('link', { name: 'Conoce las cuatro etapas de selección' }).click();
    await expect(page).toHaveURL(/#postulacion$/);
    await expect(page.getByRole('heading', { name: 'Cuatro pasos para empezar.' })).toBeVisible();
  });

});
