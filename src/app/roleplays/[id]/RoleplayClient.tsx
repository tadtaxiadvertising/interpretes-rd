'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, AlertCircle, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ThemeSwitcher } from '@/components/ThemeSwitcher';
import { confirmRoleplayResponse, createRoleplayResponseUpload, saveSelfAssessment, submitRoleplaySession } from '@/app/actions/roleplay';
import { createClient as createSupabaseBrowserClient } from '@/lib/supabase/client';
import { RoleplayIntro } from '@/components/roleplay/RoleplayIntro';
import { RoleplayOpeningFlow } from '@/components/roleplay/RoleplayOpeningFlow';
import { RoleplayScenario } from '@/components/roleplay/RoleplayScenario';
import { Recorder } from '@/components/roleplay/Recorder';
import { SelfAssessment } from '@/components/roleplay/SelfAssessment';
import { RoleplayProgress } from '@/components/roleplay/RoleplayProgress';
import { RoleplayCompletion } from '@/components/roleplay/RoleplayCompletion';
import { hasCompleteRoleplaySelfAssessment } from '@/lib/roleplay/self-assessment';
import { retryAudioConfirmation } from '@/lib/roleplay/retry-audio-confirmation';
import { findPendingAudioConfirmation, type PendingAudioConfirmation } from '@/lib/roleplay/pending-audio-confirmation';
import { readActiveUploadRecovery, saveUploadRecovery, clearUploadRecovery, tabRecoveryStorage, type UploadRecovery } from '@/lib/roleplay/reload-upload-recovery';

type PageState = 'loading' | 'intro' | 'opening' | 'scenario' | 'recording' | 'review' | 'self-assessment' | 'completion' | 'recover-upload' | 'error';

interface Scenario {
  id: string;
  order: number;
  title: string;
  baseAudioUrl: string;
  scriptPrompt?: string;
  durationLimitSec?: number;
  studioTurn?: number | null;
  studioSpeaker?: string | null;
  studioLanguage?: string | null;
  interpretationDirection?: 'en-es' | 'es-en';
  sourceStartSec?: number | null;
  sourceEndSec?: number | null;
  responses?: Array<{
    sourceAudioUrl: string | null;
    durationSec: number | null;
    selfScore: Record<string, number | boolean> | null;
    selfNotes: string | null;
  }>;
}

interface SessionData {
  id: string;
  status: string;
  baseAudioUrl: string | null;
  openingPlaybackLocked?: boolean;
  currentScenarioIndex: number;
  canCompleteSelfAssessment?: boolean;
  scenarios: Scenario[];
}

interface ResolvedIdentity {
  userId: string;
  profileId: string | null;
  interpreterId: number | null;
  candidateId: number | null;
  email: string | null;
  role: string;
  provider: 'supabase' | 'authjs';
  onboardingStatus: string;
  onboardingStep: string | null;
  onboardingVersion: number;
  onboardingCompletedAt: string | null;
  roleplayState: string;
  roleplaySessionId: string | null;
  eligibility: {
    canAccessDashboard: boolean;
    canStartRoleplay: boolean;
    needsOnboarding: boolean;
    needsRoleplay: boolean;
  };
}

interface RoleplayClientProps {
  sessionId: string;
  initialIdentity: ResolvedIdentity | null;
  openingEnabled?: boolean;
}

