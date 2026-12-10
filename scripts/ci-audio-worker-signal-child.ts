import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { claimRoleplayAudioJob, completeRoleplayAudioJobIfLeaseOwned } from '../src/lib/roleplay-audio-worker-lease';
import { runRoleplayWorkerCycle } from '../src/lib/roleplay-audio-worker-polling';

// A fixture process, not the production worker entrypoint. No audio, Storage,
// runtime credentials, or deployment configuration are used here.
async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const database = process.env.CI_AUDIO_SIGNAL_DATABASE;
  const owner = process.env.CI_AUDIO_SIGNAL_OWNER;
  if (!database || !/^rp_worker_ci_[0-9a-f]{12}$/.test(database) ||
      (owner !== 'ci-signal-graceful' && owner !== 'ci-signal-crash') ||
      !process.send || !process.connected) throw new Error('Invalid signal fixture');

  const db = new PrismaClient({ adapter: new PrismaPg({ ...target, database, max: 2 }) });
  const stop = new AbortController();
  const notify = (message: string) => { process.send?.(message); };
  const onTerm = () => {
    if (!stop.signal.aborted) {
      stop.abort();
      notify('stopping');
    }
  };
  process.on('SIGTERM', onTerm);
  // Install the gate before notifying the parent, so IPC cannot be missed.
  const release = new Promise<void>(resolve => {
    process.once('message', message => {
      if (message === 'release') resolve();
      else process.exitCode = 1;
    });
  });
  const onDisconnect = () => { process.exit(1); };
  process.on('disconnect', onDisconnect);
  try {
    const identity = await db.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assert.equal(identity[0]?.name, database);
    while (!stop.signal.aborted) {
      const result = await runRoleplayWorkerCycle(stop.signal, {
        cleanup: async () => {},
        reconcile: async () => {},
        claim: () => claimRoleplayAudioJob(db, owner, 5),
        process: async job => {
          notify('claimed');
          await release;
          assert.equal(await db.$transaction(tx =>
            completeRoleplayAudioJobIfLeaseOwned(tx, job, owner, 'ci/signal-graceful.mp3')), true);
          notify('completed');
        },
      });
      if (result === 'idle' || result === 'stopped') break;
    }
  } finally {
    await db.$disconnect();
    process.off('SIGTERM', onTerm);
    process.off('disconnect', onDisconnect);
    if (process.connected) process.disconnect?.();
  }
}
void main().catch(() => {
  // Keep errors and connection details private.
  process.exitCode = 1;
  if (process.connected) process.disconnect?.();
});
