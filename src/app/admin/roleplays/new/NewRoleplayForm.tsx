'use client';

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import guidedStyles from '../studio/studio-guided.module.css';
import Link from 'next/link';
import { Mic2, Loader2, User, UserPlus, AlertCircle, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ScenarioCard } from './ScenarioCard';
import CustomRecipientPicker, { type VerifiedCustomGroup } from './CustomRecipientPicker';
import { isCustomRoleplayRecipientType, parseCustomRoleplayRecipientIds, type CustomRoleplayRecipientType } from '@/lib/roleplay/custom-recipient-selection';
import { ROLEPLAY_MAX_SCENARIOS, ROLEPLAY_RESPONSE_MAX_DURATION_SEC } from '@/lib/roleplay-limits';
import { prepareRoleplayManifestImport } from '@/lib/roleplay-manifest-import';
import { inspectRoleplayAdminAudioDraft } from '@/lib/roleplay/browser-audio-preflight';
import { extractStudioZip } from '@/lib/roleplay-studio/zip';
import { advanceProductionTransfer, productionStatusForTransfer, protectedProductionBackupMatches, productionRecoveryStorageKey } from '@/lib/roleplay-studio/production-tracking';
import { confirmRoleplayCreationRetry } from '@/lib/roleplay/creation-retry-guard';
import { formatCreationRecoveryReference, isConfirmedRoleplaySessionId, parseCreationRecoveryReference, recoverSingleRoleplayCreation, type SingleCreationRecovery } from '@/lib/roleplay/creation-receipt-browser';
import { peekStudioHandoff, peekLocalWavHandoff, captureStudioHandoffConsumption, captureStudioRecoveryDiscard, type StudioTopicSelection } from '@/lib/roleplay-studio/assignment-handoff';
import PublishedRoleplayTopic from './PublishedRoleplayTopic';
import type { RecoveryLease } from '@/lib/roleplay-studio/recovery-storage-exclusive';
import { ROLEPLAY_TOPICS } from '@/lib/roleplay-library-topics';
import { extractExternalStudioZip } from '@/lib/roleplay-studio/external-zip';
import DirectReservationObservationSummary from '@/components/admin/DirectReservationObservationSummary';
import { observeDirectReservation, parseDirectReservationReference, type DirectReservationObservationResult } from '@/lib/roleplay/direct-reservation-status-browser';
import { DirectUploadReviewRequired, type DirectUploadReviewReason } from '@/lib/roleplay/direct-upload-browser-resume';
import { createDirectRoleplayFormController, type FormProgress } from '@/lib/roleplay/direct-upload-form-controller';
import { createConfiguredRoleplayUploadController, consolidatePreparedRoleplaySlot, publishConsolidatedRoleplay } from '@/lib/roleplay/direct-upload-browser-http';

interface Participant {
  id: number;
  name: string;
  email?: string | null;
  externalId?: string | null;
  emailCorporativo?: string | null;
  status?: string | null;
  applicationStatus?: string | null;
  localAccountRecord?: 'present' | 'missing' | 'unknown';
}

interface Scenario {
  id: string;
  title: string;
  baseAudioFile: File | null;
  baseAudioPreview: string;
  durationLimitSec: number;
  scriptPrompt: string;
  studioTurn?: number;
  studioSpeaker?: 'speaker_1' | 'speaker_2' | 'speaker_3';
  studioLanguage?: 'en' | 'es' | 'mixed';
  sourceStartSec?: number | null;
  sourceEndSec?: number | null;
  sha256?: string;
}

interface NewRoleplayFormProps {
  interpreters: Participant[];
  candidates: Participant[];
  initialCandidateId?: number;
  openingAssignmentEnabled?: boolean;
  directUploadEnabled?: boolean;
  creationRecoveryEnabled?: boolean;
  receiptRecoveryEnabled?: boolean;
  studioTransfer?: string;
  preferGuidedStudioTransfer?: boolean;
  editorialTopicsEnabled?: boolean;
  customGroupPublicationEnabled?: boolean;
  libraryReturnHref?: string;
  librarySource?: {
    id: string;
    fingerprint: string;
    requiresOpening?: boolean;
    audioKind?: 'private' | 'legacy';
    scenarios: Array<{ title: string; durationLimitSec: number | null; scriptPrompt: string | null; studioTurn?: number | null; studioSpeaker?: string | null; studioLanguage?: string | null; sourceStartSec?: number | null; sourceEndSec?: number | null }>;
  };
}

// The first card is rendered by both Next.js SSR and the browser.
// A random initial ID makes all htmlFor/id attributes disagree at hydration.
const INITIAL_SCENARIO_ID = 'new-roleplay-initial-scenario';
// Warning/consent threshold only; not an upload limit or memory guarantee.
// A direct-to-Storage route is still needed for large batches (issue #290).
const LARGE_AUDIO_BATCH_CONFIRM_BYTES = 96 * 1024 * 1024;

function generateId() {
  return Math.random().toString(36).substring(2, 10);
}

// Searches are editorial only: normalize accents without changing IDs or
// stored participant names. This lets "Maria" find "María" in Spanish lists.
function normalizeParticipantSearch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim();
}

