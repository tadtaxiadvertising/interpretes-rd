import { test, expect, type Page } from '@playwright/test';
import { Client } from 'pg';

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const CONCURRENT_EMAIL = `e2e-dupesubmit-${RUN_ID}-concurrent@example.com`;
const RESUME_EMAIL = `e2e-dupesubmit-${RUN_ID}-resume@example.com`;

const SUCCESS_HEADING = 'Conoce más sobre Intérpretes RD';
const ERROR_TEXT = 'No pudimos procesar tu postulación';
const RESUME_INFO_TEXT = 'Ya existe una postulación con este correo. Si nunca configuraste una contraseña, recupérala mediante un enlace seguro enviado a tu correo.';

async function fillApplication(page: Page, email: string): Promise<void> {
  await page.goto('/postular');

  await page.getByPlaceholder('Nombre completo').fill('E2E Duplicate Submit');
  await page.getByPlaceholder('Correo electrónico').fill(email);
  await page.getByPlaceholder('Teléfono (Ej: +123456789)').fill('+18095550000');
  await page.getByRole('combobox', { name: 'Provincia de residencia' }).selectOption('Santiago');
  await page.getByLabel('Nivel de inglés').selectOption('B2');
  await page.getByLabel('Velocidad de descarga (Mbps)').fill('25');
  await page
    .getByRole('textbox', { name: /Enlace del certificado EFSET/ })
    .fill(`https://www.efset.org/cert/${RUN_ID}`);

  await page.getByRole('button', { name: 'Enviar Postulación' }).click();
}

