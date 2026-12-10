import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { collectCiAudioReferenceSnapshot } from './ci-audio-reference-snapshot';

async function main() {
  const target = readRoleplayCreationCiTarget(process.env);
  const name = 'rp_ref_ci_' + randomBytes(6).toString('hex');
  const admin = new Client(target);
  const config = { ...target, database: name };
  const reader = new Client(config);
  const writer = new Client(config);
  const scope = randomBytes(32).toString('hex');
  let created = false;
  try {
    await admin.connect();
    await admin.query('CREATE DATABASE "' + name + '" TEMPLATE template0');
    created = true;
    await reader.connect();
    await writer.connect();
    await writer.query(`
      CREATE TABLE public.roleplay_sessions (
        id text PRIMARY KEY, base_audio_url text, base_audio_path text, recorded_audio_url text
      );
      CREATE TABLE public.roleplay_scenarios (id text PRIMARY KEY, base_audio_url text);
      CREATE TABLE public.roleplay_responses (
        id text PRIMARY KEY, source_audio_url text, source_audio_path text,
        processed_audio_url text, processed_audio_path text
      );
      CREATE TABLE public.roleplay_audio_jobs (id text PRIMARY KEY, source_audio_path text);
    `);
    const collect = (afterCount?: () => Promise<void>) =>
      collectCiAudioReferenceSnapshot(reader, name, scope, 2, afterCount);
    const empty = await collect();
    assert.equal(empty.references.expectedCount, 0);
    assert.equal(empty.referencePages.length, 1);
    assert.deepEqual(empty.referencePages[0].rows, []);
    assert.equal(empty.referencePages[0].nextCursor, null);

    const origin = 'https://synthetic.example.invalid/storage/v1/object/';
    const url = origin + 'public/roleplay-audio/ci/base.mp3';
    const signed = origin + 'sign/roleplay-audio/ci/old.mp3?token=synthetic-only';
    await writer.query('INSERT INTO public.roleplay_sessions VALUES ($1,$2,$3,$4)',
      ['session', url, 'ci/base.mp3', url]);
    await writer.query('INSERT INTO public.roleplay_scenarios VALUES ($1,$2)', ['scenario', url]);
    await writer.query('INSERT INTO public.roleplay_responses VALUES ($1,$2,$3,$4,$5)',
      ['response', url, 'ci/source.webm', signed, 'ci/old.mp3']);
    await writer.query('INSERT INTO public.roleplay_audio_jobs VALUES ($1,$2)', ['job', 'ci/source.webm']);

    const original = await collect(async () => {
      // Commit a real concurrent update and insertion after the count query.
      assert.equal((await reader.query("SHOW transaction_read_only")).rows[0].transaction_read_only, 'on');
      await writer.query("UPDATE public.roleplay_responses SET processed_audio_path='ci/new.mp3' WHERE id='response'");
      await writer.query("INSERT INTO public.roleplay_audio_jobs VALUES ('new-job','ci/another.webm')");
    });
    assert.equal(original.references.expectedCount, 9);
    assert.equal(original.referencePages.length, 5);
    const rows = original.referencePages.flatMap(page => page.rows);
    assert.deepEqual(rows.map(row => row.kind), ['url','path','url','url','url','path','url','path','path']);
    assert.deepEqual(rows.map(row => row.value), [url,'ci/base.mp3',url,url,url,'ci/source.webm',signed,'ci/old.mp3','ci/source.webm']);
    assert.equal(new Set(rows.map(row => row.rowKey)).size, 9);
    for (const [i, page] of original.referencePages.entries()) {
      assert.equal(page.scopeId, scope);
      assert.equal(page.snapshotId, original.references.snapshotId);
      assert.equal(page.after, i === 0 ? null : original.referencePages[i-1].nextCursor);
      assert.equal(page.nextCursor, i === 4 ? null : page.rows[page.rows.length-1].rowKey);
    }
    assert.equal(original.referenceCoverageComplete, false);
    assert.equal(original.deletionAuthorized, false);
    assert.equal(original.mutationAuthorized, false);
    const fresh = await collect();
    assert.equal(fresh.references.expectedCount, 10);
    assert.equal(fresh.referencePages.length, 5); // exact multiple, no extra empty page
    assert.notEqual(fresh.references.snapshotId, original.references.snapshotId);
    const freshValues = fresh.referencePages.flatMap(page => page.rows.map(row => row.value));
    assert.ok(freshValues.includes('ci/new.mp3'));
    assert.ok(freshValues.includes('ci/another.webm'));
    assert.ok(!freshValues.includes('ci/old.mp3'));

    // A write attempted through the reader aborts the read-only transaction.
    await assert.rejects(collect(async () => {
      await reader.query("DELETE FROM public.roleplay_audio_jobs");
    }), /Reference snapshot unresolved/);
    assert.equal((await collect()).references.expectedCount, 10);

    // Out-of-bound/malformed data and schema drift cannot produce an empty
    // or partially successful snapshot. The reader remains reusable.
    await writer.query("UPDATE public.roleplay_sessions SET base_audio_path=repeat('x',8193)");
    await assert.rejects(collect(), /Reference snapshot unresolved/);
    await writer.query("UPDATE public.roleplay_sessions SET base_audio_path='ci/base.mp3'");
    await writer.query('ALTER TABLE public.roleplay_responses RENAME COLUMN processed_audio_url TO missing_audio_url');
    await assert.rejects(collect(), /Reference snapshot unresolved/);
    await writer.query('ALTER TABLE public.roleplay_responses RENAME COLUMN missing_audio_url TO processed_audio_url');
    await assert.rejects(collectCiAudioReferenceSnapshot(reader, name === 'rp_ref_ci_000000000000'
      ? 'rp_ref_ci_111111111111' : 'rp_ref_ci_000000000000', scope), /target mismatch/);
    assert.equal((await collect()).references.expectedCount, 10);
    console.log('Isolated reference snapshot verified: nine fields, stable concurrent reads, exact pagination, read-only guard, malformed data, missing schema and cleanup.');
  } finally {
    await Promise.allSettled([reader.end(), writer.end()]);
    try { if (created) await admin.query('DROP DATABASE "' + name + '"'); }
    finally { await admin.end(); }
  }
}
void main().catch(() => {
  console.error('Isolated reference snapshot verification failed.');
  process.exitCode = 1;
});
