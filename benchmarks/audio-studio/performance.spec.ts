import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as ts from 'typescript';
import { dirname } from 'node:path';
import type { BenchmarkSample } from './fixture';

function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
  return { samples: sorted.length, median: percentile(0.5), p95: percentile(0.95), max: sorted[sorted.length - 1] };
}

test('profiles real Chromium timeline commits with a synthetic maximum-size project', async ({ page, context, browser }, testInfo) => {
  const blocked: string[] = [];
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin === 'http://127.0.0.1:4178') return route.continue();
    blocked.push(new URL(route.request().url()).origin);
    await route.abort();
  });
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Escala de intervenciones' }).selectOption('0');
  await expect(page.getByTestId('studio-window-segment')).toHaveCount(100);
  await expect(page.getByRole('button', { name: /^Intervención: Intervención / })).toHaveCount(100);
  await expect(page.getByText('Vista de tiempo simplificada')).toBeVisible();

  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    await page.evaluate(() => window.runStudioBenchmark(8));
    const before = await cdp.send('Performance.getMetrics');
    const result: BenchmarkSample = await page.evaluate(() => window.runStudioBenchmark(64));
    const after = await cdp.send('Performance.getMetrics');
    const metric = (values: typeof before.metrics, name: string) =>
      values.find(item => item.name === name)?.value ?? null;
    const deltas = Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].map(name => {
      const initial = metric(before.metrics, name), final = metric(after.metrics, name);
      return [name, initial === null || final === null ? null : (final - initial) * 1000];
    }));
    const report = {
      schemaVersion: 1,
      browser: browser.version(),
      viewport: page.viewportSize(),
      project: { intervals: 100, simulatedDurationSeconds: 43200 },
      ticks: result.ticks,
      commitMs: summarize(result.commitMs),
      frameIntervalMs: summarize(result.frameIntervalMs),
      cumulativeRendererMetricDeltasMs: deltas,
      heapUsedBytesBefore: metric(before.metrics, 'JSHeapUsedSize'),
      heapUsedBytesAfter: metric(after.metrics, 'JSHeapUsedSize'),
      intervalReads: result.intervalReads,
      mediaReads: result.mediaReads,
      blockedExternalRequests: blocked.length,
      rawSamples: { commitMs: result.commitMs, frameIntervalMs: result.frameIntervalMs },
    };
    const reportPath = testInfo.outputPath('audio-studio-performance.json');
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    await testInfo.attach('audio-studio-performance.json', { path: reportPath, contentType: 'application/json' });
    expect(result.intervalReads).toBe(0);
    expect(result.mediaReads).toBe(0);
    expect(blocked).toHaveLength(0);
    expect(result.commitMs).toHaveLength(64);
    expect(result.frameIntervalMs).toHaveLength(64);
    await expect(page.getByRole('slider', { name: 'Posición en la ventana temporal' })).toHaveValue(String(result.finalPosition));
  } finally {
    await cdp.detach();
  }
});


test('speaker cut labels and keyboard focus remain legible in both workspace themes', async ({ page }) => {
  await page.goto('/?contrast');
  await page.getByRole('combobox', { name: 'Escala de intervenciones' }).selectOption('0');
  await expect(page.getByRole('button', { name: /^Intervención: Intervención / })).toHaveCount(100);
  const excluded = page.getByRole('button', { name: 'Excluida: Corte excluido de prueba' });
  await expect(excluded).toBeVisible();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => {
      document.documentElement.dataset.theme = value;
      document.getElementById('root')?.classList.add('theme-workspace');
    }, theme);
    const colors = await page.locator('.studio-timeline-cut').evaluateAll(nodes => {
      const luminance = (rgb: string) => {
        const channels = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(channel => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      return nodes.map(node => {
        const css = getComputedStyle(node);
        const a = luminance(css.color);
        const b = luminance(css.backgroundColor);
        return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), opacity: css.opacity, fill: css.backgroundColor };
      });
    });
    expect(colors).toHaveLength(101);
    expect(new Set(colors.map(color => color.fill)).size).toBe(6);
    for (const color of colors) {
      expect(color.ratio, theme).toBeGreaterThanOrEqual(4.5);
      expect(color.opacity, theme).toBe('1');
    }
    await expect(excluded).toHaveCSS('border-top-style', 'dashed');
    const selected = page.locator('.studio-timeline-cut[aria-pressed="true"]');
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveCSS('box-shadow', /inset/);
    await page.keyboard.press('Tab');
    await selected.focus();
    await expect(selected).toBeFocused();
    await expect(selected).toHaveCSS('outline-style', 'dashed');
    await expect(selected).toHaveCSS('outline-offset', '-4px');
  }
});


