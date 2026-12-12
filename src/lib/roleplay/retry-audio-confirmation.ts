/**
 * Retry only a rejected confirmation call, not a resolved business refusal.
 * The caller must bind the same uploaded object and immutable input to both
 * calls; the server owns idempotency, authorization and stage validation.
 * No authorization, upload or unbounded retry belongs in this helper.
 */
export async function retryAudioConfirmation<T>(confirm: () => Promise<T>): Promise<T> {
  try {
    return await confirm();
  } catch {
    try {
      return await confirm();
    } catch {
      // A commit may have succeeded even if both replies were lost.
      // Never report success or expose raw transport diagnostics.
      throw new Error('No se pudo verificar la confirmación de la grabación. Recarga la página para consultar su estado antes de volver a subirla.');
    }
  }
}
