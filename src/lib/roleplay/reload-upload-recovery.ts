import { ROLEPLAY_RESPONSE_MAX_DURATION_SEC } from '../roleplay-limits';

export type UploadRecovery = Readonly<{
  userId: string; sessionId: string; scenarioId: string; path: string;
  size: number; durationSec: number; createdAt: number;
}>;
type RecoveryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const UPLOAD_RECOVERY_KEY = 'roleplay-upload-recovery-v1';
const ttl = 30 * 60 * 1000;
const fields = ['userId','sessionId','scenarioId','path','size','durationSec','createdAt'];

function valid(value: unknown, now: number): value is UploadRecovery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as UploadRecovery;
  if (Object.keys(r).length !== fields.length || !fields.every(key => Object.hasOwn(r, key))) return false;
  const segment = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v);
  if (typeof r.userId !== 'string' || !r.userId || r.userId.length > 256 ||
      !segment(r.sessionId) || !segment(r.scenarioId) || typeof r.path !== 'string') return false;
  const match = /^responses\/([^/]+)\/([^/]+)\/[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(webm|mp4|ogg|mp3)$/i.exec(r.path);
  return !!match && match[0] === r.path && match[1] === r.sessionId && match[2] === r.scenarioId &&
    Number.isSafeInteger(r.size) && r.size > 0 && r.size <= 15*1024*1024 &&
    Number.isSafeInteger(r.durationSec) && r.durationSec >= 0 && r.durationSec <= ROLEPLAY_RESPONSE_MAX_DURATION_SEC &&
    Number.isSafeInteger(r.createdAt) && Number.isSafeInteger(now) && r.createdAt > 0 &&
    r.createdAt <= now && now-r.createdAt <= ttl;
}

export function readUploadRecovery(storage: RecoveryStorage | null, userId: string | null,
  sessionId: string, scenarioId: string, now = Date.now()): UploadRecovery | null {
  try {
    if (!storage || !userId) return null;
    const raw = storage.getItem(UPLOAD_RECOVERY_KEY);
    if (!raw) return null;
    if (raw.length > 2048) { storage.removeItem(UPLOAD_RECOVERY_KEY); return null; }
    const parsed: unknown = JSON.parse(raw);
    if (!valid(parsed, now)) { storage.removeItem(UPLOAD_RECOVERY_KEY); return null; }
    return parsed.userId === userId && parsed.sessionId === sessionId && parsed.scenarioId === scenarioId
      ? parsed : null;
  } catch { return null; }
}

export function saveUploadRecovery(storage: RecoveryStorage | null, recovery: UploadRecovery, now = Date.now()): void {
  try {
    if (valid(recovery, now)) storage?.setItem(UPLOAD_RECOVERY_KEY, JSON.stringify(recovery));
  } catch { /* Storage disabled: normal in-memory recovery still works. */ }
}

export function clearUploadRecovery(storage: RecoveryStorage | null, userId: string | null,
  sessionId: string, scenarioId: string, path?: string): void {
  try {
    const current = readUploadRecovery(storage, userId, sessionId, scenarioId);
    if (current && (path === undefined || current.path === path)) storage?.removeItem(UPLOAD_RECOVERY_KEY);
  } catch { /* Never block a confirmed recording on browser storage. */ }
}

export function tabRecoveryStorage(): RecoveryStorage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; }
  catch { return null; }
}


type RecoverySession = Readonly<{
  id: string;
  status: string;
  openingPlaybackLocked?: boolean;
  currentScenarioIndex: number;
  scenarios: readonly { id: string; responses?: readonly unknown[] }[];
}>;

/** Only offer a hint after an authorized session read, never as proof of
 * opening completion or permission. In bilingual mode the caller must first
 * finish the opening flow and refresh the authoritative session. */
export function readActiveUploadRecovery(storage: RecoveryStorage | null, userId: string | null,
  sessionId: string, session: RecoverySession | null, expectedIndex: number, now = Date.now()): UploadRecovery | null {
  if (!session || session.id !== sessionId ||
      !['STARTED', 'IN_PROGRESS'].includes(session.status) ||
      (session.openingPlaybackLocked !== undefined && session.openingPlaybackLocked !== false) ||
      !Number.isSafeInteger(expectedIndex) || expectedIndex < 0 ||
      session.currentScenarioIndex !== expectedIndex || !Array.isArray(session.scenarios)) return null;
  const scenario = session.scenarios[expectedIndex];
  if (!scenario || !Array.isArray(scenario.responses) || scenario.responses.length !== 0) return null;
  return readUploadRecovery(storage, userId, sessionId, scenario.id, now);
}
