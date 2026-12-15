import { normalizeRecoveryCandidate, STUDIO_RECOVERY_CANDIDATE_LOCK, STUDIO_RECOVERY_CANDIDATE_KEY, type SourceIdentity } from './recovery-migration-candidate';
import { commitRecoverySlot } from './recovery-storage';

export const STUDIO_RECOVERY_ARCHIVE_MAX_BYTES = 4 * 1024 * 1024;

type Result = 'saved' | 'occupied' | 'changed' | 'invalid' | 'busy' | 'unsupported' | 'cancelled';

/** Restore a reviewed portable recovery archive to an empty candidate slot.
 * Never overwrite another project, fall back to V1, or restore the editor
 * automatically. The caller owns consent and the source identity. */
export async function restoreRecoveryArchive(
  raw: string,
  source: SourceIdentity,
  stillCurrent: () => boolean,
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
): Promise<Result> {
  if(!locks)return 'unsupported';
  let normalized:string;
  try {normalized=normalizeRecoveryCandidate(raw,source);}
  catch {return 'invalid';}
  return locks.request(STUDIO_RECOVERY_CANDIDATE_LOCK,{mode:'exclusive',ifAvailable:true},(lock):Result=>{
    if(!lock)return 'busy';
    if(!stillCurrent())return 'cancelled';
    return commitRecoverySlot(STUDIO_RECOVERY_CANDIDATE_KEY,null,normalized).status==='saved'?'saved':'occupied';
  });
}

/** Delete only the exact reviewed candidate, under the same lock used by
 * editing and migration. The operator must already have verified an archive.
 * No V1 mutation and no automatic reattempt after a conflict. */
export async function removeReviewedRecoveryCandidate(
  reviewed: string,
  source: SourceIdentity,
  verifiedArchive: string,
  stillCurrent: () => boolean,
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
): Promise<Result> {
  if(!locks)return 'unsupported';
  try {
    if(normalizeRecoveryCandidate(reviewed,source)!==normalizeRecoveryCandidate(verifiedArchive,source))return 'invalid';
  } catch {return 'invalid';}
  return locks.request(STUDIO_RECOVERY_CANDIDATE_LOCK,{mode:'exclusive',ifAvailable:true},(lock):Result=>{
    if(!lock)return 'busy';
    if(!stillCurrent())return 'cancelled';
    return commitRecoverySlot(STUDIO_RECOVERY_CANDIDATE_KEY,reviewed,null).status==='saved'?'saved':'changed';
  });
}


/** Explicit privacy-only removal. Unlike normal archive-backed removal, this
 * permits incompatible or damaged data and does not require the original audio.
 * The caller must obtain separate irreversible-loss consent for these bytes.
 * No raw data is exported, interpreted, or logged. Never mutate V1. */
export async function removeRecoveryCandidateForPrivacy(
  reviewed: string,
  stillCurrent: () => boolean,
  locks: LockManager | null = typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
): Promise<Result> {
  if(!locks)return 'unsupported';
  return locks.request(STUDIO_RECOVERY_CANDIDATE_LOCK,{mode:'exclusive',ifAvailable:true},(lock):Result=>{
    if(!lock)return 'busy';
    if(!stillCurrent())return 'cancelled';
    return commitRecoverySlot(STUDIO_RECOVERY_CANDIDATE_KEY,reviewed,null).status==='saved'?'saved':'changed';
  });
}
