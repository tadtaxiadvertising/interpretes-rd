import type { Prisma } from '@prisma/client';

interface ConfirmedAudioInput {
  sessionId: string;
  scenarioId: string;
  sourceAudioUrl: string;
  sourceAudioPath: string;
  durationSec?: number | null;
}

/**
 * Persist a recording and its required conversion job together. The caller
 * must already have verified ownership, Storage and scenario order, acquired
 * the session CAS lock, and supplied its active transaction. This is not a
 * public entrypoint or an authorization check.
 */
export async function persistConfirmedRoleplayAudio(
  tx: Pick<Prisma.TransactionClient, 'roleplayResponse' | 'roleplayAudioJob'>,
  input: ConfirmedAudioInput,
): Promise<void> {
  const needsConversion = input.sourceAudioPath.endsWith('.webm');
  await tx.roleplayResponse.create({
    data: {
      scenarioId: input.scenarioId,
      sourceAudioUrl: input.sourceAudioUrl,
      sourceAudioPath: input.sourceAudioPath,
      durationSec: input.durationSec ?? null,
      audioStatus: needsConversion ? 'UPLOADED' : 'READY',
      submittedAt: new Date(),
    },
  });
  if (needsConversion) {
    await tx.roleplayAudioJob.create({
      data: {
        sessionId: input.sessionId,
        scenarioId: input.scenarioId,
        sourceAudioPath: input.sourceAudioPath,
      },
    });
  }
}