// Stop waiting even if a transport or body reader does not honor abort.
// This only stops the browser wait; it is not a server-side rollback.
async function awaitPublication<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  let onAbort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Publication wait interrupted'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const result = await Promise.race([operation, stopped]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export default function NewRoleplayForm({ interpreters, candidates, initialCandidateId, librarySource, libraryReturnHref = '/admin/roleplays/library', openingAssignmentEnabled = false, directUploadEnabled = false, creationRecoveryEnabled = false, receiptRecoveryEnabled = creationRecoveryEnabled, studioTransfer, preferGuidedStudioTransfer = false, editorialTopicsEnabled = false, customGroupPublicationEnabled = false }: NewRoleplayFormProps) {
  const [participantType, setParticipantType] = useState<'interpreter' | 'candidate' | 'all-active-interpreters' | 'all-candidates' | CustomRoleplayRecipientType>(initialCandidateId ? 'candidate' : 'interpreter');
  const [selectedParticipantId, setSelectedParticipantId] = useState<string>(initialCandidateId ? String(initialCandidateId) : '');
  const [existingSession, setExistingSession] = useState<{ id: string; recipient: string } | null>(null);
  const [participantSearch, setParticipantSearch] = useState('');
  const [assignmentGuided, setAssignmentGuided] = useState<boolean | null>(null);
  const [assignmentStage, setAssignmentStage] = useState<'recipient' | 'package' | 'review'>('recipient');
  const [verifiedGroup,setVerifiedGroup]=useState<VerifiedCustomGroup|null>(null);
  const [requiresOpening, setRequiresOpening] = useState(openingAssignmentEnabled && !librarySource);
  const [scenarios, setScenarios] = useState<Scenario[]>([
    { id: INITIAL_SCENARIO_ID, title: '', baseAudioFile: null, baseAudioPreview: '', durationLimitSec: 0, scriptPrompt: '' }
  ]);
  const [isCreating, setIsCreating] = useState(false);
  const directAttempt = useRef<ReturnType<typeof createDirectRoleplayFormController> | null>(null);
  const directAbort = useRef<AbortController | null>(null);
  const [directLocked,setDirectLocked] = useState(false);
  const [directProgress,setDirectProgress] = useState<FormProgress | null>(null);
  const [directReview,setDirectReview] = useState<DirectUploadReviewReason | null>(null);
  const [directReviewReference,setDirectReviewReference] = useState<string | null>(null);
  const [directCopyNotice,setDirectCopyNotice] = useState<string | null>(null);
  const [directObservation,setDirectObservation] = useState<DirectReservationObservationResult | 'CHECKING' | null>(null);
  const directObservationPending = useRef(false);
  useEffect(()=>()=>directAbort.current?.abort(),[]);
  // Transport failures do not tell us whether the server committed the roleplay.
  const [submissionUncertain, setSubmissionUncertain] = useState(false);
  // A state-driven disabled button updates on render; the ref also prevents
  // duplicate POST requests fired before React commits that render.
  const createPending = useRef(false);
  // Same-tab only: keep the original attempt identity, not a new upload.
  // No clinical media, request key or recipient is persisted in browser storage.
  const keyedAttempt = useRef<{ key: string; scenarioCount: number; trackedToken: string | null } | null>(null);
  const keyedPublicationAbort = useRef<AbortController | null>(null);
  useEffect(() => () => keyedPublicationAbort.current?.abort(), []);
  const [keyedStatus, setKeyedStatus] = useState<SingleCreationRecovery['status'] | 'CHECKING' | null>(null);
  const [recoveredSessionId, setRecoveredSessionId] = useState<string | null>(null);
  // Keep the reference in memory; warn about a full-page exit only while
  // the receipt is unresolved. Browsers may suppress the native prompt.
  const hasPendingReceipt = keyedStatus !== null && keyedStatus !== 'COMPLETED';
  useEffect(() => {
    if (!hasPendingReceipt) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [hasPendingReceipt]);
  const [recoveryInput, setRecoveryInput] = useState('');
  const [recoveryInputError, setRecoveryInputError] = useState<string | null>(null);
  const [referenceCopyNotice, setReferenceCopyNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ link: string; participantName: string; summary?: string; bulkResult?: { created: number; skipped: number; unavailable: number; scenarios: number }; sessionId?: string; topic?: StudioTopicSelection } | null>(null);
  const hasPendingDirectAttempt = directLocked && !success;
  const studioReturnHref = '/admin/roleplays/studio?return=assignment#studio-source';
  useEffect(() => {
    if (!hasPendingDirectAttempt) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [hasPendingDirectAttempt]);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importedTransfer, setImportedTransfer] = useState<string | null>(null);
  const [priorStudioProduction, setPriorStudioProduction] = useState<{ token: string; status: 'unconfirmed' | 'created' } | null>(null);
  const rememberPriorStudioProduction = (token: string) => {
    const status = productionStatusForTransfer(token);
    setPriorStudioProduction(status === 'created' || status === 'unconfirmed' ? { token, status } : null);
  };
  const [unavailableTransfer, setUnavailableTransfer] = useState<string | null>(null);
  const [manualRecoveryTransfer, setManualRecoveryTransfer] = useState<string | null>(null);
  const [transferredTopic, setTransferredTopic] = useState<StudioTopicSelection | null>(null);
  const trackedImportRevision = useRef<number | null>(null);
  const [productionBackupWarning, setProductionBackupWarning] = useState(false);
  // Only an explicitly attached experimental lease can be claimed here.
  // Normal transfers and manual imports retain their existing behavior.
  const ownedRecovery = useRef<{token: string; lease: RecoveryLease} | null>(null);
  const [detachedRecovery, setDetachedRecovery] = useState(false);
  const releaseOwnedRecovery = useCallback(() => {
    const owned = ownedRecovery.current;
    ownedRecovery.current = null;
    if (owned) void owned.lease.release().catch(console.error);
  }, []);
  // A changed editorial draft no longer represents the verified transfer.
  // Stop holding its reservation; preserve the original backup and never
  // credit the modified package to that production identity.
  const detachOwnedRecovery = useCallback(() => {
    if (!ownedRecovery.current) return;
    releaseOwnedRecovery();
    setDetachedRecovery(true);
  }, [releaseOwnedRecovery]);
  const claimVerifiedRecovery = (token: string, lease: RecoveryLease | null) => {
    if (!lease) return;
    releaseOwnedRecovery();
    ownedRecovery.current = { token, lease };
    if (!protectedProductionBackupMatches(token)) {
      releaseOwnedRecovery();
      setUnavailableTransfer(token);
      setProductionBackupWarning(true);
      throw new Error('El respaldo exclusivo cambió durante la transferencia. Vuelve a Audio Studio para preparar el paquete.');
    }
    setDetachedRecovery(false);
  };
  useEffect(() => {
    const onPageHide = () => {
      if (!ownedRecovery.current) return;
      releaseOwnedRecovery();
      setProductionBackupWarning(true);
    };
    const onStorage = (event: StorageEvent) => {
      const owned = ownedRecovery.current;
      if (!owned || (event.key !== null && event.key !== productionRecoveryStorageKey(owned.token))) return;
      // Read the current snapshot, not a possibly queued older event.
      if (protectedProductionBackupMatches(owned.token)) return;
      releaseOwnedRecovery();
      setProductionBackupWarning(true);
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('storage', onStorage);
      releaseOwnedRecovery();
    };
  }, [studioTransfer, releaseOwnedRecovery]);
  useEffect(() => {
    if (success || recoveredSessionId) releaseOwnedRecovery();
  }, [success, recoveredSessionId, releaseOwnedRecovery]);
  const recordProductionAttempt = (token: string | null, status: 'unconfirmed' | 'created') => {
    if (token && advanceProductionTransfer(token, status) === 'backup-changed') {
      if (ownedRecovery.current?.token === token) releaseOwnedRecovery();
      setProductionBackupWarning(true);
    }
  };
  const [validationFocus, setValidationFocus] = useState<{
    scenarioId: string; field: 'title' | 'audio'; requestId: number;
  } | null>(null);
  const validationFocusSequence = useRef(0);
  // Unlike focus requests, this target survives unrelated edits so a
  // later correction can remove the stale warning without resubmitting.
  const pendingFieldValidation = useRef<{ scenarioId: string; field: 'title' | 'audio'; message: string } | null>(null);
  const [lastRemoved, setLastRemoved] = useState<{ scenario: Scenario; index: number } | null>(null);
  const [bulkResponseLimitSec, setBulkResponseLimitSec] = useState(120);
  // Keep the import identity independent from React render batching. The user
  // can edit a draft while a ZIP/SHA-256 validation is still awaiting.
  const importRevision = useRef(0);
  const importPending = useRef(false);
  const pendingRecoveryDiscard = useRef<{token: string; discard: () => boolean} | null>(null);
  const discardPendingRecovery = useCallback(() => {
    const pending = pendingRecoveryDiscard.current;
    pendingRecoveryDiscard.current = null;
    return pending?.discard() ? pending.token : null;
  }, []);
  // Object URLs are browser resources. Track every preview created by this
  // editor, including previews awaiting React state commits. Releasing only
  // on replace/remove leaks them when navigating away from the form.
  const previewUrls = useRef<Set<string>>(new Set());

  // React state updaters must remain pure; StrictMode can invoke them more
  // than once. Release replaced/removed previews only after a committed render
  // has stopped referencing them (including stale import previews).
  useEffect(() => {
    const active = new Set(scenarios.map(s => s.baseAudioPreview).filter(Boolean));
    for (const url of previewUrls.current) {
      if (!active.has(url)) {
        URL.revokeObjectURL(url);
        previewUrls.current.delete(url);
      }
    }
  }, [scenarios]);

  useEffect(() => {
    // Capture the current Set once; cleanup should release the URLs owned by
    // this mount even if the ref is later reassigned.
    const ownedPreviewUrls = previewUrls.current;
    return () => {
      // Cancel async ZIP/SHA-256 work from committing after unmount.
      importRevision.current += 1;
      importPending.current = false;
      discardPendingRecovery();
      for (const url of ownedPreviewUrls) URL.revokeObjectURL(url);
      ownedPreviewUrls.clear();
    };
  }, [discardPendingRecovery]);

  const invalidatePendingImport = useCallback(() => {
    setImportNotice(null);
    setValidationFocus(null);
    // Undo only the most recent deletion; subsequent edits invalidate it.
    setLastRemoved(null);
    // Increment on every draft edit, including one React processes after an
    // import has resolved but before its state update has committed.
    importRevision.current += 1;
    detachOwnedRecovery();
    if (!importPending.current) return;
    importPending.current = false;
    const abandoned = discardPendingRecovery();
    if (abandoned) setUnavailableTransfer(abandoned);
    setIsImporting(false);
    setError('Importación descartada: modificaste el borrador antes de terminar la verificación.');
  }, [discardPendingRecovery, detachOwnedRecovery]);
  const stopImportVerification = () => {
    if (!importPending.current) return;
    importRevision.current += 1;
    importPending.current = false;
    const abandoned = discardPendingRecovery();
    if (abandoned) setUnavailableTransfer(abandoned);
    setIsImporting(false);
    setImportNotice(null);
    setError(abandoned ? 'Verificación interrumpida. El borrador se conserva y la reserva se liberó. Vuelve a Audio Studio para preparar el paquete.' : 'Verificación interrumpida. El borrador se conserva. Puedes volver a cargar el paquete si sigue disponible.');
  };
  const [eligibility, setEligibility] = useState<{ activeCount: number; eligibleCount: number; skippedCount: number } | null>(null);
  const [eligibilityLoading, setEligibilityLoading] = useState(false);
  const [eligibilityError, setEligibilityError] = useState<string | null>(null);

  const isCustomGroup = isCustomRoleplayRecipientType(participantType);
  const customGroup = isCustomGroup && verifiedGroup?.type === participantType ? verifiedGroup : null;
  const customReady = customGroupPublicationEnabled && Boolean(customGroup && customGroup.eligibleCount > 0 && parseCustomRoleplayRecipientIds(customGroup.ids.map(String)));
  const customBlocked = isCustomGroup && (!customReady || submissionUncertain);
  useEffect(()=>{
    if (!isCustomGroup || (!isCreating && !submissionUncertain)) return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[isCustomGroup,isCreating,submissionUncertain]);
  const participants = participantType === 'candidate' || participantType === 'selected-candidates' ? candidates : interpreters;
  const isCandidateBulk = participantType === 'all-candidates';
  const isBulk = participantType === 'all-active-interpreters' || isCandidateBulk;
  const useDirectUpload = directUploadEnabled && openingAssignmentEnabled && requiresOpening && participantType === 'interpreter' && !librarySource;
  const activeInterpreterCount = interpreters.filter((participant) => participant.status === 'Activo').length;
  const selectedParticipant = participants.find((participant) => String(participant.id) === selectedParticipantId);
  const search = normalizeParticipantSearch(participantSearch);
  const matchingParticipants = search
    ? participants.filter((participant) => String(participant.id) === search || [
        participant.name, participant.email, participant.externalId, participant.emailCorporativo,
      ].some((value) => normalizeParticipantSearch(value ?? '').includes(search)))
    : participants;
  // Do not silently drop the selected option when the administrator searches
  // for someone else: the user should explicitly choose a different target.
  const visibleParticipants = selectedParticipant &&
    !matchingParticipants.some((participant) => participant.id === selectedParticipant.id)
    ? [selectedParticipant, ...matchingParticipants] : matchingParticipants;
  const singleSearchMatch = search && matchingParticipants.length === 1 ? matchingParticipants[0] : undefined;
  const selectParticipant = (id: string) => {
    if (createPending.current || isCreating || directLocked || keyedStatus !== null || submissionUncertain) return;
    setExistingSession(null);
    setSelectedParticipantId(id);
    setError(null);
  };
  // Recovery and uncertain attempts always retain the full form and its warnings.
  const verifiedStudioTransfer = Boolean(studioTransfer && importedTransfer === studioTransfer && !librarySource);
  const defaultGuidedAssignment = preferGuidedStudioTransfer && verifiedStudioTransfer && !priorStudioProduction && !productionBackupWarning;
  const guidedAssignment = (assignmentGuided ?? defaultGuidedAssignment) && !submissionUncertain && !directLocked && keyedStatus === null;
  const revealAssignmentStage = (stage: typeof assignmentStage) => {
    if (guidedAssignment && stage !== assignmentStage) flushSync(() => setAssignmentStage(stage));
  };
  const focusReviewSection = (id: 'roleplay-recipient-heading' | 'roleplay-scenarios-heading' | 'roleplay-package-heading' | 'roleplay-review-heading') => {
    revealAssignmentStage(id === 'roleplay-recipient-heading' ? 'recipient' : id === 'roleplay-review-heading' ? 'review' : 'package');
    const heading = document.getElementById(id);
    if (!heading || heading.closest('[hidden], [inert]')) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: 'start' });
  };
  const scenarioCount = librarySource?.scenarios.length ?? scenarios.length;
  const readyScenarioCount = librarySource?.scenarios.length ??
    scenarios.filter((scenario) => scenario.title.trim() && scenario.baseAudioFile).length;
  // These labels describe local input readiness, not publication eligibility.
  const recipientReviewDetail = isCustomGroup ? (customReady ? 'Grupo verificado' : 'Verificar grupo') : isBulk
    ? (eligibility && !eligibilityLoading ? `${eligibility.eligibleCount} elegibles en última consulta` : 'Consultar elegibilidad')
    : selectedParticipant ? 'Selección individual lista' : 'Elegir destinatario';
  const reviewNavigationBlocked = isCreating || isImporting || directLocked || keyedStatus !== null || submissionUncertain;
  // Preview only; never materialize file bytes and never replace server limits.
  const selectedAudioBytes = librarySource ? 0 :
    scenarios.reduce((bytes, scenario) => bytes + (scenario.baseAudioFile?.size ?? 0), 0);
  const defaultResponseLimitCount = librarySource ? 0 :
    scenarios.filter(scenario => scenario.durationLimitSec === 0).length;

  const changeParticipantType = (nextType: typeof participantType) => {
      if (nextType === participantType || createPending.current || isCreating || directLocked || keyedStatus !== null || submissionUncertain) return;
      setVerifiedGroup(null);
      setExistingSession(null);
      setParticipantType(nextType);
      setSelectedParticipantId('');
    setParticipantSearch('');
    setEligibility(null);
    setEligibilityLoading(false);
    setEligibilityError(null);
    setError(null);
  };

  useEffect(() => {
    if (!isBulk) return;
    let cancelled = false;
    setEligibilityLoading(true);
    setEligibilityError(null);
    fetch(isCandidateBulk ? '/api/admin/roleplays/eligibility?participantType=all-candidates' : '/api/admin/roleplays/eligibility', { cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || result?.success !== true || !result?.data) {
          throw new Error('No fue posible consultar las asignaciones disponibles.');
        }
        return result.data as { activeCount: number; eligibleCount: number; skippedCount: number };
      })
      .then((data) => { if (!cancelled) setEligibility(data); })
      .catch(() => { if (!cancelled) { setEligibility(null); setEligibilityError('No se pudo consultar elegibilidad. El servidor verificará nuevamente al crear.'); } })
      .finally(() => { if (!cancelled) setEligibilityLoading(false); });
    return () => { cancelled = true; };
  }, [isBulk, isCandidateBulk]);

  const addScenario = useCallback(() => {
    invalidatePendingImport();
    setScenarios(prev => prev.length >= ROLEPLAY_MAX_SCENARIOS ? prev : [...prev, { 
      id: generateId(), 
      title: '', 
      baseAudioFile: null, 
      baseAudioPreview: '', 
      durationLimitSec: 0, 
      scriptPrompt: '' 
    }]);
  }, [invalidatePendingImport]);

  const applyResponseLimitToDefaultScenarios = () => {
    if (!Number.isSafeInteger(bulkResponseLimitSec) || bulkResponseLimitSec < 1 ||
        bulkResponseLimitSec > ROLEPLAY_RESPONSE_MAX_DURATION_SEC) return;
    // The bulk action is opt-in and does not overwrite individual limits or
    // alter validated audio SHA-256 values, metadata, or prompt content.
    invalidatePendingImport();
    setScenarios(previous => previous.map(scenario =>
      scenario.durationLimitSec === 0
        ? { ...scenario, durationLimitSec: bulkResponseLimitSec }
        : scenario,
    ));
    setError(null);
  };

  const removeScenario = useCallback((id: string) => {
    const index = scenarios.findIndex(scenario => scenario.id === id);
    if (index === -1) return;
    const removed = scenarios[index];
    invalidatePendingImport();
    setLastRemoved({ scenario: removed, index });
    setScenarios(prev => prev.filter(scenario => scenario.id !== id));
  }, [invalidatePendingImport, scenarios]);

  const restoreRemovedScenario = () => {
    if (!lastRemoved) return;
    if (scenarios.length >= ROLEPLAY_MAX_SCENARIOS ||
        scenarios.some(scenario => scenario.id === lastRemoved.scenario.id)) {
      setLastRemoved(null);
      return;
    }
    // Removal releases the previous blob URL after the React commit. A new
    // local object URL is needed for undo; never reuse a revoked resource.
    const original = lastRemoved.scenario;
    const restoredPreview = original.baseAudioFile
      ? URL.createObjectURL(original.baseAudioFile)
      : '';
    if (restoredPreview) previewUrls.current.add(restoredPreview);
    const restored = { ...original, baseAudioPreview: restoredPreview };
    invalidatePendingImport();
    setScenarios(previous => {
      const next = [...previous];
      next.splice(Math.min(lastRemoved.index, next.length), 0, restored);
      return next;
    });
    setLastRemoved(null);
    setError(null);
  };

  const updateScenario = useCallback((id: string, updates: Partial<Scenario>) => {
    const pending = pendingFieldValidation.current;
    const resolvedValidationField = pending?.scenarioId === id && (
      (pending.field === 'title' && typeof updates.title === 'string' && updates.title.trim().length > 0) ||
      (pending.field === 'audio' && Boolean(updates.baseAudioFile))
    );
    invalidatePendingImport();
    // Clear a resolved, local validation warning immediately, but never hide
    // an upload, import, permission or publication error from the server.
    if (resolvedValidationField) {
      pendingFieldValidation.current = null;
      setError(previous => previous === pending?.message ? null : previous);
    }
    // Track new URLs before state commits so unmount can still release them.
    if (updates.baseAudioPreview?.startsWith('blob:')) previewUrls.current.add(updates.baseAudioPreview);
    setScenarios(prev => prev.map(scenario =>
      scenario.id === id ? { ...scenario, ...updates } : scenario
    ));
  }, [invalidatePendingImport]);

  const moveScenario = useCallback(function(id: string, direction: 'up' | 'down') {
    invalidatePendingImport();
    setScenarios(prev => {
      const index = prev.findIndex(s => s.id === id);
      if (index === -1) return prev;
      if (direction === 'up' && index === 0) return prev;
      if (direction === 'down' && index === prev.length - 1) return prev;
      
      const newScenarios = [...prev];
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      [newScenarios[index], newScenarios[targetIndex]] = [newScenarios[targetIndex], newScenarios[index]];
      return newScenarios;
    });
  }, [invalidatePendingImport]);


  const handleManifestImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    await importManifestFiles(selected);
  };

  const importManifestFiles = async (selected: File[], transferToken?: string, localWav = false) => {
    if (selected.length === 0) return;
    if (createPending.current || directAttempt.current) return;
    const revision = ++importRevision.current;
    detachOwnedRecovery();
    const abandoned = discardPendingRecovery();
    if (abandoned) setUnavailableTransfer(abandoned);
    const consume = transferToken ? captureStudioHandoffConsumption(transferToken, selected, localWav ? 'wav' : 'zip') : null;
    const discard = transferToken ? captureStudioRecoveryDiscard(transferToken) : null;
    if (transferToken && discard) pendingRecoveryDiscard.current = {token: transferToken, discard};
    let incomingTopic: StudioTopicSelection | null = null;
    const acceptTransfer = () => {
      if (!transferToken) return;
      const accepted = consume?.();
      if (!accepted) {
        setUnavailableTransfer(transferToken);
        throw new Error(discard
          ? 'La reserva exclusiva caducó o fue sustituida durante la verificación. Vuelve a Audio Studio para preparar el paquete.'
          : 'El paquete temporal caducó o cambió durante la verificación. Vuelve a Audio Studio para preparar el paquete.');
      }
      claimVerifiedRecovery(transferToken, accepted.lease);
      incomingTopic = accepted.topic;
    };
    const newPreviews: string[] = [];
    importPending.current = true;
    setIsImporting(true);
    setLastRemoved(null);
    setError(null);
    setImportNotice(null);
    try {
      // Preserve the strict native ZIP contract. When it is not a native
      // package, attempt the bounded external Audio Studio reader; both still
      // pass through the canonical manifest + SHA-256 validation.
      let files = selected;
      if (selected.length === 1 && /\.zip$/i.test(selected[0].name)) {
        try {
          files = await extractStudioZip(selected[0]);
        } catch (nativeError) {
          if (revision !== importRevision.current) return;
          if (transferToken) throw nativeError;
          try {
            files = await extractExternalStudioZip(selected[0]);
          } catch (externalError) {
            // A damaged native ZIP should retain its CRC32 diagnostic.
            if (nativeError instanceof Error && /CRC32/.test(nativeError.message)) throw nativeError;
            throw externalError;
          }
        }
      }
      if (revision !== importRevision.current) return;
      const prepared = localWav ? await prepareRoleplayManifestImport(files, { localWav: true }) : await prepareRoleplayManifestImport(files);
      // Never overwrite a newer ZIP import or edits made during validation.
      if (revision !== importRevision.current) return;
      // A validated package already loaded with identical editorial metadata
      // must be a no-op: no replacement prompt, new blob URLs or lost focus.
      // SHA-256 is required so manually replaced audio can never count as the
      // same package solely because its filename happens to match.
      const identicalPackage = scenarios.length === prepared.length &&
        scenarios.every((current, index) => {
          const incoming = prepared[index];
          return Boolean(current.sha256) &&
            current.sha256 === incoming.sha256 &&
            current.baseAudioFile?.name === incoming.baseAudioFile.name &&
            current.title === incoming.title &&
            current.durationLimitSec === incoming.durationLimitSec &&
            current.scriptPrompt === incoming.scriptPrompt &&
            (current.studioTurn ?? null) === (incoming.studioTurn ?? null) &&
            (current.studioSpeaker ?? null) === (incoming.studioSpeaker ?? null) &&
            (current.studioLanguage ?? null) === (incoming.studioLanguage ?? null) &&
            (current.sourceStartSec ?? null) === (incoming.sourceStartSec ?? null) &&
            (current.sourceEndSec ?? null) === (incoming.sourceEndSec ?? null);
        });
      if (identicalPackage) {
        if (transferToken) { acceptTransfer(); rememberPriorStudioProduction(transferToken); setTransferredTopic(incomingTopic); setImportedTransfer(transferToken); trackedImportRevision.current = revision; advanceProductionTransfer(transferToken, 'verified'); }
        if (!transferToken && studioTransfer && unavailableTransfer === studioTransfer) setManualRecoveryTransfer(studioTransfer);
        setImportNotice('Este paquete ya está importado y no tiene cambios. Conservamos los escenarios existentes.');
        return;
      }
      // A first import into the empty form stays one-click. A prepared package
      // must not silently erase a draft containing manual work; ask only
      // after all ZIP, manifest and checksum checks have passed.
      const hasEditedDraft = scenarios.length > 1 || scenarios.some((scenario) =>
        Boolean(scenario.title.trim()) ||
        Boolean(scenario.baseAudioFile) ||
        Boolean(scenario.scriptPrompt.trim()) ||
        scenario.durationLimitSec > 0,
      );
      if (hasEditedDraft && !window.confirm(
        'El paquete está verificado, pero importarlo reemplazará los escenarios que ya editaste. ' +
        'Guarda tu trabajo antes de continuar. ¿Reemplazar el borrador?',
      )) {
        setError('Importación cancelada. El borrador anterior se conservó.');
        return;
      }
      if (revision !== importRevision.current) return;
      // Allocate previews before consuming the package. Resource failures
      // must not leave a claimed reservation attached to an unaccepted draft.
      const next = prepared.map((scenario) => {
        const baseAudioPreview = URL.createObjectURL(scenario.baseAudioFile);
        newPreviews.push(baseAudioPreview);
        previewUrls.current.add(baseAudioPreview);
        return { ...scenario, id: generateId(), baseAudioPreview };
      });
      // Consume the exact media and reservation only after all previews exist.
      acceptTransfer();
      // Do not mutate browser resources inside the state updater: it may be
      // replayed. Even when an import becomes stale while React is batching,
      // return a new unchanged array to schedule orphan preview cleanup.
      setScenarios(prev => revision === importRevision.current ? next : [...prev]);
      setTransferredTopic(incomingTopic);
      if (transferToken) {
        rememberPriorStudioProduction(transferToken);
        setImportedTransfer(transferToken);
        trackedImportRevision.current = revision;
        advanceProductionTransfer(transferToken, 'verified');
        setImportNotice('Paquete de Audio Studio verificado. Selecciona el destinatario y revisa los escenarios antes de crear.');
      } else if (studioTransfer && unavailableTransfer === studioTransfer) {
        // A manually chosen package is not proof of the expired transfer identity.
        setManualRecoveryTransfer(studioTransfer);
        setImportNotice('Paquete importado y verificado manualmente. Consulta las sesiones existentes antes de asignarlo; no se ha recuperado el seguimiento de la transferencia anterior.');
      }
    } catch (cause) {
      if (revision === importRevision.current) {
        if (ownedRecovery.current?.token === transferToken) releaseOwnedRecovery();
        for (const url of newPreviews) {
          URL.revokeObjectURL(url);
          previewUrls.current.delete(url);
        }
        setError(cause instanceof Error ? cause.message : 'No se pudo importar el manifiesto.');
      }
    } finally {
      if (revision === importRevision.current) {
        const abandoned = discardPendingRecovery();
        if (abandoned) setUnavailableTransfer(abandoned);
        importPending.current = false;
        setIsImporting(false);
      }
    }
  };

  const importStudioTransfer = () => {
    if (!studioTransfer || importedTransfer === studioTransfer || manualRecoveryTransfer === studioTransfer || librarySource || importPending.current || createPending.current || directAttempt.current) return;
    const localFiles = peekLocalWavHandoff(studioTransfer);
    if (localFiles) { void importManifestFiles(localFiles, studioTransfer, true); return; }
    const file = peekStudioHandoff(studioTransfer);
    if (!file) {
      setUnavailableTransfer(studioTransfer);
      setError('El paquete temporal ya no está disponible. Vuelve a Audio Studio o importa un ZIP guardado.');
      return;
    }
    void importManifestFiles([file], studioTransfer);
  };
  const studioTransferAction = useRef(importStudioTransfer);
  studioTransferAction.current = importStudioTransfer;
  useEffect(() => {
    if (!studioTransfer || librarySource) return;
    // Preserve the immediate import and missing-package guidance for
    // conventional transfers. Only a pending exclusive reservation needs
    // protection from the first StrictMode cleanup.
    if (!captureStudioRecoveryDiscard(studioTransfer)) {
      studioTransferAction.current();
      return;
    }
    // StrictMode replays mount effects synchronously. Start protected
    // verification only after that cycle, so its first cleanup cannot
    // discard the lease. Real unmounts cancel this scheduled start.
    let active = true;
    queueMicrotask(() => {
      if (active) studioTransferAction.current();
    });
    return () => { active = false; };
  }, [studioTransfer, librarySource]);

  const validateForm = () => {
    if (isCustomGroup && (!customReady || submissionUncertain)) {
      setError('Comprueba la elegibilidad del grupo y resuelve cualquier intento sin confirmar antes de publicar.');
      return false;
    }
    if (!isCustomGroup && !isBulk && !selectedParticipantId) {
      pendingFieldValidation.current = null;
      setError('Selecciona el intérprete o candidato que recibirá el roleplay.');
      revealAssignmentStage('recipient');
      document.getElementById('roleplay-participant-select')?.focus();
      return false;
    }
    if (isCandidateBulk && (eligibilityLoading || !eligibility || eligibility.eligibleCount === 0)) {
      setError('Comprueba que haya candidatos elegibles antes de iniciar la asignación masiva.');
      if (guidedAssignment) focusReviewSection('roleplay-recipient-heading');
      return false;
    }
    if (librarySource) {
      if (librarySource.scenarios.length === 0) {
        setError('La plantilla no contiene escenarios. Elige otra plantilla antes de asignar.');
        if (guidedAssignment) focusReviewSection('roleplay-package-heading');
        return false;
      }
      return true;
    }
    if (scenarios.length === 0 || scenarios.length > ROLEPLAY_MAX_SCENARIOS) {
      setError(`Agrega entre 1 y ${ROLEPLAY_MAX_SCENARIOS} escenarios antes de crear el roleplay.`);
      if (guidedAssignment) focusReviewSection('roleplay-package-heading');
      return false;
    }
    for (const [index, scenario] of scenarios.entries()) {
      if (!scenario.title.trim()) {
        const message = `El escenario ${index + 1} necesita un título.`;
        pendingFieldValidation.current = { scenarioId: scenario.id, field: 'title', message };
        setError(message);
        revealAssignmentStage('package');
        setValidationFocus({
          scenarioId: scenario.id, field: 'title', requestId: ++validationFocusSequence.current,
        });
        return false;
      }
      if (!scenario.baseAudioFile) {
        const message = `El escenario ${index + 1} necesita un audio válido.`;
        pendingFieldValidation.current = { scenarioId: scenario.id, field: 'audio', message };
        setError(message);
        revealAssignmentStage('package');
        setValidationFocus({
          scenarioId: scenario.id, field: 'audio', requestId: ++validationFocusSequence.current,
        });
        return false;
      }
    }
    // A manifest may have changed after import, or another component may
    // supply an audio that bypasses the card's selection-time validation.
    // Reject it before constructing or transferring a potentially huge body.
    const preflight = inspectRoleplayAdminAudioDraft(scenarios);
    if (preflight.invalid) {
      const { index, message } = preflight.invalid;
      const scenario = scenarios[index];
      pendingFieldValidation.current = scenario ? { scenarioId: scenario.id, field: 'audio', message } : null;
      setError(message);
      revealAssignmentStage('package');
      if (scenario) setValidationFocus({
        scenarioId: scenario.id, field: 'audio', requestId: ++validationFocusSequence.current,
      });
      return false;
    }
    pendingFieldValidation.current = null;
    return true;
  };

  const handleCreate = async () => {
    if (customBlocked) return; // No group publication without a verified explicit selection and server opt-in.
    if (directReview || directObservationPending.current || keyedAttempt.current || createPending.current || importPending.current || (!directAttempt.current && !validateForm())) return;
    if (!confirmRoleplayCreationRetry(submissionUncertain, Boolean(directAttempt.current), message => window.confirm(message))) return;
    if (isCustomGroup && (!customGroup || !window.confirm(`Se solicitará crear sesiones exclusivamente para los ${customGroup.ids.length} destinatarios seleccionados (${customGroup.eligibleCount} elegibles en la última consulta). El servidor volverá a comprobar la elegibilidad, que puede cambiar. ${participantType === 'selected-candidates' ? 'No se cambiarán etapas ni se enviarán correos. ' : ''}¿Confirmas publicar este grupo?`))) return;
    if (isCandidateBulk && !window.confirm(
      'Se preparará un roleplay para todos los candidatos elegibles según el estado actual del servidor. No se modificarán sus etapas de selección ni se enviarán correos. ¿Confirmas la asignación masiva?'
    )) return;
    const trackedToken = importedTransfer && trackedImportRevision.current === importRevision.current ? importedTransfer : null;
    // A recovered file is not evidence of the missing transfer's publication status.
    if (!submissionUncertain && !directAttempt.current && !trackedToken && !librarySource &&
        manualRecoveryTransfer !== null && manualRecoveryTransfer === studioTransfer &&
        !window.confirm('El seguimiento de la transferencia anterior no se recuperó. Consulta las sesiones existentes para evitar duplicados. ¿Confirmas iniciar una nueva asignación?')) return;
    // A fresh form must not bypass the earlier Studio warning. This is advisory
    // package-level tracking, so explicit reassignment remains possible.
    if (!submissionUncertain && !directAttempt.current && trackedToken &&
        priorStudioProduction?.token === trackedToken &&
        !window.confirm(
          'Este paquete tiene una creación anterior confirmada o un intento sin confirmar. ' +
          'El seguimiento no identifica destinatarios. Consulta las sesiones existentes para evitar duplicados. ' +
          '¿Confirmas iniciar una nueva asignación?',
        )) return;
    if (directAttempt.current || useDirectUpload) {
      setDirectObservation(null);
      createPending.current = true;
      setIsCreating(true);
      setError(null);
      try {
        if (!directAttempt.current) {
          const files = scenarios.map(s=>s.baseAudioFile!);
          const assignment = {
            interpreterId: Number(selectedParticipantId),
            scenarios: scenarios.map(s=>({
              title:s.title.trim(),durationLimitSec:s.durationLimitSec || null,scriptPrompt:s.scriptPrompt.trim() || null,
              studioTurn:s.studioTurn ?? null,studioSpeaker:s.studioSpeaker ?? null,studioLanguage:s.studioLanguage ?? null,
              sourceStartSec:s.sourceStartSec ?? null,sourceEndSec:s.sourceEndSec ?? null,
            })),
          };
          const upload = createConfiguredRoleplayUploadController(files,assignment);
          directAttempt.current = createDirectRoleplayFormController(assignment,{upload:upload.run,consolidate:consolidatePreparedRoleplaySlot,publish:publishConsolidatedRoleplay});
          setDirectReviewReference(typeof upload.requestKey === 'string' ? parseDirectReservationReference(upload.requestKey) : null);
          setDirectLocked(true);
        }
        const controller=new AbortController();
        directAbort.current=controller;
        recordProductionAttempt(trackedToken, 'unconfirmed');
        const result=await directAttempt.current.run({signal:controller.signal,onProgress:setDirectProgress});
        setSubmissionUncertain(false);
        recordProductionAttempt(trackedToken, 'created');
        setSuccess({link:result.inviteLink,participantName:selectedParticipant?.name || 'Intérprete',
          sessionId: isConfirmedRoleplaySessionId(result.sessionId) ? result.sessionId : undefined,
          topic: !librarySource && transferredTopic ? { ...transferredTopic } : undefined});
      } catch (error) {
        if (error instanceof DirectUploadReviewRequired) {
          setDirectReview(error.reason);
          setDirectReviewReference(previous => previous ?? error.requestKey);
          setError(error.reason === 'RESERVATION_EXPIRED'
            ? 'La reserva de subida ha caducado. Conserva esta pestaña y consulta las sesiones existentes antes de solicitar una revisión de la reserva. No inicies otra creación.'
            : 'No se pudo confirmar la reserva de subida. Conserva esta pestaña y solicita una revisión de la reserva antes de iniciar otra creación.');
        } else setError(directAttempt.current
          ? 'La operación se interrumpió. Conserva esta pestaña y pulsa «Continuar creación» para recuperar el mismo intento. No vuelvas a crear el ejercicio desde otra pestaña.'
          : 'No fue posible preparar la subida directa. Revisa los datos del ejercicio.');
      } finally {
        directAbort.current=null;
        createPending.current=false;
        setIsCreating(false);
      }
      return;
    }
    // A large legacy multipart request may exhaust the small Next.js VPS.
    // Ask before constructing FormData or posting any bytes. Declining must
    // preserve all edited clips, their order and the selected participant.
    if (!librarySource && selectedAudioBytes > LARGE_AUDIO_BATCH_CONFIRM_BYTES &&
        !window.confirm(
          `Estás a punto de enviar ${(selectedAudioBytes / (1024 * 1024)).toFixed(1)} MiB de audio al servidor. ` +
          'En un servidor con memoria limitada, una carga tan grande podría interrumpir el servicio. ' +
          'Puedes cancelar y reutilizar una plantilla de la biblioteca, si ya existe. ' +
          '¿Confirmas enviar estos archivos ahora?',
        )) return;
    createPending.current = true;

    setIsCreating(true);
    setExistingSession(null);
    setError(null);
    // Preserve an earlier uncertain result until a successful creation.
    // A later rejection does not establish that the previous request rolled back.

    try {
      const formData = new FormData();
      formData.append('participantType', participantType);
      if (openingAssignmentEnabled) formData.append('requiresBilingualOpening', String(requiresOpening || librarySource?.requiresOpening === true));
      if (isCustomGroup && customGroup) customGroup.ids.forEach(id=>formData.append('selectedParticipantId',String(id)));
      else if (!isBulk) formData.append('participantId', selectedParticipantId);
      if (librarySource) {
        formData.append('librarySessionId', librarySource.id);
        formData.append('libraryFingerprint', librarySource.fingerprint);
      } else {
        formData.append('scenarios', JSON.stringify(scenarios.map(s => ({
          title: s.title.trim(),
          durationLimitSec: s.durationLimitSec || 0,
          scriptPrompt: s.scriptPrompt,
          studioTurn: s.studioTurn ?? null,
          studioSpeaker: s.studioSpeaker ?? null,
          studioLanguage: s.studioLanguage ?? null,
          sourceStartSec: s.sourceStartSec ?? null,
          sourceEndSec: s.sourceEndSec ?? null,
        }))));
        for (const scenario of scenarios) {
          if (scenario.baseAudioFile) formData.append('scenarioAudios', scenario.baseAudioFile);
        }
        formData.append('scenarioAudioSha256', JSON.stringify(scenarios.map((scenario) => scenario.sha256 ?? null)));
      }

      // A network failure or an unreadable response may happen after the DB
      // transaction committed. Do not imply the request definitely failed.
      const unknownResultMessage = 'No se pudo confirmar el resultado de la creación.';
      const useKeyedCreation = creationRecoveryEnabled && receiptRecoveryEnabled && participantType === 'interpreter';
      if (useKeyedCreation) {
        // Local preparation is not a network attempt. Validate the reference
        // before retaining it or marking the Studio transfer unconfirmed.
        try {
          const attempt = {
            key: crypto.randomUUID(), scenarioCount: librarySource?.scenarios.length ?? scenarios.length, trackedToken,
          };
          formatCreationRecoveryReference(attempt);
          keyedAttempt.current = attempt;
          setKeyedStatus('IN_PROGRESS');
        } catch {
          setError('No se pudo preparar la referencia de recuperación. No se enviaron audios en este intento. Comprueba que el navegador admite una conexión segura y vuelve a intentarlo.');
          return;
        }
      }
      const publication = keyedAttempt.current ? new AbortController() : null;
      keyedPublicationAbort.current = publication;
      let res: Response;
      try {
        recordProductionAttempt(trackedToken, 'unconfirmed');
        res = await awaitPublication(fetch('/api/admin/roleplays', {
          method: 'POST',
          body: formData,
          ...(keyedAttempt.current ? { headers: { 'Idempotency-Key': keyedAttempt.current.key }, signal: publication!.signal } : {}),
        }), publication?.signal);
      } catch {
        setSubmissionUncertain(true);
        throw new Error(unknownResultMessage);
      }

      // A transport, timeout or proxy response can arrive after commit.
      // Never echo its body or treat it as proof of rollback.
      if (typeof res.status === 'number' &&
          (res.status >= 500 || [408, 425, 429, 499].includes(res.status))) {
        setSubmissionUncertain(true);
        throw new Error(unknownResultMessage);
      }

      let raw: unknown;
      try {
        raw = await awaitPublication(res.json(), publication?.signal);
      } catch {
        setSubmissionUncertain(true);
        throw new Error(unknownResultMessage);
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
          typeof (raw as { success?: unknown }).success !== 'boolean' ||
          ((raw as { success: boolean }).success &&
            (!(raw as { data?: unknown }).data ||
             typeof (raw as { data?: unknown }).data !== 'object' ||
             Array.isArray((raw as { data?: unknown }).data)))) {
        setSubmissionUncertain(true);
        throw new Error(unknownResultMessage);
      }

      const data = raw as {
        success: boolean;
        error?: unknown;
        sessionId?: unknown;
        status?: unknown;
        data?: {
          bulk?: boolean;
          createdCount?: number;
          skippedCount?: number;
          requestedCount?: number;
          unavailableCount?: number;
          sessionIds?: unknown;
          scenarioCount?: number;
          inviteLink?: string;
          sessionId?: string;
        };
      };
      if (!data.success) {
        // A successful HTTP status contradicts a failure envelope. The
        // creation endpoint uses non-2xx for definitive rejections.
        if (res.ok === true) {
          setSubmissionUncertain(true);
          throw new Error(unknownResultMessage);
        }
        // Catálogo canónico de estados bloqueantes (ver
        // src/lib/roleplay-assignment-ownership.ts). Evita presentar un enlace
        // ante un 409 cuyo estado no sea un estado de sesión conocido.
        if (res.status === 409 && participantType === 'candidate' &&
            !keyedAttempt.current && !submissionUncertain &&
            isConfirmedRoleplaySessionId(data.sessionId) &&
            typeof data.status === 'string' &&
            ['DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED'].includes(data.status)) {
          setExistingSession({ id: data.sessionId, recipient: selectedParticipantId });
          setError(`El candidato ya tiene una sesión de roleplay existente (estado ${data.status}). Consulta la sesión antes de crear otra.`);
          return;
        }
        throw new Error(typeof data.error === 'string' && data.error.trim()
          ? data.error : 'El servidor rechazó la creación del roleplay.');
      }
      // A non-error HTTP status must not manufacture a success view when
      // the backend's session identity / bulk counters are missing. Keep
      // compatibility with older single-session responses providing either
      // an inviteLink or a sessionId.
      const payload = data.data;
      const validBulk = payload?.bulk === true &&
        Number.isSafeInteger(payload.createdCount) && (payload.createdCount ?? 0) > 0 &&
        Number.isSafeInteger(payload.skippedCount) && (payload.skippedCount ?? -1) >= 0 &&
        Number.isSafeInteger(payload.scenarioCount) && (payload.scenarioCount ?? 0) > 0 &&
        (payload.scenarioCount ?? 0) <= ROLEPLAY_MAX_SCENARIOS;
      const validSingle = (payload?.bulk === undefined || payload?.bulk === false) &&
        ((typeof payload?.inviteLink === 'string' && payload.inviteLink.trim().length > 0) ||
          (typeof payload?.sessionId === 'string' && payload.sessionId.trim().length > 0));
      const validCustom = !isCustomGroup || (Boolean(customGroup) && validBulk &&
        payload?.requestedCount === customGroup?.ids.length &&
        Number.isSafeInteger(payload?.unavailableCount) && (payload?.unavailableCount ?? -1) >= 0 &&
        (payload?.createdCount ?? 0) + (payload?.skippedCount ?? 0) + (payload?.unavailableCount ?? 0) === customGroup?.ids.length &&
        payload?.scenarioCount === scenarioCount && Array.isArray(payload?.sessionIds) &&
        payload.sessionIds.length === payload.createdCount && payload.sessionIds.every(isConfirmedRoleplaySessionId) &&
        new Set(payload.sessionIds).size === payload.sessionIds.length);
      if (!payload || res.ok === false || (!validBulk && !validSingle) || !validCustom) {
        setSubmissionUncertain(true);
        throw new Error(unknownResultMessage);
      }

      // A keyed publication must identify the same kind of session as its receipt.
      // A link alone is not sufficient evidence to discard the original key.
      if (keyedAttempt.current && (!validSingle || !isConfirmedRoleplaySessionId(payload.sessionId) ||
          payload.scenarioCount !== keyedAttempt.current.scenarioCount)) {
        setSubmissionUncertain(true);
        throw new Error(unknownResultMessage);
      }
      keyedAttempt.current = null;
      setKeyedStatus(null);
      setSubmissionUncertain(false);
      recordProductionAttempt(trackedToken, 'created');
      if (payload.bulk) {
        setSuccess({
          link: `${window.location.origin}/admin/roleplays`,
          participantName: isCandidateBulk || participantType === 'selected-candidates' ? `${payload.createdCount} candidato(s)` : `${payload.createdCount} intérprete(s) activo(s)`,
          bulkResult: { created: payload.createdCount!, skipped: payload.skippedCount!, unavailable: isCustomGroup ? payload.unavailableCount! : 0, scenarios: payload.scenarioCount! },
          summary: `${payload.createdCount} sesiones creadas · ${payload.skippedCount} omitidas${isCustomGroup ? ` · ${payload.unavailableCount} no disponibles de ${payload.requestedCount} seleccionados` : ''}. ${payload.scenarioCount} escenarios ${librarySource ? 'reutilizados desde la biblioteca' : 'subidos una vez y compartidos entre sesiones'}.`,
        });
      } else {
        setSuccess({
          link: payload.inviteLink || `${window.location.origin}/roleplays/${payload.sessionId}`,
          sessionId: isConfirmedRoleplaySessionId(payload.sessionId) ? payload.sessionId : undefined,
          topic: !librarySource && transferredTopic ? { ...transferredTopic } : undefined,
          participantName: participantType === 'interpreter'
            ? interpreters.find(i => i.id === parseInt(selectedParticipantId))?.name || 'Intérprete'
            : candidates.find(c => c.id === parseInt(selectedParticipantId))?.name || 'Candidato',
        });
      }
    } catch (err) {
      if (keyedAttempt.current) setSubmissionUncertain(true);
      setError(err instanceof Error ? err.message : 'Failed to create roleplay');
    } finally {
      keyedPublicationAbort.current = null;
      createPending.current = false;
      setIsCreating(false);
    }
  };


  const copyRecoveryReference = async () => {
    const attempt = keyedAttempt.current;
    if (!attempt) return;
    try {
      await navigator.clipboard.writeText(formatCreationRecoveryReference(attempt));
      setReferenceCopyNotice('Referencia copiada.');
    } catch {
      setReferenceCopyNotice('No se pudo copiar automáticamente. Selecciona y copia el campo de referencia.');
    }
  };

  const restoreCreationReference = () => {
    if (!receiptRecoveryEnabled || keyedAttempt.current || createPending.current || importPending.current || directAttempt.current) return;
    const reference = parseCreationRecoveryReference(recoveryInput);
    if (!reference) {
      setRecoveryInputError('Introduce una referencia de recuperación válida.');
      return;
    }
    // A restored reference is not linked to the current editorial draft.
    // Do not credit an unrelated Studio transfer or infer its destination.
    keyedAttempt.current = { ...reference, trackedToken: null };
    setKeyedStatus('IN_PROGRESS');
    setSubmissionUncertain(true);
    setRecoveryInputError(null);
    setRecoveryInput('');
    setError(null);
    void checkCreationReceipt();
  };

  const checkCreationReceipt = async () => {
    const attempt = keyedAttempt.current;
    if (!attempt || createPending.current || importPending.current || keyedStatus === 'COMPLETED') return;
    createPending.current = true;
    setKeyedStatus('CHECKING');
    try {
      const result = await recoverSingleRoleplayCreation(attempt.key, attempt.scenarioCount);
      if (keyedAttempt.current !== attempt) return;
      setKeyedStatus(result.status);
      if (result.status === 'COMPLETED') {
        setRecoveredSessionId(result.sessionId);
        setError(null);
        setSubmissionUncertain(false);
        recordProductionAttempt(attempt.trackedToken, 'created');
      }
    } finally {
      createPending.current = false;
    }
  };

  if (success) {
    return (
      <div className="glass p-8 rounded-3xl border border-[var(--border)] text-center animate-in fade-in">
        <div className="w-20 h-20 bg-green-500/10 rounded-2xl flex items-center justify-center mx-auto mb-6">
          <Mic2 size={40} className="text-[var(--theme-success)]" />
        </div>
        <h2 className="text-2xl font-bold text-[var(--foreground)] mb-2">{success.summary ? 'Roleplays creados correctamente' : '¡Roleplay creado correctamente!'}</h2>
        <p className="text-[var(--text-secondary)] mb-6">
          Creado para <span className="font-bold text-[var(--foreground)]">{success.participantName}</span>
        </p>
        <p className="text-[var(--text-secondary)] mb-6">{success.bulkResult?.scenarios ?? librarySource?.scenarios.length ?? scenarios.length} escenarios configurados</p>
        {(participantType === 'candidate' || isCandidateBulk || participantType === 'selected-candidates') && (
          <div className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4 text-left text-sm">
            <p className="font-semibold text-[var(--foreground)]">Ejercicio preparado; acceso del candidato pendiente de comprobar</p>
            <p className="mt-1 text-[var(--text-secondary)]">Comprueba que cada candidato pueda iniciar sesión con el correo de su postulación y que su etapa de evaluación esté habilitada. Crear el ejercicio no activa cuentas, no cambia etapas ni envía invitaciones por correo.</p>
            <Link href="/recruitment" className="mt-2 inline-flex min-h-11 items-center font-semibold text-[var(--theme-link)] underline">Revisar reclutamiento</Link>
          </div>
        )}
        {success.summary && <p className="text-sm text-[var(--text-secondary)] mb-6">{success.summary}</p>}
        {success.bulkResult && (success.bulkResult.skipped > 0 || success.bulkResult.unavailable > 0) && (
          <section aria-label="Resultado de asignación con omisiones" className="mb-4 space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4 text-left text-sm">
            <h3 className="font-semibold text-[var(--theme-warning)]">No todos los destinatarios recibieron una nueva sesión</h3>
            <p className="text-[var(--text-secondary)]">La creación de las sesiones indicadas está confirmada. Los destinatarios omitidos o no disponibles no deben considerarse nuevas asignaciones. Consulta las sesiones existentes y verifica la elegibilidad antes de repetir el grupo.</p>
          </section>
        )}
        {editorialTopicsEnabled && success.sessionId && success.topic && <PublishedRoleplayTopic sessionId={success.sessionId} selection={success.topic}/>}
        {transferredTopic && (!editorialTopicsEnabled || !success.sessionId) && <p className="mb-4 text-sm text-[var(--text-secondary)]">La sesión está creada. La categoría no se guardó automáticamente; puedes clasificarla en la biblioteca cuando esté habilitada la edición temática.</p>}
        {productionBackupWarning && <p role="status" className="mb-4 text-sm text-[var(--theme-warning)]">La creación está confirmada, pero el respaldo local cambió o no se pudo actualizar. Consulta las sesiones existentes antes de repetirla.</p>}
        {detachedRecovery && <p role="status" className="mb-4 text-sm text-[var(--theme-warning)]">La creación corresponde a un borrador modificado y no se registró en el respaldo original de Audio Studio. Consulta las sesiones existentes antes de repetirla.</p>}
        {importedTransfer && <section aria-label="Continuar proyecto de Audio Studio" className="mb-4 space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4 text-left text-sm">
          <h3 className="font-semibold text-[var(--foreground)]">¿El proyecto tiene más partes?</h3>
          <p className="text-[var(--text-secondary)]">Vuelve al paso de recuperación, selecciona la misma grabación y recupera el respaldo local autorizado o abre el JSON maestro. Después revisa el seguimiento de producción y elige la siguiente parte pendiente.</p>
          <p className="text-xs text-[var(--text-secondary)]">La grabación no se conserva al salir del editor. Una creación confirmada no implica que todos los destinatarios hayan recibido el ejercicio. Verifica el resultado antes de repetir una parte.</p>
        </section>}
        <div className="mb-6 p-4 bg-[var(--theme-surface-muted)] rounded-xl">
          <label htmlFor="roleplay-result-link" className="mb-2 block text-sm font-semibold text-[var(--foreground)]">{success.bulkResult ? 'Enlace al listado administrativo (no es una invitación)' : 'Enlace de invitación del participante'}</label>
          <input id="roleplay-result-link" 
            type="text" 
            value={success.link} 
            readOnly
            className="w-full bg-[var(--theme-control-bg)] border border-[var(--theme-control-border)] rounded-xl py-3 px-4 text-[var(--theme-control-text)] text-sm text-center"
          />
        </div>
        <div className="flex flex-wrap gap-3 justify-center">
          <button 
            onClick={() => navigator.clipboard.writeText(success.link)}
            className="px-6 py-3 theme-action-primary rounded-xl font-bold transition-colors flex items-center gap-2"
          >
            Copiar enlace
          </button>
          {success.sessionId && <Link href={'/admin/roleplays/' + encodeURIComponent(success.sessionId)} prefetch={false} className="px-6 py-3 theme-action-secondary rounded-xl font-bold">Consultar sesión creada</Link>}
          {importedTransfer && <Link href={studioReturnHref} prefetch={false} className="px-6 py-3 theme-action-secondary rounded-xl font-bold">Volver a Audio Studio</Link>}
          <Link 
            href="/admin/roleplays"
            className="px-6 py-3 bg-[var(--theme-surface-muted)] hover:bg-[var(--theme-hover)] text-[var(--foreground)] rounded-xl font-bold transition-colors"
          >
            Ver todos los roleplays
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="glass rounded-3xl border border-[var(--border)] p-4 sm:p-6 space-y-5">
      {productionBackupWarning && <p role="status" className="text-sm text-[var(--theme-warning)]">No se pudo actualizar el respaldo local del intento de producción. Conserva esta pestaña y consulta las sesiones existentes antes de repetir.</p>}
      {detachedRecovery && <p role="status" className="text-sm text-[var(--theme-warning)]">El borrador ya no corresponde al paquete verificado. Se liberó la reserva del respaldo original; los cambios actuales y su publicación no actualizarán ese respaldo. Vuelve a Audio Studio para preparar otro paquete si necesitas conservar el seguimiento.</p>}
      {receiptRecoveryEnabled && keyedStatus === null && !directLocked && (
        <details className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
          <summary className="cursor-pointer font-semibold text-sm text-[var(--foreground)]">Recuperar una creación anterior</summary>
          <form className="mt-3 space-y-2" onSubmit={event => { event.preventDefault(); if (recoveryInput.trim()) restoreCreationReference(); }}>
            {!creationRecoveryEnabled && <p role="status" className="text-sm text-[var(--theme-warning)]">La creación con clave está pausada. Puedes consultar recibos anteriores, pero las nuevas creaciones utilizan el flujo tradicional.</p>}
            <p className="text-sm text-[var(--text-secondary)]">Si guardaste una referencia, puedes consultar el resultado con la misma cuenta de administrador. No se enviarán audios. El borrador actual quedará bloqueado mientras revisas el intento.</p>
            <label htmlFor="roleplay-recovery-reference" className="block text-sm font-medium text-[var(--foreground)]">Referencia de recuperación</label>
            <input id="roleplay-recovery-reference" type="text" value={recoveryInput}
              onChange={event => { setRecoveryInput(event.target.value); setRecoveryInputError(null); }}
              maxLength={80} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" disabled={isCreating || isImporting}
              aria-invalid={Boolean(recoveryInputError)}
              aria-describedby={recoveryInputError ? "roleplay-recovery-reference-error" : undefined}
              className="min-h-11 w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 text-sm text-[var(--theme-control-text)]"/>
            {recoveryInputError && <p id="roleplay-recovery-reference-error" role="alert" className="text-sm text-[var(--theme-danger)]">{recoveryInputError}</p>}
            <button type="submit" disabled={isCreating || isImporting || !recoveryInput.trim()}
              className="min-h-11 w-full rounded-xl theme-action-secondary px-3 py-2 text-sm font-semibold disabled:opacity-50 sm:w-auto">Recuperar intento anterior</button>
          </form>
        </details>
      )}
      <fieldset disabled={directLocked || keyedStatus !== null || (isCustomGroup && (isCreating || submissionUncertain))} className="min-w-0 space-y-5">
      <nav aria-label="Etapas de asignación" className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-[var(--foreground)]">Flujo de asignación</p>
          <button type="button" disabled={reviewNavigationBlocked} aria-pressed={guidedAssignment}
            onClick={()=>{if (guidedAssignment) setAssignmentGuided(false); else {
              const initial = studioTransfer && importedTransfer !== studioTransfer && manualRecoveryTransfer !== studioTransfer ? 'package' : 'recipient';
              setAssignmentStage(initial); setAssignmentGuided(true);
            }}}
            className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">{guidedAssignment ? 'Vista completa de asignación' : 'Activar vista guiada de asignación'}</button>
        </div>
        {guidedAssignment && verifiedStudioTransfer && <p className="text-xs font-medium text-[var(--theme-success)]">Transferencia de Audio Studio verificada. Revisa los escenarios antes de crear.</p>}
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {([
            {id:'roleplay-recipient-heading',stage:'recipient',title:'1. Destinatario',detail:recipientReviewDetail},
            {id:'roleplay-package-heading',stage:'package',title:'2. Paquete y escenarios',detail:`${readyScenarioCount} de ${scenarioCount} escenarios con título y audio`},
            {id:'roleplay-review-heading',stage:'review',title:'3. Revisión final',detail:'Comprobar antes de crear'},
          ] as const).map(step=><li key={step.id} className="min-w-0">
            <button type="button" aria-current={guidedAssignment && assignmentStage === step.stage ? 'step' : undefined} disabled={reviewNavigationBlocked} onClick={()=>focusReviewSection(step.id)} className={cn('min-h-11 w-full rounded-lg border border-[var(--theme-control-border)] p-2 text-left text-xs disabled:opacity-50',guidedAssignment && assignmentStage === step.stage && 'ring-1 ring-[var(--theme-link)]')}>
              <span className="block font-semibold text-[var(--foreground)]">{step.title}</span>
              <span className="block break-words text-[var(--text-secondary)]">{step.detail}</span>
            </button>
          </li>)}
        </ol>
        <p className="text-xs text-[var(--text-secondary)]">{guidedAssignment ? 'Cambia de etapa sin perder tus datos. La creación y sus validaciones son independientes.' : 'Estos accesos solo cambian el foco. La creación y sus validaciones son independientes.'}</p>
      </nav>
      <div id="roleplay-assignment-recipient" hidden={guidedAssignment && assignmentStage !== 'recipient'} className={cn('space-y-5',guidedAssignment && guidedStyles.enter)}>
      <div>
        <h3 id="roleplay-recipient-heading" tabIndex={-1} className="scroll-mt-6 text-lg font-bold text-[var(--foreground)] mb-2 focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">¿A quién se asignará?</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={participantType === 'interpreter'}
            onClick={() => changeParticipantType('interpreter')}
            className={cn(
              "p-4 rounded-2xl border-2 transition-all flex items-center justify-center gap-3",
              participantType === 'interpreter'
                ? "border-blue-500 bg-blue-500/10"
                : "border-[var(--border)] hover:border-[var(--theme-control-border)]"
            )}
          >
            <User size={24} className={cn(participantType === 'interpreter' ? 'text-[var(--theme-link)]' : 'text-[var(--text-secondary)]')} />
            <span className={cn(participantType === 'interpreter' ? 'text-[var(--theme-link)]' : 'text-[var(--text-secondary)]')}>
              Intérprete
            </span>
          </button>
          <button
            type="button"
            aria-pressed={participantType === 'candidate'}
            onClick={() => changeParticipantType('candidate')}
            className={cn(
              "p-4 rounded-2xl border-2 transition-all flex items-center justify-center gap-3",
              participantType === 'candidate'
                ? "border-green-500 bg-green-500/10"
                : "border-[var(--border)] hover:border-[var(--theme-control-border)]"
            )}
          >
            <UserPlus size={24} className={cn(participantType === 'candidate' ? 'text-[var(--theme-success)]' : 'text-[var(--text-secondary)]')} />
            <span className={cn(participantType === 'candidate' ? 'text-[var(--theme-success)]' : 'text-[var(--text-secondary)]')}>
              Candidato
            </span>
          </button>
          <button
            type="button"
            aria-pressed={participantType === 'all-active-interpreters'}
            onClick={() => changeParticipantType('all-active-interpreters')}
            className={cn(
              "p-4 rounded-2xl border-2 transition-all flex flex-col items-center justify-center gap-2",
              participantType === 'all-active-interpreters' ? "border-blue-500 bg-blue-500/10" : "border-[var(--border)] hover:border-[var(--theme-control-border)]"
            )}
          >
            <UserPlus size={24} className={cn(participantType === 'all-active-interpreters' ? 'text-[var(--theme-link)]' : 'text-[var(--text-secondary)]')} />
            <span className={cn("text-center", participantType === 'all-active-interpreters' ? 'text-[var(--theme-link)]' : 'text-[var(--text-secondary)]')}>Todos los intérpretes activos</span>
          </button>
          <button type="button" aria-pressed={isCandidateBulk} onClick={() => changeParticipantType('all-candidates')} className={cn('p-4 rounded-2xl border-2 transition-all flex flex-col items-center justify-center gap-2', isCandidateBulk ? 'border-green-500 bg-green-500/10' : 'border-[var(--border)] hover:border-[var(--theme-control-border)]')}>
            <UserPlus size={24} className={isCandidateBulk ? 'text-[var(--theme-success)]' : 'text-[var(--text-secondary)]'} />
            <span className={cn('text-center', isCandidateBulk ? 'text-[var(--theme-success)]' : 'text-[var(--text-secondary)]')}>Todos los candidatos</span>
          </button>
          <button type="button" aria-pressed={participantType === 'selected-interpreters'} disabled={isCreating || submissionUncertain} onClick={()=>changeParticipantType('selected-interpreters')} className={cn('p-4 rounded-2xl border-2 min-h-11 font-semibold disabled:opacity-50',participantType==='selected-interpreters'?'border-[var(--theme-link)] bg-[var(--theme-surface-muted)]':'border-[var(--border)]')}>{customGroupPublicationEnabled ? 'Grupo de intérpretes' : 'Grupo de intérpretes (vista previa)'}</button>
          <button type="button" aria-pressed={participantType === 'selected-candidates'} disabled={isCreating || submissionUncertain} onClick={()=>changeParticipantType('selected-candidates')} className={cn('p-4 rounded-2xl border-2 min-h-11 font-semibold disabled:opacity-50',participantType==='selected-candidates'?'border-[var(--theme-link)] bg-[var(--theme-surface-muted)]':'border-[var(--border)]')}>{customGroupPublicationEnabled ? 'Grupo de candidatos' : 'Grupo de candidatos (vista previa)'}</button>
        </div>
      </div>

      {isCustomRoleplayRecipientType(participantType) ? <CustomRecipientPicker key={participantType} type={participantType} participants={participants} publicationEnabled={customGroupPublicationEnabled} onVerified={setVerifiedGroup}/> : isBulk ? (
        <div className="p-4 rounded-xl border border-blue-500/20 bg-blue-500/5">
          <p className="font-semibold text-[var(--foreground)]">Asignación masiva</p>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            {isCandidateBulk
              ? 'Se preparará una sesión individual para cada candidato con una postulación abierta y sin una sesión que impida asignarla. No se cambian etapas ni se envían correos.'
              : 'Se creará una sesión para los intérpretes elegibles con estado «Activo».'}
            {!isCandidateBulk && (activeInterpreterCount > 0 ? ` Hay ${activeInterpreterCount} activos en la lista.` : ' El servidor verificará el total antes de crear sesiones.')}
          </p>
          <p className="text-xs text-[var(--text-secondary)] mt-2">Se omiten las sesiones anteriores que impidan una nueva asignación. Los audios se cargan una sola vez y se reutilizan según la elegibilidad verificada en el servidor.</p>
          {eligibilityLoading && <p role="status" className="mt-3 text-sm text-[var(--theme-link)]">Verificando destinatarios elegibles…</p>}
          {eligibility && !eligibilityLoading && (
            <p role="status" className="mt-3 text-sm font-medium text-[var(--theme-link)]">
              Vista previa (solo lectura): {eligibility.eligibleCount} elegibles de {eligibility.activeCount} {isCandidateBulk ? 'candidatos con postulación abierta' : 'activos'}; {eligibility.skippedCount} omitidos por sesiones previas.
            </p>
          )}
          {eligibilityError && <p role="alert" className="mt-3 text-xs text-[var(--theme-warning)]">{eligibilityError}</p>}
          <p className="mt-2 text-xs text-[var(--text-secondary)]">Esta vista previa puede cambiar; al crear, el servidor vuelve a comprobar la elegibilidad.</p>
        </div>
      ) : (
        <div className="space-y-2">
          <label htmlFor="roleplay-participant-search" className="block text-sm font-semibold text-[var(--foreground)]">
            Buscar {participantType === 'candidate' ? 'candidato' : 'intérprete'}
          </label>
          <input
            id="roleplay-participant-search"
            type="search"
            autoComplete="off"
            value={participantSearch}
            onChange={(event) => setParticipantSearch(event.currentTarget.value)}
            placeholder="Nombre, correo o identificador…" aria-describedby="roleplay-participant-search-status"
            className="w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-4 py-2.5 text-[var(--theme-control-text)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--theme-focus)]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p id="roleplay-participant-search-status" role="status" className="text-xs text-[var(--text-secondary)]">{matchingParticipants.length} de {participants.length} destinatarios{search ? ' coinciden con la búsqueda' : ' disponibles en la lista'}.{selectedParticipant && search && !matchingParticipants.some(item=>item.id===selectedParticipant.id) ? ' La selección anterior se conserva.' : ''}</p>
            {participantSearch && <button type="button" onClick={()=>setParticipantSearch('')} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Limpiar búsqueda</button>}
          </div>
          <label htmlFor="roleplay-participant-select" className="block text-sm text-[var(--text-secondary)]">
            Destinatario · {matchingParticipants.length} coincidencia(s)
          </label>
          <select
            id="roleplay-participant-select"
            disabled={isCreating || directLocked || keyedStatus !== null || submissionUncertain}
            value={selectedParticipantId}
            onChange={(event) => selectParticipant(event.currentTarget.value)}
            className="w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-4 py-3 text-[var(--theme-control-text)] focus:border-[var(--theme-focus)]"
          >
            <option value="">Selecciona un {participantType === 'candidate' ? 'candidato' : 'intérprete'}…</option>
            {visibleParticipants.map((participant) => {
              const identifier = participant.email || participant.externalId || participant.emailCorporativo;
              return (
                <option key={participant.id} value={participant.id}>
                  {participant.name}{identifier ? ` (${identifier})` : ''}
                </option>
              );
            })}
          </select>
          {singleSearchMatch && String(singleSearchMatch.id) !== selectedParticipantId && (
            <button type="button" disabled={isCreating || directLocked || keyedStatus !== null || submissionUncertain} onClick={() => selectParticipant(String(singleSearchMatch.id))}
              className="theme-action-secondary inline-flex min-h-11 w-full items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold sm:w-auto">
              Seleccionar a {singleSearchMatch.name}
            </button>
          )}
          {selectedParticipant && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--text-secondary)]">Destinatario seleccionado</p>
                <p className="break-words text-sm font-semibold text-[var(--foreground)]">{selectedParticipant.name}</p>
                <p className="break-words text-xs text-[var(--text-secondary)]">{selectedParticipant.email || selectedParticipant.externalId || selectedParticipant.emailCorporativo || 'Sin identificador adicional'}{selectedParticipant.status ? ' · ' + selectedParticipant.status : ''}</p>
              </div>
              <button type="button" disabled={isCreating || directLocked || keyedStatus !== null || submissionUncertain} onClick={() => selectParticipant('')} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Quitar selección</button>
            </div>
          )}
          {participantType === 'candidate' && selectedParticipant && (
            <div role="status" className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3 text-sm">
              <p className="font-semibold text-[var(--foreground)]">Comprobación previa del acceso</p>
              <p className="mt-1 text-[var(--text-secondary)]">
                {selectedParticipant.localAccountRecord === 'missing'
                  ? 'No se encontró un registro local de cuenta. Verifica o prepara el acceso antes de compartir la invitación.'
                  : selectedParticipant.localAccountRecord === 'present'
                    ? 'Hay un registro local de cuenta, pero el inicio de sesión no está verificado.'
                    : 'No se pudo comprobar el registro local de cuenta.'}
              </p>
              <p className="mt-1 text-[var(--text-secondary)]">
                {selectedParticipant.applicationStatus === 'ROLEPLAY_PENDING' || selectedParticipant.applicationStatus === 'ROLEPLAY_IN_PROGRESS'
                  ? 'La postulación se encuentra en la etapa de Roleplay.'
                  : 'La etapa de Roleplay aún no está confirmada. Puedes preparar el ejercicio, pero verifica la etapa antes de compartir el enlace.'}
              </p>
              <Link href="/recruitment" className="mt-2 inline-flex min-h-11 items-center font-semibold text-[var(--theme-link)] underline">Revisar reclutamiento</Link>
            </div>
          )}
          {search && matchingParticipants.length === 0 && (
            <p className="text-xs text-[var(--theme-warning)]">
              Sin coincidencias. Prueba otro nombre, correo o identificador.
              {selectedParticipant ? ' El destinatario seleccionado se conserva.' : ''}
            </p>
          )}
        </div>
      )}

      {openingAssignmentEnabled && (
        <section className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
          <label className="flex items-start gap-3 font-semibold text-[var(--foreground)]">
            <input type="checkbox" checked={requiresOpening || librarySource?.requiresOpening === true}
              disabled={isCreating || librarySource?.requiresOpening === true || librarySource?.audioKind === 'legacy'}
              onChange={event => setRequiresOpening(event.target.checked)} />
            <span>Requerir protocolo de apertura bilingüe</span>
          </label>
          <p className="text-sm text-[var(--text-secondary)]">El participante se presenta en inglés y español antes de interpretar. Desactívalo únicamente para ejercicios que no requieran apertura.</p>
          {librarySource?.audioKind === 'legacy' && <p className="text-xs text-[var(--text-secondary)]">Esta plantilla histórica utiliza audio público y no admite apertura obligatoria.</p>}
          {librarySource?.requiresOpening && <p className="text-xs text-[var(--text-secondary)]">Esta plantilla conserva su requisito de apertura.</p>}
        </section>
      )}
      <button type="button" disabled={reviewNavigationBlocked} onClick={()=>focusReviewSection('roleplay-package-heading')}
        className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Ir a paquete y escenarios</button>
      </div>
      <div id="roleplay-assignment-package" hidden={guidedAssignment && assignmentStage !== 'package'} className={cn('space-y-5',guidedAssignment && guidedStyles.enter)}>
      {guidedAssignment && <button type="button" disabled={reviewNavigationBlocked} onClick={()=>focusReviewSection('roleplay-recipient-heading')} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Volver a destinatario</button>}
      {librarySource ? (
        <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-4 sm:p-5">
          <h3 id="roleplay-package-heading" tabIndex={-1} className="scroll-mt-6 text-lg font-semibold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">Plantilla seleccionada</h3>
          <p className="text-sm text-[var(--text-secondary)]">
            {librarySource.scenarios.length} {librarySource.scenarios.length === 1 ? 'escenario' : 'escenarios'} · Sin nueva carga de audio
          </p>
          <p className="text-xs text-[var(--text-secondary)]">Se reutilizarán las referencias de audio existentes. La disponibilidad y los requisitos se comprobarán al asignar.</p>
          <ol className="space-y-2">
            {librarySource.scenarios.slice(0, 3).map((scenario, index) => (
              <li key={index} className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
                <p className="break-words font-medium text-[var(--foreground)]">{index + 1}. {scenario.title}</p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  {scenario.durationLimitSec ? `Límite de ${scenario.durationLimitSec} segundos` : 'Duración predeterminada'}
                </p>
              </li>
            ))}
          </ol>
          {librarySource.scenarios.length > 3 && (
            <details className="rounded-xl border border-[var(--border)] p-3">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-[var(--theme-link)]">Ver {librarySource.scenarios.length - 3} escenarios restantes</summary>
              <ol start={4} className="mt-2 space-y-2">
                {librarySource.scenarios.slice(3).map((scenario, index) => (
                  <li key={index + 3} className="rounded-xl bg-[var(--theme-surface-muted)] p-3">
                    <p className="break-words font-medium text-[var(--foreground)]">{index + 4}. {scenario.title}</p>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">{scenario.durationLimitSec ? `Límite de ${scenario.durationLimitSec} segundos` : 'Duración predeterminada'}</p>
                  </li>
                ))}
              </ol>
            </details>
          )}
          <details className="text-xs text-[var(--text-secondary)]">
            <summary className="min-h-11 cursor-pointer py-3 text-[var(--theme-link)]">Referencia de la plantilla</summary>
            <p className="break-all font-mono">{librarySource.fingerprint}</p>
          </details>
          <Link href={libraryReturnHref} prefetch={false} target="_blank" rel="noopener noreferrer" className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-semibold">
            Consultar otras plantillas (nueva pestaña)
          </Link>
          <p className="text-xs text-[var(--text-secondary)]">Tu selección actual se conserva en esta pestaña.</p>
        </section>
      ) : (
      <div>
        <h3 id="roleplay-package-heading" tabIndex={-1} className="mb-3 scroll-mt-6 text-lg font-semibold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">Paquete y escenarios</h3>
        <div className="mb-5 rounded-xl border border-blue-500/20 bg-blue-500/5 p-4">
          {studioTransfer && importedTransfer !== studioTransfer && manualRecoveryTransfer !== studioTransfer && <div className="mb-3 rounded-lg border border-[var(--border)] p-3 text-sm">
            {unavailableTransfer === studioTransfer ? (
              <section aria-label="Recuperación de transferencia de Audio Studio" className="space-y-2">
                <p className="font-semibold text-[var(--theme-warning)]">Transferencia no recuperable en esta pestaña</p>
                <p className="text-xs text-[var(--text-secondary)]">El paquete temporal dura hasta cinco minutos y no sobrevive a una recarga. Si tienes un respaldo local, abre Audio Studio, selecciona la misma grabación y recupera el proyecto antes de preparar otro paquete. Si guardaste un ZIP, impórtalo debajo.</p>
                <p className="text-xs text-[var(--text-secondary)]">Consulta las sesiones existentes antes de repetir una asignación. Importar otro archivo no recupera el seguimiento anterior.</p>
                <div className="flex flex-wrap gap-2">
                  <Link href="/admin/roleplays/studio" prefetch={false} target="_blank" rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center rounded-lg theme-action-secondary px-3 py-2 font-semibold">Recuperar proyecto en Audio Studio (nueva pestaña)</Link>
                  <Link href="/admin/roleplays" prefetch={false} target="_blank" rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center rounded-lg theme-action-secondary px-3 py-2 font-semibold">Consultar sesiones existentes (nueva pestaña)</Link>
                </div>
              </section>
            ) : <>
              <p className="text-[var(--text-secondary)]">Transferencia temporal de Audio Studio en esta pestaña. Si la verificación se interrumpe, puedes volver a intentarlo antes de que caduque.</p>
              <button type="button" disabled={isImporting || isCreating || directLocked || submissionUncertain} onClick={importStudioTransfer}
                className="mt-2 rounded-lg theme-action-secondary px-3 py-2 font-semibold disabled:opacity-50">Cargar paquete de Audio Studio</button>
            </>}
          </div>}
          <label htmlFor="manifest-roleplay-upload" className="block text-sm font-semibold text-[var(--theme-link)]">
            Importar roleplay preparado (ZIP de Audio Studio o manifest.json + MP3)
          </label>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Importa un ZIP o manifest.json con sus MP3. Se sustituirá el borrador,
            pero no se creará ninguna sesión hasta que confirmes la asignación.
          </p>
          <p className="mt-2 text-xs text-[var(--theme-link)]">
            Los .md de HappyScribe son transcripciones; los JSON de proyecto guardan
            cortes de edición. Ninguno se puede asignar directamente. Abre Audio Studio,
            importa el SRT desde HappyScribe, revisa los turnos y genera un ZIP con
            manifest.json y los MP3. Si descargaste un proyecto JSON en modo local,
            ábrelo junto a la grabación original y genera el ZIP con el exportador local.
          </p>
          <Link href="/admin/roleplays/studio"
            className="mt-2 inline-block text-xs font-semibold text-[var(--theme-link)] underline underline-offset-2">
            Preparar paquete en Audio Studio
          </Link>
          <details className="mt-2 text-xs text-[var(--text-secondary)]">
            <summary className="cursor-pointer text-[var(--theme-link)]">Formatos admitidos y privacidad</summary>
            <p className="mt-2 leading-5">
              Se admiten paquetes ZIP del estudio integrado o externo (STORE/DEFLATE, sin cifrado),
              o manifest.json con todos los MP3 individuales. En los ZIP externos se omiten
              pistas por hablante y el audio masterizado. Los nombres, transcripciones y notas
              internas no se publican como instrucciones. Se verifican las huellas SHA-256
              antes de crear escenarios; importar no publica automáticamente.
            </p>
          </details>
          <input
            id="manifest-roleplay-upload"
            type="file"
            multiple
            accept=".zip,.json,.mp3,audio/mpeg,application/json,application/zip"
            disabled={isImporting || isCreating}
            onChange={(event) => { void handleManifestImport(event); }}
            className="mt-3 block w-full text-sm text-[var(--text-secondary)] file:mr-3 file:rounded-md file:border-0 file:bg-blue-600 file:px-4 file:py-2 file:font-semibold file:text-white disabled:opacity-50"
          />
          {isImporting && <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="status" className="text-sm text-[var(--theme-link)]">Verificando archivos y huellas SHA-256…</p>
            <button type="button" onClick={stopImportVerification}
              className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Interrumpir verificación</button>
          </div>}
          {importNotice && <p role="status" className="mt-2 text-sm text-[var(--theme-success)]">{importNotice}</p>}
          {importedTransfer && !isCreating && !isImporting && !submissionUncertain && !directLocked && keyedStatus === null && (
            <Link href={studioReturnHref} prefetch={false} onClick={event => {
              if (createPending.current || importPending.current || directAttempt.current ||
                  !window.confirm('Volver descartará los cambios de este formulario y el paquete importado. Conserva el proyecto maestro para preparar otro paquete. ¿Continuar?')) event.preventDefault();
            }} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-[var(--theme-link)] underline">Volver al proyecto maestro sin asignar</Link>
          )}
          {studioTransfer && importedTransfer === studioTransfer &&
            trackedImportRevision.current === importRevision.current && !isImporting && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-3">
              <p className="min-w-0 flex-1 text-xs text-[var(--text-secondary)]">{scenarios.length} escenarios verificados. {isBulk || selectedParticipant ? 'Comprueba el destinatario y los escenarios antes de crear.' : 'Elige quién recibirá el roleplay.'} Todavía no se ha creado ninguna sesión.</p>
              <button type="button" disabled={isCreating || directLocked || keyedStatus !== null || submissionUncertain}
                onClick={() => focusReviewSection('roleplay-recipient-heading')}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">
                {isBulk || selectedParticipant ? 'Revisar destinatario' : 'Elegir destinatario'}
              </button>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between mb-4">
          <h3 id="roleplay-scenarios-heading" tabIndex={-1} className="scroll-mt-6 text-lg font-bold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">Escenarios ({scenarios.length}/{ROLEPLAY_MAX_SCENARIOS})</h3>
          <button
            onClick={addScenario}
            disabled={scenarios.length >= ROLEPLAY_MAX_SCENARIOS}
            className="px-4 py-2 theme-action-primary rounded-xl font-bold transition-colors flex items-center gap-2"
          >
            <Plus size={18} />
            Añadir escenario
          </button>
        </div>

        {defaultResponseLimitCount >= 2 && (
          <div className="mb-4 flex flex-wrap items-end gap-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
            <label htmlFor="roleplay-bulk-response-limit" className="flex-1 min-w-44 text-sm text-[var(--foreground)]">
              Tiempo de respuesta para {defaultResponseLimitCount} escenarios sin límite personalizado
              <select id="roleplay-bulk-response-limit" value={bulkResponseLimitSec}
                onChange={event => setBulkResponseLimitSec(Number(event.target.value))}
                className="mt-1 block w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 py-2 text-sm text-[var(--theme-control-text)]">
                <option value={60}>1 minuto</option>
                <option value={90}>1 minuto y medio</option>
                <option value={120}>2 minutos</option>
                <option value={180}>3 minutos</option>
                <option value={300}>5 minutos</option>
              </select>
            </label>
            <button type="button" onClick={applyResponseLimitToDefaultScenarios}
              className="rounded-lg border border-blue-400/30 px-3 py-2 text-sm font-medium text-[var(--theme-link)] hover:bg-blue-500/10">
              Aplicar solo a los sin configurar
            </button>
          </div>
        )}
        {lastRemoved && (
          <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/20 bg-amber-400/5 px-3 py-2">
            <p className="text-sm text-[var(--theme-warning)]">Escenario eliminado. Puedes recuperar sus datos y audio antes de editar otra cosa.</p>
            <button type="button" onClick={restoreRemovedScenario}
              className="rounded-lg border border-amber-300/30 px-3 py-1.5 text-sm font-semibold text-[var(--theme-warning)] hover:bg-amber-400/10">
              Deshacer eliminación de escenario
            </button>
          </div>
        )}
        <div className="space-y-4">
          {scenarios.map((scenario, index) => (
            <div key={scenario.id} className="group" onDragStart={() => setDraggingId(scenario.id)} onDragEnd={() => setDraggingId(null)}>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-sm font-medium text-[var(--text-secondary)]">Escenario {index + 1}</span>
                <span className="text-xs text-[var(--text-tertiary)]">(usa las flechas para cambiar el orden)</span>
              </div>
              <ScenarioCard
                scenario={scenario}
                index={index}
                scenarioCount={scenarios.length}
                onUpdate={updateScenario}
                onRemove={removeScenario}
                onMoveUp={() => moveScenario(scenario.id, 'up')}
                onMoveDown={() => moveScenario(scenario.id, 'down')}
                isDragging={draggingId === scenario.id}
                startCollapsed={scenarios.length >= 4 && Boolean(scenario.sha256 && scenario.baseAudioFile)}
                focusRequest={validationFocus?.scenarioId === scenario.id ? validationFocus : null}
              />
            </div>
          ))}
          
          {scenarios.length === 0 && (
            <div className="text-center py-8 text-[var(--text-tertiary)]">
              No hay escenarios. Pulsa «Añadir escenario» para empezar.
            </div>
          )}
        </div>
      </div>

      )}

      {transferredTopic && !librarySource && (
        <section aria-label="Tema recibido de Audio Studio" className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">Tema recibido de Audio Studio</h3>
          <p className="mt-1 text-sm text-[var(--foreground)]">
            {ROLEPLAY_TOPICS.find(item => item.id === transferredTopic.topic)?.label} / {ROLEPLAY_TOPICS.find(item => item.id === transferredTopic.topic)?.subtopics.find(item => item.id === transferredTopic.subtopic)?.label}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{editorialTopicsEnabled && !isBulk && !isCustomGroup ? 'Se intentará guardar esta categoría después de confirmar la creación individual. Si no se confirma, podrás reintentar sin crear otra sesión.' : 'Referencia temporal. Esta modalidad no guarda automáticamente la categoría; clasifica el ejercicio en la biblioteca cuando esté habilitada la edición temática.'}</p>
          <button type="button" onClick={() => setTransferredTopic(null)} className="theme-action-secondary mt-2 min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Quitar referencia de tema</button>
        </section>
      )}

      <button type="button" disabled={reviewNavigationBlocked} onClick={()=>focusReviewSection('roleplay-review-heading')}
        className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Ir a revisión final</button>
      </div>
      <div id="roleplay-assignment-review" hidden={guidedAssignment && assignmentStage !== 'review'} className={cn('space-y-5',guidedAssignment && guidedStyles.enter)}>
      {guidedAssignment && <button type="button" disabled={reviewNavigationBlocked} onClick={()=>focusReviewSection('roleplay-package-heading')} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Volver a paquete y escenarios</button>}
      <section aria-label="Resumen de asignación" className="rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3 sm:p-4 space-y-2">
        <h3 id="roleplay-review-heading" tabIndex={-1} className="scroll-mt-6 text-sm font-semibold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">Revisión antes de crear</h3>
        <p className="text-sm text-[var(--text-secondary)]">
          Destinatario: <span className="font-medium text-[var(--foreground)]">
            {isCustomGroup ? (customGroup ? `Grupo personalizado · ${customGroup.ids.length} seleccionados · ${customGroup.eligibleCount} elegibles en la última consulta` : 'Grupo personalizado · verifica la selección') : isBulk
              ? eligibility && !eligibilityLoading
                ? isCandidateBulk
                  ? `${eligibility.eligibleCount} candidatos elegibles de ${eligibility.activeCount} postulaciones abiertas`
                  : `${eligibility.eligibleCount} ${eligibility.eligibleCount === 1 ? 'intérprete elegible' : 'intérpretes elegibles'} de ${eligibility.activeCount} activos`
                : isCandidateBulk ? 'Candidatos (elegibilidad pendiente de verificación)' : 'Intérpretes activos (elegibilidad pendiente de verificación)'
              : selectedParticipant
                ? `${selectedParticipant.name} · ${participantType === 'candidate' ? 'Candidato' : 'Intérprete'}`
                : 'Sin seleccionar'}
          </span>
        </p>
        <p className="text-sm text-[var(--text-secondary)]">
          {librarySource ? 'Escenarios de la plantilla:' : 'Escenarios listos:'} <span className="font-medium text-[var(--foreground)]">{librarySource ? scenarioCount : `${readyScenarioCount} de ${scenarioCount}`}</span>
        </p>
        <dl aria-label="Requisitos y transferencia" className="grid gap-2 sm:grid-cols-2">
          <div className="min-w-0 rounded-lg border border-[var(--border)] p-3">
            <dt className="text-xs text-[var(--text-secondary)]">Apertura bilingüe</dt>
            <dd className="mt-1 text-sm font-semibold text-[var(--foreground)]">{librarySource?.requiresOpening ? 'Obligatoria por la plantilla' : !openingAssignmentEnabled ? 'Configuración no habilitada' : requiresOpening ? 'Obligatoria para este ejercicio' : 'No requerida en este ejercicio'}</dd>
          </div>
          <div className="min-w-0 rounded-lg border border-[var(--border)] p-3">
            <dt className="text-xs text-[var(--text-secondary)]">Transferencia de audio prevista</dt>
            <dd className="mt-1 text-sm font-semibold text-[var(--foreground)]">{librarySource ? 'Reutilizar audio de la biblioteca' : useDirectUpload ? 'Subida directa privada' : 'Envío de archivos al servidor'}<span className="mt-1 block text-xs font-normal text-[var(--text-secondary)]">{librarySource ? 'No se requiere una nueva carga.' : useDirectUpload ? 'Los archivos se transfieren individualmente.' : 'La carga se realiza al crear el roleplay.'}</span></dd>
          </div>
        </dl>
        <div role="group" aria-label="Accesos de revisión de asignación" className="flex flex-wrap gap-2">
          <button type="button" disabled={isCreating || isImporting || directLocked || keyedStatus !== null || submissionUncertain}
            onClick={() => focusReviewSection('roleplay-recipient-heading')}
            className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Revisar selección del destinatario</button>
          {!librarySource && <button type="button" disabled={isCreating || isImporting || directLocked || keyedStatus !== null || submissionUncertain}
            onClick={() => focusReviewSection('roleplay-scenarios-heading')}
            className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Revisar escenarios</button>}
        </div>
        {!librarySource && selectedAudioBytes > 0 && (
          <p className="text-sm text-[var(--text-secondary)]">
            Audio seleccionado: <span className="font-medium text-[var(--foreground)]">{(selectedAudioBytes / (1024 * 1024)).toFixed(1)} MiB</span>
          </p>
        )}
        {!useDirectUpload && !librarySource && selectedAudioBytes > LARGE_AUDIO_BATCH_CONFIRM_BYTES && (
          <div className="space-y-1 text-xs text-[var(--theme-warning)]">
            <p>
              Este lote es voluminoso. La publicación actual envía los audios al servidor;
              se solicitará tu confirmación antes de transferirlos. Una carga grande puede
              agotar la memoria del VPS. Si se interrumpe, comprueba primero la lista de
              roleplays antes de repetir la operación.
            </p>
            <Link href="/admin/roleplays/library"
              className="inline-block font-semibold underline underline-offset-2">
              Reutilizar audio desde la biblioteca (sin volver a subirlo)
            </Link>
          </div>
        )}
        {isCustomGroup && !customGroupPublicationEnabled ? <p className="text-xs text-[var(--theme-warning)]">Esta modalidad solo permite comprobar elegibilidad. Para crear una sesión, elige una modalidad de asignación habilitada.</p> : isCustomGroup && !customReady ? <p className="text-xs text-[var(--theme-warning)]">Verifica el grupo y comprueba que haya al menos un destinatario elegible.</p> : (!isCustomGroup && !isBulk && !selectedParticipantId) ? (
          <p className="text-xs text-[var(--theme-warning)]">Elige un destinatario antes de crear. El formulario te llevará al primer dato pendiente.</p>
        ) : isCandidateBulk && (eligibilityLoading || !eligibility || eligibility.eligibleCount === 0) ? (
          <p className="text-xs text-[var(--theme-warning)]">Comprueba que haya candidatos elegibles antes de crear. La elegibilidad se volverá a verificar en el servidor.</p>
        ) : readyScenarioCount !== scenarioCount || scenarioCount === 0 ? (
          <p className="text-xs text-[var(--theme-warning)]">Completa el título y audio de cada escenario antes de crear.</p>
        ) : (
          <p className="text-xs text-[var(--text-secondary)]">
            Revisa la selección antes de crear. El servidor validará los permisos y la elegibilidad.
          </p>
        )}
      </section>
      </div>

      </fieldset>
      {(useDirectUpload || directLocked) && <section aria-label="Progreso de publicación privada" className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
        <p className="font-semibold text-[var(--foreground)]">Subida directa privada</p>
        <p className="text-sm text-[var(--text-secondary)]">Los audios se transfieren de uno en uno. Conserva esta pestaña abierta durante la creación.</p>
        {directProgress && <>
          <p role="status" aria-live="polite" className="text-sm text-[var(--foreground)]">
            {{hashing:'Preparando archivos',reserving:'Reservando subida',uploading:'Subiendo audio',verifying:'Verificando audio',ready:'Subida verificada',consolidating:'Preparando archivos definitivos',publishing:'Confirmando publicación',published:'Publicación confirmada',interrupted:'Operación interrumpida'}[directProgress.phase]}
          </p>
          <label className="block text-sm text-[var(--text-secondary)]">Verificados: {directProgress.verified} de {directProgress.total}
            <progress className="block w-full" max={directProgress.total} value={directProgress.verified}/></label>
          <label className="block text-sm text-[var(--text-secondary)]">Consolidados: {directProgress.consolidated} de {directProgress.total}
            <progress className="block w-full" max={directProgress.total} value={directProgress.consolidated}/></label>
        </>}
        {directLocked && isCreating && <button type="button" onClick={()=>directAbort.current?.abort()} className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--foreground)]">Pausar operación</button>}
        {directLocked && directReviewReference && (
          <div className="space-y-2">
            <label htmlFor="direct-review-reference" className="block text-sm font-medium text-[var(--foreground)]">Referencia de la reserva directa</label>
            <input id="direct-review-reference" readOnly value={directReviewReference}
              onFocus={event => event.currentTarget.select()}
              className="min-h-11 w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 text-sm text-[var(--theme-control-text)]"/>
            <button type="button" onClick={async () => {
              try {
                await navigator.clipboard.writeText(directReviewReference);
                setDirectCopyNotice('Referencia copiada.');
              } catch {
                setDirectCopyNotice('No se pudo copiar automáticamente. Selecciona y copia el campo de referencia.');
              }
            }} className="min-h-11 w-full rounded-xl theme-action-secondary px-3 py-2 text-sm font-semibold sm:w-auto">Copiar referencia de la reserva</button>
            {directCopyNotice && <p role="status" className="text-xs text-[var(--text-secondary)]">{directCopyNotice}</p>}
            {!isCreating && <button type="button" disabled={directObservation === 'CHECKING'} onClick={async () => {
              if (directObservationPending.current) return;
              directObservationPending.current = true;
              setDirectObservation('CHECKING');
              try { setDirectObservation(await observeDirectReservation(directReviewReference)); }
              finally { directObservationPending.current = false; }
            }} className="min-h-11 w-full rounded-xl theme-action-primary px-4 py-2 font-semibold disabled:opacity-50 sm:w-auto">Consultar estado de la reserva</button>}
            {directObservation && <DirectReservationObservationSummary result={directObservation}/>}
            <Link href="/admin/roleplays/creation-readiness" target="_blank" rel="noopener noreferrer" prefetch={false} className="block text-sm font-semibold text-[var(--theme-link)] underline">Consultar reservas guardadas (nueva pestaña)</Link>

            <p className="text-xs text-[var(--text-secondary)]">Guarda esta referencia antes de cerrar o recargar. Identifica el intento original, incluso si la reserva aún no se ha registrado. No es un enlace de acceso ni permite recuperar automáticamente los archivos o iniciar otra reserva.</p>
          </div>
        )}
        {directLocked && !isCreating && <Link href="/admin/roleplays" target="_blank" rel="noopener noreferrer" prefetch={false} className="inline-block text-sm text-[var(--theme-link)] underline">Consultar sesiones existentes</Link>}
      </section>}
      {error && (
        <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-xl text-[var(--theme-danger)] flex items-center gap-3">
          <AlertCircle />
          <div>
            <span role="alert">{error}</span>
            {existingSession && participantType === 'candidate' && existingSession.recipient === selectedParticipantId && (
              <Link href={`/admin/roleplays/${encodeURIComponent(existingSession.id)}`} target="_blank" rel="noopener noreferrer" prefetch={false} className="mt-2 block underline">Consultar la sesión existente (nueva pestaña)</Link>
            )}
          </div>
        </div>
      )}
      {keyedStatus !== null && (
        <section aria-label="Recuperación de creación" className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
          <p role="status" className="text-sm text-[var(--foreground)]">
            {isCreating ? 'Creación en curso. Puedes guardar la referencia antes de cerrar esta pestaña.' : {
              IN_PROGRESS: 'La creación está pendiente de confirmación. Consulta el recibo sin reenviar los audios.',
              CHECKING: 'Consultando el resultado de la solicitud original…',
              NOT_FOUND: 'Aún no hay un recibo disponible. Esto no demuestra que la creación haya fallado.',
              REVIEW_REQUIRED: 'El recibo requiere revisión. Consulta las sesiones existentes.',
              UNAVAILABLE: 'No se pudo consultar el recibo o se agotó el tiempo de espera. Conserva la referencia y vuelve a consultar; no reenvíes los audios.',
              ACCESS_REQUIRED: 'No tienes acceso a la consulta del recibo. Guarda la referencia, comprueba que tu sesión administrativa siga activa y vuelve a consultar con la misma cuenta. No reenvíes los audios.',
              ENDPOINT_UNAVAILABLE: 'La ruta de consulta del recibo no está disponible. Conserva la referencia y verifica la configuración del servicio con el responsable del despliegue. Esto no demuestra que la creación haya fallado.',
              COMPLETED: 'Creación confirmada mediante el recibo. Consulta la sesión existente antes de realizar otra asignación.',
            }[keyedStatus]}
          </p>
          {isCreating && keyedPublicationAbort.current && (
            <div className="space-y-1">
              <button type="button" onClick={() => keyedPublicationAbort.current?.abort()}
                className="min-h-11 w-full rounded-xl theme-action-secondary px-4 py-2 font-semibold sm:w-auto">Dejar de esperar la publicación</button>
              <p className="text-xs text-[var(--text-secondary)]">El servidor podría continuar la creación. Después podrás consultar el recibo sin reenviar audios.</p>
            </div>
          )}
          {keyedStatus !== 'COMPLETED' && !isCreating && <button type="button" disabled={keyedStatus === 'CHECKING'}
            onClick={() => { void checkCreationReceipt(); }}
            className="min-h-11 w-full rounded-xl theme-action-primary px-4 py-2 font-semibold disabled:opacity-50 sm:w-auto">Consultar resultado sin reenviar audios</button>}
          {keyedStatus === 'COMPLETED' && recoveredSessionId && (
            <Link href={`/admin/roleplays/${encodeURIComponent(recoveredSessionId)}`} prefetch={false}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-xl theme-action-primary px-4 py-2 font-semibold sm:w-auto">Ver roleplay recuperado</Link>
          )}
          <Link href="/admin/roleplays" prefetch={false} target={hasPendingReceipt ? '_blank' : undefined}
            rel={hasPendingReceipt ? 'noopener noreferrer' : undefined}
            className="block text-sm font-semibold text-[var(--theme-link)] underline">Consultar roleplays existentes{hasPendingReceipt ? ' (nueva pestaña)' : ''}</Link>
          {keyedStatus !== 'COMPLETED' && keyedAttempt.current && (
            <div className="space-y-2">
              <label htmlFor="active-roleplay-recovery-reference" className="block text-sm font-medium text-[var(--foreground)]">Referencia del intento</label>
              <input id="active-roleplay-recovery-reference" readOnly value={formatCreationRecoveryReference(keyedAttempt.current)}
                onFocus={event => event.currentTarget.select()}
                className="min-h-11 w-full rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 text-sm text-[var(--theme-control-text)]"/>
              <button type="button" onClick={() => { void copyRecoveryReference(); }}
                className="min-h-11 w-full rounded-xl theme-action-secondary px-3 py-2 text-sm font-semibold sm:w-auto">Copiar referencia de recuperación</button>
              {referenceCopyNotice && <p role="status" className="text-xs text-[var(--text-secondary)]">{referenceCopyNotice}</p>}
              <p className="text-xs text-[var(--text-secondary)]">Guarda esta referencia antes de cerrar o recargar, incluso si el navegador no muestra un aviso. Solo la misma cuenta de administrador puede consultar el recibo. No inicies otra creación hasta comprobar el resultado.</p>
            </div>
          )}
        </section>
      )}
      {priorStudioProduction && importedTransfer === priorStudioProduction.token &&
        trackedImportRevision.current === importRevision.current && !submissionUncertain && !directLocked && keyedStatus === null && (
         <section aria-label="Asignación anterior de Audio Studio" className="space-y-2 rounded-xl border border-[var(--border)] p-4 text-sm">
           <p className="font-semibold text-[var(--theme-warning)]">{priorStudioProduction.status === 'created' ? 'Este paquete tiene una creación anterior confirmada' : 'Este paquete tiene un intento anterior sin confirmar'}</p>
           <p className="text-xs text-[var(--text-secondary)]">El seguimiento es por paquete, no por destinatario. Comprueba las sesiones existentes antes de iniciar otra asignación.</p>
           <Link href="/admin/roleplays" target="_blank" rel="noopener noreferrer" prefetch={false}
             className="inline-flex min-h-11 items-center text-[var(--theme-link)] font-semibold underline">Consultar asignaciones anteriores (nueva pestaña)</Link>
         </section>
       )}
      {manualRecoveryTransfer !== null && manualRecoveryTransfer === studioTransfer && !librarySource &&
        !submissionUncertain && !directLocked && keyedStatus === null && (
        <section aria-label="Seguimiento de recuperación manual" className="space-y-2 rounded-xl border border-[var(--border)] p-4 text-sm">
          <p className="font-semibold text-[var(--theme-warning)]">Seguimiento anterior no recuperado</p>
          <p className="text-xs text-[var(--text-secondary)]">El paquete importado manualmente no acredita el resultado de la transferencia anterior. Consulta las sesiones existentes antes de crear otra asignación.</p>
          <Link href="/admin/roleplays" target="_blank" rel="noopener noreferrer" prefetch={false}
            className="inline-flex min-h-11 items-center text-[var(--theme-link)] font-semibold underline">Consultar sesiones existentes (nueva pestaña)</Link>
        </section>
      )}
      {submissionUncertain && isCustomGroup && <p className="text-sm text-[var(--theme-warning)]">El grupo queda bloqueado tras un resultado incierto. Consulta las sesiones existentes antes de iniciar una nueva asignación; no se permite repetir automáticamente. Conserva esta pestaña abierta para revisar el grupo original.</p>}
      {submissionUncertain && keyedStatus === null && (
        <p role="status" aria-label="Resultado de creación sin confirmar" className="rounded-xl border border-amber-400/25 bg-amber-400/5 px-4 py-3 text-sm text-[var(--theme-warning)]">
          El servidor no pudo confirmar la operación o se interrumpió la conexión. El roleplay podría haberse creado.
          Conserva este formulario abierto y busca al destinatario del intento original.
          {' '}<Link href="/admin/roleplays" target="_blank" rel="noopener noreferrer" prefetch={false}
            className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">
            Comprobar los roleplays existentes (nueva pestaña)
          </Link>{' '}antes de repetir la asignación. Si no encuentras la sesión, eso no demuestra que el intento haya fallado.
        </p>
      )}

      <div hidden={guidedAssignment && assignmentStage !== 'review'}>
      <button
        onClick={handleCreate}
        disabled={customBlocked || isCreating || isImporting || keyedStatus !== null || directReview !== null || directObservation === 'CHECKING'}
        className={cn(
          "w-full py-4 rounded-xl font-bold text-lg transition-all flex items-center justify-center gap-3",
          customBlocked || isCreating || isImporting || keyedStatus !== null || directReview !== null || directObservation === 'CHECKING'
            ? "bg-[var(--theme-surface-muted)] text-[var(--text-tertiary)] cursor-not-allowed"
            : "theme-action-danger shadow-lg shadow-red-600/20"
        )}
      >
        {isCreating ? <><Loader2 className="animate-spin" size={24} /> Creando...</> : <><Mic2 size={24} /> {isCustomGroup ? (customGroupPublicationEnabled ? 'Crear para grupo seleccionado' : 'Publicación personalizada aún no habilitada') : directReview ? 'Reserva pendiente de revisión' : directLocked ? 'Continuar creación' : librarySource ? 'Asignar plantilla' : isCandidateBulk ? 'Crear para todos los candidatos elegibles' : isBulk ? 'Crear para todos los intérpretes activos' : 'Crear roleplay'}</>}
      </button>
      </div>
    </div>
  );
}