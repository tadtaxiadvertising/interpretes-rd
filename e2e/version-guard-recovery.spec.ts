import { expect, test } from '@playwright/test';

const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

test('a simulated new build preserves a pending form and respects a reload veto', async ({ page, baseURL }) => {
  // No production requests even when the general E2E remote override is set.
  if (!baseURL || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
    throw new Error('VersionGuard rehearsal requires an isolated loopback server');
  }
  const versionURL = new URL('/api/version', baseURL).href;
  const probe = await page.request.get(versionURL);
  expect(probe.ok()).toBe(true);
  const local = probe.headers()['x-app-build-token'];
  expect(local).toMatch(UUID_V4);
  const remote = local === '12345678-1234-4123-8123-123456789abc'
    ? 'abcdefab-abcd-4abc-9abc-abcdefabcdef'
    : '12345678-1234-4123-8123-123456789abc';

  let changed = false;
  let simulatedReads = 0;
  let actionPosts = 0;
  let navigations = 0;
  await page.route(versionURL, async route => {
    if (!changed || route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    simulatedReads++;
    // Simulate only the version response, not a real second build or action.
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'x-app-build-token': remote, 'cache-control': 'no-store' },
      body: JSON.stringify({ buildId: null, buildTimestamp: null }),
    });
  });
  const firstCheck = page.waitForResponse(response =>
    response.url() === versionURL && response.request().method() === 'GET');
  await page.goto('/postular');
  const initial = await firstCheck;
  expect(initial.headers()['x-app-build-token']).toBe(local);
  expect(initial.ok()).toBe(true);
  // VersionGuard only consumes response headers. Do not await the body:
  // Chromium may leave a routed fetch unfinished when its body is unread.
  // The focus polling below waits for an observable subsequent request.

  const draft = page.getByRole('textbox', { name: 'Nombre completo', exact: true });
  const update = page.getByRole('button', { name: 'Actualizar página', exact: true });
  await draft.fill('Borrador sintético sin enviar');
  await expect(update).toHaveCount(0);

  page.on('request', request => {
    if (request.method() === 'POST' && request.headers()['next-action']) actionPosts++;
  });
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) navigations++;
  });

  changed = true;
  // Trigger the existing focus check. Poll until hydration/in-flight checks
  // settle rather than depending on a fixed delay or the 60-second timer.
  await expect.poll(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    return simulatedReads;
  }).toBeGreaterThan(0);
  await expect(update).toBeVisible();
  await expect(draft).toHaveValue('Borrador sintético sin enviar');

  const dismiss = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await Promise.all([dismiss, update.click()]);
  await expect(update).toBeVisible();
  await expect(draft).toHaveValue('Borrador sintético sin enviar');

  // Exercise the public editor veto contract without requiring real audio,
  // a recording, an admin session, or a database write.
  await page.evaluate(() => {
    window.addEventListener('app:before-version-reload', event => event.preventDefault(), { once: true });
  });
  const accept = page.waitForEvent('dialog').then(dialog => dialog.accept());
  await Promise.all([accept, update.click()]);
  await expect(page.getByText(/Actualización aplazada/)).toBeVisible();
  await expect(draft).toHaveValue('Borrador sintético sin enviar');
  expect(navigations).toBe(0);
  expect(actionPosts).toBe(0);
});
