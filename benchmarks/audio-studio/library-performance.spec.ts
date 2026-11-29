import { expect, test, type BrowserContext } from '@playwright/test';

const origin = 'http://127.0.0.1:4178';

// Thirty seconds of silent, mono, 8kHz PCM; no recorded voices or production data.
function syntheticWav() {
  const dataBytes = 30 * 8000 * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

async function isolate(context: BrowserContext) {
  const wav = syntheticWav();
  const requests: Array<{ index: number; bytes: number; status: number }> = [];
  let external = 0;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external++;
      return route.abort();
    }
    const match = /^\/synthetic-audio\/(\d+)\.wav$/.exec(url.pathname);
    if (!match) return route.continue();
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range && range[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
    if (start >= wav.length || start > end) return route.fulfill({ status: 416, headers: { 'Content-Range': 'bytes */' + wav.length } });
    const body = wav.subarray(start, end + 1);
    const status = range ? 206 : 200;
    requests.push({ index: Number(match[1]), bytes: body.length, status });
    await route.fulfill({ status, body, headers: {
      'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(body.length),
      ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + wav.length } : {}),
    } });
  });
  return { requests, external: () => external };
}

test('profiles real native audio and pointer seeking in the 60-scenario review', async ({ page, context, browser }, testInfo) => {
  const traffic = await isolate(context);
  await page.goto('/library.html');
  await expect(page.getByRole('article')).toHaveCount(60);
  const toolbar = page.getByRole('group', { name: 'Controles rápidos de reproducción' });
  await expect(toolbar).toBeVisible();
  const initialRequests = traffic.requests.length;
  expect(initialRequests).toBe(0);
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    const before = await cdp.send('Performance.getMetrics');
    const audio = page.getByLabel('Audio 0', { exact: true });
    const slider = toolbar.getByRole('slider', { name: 'Posición de reproducción' });
    await toolbar.getByRole('button', { name: 'Reproducir escenario' }).click();
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(0);
    await toolbar.getByRole('button', { name: 'Pausar escenario' }).click();
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.paused)).toBe(true);
    await expect(slider).toBeEnabled();
    const start = await audio.evaluate((node: HTMLAudioElement) => node.currentTime);
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    if (!box) throw new Error('Timeline unavailable');
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.1, y);
    await page.mouse.down();
    try {
      await page.mouse.move(box.x + box.width * 0.7, y, { steps: 20 });
      const during = await audio.evaluate((node: HTMLAudioElement) => node.currentTime);
      expect(during).toBeCloseTo(start, 2);
      expect(Number(await slider.inputValue())).toBeGreaterThan(10);
    } finally {
      await page.mouse.up();
    }
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(10);
    await expect(toolbar.getByRole('button', { name: 'Reproducir escenario' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Comprobación editorial del escenario 1', exact: true })).not.toBeChecked();
    await toolbar.getByRole('button', { name: 'Escenario siguiente' }).click();
    await expect(toolbar.getByRole('slider')).toBeDisabled();
    const after = await cdp.send('Performance.getMetrics');
    const metric = (values: typeof before.metrics, name: string) => values.find(item => item.name === name)?.value ?? null;
    const report = {
      schemaVersion: 1, browser: browser.version(), viewport: page.viewportSize(), scenarios: 60,
      syntheticMedia: 'PCM WAV, local intercepted responses', initialRequests,
      mediaRequests: traffic.requests, responseBodyBytes: traffic.requests.reduce((sum, item) => sum + item.bytes, 0),
      blockedExternalRequests: traffic.external(),
      heapUsedBytesBefore: metric(before.metrics, 'JSHeapUsedSize'),
      heapUsedBytesAfter: metric(after.metrics, 'JSHeapUsedSize'),
      rendererMetricDeltasMs: Object.fromEntries(['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration'].map(name => {
        const a = metric(before.metrics,name), b = metric(after.metrics,name);
        return [name, a === null || b === null ? null : (b-a)*1000];
      })),
    };
    await testInfo.attach('library-browser-performance.json', { body: JSON.stringify(report,null,2), contentType: 'application/json' });
    // Keep a compact, synthetic-only measurement in the CI log as well.
    console.log('LIBRARY_BROWSER_PERFORMANCE ' + JSON.stringify(report));
    expect(traffic.requests.length).toBeGreaterThan(0);
    expect(traffic.requests.every(item => item.index === 0)).toBe(true);
    expect(traffic.external()).toBe(0);
  } finally { await cdp.detach(); }
});

test.describe('responsive library review', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const width of [320,390]) {
    test('keeps essential review controls reachable at ' + width + 'px in both themes', async ({ page, context }, testInfo) => {
      const traffic = await isolate(context);
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/library.html');
      const toolbar = page.getByRole('group', { name: 'Controles rápidos de reproducción' });
      for (const theme of ['light','dark']) {
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        await toolbar.scrollIntoViewIfNeeded();
        for (const name of ['Escenario anterior','Retroceder 5 segundos','Reproducir escenario','Avanzar 5 segundos','Escenario siguiente']) {
          const box = await toolbar.getByRole('button',{name,exact:true}).boundingBox();
          if (!box) throw new Error('Missing control: ' + name);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x+box.width).toBeLessThanOrEqual(width+1);
        }
        await expect.poll(() => page.getByTestId('library-scroll').evaluate(node => node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
        await toolbar.getByRole('button',{name:'Revisar uno a la vez'}).tap();
        await expect(page.getByRole('article')).toHaveCount(1);
        await toolbar.getByRole('button',{name:'Ver todos los escenarios'}).tap();
        await expect(page.getByRole('article')).toHaveCount(60);
        await testInfo.attach('library-'+width+'-'+theme+'.png',{body:await toolbar.screenshot(),contentType:'image/png'});
      }
      expect(traffic.requests).toHaveLength(0);
      expect(traffic.external()).toBe(0);
    });
  }
});
