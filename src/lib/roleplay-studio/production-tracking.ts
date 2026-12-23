import { fingerprintLocalMedia } from './long-media';
import { STUDIO_MAX_EDITOR_SEGMENTS, type StudioDraftSegment } from './draft';
import { STUDIO_RECOVERY_KEY, updateRecoveryProduction, type RecoveryProductionReceipt } from './recovery';
import { commitRecoverySnapshot } from './recovery-storage';
import { STUDIO_RECOVERY_CANDIDATE_KEY } from './recovery-migration-candidate';
type RecoveryKey = typeof STUDIO_RECOVERY_KEY | typeof STUDIO_RECOVERY_CANDIDATE_KEY;
import type { RecoveryLease } from './recovery-storage-exclusive';

export type ProductionStatus = 'transferred' | 'verified' | 'unconfirmed' | 'created';
const MAX_RECORDS = STUDIO_MAX_EDITOR_SEGMENTS;
const fingerprints = new WeakMap<File, Promise<string>>();
const records = new Map<string, ProductionStatus>();
let transfer: { token: string; key: string; recoveryStorageKey: RecoveryKey; expectedBackup?: string; backupUnavailable?: boolean; commitSnapshot?: RecoveryLease['commit'] } | null = null;

/** Advisory identity only: sampled source fingerprint plus ordered editorial fields.
 * Never used as authentication, integrity verification or server idempotency. */
export async function studioProductionKey(source: File, turns: readonly StudioDraftSegment[], mode: 'wav' | 'mp3') {
  // Fail before reading media if the browser cannot compute the package digest.
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('Seguimiento local requiere HTTPS o localhost.');
  let fingerprint = fingerprints.get(source);
  if (!fingerprint) {
    fingerprint = fingerprintLocalMedia(source);
    fingerprints.set(source, fingerprint);
    void fingerprint.catch(() => { if (fingerprints.get(source) === fingerprint) fingerprints.delete(source); });
  }
  const hash = await fingerprint;
  const canonical = [...turns].sort((a,b)=>a.start-b.start).map(t=>[
    t.start,t.end,t.title,t.scriptPrompt,t.responseLimit,t.speakerRole,t.language,
    t.ranges?.map(r=>[r.start,r.end]) ?? null,
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([hash,mode,canonical])));
  return Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
}

function record(key: string, status: ProductionStatus) {
  records.delete(key);
  records.set(key,status);
  if (records.size > MAX_RECORDS) records.delete(records.keys().next().value!);
}
export function productionStatus(key: string): ProductionStatus | undefined { return records.get(key); }

/** Advisory status for the exact currently tracked transfer, not a recipient
 * identity or server-side proof of a duplicate. */
export function productionStatusForTransfer(token: string): ProductionStatus | undefined {
  return transfer?.token === token ? records.get(transfer.key) : undefined;
}

export function restoreProductionReceipts(receipts: readonly RecoveryProductionReceipt[]) {
  for (const {key,status} of receipts) {
    if (records.get(key) !== 'created') record(key,status);
  }
}
export function productionReceipts(keys: Iterable<string>): RecoveryProductionReceipt[] {
  const result: RecoveryProductionReceipt[] = [];
  for (const key of new Set(keys)) {
    const status = records.get(key);
    if (status === 'unconfirmed' || status === 'created') result.push({key,status});
  }
  return result.slice(-MAX_RECORDS);
}

export function trackProductionTransfer(token: string, key: string, expectedBackup?: string, commitSnapshot?: RecoveryLease['commit'], recoveryStorageKey: RecoveryKey = STUDIO_RECOVERY_KEY) {
  if (!/^[a-f0-9]{64}$/.test(key)) return;
  if (recoveryStorageKey === STUDIO_RECOVERY_CANDIDATE_KEY && (!commitSnapshot || expectedBackup === undefined)) throw new Error('El respaldo aislado requiere un escritor exclusivo.');
  if (transfer?.token === token) {
    // Repeated navigation must not re-arm an invalidated backup or change
    // the package associated with an already tracked reference.
    if (transfer.key !== key || transfer.recoveryStorageKey !== recoveryStorageKey) throw new Error('La referencia de producción ya corresponde a otro paquete.');
    return;
  }
  transfer = {token,key,expectedBackup,commitSnapshot,recoveryStorageKey};
  // Do not erase a previous confirmed or uncertain creation merely because
  // someone opens another assignment form for the same package.
  if (!records.has(key)) record(key,'transferred');
}

// Only the lease-bound path uses this check. A conventional writer can
// bypass Web Locks; once a conflict is observed, never re-arm the receipt
// writer, even if the previous bytes subsequently reappear.
export function productionRecoveryStorageKey(token: string): RecoveryKey | undefined {
  return transfer?.token === token ? transfer.recoveryStorageKey : undefined;
}

export function protectedProductionBackupMatches(token: string): boolean {
  if (transfer?.token !== token || !transfer.commitSnapshot || transfer.backupUnavailable) return false;
  if (transfer.expectedBackup === undefined) return true; // receipt already finalized
  try {
    if (localStorage.getItem(transfer.recoveryStorageKey) === transfer.expectedBackup) return true;
  } catch { /* storage unavailable: fail closed */ }
  transfer.expectedBackup = undefined;
  transfer.backupUnavailable = true;
  return false;
}

export function advanceProductionTransfer(token: string, status: Exclude<ProductionStatus,'transferred'>) {
  if (transfer?.token !== token) return;
  const key = transfer.key;
  const previous = records.get(key);
  if (status === 'verified') {
    if (previous !== 'created' && previous !== 'unconfirmed') record(key,status);
    return;
  }
  const durableStatus = previous === 'created' ? 'created' : status;
  record(key,durableStatus);
  if (transfer.backupUnavailable) return 'backup-changed' as const;
  if (transfer.expectedBackup === undefined) return;
  try {
    if (localStorage.getItem(transfer.recoveryStorageKey) !== transfer.expectedBackup) throw new Error('Backup changed');
    const updated = updateRecoveryProduction(transfer.expectedBackup,{key,status:durableStatus});
    // Experimental callers may supply an exact lease-bound writer. A
    // released lease must never fall back to an unprotected mutation.
    const commit = transfer.commitSnapshot ?? commitRecoverySnapshot;
    if (commit(transfer.expectedBackup, updated).status !== 'saved') throw new Error('Backup changed or lease released');
    transfer.expectedBackup = status === 'created' ? undefined : updated;
    return 'saved' as const;
  } catch {
    // Never recreate a deleted backup or overwrite another tab's work.
    transfer.expectedBackup = undefined;
    transfer.backupUnavailable = true;
    return 'backup-changed' as const;
  }
}
