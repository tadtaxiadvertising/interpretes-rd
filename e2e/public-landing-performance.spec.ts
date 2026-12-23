import { expect, test } from '@playwright/test';

// Isolated Chromium lab measurements, not field Core Web Vitals.
// Do not gate on wall-clock timings from shared CI runners.
type ShiftEntry = PerformanceEntry & { value: number; hadRecentInput: boolean };

for (const path of ['/', '/postular']) {
  test(`public performance budget: ${path}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const shifts: { value: number; time: number }[] = [];
      let lcp: number | null = null;
      const supported = PerformanceObserver.supportedEntryTypes;
      if (supported.includes('layout-shift')) {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries() as ShiftEntry[]) {
            if (!entry.hadRecentInput) shifts.push({ value: entry.value, time: entry.startTime });
          }
        }).observe({ type: 'layout-shift', buffered: true });
      }
      if (supported.includes('largest-contentful-paint')) {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) lcp = entry.startTime;
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      }
      Object.defineProperty(window, '__publicLabMetrics', {
        value: () => {
          // CLS is the largest session window (1s gap / 5s duration).
          let max = 0, sum = 0, start = 0, last = 0;
          for (const shift of shifts) {
            if (sum === 0 || shift.time - last >= 1000 || shift.time - start >= 5000) {
              start = shift.time;
              sum = 0;
            }
            sum += shift.value;
            last = shift.time;
            max = Math.max(max, sum);
          }
          return { cls: supported.includes('layout-shift') ? max : null, lcp };
        },
      });
    });

    const response = await page.goto(path, { waitUntil: 'load' });
    expect(response?.ok()).toBe(true);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Fixed observation window for lab comparability; no real-user telemetry.
    await page.evaluate(() => new Promise<void>(resolve => {
      window.setTimeout(resolve, 1000);
    }));
    const report = await page.evaluate(() => {
      const state = window as Window & { __publicLabMetrics?: () => { cls: number | null; lcp: number | null } };
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const sum = (entries: PerformanceResourceTiming[]) => entries.reduce((total, entry) => total + entry.encodedBodySize, 0);
      const scripts = resources.filter(entry => entry.initiatorType === 'script' || new URL(entry.name).pathname.endsWith('.js'));
      const css = resources.filter(entry => new URL(entry.name).pathname.endsWith('.css'));
      const images = resources.filter(entry => entry.initiatorType === 'img' || new URL(entry.name).pathname.startsWith('/_next/image'));
      return {
        ...state.__publicLabMetrics?.(),
        ttfbMs: nav.responseStart,
        domContentLoadedMs: nav.domContentLoadedEventEnd,
        fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
        scriptBytes: sum(scripts), cssBytes: sum(css), imageBytes: sum(images),
        resourceCount: resources.length,
        externalResourceCount: resources.filter(entry => new URL(entry.name).origin !== location.origin && /^https?:/.test(entry.name)).length,
      };
    });
    console.log('[public-lab]', path, JSON.stringify(report));
    await testInfo.attach('public-performance.json', { body: JSON.stringify({ path, ...report }, null, 2), contentType: 'application/json' });

    // Calibrated against PR #1725: 168241 bytes JS, 27906 bytes CSS, 834 bytes images.
    // Headroom permits modest changes; image budget reserves space for future local photography.
    expect(report.scriptBytes).toBeGreaterThan(0);
    expect(report.scriptBytes).toBeLessThanOrEqual(256 * 1024);
    expect(report.cssBytes).toBeLessThanOrEqual(64 * 1024);
    expect(report.imageBytes).toBeLessThanOrEqual(256 * 1024);
    expect(report.externalResourceCount).toBe(0);
    if (report.cls != null) expect(report.cls).toBeLessThanOrEqual(0.1);
  });
}
