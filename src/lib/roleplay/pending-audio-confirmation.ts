export type PendingAudioConfirmation = Readonly<{
  sessionId: string;
  scenarioId: string;
  userId: string | null;
  blob: Blob;
  path: string;
  durationSec: number;
  uploadAcknowledged?: boolean;
}>;

/** Retain an authorized attempt in component memory, even if its upload reply is uncertain.
 * Never share a path between identities, sessions, scenarios or recordings. */
export function findPendingAudioConfirmation(
  pending: PendingAudioConfirmation | null,
  sessionId: string,
  scenarioId: string,
  userId: string | null,
  blob: Blob,
  durationSec: number,
): PendingAudioConfirmation | null {
  if (!pending || pending.sessionId !== sessionId || pending.scenarioId !== scenarioId ||
      pending.userId !== userId) return null;
  if (pending.blob !== blob || pending.durationSec !== durationSec) {
    throw new Error('Hay una grabación pendiente de confirmación. Recarga la página para consultar su estado antes de grabar otra.');
  }
  return pending;
}