test.describe('Public recruitment · candidate submission', () => {
  test('two browsers submitting the same email concurrently do not create duplicate candidates', async ({ browser }) => {
    const first = await browser.newPage();
    const second = await browser.newPage();
    const pageErrors: string[] = [];
    first.on('pageerror', (err) => pageErrors.push(String(err)));
    second.on('pageerror', (err) => pageErrors.push(String(err)));
    first.on('response', (response) => { if (response.request().method() === 'POST' && response.status() >= 400) console.log('[E2E first HTTP]', response.status(), response.url()); });
    second.on('response', (response) => { if (response.request().method() === 'POST' && response.status() >= 400) console.log('[E2E second HTTP]', response.status(), response.url()); });

    try {
      await Promise.all([first.goto('/postular'), second.goto('/postular')]);
      const fill = async (page: Page) => {
        await page.getByPlaceholder('Nombre completo').fill('E2E Concurrent Submit');
        await page.getByPlaceholder('Correo electrónico').fill(CONCURRENT_EMAIL);
        await page.getByPlaceholder('Teléfono (Ej: +123456789)').fill('+18095550000');
        await page.getByRole('combobox', { name: 'Provincia de residencia' }).selectOption('Santiago');
        await page.getByLabel('Nivel de inglés').selectOption('B2');
        await page.getByLabel('Velocidad de descarga (Mbps)').fill('25');
        await page.getByRole('textbox', { name: /Enlace del certificado EFSET/ }).fill(`https://www.efset.org/cert/${RUN_ID}`);
      };
      await Promise.all([fill(first), fill(second)]);
      await Promise.all([
        first.getByRole('button', { name: 'Enviar Postulación' }).click(),
        second.getByRole('button', { name: 'Enviar Postulación' }).click(),
      ]);
      try {
        await expect.poll(async () => {
        const firstHasOutcome =
          (await first.getByRole('heading', { name: SUCCESS_HEADING }).count()) > 0 ||
          (await first.getByText(RESUME_INFO_TEXT, { exact: true }).count()) > 0;
        const secondHasOutcome =
          (await second.getByRole('heading', { name: SUCCESS_HEADING }).count()) > 0 ||
          (await second.getByText(RESUME_INFO_TEXT, { exact: true }).count()) > 0;
        return [firstHasOutcome, secondHasOutcome];
        }).toEqual([true, true]);
      } catch (error) {
        console.log('[E2E first final visible response]', await first.locator('body').innerText());
        console.log('[E2E second final visible response]', await second.locator('body').innerText());
        throw error;
      }
      await expect(first.getByText(ERROR_TEXT)).toHaveCount(0);
      await expect(second.getByText(ERROR_TEXT)).toHaveCount(0);
      expect(pageErrors, `uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);

      const databaseUrl = process.env.E2E_DATABASE_URL;
      if (!databaseUrl) throw new Error('E2E_DATABASE_URL is required for the duplicate-candidate assertion');
      const client = new Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        const result = await client.query(
          `SELECT COUNT(DISTINCT c.id)::int AS candidates,
                  COUNT(DISTINCT a.id)::int AS applications,
                  COUNT(DISTINCT e.id) FILTER (WHERE e.event_type = 'APPLICATION_CREATED')::int AS created_events
             FROM public.recruitment_candidates c
             LEFT JOIN public.recruitment_applications a ON a.candidate_id = c.id
             LEFT JOIN public.recruitment_events e ON e.application_id = a.id
            WHERE c.email = $1`,
          [CONCURRENT_EMAIL],
        );
        expect(result.rows[0]).toEqual({ candidates: 1, applications: 1, created_events: 1 });
      } finally {
        await client.end();
      }
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });
  test('three browsers concurrently normalize the same email without duplicate candidates', async ({ browser }) => {
    const pages = await Promise.all([browser.newPage(), browser.newPage(), browser.newPage()]);
    const pageErrors: string[] = [];
    for (const page of pages) page.on('pageerror', (error) => pageErrors.push(String(error)));
    const emailVariants = [` ${CONCURRENT_EMAIL.toUpperCase()} `, CONCURRENT_EMAIL, CONCURRENT_EMAIL.toUpperCase()];

    try {
      await Promise.all(pages.map((page) => page.goto('/postular')));
      await Promise.all(pages.map(async (page, index) => {
        await page.getByPlaceholder('Nombre completo').fill(`E2E Concurrent Applicant ${index + 1}`);
        await page.getByPlaceholder('Correo electrónico').fill(emailVariants[index]!);
        await page.getByPlaceholder('Teléfono (Ej: +123456789)').fill('+18095550000');
        await page.getByRole('combobox', { name: 'Provincia de residencia' }).selectOption('Santiago');
        await page.getByLabel('Nivel de inglés').selectOption('B2');
        await page.getByLabel('Velocidad de descarga (Mbps)').fill('25');
        await page.getByRole('textbox', { name: /Enlace del certificado EFSET/ }).fill(`https://www.efset.org/cert/${RUN_ID}`);
      }));
      await Promise.all(pages.map((page) => page.getByRole('button', { name: 'Enviar Postulación' }).click()));

      await expect.poll(async () => Promise.all(pages.map(async (page) =>
        (await page.getByRole('heading', { name: SUCCESS_HEADING }).count()) > 0 ||
        (await page.getByText(RESUME_INFO_TEXT, { exact: true }).count()) > 0
      ))).toEqual([true, true, true]);
      for (const page of pages) await expect(page.getByText(ERROR_TEXT)).toHaveCount(0);
      expect(pageErrors, `uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);

      const databaseUrl = process.env.E2E_DATABASE_URL;
      if (!databaseUrl) throw new Error('E2E_DATABASE_URL is required for the duplicate-candidate assertion');
      const client = new Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        const result = await client.query(
          `SELECT COUNT(DISTINCT c.id)::int AS candidates,
                  COUNT(DISTINCT a.id)::int AS applications,
                  COUNT(DISTINCT e.id) FILTER (WHERE e.event_type = 'APPLICATION_CREATED')::int AS created_events
             FROM public.recruitment_candidates c
             LEFT JOIN public.recruitment_applications a ON a.candidate_id = c.id
             LEFT JOIN public.recruitment_events e ON e.application_id = a.id
            WHERE c.email = $1`,
          [CONCURRENT_EMAIL],
        );
        expect(result.rows[0]).toEqual({ candidates: 1, applications: 1, created_events: 1 });
      } finally {
        await client.end();
      }
    } finally {
      await Promise.all(pages.map((page) => page.close()));
    }
  });
  test('a repeat submission from a separate browser is safe and prompts sign-in', async ({
    page,
    browser,
  }) => {
    const second = await browser.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    second.on('pageerror', (err) => pageErrors.push(String(err)));

    try {
      await fillApplication(page, RESUME_EMAIL);
      await expect(page.getByRole('heading', { name: SUCCESS_HEADING })).toBeVisible();
      await expect(page.getByText(ERROR_TEXT)).toHaveCount(0);

      // A separate browser has no signed ownership cookie. It must not take
      // over the application; it should receive the safe sign-in message.
      await fillApplication(second, RESUME_EMAIL);
      await expect(second.getByRole('status').getByText(RESUME_INFO_TEXT, { exact: true })).toBeVisible();
      await expect(second.getByRole('link', { name: 'Iniciar sesión para continuar' })).toHaveAttribute('href', '/login?next=%2Fcandidate');
      await expect(second.getByRole('link', { name: 'Recuperar o activar acceso' })).toHaveAttribute('href', '/forgot-password');
      await expect(second.getByText(ERROR_TEXT)).toHaveCount(0);

      const databaseUrl = process.env.E2E_DATABASE_URL;
      if (!databaseUrl) throw new Error('E2E_DATABASE_URL is required for the duplicate-candidate assertion');
      const client = new Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        const result = await client.query(
          'SELECT COUNT(*)::int AS count FROM recruitment_candidates WHERE email = $1',
          [RESUME_EMAIL],
        );
        expect(result.rows[0]?.count).toBe(1);
      } finally {
        await client.end();
      }

      expect(pageErrors, `uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    } finally {
      await second.close();
    }
  });
});
