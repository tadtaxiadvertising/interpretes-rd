import { createClient } from '@supabase/supabase-js';
import { getSupabaseServiceRoleKey } from '@/lib/supabase/admin';
import { randomUUID } from 'crypto';
import { ROLEPLAY_RESPONSE_MAX_DURATION_SEC } from '@/lib/roleplay-limits';
import { BILINGUAL_OPENING_BUCKET, isCanonicalBilingualOpeningPath } from '@/lib/roleplay/bilingual-opening';
import { requireBilingualOpeningBucket } from '@/lib/roleplay/bilingual-opening-bucket';
import { isPrivateClinicalReference, privateClinicalObjectPath } from '@/lib/roleplay/private-clinical-reference';
import { requirePrivateRoleplayAudioBucket } from '@/lib/roleplay/private-audio-bucket-readiness';
import { matchesExpectedAudioSize } from '@/lib/roleplay/upload-size-evidence';

// The Supabase admin client is created lazily on first use. Creating it (and
// validating env) at module load time made the module crash during the
// Next.js build's "collecting page data" phase (CI has no Supabase env).
let supabaseAdmin: ReturnType<typeof createClient> | null = null;

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = getSupabaseServiceRoleKey();

  if (!url || !key) {
    throw new Error('Supabase configuration missing for Roleplay');
  }

  if (!supabaseAdmin) {
    supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });
  }

  return supabaseAdmin;
}

const BUCKET = 'roleplay-audio';
const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15 MB
const ALLOWED_MIME_TYPES = [
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/webm;codecs=pcm',
  'audio/mp4',
  'audio/ogg',
  'audio/mpeg',
];

const DURATION_LIMIT_SECONDS = ROLEPLAY_RESPONSE_MAX_DURATION_SEC;

export interface SignedUploadResponse {
  uploadUrl: string;
  token: string;
  path: string;
  expiresIn: number;
}

export interface AudioValidationResult {
  valid: boolean;
  normalizedMime?: string;
  extension?: string;
  error?: string;
}

export function validateAudioMetadata(mimeType: string, size: number): AudioValidationResult {
  if (!Number.isSafeInteger(size) || size <= 0) return { valid: false, error: 'File is empty or has an invalid size' };
  if (size > MAX_FILE_SIZE) return { valid: false, error: 'File exceeds 15 MB limit' };
  const normalizedMime = normalizeMimeType(mimeType);
  if (!ALLOWED_MIME_TYPES.includes(normalizedMime)) return { valid: false, error: `MIME type ${mimeType} not allowed` };
  return { valid: true, normalizedMime, extension: mimeToExtension(normalizedMime) };
}

export function validateAudioFile(file: File): AudioValidationResult {
  return validateAudioMetadata(file.type, file.size);
}

function normalizeMimeType(mime: string): string {
  const normalized = mime.trim().toLowerCase();
  // Only explicitly supported WebM codec parameters are accepted. Prefix
  // matching also accepted arbitrary values such as audio/webm-malicious.
  if (normalized === 'audio/webm' || normalized === 'audio/webm;codecs=opus' || normalized === 'audio/webm;codecs=pcm') return 'audio/webm';
  if (normalized === 'audio/mp4') return 'audio/mp4';
  if (normalized === 'audio/ogg') return 'audio/ogg';
  if (normalized === 'audio/mpeg') return 'audio/mpeg';
  return normalized;
}

function mimeToExtension(mime: string): string {
  switch (mime) {
    case 'audio/webm': return 'webm';
    case 'audio/mp4': return 'mp4';
    case 'audio/ogg': return 'ogg';
    case 'audio/mpeg': return 'mp3';
    default: return 'webm';
  }
}

function assertStoragePathSegment(value: string, field: string): void {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(value)) {
    throw new Error(`Invalid ${field} for Roleplay audio storage`);
  }
}

export function getBaseAudioPath(sessionId: string, extension: string): string {
  assertStoragePathSegment(sessionId, 'session ID');
  assertStoragePathSegment(extension, 'extension');
  return `base/${sessionId}.${extension}`;
}

