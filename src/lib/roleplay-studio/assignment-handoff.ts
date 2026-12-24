import { parseEditorialRoleplayTopic } from '@/lib/roleplay-library-topics';
import type { RecoveryLease } from './recovery-storage-exclusive';

export type StudioTopicSelection = { topic: string; subtopic: string };
// Same-tab, in-memory handoff only. Never store clinical media in browser
// persistence, a URL, or a server cache. A full reload intentionally loses it.
export const STUDIO_HANDOFF_MAX_BYTES = 16 * 1024 * 1024;
const HANDOFF_TTL_MS = 5 * 60 * 1000;
let pending: { token: string; files: File[]; kind: 'zip' | 'wav'; topic: StudioTopicSelection | null; expiresAt: number; recoveryLease?: RecoveryLease } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function clearStudioHandoff(token?: string) {
  if (token !== undefined && pending?.token !== token) return;
  const lease = pending?.recoveryLease;
  pending = null;
  if (lease) {
    window.removeEventListener('pagehide', discardPendingLease);
    void lease.release().catch(console.error);
  }
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
}

// Experimental, same-document only. A pending package owns the reservation
// until the verified receiving form claims it. Replacement, expiry or exit
// releases unclaimed ownership. Never persist a lease or extend media TTL.
function discardPendingLease() {
  if (pending?.recoveryLease) clearStudioHandoff(pending.token);
}
export function attachStudioRecoveryLease(token: string, lease: RecoveryLease): boolean {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  if (!pending || pending.token !== token || pending.recoveryLease) return false;
  pending.recoveryLease = lease;
  window.addEventListener('pagehide', discardPendingLease);
  return true;
}
// Capture the exact pending reservation, not just its token: a late
// cancellation must never discard a newer staging of that same token.
export function captureStudioRecoveryDiscard(token: string): (() => boolean) | null {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  const entry = pending;
  const lease = entry?.recoveryLease;
  if (!entry || entry.token !== token || !lease) return null;
  return () => {
    if (pending !== entry || entry.recoveryLease !== lease) return false;
    clearStudioHandoff(token);
    return true;
  };
}

// Capture before asynchronous validation. A matching token alone is not
// proof that the same package and reservation survived that validation.
export function captureStudioRecoveryClaim(token: string): (() => RecoveryLease | null) | null {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  const entry = pending;
  const lease = entry?.recoveryLease;
  if (!entry || entry.token !== token || !lease) return null;
  return () => {
    if (pending !== entry || entry.recoveryLease !== lease) return null;
    return claimStudioRecoveryLease(token);
  };
}

/** Capture the exact media and reservation before asynchronous verification.
 * Accept at most once, without consuming a newer package that reused the
 * token. Transfer ownership and remove the pending entry synchronously. */
export function captureStudioHandoffConsumption(token: string, files: readonly File[], kind: 'zip' | 'wav') {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  const entry = pending;
  if (!entry || entry.token !== token || entry.kind !== kind ||
      entry.files.length !== files.length || entry.files.some((file,index)=>file !== files[index])) return null;
  const lease = entry.recoveryLease;
  const topic = entry.topic ? { ...entry.topic } : null;
  return () => {
    if (pending !== entry || entry.recoveryLease !== lease) return null;
    if (entry.expiresAt <= Date.now()) { clearStudioHandoff(token); return null; }
    if (entry.topic?.topic !== topic?.topic || entry.topic?.subtopic !== topic?.subtopic) return null;
    // Remove the lease before clearing so consumption transfers, rather
    // than releases, the verified recipient's ownership.
    if (lease) {
      delete entry.recoveryLease;
      window.removeEventListener('pagehide', discardPendingLease);
    }
    clearStudioHandoff(token);
    return { lease: lease ?? null, topic };
  };
}

export function claimStudioRecoveryLease(token: string): RecoveryLease | null {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  if (!pending || pending.token !== token || !pending.recoveryLease) return null;
  const lease = pending.recoveryLease;
  delete pending.recoveryLease;
  window.removeEventListener('pagehide', discardPendingLease);
  return lease;
}

export function stageStudioHandoff(token: string, file: File, topic?: StudioTopicSelection | null) {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(token) || file.size < 22 ||
      file.size > STUDIO_HANDOFF_MAX_BYTES || file.name !== 'roleplay-studio.zip') {
    throw new Error('Paquete temporal no válido o demasiado grande.');
  }
  stage(token, [file], 'zip', topic);
}

export function stageLocalWavHandoff(token: string, files: File[], topic?: StudioTopicSelection | null) {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(token) || files.length < 2 || files.length > 26 ||
      files[0].name !== 'manifest.json' || files[0].size < 1 || files[0].size > 1024 * 1024 ||
      files.slice(1).some((file, index) => file.name !== 'segment-' + String(index + 1).padStart(2, '0') + '.wav' ||
        file.type !== 'audio/wav' || file.size <= 44 || file.size > 15 * 1024 * 1024) ||
      files.reduce((sum, file) => sum + file.size, 0) > STUDIO_HANDOFF_MAX_BYTES) {
    throw new Error('Paquete WAV temporal no válido o demasiado grande.');
  }
  stage(token, files, 'wav', topic);
}

function stage(token: string, files: File[], kind: 'zip' | 'wav', topic?: StudioTopicSelection | null) {
  const selection = topic ? parseEditorialRoleplayTopic(topic.topic, topic.subtopic) : null;
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  if (pending?.token === token) {
    // A repeated click may update the editorial topic, but must not replace
    // the prepared media or extend its original lifetime.
    if (pending.kind !== kind || pending.files.length !== files.length ||
        pending.files.some((file, index) => file !== files[index])) {
      throw new Error('La referencia temporal ya corresponde a otro paquete.');
    }
    pending.topic = selection;
    return;
  }
  clearStudioHandoff();
  pending = { token, files: [...files], kind, topic: selection, expiresAt: Date.now() + HANDOFF_TTL_MS };
  timer = setTimeout(() => clearStudioHandoff(token), HANDOFF_TTL_MS);
}

export function peekStudioHandoff(token: string): File | null {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  return pending?.token === token && pending.kind === 'zip' ? pending.files[0] : null;
}

export function peekLocalWavHandoff(token: string): File[] | null {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  return pending?.token === token && pending.kind === 'wav' ? [...pending.files] : null;
}

/** Non-sensitive topic metadata shares the exact token and lifetime of the media. */
export function peekStudioHandoffTopic(token: string): StudioTopicSelection | null {
  if (pending && pending.expiresAt <= Date.now()) clearStudioHandoff();
  return pending?.token === token && pending.topic ? { ...pending.topic } : null;
}