test.describe('mobile timeline controls', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const width of [320, 390]) {
    test(`keeps timeline controls usable at ${width}px in both themes`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/?contrast');
      const waveform = page.getByTestId('audio-studio-waveform');
      const timeline = page.getByRole('region', { name: 'Línea de tiempo de intervenciones' });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => {
          document.documentElement.dataset.theme = value;
          document.getElementById('root')?.classList.add('theme-workspace');
        }, theme);
        await waveform.getByRole('combobox', { name: 'Zoom de la línea de tiempo' }).selectOption('4320');
        await timeline.getByRole('combobox', { name: 'Escala de intervenciones' }).selectOption('120');
        const controls = [
          ...await waveform.getByRole('button').all(),
          ...await waveform.getByRole('combobox').all(),
          ...await waveform.getByRole('slider').all(),
          ...await timeline.getByRole('button', { name: /^(Ventana temporal anterior|Ventana temporal siguiente|Ir al cursor|Centrar intervención)$/ }).all(),
          ...await timeline.getByRole('combobox').all(),
          ...await timeline.getByRole('slider').all(),
        ];
        expect(controls).toHaveLength(14);
        for (const control of controls) {
          const box = await control.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        }
        const documentSizes = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
        }));
        expect(documentSizes.scroll).toBeLessThanOrEqual(documentSizes.client + 1);
        for (const region of [waveform, timeline]) {
          const sizes = await region.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
          expect(sizes.scroll).toBeLessThanOrEqual(sizes.client + 1);
        }

        const slider = waveform.getByRole('slider');
        const before = Number(await slider.getAttribute('min'));
        await waveform.getByRole('button', { name: 'Siguiente' }).tap();
        expect(Number(await slider.getAttribute('min'))).toBeGreaterThan(before);
        await waveform.getByRole('button', { name: 'Ir al cursor' }).tap();
        expect(Number(await slider.getAttribute('min'))).toBeCloseTo(before, 5);
        await timeline.getByRole('combobox', { name: 'Localizar corte en línea de tiempo' }).selectOption('x:excluded-test');
        await expect(timeline.getByRole('button', { name: 'Excluida: Corte excluido de prueba' })).toBeVisible();
      }
    });
  }
});