export function getResponseAudioPath(sessionId: string, extension: string): string {
  assertStoragePathSegment(sessionId, 'session ID');
  assertStoragePathSegment(extension, 'extension');
  return `responses/${sessionId}/${randomUUID()}.${extension}`;
}

export async function createSignedUploadUrl(
  sessionId: string,
  mimeType: string,
  isBaseAudio: boolean = false
): Promise<SignedUploadResponse> {
  const validation = validateAudioMetadata(mimeType, 1);
  if (!validation.valid || !validation.extension) {
    throw new Error(validation.error || 'Invalid MIME type');
  }

  const path = isBaseAudio
    ? getBaseAudioPath(sessionId, validation.extension)
    : getResponseAudioPath(sessionId, validation.extension);

  const { data, error } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .createSignedUploadUrl(path);

  if (error) {
    throw new Error('Failed to create signed upload URL');
  }

  return {
    uploadUrl: data.signedUrl,
    token: data.token,
    path: data.path,
    expiresIn: 60 * 60, // 1 hour
  };
}

export async function createSignedResponseUploadUrl(
  sessionId: string,
  scenarioId: string,
  mimeType: string
): Promise<{ token: string; path: string; expiresIn: number }> {
  assertStoragePathSegment(sessionId, 'session ID');
  assertStoragePathSegment(scenarioId, 'scenario ID');
  const validation = validateAudioMetadata(mimeType, 1);
  if (!validation.valid || !validation.extension) {
    throw new Error(validation.error || 'Invalid MIME type');
  }

  // Each attempt gets an immutable, scenario-scoped object key. The browser
  // uploads directly to Storage; the application server never buffers audio.
  const path = `responses/${sessionId}/${scenarioId}/${randomUUID()}.${validation.extension}`;
  const { data, error } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .createSignedUploadUrl(path);

  if (error) throw new Error('Unable to authorize audio upload');
  return { token: data.token, path: data.path, expiresIn: 60 * 60 };
}

/**
 * Staged opening upload capability. Caller must first authenticate the owner,
 * verify the required/pending opening and apply admission limits.
 * No route calls this yet.
 */
export async function createSignedBilingualOpeningUploadUrl(
  sessionId: string, mimeType: string, size: number,
  reservePath?: (path: string) => Promise<void>,
): Promise<{ token: string; path: string }> {
  assertStoragePathSegment(sessionId, 'session ID');
  const validation = validateAudioMetadata(mimeType, size);
  if (!validation.valid || !validation.extension) throw new Error('Invalid opening audio metadata');
  const path = `openings/${sessionId}/${randomUUID()}.${validation.extension}`;
  // Reject an unsafe or unavailable bucket before reserving a path.
  const storage = getSupabaseAdmin().storage;
  await requireBilingualOpeningBucket(storage);
  // Persist the reservation BEFORE issuing a capability in the staged service.
  if (reservePath) await reservePath(path);
  try {
    const { data, error } = await storage.from(BILINGUAL_OPENING_BUCKET)
      .createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.token || data.path !== path) throw new Error('Invalid upload capability');
    return { token: data.token, path };
  } catch {
    throw new Error('Unable to authorize opening audio upload');
  }
}

/** Server-only opening playback. Never fall back to the historical bucket. */
export async function getSignedBilingualOpeningAudioUrl(path: string, expiresIn = 60 * 60): Promise<string> {
  if (!isCanonicalBilingualOpeningPath(path, path.split('/')[1] ?? '') ||
      !Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 3600) throw new Error('Invalid opening playback request');
  try {
    const storage = getSupabaseAdmin().storage;
    await requireBilingualOpeningBucket(storage);
    const { data, error } = await storage.from(BILINGUAL_OPENING_BUCKET).createSignedUrl(path, expiresIn);
    if (error || !data?.signedUrl) throw new Error();
    return data.signedUrl;
  } catch {
    throw new Error('Unable to authorize opening audio playback');
  }
}

