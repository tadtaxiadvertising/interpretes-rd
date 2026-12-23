'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STUDIO_RECOVERY_KEY, createStudioRecovery, openStudioRecovery, mergeProductionReceipts, type RecoveryProductionReceipt } from '@/lib/roleplay-studio/recovery';
import { commitRecoverySnapshot } from '@/lib/roleplay-studio/recovery-storage';
import { fingerprintLocalMedia } from '@/lib/roleplay-studio/long-media';
import { productionReceipts, restoreProductionReceipts } from '@/lib/roleplay-studio/production-tracking';
import type { StudioIntervention as Segment } from './StudioInterventionCard';

export type RestoredStudioRecovery = ReturnType<typeof openStudioRecovery>;

type Options = {
  audio: File | null;
  duration: number;
  segments: Segment[];
  excludedTurns: Array<{turn: Segment; caption?: string}>;
  confirmedIds: ReadonlySet<string>;
  workspaceTurnId: string | undefined;
  editorialTopic?: { topic: string; subtopic: string };
  activeProductionKeys: ReadonlyMap<string,string> | null;
  activeAudioFile: {current: File | null};
  editorRevision: {current: number};
  editorialMetadataRevision: {current: number};
  player: {current: HTMLMediaElement | null};
  disabled: boolean;
  hasActiveEditorWork: boolean;
  onRestore: (saved: RestoredStudioRecovery) => void;
  // Isolated experiment only. Production callers keep the existing writer.
  commitSnapshot?: typeof commitRecoverySnapshot;
  // Fixed for the lifetime of the mounted editor; never switch slots in place.
  recoveryStorageKey?: string;
  afterPageHide?: () => void;
};

/** Owns only the opt-in local backup lifecycle. Applying restored editor
 * state, playback, and publication remain responsibilities of the editor. */
