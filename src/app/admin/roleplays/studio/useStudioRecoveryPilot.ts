'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createRecoveryLeaseSession } from '@/lib/roleplay-studio/recovery-lease-session';
import { createRecoveryCandidateSession } from '@/lib/roleplay-studio/recovery-candidate-session';
import { STUDIO_RECOVERY_CANDIDATE_KEY } from '@/lib/roleplay-studio/recovery-migration-candidate';
import { STUDIO_RECOVERY_KEY } from '@/lib/roleplay-studio/recovery';
import { useStudioLocalRecovery } from './useStudioLocalRecovery';

// Only the isolated browser fixture supplies this provider. No URL, storage
// preference, or production configuration can activate the experimental mode.
export const StudioRecoveryPilotContext = createContext<boolean | 'candidate'>(false);

export function useStudioRecoveryPilot(options: Parameters<typeof useStudioLocalRecovery>[0]) {
  const requestedMode = useContext(StudioRecoveryPilotContext);
  // A provider change cannot switch a live writer to another namespace.
  const [mode] = useState(() => requestedMode);
  const exclusive = Boolean(mode);
  const recoveryStorageKey: typeof STUDIO_RECOVERY_KEY | typeof STUDIO_RECOVERY_CANDIDATE_KEY =
    mode === 'candidate' ? STUDIO_RECOVERY_CANDIDATE_KEY : STUDIO_RECOVERY_KEY;
  const [session] = useState(() => mode === 'candidate' ? createRecoveryCandidateSession() : createRecoveryLeaseSession());
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const epoch = useRef(0);
  const latest = useRef(options);
  latest.current = options;
  const release = useCallback(() => {
    epoch.current++;
    void session.stop().catch(console.error);
  }, [session]);
  const commitSnapshot = useCallback((expected: string | null, replacement: string | null) => {
    const result = session.commit(expected, replacement);
    if (result.status === 'released') throw new Error('Reserva exclusiva no disponible.');
    return result;
  }, [session]);
  const recovery = useStudioLocalRecovery({
    ...options,
    ...(exclusive ? {commitSnapshot, afterPageHide: release, recoveryStorageKey} : {}),
  });
  // A provider import may complete from an earlier render. Consult the
  // current writer rather than the recoveryEnabled value at request start.
  const activeRecovery = useRef(recovery.recoveryEnabled);
  activeRecovery.current = recovery.recoveryEnabled;
  const flush = recovery.flushRecovery;
  const preserveBeforeSourceChange = useCallback(() => {
    if (!exclusive || !activeRecovery.current) return true;
    return Boolean(flush.current?.());
  }, [exclusive, flush]);
  useEffect(() => {
    if (exclusive) return release;
  }, [exclusive, release]);
  useEffect(() => {
    if (exclusive && !recovery.recoveryEnabled && !pending) release();
  }, [exclusive, recovery.recoveryEnabled, pending, release]);

  async function withLease(operation: () => boolean | undefined | Promise<boolean | undefined>) {
    if (!exclusive) { await operation(); return; }
    if (inFlight.current || options.disabled) return;
    const generation = epoch.current;
    const source = options.audio;
    const revision = options.editorRevision.current;
    const metadata = options.editorialMetadataRevision.current;
    inFlight.current = true;
    setPending(true);
    setNotice('');
    try {
      const status = await session.begin();
      if (generation !== epoch.current || latest.current.audio !== source ||
          latest.current.disabled || options.editorRevision.current !== revision ||
          options.editorialMetadataRevision.current !== metadata) {
        await session.stop();
        return;
      }
      if (status !== 'acquired') {
        setNotice('Reserva exclusiva no disponible: ' + status);
        return;
      }
      if (!await operation() || generation !== epoch.current) await session.stop();
    } catch {
      await session.stop().catch(console.error);
      if (generation === epoch.current) setNotice('No se pudo adquirir la reserva exclusiva.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function startRecovery(restore: boolean) {
    return exclusive ? withLease(() => recovery.startRecovery(restore)) : recovery.startRecovery(restore);
  }
  function resumeRecovery() {
    if (!exclusive) { recovery.resumeRecovery(); return; }
    void withLease(recovery.resumeRecovery);
  }
  function pauseRecovery() {
    recovery.pauseRecovery();
    if (exclusive) release();
  }
  function resetRecoveryForSource() {
    recovery.resetRecoveryForSource();
    if (exclusive) { release(); setNotice(''); }
  }
  function clearRecovery() {
    if (!exclusive) { recovery.clearRecovery(); return; }
    if (inFlight.current) return;
    if (recovery.recoveryEnabled) {
      if (recovery.clearRecovery() === 'stopped') release();
    } else {
      void withLease(() => { recovery.clearRecovery(); return false; });
    }
  }
  function takeRecoveryLease() {
    if (!exclusive || inFlight.current || !recovery.recoveryEnabled) return null;
    const lease = session.handoff();
    if (lease) recovery.suspendRecoveryForTransfer();
    return lease;
  }

  return {
    ...recovery, startRecovery, resumeRecovery, pauseRecovery, clearRecovery, resetRecoveryForSource,
    recoveryStatus: notice || recovery.recoveryStatus,
    recoveryVerifying: pending || recovery.recoveryVerifying,
    exclusiveRecovery: exclusive, recoveryStorageKey,
    // Synchronous guard: a reload can be requested before pending renders.
    recoveryLeasePending: inFlight,
    takeRecoveryLease, preserveBeforeSourceChange,
  };
}
