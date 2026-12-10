// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { readRoleplayCreationCiTarget } from '../../../scripts/roleplay-creation-ci-target.mjs';
import { collectCiAudioReferenceSnapshot } from '../../../scripts/ci-audio-reference-snapshot';
import { inspectAudioStorageInventory } from './audio-storage-inventory-evidence';
import { classifyAudioOrphanReview, type AudioOrphanObservation } from './audio-orphan-review';

// Explicit opt-in only in the isolated PostgreSQL workflow step. The existing
// CI target guard additionally rejects non-local/non-test database targets.
describe.skipIf(process.env.CI_AUDIO_REFERENCE_REHEARSAL !== 'true')('isolated relational and synthetic object reconciliation', () => {
  it('preserves referenced attempts and never promotes partial evidence to deletion authority', async () => {
    const config = readRoleplayCreationCiTarget(process.env);
    const name = 'rp_ref_ci_' + randomBytes(6).toString('hex');
    const admin = new Client(config);
    const reader = new Client({ ...config, database: name });
    const writer = new Client({ ...config, database: name });
    const scopeId = randomBytes(32).toString('hex');
    const origin = 'https://synthetic.example.invalid';
    const sourcePath = 'ci/response.webm';
    const candidatePath = 'ci/response.11111111-1111-4111-8111-111111111111.mp3';
    const publishedPath = 'ci/response.22222222-2222-4222-8222-222222222222.mp3';
    const signed = origin + '/storage/v1/object/sign/roleplay-audio/' + candidatePath + '?token=synthetic-private-token';
    const now = Date.UTC(2026, 11, 10, 12);
    let created = false;
    try {
      await admin.connect();
      await admin.query('CREATE DATABASE "' + name + '" TEMPLATE template0');
      created = true;
      await reader.connect();
      await writer.connect();
      await writer.query(`
        CREATE TABLE public.roleplay_sessions (id text PRIMARY KEY, base_audio_url text, base_audio_path text, recorded_audio_url text);
        CREATE TABLE public.roleplay_scenarios (id text PRIMARY KEY, base_audio_url text);
        CREATE TABLE public.roleplay_responses (id text PRIMARY KEY, source_audio_url text, source_audio_path text, processed_audio_url text, processed_audio_path text);
        CREATE TABLE public.roleplay_audio_jobs (id text PRIMARY KEY, source_audio_path text);
      `);
      await writer.query('INSERT INTO public.roleplay_responses (id, source_audio_path, processed_audio_url, processed_audio_path) VALUES ($1,$2,$3,$4)',
        ['response', sourcePath, signed, candidatePath]);
      await writer.query('INSERT INTO public.roleplay_audio_jobs VALUES ($1,$2)', ['job', sourcePath]);
      const first = await collectCiAudioReferenceSnapshot(reader, name, scopeId, 2, async () => {
        await writer.query('UPDATE public.roleplay_responses SET processed_audio_url=NULL, processed_audio_path=$1', [publishedPath]);
      });
      const second = await collectCiAudioReferenceSnapshot(reader, name, scopeId, 2);
      const review = (snapshot: typeof first, omitCandidate = false) => {
        const objects = { scopeId, snapshotId: randomBytes(32).toString('hex'), expectedCount: omitCandidate ? 2 : 3 };
        const paths = (omitCandidate ? [sourcePath, publishedPath] : [sourcePath, candidatePath, publishedPath]).sort();
        const result = inspectAudioStorageInventory({
          projectOrigin: origin, candidatePath, sourcePath, publishedPath, objects,
          objectPages: [{ ...objects, after: null, nextCursor: null, rows: paths.map(path => ({ path })) }],
          references: snapshot.references, referencePages: snapshot.referencePages,
        });
        return result;
      };
      const old = review(first);
      const fresh = review(second);
      expect(old).toMatchObject({ status: 'CONSISTENT', referenceRows: 4, referenceCount: 2, candidatePresent: true });
      expect(fresh).toMatchObject({ status: 'CONSISTENT', referenceRows: 3, referenceCount: 0, candidatePresent: true });
      expect(review(first, true)).toMatchObject({ status: 'CONSISTENT', candidatePresent: false, referenceCount: 2 });
      expect(JSON.stringify([old, fresh])).not.toMatch(/synthetic|token|ci\/|11111111/);
      if (old.status !== 'CONSISTENT' || fresh.status !== 'CONSISTENT') throw new Error('Expected coherent fixture evidence');

      type CoherentEvidence = Extract<ReturnType<typeof inspectAudioStorageInventory>, { status: 'CONSISTENT' }>;
      const observation = (snapshot: typeof first, evidence: CoherentEvidence, observedAtMs: number): AudioOrphanObservation => ({
        scopeId, bucket: 'roleplay-audio', observedAtMs,
        // Fixture inventory and the narrow relational snapshot are NOT
        // authority for global coverage, even after structural validation.
        inventoryComplete: false, referenceCoverageComplete: snapshot.referenceCoverageComplete,
        writersQuiesced: false, uncertainOperations: true,
        object: { path: candidatePath, version: 'synthetic-v1', sizeBytes: 123, updatedAtMs: now - 48 * 3600000 },
        referenceCount: evidence.referenceCount, sourcePath, sourcePresent: evidence.sourcePresent,
        jobStatus: 'COMPLETED', responseStatus: 'READY', responseSourcePath: sourcePath,
        publishedPath, publishedPresent: evidence.publishedPresent,
      });
      const protectedResult = classifyAudioOrphanReview(observation(first, old, now - 3600000), observation(second, fresh, now), now);
      expect(protectedResult).toEqual({ status: 'REFERENCED', deletionAuthorized: false, mutationAuthorized: false });
      const unresolved = classifyAudioOrphanReview(observation(second, fresh, now - 3600000), observation(second, fresh, now), now);
      expect(unresolved).toEqual({ status: 'UNRESOLVED', deletionAuthorized: false, mutationAuthorized: false });

      // A legacy URL outside the verified scope must block the entire batch.
      await writer.query('UPDATE public.roleplay_responses SET processed_audio_url=$1',
        ['https://different.example.invalid/storage/v1/object/public/roleplay-audio/ci/response.mp3']);
      const ambiguous = await collectCiAudioReferenceSnapshot(reader, name, scopeId, 2);
      expect(review(ambiguous)).toEqual({ status: 'UNRESOLVED', deletionAuthorized: false, mutationAuthorized: false });
    } finally {
      await Promise.allSettled([reader.end(), writer.end()]);
      try { if (created) await admin.query('DROP DATABASE "' + name + '"'); }
      finally { await admin.end(); }
    }
  }, 30000);
});