export function useStudioLocalRecovery({
  audio,duration,segments,excludedTurns,confirmedIds,workspaceTurnId,editorialTopic,activeProductionKeys,
  activeAudioFile,editorRevision,editorialMetadataRevision,player,disabled,hasActiveEditorWork,onRestore,
  commitSnapshot = commitRecoverySnapshot, afterPageHide, recoveryStorageKey = STUDIO_RECOVERY_KEY,
}: Options) {
  const [recoveryEnabled, setRecoveryEnabled] = useState(false);
  const [recoveryAvailable, setRecoveryAvailable] = useState(false);
  const [recoveryStatus, setRecoveryStatus] = useState('');
  const [recoveryFingerprint, setRecoveryFingerprint] = useState<{file: File; hash: string} | null>(null);
  const recoveryExpected = useRef<string | null>(null);
  const recoveryOperation = useRef(0);
  const recoveryVerification = useRef<number | null>(null);
  const [recoveryVerifying, setRecoveryVerifying] = useState(false);
  const recoveryReceipts = useRef<RecoveryProductionReceipt[]>([]);
  const flushRecovery = useRef<(() => string | undefined) | null>(null);

  const refreshRecoveryAvailability = useCallback(() => {
    try { setRecoveryAvailable(localStorage.getItem(recoveryStorageKey) !== null); }
    catch { setRecoveryStatus('El navegador no permite guardar respaldos locales.'); }
  }, [recoveryStorageKey]);
  useEffect(() => {
    refreshRecoveryAvailability();
    window.addEventListener('storage', refreshRecoveryAvailability);
    return () => {
      recoveryOperation.current += 1;
      recoveryVerification.current = null;
      window.removeEventListener('storage', refreshRecoveryAvailability);
    };
  }, [refreshRecoveryAvailability]);

  // Experimental lease lifecycle: a cached document can return without
  // remounting. Flush while ownership is valid, then invalidate synchronously
  // even if the React state update is deferred. Resume requires explicit
  // acquisition by the caller. Also cancel pending verification on exit.
  useEffect(() => {
    if (!afterPageHide) return;
    const suspend = () => {
      const writer = flushRecovery.current;
      const verifying = recoveryVerification.current !== null;
      try {
        const saved = writer?.();
        if (saved) setRecoveryStatus('Guardado pausado al salir; se conserva el respaldo actualizado. Reanúdalo antes de continuar.');
        else if (verifying) setRecoveryStatus('Verificación cancelada al salir. Inténtalo de nuevo.');
      } finally {
        recoveryOperation.current += 1;
        recoveryVerification.current = null;
        flushRecovery.current = null;
        setRecoveryVerifying(false);
        setRecoveryEnabled(false);
        afterPageHide();
      }
    };
    window.addEventListener('pagehide', suspend);
    return () => window.removeEventListener('pagehide', suspend);
  }, [afterPageHide]);

  // A competing editor operation invalidates the consent snapshot even if
  // it finishes before the pending fingerprint. Never apply that old restore.
  useLayoutEffect(() => {
    if (!disabled || recoveryVerification.current === null) return;
    recoveryOperation.current += 1;
    recoveryVerification.current = null;
    setRecoveryVerifying(false);
    setRecoveryStatus('La verificación se detuvo porque comenzó otra operación del proyecto. Inténtalo de nuevo cuando termine.');
  }, [disabled]);

  const resetRecoveryForSource = () => {
    recoveryOperation.current += 1;
    recoveryVerification.current = null;
    setRecoveryVerifying(false);
    setRecoveryEnabled(false);
    setRecoveryFingerprint(null);
    recoveryExpected.current = null;
    recoveryReceipts.current = [];
    setRecoveryStatus('');
  };

  const startRecovery = async (restore: boolean) => {
    if (!audio || !duration || disabled || recoveryVerification.current !== null) return;
    const source = audio;
    const revision = editorRevision.current;
    const metadataRevision = editorialMetadataRevision.current;
    const operation = ++recoveryOperation.current;
    try {
      const raw = localStorage.getItem(recoveryStorageKey);
      if (restore && !raw) throw new Error('No hay respaldo local disponible.');
      if (!restore && raw) throw new Error('Ya existe un respaldo. Recupéralo o elimínalo explícitamente antes de activar otro.');
      if (restore && hasActiveEditorWork && !window.confirm('Recuperar el respaldo reemplazará el trabajo actual. ¿Continuar?')) return;
      recoveryVerification.current = operation;
      setRecoveryVerifying(true);
      setRecoveryStatus('Verificando grabación…');
      const hash = await fingerprintLocalMedia(source);
      if (operation !== recoveryOperation.current || activeAudioFile.current !== source) return;
      if (revision !== editorRevision.current || metadataRevision !== editorialMetadataRevision.current) {
        setRecoveryStatus('El proyecto cambió durante la verificación. Inténtalo de nuevo.');
        return;
      }
      if (localStorage.getItem(recoveryStorageKey) !== raw) throw new Error('El respaldo cambió en otra pestaña. Inténtalo de nuevo.');
      if (restore && raw) {
        const saved = openStudioRecovery(raw, source.size, hash, duration);
        onRestore(saved);
        recoveryReceipts.current = saved.production;
        restoreProductionReceipts(saved.production);
      }
      if (!restore) recoveryReceipts.current = [];
      recoveryExpected.current = raw;
      setRecoveryFingerprint({ file: source, hash });
      setRecoveryEnabled(true);
      setRecoveryStatus(restore ? 'Respaldo recuperado.' : 'Guardado local activado.');
      return true;
    } catch (cause) {
      if (operation === recoveryOperation.current) setRecoveryStatus(cause instanceof Error ? cause.message : 'No fue posible verificar el respaldo.');
    } finally {
      if (recoveryVerification.current === operation) {
        recoveryVerification.current = null;
        setRecoveryVerifying(false);
      }
    }
  };

  const canResumeRecovery = !recoveryEnabled && recoveryAvailable && Boolean(
    audio && recoveryFingerprint?.file === audio && recoveryExpected.current !== null,
  );

  // Resume the opted-in writer for the exact open file without restoring
  // older editorial state. Compare the last snapshot before allowing writes.
  const resumeRecovery = () => {
    if (disabled || recoveryVerification.current !== null || !canResumeRecovery || !audio || !duration || activeAudioFile.current !== audio) return;
    recoveryOperation.current += 1;
    try {
      if (localStorage.getItem(recoveryStorageKey) !== recoveryExpected.current) {
        setRecoveryFingerprint(null);
        recoveryExpected.current = null;
        setRecoveryAvailable(localStorage.getItem(recoveryStorageKey) !== null);
        setRecoveryStatus('No se reanudó el guardado: el respaldo cambió. Conserva tu proyecto actual antes de recuperar otro.');
        return;
      }
      setRecoveryEnabled(true);
      setRecoveryStatus('Guardado local reanudado. Se conservan las ediciones actuales.');
      return true;
    } catch {
      setRecoveryStatus('No se pudo reanudar el guardado local. Conserva tu proyecto JSON antes de salir.');
    }
  };

  const pauseRecovery = () => {
    // Flush the current editorial snapshot before invalidating the debounced
    // writer. Pausing immediately after an edit must not silently lose it.
    const saved = flushRecovery.current?.();
    recoveryOperation.current += 1;
    setRecoveryEnabled(false);
    setRecoveryStatus(saved
      ? 'Guardado pausado; se conserva el respaldo actualizado.'
      : 'Guardado pausado: los últimos cambios pueden no estar respaldados. Conserva el proyecto antes de salir.');
  };

  // The caller has already flushed the exact snapshot and transferred the
  // lease. Do not write again or release the recipient's ownership.
  const suspendRecoveryForTransfer = () => {
    recoveryOperation.current += 1;
    recoveryVerification.current = null;
    flushRecovery.current = null;
    setRecoveryVerifying(false);
    setRecoveryEnabled(false);
    setRecoveryStatus('Respaldo transferido a asignación; guardado local pausado.');
  };

  const clearRecovery = (): 'retained' | 'stopped' => {
    let stopped = false;
    try {
      const raw = localStorage.getItem(recoveryStorageKey);
      if (!window.confirm('¿Eliminar el respaldo local de este navegador? El proyecto abierto no se modificará.')) return 'retained';
      // A different tab may have written a newer backup during confirmation.
      // Do not delete a snapshot that the operator did not agree to remove.
      stopped = true;
      recoveryOperation.current += 1;
      recoveryVerification.current = null;
      setRecoveryVerifying(false);
      setRecoveryEnabled(false);
      setRecoveryFingerprint(null);
      const result = commitSnapshot(raw, null);
      if (result.status === 'changed') {
        recoveryExpected.current = null;
        recoveryReceipts.current = [];
        setRecoveryAvailable(result.current !== null);
        setRecoveryStatus('No se eliminó el respaldo: cambió en otra pestaña. Revisa el respaldo antes de volver a intentarlo.');
        return 'stopped';
      }
      recoveryExpected.current = null;
      recoveryReceipts.current = [];
      setRecoveryAvailable(false);
      setRecoveryStatus('Respaldo local eliminado.');
    } catch { setRecoveryStatus('No se pudo eliminar el respaldo local.'); }
    // Let an optional lease owner distinguish a declined confirmation from
    // an operation that invalidated the writer, even on storage failure.
    return stopped ? 'stopped' : 'retained';
  };

  useEffect(() => {
    if (!recoveryEnabled || !audio || recoveryFingerprint?.file !== audio || !duration) return;
    const operation = recoveryOperation.current;
    const stopIfBackupChanged = (latest = localStorage.getItem(recoveryStorageKey)) => {
      if (latest === recoveryExpected.current) return false;
      recoveryOperation.current += 1;
      setRecoveryEnabled(false);
      setRecoveryFingerprint(null);
      recoveryExpected.current = null;
      recoveryReceipts.current = [];
      setRecoveryAvailable(latest !== null);
      setRecoveryStatus('Guardado detenido: el respaldo cambió en otra pestaña. Conserva tu proyecto actual antes de recuperar otro.');
      return true;
    };
    const write = () => {
      if (operation !== recoveryOperation.current || activeAudioFile.current !== audio) return;
      try {
        if (stopIfBackupChanged()) return;
        const receipts = mergeProductionReceipts(recoveryReceipts.current, productionReceipts(activeProductionKeys?.values() ?? []));
        const raw = createStudioRecovery(audio.size, recoveryFingerprint.hash, duration, segments,
          confirmedIds, workspaceTurnId, player.current?.currentTime ?? 0, excludedTurns.map(entry => entry.turn), receipts, editorialTopic);
        // Serializing a large draft can take time. Check again immediately
        // before committing, without retrying over another tab's changes.
        const result = commitSnapshot(recoveryExpected.current, raw);
        if (result.status === 'changed') {
          stopIfBackupChanged(result.current);
          return;
        }
        recoveryExpected.current = raw;
        recoveryReceipts.current = receipts;
        setRecoveryAvailable(true);
        setRecoveryStatus('Respaldo local actualizado.');
        return raw;
      } catch {
        setRecoveryStatus('Cambios sin respaldar: revisa cortes, títulos, tamaño del proyecto o almacenamiento. Se conserva el último respaldo válido.');
      }
    };
    flushRecovery.current = write;
    const timer = window.setTimeout(write, 650);
    const flush = () => { if (document.visibilityState === 'hidden') write(); };
    const onStorage = (event: StorageEvent) => {
      if (operation !== recoveryOperation.current || activeAudioFile.current !== audio) return;
      if (event.key !== null && event.key !== recoveryStorageKey) return;
      try {
        if (event.storageArea !== localStorage) return;
        // Re-read the current snapshot: queued events may describe older writes.
        stopIfBackupChanged();
      } catch {
        setRecoveryStatus('Cambios sin respaldar: no se pudo comprobar el almacenamiento local.');
      }
    };
    document.addEventListener('visibilitychange', flush);
    // The leased lifecycle above owns the ordered flush and release.
    // Keep the original pagehide writer for all existing callers.
    if (!afterPageHide) window.addEventListener('pagehide', write);
    window.addEventListener('storage', onStorage);
    return () => {
      if (flushRecovery.current === write) flushRecovery.current = null;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', flush);
      if (!afterPageHide) window.removeEventListener('pagehide', write);
      window.removeEventListener('storage', onStorage);
    };
  }, [recoveryEnabled, recoveryFingerprint, audio, duration, segments, confirmedIds, workspaceTurnId, excludedTurns, editorialTopic, activeProductionKeys, activeAudioFile, player, commitSnapshot, afterPageHide, recoveryStorageKey]);

  return {
    recoveryEnabled,recoveryAvailable,recoveryStatus,resetRecoveryForSource,
    startRecovery,pauseRecovery,clearRecovery,flushRecovery,canResumeRecovery,resumeRecovery,
    recoveryVerification,recoveryVerifying,suspendRecoveryForTransfer,refreshRecoveryAvailability,
  };
}
