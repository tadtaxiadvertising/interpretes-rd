import 'server-only';
import { randomUUID } from 'node:crypto';
import { openGroqCredential, sealGroqCredential, validGroqCredential, validVaultMasterKey } from './credential-crypto';
import { probeGroqModels } from './groq-probe';

// Staged only: no persistence, environment reads, runtime wiring or default
// transport. The caller must independently establish identity and containment.
type AudioModel = 'whisper-large-v3' | 'whisper-large-v3-turbo';
type Input = Readonly<{
  revision: string;
  sealedKey: string;
  originalMaster: string;
  replacementMaster: string;
  replacementToken: string;
  model: AudioModel;
}>;
export type GroqMasterRotationPreparation =
  | Readonly<{ status: 'PREPARED'; expectedRevision: string; expectedSealedKey: string;
      replacementRevision: string; replacementSealedKey: string; verifiedModel: AudioModel;
      activationAuthorized: false; selectionMustBeInvalidated: true }>
  | Readonly<{ status: 'INVALID_INPUT' | 'ORIGINAL_UNAVAILABLE' | 'UNCHANGED_TOKEN' |
      'VERIFICATION_FAILED' | 'CRYPTO_FAILURE'; activationAuthorized: false }>;

export async function prepareGroqMasterRotation(
  input: Input, transport: typeof fetch,
): Promise<GroqMasterRotationPreparation> {
  const { revision, sealedKey, originalMaster, replacementMaster, replacementToken, model } = input;
  if (typeof revision !== 'string' || revision.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(revision) ||
      typeof sealedKey !== 'string' || sealedKey.length > 2048 ||
      !validVaultMasterKey(originalMaster) || originalMaster.length !== 64 ||
      !validVaultMasterKey(replacementMaster) || replacementMaster.length !== 64 ||
      originalMaster.toLowerCase() === replacementMaster.toLowerCase() ||
      !validGroqCredential(replacementToken) || /[^A-Za-z0-9_-]/.test(replacementToken) ||
      (model !== 'whisper-large-v3' && model !== 'whisper-large-v3-turbo'))
    return Object.freeze({ status: 'INVALID_INPUT', activationAuthorized: false });

  const original = openGroqCredential(sealedKey, revision, originalMaster);
  if (!original) return Object.freeze({ status: 'ORIGINAL_UNAVAILABLE', activationAuthorized: false });
  if (original === replacementToken)
    return Object.freeze({ status: 'UNCHANGED_TOKEN', activationAuthorized: false });

  // Same snapshotted token is encrypted and probed; no candidate substitution
  // across the await. Ciphertexts are private even though they are encrypted.
  try {
    const replacementRevision = randomUUID();
    const replacementSealedKey = sealGroqCredential(replacementToken, replacementRevision, replacementMaster);
    if (openGroqCredential(replacementSealedKey, replacementRevision, replacementMaster) !== replacementToken)
      return Object.freeze({ status: 'CRYPTO_FAILURE', activationAuthorized: false });
    const probe = await probeGroqModels(replacementToken, transport);
    if (probe.status !== 'accepted' || !probe.models.includes(model))
      return Object.freeze({ status: 'VERIFICATION_FAILED', activationAuthorized: false });
    return Object.freeze({
      status: 'PREPARED', expectedRevision: revision, expectedSealedKey: sealedKey,
      replacementRevision, replacementSealedKey, verifiedModel: model,
      activationAuthorized: false, selectionMustBeInvalidated: true,
    });
  } catch {
    return Object.freeze({ status: 'CRYPTO_FAILURE', activationAuthorized: false });
  }
}
