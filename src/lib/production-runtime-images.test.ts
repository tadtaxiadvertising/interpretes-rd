import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dockerfiles = {
  frontend: readFileSync('Dockerfile', 'utf8'),
  api: readFileSync('Dockerfile.api', 'utf8'),
  worker: readFileSync('Dockerfile.worker', 'utf8'),
};

const removeBuildPackageManager =
  'rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx';

describe('production runtime images', () => {
  it.each(Object.entries(dockerfiles))('%s removes npm and npx after build-time installs', (component, dockerfile) => {
    const runnerMarker = component === 'frontend'
      ? 'FROM node:22-alpine AS runner'
      : component === 'api'
        ? 'FROM node:22-alpine AS runner'
        : 'FROM node:22-alpine AS runner';
    const runner = dockerfile.split(runnerMarker)[1];
    expect(runner, `${component} runner stage is present`).toBeTruthy();
    expect(runner).toContain(removeBuildPackageManager);
    if (component !== 'frontend') {
      expect(runner?.indexOf('npm ci')).toBeGreaterThanOrEqual(0);
      expect(runner?.indexOf(removeBuildPackageManager)).toBeGreaterThan(runner?.indexOf('npm ci') ?? -1);
    }
    expect(runner).toMatch(/CMD\s+\["node"/);
  });

  it.each(['Dockerfile', 'Dockerfile.api', 'Dockerfile.worker'] as const)('%s upgrades patched Alpine BusyBox packages in the runner', (file) => {
    const dockerfile = dockerfiles[file === 'Dockerfile' ? 'frontend' : file === 'Dockerfile.api' ? 'api' : 'worker'];
    const runner = dockerfile.split('FROM node:22-alpine AS runner')[1];
    expect(runner).toContain('apk upgrade --no-cache busybox busybox-binsh ssl_client');
  });

  it('upgrades patched Alpine BusyBox packages in each frontend build stage', () => {
    const stages = [...dockerfiles.frontend.matchAll(/^FROM\s+.+?\s+AS\s+(\w+)\s*$/gm)];
    for (const stageName of ['deps', 'builder']) {
      const stage = stages.findIndex((match) => match[1] === stageName);
      expect(stage, `${stageName} stage exists`).toBeGreaterThanOrEqual(0);
      const start = stages[stage]?.index ?? 0;
      const end = stages[stage + 1]?.index ?? dockerfiles.frontend.length;
      expect(dockerfiles.frontend.slice(start, end)).toContain('apk upgrade --no-cache busybox busybox-binsh ssl_client');
    }
  });
});