export async function confirmUpload(path: string, maxSizeBytes?: number, expectedSizeBytes?: number): Promise<string> {
  // Signing a URL alone does not prove that the upload exists. Verify the
  // stored object before marking a session as ready for playback.
  const { data: objectInfo, error: infoError } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .info(path);
  if (infoError || !objectInfo) {
    throw new Error('Roleplay audio object was not uploaded or is inaccessible');
  }
  // An uncertain upload is evidence only if its exact declared size matches.
  // Reject without deleting on this path: an ambiguous operation is not
  // authority to remove a potentially valid recording.
  if (expectedSizeBytes !== undefined && !matchesExpectedAudioSize(
    objectInfo.metadata?.size ?? objectInfo.metadata?.contentLength,
    expectedSizeBytes, Math.min(maxSizeBytes ?? MAX_FILE_SIZE, MAX_FILE_SIZE)
  )) {
    throw new Error('Uploaded audio size does not match the expected recording');
  }
  if (maxSizeBytes !== undefined && expectedSizeBytes === undefined) {
    const metadata = objectInfo.metadata;
    const rawSize = metadata?.size ?? metadata?.contentLength;
    const actualSize = typeof rawSize === 'number' ? rawSize : Number(rawSize);
    if (!Number.isFinite(actualSize) || actualSize <= 0 || actualSize > maxSizeBytes) {
      // A signed upload token cannot enforce the application's declared size.
      // Remove rejected objects immediately so oversized uploads do not linger
      // in the Free-tier bucket or become accidental orphaned recordings.
      const { error: cleanupError } = await getSupabaseAdmin().storage
        .from(BUCKET)
        .remove([path]);
      if (cleanupError) {
        console.error('Failed to remove rejected Roleplay audio object:', 'StorageError');
      }
      throw new Error('Uploaded audio size is invalid or exceeds the allowed limit');
    }
  }
  const { data, error } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .createSignedUrl(path, 60 * 60 * 24 * 7); // 7 days - for base audio / admin review

  if (error) {
    throw new Error('Failed to create signed URL');
  }

  return data.signedUrl;
}

export async function getPlaybackUrl(path: string): Promise<string> {
  const { data, error } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .createSignedUrl(path, 60 * 60); // 1 hour - for candidate playback during roleplay

  if (error) {
    throw new Error('Failed to create signed URL');
  }

  return data.signedUrl;
}

export async function getValidationUrl(path: string): Promise<string> {
  const { data, error } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .createSignedUrl(path, 15 * 60); // 15 minutes - for invite validation

  if (error) {
    throw new Error('Failed to create signed URL');
  }

  return data.signedUrl;
}

export async function getAdminReviewUrl(path: string): Promise<string> {
  if (isPrivateClinicalReference(path)) return getSignedPrivateClinicalUrl(path, 3600);
  const { data, error } = await getSupabaseAdmin().storage
    .from(BUCKET)
    .createSignedUrl(path, 60 * 60 * 24); // 24 hours - for QA review

  if (error) {
    throw new Error('Failed to create signed URL');
  }

  return data.signedUrl;
}

export async function deleteAudio(path: string): Promise<void> {
  await getSupabaseAdmin().storage.from(BUCKET).remove([path]);
}

async function getSignedPrivateClinicalUrl(reference: string, expiresIn: number): Promise<string> {
  const path = privateClinicalObjectPath(reference);
  if (!path || !Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 3600) {
    throw new Error('Invalid private clinical playback request');
  }
  try {
    const storage = getSupabaseAdmin().storage;
    const bucket = await requirePrivateRoleplayAudioBucket(storage);
    const { data, error } = await storage.from(bucket).createSignedUrl(path, expiresIn);
    if (error || !data?.signedUrl) throw new Error();
    return data.signedUrl;
  } catch {
    throw new Error('Unable to authorize private clinical playback');
  }
}

export async function getSignedAudioUrl(path: string, expiresIn: number = 60 * 60): Promise<string> {
  if (isPrivateClinicalReference(path)) return getSignedPrivateClinicalUrl(path, expiresIn);
  const { data, error } = await getSupabaseAdmin().storage.from(BUCKET).createSignedUrl(path, expiresIn);
  if (error) throw new Error('Failed to create signed URL');
  return data.signedUrl;
}

export function getDurationLimit(): number {
  return DURATION_LIMIT_SECONDS;
}

export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}
