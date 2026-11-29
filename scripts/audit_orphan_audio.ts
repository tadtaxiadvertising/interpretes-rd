/**
 * Audits (and optionally removes) orphaned MP3 objects in the
 * `roleplay-audio` bucket: files under `responses/` whose path is not
 * referenced by any response or audio job.
 *
 * Dry-run by default. `--delete` alone is NOT enough: deletion also requires
 * ORPHAN_AUDIO_CONFIRM_DELETE=DELETE and an orphan count within
 * ORPHAN_AUDIO_MAX_DELETE (default 200). A malformed limit fails closed.
 *
 * Both `processed_audio_path` and `source_audio_path` are authoritative.
 * Candidates may upload audio/mpeg, which is stored as an MP3 source with
 * `audioStatus = READY` and no processed path. In-flight uploads are held by
 * `roleplay_audio_jobs.source_audio_path`. Deleting those objects would break
 * QA playback, so they are never considered orphans.
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import prisma from '../src/lib/prisma';
import {
  evaluateDeletionGuard,
  findOrphanMp3Paths,
  listMp3StoragePaths,
  type StorageLister,
} from '../src/lib/roleplay-audio-orphans';

const BUCKET = 'roleplay-audio';
const deleteMode = process.argv.includes('--delete');

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase env vars missing');
  const storage = createClient(url, key, { auth: { persistSession: false } });

  const [responses, jobs] = await Promise.all([
    prisma.roleplayResponse.findMany({
      select: { processedAudioPath: true, sourceAudioPath: true },
    }),
    prisma.roleplayAudioJob.findMany({
      select: { sourceAudioPath: true },
    }),
  ]);

  const referencedPaths = [
    ...responses.map((r) => r.processedAudioPath),
    ...responses.map((r) => r.sourceAudioPath),
    ...jobs.map((j) => j.sourceAudioPath),
  ];

  const list: StorageLister = (prefix, options) => storage.storage.from(BUCKET).list(prefix, options);
  const all = await listMp3StoragePaths(list);
  const orphans = findOrphanMp3Paths(all, referencedPaths);
  const guard = evaluateDeletionGuard({
    deleteMode,
    confirmation: process.env.ORPHAN_AUDIO_CONFIRM_DELETE,
    orphanCount: orphans.length,
    maxDeleteRaw: process.env.ORPHAN_AUDIO_MAX_DELETE,
  });

  console.log(JSON.stringify({
    mode: deleteMode ? 'delete' : 'dry-run',
    totalMp3Objects: all.length,
    referenced: referencedPaths.filter((p): p is string => !!p).length,
    orphans: orphans.length,
    sample: orphans.slice(0, 20),
    deletion: { allowed: guard.allowed, limit: guard.limit, reason: guard.reason },
  }, null, 2));

  if (deleteMode && !guard.allowed) {
    console.error(`Cleanup aborted: ${guard.reason}`);
    process.exitCode = 1;
    await prisma.$disconnect();
    return;
  }

  if (deleteMode && orphans.length > 0) {
    const { error } = await storage.storage.from(BUCKET).remove(orphans);
    console.log(JSON.stringify({ deleted: orphans.length, error: error?.message ?? null }));
  }

  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
