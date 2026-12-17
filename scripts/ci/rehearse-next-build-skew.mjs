import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { inspectManifest } from './inspect-server-actions.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const next = require.resolve('next/dist/bin/next');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}
async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  // No production configuration, databases, registry or external services.
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'Use a disposable GitHub-hosted runner');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const work = mkdtempSync(join(tmpdir(), 'interpreters-build-skew-'));
  const children = [];
  let browser;
  let proxy;
  const env = {
    PATH: process.env.PATH, HOME: work, TMPDIR: work, CI: 'true',
    NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production',
    NODE_OPTIONS: '--max-old-space-size=2048',
  };
  const manifests = [];
  const stage = { name: 'prepare' };
  try {
    const dependencies = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies;
    for (const name of ['a', 'b']) {
      stage.name = 'build-' + name;
      const dir = join(work, name);
      mkdirSync(join(dir, 'app/api/version'), { recursive: true });
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'isolated-skew-' + name, private: true,
        dependencies: { next: dependencies.next, react: dependencies.react, 'react-dom': dependencies['react-dom'] },
      }));
      writeFileSync(join(dir, 'next.config.mjs'), 'export default { experimental: { cpus: 2 } };\n');
      copyFileSync(join(root, 'src/components/VersionGuard.tsx'), join(dir, 'app/VersionGuard.tsx'));
      copyFileSync(join(root, 'src/app/api/version/route.ts'), join(dir, 'app/api/version/route.ts'));
      writeFileSync(join(dir, 'app/layout.jsx'), "import VersionGuard from './VersionGuard';\nexport default function Layout({ children }) { return <html lang=\"es\"><body><VersionGuard />{children}</body></html>; }\n");
      // Deliberately remove the action module from the next revision.
      // This is synthetic and never writes data.
      writeFileSync(join(dir, 'app/action-' + name + '.js'), "'use server';\nexport async function run() { return 'SYNTHETIC_ACTION_" + name.toUpperCase() + "'; }\n");
      writeFileSync(join(dir, 'app/page.jsx'), "import { run } from './action-" + name + "';\nexport default function Page() { return <form action={run}><label>Borrador <input name=\"draft\" /></label><button type=\"submit\">Enviar prueba</button></form>; }\n");
      const build = spawnSync(process.execPath, [join(root, 'scripts/ci/build-next.mjs')], {
        cwd: dir, env, stdio: 'inherit', timeout: 180_000,
      });
      assert.equal(build.status, 0, 'Synthetic Next build failed');
      const manifest = JSON.parse(readFileSync(join(dir, '.next/server/server-reference-manifest.json'), 'utf8'));
      const ids = [...Object.keys(manifest.node ?? {}), ...Object.keys(manifest.edge ?? {})];
      assert.equal(ids.length, 1, 'Fixture must contain exactly one action');
      const check = inspectManifest(manifest, ids[0]);
      assert.equal(check.requestedActionPresent, true);
      assert.equal(check.encryptionKeyPresent, true);
      manifests.push({ manifest, ids, dir });
    }

    stage.name = 'compare-manifests';
    assert.ok(manifests[0].ids.every(id => !inspectManifest(manifests[1].manifest, id).requestedActionPresent),
      'The deliberately removed actions must be absent in the second build');

    stage.name = 'start-loopback';
    const servers = [];
    for (const item of manifests) {
      const port = await freePort();
      const child = spawn(process.execPath, [next, 'start', '-H', '127.0.0.1', '-p', String(port)], {
        cwd: item.dir, env, stdio: 'ignore',
      });
      children.push(child);
      let spawnFailed = false;
      child.once('error', () => { spawnFailed = true; });
      let token;
      for (let i = 0; i < 100; i++) {
        if (spawnFailed || child.exitCode !== null) break;
        try {
          const result = await fetch('http://127.0.0.1:' + port + '/api/version', { signal: AbortSignal.timeout(500) });
          if (result.ok) {
            token = result.headers.get('x-app-build-token');
            await result.arrayBuffer();
            if (UUID.test(token ?? '')) break;
          }
        } catch { /* bounded readiness polling */ }
        await delay(100);
      }
      assert.ok(!spawnFailed && child.exitCode === null && UUID.test(token ?? ''), 'Valid runtime token required');
      servers.push({ port, token });
    }
    assert.notEqual(servers[0].token, servers[1].token, 'Independent build tokens must differ');

    stage.name = 'action-http-contract';
    // Test the actual Next action transport against our two synthetic local
    // servers only. No action IDs, bodies or keys are included in the report.
    const invoke = async (server, id) => {
      const origin = 'http://127.0.0.1:' + server.port;
      const response = await fetch(origin + '/', {
        method: 'POST',
        headers: {
          'next-action': id, origin, accept: 'text/x-component',
          'content-type': 'text/plain;charset=UTF-8',
        },
        body: '[]',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      return {
        status: response.status,
        notFound: response.headers.get('x-nextjs-action-not-found'),
        contentType: response.headers.get('content-type'),
        body: await response.text(),
      };
    };
    const validA = await invoke(servers[0], manifests[0].ids[0]);
    assert.equal(validA.status, 200);
    assert.equal((validA.contentType ?? '').split(';')[0].trim(), 'text/x-component');
    assert.ok(validA.body.includes('SYNTHETIC_ACTION_A'));
    const stale = await invoke(servers[1], manifests[0].ids[0]);
    assert.equal(stale.status, 404, 'Expected Next.js 15 unknown-action rejection');
    assert.equal(stale.notFound, '1');
    assert.ok(!stale.body.includes('SYNTHETIC_ACTION_B'));
    const validB = await invoke(servers[1], manifests[1].ids[0]);
    assert.equal(validB.status, 200);
    assert.equal((validB.contentType ?? '').split(';')[0].trim(), 'text/x-component');
    assert.ok(validB.body.includes('SYNTHETIC_ACTION_B'));

    stage.name = 'browser-switch';
    let active = servers[0].port;
    let actionPosts = 0;
    proxy = createServer((req, res) => {
      if (req.method === 'POST' && req.headers['next-action']) actionPosts++;
      const upstream = request({ hostname: '127.0.0.1', port: active, method: req.method, path: req.url, headers: req.headers }, reply => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      });
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.on('aborted', () => upstream.destroy());
      req.pipe(upstream);
    });
    const port = await listen(proxy);
    const origin = 'http://127.0.0.1:' + port;
    browser = await chromium.launch();
    const page = await browser.newPage();
    // The browser must never leave the isolated proxy.
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const firstRead = page.waitForResponse(r => r.url() === origin + '/api/version' && r.request().method() === 'GET');
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    const first = await firstRead;
    assert.equal(first.headers()['x-app-build-token'], servers[0].token);
    const draft = page.getByRole('textbox', { name: 'Borrador' });
    const update = page.getByRole('button', { name: 'Actualizar página' });
    await draft.fill('Borrador sintético intacto');
    await expect(update).toHaveCount(0);
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    active = servers[1].port;
    await expect.poll(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return await update.isVisible();
    }, { timeout: 20_000 }).toBe(true);
    await expect(draft).toHaveValue('Borrador sintético intacto');
    await page.evaluate(() => window.addEventListener('app:before-version-reload', event => event.preventDefault(), { once: true }));
    const dialog = page.waitForEvent('dialog').then(d => d.accept());
    await Promise.all([dialog, update.click()]);
    await expect(page.getByText(/Actualización aplazada/)).toBeVisible();
    await expect(draft).toHaveValue('Borrador sintético intacto');
    assert.equal(actionPosts, 0);
    assert.equal(navigations, 0);
    console.log(JSON.stringify({ independentNextBuilds: 2, removedActionAbsent: true, validActionsAccepted: true, staleActionRejected: true, staleActionStatus: stale.status, runtimeTokensDiffer: true, staleBrowserNotified: true, draftPreserved: true, reloadVetoHonored: true, actionPosts, navigations }));
  } catch {
    // Avoid emitting action IDs, manifest keys or arbitrary runtime details.
    console.error('Isolated build-skew rehearsal failed at stage: ' + stage.name);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (proxy) { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await Promise.race([exited, delay(2000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await Promise.race([exited, delay(2000)]);
      }
    }
    rmSync(work, { recursive: true, force: true });
  }
}

await main();