test.describe('mobile focus navigation', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const width of [320, 390]) {
    test(`keeps focus review and playback controls usable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/?focus');
      const nav = page.getByRole('navigation', { name: 'Navegador de intervenciones' });
      const selector = nav.getByRole('combobox', { name: 'Ir a intervención' });
      const slider = nav.getByRole('slider', { name: 'Posición de grabación en modo enfoque' });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => {
          document.documentElement.dataset.theme = value;
          document.getElementById('root')?.classList.add('theme-workspace');
        }, theme);
        await selector.selectOption('turn-1');
        // Check each action by its accessible name, not a stale count of
        // every button (native disclosure semantics vary by browser).
        const actions = [
          'Anterior intervención', 'Siguiente intervención',
          'Escuchar intervención activa', 'Pausar audio',
          'Retroceder audio 5 segundos', 'Avanzar audio 5 segundos',
          'Confirmar y avanzar', 'Excluir y avanzar',
          'Usar atajos de teclado', 'Aplicar perfil a 2 turnos de la misma etiqueta',
        ];
        const buttons = actions.map(name => nav.getByRole('button', { name, exact: true }));
        for (const button of buttons) await expect(button).toHaveCount(1);
        await expect(nav.getByRole('group', { name: 'Reproducción en modo enfoque' })).toHaveCount(1);
        const help = nav.locator('summary').filter({ hasText: 'Ayuda de reproducción y teclado' });
        await expect(help).toHaveCount(1);
        const optIn = nav.getByRole('checkbox', { name: 'Escuchar siguiente al confirmar' });
        await expect(optIn).toHaveCount(1);
        const optInLabel = nav.locator('label').filter({ has: page.getByRole('checkbox', { name: 'Escuchar siguiente al confirmar' }) });
        await expect(optInLabel).toHaveCount(1);
        const controls = [...buttons, selector, slider, help, optInLabel];
        for (const control of controls) {
          const box = await control.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        }
        await expect(optIn).not.toBeChecked();
        await optInLabel.tap();
        await expect(optIn).toBeChecked();
        await optInLabel.tap();
        await expect(optIn).not.toBeChecked();
        await help.tap();
        await expect(nav.locator('#studio-focused-shortcuts')).toBeVisible();
        await help.tap();
        await expect(nav.locator('#studio-focused-shortcuts')).not.toBeVisible();
        const sizes = await nav.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
        expect(sizes.scroll).toBeLessThanOrEqual(sizes.client + 1);
        await nav.getByRole('button', { name: 'Siguiente intervención' }).tap();
        await expect(selector).toHaveValue('turn-2');
        await nav.getByRole('button', { name: 'Anterior intervención' }).tap();
        await expect(selector).toHaveValue('turn-1');
        await nav.getByRole('button', { name: 'Confirmar y avanzar' }).tap();
        await expect(selector).toHaveValue('turn-2');
        await expect(nav.getByRole('status')).toContainText('Intervención 3 de 100');
        await nav.getByRole('button', { name: 'Escuchar intervención activa' }).tap();
        await expect(nav.getByRole('button', { name: 'Detener fragmento activo' })).toHaveAttribute('aria-pressed', 'true');
        await nav.getByRole('button', { name: 'Pausar audio' }).tap();
        await expect(nav.getByRole('button', { name: 'Escuchar intervención activa' })).toHaveAttribute('aria-pressed', 'false');
        const before = Number(await slider.inputValue());
        await nav.getByRole('button', { name: 'Avanzar audio 5 segundos' }).tap();
        await expect(slider).toHaveValue(String(before + 5));
        await nav.getByRole('button', { name: 'Retroceder audio 5 segundos' }).tap();
        await expect(slider).toHaveValue(String(before));
      }
    });
  }
});


test('stops short real audio previews using the actual media clock', async ({ page, browser }, testInfo) => {
  // Compile the production helper, rather than duplicate its timing algorithm.
  const source = await readFile(new URL('../../src/lib/roleplay-studio/preview-end-watch.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  await page.setContent('<audio preload="auto"></audio>');
  const results = await page.evaluate(async code => {
    const moduleUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { watchPreviewEnd } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../../src/lib/roleplay-studio/preview-end-watch');
    URL.revokeObjectURL(moduleUrl);
    const media = document.querySelector('audio')!;
    const sampleRate = 16000;
    const count = sampleRate * 5;
    const wav = new ArrayBuffer(44 + count * 2);
    const view = new DataView(wav);
    const tag = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    tag(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true);
    tag(8, 'WAVE'); tag(12, 'fmt '); view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    tag(36, 'data'); view.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) {
      view.setInt16(44 + i * 2, Math.round(4000 * Math.sin(i * 2 * Math.PI * 440 / sampleRate)), true);
    }
    const mediaUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    const samples: Array<{ seconds: number; rate: number; at: number; overrunMs: number; paused: boolean; stops: number }> = [];
    try {
      await new Promise<void>((resolve, reject) => {
        media.addEventListener('loadedmetadata', () => resolve(), { once: true });
        media.addEventListener('error', () => reject(new Error('Synthetic WAV failed to load')), { once: true });
        media.src = mediaUrl;
      });
      for (const seconds of [0.05, 0.1, 0.25, 0.5]) {
        for (const rate of [0.5, 1, 2]) {
          media.pause();
          media.playbackRate = rate;
          media.currentTime = 1;
          if (media.seeking) await new Promise<void>(resolve => media.addEventListener('seeked', () => resolve(), { once: true }));
          let stops = 0;
          let cancel: () => void = () => {};
          try {
            const at = await new Promise<number>((resolve, reject) => {
              const timeout = setTimeout(() => reject(new Error('Short preview did not stop')), 4000);
              cancel = watchPreviewEnd(media, 1 + seconds, () => true, () => {
                stops++;
                const position = media.currentTime;
                media.pause();
                clearTimeout(timeout);
                resolve(position);
              });
              void media.play().catch(error => { clearTimeout(timeout); reject(error); });
            });
            await new Promise(resolve => setTimeout(resolve, 60));
            samples.push({ seconds, rate, at, overrunMs: Math.round((at - 1 - seconds) * 1000), paused: media.paused, stops });
          } finally {
            cancel();
            media.pause();
          }
        }
      }
      return samples;
    } finally {
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(mediaUrl);
    }
  }, compiled);
  await testInfo.attach('short-preview-timing.json', {
    body: JSON.stringify({ browser: browser.version(), samples: results }, null, 2),
    contentType: 'application/json',
  });
  expect(results).toHaveLength(12);
  for (const sample of results) {
    expect(sample.paused).toBe(true);
    expect(sample.stops).toBe(1);
    expect(sample.at + 1e-6).toBeGreaterThanOrEqual(1 + sample.seconds);
    // Guard against significant overruns without promising real-time
    // scheduling under the load of a shared CI runner.
    expect(sample.overrunMs).toBeLessThan(250);
  }
});


test.describe('responsive transcript review', () => {
  for (const width of [320, 390, 768]) {
    test(`keeps transcript review controls usable at ${width}px in both themes`, async ({ page, context }) => {
      const external: string[] = [];
      await context.route('**/*', async route => {
        if (new URL(route.request().url()).origin === 'http://127.0.0.1:4178') return route.continue();
        external.push(route.request().url());
        await route.abort();
      });
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark']) {
        await page.goto('/?transcript');
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        const review = page.getByRole('region', { name: 'Seleccionar turnos de la transcripción' });
        const first = review.getByRole('group', { name: 'Turno de transcripción 1' });
        const second = review.getByRole('group', { name: 'Turno de transcripción 2' });
        await expect(first).toBeVisible();
        const apply = review.getByRole('button', { name: /Aplicar selección al editor/ });
        await expect(apply).toBeDisabled();
        const targets = [
          ...await review.getByRole('button').all(),
          ...await review.getByRole('searchbox').all(),
          ...await review.getByRole('spinbutton').all(),
          ...await review.locator('label').filter({ has: page.getByRole('checkbox') }).all(),
        ];
        expect(targets.length).toBeGreaterThan(15);
        for (const target of targets) {
          const box = await target.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        }
        const overflow = await review.evaluate(element => ({
          panel: element.scrollWidth - element.clientWidth,
          document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }));
        expect(overflow.panel).toBeLessThanOrEqual(1);
        expect(overflow.document).toBeLessThanOrEqual(1);
        // Resolve modern CSS color syntax and alpha layers through the
        // browser's own canvas color conversion before measuring contrast.
        const contrast = await first.locator('button:not(:disabled), p, span').evaluateAll(nodes => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          const pixel = () => Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
          const luminance = (rgb: number[]) => rgb.map(channel => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
          return nodes.filter(node => node.textContent?.trim()).map(node => {
            const layers: Element[] = [];
            for (let parent: Element | null = node; parent; parent = parent.parentElement) layers.unshift(parent);
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
            ctx.fillRect(0, 0, 1, 1);
            for (const layer of layers) {
              ctx.fillStyle = getComputedStyle(layer).backgroundColor;
              ctx.fillRect(0, 0, 1, 1);
            }
            const bg = luminance(pixel());
            ctx.fillStyle = getComputedStyle(node).color;
            ctx.fillRect(0, 0, 1, 1);
            const fg = luminance(pixel());
            return { text: node.textContent!.trim().slice(0, 60), ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
          });
        });
        expect(contrast.length).toBeGreaterThan(5);
        for (const sample of contrast) expect(sample.ratio, `${theme}: ${sample.text}`).toBeGreaterThanOrEqual(4.5);
        const original = first.getByRole('button', { name: 'Escuchar solo turno 1' });
        await original.focus();
        await expect(original).toBeFocused();
        await original.press('Enter');
        await expect(first.getByRole('button', { name: 'Detener escucha de turno 1' })).toHaveAttribute('aria-pressed', 'true');
        await first.getByRole('button', { name: 'Escuchar ajuste' }).click();
        await expect(first.getByRole('button', { name: 'Detener ajuste' })).toHaveAttribute('aria-pressed', 'true');
        await first.getByRole('button', { name: 'Escuchar parte que se retiraría del turno 1' }).click();
        await expect(first.getByRole('button', { name: 'Detener parte retirada del turno 1' })).toHaveAttribute('aria-pressed', 'true');
        await first.getByRole('button', { name: 'Ajustar y conservar ambos turnos' }).click();
        await expect(apply).toBeEnabled();
        await expect(first.getByRole('checkbox')).toBeChecked();
        await expect(second.getByRole('checkbox')).toBeChecked();
        await review.getByRole('button', { name: 'Deshacer último ajuste de subtítulos' }).click();
        await expect(apply).toBeDisabled();
        await review.getByRole('searchbox').fill('TextoSinEspacios');
        await expect(review.getByRole('group', { name: 'Turno de transcripción 3' })).toBeVisible();
        await expect(first).toHaveCount(0);
      }
      expect(external).toHaveLength(0);
    });
  }
});