export function RoleplayClient({ sessionId, initialIdentity, openingEnabled = false }: RoleplayClientProps) {
  const router = useRouter();

  const [pageState, setPageState] = useState<PageState>('loading');
  const [openingReturnState, setOpeningReturnState] = useState<'scenario' | 'self-assessment' | 'completion'>('scenario');
  const [session, setSession] = useState<SessionData | null>(null);
  const [currentScenarioIndex, setCurrentScenarioIndex] = useState(0);
  const [baseAudioVolume, setBaseAudioVolume] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [accessErrorStatus, setAccessErrorStatus] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [pendingAudio, setPendingAudio] = useState<PendingAudioConfirmation | null>(null);
  const [reloadRecovery, setReloadRecovery] = useState<UploadRecovery | null>(null);
  const audioSaveInFlight = useRef(false);
  const [completedScenarios, setCompletedScenarios] = useState<number[]>([]);
  const [scenarioResponses, setScenarioResponses] = useState<Record<string, {
    audioUrl: string;
    duration: number;
    scores: Record<string, number>;
    criticalError: boolean;
    notes: string;
  }>>({});

  // Refresh authorized playback links after opening, including after a
  // recovered confirmation. Never continue using the pre-opening snapshot.
  const handleOpeningContinue = useCallback(async () => {
    const res = await fetch(`/api/roleplay/session/${sessionId}`, { cache: 'no-store' });
    const result = await res.json();
    const fresh = result.data as SessionData | undefined;
    if (!res.ok || !result.success || !fresh || fresh.id !== sessionId ||
        fresh.openingPlaybackLocked || !['STARTED', 'IN_PROGRESS'].includes(fresh.status) ||
        fresh.currentScenarioIndex !== currentScenarioIndex) {
      throw new Error('No se pudo actualizar el audio de la conversación. Consulta el estado nuevamente.');
    }
    const scenario = fresh.scenarios[currentScenarioIndex];
    const userId = initialIdentity?.userId ?? null;
    const recovery = openingReturnState === 'scenario'
      ? readActiveUploadRecovery(tabRecoveryStorage(), userId, sessionId, fresh, currentScenarioIndex)
      : null;
    if (scenario?.responses?.length) {
      clearUploadRecovery(tabRecoveryStorage(), userId, sessionId, scenario.id);
      // A concurrent confirmation may have committed while opening was
      // being checked. Reload the authoritative assessment stage.
      if (openingReturnState === 'scenario' && scenario.responses[0]?.sourceAudioUrl &&
          !scenario.responses[0]?.selfScore) {
        window.location.reload();
        return;
      }
    }
    if (!recovery && openingReturnState === 'scenario' && !scenario?.baseAudioUrl) {
      throw new Error('No se pudo actualizar el audio de la conversación. Consulta el estado nuevamente.');
    }
    setSession(fresh);
    setReloadRecovery(recovery);
    setPageState(recovery ? 'recover-upload' : openingReturnState);
  }, [sessionId, currentScenarioIndex, openingReturnState, initialIdentity?.userId]);

  const stepLabels = openingEnabled ? ['Intro', 'Apertura', 'Escuchar', 'Grabar', 'Autoeval', 'Enviar'] : ['Intro', 'Escuchar', 'Grabar', 'Autoeval', 'Enviar'];

  // Fetch session data on mount
  useEffect(() => {
    async function fetchSession() {
      try {
        const res = await fetch(`/api/roleplay/session/${sessionId}`, { cache: 'no-store' });
        const data = await res.json();
        if (data.success && data.data) {
          setSession(data.data);
          const currentIndex = data.data.currentScenarioIndex || 0;
          setCurrentScenarioIndex(currentIndex);

          const completed = data.data.scenarios
            .map((scenario: Scenario, index: number) =>
              hasCompleteRoleplaySelfAssessment(scenario.responses?.[0]?.selfScore) ? index : -1
            )
            .filter((index: number) => index >= 0);
          setCompletedScenarios(completed);

          const restoredResponses: Record<string, { audioUrl: string; duration: number; scores: Record<string, number>; criticalError: boolean; notes: string }> = {};
          for (const scenario of data.data.scenarios as Scenario[]) {
            const response = scenario.responses?.[0];
            if (response) {
              const score = response.selfScore ?? {};
              restoredResponses[scenario.id] = {
                audioUrl: response.sourceAudioUrl ?? '',
                duration: response.durationSec ?? 0,
                scores: Object.fromEntries(Object.entries(score).filter(([key]) => key !== 'criticalError')) as Record<string, number>,
                criticalError: score.criticalError === true,
                notes: response.selfNotes ?? '',
              };
            }
          }
          setScenarioResponses(restoredResponses);

          const terminalStates = ['SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED'];
          const missingAssessmentIndex = data.data.scenarios.findIndex((scenario: Scenario) =>
            Boolean(scenario.responses?.[0]?.sourceAudioUrl) &&
            !hasCompleteRoleplaySelfAssessment(scenario.responses?.[0]?.selfScore)
          );
          if (data.data.canCompleteSelfAssessment && missingAssessmentIndex >= 0) {
            // Recover attempts submitted by the previous client before its
            // auto-advance bug could save the candidate's self-assessment.
            setCurrentScenarioIndex(missingAssessmentIndex);
            setPageState('self-assessment');
          } else if (terminalStates.includes(data.data.status)) {
            setPageState('completion');
          } else if (openingEnabled && ['STARTED', 'IN_PROGRESS'].includes(data.data.status)) {
            const response = data.data.scenarios[currentIndex]?.responses?.[0];
            setOpeningReturnState(currentIndex >= data.data.scenarios.length ? 'completion' :
              response?.sourceAudioUrl && !response.selfScore ? 'self-assessment' : 'scenario');
            setPageState('opening');
          } else if (currentIndex >= data.data.scenarios.length) {
            setPageState('completion');
          } else {
            const current = data.data.scenarios[currentIndex] as Scenario | undefined;
            const currentResponse = current?.responses?.[0];
            const recovery = readActiveUploadRecovery(tabRecoveryStorage(),
              initialIdentity?.userId ?? null, sessionId, data.data, currentIndex);
            if (currentResponse && current) {
              clearUploadRecovery(tabRecoveryStorage(), initialIdentity?.userId ?? null, sessionId, current.id);
            }
            if (recovery) {
              setReloadRecovery(recovery);
              setPageState('recover-upload');
            } else if (currentResponse?.sourceAudioUrl && !currentResponse.selfScore) {
              setPageState('self-assessment');
            } else if (['STARTED', 'IN_PROGRESS'].includes(data.data.status)) {
              setPageState('scenario');
            } else {
              setPageState('intro');
            }
          }
        } else {
          setAccessErrorStatus(res.status);
          setError(data.error || 'No se pudo cargar la sesión. Inténtalo de nuevo.');
          setPageState('error');
        }
      } catch {
        setAccessErrorStatus(null);
        setError('No se pudo cargar la sesión. Inténtalo de nuevo.');
        setPageState('error');
      }
    }
    fetchSession();
  }, [sessionId, openingEnabled, initialIdentity?.userId]);

  const handleVolumeChange = useCallback((vol: number) => {
    setBaseAudioVolume(vol);
  }, []);

  const handleStartRoleplay = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/roleplay/session/${sessionId}/start`, { method: 'POST' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to start roleplay');
      setOpeningReturnState('scenario');
      setPageState(openingEnabled ? 'opening' : 'scenario');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start roleplay');
    } finally {
      setIsLoading(false);
    }
  }, [sessionId, openingEnabled]);

  const handleStartRecording = useCallback(() => {
    // Listening/review and recording are separate required stages for every scenario.
    setPageState('recording');
  }, []);

  const handleScenarioAudioSave = useCallback(async (_audioUrl: string, duration: number, blob: Blob) => {
    if (!session) return;

    const scenario = session.scenarios[currentScenarioIndex];
    if (!scenario) return;

    if (audioSaveInFlight.current) throw new Error('La grabación se está guardando.');
    audioSaveInFlight.current = true;
    setIsLoading(true);
    setError(null);
    try {
      const durationSec = Math.max(0, Math.round(duration));
      const userId = initialIdentity?.userId ?? null;
      let pending = findPendingAudioConfirmation(pendingAudio, sessionId, scenario.id, userId, blob, durationSec);
      if (!pending) {
        const uploadAuthorization = await createRoleplayResponseUpload({
          sessionId,
          scenarioId: scenario.id,
          mimeType: blob.type || 'audio/webm',
          size: blob.size,
        });
        if (!uploadAuthorization.success || !uploadAuthorization.data) {
          throw new Error(uploadAuthorization.error || 'No se pudo autorizar la grabación');
        }
        const uploadData = uploadAuthorization.data;
        const supabase = createSupabaseBrowserClient();
        if (!supabase) throw new Error('El servicio de almacenamiento no está configurado en este navegador');
        if (userId && !session.openingPlaybackLocked) {
          saveUploadRecovery(tabRecoveryStorage(), { userId, sessionId, scenarioId: scenario.id,
            path: uploadData.path, size: blob.size, durationSec, createdAt: Date.now() });
        }
        let uploadAcknowledged = false;
        try {
          const { error: uploadError } = await supabase.storage
            .from('roleplay-audio')
            .uploadToSignedUrl(uploadData.path, uploadData.token, blob,
              { contentType: blob.type || 'audio/webm', upsert: false });
          uploadAcknowledged = !uploadError;
        } catch {
          // A rejected transport promise does not prove that Storage did
          // not receive the object. The server must verify it independently.
        }
        // Keep the exact authorized path, never the signed upload token.
        pending = { sessionId, scenarioId: scenario.id, userId, blob, path: uploadData.path, durationSec, uploadAcknowledged };
        setPendingAudio(pending);
      }
      const confirmationInput = {
        sessionId,
        scenarioId: scenario.id,
        recordedAudioUrl: pending.path,
        sourceAudioPath: pending.path,
        durationSec: pending.durationSec,
        ...(pending.uploadAcknowledged === false ? { expectedSizeBytes: pending.blob.size } : {}),
      };
      // If the response is lost after a commit, the same path is an
      // idempotent replay. Do not request another token or upload again.
      const confirmResult = await retryAudioConfirmation(() =>
        confirmRoleplayResponse(confirmationInput)
      );
      if (!confirmResult.success || !confirmResult.data) {
        if (pending.uploadAcknowledged === false) {
          throw new Error('No se pudo verificar la subida. Reintenta la confirmación de esta grabación o consulta el estado recargando la página antes de iniciar otra.');
        }
        throw new Error(confirmResult.error || 'No se pudo confirmar la grabación');
      }

      const recordedUrl = confirmResult.data.recordedAudioUrl;
      if (!recordedUrl) {
        // An older response may have no stored signed URL. Never substitute
        // the browser-supplied Storage path as a playback URL; a fresh page
        // load resolves the canonical sourceAudioPath server-side.
        throw new Error('La grabación ya está registrada, pero no hay enlace de reproducción disponible. Recarga la página para recuperarla.');
      }
      setScenarioResponses(prev => ({
        ...prev,
        [scenario.id]: {
          ...prev[scenario.id],
          audioUrl: recordedUrl,
          duration,
          scores: prev[scenario.id]?.scores ?? {},
          criticalError: prev[scenario.id]?.criticalError ?? false,
          notes: prev[scenario.id]?.notes ?? '',
        }
      }));
      clearUploadRecovery(tabRecoveryStorage(), userId, sessionId, scenario.id, pending.path);
      setPendingAudio(null);
      setPageState('self-assessment');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save response');
      throw err;
    } finally {
      audioSaveInFlight.current = false;
      setIsLoading(false);
    }
  }, [sessionId, currentScenarioIndex, session, initialIdentity?.userId, pendingAudio]);

  const handleReloadRecovery = useCallback(async () => {
    if (pageState !== 'recover-upload' || !reloadRecovery || audioSaveInFlight.current) return;
    const scenario = session?.scenarios[currentScenarioIndex];
    const userId = initialIdentity?.userId ?? null;
    if (!scenario || !userId) return;
    const current = readActiveUploadRecovery(tabRecoveryStorage(), userId, sessionId, session, currentScenarioIndex);
    if (!current || current.path !== reloadRecovery.path || current.createdAt !== reloadRecovery.createdAt) {
      setError('La recuperación ha expirado. Recarga la página para consultar el estado.');
      return;
    }
    audioSaveInFlight.current = true;
    setIsLoading(true);
    setError(null);
    try {
      const result = await retryAudioConfirmation(() => confirmRoleplayResponse({
        sessionId, scenarioId: scenario.id, recordedAudioUrl: current.path,
        sourceAudioPath: current.path, durationSec: current.durationSec, expectedSizeBytes: current.size,
      }));
      if (!result.success || !result.data) throw new Error('No se pudo verificar el archivo. Puedes reintentar la recuperación.');
      // Re-read the authoritative stage, rather than assuming it is unchanged.
      clearUploadRecovery(tabRecoveryStorage(), userId, sessionId, scenario.id, current.path);
      window.location.reload();
    } catch {
      setError('No se pudo recuperar la grabación. Reintenta o consulta el estado antes de iniciar otra.');
    } finally {
      audioSaveInFlight.current = false;
      setIsLoading(false);
    }
  }, [reloadRecovery, session, currentScenarioIndex, initialIdentity?.userId, pageState, sessionId]);

  const handleSelfAssessmentComplete = useCallback(async (
    scores: {
      protocol: number;
      interpretation: number;
      language: number;
      service: number;
      technical: number;
    },
    criticalError: boolean,
    notes: string
  ) => {
    const scenario = session?.scenarios[currentScenarioIndex];
    if (!scenario) return;

    setIsLoading(true);
    try {
      const saveResult = await saveSelfAssessment({
        sessionId,
        scenarioId: scenario.id,
        scores,
        criticalError,
        notes: notes || undefined,
      });
      if (!saveResult.success) throw new Error(saveResult.error);

      setScenarioResponses(prev => ({
        ...prev,
        [scenario.id]: {
          ...prev[scenario.id],
          audioUrl: prev[scenario.id]?.audioUrl ?? '',
          duration: prev[scenario.id]?.duration ?? 0,
          scores,
          criticalError,
          notes,
        }
      }));

      setCompletedScenarios(prev => prev.includes(currentScenarioIndex)
        ? prev
        : [...prev, currentScenarioIndex]);

      const nextIndex = currentScenarioIndex + 1;
      const nextLegacyAssessmentIndex = session?.canCompleteSelfAssessment
        ? session.scenarios.findIndex((item, index) =>
            index > currentScenarioIndex &&
            Boolean(item.responses?.[0]?.sourceAudioUrl) &&
            !hasCompleteRoleplaySelfAssessment(item.responses?.[0]?.selfScore)
          )
        : -1;

      if (nextLegacyAssessmentIndex >= 0) {
        // Older submitted attempts already contain all recordings; resume each
        // missing self-assessment without trying to record audio into a closed session.
        setCurrentScenarioIndex(nextLegacyAssessmentIndex);
        setPageState('self-assessment');
      } else if (session?.canCompleteSelfAssessment) {
        setCurrentScenarioIndex(session.scenarios.length);
        setPageState('completion');
      } else if (nextIndex < (session?.scenarios.length || 0)) {
        setCurrentScenarioIndex(nextIndex);
        setPageState('scenario');
      } else {
        setCurrentScenarioIndex(nextIndex);
        setPageState('completion');
      }
    } catch (err) {
      // Stay on the self-assessment step so the candidate can retry; the
      // audio response is already confirmed server-side.
      setError(err instanceof Error ? err.message : 'Failed to save self-assessment');
    } finally {
      setIsLoading(false);
    }
  }, [sessionId, currentScenarioIndex, session]);

  const handleFinalSubmit = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const result = await submitRoleplaySession({ sessionId });
      if (!result.success) throw new Error(result.error || 'Submission failed');
      router.push(initialIdentity?.role === 'candidate' ? '/candidate' : '/dashboard/roleplays');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setIsLoading(false);
    }
  }, [sessionId, router, initialIdentity]);
  const handleExit = useCallback(() => {
    router.push(initialIdentity?.role === 'candidate' ? '/candidate' : '/dashboard/roleplays');
  }, [router, initialIdentity]);

  const handleBack = useCallback(() => {
    if (pageState === 'scenario') {
      setPageState('intro');
    } else if (pageState === 'recording' || pageState === 'self-assessment') {
      setPageState('scenario');
    } else if (pageState === 'completion') {
      const prevIndex = currentScenarioIndex - 1;
      if (prevIndex >= 0) {
        setCurrentScenarioIndex(prevIndex);
        setPageState('self-assessment');
      } else {
        setPageState('intro');
      }
    }
  }, [pageState, currentScenarioIndex]);

  const recoveryDestination = accessErrorStatus === 401
    ? `/login?next=${encodeURIComponent(`/roleplays/${sessionId}`)}`
    : initialIdentity?.role === 'candidate'
      ? '/candidate'
      : initialIdentity?.role === 'admin'
        ? '/admin/roleplays'
        : '/dashboard/roleplays';
  const recoveryLabel = accessErrorStatus === 401
    ? 'Iniciar sesión para continuar'
    : initialIdentity?.role === 'candidate'
      ? 'Volver a mi candidatura'
      : 'Volver a mis Roleplays';

  const currentScenario = session?.scenarios[currentScenarioIndex];

  const totalSteps = stepLabels.length;
  const offset = openingEnabled ? 1 : 0;
  const currentStep = pageState === 'intro' ? 0 : pageState === 'opening' ? 1 :
    pageState === 'scenario' ? 1 + offset :
    (pageState === 'recording' || pageState === 'recover-upload') ? 2 + offset :
    pageState === 'self-assessment' ? 3 + offset : 4 + offset;

  if (pageState === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950">
        <div className="glass p-12 rounded-3xl border border-white/5 text-center max-w-md">
          <div className="w-20 h-20 bg-blue-500/10 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <Loader2 size={40} className="animate-spin text-blue-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-2">Cargando sesión</h2>
          <p className="text-gray-400">Preparando tu evaluación de roleplay...</p>
        </div>
      </div>
    );
  }

  if (pageState === 'error') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950">
        <div className="glass p-12 rounded-3xl border border-white/5 text-center max-w-md">
          <div className="w-20 h-20 bg-red-500/10 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <AlertCircle size={40} className="text-red-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-2">No se pudo cargar</h2>
          <p className="text-gray-400 mb-6">{error}</p>
          {accessErrorStatus === 401 && (
            <p className="text-gray-400 mb-6">
              Tu sesión de inicio de sesión ha expirado. Accede nuevamente con tu cuenta para continuar.
            </p>
          )}
          {accessErrorStatus === 403 && initialIdentity?.role === 'candidate' && (
            <p className="text-gray-400 mb-6">
              Si este ejercicio te pertenece, vuelve a tu candidatura y selecciona «Continuar Roleplay» para renovar el acceso. Las sesiones ajenas siguen protegidas.
            </p>
          )}
          <button
            onClick={() => router.push(recoveryDestination)}
            className="w-full py-4 rounded-xl font-bold bg-blue-600 hover:bg-blue-500 text-white transition-colors flex items-center justify-center gap-2"
          >
            <ChevronLeft size={18} />
            {recoveryLabel}
          </button>
        </div>
      </div>
    );
  }

  if (!session) {
    return null;
  }

  return (
    <div className="min-h-screen bg-slate-950">
      <div className="fixed top-2 left-2 right-2 z-40 flex items-start justify-between gap-2 px-1 pointer-events-none sm:top-4 sm:left-4 sm:right-4 sm:px-4">
        <div className="pointer-events-auto flex flex-col items-start gap-2">
          <button
            onClick={handleExit}
            aria-label="Salir del Roleplay"
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
          >
            <X size={20} />
          </button>
          <ThemeSwitcher />
        </div>
        <RoleplayProgress
          currentStep={currentStep}
          totalSteps={totalSteps}
          currentScenario={currentScenarioIndex}
          totalScenarios={session.scenarios.length}
          stepLabels={stepLabels}
          completedScenarios={completedScenarios}
        />
      </div>

      <main className="pb-32 px-4">
        <div className="max-w-3xl mx-auto pt-32 md:pt-20">
          {pageState === 'intro' && (
            <RoleplayIntro
              sessionId={session.id}
              baseAudioUrl={session.baseAudioUrl ?? ''}
              openingPlaybackLocked={session.openingPlaybackLocked === true}
              scenarioCount={session.scenarios.length}
              onStart={handleStartRoleplay}
              onBack={handleBack}
              isLoading={isLoading}
            />
          )}

          {pageState === 'opening' && openingEnabled && (
            <RoleplayOpeningFlow key={session.id} sessionId={session.id} onContinue={handleOpeningContinue} />
          )}

          {pageState === 'scenario' && currentScenario && (
            <RoleplayScenario
              scenario={currentScenario}
              currentIndex={currentScenarioIndex}
              totalScenarios={session.scenarios.length}
              onNext={handleStartRecording}
              baseVolume={baseAudioVolume}
              onVolumeChange={handleVolumeChange}
              isLoading={isLoading}
            />
          )}

          {pageState === 'recover-upload' && reloadRecovery && (
            <section className="glass p-6 rounded-3xl border border-white/10 space-y-4">
              <h2 className="text-2xl font-bold">Recuperar grabación pendiente</h2>
              <p className="text-slate-400">Hay una subida anterior pendiente de verificar. Puedes confirmar el archivo existente sin volver a grabar.</p>
              <button type="button" disabled={isLoading} onClick={handleReloadRecovery}
                className="w-full rounded-xl bg-green-600 py-3 font-semibold text-white disabled:opacity-50">
                {isLoading ? 'Verificando...' : 'Recuperar grabación'}
              </button>
              <p className="text-sm text-slate-400">Si descartas esta recuperación, podrías tener que grabar de nuevo. No se eliminará ningún archivo.</p>
              <button type="button" disabled={isLoading} onClick={() => {
                if (audioSaveInFlight.current) return;
                clearUploadRecovery(tabRecoveryStorage(), initialIdentity?.userId ?? null, sessionId, reloadRecovery.scenarioId, reloadRecovery.path);
                window.location.reload();
              }} className="w-full rounded-xl border border-white/10 py-3 disabled:opacity-50">
                Descartar recuperación y consultar estado
              </button>
            </section>
          )}

          {pageState === 'recording' && currentScenario && (
            <Recorder
              durationLimitSec={currentScenario.durationLimitSec}
              onSave={handleScenarioAudioSave}
              isLoading={isLoading}
              confirmationPending={pendingAudio?.sessionId === sessionId &&
                pendingAudio.scenarioId === currentScenario.id &&
                pendingAudio.userId === (initialIdentity?.userId ?? null)}
              uploadUncertain={pendingAudio?.uploadAcknowledged === false}
            />
          )}

          {pageState === 'self-assessment' && currentScenario && (
            <SelfAssessment
              // Each scenario owns an independent assessment state. Without
              // this key React reuses the previous scenario's selected scores.
              key={currentScenario.id}
              scenarioTitle={currentScenario.title}
              onComplete={handleSelfAssessmentComplete}
              initialScores={scenarioResponses[currentScenario.id]?.scores}
              initialCriticalError={scenarioResponses[currentScenario.id]?.criticalError}
              initialNotes={scenarioResponses[currentScenario.id]?.notes}
              isLoading={isLoading}
            />
          )}

          {pageState === 'completion' && (
            <RoleplayCompletion
              sessionId={session.id}
              scenariosCompleted={completedScenarios.length || session.scenarios.length}
              totalDuration={Object.values(scenarioResponses).reduce((sum, r) => sum + r.duration, 0)}
              onSubmit={handleFinalSubmit}
              onBack={['SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED'].includes(session.status) && !session.canCompleteSelfAssessment ? handleExit : handleBack}
              isSubmitting={isLoading}
              isComplete={['SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED'].includes(session.status) && !session.canCompleteSelfAssessment}
            />
          )}
        </div>
      </main>

      {error && (
        <div className="fixed bottom-4 left-4 right-4 z-50 px-4 pointer-events-none">
          <div className="pointer-events-auto max-w-md mx-auto animate-in slide-in-from-bottom-4">
            <div className="glass p-4 rounded-2xl border border-red-500/20 bg-red-500/10 flex items-center gap-3">
              <AlertCircle size={20} className="text-red-400 shrink-0" />
              <p className="text-red-400 font-medium flex-1">{error}</p>
              <button
                onClick={() => setError(null)}
                className="p-1 rounded-lg hover:bg-white/10 text-red-400 hover:text-white transition-colors"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}