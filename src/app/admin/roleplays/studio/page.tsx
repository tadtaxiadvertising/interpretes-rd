'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStudioPlayback } from './useStudioPlayback';
import { focusStudioIntervention, isStudioShortcutTarget } from './studio-editor-focus';
import Link from 'next/link';
import { readAudioStudioEditorPreferences } from '@/app/actions/audio-studio-settings';
import { ArrowLeft, AudioLines, Plus } from 'lucide-react';
import { StudioGuidedNavigation, stageForStudioAnchor, type StudioGuidedStage } from './StudioGuidedNavigation';
import guidedStyles from './studio-guided.module.css';
import { StudioGuidedTransport } from './StudioGuidedTransport';
import { StudioFinalizationSteps, type StudioFinalStep } from './StudioFinalizationSteps';
import { ROLEPLAY_MAX_SCENARIOS, ROLEPLAY_RESPONSE_MAX_DURATION_SEC } from '@/lib/roleplay-limits';
import {
  parseTimedTranscriptForReviewWithDiagnostics, toPublishableStudioSegments,
  type TimedTranscriptCue,
} from '@/lib/roleplay-studio/transcript';
import { fillCompatibleTimedCueSelection, selectTimedCues, suggestRepresentativeTimedCueSelection } from '@/lib/roleplay-studio/cue-selection';
import { cueRequiresEditorialReview, overlappingSelectedTimedCueIndices, summarizeTimedCueReview } from '@/lib/roleplay-studio/cue-review-summary';
import { matchesTimedCueSearch } from '@/lib/roleplay-studio/cue-search';
import { availableStudioInterval } from '@/lib/roleplay-studio/available-interval';
import { summarizeStudioCoverage } from '@/lib/roleplay-studio/coverage';
import { proposeStudioBoundaries } from '@/lib/roleplay-studio/boundary-proposals';
import { restoreExcludedIssue, STUDIO_MAX_EXCLUDED_TURNS } from '@/lib/roleplay-studio/editorial-trash';
import type { RestoredStudioRecovery } from './useStudioLocalRecovery';
import { useStudioRecoveryPilot } from './useStudioRecoveryPilot';
import StudioRecoveryMigrationPanel from './StudioRecoveryMigrationPanel';
import StudioRecoveryArchivePanel from './StudioRecoveryArchivePanel';
import { STUDIO_RECOVERY_CANDIDATE_KEY } from '@/lib/roleplay-studio/recovery-migration-candidate';
import { studioReviewIssue, nextUnconfirmedTurn, inspectStudioReview, studioTurnFieldValidity, type StudioReviewCode, adjacentPendingTurn, studioTurnsOverlap } from '@/lib/roleplay-studio/quick-review';
import { sourceSpeakerGroup, propagateSpeakerProfile, summarizeSourceSpeakerGroups, inspectSpeakerProfilePropagation } from '@/lib/roleplay-studio/speaker-groups';
import { planStudioPublicationParts, STUDIO_PACKAGE_AUDIO_SECONDS, type StudioPublicationPart } from '@/lib/roleplay-studio/publication-parts';
import { planGaplessPair, type GaplessPairPlan } from '@/lib/roleplay-studio/gapless-pair-preview';
import { validStudioRanges, studioSelectedSeconds, studioEdgePreview } from '@/lib/roleplay-studio/compound-cuts';
import { formatStudioTime as formatTime } from '@/lib/roleplay-studio/format-time';
import { happyScribeProofExpiry, happyScribeReady, type HappyScribeLibraryItem } from '@/lib/roleplay-studio/happyscribe-library';
import { happyScribeImportFilename } from '@/lib/roleplay-studio/happyscribe-filename';
import {
  addStudioProtocol, type StudioProtocolKind, type StudioProtocolLanguage,
} from '@/lib/roleplay-studio/protocols';
import {
  suggestStudioClips, type StudioSilence, type StudioSuggestedClip,
} from '@/lib/roleplay-studio/silence-analysis';
import StudioWaveform from './StudioWaveform';
import HappyScribeLibraryPanel from './HappyScribeLibraryPanel';
import GroqTranscriptionPilot from './GroqTranscriptionPilot';
import PrivateTranscriptionPanel from './PrivateTranscriptionPanel';
import StudioFinalizationPanel, { type StudioPreparationProgress } from './StudioFinalizationPanel';
import StudioFocusNavigation from './StudioFocusNavigation';
import StudioTranscriptCueText from './StudioTranscriptCueText';
import StudioWorkspaceHeader from './StudioWorkspaceHeader';
import StudioInterventionCard, { type StudioIntervention as Segment } from './StudioInterventionCard';
import { useStudioCardActions } from './useStudioCardActions';
import { STUDIO_HISTORY_LIMIT } from '@/lib/roleplay-studio/editorial-history';
import { useStudioEditorialHistory, hasRecoverableUndo, type EditorialSnapshot } from './useStudioEditorialHistory';
import { canPrepareLocalMp3, decodeLocalMp3ForAssignment } from '@/lib/roleplay-studio/local-mp3-assignment';
import { prepareLocalWavAssignment, planLocalWavParts, type LocalWavPart } from '@/lib/roleplay-studio/local-wav-assignment';
import { studioProductionKey, productionStatus, trackProductionTransfer } from '@/lib/roleplay-studio/production-tracking';
import StudioTopicPicker from './StudioTopicPicker';
import { parseEditorialRoleplayTopic } from '@/lib/roleplay-library-topics';
import { stageStudioHandoff, stageLocalWavHandoff, attachStudioRecoveryLease, clearStudioHandoff, STUDIO_HANDOFF_MAX_BYTES, type StudioTopicSelection } from '@/lib/roleplay-studio/assignment-handoff';
import FocusTimeline from './FocusTimeline';
import StudioTranscriptLanes from './StudioTranscriptLanes';
import StudioAcousticReview from './StudioAcousticReview';
import { assignAcousticGroupRole, cueAcousticGroup, pendingAcousticSelection } from '@/lib/roleplay-studio/acoustic-groups';
import type { LocalVadSnapshot } from '@/lib/roleplay-studio/local-vad';
import LocalVadAssistant from './LocalVadAssistant';
import StudioConsecutivePreview from './StudioConsecutivePreview';
import { detectStudioProjectFormat } from '@/lib/roleplay-studio/project-format';
import {
  createStudioDraft, openStudioDraft, sha256StudioAudio, MAX_STUDIO_DRAFT_CHARS, STUDIO_MAX_EDITOR_SEGMENTS,
} from '@/lib/roleplay-studio/draft';
import {
  createLongMediaDraft, openLongMediaDraft, fingerprintLocalMedia, mediaKind,
  usesLocalLongMode, validateLocalMedia,
} from '@/lib/roleplay-studio/long-media';
import {
  classifyImportedSpeaker, filterInterpreterCues, makeNeutralSegmentTitle, interpreterReviewLabel,
  titleAfterProfileChange, studioProfileSearchText, studioEditorialProfile, studioProfileSelection, hasStudioProfileLanguageMismatch, type StudioLanguage,
} from '@/lib/roleplay-studio/speaker-profiles';







// Original-interpreter turns are not exportable, even when their speaker is
// identified and their language is known; keep them in the pending queue.
const needsReview = (segment: Segment) =>
  segment.speakerRole === 'unknown' || segment.speakerRole === 'interpreter' ||
  segment.language === 'unknown' || hasStudioProfileLanguageMismatch(segment.speakerRole, segment.language);

// Keep successful download URLs alive briefly for browsers that consume
// them asynchronously, but release failed attempts and their anchors at once.
function downloadStudioBlob(blob: Blob, filename: string) {
  const downloadUrl = URL.createObjectURL(blob);
  let link: HTMLAnchorElement | undefined;
  try {
    link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 30000);
  } catch (cause) {
    URL.revokeObjectURL(downloadUrl);
    throw cause;
  } finally {
    link?.remove();
  }
}

export default function RoleplayStudioPage() {
  const [audio, setAudio] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [mediaSourceRevision, setMediaSourceRevision] = useState(0);
  const [duration, setDuration] = useState(0);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [excludedTurns, setExcludedTurns] = useState<Array<{ turn: Segment; caption?: string }>>([]);
  const excludedTimelineTurns = useMemo(() => excludedTurns.map(entry => entry.turn), [excludedTurns]);
  const [trashOpen, setTrashOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [focusBatchToolsOpen, setFocusBatchToolsOpen] = useState(false);
  const [reviewCenterOpen, setReviewCenterOpen] = useState(false);
  const [reviewCenterRequested, setReviewCenterRequested] = useState(false);
  useEffect(() => {
    if (!reviewCenterRequested) return;
    const section = document.getElementById('studio-review-center');
    if (section && !section.closest('[hidden], [inert]')) {
      section.focus({ preventScroll: true });
      section.scrollIntoView?.({ block: 'nearest' });
    }
    setReviewCenterRequested(false);
  }, [reviewCenterRequested]);
  const [reviewCategory, setReviewCategory] = useState<'all' | 'unconfirmed' | StudioReviewCode>('all');
  // Confirmation belongs to this editing session, not to the published payload.
  const [confirmedTurns, setConfirmedTurns] = useState<ReadonlyMap<string, Segment>>(() => new Map());
  const [expandedEditor, setExpandedEditor] = useState(false);
  const [publicationPartKey, setPublicationPartKey] = useState('');
  const [editorialTopic, setEditorialTopic] = useState<StudioTopicSelection>({ topic: '', subtopic: '' });
  const [allowServerZipExport, setAllowServerZipExport] = useState(false);
  const sourceRequiresLocal = audio !== null && usesLocalLongMode(audio, duration);
  const hasCompound = segments.some(segment => segment.ranges !== undefined);
  const localOnly = audio !== null && (sourceRequiresLocal || hasCompound || !allowServerZipExport);
  const genericPublicationPlan = useMemo(() => planStudioPublicationParts(segments, duration), [segments, duration]);
  const [wavPlan, setWavPlan] = useState<{ source: File; cuts: Segment[]; parts: LocalWavPart<Segment>[]; issue: string | null } | null>(null);
  const [convertedMp3, setConvertedMp3] = useState<{ original: File; wav: File } | null>(null);
  const localMp3Eligible = Boolean(audio && canPrepareLocalMp3(audio, duration));
  const localWavSource = audio && /\.wav$/i.test(audio.name) ? audio :
    convertedMp3 && convertedMp3.original === audio ? convertedMp3.wav : null;
  const wavSource = localWavSource !== null;
  const currentWavPlan = localOnly && wavPlan && wavPlan.source === localWavSource && wavPlan.cuts === segments ? wavPlan : null;
  useEffect(() => { setConvertedMp3(null); }, [audio]);
  useEffect(() => {
    if (!localWavSource || !duration || !segments.length) { setWavPlan(null); return; }
    // The server MP3 route uses its own duration/count plan. Do not calculate
    // local WAV byte partitions unless the local route is selected.
    if (!localOnly) return;
    if (wavPlan?.source === localWavSource && wavPlan.cuts === segments) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void planLocalWavParts(localWavSource, segments, controller.signal).then(parts => {
        if (!controller.signal.aborted) setWavPlan({ source: localWavSource, cuts: segments, parts, issue: null });
      }).catch(cause => {
        if (!controller.signal.aborted) setWavPlan({ source: localWavSource, cuts: segments, parts: [],
          issue: cause instanceof Error ? cause.message : 'No se pudo calcular el tamaño WAV.' });
      });
    }, 150);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [localWavSource, duration, segments, localOnly, wavPlan]);
  const publicationPlan = currentWavPlan && !currentWavPlan.issue ? currentWavPlan : genericPublicationPlan;
  useEffect(() => {
    if (currentWavPlan && !currentWavPlan.issue && currentWavPlan.parts.length > 1 &&
        !currentWavPlan.parts.some(part => part.key === publicationPartKey)) {
      setPublicationPartKey(currentWavPlan.parts[0].key);
    }
  }, [currentWavPlan, publicationPartKey]);
  const selectedPublicationPart = publicationPlan.parts.find(part => part.key === publicationPartKey);
  const editorLimit = expandedEditor ? STUDIO_MAX_EDITOR_SEGMENTS : ROLEPLAY_MAX_SCENARIOS;
  // SRT review is editorial, never a publication package.
  const selectionPurpose = 'editor' as const;
  const cueSelectionLimit = STUDIO_MAX_EDITOR_SEGMENTS;
  const [busy, setBusy] = useState(false);
  const [preparationProgress, setPreparationProgress] = useState<StudioPreparationProgress | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [analyzingSilences, setAnalyzingSilences] = useState(false);
  const [serverConsent, setServerConsent] = useState(false);
  const [productionKeys, setProductionKeys] = useState<{ source: File; cuts: Segment[]; mode: 'wav' | 'mp3'; keys: Map<string, string> } | null>(null);
  const [assignmentPackage, setAssignmentPackage] = useState<({ token: string; revision: number; source: File; cuts: Segment[]; partKey?: string } & ({ file: File; files?: never } | { files: File[]; file?: never })) | null>(null);
  const [localVadSnapshot, setLocalVadSnapshot] = useState<LocalVadSnapshot | null>(null);
  const [detectedSilences, setDetectedSilences] = useState<StudioSilence[]>([]);
  const [suggestedClips, setSuggestedClips] = useState<StudioSuggestedClip[]>([]);
  const [omittedSuggestions, setOmittedSuggestions] = useState(0);
  const [protocolKind, setProtocolKind] = useState<StudioProtocolKind>('opening');
  const [protocolLanguage, setProtocolLanguage] = useState<StudioProtocolLanguage>('en');
  const [error, setError] = useState('');
  const {
    player, pairPlayer, attachPlayer, pauseEditorialAudio, playhead, setPlayhead,
    editorPlaybackRevision, previewingId, pairPreviewId, stopPreview, stopPairPreview, seekAudio, playOriginal,
    previewSimpleSegment, previewSubtitleCue, previewVadRegion, startPairPreview, mediaHandlers, pairMediaHandlers,
  } = useStudioPlayback(duration, setDuration, setError);
  const [notice, setNotice] = useState('');
  const [captionTexts, setCaptionTexts] = useState<Record<string, string>>({});
  const [excludeInterpreter, setExcludeInterpreter] = useState(true);
  const [reviewCues, setReviewCues] = useState<TimedTranscriptCue[]>([]);
  const [chosenCueIndices, setChosenCueIndices] = useState<number[]>([]);
  const [cuePage, setCuePage] = useState(0);
  const [cueSearch, setCueSearch] = useState('');
  const [showOnlySelectedCues, setShowOnlySelectedCues] = useState(false);
  const [showCueReviewAlertsOnly, setShowCueReviewAlertsOnly] = useState(false);
  const [cueAlertFocus, setCueAlertFocus] = useState<{ index: number } | null>(null);
  const [guidedCueList, setGuidedCueList] = useState(false);
  const [cueAutoAdvance, setCueAutoAdvance] = useState(false);
  const pendingCueAdvance = useRef<{ index: number; source: File | null; revision: number } | null>(null);
  const [guidedCueIndex, setGuidedCueIndex] = useState<number | null>(null);
  const [guidedCueFiltersOpen, setGuidedCueFiltersOpen] = useState(false);
  const [guidedCueLanesOpen, setGuidedCueLanesOpen] = useState(false);
  const resetCueFiltersButton = useRef<HTMLButtonElement>(null);
  const [happyScribeItems, setHappyScribeItems] = useState<HappyScribeLibraryItem[]>([]);
  const [happyScribeFilterEpoch, setHappyScribeFilterEpoch] = useState(0);
  const happyScribeOrigins = useRef(new Map<string,number>());
  const [happyScribeSelectedId, setHappyScribeSelectedId] = useState('');
  const [happyScribeLoading, setHappyScribeLoading] = useState(false);
  const [happyScribePage, setHappyScribePage] = useState(0);
  const [happyScribeHasMore, setHappyScribeHasMore] = useState(false);
  const [happyScribeConfigUnavailable, setHappyScribeConfigUnavailable] = useState(false);
  const [happyScribeImporting, setHappyScribeImporting] = useState(false);
  const [happyScribeMediaImporting, setHappyScribeMediaImporting] = useState(false);
  const [happyScribeMediaEnabled, setHappyScribeMediaEnabled] = useState(false);
  const happyScribeSelection = happyScribeItems.find(item => item.id === happyScribeSelectedId);

  const CUES_PER_PAGE = 60;
  const {
    history, lastStructuralEdit, nextStructuralEdit, clearEditorialHistory, rememberEdit,
    rememberGroupedEdit, endEditGroup, stepHistory, forgetServerSuggestions,
  } = useStudioEditorialHistory(excludedTurns, confirmedTurns);
  // Source identity prevents a delayed decode from updating a replacement MP3.
  const activeAudioFile = useRef<File | null>(null);
  // Only an accepted provider download establishes source identity. A local
  // file with an identical name or duration does not establish this association.
  const happyScribeAudioSource = useRef<{ file: File; id: string } | null>(null);
  const subtitleImportRevision = useRef(0);
  // Confirmation and topic changes are backed up but not part of the JSON cuts.
  // They must independently invalidate pending recovery without cancelling exports.
  const editorialMetadataRevision = useRef(0);
  const readingSubtitleRevision = useRef<number | null>(null);
  const draftOperationRevision = useRef(0);
  const activeDraftOperation = useRef<number | null>(null);
  const silenceRevision = useRef(0);
  const silenceAbort = useRef<AbortController | null>(null);
  const exportRevision = useRef(0);
  const exportAbort = useRef<AbortController | null>(null);
  const happyScribeMediaAbort = useRef<AbortController | null>(null);
  const pendingCombinedImport = useRef<{ source: File; id: string; proof: HappyScribeLibraryItem['importProof']; revision: number } | null>(null);
  const combinedImportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [waitingCombinedMetadata, setWaitingCombinedMetadata] = useState(false);
  const clearCombinedImport = () => {
    pendingCombinedImport.current = null;
    if (combinedImportTimer.current !== null) clearTimeout(combinedImportTimer.current);
    combinedImportTimer.current = null;
    setWaitingCombinedMetadata(false);
  };
  const happyScribeTranscriptAbort = useRef<AbortController | null>(null);
  const happyScribeListAbort = useRef<AbortController | null>(null);
  const happyScribeListTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Keep an up-to-date snapshot for transfers that may resolve after edits.
  // A preflight approval only covers the source and work that existed then.
  // A restored empty JSON or a deletion can leave no visible cuts while the
  // previous edits still exist in the undo or redo history. Protect that
  // recoverable work before switching audio, navigating away or transferring
  // a HappyScribe source.
  const audioReplacementEdits = useRef({
    segments, reviewCues, suggestedClips, captionTexts, history, excludedTurns,
  });
  audioReplacementEdits.current = {
    segments, reviewCues, suggestedClips, captionTexts, history, excludedTurns,
  };
  const replacementPrompt = 'Cambiar la grabación eliminará las intervenciones y sugerencias actuales, incluidas las ediciones recuperables con «Deshacer». Guarda antes tu proyecto si deseas conservarlas. ¿Continuar?';
  const hasReplacementWork = (edits: typeof audioReplacementEdits.current) =>
    edits.segments.length > 0 || edits.excludedTurns.length > 0 || edits.reviewCues.length > 0 ||
    edits.suggestedClips.length > 0 || Object.keys(edits.captionTexts).length > 0 ||
    [...edits.history.past, ...edits.history.future].some(hasRecoverableUndo);
  const sameEditorEdits = (snapshot: typeof audioReplacementEdits.current) => {
    const live = audioReplacementEdits.current;
    return live.segments === snapshot.segments && live.reviewCues === snapshot.reviewCues &&
      live.suggestedClips === snapshot.suggestedClips &&
      live.captionTexts === snapshot.captionTexts &&
      live.history === snapshot.history && live.excludedTurns === snapshot.excludedTurns;
  };
  // The JSON project omits the original audio and private transcript context.
  // Guard the in-memory editor even after an export: leaving can discard
  // pending cue selections and editorial context not present in the download.
  const hasActiveEditorWork = hasReplacementWork(audioReplacementEdits.current) ||
    Object.keys(captionTexts).length > 0;
  // Neither private transcript references, pending SRT choices, nor
  // unapplied silence suggestions are part of the portable JSON schema.
  const hasUnstoredDraftContext = reviewCues.length > 0 ||
    suggestedClips.length > 0 || Object.keys(captionTexts).length > 0 ||
    [...history.past, ...history.future].some(hasRecoverableUndo) || excludedTurns.length > 0;
  const leaveEditorPrompt = 'Salir de Audio Studio descartará los cortes y las selecciones de esta pestaña. Comprueba que guardaste tu proyecto y conservas el audio original. ¿Continuar?';

  const [segmentSearch, setSegmentSearch] = useState('');
  const [showPendingReview, setShowPendingReview] = useState(false);
  const [compactPreference, setCompactPreference] = useState<boolean | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [listenAfterConfirm, setListenAfterConfirm] = useState(false);
  const [advancedTurnId, setAdvancedTurnId] = useState<string | null>(null);
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState<'edit' | 'finish'>('edit');
  const [guidedStage, setGuidedStage] = useState<StudioGuidedStage | null>('source');
  const [assignmentReturn, setAssignmentReturn] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('return') === 'assignment') {
      setAssignmentReturn(true);
      setGuidedStage('source');
    }
  }, []);
  // Store only the display preference for this tab, never content or source metadata.
  useEffect(() => {
    try { if (new URLSearchParams(window.location.search).get('return') !== 'assignment' && sessionStorage.getItem('studio-guided-view') === 'full') setGuidedStage(null); }
    catch { /* Storage may be disabled. Guided mode and the view switch remain available. */ }
  }, []);
  const [showGuidedImportTools, setShowGuidedImportTools] = useState(false);
  const [guidedWaveformOpen, setGuidedWaveformOpen] = useState(false);
  const [guidedToolsOpen, setGuidedToolsOpen] = useState(true);
  const [guidedFinalStep, setGuidedFinalStep] = useState<StudioFinalStep>('quality');
  const finalStepHeading = useRef<HTMLHeadingElement>(null);
  const focusFinalStep = useRef(false);
  const guidedHeading = useRef<HTMLHeadingElement>(null);
  const requestGuideFocus = useRef(false);
  const revealGuidedStage = (stage: StudioGuidedStage, advanceFocus = false) => {
    if (guidedStage !== null && advanceFocus && stage !== guidedStage) {
      requestGuideFocus.current = true;
      if (stage === 'edit') setFocusMode(true);
    }
    setGuidedStage(previous => previous === null ? null : stage);
  };
  const [finalizationFocusRequested, setFinalizationFocusRequested] = useState(false);
  const workspaceContent = useRef<HTMLDivElement>(null);
  const workspaceExit = useRef<HTMLButtonElement>(null);
  const workspaceEnter = useRef<HTMLButtonElement>(null);
  const wasWorkspaceActive = useRef(false);
  const preferenceEdits = useRef({ exclude: false, compact: false, protocolLanguage: false });
  useEffect(() => {
    let active = true;
    void readAudioStudioEditorPreferences().then(settings => {
      // Never change parsing/export defaults after a recording was selected.
      if (!active || activeAudioFile.current) return;
      if (!preferenceEdits.current.exclude)
        setExcludeInterpreter(settings.excludeInterpreterByDefault);
      if (!preferenceEdits.current.compact)
        setCompactPreference(settings.compactViewDefault === 'auto'
          ? null : settings.compactViewDefault === 'compact');
      if (!preferenceEdits.current.protocolLanguage)
        setProtocolLanguage(settings.protocolLanguageDefault);
    }).catch(() => {
      // Preserve the local, low-cost defaults if settings are unavailable.
    });
    return () => { active = false; };
  }, []);
  const [expandedSegmentId, setExpandedSegmentId] = useState<string | null>(null);
  const [invalidExportTurn, setInvalidExportTurn] = useState<{ id: string; attempt: number; issue?: StudioReviewCode } | null>(null);
  const exportFocusAttempt = useRef(0);
  const [reviewFocusRequest, setReviewFocusRequest] = useState<{ id: string; attempt: number; issue?: StudioReviewCode } | null>(null);
  const reviewFocusAttempt = useRef(0);
  // Focus the first invalid clip after filters have been cleared and the row
  // has been rendered again. No media file is read or uploaded by this action.
  useEffect(() => {
    if (!invalidExportTurn) return;
    focusStudioIntervention(invalidExportTurn.id, !focusMode || Boolean(invalidExportTurn.issue), invalidExportTurn.issue);
  }, [invalidExportTurn]);
  // Navigating the review queue changes only focus and the open editor.
  // It never seeks, plays, uploads, or alters intervention content.
  useEffect(() => {
    if (!reviewFocusRequest) return;
    focusStudioIntervention(reviewFocusRequest.id, !focusMode || Boolean(reviewFocusRequest.issue), reviewFocusRequest.issue);
  }, [reviewFocusRequest]);
  const [turnActionFeedback, setTurnActionFeedback] = useState<{
    id: string; message: string; error: boolean;
  } | null>(null);

  const reportTurnAction = (id: string, message: string, error = false) => {
    // The global notification sits after all rows and is easy to miss in
    // long projects. Keep operation feedback beside the clicked turn.
    setError('');
    setNotice('');
    setTurnActionFeedback({ id, message, error });
  };

  const markAtPlayhead = (id: string, boundary: 'start' | 'end') => {
    const position = player.current?.currentTime;
    if (position === undefined || !Number.isFinite(position) || !duration) return;
    const timestamp = Math.min(duration, Math.max(0, Number(position.toFixed(2))));
    update(id, { [boundary]: timestamp });
  };

  const previewSegment = (segment: Segment, restart = false) => {
    if (segment.id.startsWith('boundary-edge:')) {
      if (!focusedTurn || !focusMode || (immersiveMode && workspaceTab !== 'edit')) return;
      const edge = (['start', 'end'] as const).map(side => studioEdgePreview(focusedTurn.segment, duration, side))
        .find(candidate => candidate?.id === segment.id);
      if (!edge) return;
      previewSimpleSegment({ ...focusedTurn.segment, ...edge }, restart);
      return;
    }
    if (segment.ranges) { previewPairWithoutGap(segment.id, restart); return; }
    previewSimpleSegment(segment, restart);
  };

  /** Only previews the seam: no export, no transcode and no server request. */
  const previewPairWithoutGap = (id: string, restart = false) => {
    if (!restart && pairPreviewId === id) { stopPairPreview(); return; }
    const sorted = [...segments].sort((a, b) => a.start - b.start);
    const at = sorted.findIndex(item => item.id === id);
    const first = sorted[at];
    const second = sorted[at + 1];
    const existing = first?.ranges
      ? validStudioRanges(first, duration)
      : null;
    const plan: GaplessPairPlan | null = existing?.length === 2
      ? { first: existing[0], second: existing[1],
          skippedSeconds: existing[1].start - existing[0].end,
          selectedSeconds: studioSelectedSeconds(existing) }
      : planGaplessPair(first, second, duration);
    const element = pairPlayer.current;
    if (!plan || !element || (!first?.ranges && !second)) {
      reportTurnAction(id, 'La preescucha requiere dos cortes válidos del mismo hablante e idioma.', true);
      return;
    }
    // Do not play a turn hidden by the administrator's active filter.
    if (!first?.ranges && second && !visibleSegments.some(({ segment }) => segment.id === second.id)) {
      reportTurnAction(id, 'El siguiente corte está oculto: limpia los filtros para escucharlo.', true);
      return;
    }
    startPairPreview(id, plan, () => {
      reportTurnAction(id, first?.ranges
        ? `Preescucha de intervención compuesta: ${formatTime(plan.selectedSeconds)} de audio sin la pausa de ${formatTime(plan.skippedSeconds)}.`
        : `Preescucha local: se saltan ${formatTime(plan.skippedSeconds)} entre los dos cortes. No se modifica el proyecto.`);
    }, () => reportTurnAction(id, 'El navegador no pudo iniciar la preescucha sin pausa.', true));
  };

  const applyEditorialHistory = (direction: 'undo' | 'redo') => {
    const snapshot = direction === 'undo' ? lastStructuralEdit : nextStructuralEdit;
    if (!snapshot || busy || draftBusy || analyzingSilences || happyScribeImporting || happyScribeMediaImporting) return;
    const current: EditorialSnapshot = {
      kind: snapshot.kind, segments, captions: captionTexts, expandedId: expandedSegmentId,
      excluded: excludedTurns, confirmations: confirmedTurns,
      ...(snapshot.previousSuggestions && serverConsent ? { previousSuggestions: { silences: detectedSilences, clips: suggestedClips, omittedCount: omittedSuggestions } } : {}),
      ...(snapshot.previousReview ? { previousReview: { cues: reviewCues, selected: chosenCueIndices, page: cuePage, search: cueSearch,
        selectedOnly: showOnlySelectedCues, alertsOnly: showCueReviewAlertsOnly, segmentSearch, pendingOnly: showPendingReview } } : {}),
    };
    stepHistory(current, direction);
    stopPreview();
    stopPairPreview();
    subtitleImportRevision.current += 1;
    setSegments(snapshot.segments);
    const restoredIds = new Set(snapshot.segments.map(turn => turn.id));
    setExcludedTurns(snapshot.excluded ?? excludedTurns.filter(entry => !restoredIds.has(entry.turn.id)));
    if (snapshot.confirmations) setConfirmedTurns(snapshot.confirmations);
    if (snapshot.segments.length > ROLEPLAY_MAX_SCENARIOS) setExpandedEditor(true);
    setAdvancedTurnId(null);
    setAssignmentPackage(null);
    setCaptionTexts(snapshot.captions);
    setExpandedSegmentId(snapshot.expandedId);
    // Revoking consent clears server-derived pause metadata; undo must not
    // silently restore those suggestions after the administrator opted out.
    if (snapshot.previousSuggestions && serverConsent) {
      setDetectedSilences(snapshot.previousSuggestions.silences);
      setSuggestedClips(snapshot.previousSuggestions.clips);
      setOmittedSuggestions(snapshot.previousSuggestions.omittedCount);
    }
    if (snapshot.previousReview) {
      const review = snapshot.previousReview;
      setReviewCues(review.cues);
      setChosenCueIndices(review.selected);
      setCuePage(review.page);
      setCueSearch(review.search);
      setShowOnlySelectedCues(review.selectedOnly);
      setShowCueReviewAlertsOnly(review.alertsOnly);
      setSegmentSearch(review.segmentSearch);
      setShowPendingReview(review.pendingOnly);
      if (review.cues.length) revealGuidedStage('transcript', true);
    }
    setNotice(direction === 'redo' ? `Rehecha: ${snapshot.kind}. Revisa los cortes antes de exportar.` : snapshot.kind === 'idiomas'
      ? 'Asignación masiva de idiomas deshecha. Revisa los idiomas pendientes.'
      : snapshot.kind === 'hablantes'
        ? 'Asignación masiva de hablantes deshecha. Revisa los perfiles pendientes.'
      : snapshot.kind === 'eliminación'
        ? 'Intervención recuperada con sus ajustes y referencia privada de transcripción.'
        : snapshot.kind === 'adición VAD'
          ? 'Cortes VAD retirados. Las intervenciones y referencias anteriores se conservaron.'
        : snapshot.kind === 'adición manual'
          ? 'Último fragmento añadido deshecho. Se recuperaron los cortes y referencias anteriores.'
        : snapshot.kind === 'importación de subtítulos'
          ? 'Importación de subtítulos deshecha. Se restauraron las intervenciones, referencias privadas y sugerencias anteriores.'
        : snapshot.kind === 'aplicación de pausas'
          ? 'Cortes sugeridos deshechos. Recuperaste las intervenciones, referencias y selección de subtítulos anteriores.'
        : snapshot.kind === 'apertura de proyecto'
          ? 'Apertura del proyecto deshecha. Se restauraron las intervenciones, referencias privadas y revisión anteriores.'
        : `Deshecha la última ${snapshot.kind}. Revisa los cortes antes de exportar.`);
    setError('');
    setTurnActionFeedback(null);
  };
  const undoLastStructuralEdit = () => applyEditorialHistory('undo');
  const redoLastStructuralEdit = () => applyEditorialHistory('redo');

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => () => {
    // Local file reads and digests cannot always be aborted. Invalidate their
    // results as well, so leaving the editor cannot trigger a late download.
    subtitleImportRevision.current += 1;
    draftOperationRevision.current += 1;
    activeDraftOperation.current = null;
    readingSubtitleRevision.current = null;
    silenceRevision.current += 1;
    silenceAbort.current?.abort();
    exportRevision.current += 1;
    exportAbort.current?.abort();
    happyScribeMediaAbort.current?.abort();
    happyScribeMediaAbort.current = null;
    happyScribeTranscriptAbort.current?.abort();
    happyScribeTranscriptAbort.current = null;
    happyScribeListAbort.current?.abort();
    happyScribeListAbort.current = null;
    if (happyScribeListTimer.current !== null) clearTimeout(happyScribeListTimer.current);
    happyScribeListTimer.current = null;
    pendingCombinedImport.current = null;
    if (combinedImportTimer.current !== null) clearTimeout(combinedImportTimer.current);
  }, []);

  // Edits invalidate the ZIP snapshot immediately: never download an older
  // package as if it reflected the current set of interventions.
  useEffect(() => {
    if (!exportAbort.current) return;
    exportRevision.current += 1;
    exportAbort.current.abort();
    exportAbort.current = null;
    setBusy(false);
    setPreparationProgress(null);
    setError('La exportación se canceló porque cambiaron las intervenciones. Exporta nuevamente.');
  }, [segments]);

  const chooseAudio = (file: File, approved?: {
    source: File | null;
    edits: typeof audioReplacementEdits.current;
  }) => {
    // Validate before any reset, abort or consent prompt. Invalid replacements
    // must not destroy the existing recording and unsaved interventions.
    try {
      validateLocalMedia(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se puede abrir este archivo.');
      return;
    }
    // Selecting another source destroys the in-memory editor and cue review.
    // A cancelled picker must never reach this action, and an actual
    // replacement should not discard substantial work without consent.
    const editsNow = audioReplacementEdits.current;
    const approvedStillValid = approved?.source === activeAudioFile.current &&
      approved?.edits.segments === editsNow.segments &&
      approved?.edits.reviewCues === editsNow.reviewCues &&
      approved?.edits.suggestedClips === editsNow.suggestedClips &&
      approved?.edits.captionTexts === editsNow.captionTexts &&
      approved?.edits.history === editsNow.history && approved?.edits.excludedTurns === editsNow.excludedTurns;
    if (activeAudioFile.current && hasReplacementWork(editsNow) &&
        !approvedStillValid && !window.confirm(replacementPrompt)) {
      return;
    }
    // Prepare the new browser URL before discarding the previous editor.
    let nextUrl: string;
    try {
      nextUrl = URL.createObjectURL(file);
    } catch {
      setError('No se pudo preparar la nueva grabación en el navegador. Se conservó el proyecto actual.');
      return;
    }
    // The original file and writer must still be active for the final
    // snapshot. A failed protected save must not reset the open project.
    if (!preserveBeforeSourceChange()) {
      URL.revokeObjectURL(nextUrl);
      setError('No se cambió la grabación: no se pudo actualizar el respaldo exclusivo. Conserva tu proyecto y vuelve a intentarlo.');
      return;
    }
    clearCombinedImport();
    // Stop the upstream transfer when an operator accepts a different source.
    // Otherwise a stale HappyScribe MP3 can waste up to 250 MiB of bandwidth.
    happyScribeMediaAbort.current?.abort();
    happyScribeMediaAbort.current = null;
    setHappyScribeMediaImporting(false);
    happyScribeTranscriptAbort.current?.abort();
    happyScribeTranscriptAbort.current = null;
    setHappyScribeImporting(false);
    // Invalidate any in-flight SRT/VTT read bound to the previous audio.
    subtitleImportRevision.current += 1;
    draftOperationRevision.current += 1;
    silenceRevision.current += 1;
    exportRevision.current += 1;
    exportAbort.current?.abort();
    exportAbort.current = null;
    setBusy(false);
    setPreparationProgress(null);
    silenceAbort.current?.abort();
    silenceAbort.current = null;
    setAnalyzingSilences(false);
    setServerConsent(false);
    setAllowServerZipExport(false);
    setLocalVadSnapshot(null);
    activeAudioFile.current = null;
    happyScribeAudioSource.current = null;
    setDetectedSilences([]);
    setSuggestedClips([]);
    setOmittedSuggestions(0);
    stopPreview();
    stopPairPreview();
    setError('');
    setNotice('');
    resetRecoveryForSource();
    revealGuidedStage('source');
    setShowGuidedImportTools(false);
    setGuidedWaveformOpen(false);
    setGuidedToolsOpen(true);
    setGuidedFinalStep('quality');
    setGuidedCueList(false);
    setGuidedCueIndex(null);
    setGuidedCueFiltersOpen(false);
    setGuidedCueLanesOpen(false);
    setEditorialTopic({ topic: '', subtopic: '' });
    setSegments([]);
    setExcludedTurns([]);
    setTrashOpen(false);
    setTimelineOpen(false);
    setFocusBatchToolsOpen(false);
    setReviewCenterOpen(false);
    setReviewCategory('all');
    setAdvancedTurnId(null);
    setConfirmedTurns(new Map());
    setCaptionTexts({});
    setReviewCues([]);
    setChosenCueIndices([]);
    setCuePage(0);
    setCueSearch('');
    setShowOnlySelectedCues(false);
    setShowCueReviewAlertsOnly(false);
    // Filters and the expanded editor belong to the previous source.
    // Do not let a replacement recording appear to have missing interventions.
    setSegmentSearch('');
    setShowPendingReview(false);
    setExpandedSegmentId(null);
    setTurnActionFeedback(null);
    clearEditorialHistory();
    setDuration(0);
    setPlayhead(0);
    setDraftBusy(false);
    activeAudioFile.current = file;
    setListenAfterConfirm(false);
    setAudio(file);
    setUrl(nextUrl);
    setMediaSourceRevision(revision => revision + 1);
  };

  const loadSelectedCues = (
    selected: TimedTranscriptCue[], excludedCount: number, approvedReplacement = false,
  ): boolean => {
    const prepared: Segment[] = toPublishableStudioSegments(selected).map((segment, index) => {
      const profile = classifyImportedSpeaker(selected[index].speaker);
      return {
        ...segment,
        ...profile,
        title: profile.language === 'unknown' ? segment.title : makeNeutralSegmentTitle(profile.speakerRole, profile.language, index),
        id: crypto.randomUUID(),
        sourceSpeakerGroup: cueAcousticGroup(selected[index]),
      };
    });
    // Importing a valid SRT/VTT can replace all existing edited cuts. Prompt
    // only when there is actual work to lose; never silently discard it.
    if ((segments.length > 0 || suggestedClips.length > 0) && !approvedReplacement && !window.confirm(
      'Aplicar estos subtítulos reemplazará las intervenciones o los cortes sugeridos pendientes. ' +
      'Guarda las intervenciones y revisa las sugerencias antes de descartarlas. ¿Continuar?',
    )) {
      setNotice('Importación de cortes cancelada. Las intervenciones actuales se conservaron.');
      return false;
    }
    subtitleImportRevision.current += 1;
    // A pending pause analysis must not recreate the previous edit's cuts.
    silenceRevision.current += 1;
    silenceAbort.current?.abort();
    silenceAbort.current = null;
    setAnalyzingSilences(false);
    // The prior clip may still be playing in the primary media element.
    // Stop it only after accepting the replacement, not when it is declined.
    stopPreview();
    stopPairPreview();
    // One accepted SRT/VTT import is a reversible editorial operation.
    // Keep private reference text in memory only; no source audio is copied.
    rememberEdit({
      kind: 'importación de subtítulos', segments: [...segments],
      captions: { ...captionTexts }, expandedId: expandedSegmentId,
      previousSuggestions: {
        silences: [...detectedSilences],
        clips: [...suggestedClips],
        omittedCount: omittedSuggestions,
      },
      // A selected SRT review is work in progress, not disposable import UI.
      // Undo restores its exact candidates, selection and filters locally.
      previousReview: {
        cues: [...reviewCues], selected: [...chosenCueIndices],
        page: cuePage, search: cueSearch,
        selectedOnly: showOnlySelectedCues, alertsOnly: showCueReviewAlertsOnly,
        segmentSearch, pendingOnly: showPendingReview,
      },
    });
    setTurnActionFeedback(null);
    // A filter for the old cuts must not hide the newly imported ones.
    setSegmentSearch('');
    setShowPendingReview(false);
    setExpandedSegmentId(null);
    setSegments(prepared);
    setCaptionTexts(Object.fromEntries(prepared.map((segment, index) => [segment.id, selected[index].text])));
    // Suggestions belong to the previous edit, not to the newly imported cues.
    setDetectedSilences([]);
    setSuggestedClips([]);
    setOmittedSuggestions(0);
    setNotice(`${prepared.length} intervenciones cargadas. Puedes deshacer esta importación; ${excludedCount} del intérprete original omitidas. Revisa idiomas, hablantes y límites antes de exportar.`);
    return true;
  };

  const applyCueSelection = () => {
    setError('');
    try {
      if (pendingAcousticSelection(reviewCues, chosenCueIndices, excludeInterpreter).length) throw new Error('Revisa los turnos con incertidumbre acústica antes de aplicar la selección.');
      const chosen = selectTimedCues(reviewCues, chosenCueIndices, selectionPurpose);
      const { selected, excludedCount } = filterInterpreterCues(chosen, excludeInterpreter);
      if (!selected.length) throw new Error('Selecciona al menos una intervención que no esté excluida.');
      // Only dismiss the transcript review after the operator accepts the
      // replacement. A declined confirmation must preserve the selection.
      if (!loadSelectedCues(selected, excludedCount)) return;
      if (expandedEditor || selected.length > ROLEPLAY_MAX_SCENARIOS ||
          selected.reduce((seconds, cue) => seconds + cue.end - cue.start, 0) > STUDIO_PACKAGE_AUDIO_SECONDS) {
        setExpandedEditor(true);
        setFocusMode(true);
      }
      revealGuidedStage('edit', true);
      setReviewCues([]);
      setChosenCueIndices([]);
      setCuePage(0);
      setCueSearch('');
      setShowOnlySelectedCues(false);
      setShowCueReviewAlertsOnly(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No fue posible aplicar la selección.');
    }
  };

  // Editorial role selection, not automatic diarization. Keep numbered source
  // groups intact so their original acoustic reference is not overwritten.
  const assignReviewCueProfile = (index: number, label: string | null) => {
    const cue = reviewCues[index];
    if (!cue) return;
    subtitleImportRevision.current += 1;
    setReviewCues(previous => previous.map((item, i) => i === index ? { ...item, acousticGroup: cueAcousticGroup(item), speaker: label } : item));
    if (excludeInterpreter && classifyImportedSpeaker(label).speakerRole === 'interpreter') {
      setChosenCueIndices(previous => previous.filter(i => i !== index));
    }
    setError('');
    setNotice('Perfil editorial actualizado. La grabación y los tiempos originales se conservaron.');
  };

  const completeFilteredCueSelection = (candidateIndices: readonly number[]) => {
    try {
      const next = fillCompatibleTimedCueSelection(
        reviewCues, chosenCueIndices, candidateIndices, selectionPurpose,
      );
      const added = next.length - chosenCueIndices.length;
      if (!added) {
        setNotice('No se añadieron turnos compatibles. Revisa filtros, solapamientos y capacidad del borrador editorial.');
        return;
      }
      subtitleImportRevision.current += 1;
      setChosenCueIndices(next);
      setError('');
      setNotice(`${added} turnos compatibles añadidos a la selección. Revisa idiomas, hablantes y texto antes de aplicar.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Corrige la selección antes de completarla.');
    }
  };

  const expandCueProject = () => {
    try {
      const next = fillCompatibleTimedCueSelection(reviewCues, chosenCueIndices, reviewCues.map((_, index) => index), 'editor');
      subtitleImportRevision.current += 1;
      setExpandedEditor(true);
      setChosenCueIndices(next);
      setError('');
      setNotice(`Selección editorial: ${next.length} turnos compatibles. Las partes de publicación se preparan por separado.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Corrige la selección antes de ampliarla.');
    }
  };

  const restoreBalancedCueSuggestion = () => {
    if (!reviewCues.length) return;
    const proposed = suggestRepresentativeTimedCueSelection(
      reviewCues, reviewCues.map((_, index) => index),
    );
    if (!proposed.length) {
      setError('No se encontraron turnos compatibles para recomendar. Selecciona los cortes manualmente.');
      return;
    }
    if (chosenCueIndices.length > 0 && !window.confirm(
      'Se reemplazará solo la selección SRT pendiente por una nueva propuesta equilibrada. ' +
      'Tus intervenciones aplicadas al editor no se modificarán. ¿Continuar?',
    )) {
      setNotice('La selección SRT actual se conservó sin cambios.');
      return;
    }
    subtitleImportRevision.current += 1;
    setChosenCueIndices(proposed);
    setCuePage(0);
    setCueSearch('');
    setShowOnlySelectedCues(true);
    setShowCueReviewAlertsOnly(false);
    setError('');
    setNotice(`Se recomendaron ${proposed.length} turnos distribuidos por la grabación. Escucha y ajusta antes de aplicar; el editor no se modificó.`);
  };

  const deselectVisibleCuePage = () => {
    if (!selectedOnCuePage) return;
    // Capture only the page displayed when the operator invokes this action.
    // Hidden selections and already applied editor interventions stay intact.
    subtitleImportRevision.current += 1;
    setChosenCueIndices(previous => previous.filter(index => !visibleCueIndices.has(index)));
    setCuePage(currentCuePage);
    setError('');
    setNotice(`${selectedOnCuePage} turnos retirados de la selección visible. Los demás cortes no se han modificado.`);
  };

  const clearCueSelection = () => {
    if (!chosenCueIndices.length) return;
    subtitleImportRevision.current += 1;
    setChosenCueIndices([]);
    setError('');
    setNotice('Selección SRT vaciada. Las intervenciones existentes no se han modificado.');
  };

  const toggleCueSelection = (index: number) => {
    subtitleImportRevision.current += 1;
    if (chosenCueIndices.includes(index)) {
      setChosenCueIndices(prev => prev.filter(value => value !== index));
      setError('');
      return;
    }
    if (chosenCueIndices.length >= cueSelectionLimit) {
      setError(`El borrador admite ${cueSelectionLimit} intervenciones. Revisa el resto en otra selección editorial.`);
      return;
    }
    setError('');
    setChosenCueIndices(prev => [...prev, index].sort((a, b) => a - b));
  };

  const analyzeSilences = async () => {
    if (!audio || !duration || busy || draftBusy || analyzingSilences ||
        usesLocalLongMode(audio, duration)) return;
    // The server path is never an automatic fallback. Explicit consent for
    // this exact source is necessary before any FormData audio upload occurs.
    if (!serverConsent) {
      setError('Debes autorizar expresamente el envío del MP3 al servidor.');
      return;
    }
    const revision = ++silenceRevision.current;
    const controller = new AbortController();
    silenceAbort.current?.abort();
    silenceAbort.current = controller;
    setAnalyzingSilences(true);
    setError('');
    setNotice('');
    setDetectedSilences([]);
    setSuggestedClips([]);
    setOmittedSuggestions(0);

    try {
      const form = new FormData();
      form.append('audio', audio);
      const response = await fetch('/api/admin/roleplays/studio/silences', {
        method: 'POST', credentials: 'same-origin', body: form, signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.error === 'string'
          ? body.error : 'No fue posible detectar las pausas del MP3.');
      }
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || !('durationSeconds' in body) ||
          !('silences' in body) || typeof body.durationSeconds !== 'number' ||
          !Array.isArray(body.silences)) {
        throw new Error('El servidor devolvió un resultado de análisis incompleto.');
      }
      const decodedDuration = body.durationSeconds;
      if (!Number.isFinite(decodedDuration) || decodedDuration <= 0 ||
          Math.abs(decodedDuration - duration) > Math.max(1, duration * 0.03) ||
          body.silences.length > 500) {
        throw new Error('La duración del MP3 no coincide o el análisis es demasiado extenso.');
      }
      const pauses: StudioSilence[] = body.silences.map((item: unknown) => {
        if (!item || typeof item !== 'object' || !('start' in item) ||
            !('end' in item) || typeof item.start !== 'number' ||
            typeof item.end !== 'number') {
          throw new Error('El servidor devolvió pausas con tiempos inválidos.');
        }
        return { start: item.start, end: item.end };
      });
      const proposal = suggestStudioClips(pauses, decodedDuration);
      if (revision !== silenceRevision.current || controller.signal.aborted) return;
      setDetectedSilences(pauses);
      setSuggestedClips(proposal.clips);
      setOmittedSuggestions(proposal.omittedCount);
      setNotice(`Análisis en servidor completado: ${pauses.length} pausas y ${proposal.clips.length} cortes sugeridos. Escucha y revisa cada intervención antes de publicarla.`);
    } catch (cause) {
      if (revision === silenceRevision.current && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'No fue posible analizar el MP3.');
      }
    } finally {
      if (revision === silenceRevision.current) {
        setAnalyzingSilences(false);
        silenceAbort.current = null;
      }
    }
  };

  const applySilenceSuggestions = () => {
    if (!suggestedClips.length || analyzingSilences || busy || draftBusy) return;
    // Suggestions are estimates, not replacements for an administrator's
    // unsaved edits or an SRT/VTT selection currently under review.
    if ((segments.length > 0 || reviewCues.length > 0) &&
        !window.confirm(
          'Aplicar los cortes sugeridos reemplazará las intervenciones, notas ' +
          'y selección de subtítulos actuales. Guarda tu proyecto si quieres conservarlos. ¿Continuar?',
        )) {
      setNotice('Cortes sugeridos no aplicados. Se conservaron las intervenciones actuales.');
      return;
    }
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    // A confirmed replacement from server-derived pauses must be just as
    // reversible as an SRT import. Keep only editorial metadata in memory.
    rememberEdit({
      kind: 'aplicación de pausas',
      segments: [...segments],
      captions: { ...captionTexts },
      expandedId: expandedSegmentId,
      previousSuggestions: {
        silences: [...detectedSilences], clips: [...suggestedClips],
        omittedCount: omittedSuggestions,
      },
      previousReview: {
        cues: [...reviewCues], selected: [...chosenCueIndices],
        page: cuePage, search: cueSearch,
        selectedOnly: showOnlySelectedCues, alertsOnly: showCueReviewAlertsOnly,
        segmentSearch, pendingOnly: showPendingReview,
      },
    });
    // Old filters and expanded rows must not hide the new suggestion draft.
    setSegmentSearch('');
    setShowPendingReview(false);
    setExpandedSegmentId(null);
    setTurnActionFeedback(null);
    setSegments(suggestedClips.map((clip, index) => ({
      id: crypto.randomUUID(),
      title: `Intervención sugerida ${index + 1}`,
      start: clip.start, end: clip.end, scriptPrompt: '',
      responseLimit: 120, speakerRole: 'unknown', language: 'unknown',
    })));
    setCaptionTexts({});
    setReviewCues([]);
    setChosenCueIndices([]);
    // The proposal has been consumed; keep the confirmation notice, but do
    // not leave a stale "Reemplazar" action able to overwrite later edits.
    setDetectedSilences([]);
    setSuggestedClips([]);
    setOmittedSuggestions(0);
    setError('');
    revealGuidedStage('edit', true);
    setNotice('Cortes sugeridos aplicados. Puedes deshacer esta sustitución. Son aproximaciones basadas en pausas, no separación de voces; revisa cada inicio, fin, rol e idioma antes de exportar.');
  };

  const confirmPendingSrtReviewReplacement = (
    providerDurationSeconds?: number | null, includeCurrentCuts = false,
  ) => {
    // Provider metadata is only a warning signal, not proof that two sources
    // are identical. Do not incur a remote export for an obvious mismatch
    // without asking; missing or imprecise metadata should not block work.
    const durationMismatch = typeof providerDurationSeconds === 'number' &&
      Number.isFinite(providerDurationSeconds) && providerDurationSeconds > 0 &&
      Math.abs(providerDurationSeconds - duration) > Math.max(3, duration * 0.05);
    const replacesCurrentCuts = includeCurrentCuts &&
      (segments.length > 0 || suggestedClips.length > 0);
    if (!reviewCues.length && !durationMismatch && !replacesCurrentCuts) return true;
    const warnings = [
      ...(durationMismatch
        ? [`La grabación abierta dura ${formatTime(duration)}, pero HappyScribe indica ${formatTime(providerDurationSeconds)}. Comprueba que corresponden al mismo audio antes de importar.`]
        : []),
      ...(reviewCues.length > 0
        ? ['Importar otra transcripción reemplazará los turnos SRT pendientes y su selección. Conserva el archivo de subtítulos original si necesitas esa revisión.']
        : []),
      ...(replacesCurrentCuts
        ? ['Aplicar el nuevo SRT sustituirá las intervenciones o sugerencias pendientes. Guarda tu proyecto y revisa las sugerencias si quieres conservarlas.']
        : []),
    ];
    if (window.confirm(`${warnings.join(' ')} ¿Continuar?`)) return true;
    setNotice(durationMismatch
      ? 'Importación cancelada: comprueba la duración y el origen de la transcripción. Se conservó la edición actual.'
      : replacesCurrentCuts
        ? 'Importación cancelada. Se conservaron las intervenciones y las sugerencias existentes.'
        : 'Cambio de transcripción cancelado. Se conservaron los turnos y la selección SRT.');
    return false;
  };

  const importSubtitles = async (
    file: File,
    approval?: { revision: number; edits: typeof audioReplacementEdits.current; forceReview?: boolean },
  ) => {
    if (!audio || !duration) return;
    // Remote approval only covers the exact editor snapshot. Do not apply
    // fetched subtitles if any turn, suggestion or private reference changed.
    if (approval && (approval.revision !== subtitleImportRevision.current ||
        !sameEditorEdits(approval.edits))) {
      setNotice('No se aplicó la transcripción remota: la edición cambió durante la descarga.');
      return;
    }
    if (!approval && reviewCues.length > 0 && !confirmPendingSrtReviewReplacement()) return;
    const revision = ++subtitleImportRevision.current;
    readingSubtitleRevision.current = revision;
    setError('');
    setNotice('');
    try {
      const subtitleMaxBytes = usesLocalLongMode(audio, duration) ? 5_000_000 : 1_000_000;
      if (/\.md$/i.test(file.name)) {
        throw new Error('El .md de HappyScribe es una transcripción Markdown, no un archivo SRT/VTT. Usa «Importar transcripción» en la biblioteca de HappyScribe o exporta un SRT con tiempos. Tus cortes no se han modificado.');
      }
      if (!/\.(srt|vtt)$/i.test(file.name) || file.size < 1 || file.size > subtitleMaxBytes) {
        throw new Error('Selecciona un SRT o VTT dentro del tamaño permitido (1 MB normal, 5 MB local).');
      }
      const transcript = await file.text();
      // The file may have changed, or a newer import/edit may have started.
      if (revision !== subtitleImportRevision.current ||
          (approval && !sameEditorEdits(approval.edits))) return;
      const { cues, diagnostics } = parseTimedTranscriptForReviewWithDiagnostics(transcript, usesLocalLongMode(audio, duration));
      const { selected, excludedCount } = filterInterpreterCues(cues, excludeInterpreter);
      if (!selected.length) {
        throw new Error('No quedan intervenciones del médico o paciente después de excluir las del intérprete.');
      }
      if (selected.some(cue => cue.end > duration + 0.5)) {
        throw new Error('Los subtítulos contienen intervalos posteriores al final de la grabación.');
      }
      // The long source transcript is only browser-side reference material.
      // A 500-cue recording cannot be published as an unreviewed 500-scene task.
      const allIndices = selected.map((_, index) => index);
      // Never silently convert repaired provider timings into a published
      // roleplay. Show them as candidate turns for explicit approval instead.
      const timingWasRepaired = diagnostics.reordered > 0 ||
        diagnostics.overlapping > 0 || diagnostics.divided > 0 || diagnostics.skipped > 0;
      let canApplyAll = !approval?.forceReview && !timingWasRepaired && selected.length <= ROLEPLAY_MAX_SCENARIOS;
      if (canApplyAll) {
        try { selectTimedCues(selected, allIndices); }
        catch { canApplyAll = false; }
      }
      if (canApplyAll) {
        // Confirm before changing existing cuts, cue-review state or filters.
        if (!loadSelectedCues(selected, excludedCount, Boolean(approval))) return;
        revealGuidedStage('edit', true);
        setCueSearch('');
        setShowOnlySelectedCues(false);
        setShowCueReviewAlertsOnly(false);
        setReviewCues([]);
        setChosenCueIndices([]);
        setCuePage(0);
      } else {
        setCueSearch('');
        setShowOnlySelectedCues(false);
        setShowCueReviewAlertsOnly(false);
        setCuePage(0);
        setReviewCues(selected);
        setGuidedCueIndex(null);
        setGuidedCueList(false);
        setGuidedCueFiltersOpen(false);
        setGuidedCueLanesOpen(false);
        setShowGuidedImportTools(false);
        revealGuidedStage('transcript', true);
        // The guided review starts with the complete compatible editorial
        // selection. The alternative full view keeps its balanced suggestion,
        // not a package restriction: all compatible turns remain selectable.
        const compatible = guidedStage !== null
          ? fillCompatibleTimedCueSelection(selected, [], allIndices, 'editor')
          : suggestRepresentativeTimedCueSelection(selected, allIndices);
        setChosenCueIndices(compatible);
        const repairedNotice = timingWasRepaired
          ? `Correcciones de tiempos para revisión: ${diagnostics.reordered} fuera de orden, ${diagnostics.overlapping} solapamientos y ${diagnostics.divided} intervenciones largas divididas en ventanas aproximadas (sin alineación de palabras), y ${diagnostics.skipped} intervalos invertidos o inferiores a 0,1 s omitidos. `
          : '';
        setNotice(`${repairedNotice}${selected.length} intervenciones disponibles; ${excludedCount} del intérprete original omitidas. Se sugirieron ${compatible.length} turnos compatibles de distintos momentos de la grabación, sin voz etiquetada del intérprete. Escucha los cortes y confirma hablantes antes de aplicar; el borrador no se reemplazó.`);
      }
    } catch (cause) {
      if (revision !== subtitleImportRevision.current) return;
      setError(cause instanceof Error ? cause.message : 'No fue posible leer el archivo de subtítulos.');
    } finally {
      // An older file read must not clear a newer import's reload protection.
      if (readingSubtitleRevision.current === revision) readingSubtitleRevision.current = null;
    }
  };

  const splitAtPlayhead = (id: string) => {
    const segment = segments.find(item => item.id === id);
    if (!segment) return;
    if (segment.ranges) {
      reportTurnAction(id, 'Esta intervención contiene dos cortes. Usa «Separar cortes» antes de dividir.', true);
      return;
    }
    if (segments.length >= editorLimit) {
      reportTurnAction(id, `Límite de ${editorLimit} intervenciones. Elimina un turno o amplía el proyecto antes de dividir.`, true);
      return;
    }
    const span = segment.end - segment.start;
    if (!Number.isFinite(span) || !Number.isFinite(segment.start) ||
        !Number.isFinite(segment.end) || span < 0.2 - 1e-6 ||
        segment.start < 0 || segment.end > duration + 0.1) {
      reportTurnAction(id, 'El fragmento debe durar al menos 0,2 segundos y tener límites válidos para dividirlo.', true);
      return;
    }
    const cursor = player.current?.currentTime;
    // A click without manually positioning the cursor previously looked like
    // a broken button. Prefer a precise cursor cut; otherwise use the midpoint
    // and explain the fallback. Keep both resulting clips >= 0.1 s.
    const cursorPoint = Number.isFinite(cursor) ? Number((cursor as number).toFixed(2)) : NaN;
    const atCursor = Number.isFinite(cursorPoint) &&
      cursorPoint - segment.start >= 0.1 - 1e-6 &&
      segment.end - cursorPoint >= 0.1 - 1e-6;
    const midpoint = atCursor ? cursorPoint : Number(((segment.start + segment.end) / 2).toFixed(2));
    if (midpoint - segment.start < 0.1 - 1e-6 || segment.end - midpoint < 0.1 - 1e-6) {
      reportTurnAction(id, 'El fragmento es demasiado corto para crear dos cortes válidos.', true);
      return;
    }
    subtitleImportRevision.current += 1;
    stopPairPreview();
    rememberEdit({
      kind: 'división',
      segments: [...segments], captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    const secondId = crypto.randomUUID();
    setSegments(previous => previous.flatMap(item => item.id === id ? [
      { ...item, end: midpoint },
      { ...item, id: secondId, start: midpoint,
        title: item.title.slice(0, 185) + ' (parte 2)' },
    ] : [item]));
    // Transcript remains private reference material in both halves; never
    // infer a word-level split or copy it to participant instructions.
    setCaptionTexts(previous => previous[id]
      ? { ...previous, [secondId]: previous[id] } : previous);
    setExpandedSegmentId(secondId);
    reportTurnAction(id, atCursor
      ? `Dividido en ${formatTime(midpoint)} (posición del cursor). Revisa ambas partes.`
      : `El cursor estaba fuera del corte; dividido en su punto medio (${formatTime(midpoint)}). Ajusta si lo necesitas.`);
  };

  const mergeWithNext = (id: string) => {
    const ordered = [...segments].sort((a, b) => a.start - b.start);
    const current = ordered.findIndex(item => item.id === id);
    const first = ordered[current];
    const second = ordered[current + 1];
    if (!first || !second) {
      reportTurnAction(id, 'Este es el último turno; no existe otro después para unir.', true);
      return;
    }
    if (first.ranges || second.ranges) {
      reportTurnAction(id, 'Para unir nuevos cortes, separa antes la intervención compuesta. El formato v2 admite dos tramos.', true);
      return;
    }
    if (!visibleSegments.some(({ segment }) => segment.id === second.id)) {
      reportTurnAction(id, 'El turno siguiente está oculto por un filtro. Limpia los filtros antes de unir.', true);
      return;
    }
    if (first.speakerRole !== second.speakerRole || first.language !== second.language) {
      reportTurnAction(id, 'No se pueden unir voces o idiomas distintos. Revisa el hablante y el idioma de ambos turnos.', true);
      return;
    }
    if (second.start < first.end - 1e-6) {
      reportTurnAction(id, 'Los turnos se solapan. Ajusta sus límites antes de unirlos.', true);
      return;
    }
    const gap = second.start - first.end;
    const compound = gap > 2 + 1e-6 ? planGaplessPair(first, second, duration) : null;
    if (gap > 2 + 1e-6 && !compound) {
      reportTurnAction(id, 'La unión sin pausa no es válida. Revisa los límites y la duración total de los cortes (máximo 5 minutos).', true);
      return;
    }
    if (!compound && second.end - first.start > 300) {
      reportTurnAction(id, 'La unión superaría los 5 minutos por intervención. Reduce los límites antes de unir.', true);
      return;
    }
    const prompts = [first.scriptPrompt, second.scriptPrompt].filter(Boolean);
    const mergedPrompt = [...new Set(prompts)].join('\n\n');
    if (mergedPrompt.length > 5000) {
      reportTurnAction(id, 'Las instrucciones combinadas exceden 5.000 caracteres.', true);
      return;
    }
    subtitleImportRevision.current += 1;
    stopPairPreview();
    // A compound scene can only be exported locally. Reset an earlier
    // explicit server choice now so separating or undoing this merge never
    // silently restores an upload path.
    if (compound) setAllowServerZipExport(false);
    rememberEdit({
      kind: 'unión',
      segments: [...segments], captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setSegments(previous => previous.filter(item => item.id !== second.id)
      .map(item => item.id === first.id
        ? { ...item, end: second.end, scriptPrompt: mergedPrompt,
            sourceSpeakerGroup: first.sourceSpeakerGroup === second.sourceSpeakerGroup ? first.sourceSpeakerGroup : undefined,
            ...(compound ? { ranges: [compound.first, compound.second] } : {}) } : item));
    setCaptionTexts(previous => {
      const next = { ...previous };
      // Rejoining previously split cues must not duplicate private text.
      const references = [previous[first.id], previous[second.id]].filter(Boolean);
      if (references.length) next[first.id] = [...new Set(references)].join(' ');
      else delete next[first.id];
      delete next[second.id];
      return next;
    });
    setExpandedSegmentId(prev => prev === second.id ? first.id : prev);
    reportTurnAction(id, compound
      ? `Intervenciones ${current + 1} y ${current + 2} unidas sin pausa: ${formatTime(compound.selectedSeconds)} de audio. Exportación local en un MP3; guarda el proyecto v2.`
      : `Unidas las intervenciones ${current + 1} y ${current + 2}. Verifica el audio resultante.`);
  };

  const separateCompound = (id: string) => {
    const segment = segments.find(item => item.id === id);
    if (!segment?.ranges) return;
    if (segments.length >= editorLimit) {
      reportTurnAction(id, `Hay ${editorLimit} intervenciones. Elimina otra o amplía el proyecto antes de separar.`, true);
      return;
    }
    const ranges = validStudioRanges(segment, duration);
    if (ranges?.length !== 2) {
      reportTurnAction(id, 'Los tiempos de la intervención compuesta son inválidos.', true);
      return;
    }
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'separación',
      segments: [...segments], captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    const secondId = crypto.randomUUID();
    setSegments(previous => previous.flatMap(item => item.id === id ? [
      { ...item, ranges: undefined, start: ranges[0].start, end: ranges[0].end },
      { ...item, ranges: undefined, id: secondId,
        title: item.title.slice(0, 185) + ' (parte 2)',
        start: ranges[1].start, end: ranges[1].end,
        scriptPrompt: '' },
    ] : [item]));
    setCaptionTexts(previous => previous[id]
      ? { ...previous, [secondId]: previous[id] } : previous);
    setExpandedSegmentId(secondId);
    reportTurnAction(id, 'Cortes separados. Revisa las instrucciones y títulos antes de exportar.');
  };

  const excludeOriginalInterpreterTurns = () => {
    if (busy || draftBusy || analyzingSilences) return;
    const candidates = segments.filter(item => item.speakerRole === 'interpreter');
    const excludedIds = new Set(candidates.map(item => item.id));
    if (!excludedIds.size) return;
    const hidden = candidates.filter(turn => !visibleSpeakerTurnIds.has(turn.id)).length;
    const remaining = segments.length - candidates.length;
    if (!window.confirm(
      `¿Excluir ${candidates.length} intervenciones etiquetadas como intérprete original de todo el proyecto?` +
      (hidden ? ` Incluye ${hidden} ocultas por los filtros actuales.` : '') +
      ` Quedarán ${remaining} intervenciones activas.` +
      (remaining === 0 ? ' No quedará ningún corte para publicar.' : '') +
      ' Podrás recuperarlas desde la papelera editorial. La grabación original no se modifica.',
    )) return;
    if (!archiveTurns(candidates)) return;
    // This is an undoable bulk action; no remote export or upload is involved.
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'exclusión',
      segments: [...segments], captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setSegments(previous => previous.filter(item => !excludedIds.has(item.id)));
    setCaptionTexts(previous => Object.fromEntries(
      Object.entries(previous).filter(([id]) => !excludedIds.has(id)),
    ));
    setExpandedSegmentId(previous => previous && excludedIds.has(previous) ? null : previous);
    setTurnActionFeedback(null);
    setError('');
    if (guidedDesk) showGuidedReviewTool('trash');
    else { setTrashOpen(true); setReviewCenterOpen(false); }
    setNotice(`${candidates.length} intervenciones del intérprete original excluidas. Puedes recuperarlas desde la papelera editorial.`);
  };

  const setLanguageForPendingTurns = (language: 'en' | 'es', visibleIds: readonly string[]) => {
    const visible = new Set(visibleIds);
    const pendingIds = new Set(segments.filter(item =>
      visible.has(item.id) && item.language === 'unknown' &&
      item.speakerRole !== 'interpreter' &&
      (!studioEditorialProfile(item.speakerRole) || studioEditorialProfile(item.speakerRole)?.language === language),
    ).map(item => item.id));
    if (!pendingIds.size) return;
    // The choice is intentional and undoable; never infer a clip's language
    // or change labels already reviewed by an administrator.
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'idiomas', segments: [...segments],
      captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setSegments(previous => {
      const indexById = new Map([...previous]
        .sort((a, b) => a.start - b.start)
        .map((item, index) => [item.id, index] as const));
      return previous.map(item => {
        if (!pendingIds.has(item.id)) return item;
        return {
          ...item,
          language,
          title: titleAfterProfileChange(
            item.title, item.speakerRole, item.language,
            indexById.get(item.id) ?? 0, item.speakerRole, language,
          ),
        };
      });
    });
    setTurnActionFeedback(null);
    setError('');
    setNotice(`Idioma ${language.toUpperCase()} asignado a ${pendingIds.size} intervenciones pendientes, sin modificar idiomas ya revisados ni al intérprete original. Puedes deshacerlo; verifica cada audio antes de exportar.`);
  };

  const applyProfileLanguagePattern = (visibleIds: readonly string[]) => {
    const visible = new Set(visibleIds);
    const pending = segments.filter(item => visible.has(item.id) &&
      item.language === 'unknown' && item.speakerRole !== 'interpreter' && studioEditorialProfile(item.speakerRole) !== null);
    if (!pending.length) return;
    const ids = new Set(pending.map(item => item.id));
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'idiomas', segments: [...segments],
      captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setSegments(previous => {
      const order = [...previous].sort((a, b) => a.start - b.start);
      return previous.map(item => {
        const profile = studioEditorialProfile(item.speakerRole);
        if (!ids.has(item.id) || item.language !== 'unknown' || !profile || profile.role === 'interpreter') return item;
        const language = profile.language;
        return {
          ...item, language,
          title: titleAfterProfileChange(item.title, item.speakerRole, item.language,
            order.findIndex(turn => turn.id === item.id), item.speakerRole, language),
        };
      });
    });
    setTurnActionFeedback(null);
    setError('');
    setNotice(`Patrón cliente EN / hispanohablante ES aplicado a ${pending.length} turnos pendientes. Escucha y confirma los idiomas; puedes deshacer esta acción.`);
  };

  const setSpeakerForPendingTurns = (
    role: 'doctor' | 'patient', visibleIds: readonly string[],
  ) => {
    const visible = new Set(visibleIds);
    const language: StudioLanguage = role === 'doctor' ? 'en' : 'es';
    const pendingIds = new Set(segments.filter(item =>
      visible.has(item.id) && item.speakerRole === 'unknown' &&
      (item.language === 'unknown' || item.language === language),
    ).map(item => item.id));
    if (!pendingIds.size) return;
    // An administrator must explicitly choose the generic role. Never infer
    // speaker identity from audio, overwrite reviewed labels, or bulk-classify
    // the original interpreter (whose exclusion requires individual review).
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'hablantes', segments: [...segments],
      captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setSegments(previous => {
      const indexById = new Map([...previous]
        .sort((a, b) => a.start - b.start)
        .map((item, index) => [item.id, index] as const));
      return previous.map(item => {
        if (!pendingIds.has(item.id)) return item;
        return {
          ...item,
          speakerRole: role, language,
          title: titleAfterProfileChange(
            item.title, item.speakerRole, item.language,
            indexById.get(item.id) ?? 0, role, language,
          ),
        };
      });
    });
    setTurnActionFeedback(null);
    setError('');
    setNotice(`Perfil ${role === 'doctor' ? 'Cliente' : 'Hispanohablante'} (${language.toUpperCase()}) asignado a ${pendingIds.size} intervenciones visibles. Se conservaron los idiomas incompatibles ya revisados. Escucha cada audio; puedes deshacer esta asignación.`);
  };

  const applySourceSpeakerProfile = (id: string) => {
    if (busy || draftBusy || analyzingSilences) return;
    const result = propagateSpeakerProfile(segments, id, { visibleIds: visibleSpeakerTurnIds, protectedIds: confirmedIds });
    if (!result.changed) return;
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'hablantes', segments: [...segments],
      captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setSegments(result.turns);
    setTurnActionFeedback(null);
    setError('');
    setNotice(`Perfil aplicado a ${result.changed} intervenciones visibles de la misma etiqueta. Se conservaron las confirmadas y las incompatibles. Escucha las voces; puedes deshacer la asignación.`);
  };

  const addSegment = () => {
    if (segments.length >= editorLimit) {
      setError(`Se alcanzó el límite de ${editorLimit} intervenciones del editor.`);
      return;
    }
    // Insert in the gap at/after the playhead, not only after the last clip.
    const interval = availableStudioInterval(
      duration, player.current?.currentTime ?? 0, segments,
    );
    if (!interval) {
      setError('No hay al menos 0,1 segundos libres desde el cursor. Muévelo a un espacio sin intervenciones.');
      return;
    }
    subtitleImportRevision.current += 1;
    stopPairPreview();
    // Creating a cut manually should be as reversible as adding a VAD batch.
    // Preserve the previous private editor metadata, never the source media.
    rememberEdit({
      kind: 'adición manual',
      segments: [...segments], captions: { ...captionTexts }, expandedId: expandedSegmentId,
    });
    setTurnActionFeedback(null);
    const id = crypto.randomUUID();
    setSegments(prev => [...prev, {
      id, title: segments.some(item => item.start > interval.start)
        ? 'Corte ' + formatTime(interval.start)
        : 'Intervención ' + (prev.length + 1),
      ...interval,
      scriptPrompt: '', responseLimit: 120, speakerRole: 'unknown', language: 'unknown',
    }]);
    setExpandedSegmentId(id);
    setError('');
    setNotice('Intervención creada cerca del cursor sin solaparse con otros turnos. Puedes deshacerla; revisa hablante, idioma y límites.');
  };

  const update = (id: string, patch: Partial<Segment>) => {
    if (segments.some(segment => segment.id === id && segment.ranges) &&
        (patch.start !== undefined || patch.end !== undefined)) {
      reportTurnAction(id, 'Separa los dos cortes antes de modificar sus límites.', true);
      return;
    }
    const current = segments.find(segment => segment.id === id);
    if (!current || Object.entries(patch).every(([key,value]) => current[key as keyof Segment] === value)) return;
    const groupKey = id + ':' + Object.keys(patch).sort().join(',');
    rememberGroupedEdit(groupKey, { kind: 'edición de intervención', segments, captions: captionTexts, expandedId: expandedSegmentId });
    const boundariesChanged = (patch.start !== undefined && patch.start !== current.start) ||
      (patch.end !== undefined && patch.end !== current.end);
    // A bounded audition captures its end at playback start. Never keep that
    // old interval running when the same intervention's limits change.
    if (previewingId?.startsWith('boundary-proposal:') ||
        (boundariesChanged && (previewingId === id || previewingId?.startsWith('boundary-edge:')))) stopPreview();
    stopPairPreview();
    setTurnActionFeedback(null);
    subtitleImportRevision.current += 1;
    setSegments(prev => {
      const order = [...prev].sort((a, b) => a.start - b.start);
      const index = order.findIndex(segment => segment.id === id);
      return prev.map(segment => {
        if (segment.id !== id) return segment;
        const next = { ...segment, ...patch };
        // A changed cut may include other voices; discard the source grouping.
        if ((patch.start !== undefined && patch.start !== segment.start) ||
            (patch.end !== undefined && patch.end !== segment.end)) next.sourceSpeakerGroup = undefined;
        if (index >= 0 && patch.title === undefined &&
            (patch.speakerRole !== undefined || patch.language !== undefined)) {
          next.title = titleAfterProfileChange(
            segment.title, segment.speakerRole, segment.language, index,
            next.speakerRole, next.language,
          );
        }
        return next;
      });
    });
  };

  const saveDraft = useCallback(async (part?: StudioPublicationPart<Segment>) => {
    // Keyboard and button activations can occur before React updates draftBusy.
    // Share the synchronous guard with project opening; an invalidated
    // operation cannot block a new source or release its successor's guard.
    if (!audio || !duration || busy || draftBusy || activeDraftOperation.current === draftOperationRevision.current) return;
    if (!segments.length && (reviewCues.length > 0 || suggestedClips.length > 0)) {
      // An empty JSON cannot restore uncommitted SRT selections or proposed
      // cuts. Do not present such a download as a successful backup.
      setError('Todavía no hay cortes aplicados para guardar. Aplica los turnos SRT o las sugerencias antes de descargar el JSON; conserva también el archivo de subtítulos original.');
      setNotice('');
      return;
    }
    const revision = subtitleImportRevision.current;
    const operation = ++draftOperationRevision.current;
    activeDraftOperation.current = operation;
    // Persist in timeline order even if a new gap was filled after later clips.
    const snapshot = [...(part?.turns ?? segments)].sort((a, b) => a.start - b.start);
    setDraftBusy(true);
    setError('');
    setNotice('');
    try {
      const localOnly = Boolean(part) || usesLocalLongMode(audio, duration) ||
        snapshot.some(segment => segment.ranges !== undefined) || !allowServerZipExport;
      const digest = localOnly ? await fingerprintLocalMedia(audio) : await sha256StudioAudio(audio);
      if (revision !== subtitleImportRevision.current) return;
      const draft = localOnly
        ? createLongMediaDraft(audio.size, digest, snapshot, duration)
        : createStudioDraft(audio.size, digest, snapshot, duration);
      const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
      if (blob.size > MAX_STUDIO_DRAFT_CHARS) {
        throw new Error('El proyecto supera 1 MB. Reduce las instrucciones antes de guardarlo.');
      }
      downloadStudioBlob(blob, part ? `roleplay-studio-parte-${part.number}.json` : localOnly
        ? 'roleplay-studio-proyecto-largo.json' : 'roleplay-studio-proyecto.json');
      setNotice((part
        ? `Parte ${part.number} descargada (${snapshot.length} intervenciones). Genera su ZIP con la grabación original en el exportador local. El proyecto maestro sigue intacto.`
        : snapshot.length > ROLEPLAY_MAX_SCENARIOS
        ? 'Borrador editorial ampliado v3 guardado. Vuelve a abrirlo en Audio Studio; no es compatible con el exportador de paquetes actual hasta reducirlo al límite publicable.'
        : localOnly
        ? 'Plan de cortes local descargado. Próximo paso: abre el JSON y la grabación original en el exportador local actualizado para generar el ZIP, y luego impórtalo en Crear roleplay. El JSON no contiene audio ni transcripción; la huella de la fuente es parcial.'
        : 'Proyecto guardado localmente. Conserva también el MP3 original; el JSON no contiene audio ni transcripción.') +
        (hasUnstoredDraftContext
          ? ' Atención: el JSON no guarda referencias privadas de transcripción, turnos SRT sin aplicar, sugerencias sin confirmar ni la papelera editorial. Conserva los SRT/VTT originales para volver a importarlos.'
          : ''));
    } catch (cause) {
      if (revision === subtitleImportRevision.current) {
        setError(cause instanceof Error ? cause.message : 'No fue posible guardar el proyecto.');
      }
    } finally {
      if (activeDraftOperation.current === operation) activeDraftOperation.current = null;
      if (operation === draftOperationRevision.current) setDraftBusy(false);
    }
  }, [audio, duration, busy, draftBusy, segments, allowServerZipExport,
    reviewCues.length, suggestedClips.length, hasUnstoredDraftContext]);

  // Ctrl+S / Cmd+S saves the existing local JSON draft instead of asking the
  // browser to save the entire webpage. No API, storage or audio upload.
  useEffect(() => {
    if (!audio || duration <= 0 || !hasActiveEditorWork) return;
    const onSaveShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 's' || (!event.ctrlKey && !event.metaKey) ||
          event.altKey || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) void saveDraft();
    };
    window.addEventListener('keydown', onSaveShortcut);
    return () => window.removeEventListener('keydown', onSaveShortcut);
  }, [audio, duration, hasActiveEditorWork, saveDraft]);

  const openDraftFile = async (file: File) => {
    if (!audio || !duration || busy || draftBusy || activeDraftOperation.current === draftOperationRevision.current) return;
    const revision = ++subtitleImportRevision.current;
    const operation = ++draftOperationRevision.current;
    activeDraftOperation.current = operation;
    setDraftBusy(true);
    setError('');
    setNotice('');
    try {
      if (/\.md$/i.test(file.name)) {
        throw new Error('El .md de HappyScribe no es un proyecto JSON de Audio Studio. Importa primero la transcripción como SRT desde HappyScribe, revisa los cortes y usa «Guardar proyecto JSON». Tus intervenciones actuales se conservaron.');
      }
      if (!/\.json$/i.test(file.name) || file.size < 1 || file.size > MAX_STUDIO_DRAFT_CHARS) {
        throw new Error('Selecciona un proyecto JSON de Audio Studio de hasta 1 MB.');
      }
      const json = await file.text();
      if (revision !== subtitleImportRevision.current) return;
      // Read the declared project format, never the editor's export mode.
      // Legacy projects should remain reopenable in today's local-first UI,
      // without silently selecting (or sending audio to) the remote exporter.
      const projectFormat = detectStudioProjectFormat(json);
      const sampledProject = projectFormat === 'sampled-local';
      if (!sampledProject && usesLocalLongMode(audio, duration)) {
        throw new Error('El proyecto antiguo con SHA-256 completo solo admite MP3 de hasta 15 MiB y 2 horas. Abre su grabación MP3 original.');
      }
      const digest = sampledProject ? await fingerprintLocalMedia(audio) : await sha256StudioAudio(audio);
      if (revision !== subtitleImportRevision.current) return;
      const restored = sampledProject
        ? openLongMediaDraft(json, audio.size, digest, duration)
        : openStudioDraft(json, audio.size, digest, duration);
      // Validate the entire project and its source fingerprint before asking
      // to replace the in-memory edits. A valid project can contain zero turns;
      // accepting it would otherwise silently erase the current work.
      // An apparently empty editor can still contain trash or recoverable
      // undo/redo work. Use the same guard as source replacement.
      if (hasReplacementWork(audioReplacementEdits.current)) {
        const accepted = window.confirm(
          'El proyecto JSON es válido, pero abrirlo reemplazará las intervenciones, ' +
          'referencias y sugerencias actuales y puede afectar el historial recuperable. Guarda tu trabajo antes de continuar. ¿Abrir proyecto?',
        );
        if (!accepted) {
          setNotice('Importación cancelada. Se conservaron las intervenciones y el proyecto actual.');
          return;
        }
      }
      if (revision !== subtitleImportRevision.current) return;
      silenceRevision.current += 1;
      silenceAbort.current?.abort();
      silenceAbort.current = null;
      setAnalyzingSilences(false);
      const containsCompound = restored.some(segment => segment.ranges !== undefined);
      // Opening a v2 project must be local-only even after the user separates
      // its cuts. For ordinary v1 projects retain the user's chosen mode.
      if (containsCompound) setAllowServerZipExport(false);
      stopPreview();
      stopPairPreview();
      // Confirmed, source-verified JSON recovery can still be mistaken.
      // Make it a single reversible local edit without embedding audio in undo.
      rememberEdit({
        kind: 'apertura de proyecto',
        segments: [...segments], captions: { ...captionTexts }, expandedId: expandedSegmentId,
        previousSuggestions: {
          silences: [...detectedSilences], clips: [...suggestedClips],
          omittedCount: omittedSuggestions,
        },
        previousReview: {
          cues: [...reviewCues], selected: [...chosenCueIndices],
          page: cuePage, search: cueSearch,
          selectedOnly: showOnlySelectedCues, alertsOnly: showCueReviewAlertsOnly,
          segmentSearch, pendingOnly: showPendingReview,
        },
      });
      if (restored.length > ROLEPLAY_MAX_SCENARIOS) {
        setExpandedEditor(true);
        setFocusMode(true);
      }
      setSegments(restored.map(segment => ({ ...segment, id: crypto.randomUUID() })));
      revealGuidedStage('edit', true);
      setCaptionTexts({});
      setReviewCues([]);
      setChosenCueIndices([]);
      setDetectedSilences([]);
      setSuggestedClips([]);
      setOmittedSuggestions(0);
      // A previous project's filters can otherwise make a valid restored
      // project appear empty or leave the old turn expanded.
      setSegmentSearch('');
      setShowPendingReview(false);
      setExpandedSegmentId(null);
      setTurnActionFeedback(null);
      setNotice(restored.length > ROLEPLAY_MAX_SCENARIOS
        ? `Borrador editorial ampliado v3 restaurado: ${restored.length} intervenciones. La publicación sigue limitada a ${ROLEPLAY_MAX_SCENARIOS}.`
        : containsCompound
        ? `Proyecto v2 restaurado: ${restored.length} intervenciones. El modo local se activó para proteger el audio y conservar las pausas eliminadas. Usa un exportador local actualizado.`
        : sampledProject
          ? `Proyecto vinculado por tamaño, duración y huella parcial, restaurado: ${restored.length} intervenciones. El audio no se ha subido y el modo de exportación no ha cambiado.`
          : `Proyecto verificado con SHA-256 completo y restaurado: ${restored.length} intervenciones. Sin subir audio ni cambiar el modo de exportación; la transcripción no forma parte del borrador.`);
    } catch (cause) {
      if (revision === subtitleImportRevision.current) {
        setError(cause instanceof Error ? cause.message : 'No se pudo abrir el proyecto.');
      }
    } finally {
      if (activeDraftOperation.current === operation) activeDraftOperation.current = null;
      if (operation === draftOperationRevision.current) setDraftBusy(false);
    }
  };

  const insertProtocol = (segment: Segment) => {
    setError('');
    try {
      const result = addStudioProtocol(segment.scriptPrompt, protocolKind, protocolLanguage);
      if (!result.added) {
        setNotice('Este protocolo ya aparece en las instrucciones de la intervención.');
        return;
      }
      update(segment.id, { scriptPrompt: result.text });
      setNotice('Protocolo añadido a las instrucciones. Revísalo antes de asignar el ejercicio a candidatos o intérpretes.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo añadir el protocolo.');
    }
  };

  const enableLocalMp3 = async (prepareReviewed = false) => {
    if (!audio || !localOnly || !localMp3Eligible || wavSource || busy || draftBusy || analyzingSilences || exportAbort.current) return;
    if (prepareReviewed && (!segments.length || reviewCues.length || issueTurns.length ||
        confirmedIds.size !== segments.length || genericPublicationPlan.issue ||
        genericPublicationPlan.parts.length !== 1)) return;
    const source = audio;
    const cuts = segments;
    const editorRevision = subtitleImportRevision.current;
    const operation = ++exportRevision.current;
    const controller = new AbortController();
    exportAbort.current = controller;
    const current = () => operation === exportRevision.current &&
      editorRevision === subtitleImportRevision.current && !controller.signal.aborted;
    setBusy(true);
    setError('');
    setPreparationProgress({stage:'convert', total:cuts.length});
    setNotice('Preparando conversión local MP3 a WAV de 24 kHz. Si se están calculando las ondas, espera a que termine esa decodificación.');
    setAssignmentPackage(null);
    try {
      const wav = await decodeLocalMp3ForAssignment(source, duration, controller.signal);
      if (!current()) return;
      if (!prepareReviewed) {
        setConvertedMp3({ original: source, wav });
        setNotice('Audio local listo. Escucha y revisa los cortes antes de asignar.');
        return;
      }
      // Plan once against the exact reviewed snapshot; publish conversion and
      // plan together so the background WAV planner does not repeat the work.
      setPreparationProgress({stage:'plan', total:cuts.length});
      setNotice('Comprobando el presupuesto de transferencia local.');
      let parts: LocalWavPart<Segment>[];
      try {
        parts = await planLocalWavParts(wav, cuts, controller.signal);
      } catch (cause) {
        if (!current()) return;
        const issue = cause instanceof Error ? cause.message : 'No se pudo calcular el tamaño WAV.';
        setWavPlan({ source: wav, cuts, parts: [], issue });
        setConvertedMp3({ original: source, wav });
        setNotice('');
        setError(issue);
        return;
      }
      if (!current()) return;
      setWavPlan({ source: wav, cuts, parts, issue: null });
      setConvertedMp3({ original: source, wav });
      if (parts.length !== 1) {
        setNotice('Audio local listo. Selecciona y prepara una parte compatible; no se ha generado ningún paquete.');
        return;
      }
      setPreparationProgress({stage:'cuts', total:parts[0].turns.length, done:0});
      const files = await prepareLocalWavAssignment(wav, parts[0].turns, controller.signal,
        (done,total) => { if (current()) { setPreparationProgress(previous => previous ? {...previous,done,total} : null); setNotice(`Preparando audio local: ${done}/${total}.`); } });
      if (!current()) return;
      setAssignmentPackage({ token: crypto.randomUUID(), files, revision: editorRevision, source, cuts });
      setNotice('Cortes WAV listos. El original no se ha enviado al servidor. Guarda el proyecto antes de continuar a asignación.');
    } catch (cause) {
      if (current()) {
        setNotice('');
        setError(cause instanceof Error ? cause.message : 'No se pudo preparar el MP3 local.');
      }
    } finally {
      if (operation === exportRevision.current) {
        exportAbort.current = null;
        setBusy(false);
        setPreparationProgress(null);
      }
    }
  };

  const cancelPreparation = () => {
    const controller = exportAbort.current;
    if (!controller) return;
    exportRevision.current += 1;
    exportAbort.current = null;
    controller.abort();
    setBusy(false);
    setPreparationProgress(null);
    setError('');
    setNotice('Preparación cancelada. Se conserva el proyecto maestro. Si se envió audio al servidor, el procesamiento remoto podría continuar; no se ha creado ninguna sesión.');
  };

  const releaseLocalMp3 = () => {
    if (!convertedMp3 || busy || draftBusy || analyzingSilences || exportAbort.current) return;
    setConvertedMp3(null);
    setWavPlan(null);
    setAssignmentPackage(null);
    setPublicationPartKey('');
    setNotice('Copia WAV temporal liberada. Se conservan la grabación original y todas las intervenciones.');
    setError('');
  };

  const prepareLocalAssignment = async (part?: StudioPublicationPart<Segment>) => {
    if (!audio || !duration || busy || draftBusy || analyzingSilences || exportAbort.current) return;
    const selected = part?.turns ?? segments;
    if (!localWavSource || !currentWavPlan || currentWavPlan.issue || (part ? !currentWavPlan.parts.some(item => item.key === part.key) : currentWavPlan.parts.length !== 1)) return;
    setAssignmentPackage(null);
    setError('');
    setNotice('');
    const operation = ++exportRevision.current;
    const editorRevision = subtitleImportRevision.current;
    const controller = new AbortController();
    exportAbort.current = controller;
    const current = () => operation === exportRevision.current &&
      editorRevision === subtitleImportRevision.current && !controller.signal.aborted;
    setBusy(true);
    try {
      setPreparationProgress({stage:'cuts', total:selected.length, done:0, part:part?.number});
      const files = await prepareLocalWavAssignment(localWavSource, selected, controller.signal,
        (done,total) => { if (current()) { setPreparationProgress(previous => previous ? {...previous,done,total} : null); setNotice(`Preparando audio local: ${done}/${total}.`); } });
      if (!current()) return;
      setAssignmentPackage({ token: crypto.randomUUID(), files, revision: editorRevision, source: audio,
        cuts: segments, partKey: part?.key });
      setNotice('Cortes WAV listos. El original no se ha enviado al servidor. Guarda el proyecto antes de continuar a asignación.');
    } catch (cause) {
      if (current()) setError(cause instanceof Error ? cause.message : 'No se pudo preparar el audio local.');
    } finally {
      if (operation === exportRevision.current) {
        exportAbort.current = null;
        setBusy(false);
        setPreparationProgress(null);
      }
    }
  };

  const exportPackage = async (part?: StudioPublicationPart<Segment>, purpose: 'download' | 'assignment' | 'plan' = 'download') => {
    if (!audio || !duration || !segments.length || busy || draftBusy || exportAbort.current) return;
    setError('');
    setNotice('');
    setTurnActionFeedback(null);
    if (purpose === 'assignment') setAssignmentPackage(null);
    const masterOrder = [...segments].sort((a, b) => a.start - b.start);
    if (part && !publicationPlan.parts.some(candidate => candidate === part)) {
      setError('La parte seleccionada cambió. Vuelve a elegirla antes de preparar el paquete.');
      return;
    }
    const ordered = part ? part.turns : masterOrder;
    const revealInvalidTurn = (segment: Segment, index: number, reason: string, issue?: StudioReviewCode) => {
      // Export is blocked before saving or uploading anything. Surface the
      // exact turn, even if a search or pending-only filter was hiding it.
      setSegmentSearch('');
      setShowPendingReview(false);
      setExpandedSegmentId(segment.id);
      revealGuidedStage('edit');
      setWorkspaceTab('edit');
      setAdvancedTurnId(segment.id);
      setInvalidExportTurn({ id: segment.id, attempt: ++exportFocusAttempt.current, issue });
      setTurnActionFeedback({ id: segment.id, message: reason, error: true });
      setError(`Intervención ${part ? masterOrder.findIndex(item => item.id === segment.id) + 1 : index + 1}: ${reason}`);
    };
    if (ordered.length > ROLEPLAY_MAX_SCENARIOS) {
      setError(`El proyecto tiene ${ordered.length} intervenciones. La exportación admite ${ROLEPLAY_MAX_SCENARIOS} por roleplay. Guarda el proyecto ampliado antes de preparar una selección más pequeña.`);
      return;
    }
    // The original interpreter is never exportable: surface this safety
    // requirement before any other editorial validation, as before.
    const interpreterIndex = ordered.findIndex(item => item.speakerRole === 'interpreter');
    if (interpreterIndex !== -1) {
      revealInvalidTurn(ordered[interpreterIndex], interpreterIndex,
        'elimina el fragmento del intérprete original antes de exportar el roleplay.');
      return;
    }
    let end = 0;
    let total = 0;
    for (const [index, segment] of ordered.entries()) {
      const ranges = validStudioRanges(segment, duration);
      const fields = studioTurnFieldValidity(segment);
      const issue: { code: StudioReviewCode; message: string } | null = !segment.title.trim()
        ? { code: 'title', message: 'añade un título antes de exportar.' }
        : !fields.title
          ? { code: 'title', message: 'reduce el título a 200 caracteres o menos.' }
          : !ranges
            ? { code: 'range', message: 'corrige los límites de corte (máximo 5 minutos de audio seleccionado).' }
            : segment.start < end
              ? { code: 'overlap', message: 'este corte se solapa con la intervención anterior.' }
              : !fields.instructions
                ? { code: 'instructions', message: 'reduce las instrucciones a 5000 caracteres o menos.' }
                : !fields.response
                  ? { code: 'response', message: `ajusta el tiempo de respuesta entre 0 y ${ROLEPLAY_RESPONSE_MAX_DURATION_SEC} segundos.` }
                  : null;
      if (issue) {
        revealInvalidTurn(segment, index, issue.message, issue.code);
        return;
      }
      // An invalid range always produces an issue above, before this point.
      if (!ranges) return;
      end = segment.end;
      total += studioSelectedSeconds(ranges);
      if (total > STUDIO_PACKAGE_AUDIO_SECONDS) {
        revealInvalidTurn(segment, index,
          'la selección acumulada supera 15 minutos. Reduce este corte o alguno de los anteriores antes de exportar.');
        return;
      }
    }
    // Long recordings create only a local JSON draft. Do not allocate a
    // remote ZIP AbortController for this branch: otherwise the early return
    // locks all subsequent downloads until an edit resets exportAbort.
    if (purpose === 'plan' || usesLocalLongMode(audio, duration) ||
        ordered.some(segment => segment.ranges !== undefined) ||
        !allowServerZipExport) {
      if (purpose === 'assignment') {
        setError('La preparación directa requiere una grabación MP3 compatible, cortes simples y autorización del procesamiento en el servidor. Usa el plan local para otros proyectos.');
        return;
      }
      await saveDraft(part);
      return;
    }
    const operation = ++exportRevision.current;
    const editorRevision = subtitleImportRevision.current;
    const controller = new AbortController();
    exportAbort.current = controller;
    const isCurrent = () => operation === exportRevision.current &&
      editorRevision === subtitleImportRevision.current && !controller.signal.aborted;
    setBusy(true);
    setPreparationProgress({stage:'server', total:ordered.length, part:part?.number});
    try {
      const form = new FormData();
      form.append('audio', audio);
      form.append('segments', JSON.stringify(ordered.map((segment, index) => ({
        title: segment.title, start: segment.start, end: segment.end,
        scriptPrompt: segment.scriptPrompt, responseLimit: segment.responseLimit,
        studioTurn: index + 1, ...(segment.language === 'en' || segment.language === 'es' ? { studioLanguage: segment.language } : {}),
      }))));
      const response = await fetch('/api/admin/roleplays/studio/export', {
        method: 'POST', credentials: 'same-origin', body: form, signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (!isCurrent()) return;
        throw new Error(body?.error || 'No se pudo exportar.');
      }
      setPreparationProgress({stage:'receive', total:ordered.length, part:part?.number});
      const blob = await response.blob();
      if (!isCurrent()) return;
      if (purpose === 'assignment') {
        if (blob.size < 22 || blob.size > STUDIO_HANDOFF_MAX_BYTES) throw new Error('El paquete supera el límite de importación temporal. Usa la exportación habitual.');
        const file = new File([blob], 'roleplay-studio.zip', { type: 'application/zip' });
        setAssignmentPackage({ token: crypto.randomUUID(), file, revision: editorRevision, source: audio, cuts: segments, partKey: part?.key });
        setNotice('Paquete listo para asignar. Continúa al formulario de creación; no se ha publicado ninguna sesión.');
        return;
      }
      downloadStudioBlob(blob, part ? `roleplay-studio-parte-${part.number}.zip` : 'roleplay-studio.zip');
      setNotice('Paquete generado. Ve a Crear roleplay, importa directamente este ZIP y elige el candidato o intérprete destinatario.');
    } catch (cause) {
      if (isCurrent()) {
        setError(cause instanceof Error ? cause.message : 'Error al preparar el paquete.');
      }
    } finally {
      if (operation === exportRevision.current) {
        exportAbort.current = null;
        setBusy(false);
        setPreparationProgress(null);
      }
    }
  };

  const cancelHappyScribeCatalog = (message: string) => {
    const controller = happyScribeListAbort.current;
    if (!controller) return;
    happyScribeListAbort.current = null;
    if (happyScribeListTimer.current !== null) clearTimeout(happyScribeListTimer.current);
    happyScribeListTimer.current = null;
    controller.abort();
    setHappyScribeLoading(false);
    setNotice(message);
  };

  const loadHappyScribeItems = async (page = 0, refreshId?: string) => {
    // Page 0 is a manual refresh. Other pages load only on explicit request.
    // The ref closes the rapid-click race before React rerenders disabled buttons.
    if (happyScribeListAbort.current || happyScribeTranscriptAbort.current || happyScribeMediaAbort.current || pendingCombinedImport.current) return;
    if (refreshId ? happyScribeOrigins.current.get(refreshId) !== page :
      (page !== 0 && (!happyScribeHasMore || page !== happyScribePage + 1 || page > 1000))) return;
    const controller = new AbortController();
    happyScribeListAbort.current = controller;
    happyScribeListTimer.current = setTimeout(() => {
      if (happyScribeListAbort.current === controller) {
        cancelHappyScribeCatalog('La consulta de HappyScribe tardó demasiado. Se conserva la biblioteca anterior; puedes reintentar.');
      }
    }, 30000);
    setHappyScribeLoading(true);
    setNotice('');
    setError('');
    setHappyScribeConfigUnavailable(false);
    try {
      const response = await fetch(`/api/admin/happyscribe/transcriptions?page=${page}`, {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted || happyScribeListAbort.current !== controller) return;
      if (!response.ok || !body?.success || !Array.isArray(body.data)) {
        // Provider rate limits also return 503. Only an explicit server-side
        // configuration code should display the recovery instructions.
        if (response.status === 503 && body?.code === 'HAPPYSCRIBE_CONFIGURATION_UNAVAILABLE') {
          setHappyScribeConfigUnavailable(true);
          // A disabled/unreadable provider configuration invalidates the
          // prior catalog selection and import proofs in this browser view.
          happyScribeOrigins.current.clear();
          setHappyScribeFilterEpoch(previous => previous + 1);
          setHappyScribeItems([]);
          setHappyScribeSelectedId('');
          setHappyScribeHasMore(false);
          setHappyScribeMediaEnabled(false);
        }
        throw new Error(typeof body?.error === 'string' ? body.error : 'No fue posible consultar HappyScribe.');
      }
      const items = body.data as typeof happyScribeItems;
      setHappyScribeMediaEnabled(body.mediaImportEnabled === true);
      if (refreshId) {
        const refreshed = items.find(item => item.id === refreshId);
        if (!refreshed) {
          // The provider's catalog order may have changed. Never substitute
          // a different item or leave an old authorization ready for import.
          happyScribeOrigins.current.delete(refreshId);
          setHappyScribeItems(current => current.filter(item => item.id !== refreshId));
          setHappyScribeSelectedId(current => current === refreshId ? '' : current);
          setError('La selección ya no aparece en su página original. Actualiza la biblioteca y localízala nuevamente.');
          return;
        }
        setHappyScribeItems(current => current.map(item => item.id === refreshId ? refreshed : item));
        if (!happyScribeReady(refreshed)) setHappyScribeSelectedId(current => current === refreshId ? '' : current);
        setNotice('Selección de HappyScribe renovada. No se ha descargado ningún archivo.');
        return;
      }
      if (page === 0) {
        happyScribeOrigins.current.clear();
        setHappyScribeFilterEpoch(previous => previous + 1);
        for (const item of items) happyScribeOrigins.current.set(item.id, page);
        setHappyScribeItems(items);
        setHappyScribeSelectedId(current =>
          items.some(item => item.id === current) ? current : items.find(item =>
            ['automatic_done', 'done'].includes(item.state))?.id ?? '',
        );
      } else {
        // Provider pages may overlap. Keep the first occurrence and selection.
        for (const item of items) if (!happyScribeOrigins.current.has(item.id)) happyScribeOrigins.current.set(item.id, page);
        setHappyScribeItems(current => {
          const seen = new Set(current.map(item => item.id));
          const newItems = items.filter(item => {
            if (seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
          });
          return [...current, ...newItems];
        });
        setHappyScribeSelectedId(current => current || (items.find(item =>
          ['automatic_done', 'done'].includes(item.state))?.id ?? ''));
      }
      setHappyScribePage(page);
      setHappyScribeHasMore(body.hasMore === true && page < 1000);
      setNotice(`HappyScribe: página ${page + 1} consultada. No se ha descargado ningún archivo.`);
    } catch (cause) {
      if (!controller.signal.aborted && happyScribeListAbort.current === controller) {
        setError(cause instanceof Error ? cause.message : 'No fue posible consultar HappyScribe.');
      }
    } finally {
      if (happyScribeListAbort.current === controller) {
        happyScribeListAbort.current = null;
        if (happyScribeListTimer.current !== null) clearTimeout(happyScribeListTimer.current);
        happyScribeListTimer.current = null;
        setHappyScribeLoading(false);
      }
    }
  };

  const importHappyScribeTranscript = async () => {
    if (!audio || !duration) {
      setError('Carga primero en Audio Studio el audio original correspondiente a esta transcripción.');
      return;
    }
    // State-based disabled controls render later. The ref closes the window
    // between a first click and that render, avoiding duplicate provider exports.
    if (!happyScribeSelectedId || happyScribeImporting || happyScribeListAbort.current || happyScribeTranscriptAbort.current || happyScribeMediaAbort.current || pendingCombinedImport.current) return;
    const item = happyScribeItems.find(entry => entry.id === happyScribeSelectedId);
    if (!item || !['automatic_done', 'done'].includes(item.state)) {
      setError('Selecciona una transcripción completada en HappyScribe.');
      return;
    }
    const expiry = happyScribeProofExpiry(item.importProof);
    if (expiry !== null && expiry <= Date.now()) { setError('La autorización de esta transcripción caducó. Pulsa «Renovar selección» antes de importar.'); return; }
    // Ask before a remote SRT export consumes provider bandwidth. Cancelled
    // edits remain untouched and no POST is sent to the frontend VPS.
    if (!confirmPendingSrtReviewReplacement(item.durationSeconds, true)) return;
    // Discard provider exports that finish after an audio replacement or edit.
    const approvedEdits = audioReplacementEdits.current;
    const sourceAtRequest = audio;
    const revisionAtRequest = subtitleImportRevision.current;
    const controller = new AbortController();
    happyScribeTranscriptAbort.current = controller;
    setHappyScribeImporting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/happyscribe/transcriptions', {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, proof: item.importProof }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success || typeof body.data?.content !== 'string') {
        throw new Error(typeof body?.error === 'string' ? body.error : 'No fue posible importar el SRT.');
      }
      if (controller.signal.aborted || activeAudioFile.current !== sourceAtRequest) return;
      if (revisionAtRequest !== subtitleImportRevision.current) {
        // A filter, cue selection or other local edit supersedes this export.
        // Explain the discarded response without overwriting the newer work.
        setNotice('La transcripción remota no se aplicó porque la edición cambió durante la descarga.');
        return;
      }
      if (!sameEditorEdits(approvedEdits)) {
        setNotice('No se aplicó la transcripción remota: la edición cambió durante la descarga.');
        return;
      }
      const file = new File([body.data.content], happyScribeImportFilename(item.name, 'srt'), {
        type: 'application/x-subrip',
      });
      await importSubtitles(file, { revision: revisionAtRequest, edits: approvedEdits });
    } catch (cause) {
      if (!controller.signal.aborted && revisionAtRequest === subtitleImportRevision.current &&
          activeAudioFile.current === sourceAtRequest) {
        setError(cause instanceof Error ? cause.message : 'No fue posible importar desde HappyScribe.');
      }
    } finally {
      if (happyScribeTranscriptAbort.current === controller) {
        happyScribeTranscriptAbort.current = null;
        setHappyScribeImporting(false);
      }
    }
  };

  const importHappyScribeAudio = async (includeTranscript = false) => {
    // Prevent a second potentially expensive MP3 export before React rerenders.
    if (!happyScribeSelectedId || happyScribeMediaImporting || happyScribeListAbort.current || happyScribeMediaAbort.current || happyScribeTranscriptAbort.current || pendingCombinedImport.current) return;
    if (includeTranscript && happyScribeAudioSource.current?.id === happyScribeSelectedId &&
        happyScribeAudioSource.current.file === activeAudioFile.current) {
      if (audio === activeAudioFile.current && duration > 0) await importHappyScribeTranscript();
      else setNotice('La grabación ya está cargada. Espera su duración para importar únicamente la transcripción.');
      return;
    }
    const item = happyScribeItems.find(entry => entry.id === happyScribeSelectedId);
    if (!item || item.state !== 'automatic_done') {
      setError('El audio original solo está disponible para transcripciones completadas con el estado automatic_done.');
      return;
    }
    const expiry = happyScribeProofExpiry(item.importProof);
    if (expiry !== null && expiry <= Date.now()) { setError('La autorización de esta transcripción caducó. Pulsa «Renovar selección» antes de importar.'); return; }
    const previousAudio = activeAudioFile.current;
    const revisionAtRequest = subtitleImportRevision.current;
    // Ask BEFORE transferring up to 250 MiB, not after the bandwidth is spent.
    // The approval is valid only while the editor snapshot remains unchanged.
    const preflight = { source: previousAudio, edits: audioReplacementEdits.current };
    if (previousAudio && hasReplacementWork(preflight.edits) &&
        !window.confirm(replacementPrompt)) return;
    const controller = new AbortController();
    happyScribeMediaAbort.current = controller;
    setHappyScribeMediaImporting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/happyscribe/media', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, proof: item.importProof }),
      });
      // Abort can race with a response already resolved by fetch. Never consume
      // or import a media response after cancellation, even if it arrives late.
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.error === 'string'
          ? body.error : 'No fue posible importar el audio original.');
      }
      const blob = await response.blob();
      if (controller.signal.aborted ||
          revisionAtRequest !== subtitleImportRevision.current ||
          activeAudioFile.current !== previousAudio) return;
      if (!blob.size || blob.size > 250 * 1024 * 1024) {
        throw new Error('El audio está vacío o supera el límite de importación directa de 250 MiB.');
      }
      const filename = happyScribeImportFilename(item.name, 'mp3');
      const file = new File([blob], filename, { type: 'audio/mpeg' });
      chooseAudio(file, preflight);
      if (activeAudioFile.current !== file) return;
      happyScribeAudioSource.current = { file, id: item.id };
      if (includeTranscript) {
        const pending = { source: file, id: item.id, proof: item.importProof, revision: subtitleImportRevision.current };
        pendingCombinedImport.current = pending;
        setWaitingCombinedMetadata(true);
        combinedImportTimer.current = setTimeout(() => {
          if (pendingCombinedImport.current !== pending) return;
          clearCombinedImport();
          setNotice('El audio se conserva. No se pudo confirmar su duración a tiempo; importa la transcripción manualmente cuando esté lista.');
        }, 60000);
        setNotice('Audio original importado desde HappyScribe. Preparando subtítulos al confirmar la duración…');
      } else {
        setNotice('Audio original importado desde HappyScribe. Espera a que Audio Studio calcule su duración y después importa la transcripción para revisar y asignar los hablantes.');
      }
    } catch (cause) {
      if (!controller.signal.aborted &&
          revisionAtRequest === subtitleImportRevision.current &&
          activeAudioFile.current === previousAudio) {
        setError(cause instanceof Error ? cause.message : 'No fue posible importar el audio desde HappyScribe.');
      }
    } finally {
      if (happyScribeMediaAbort.current === controller) {
        happyScribeMediaAbort.current = null;
        setHappyScribeMediaImporting(false);
      }
    }
  };

  // Consume once after metadata is committed; never export SRT against another
  // source, a renewed selection, or changes made since the accepted download.
  const continueCombinedImport = useRef(() => {});
  continueCombinedImport.current = () => {
    const pending = pendingCombinedImport.current;
    if (!pending || !audio || !(duration > 0)) return;
    clearCombinedImport();
    if (pending.source !== audio || pending.source !== activeAudioFile.current ||
        pending.id !== happyScribeSelectedId || pending.proof !== happyScribeSelection?.importProof ||
        pending.revision !== subtitleImportRevision.current || hasReplacementWork(audioReplacementEdits.current)) {
      setNotice('Se conservó la grabación. La importación conjunta se detuvo porque cambió la selección o la edición.');
      return;
    }
    void importHappyScribeTranscript();
  };
  useEffect(() => { continueCombinedImport.current(); }, [audio, duration, waitingCombinedMetadata]);

  const productionMode = localOnly ? 'wav' : 'mp3';
  const activeProductionKeys = productionKeys && productionKeys.source === audio && productionKeys.cuts === segments &&
    productionKeys.mode === productionMode ? productionKeys.keys : null;
  useEffect(() => {
    if (!audio || !segments.length || (localOnly && (!currentWavPlan || currentWavPlan.issue))) {
      setProductionKeys(null);
      return;
    }
    let cancelled = false;
    const source = audio;
    const parts = localOnly ? currentWavPlan!.parts : publicationPlan.issue ? [] : publicationPlan.parts;
    void Promise.all(parts.map(async part => [part.key, await studioProductionKey(source, part.turns, productionMode)] as const))
      .then(entries => { if (!cancelled) setProductionKeys({ source, cuts: segments, mode: productionMode, keys: new Map(entries) }); })
      .catch(() => { if (!cancelled) setProductionKeys(null); });
    return () => { cancelled = true; };
  }, [audio, segments, localOnly, currentWavPlan, publicationPlan, productionMode]);
  const readyAssignment = assignmentPackage && assignmentPackage.source === audio &&
    assignmentPackage.cuts === segments && assignmentPackage.revision === subtitleImportRevision.current &&
    (!assignmentPackage.partKey || assignmentPackage.partKey === publicationPartKey) &&
    (assignmentPackage.files ? localOnly : !localOnly)
    ? assignmentPackage : null;
  useEffect(() => {
    if (assignmentPackage && !readyAssignment) setAssignmentPackage(null);
  }, [assignmentPackage, readyAssignment]);
  // Keep the explanation separate from transient editor notices. A lost
  // package never becomes reusable, even if the original cuts are restored.
  const previousReadyPackageSource = useRef<File | null>(null);
  const [invalidatedPackageSource, setInvalidatedPackageSource] = useState<File | null>(null);
  useEffect(() => {
    const previous = previousReadyPackageSource.current;
    previousReadyPackageSource.current = readyAssignment?.source ?? null;
    if (readyAssignment) setInvalidatedPackageSource(null);
    else if (previous && previous === audio) setInvalidatedPackageSource(audio);
    else setInvalidatedPackageSource(current => current === audio ? current : null);
  }, [audio, readyAssignment]);
  const videoSource = audio !== null && mediaKind(audio) === 'video';
  // Identify source conflicts even when the proposed selection avoids them.
  const overlappingSourceCues = useMemo(
    () => new Set(overlappingSelectedTimedCueIndices(reviewCues, reviewCues.map((_, index) => index))),
    [reviewCues],
  );
  const overlappingSelectedCues = useMemo(
    () => overlappingSelectedTimedCueIndices(reviewCues, chosenCueIndices),
    [reviewCues, chosenCueIndices],
  );
  // Retain the unfiltered SRT/VTT index for selections across pages.
  const filteredCueEntries = useMemo(() => {
    const query = cueSearch.trim().toLocaleLowerCase();
    const selectedIndices = new Set(chosenCueIndices);
    return reviewCues.flatMap((cue, index) => {
      if (showOnlySelectedCues && !selectedIndices.has(index)) return [];
      if (showCueReviewAlertsOnly && (!selectedIndices.has(index) ||
          (!cueRequiresEditorialReview(cue) && !overlappingSelectedCues.includes(index)))) return [];
      if (!matchesTimedCueSearch(cue, index, query)) return [];
      return [{ cue, index }];
    });
  }, [reviewCues, cueSearch, showOnlySelectedCues, showCueReviewAlertsOnly, chosenCueIndices, overlappingSelectedCues]);
  // Validate the chosen editorial scope locally; publication has its own cap.
  const cueSelectionStatus = useMemo(() => {
    if (!chosenCueIndices.length) {
      return { seconds: 0, issue: 'Selecciona al menos una intervención.' };
    }
    try {
      const selected = selectTimedCues(reviewCues, chosenCueIndices, selectionPurpose);
      const seconds = selected.reduce((total, cue) => total + cue.end - cue.start, 0);
      return { seconds, issue: null };
    } catch (cause) {
      return { seconds: 0, issue: cause instanceof Error
        ? cause.message : 'Revisa los tiempos y solapamientos de los turnos seleccionados.' };
    }
  }, [reviewCues, chosenCueIndices, selectionPurpose]);
  const acousticPendingIndices = useMemo(()=>pendingAcousticSelection(reviewCues,chosenCueIndices,excludeInterpreter),[reviewCues,chosenCueIndices,excludeInterpreter]);
  const acousticPendingCount = reviewCues.filter(cue=>Boolean(cue.acousticReview)).length;
  const cueReviewSummary = useMemo(
    () => summarizeTimedCueReview(reviewCues, chosenCueIndices, duration),
    [reviewCues, chosenCueIndices, duration],
  );
  const selectedCueReviewAlerts = useMemo(
    () => [...new Set(chosenCueIndices)].filter(
      index => reviewCues[index] &&
        (cueRequiresEditorialReview(reviewCues[index]) || overlappingSelectedCues.includes(index)),
    ).length,
    [chosenCueIndices, reviewCues, overlappingSelectedCues],
  );
  const pageCount = Math.max(1, Math.ceil(filteredCueEntries.length / CUES_PER_PAGE));
  const currentCuePage = Math.min(cuePage, pageCount - 1);
  // Persist the displayed page when selection changes shrink the filtered list.
  // Otherwise adding compatible turns later can resurrect an obsolete page.
  useEffect(() => {
    if (cuePage !== currentCuePage) setCuePage(currentCuePage);
  }, [cuePage, currentCuePage]);
  const visibleCues = filteredCueEntries.slice(
    currentCuePage * CUES_PER_PAGE, (currentCuePage + 1) * CUES_PER_PAGE);
  const visibleCueIndices = new Set(visibleCues.map(entry => entry.index));
  const selectedOnCuePage = chosenCueIndices.filter(index => visibleCueIndices.has(index)).length;
  const alertPosition = showCueReviewAlertsOnly && cueAlertFocus && visibleCueIndices.has(cueAlertFocus.index)
    ? filteredCueEntries.findIndex(entry => entry.index === cueAlertFocus.index) : -1;
  // A removed or resolved alert must not become active again merely because
  // a later selection change makes its row visible. Keep valid focus intact.
  useEffect(() => {
    if (cueAlertFocus && alertPosition < 0) setCueAlertFocus(null);
  }, [cueAlertFocus, alertPosition]);
  const navigateCueAlert = (position: number) => {
    if (!showCueReviewAlertsOnly || position < 0 || position >= filteredCueEntries.length) return;
    setCuePage(Math.floor(position / CUES_PER_PAGE));
    setGuidedCueIndex(filteredCueEntries[position].index);
    setCueAlertFocus({ index: filteredCueEntries[position].index });
  };
  const removeFocusedCueAlert = () => {
    if (alertPosition < 0) return;
    const removedIndex = filteredCueEntries[alertPosition].index;
    const nextSelection = chosenCueIndices.filter(index => index !== removedIndex);
    const nextOverlaps = new Set(overlappingSelectedTimedCueIndices(reviewCues, nextSelection));
    // Removing a turn can also resolve another turn's overlap-only alert.
    // Recompute that condition before selecting the next visible target.
    const remaining = filteredCueEntries.filter(({ cue, index }) =>
      index !== removedIndex && (cueRequiresEditorialReview(cue) || nextOverlaps.has(index)));
    const nextPosition = remaining.findIndex(entry => entry.index > removedIndex);
    const targetPosition = nextPosition >= 0 ? nextPosition : remaining.length - 1;
    subtitleImportRevision.current += 1;
    setChosenCueIndices(nextSelection);
    setError('');
    setNotice(`Turno ${removedIndex + 1} retirado de la selección SRT. Los cortes aplicados no se han modificado.`);
    setCuePage(targetPosition >= 0 ? Math.floor(targetPosition / CUES_PER_PAGE) : 0);
    setGuidedCueIndex(targetPosition >= 0 ? remaining[targetPosition].index : null);
    setCueAlertFocus(targetPosition >= 0 ? { index: remaining[targetPosition].index } : null);
    // The navigation controls disappear when no visible alerts remain. Move
    // focus to a control that stays available without changing the filters.
    if (targetPosition < 0) resetCueFiltersButton.current?.focus();
  };
  // Focus only after an explicit navigation request, not during playback or
  // automatic filtering. The row is available after the page state commits.
  useEffect(() => {
    if (!cueAlertFocus) return;
    const row = document.getElementById(`studio-srt-cue-${cueAlertFocus.index}`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [cueAlertFocus]);
  const activeSubtitleIndex = previewingId?.startsWith('subtitle-')
    ? Number(previewingId.slice('subtitle-'.length)) : -1;
  const activeSubtitleCue = reviewCues[activeSubtitleIndex];
  // A new transcript must not inherit the preview identity of the old one.
  const previousSubtitleReview = useRef(reviewCues);
  useEffect(() => {
    const replaced = previousSubtitleReview.current !== reviewCues;
    previousSubtitleReview.current = reviewCues;
    if (replaced) {
      setCueAlertFocus(null);
      if (previewingId?.startsWith('subtitle-')) stopPreview();
    }
  }, [reviewCues, previewingId, stopPreview]);

  const coverage = useMemo(
    () => summarizeStudioCoverage(duration,
      segments.flatMap(segment => validStudioRanges(segment, duration) ?? [])),
    [duration, segments],
  );
  const largestGaps = useMemo(() => coverage.gaps
    .filter(gap => gap.duration >= 5)
    .sort((a, b) => b.duration - a.duration)
    .slice(0, 8), [coverage]);

  // Only the selected row expands when reviewing a longer recording.
  const compactRows = !focusMode && (compactPreference ?? (sourceRequiresLocal || segments.length >= 6));
  const query = segmentSearch.trim().toLocaleLowerCase();
  const selectedSourceGroup = query.startsWith('grupo: ') ? sourceSpeakerGroup(query.slice(7)) : undefined;
  const sourceGroups = useMemo(() => summarizeSourceSpeakerGroups(segments), [segments]);
  // Editorial counts are independent of the playback cursor.
  const { pendingReviewCount, reviewedCount, unidentifiedSpeakerCount,
    unreviewedLanguageCount, originalInterpreterCount } = useMemo(() => {
    let pendingReviewCount = 0;
    let unidentifiedSpeakerCount = 0;
    let unreviewedLanguageCount = 0;
    let originalInterpreterCount = 0;
    for (const segment of segments) {
      if (needsReview(segment)) pendingReviewCount++;
      if (segment.speakerRole === 'unknown') unidentifiedSpeakerCount++;
      if (segment.speakerRole !== 'interpreter' && (segment.language === 'unknown' || hasStudioProfileLanguageMismatch(segment.speakerRole, segment.language))) unreviewedLanguageCount++;
      if (segment.speakerRole === 'interpreter') originalInterpreterCount++;
    }
    return { pendingReviewCount, reviewedCount: segments.length - pendingReviewCount,
      unidentifiedSpeakerCount, unreviewedLanguageCount, originalInterpreterCount };
  }, [segments]);
  const orderedSegments = useMemo(() => [...segments].sort((a, b) => a.start - b.start), [segments]);
  const reviewInspection = useMemo(() => inspectStudioReview(segments, duration), [segments, duration]);
  const confirmedIds = useMemo(() => new Set(reviewInspection.filter(({ turn, findings }) =>
    confirmedTurns.get(turn.id) === turn && findings.length === 0,
  ).map(({ turn }) => turn.id)), [reviewInspection, confirmedTurns]);
  const issueTurns = useMemo(() => reviewInspection.filter(item => item.findings.length > 0), [reviewInspection]);
  const readyUnconfirmed = useMemo(() => reviewInspection.filter(item =>
    !confirmedIds.has(item.turn.id) && item.findings.length === 0), [reviewInspection, confirmedIds]);
  const reviewEntries = useMemo(() => reviewCategory === 'unconfirmed'
    ? readyUnconfirmed
    : issueTurns.filter(item => reviewCategory === 'all' || item.findings.some(finding => finding.code === reviewCategory)),
  [reviewCategory, readyUnconfirmed, issueTurns]);
  const readyUnconfirmedCount = readyUnconfirmed.length;
  const reviewActionLabels: Record<StudioReviewCode, string> = {
    interpreter: 'Revisar intérprete', speaker: 'Elegir perfil', language: 'Revisar idioma',
    title: 'Editar título', range: 'Ajustar límites', overlap: 'Revisar solapamiento',
    instructions: 'Editar instrucciones', response: 'Ajustar respuesta',
  };
  const reviewCategories: Array<{ code: StudioReviewCode; label: string }> = [
    { code: 'interpreter', label: 'Intérprete original' },
    { code: 'speaker', label: 'Hablante pendiente' },
    { code: 'language', label: 'Idioma por revisar' },
    { code: 'range', label: 'Límites de audio' },
    { code: 'overlap', label: 'Solapamientos' },
    { code: 'title', label: 'Títulos' },
    { code: 'instructions', label: 'Instrucciones' },
    { code: 'response', label: 'Tiempo de respuesta' },
  ];
  // Media time updates do not change the editorial list or pair eligibility.
  const visibleSegments = useMemo(() => orderedSegments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => (!showPendingReview || (focusMode ? !confirmedIds.has(segment.id) : needsReview(segment))) &&
      (selectedSourceGroup ? segment.sourceSpeakerGroup === selectedSourceGroup : (!query || [segment.title, segment.scriptPrompt, captionTexts[segment.id] || '',
        segment.speakerRole, segment.language, studioProfileSearchText(segment.speakerRole)]
        .some(value => value.toLocaleLowerCase().includes(query))))),
    [orderedSegments, showPendingReview, focusMode, confirmedIds, query, selectedSourceGroup, captionTexts]);
  const visibleSpeakerTurnIds = useMemo(() => new Set(visibleSegments.map(({ segment }) => segment.id)), [visibleSegments]);
  const previewablePairIds = useMemo(() => {
    const visibleIds = new Set(visibleSegments.map(({ segment }) => segment.id));
    return new Set(visibleSegments.filter(({ segment, index }) => {
      const next = orderedSegments[index + 1];
      return next && visibleIds.has(next.id) && planGaplessPair(segment, next, duration);
    }).map(({ segment }) => segment.id));
  }, [visibleSegments, orderedSegments, duration]);

  // Keep a single editor in the same place. The full filtered collection is
  // still used for bulk actions, validation and gapless preview eligibility.
  const focusIndex = Math.max(0, visibleSegments.findIndex(({ segment }) =>
    segment.id === expandedSegmentId));
  const focusedTurn = visibleSegments[focusIndex];
  const renderedSegments = focusMode ? (focusedTurn ? [focusedTurn] : []) : visibleSegments;
  const focusedTurnId = focusedTurn?.segment.id;
  const focusedConflicts = useMemo(() => {
    const active = focusedTurn?.segment;
    if (!focusMode || !active) return [];
    return orderedSegments.flatMap((turn, index) => studioTurnsOverlap(active, turn)
      ? [{ turn, number: index + 1, seconds: Math.min(active.end, turn.end) - Math.max(active.start, turn.start) }]
      : []);
  }, [focusMode, focusedTurn?.segment, orderedSegments]);
  const firstConflict = focusedConflicts[0];
  const sourceProfilePreview = useMemo(() => focusedTurnId
    ? inspectSpeakerProfilePropagation(segments, focusedTurnId, { visibleIds: visibleSpeakerTurnIds, protectedIds: confirmedIds }) : null,
    [segments, focusedTurnId, visibleSpeakerTurnIds, confirmedIds]);
  const selectFocusedTurn = (id: string, issue?: StudioReviewCode) => {
    // Selecting another turn is not a request to keep listening to the old one.
    if (id !== focusedTurnId || previewingId?.startsWith('boundary-proposal:') || previewingId?.startsWith('boundary-edge:')) {
      stopPreview();
      stopPairPreview();
    }
    setAdvancedTurnId(null);
    setExpandedSegmentId(id);
    setReviewFocusRequest({ id, attempt: ++reviewFocusAttempt.current, issue });
  };

  const focusedReviewIssue = reviewInspection.find(item => item.turn.id === focusedTurn?.segment.id)?.findings[0]?.message ?? null;
  const openReviewEntry = (id: string, issue?: StudioReviewCode) => {
    const entry = reviewInspection.find(item => item.turn.id === id);
    if (!entry) return;
    revealGuidedStage('edit');
    setSegmentSearch('');
    setShowPendingReview(false);
    setFocusMode(true);
    setWorkspaceTab('edit');
    setTrashOpen(false);
    setReviewCenterOpen(false);
    if (activeGuideStage !== null && !workspaceActive) {
      setTimelineOpen(false);
      setFocusBatchToolsOpen(false);
    }
    selectFocusedTurn(id, issue);
    if (entry.findings.some(finding => (!issue || finding.code === issue) && ['range', 'overlap', 'title', 'instructions', 'response'].includes(finding.code))) {
      setAdvancedTurnId(id);
    }
  };
  const boundaryProposal = useMemo(() => {
    const active = segments.find(turn => turn.id === focusedTurn?.segment.id);
    return active ? proposeStudioBoundaries(active, segments, duration, serverConsent ? detectedSilences : []) : null;
  }, [segments, focusedTurn?.segment.id, duration, serverConsent, detectedSilences]);
  // Include the exact interval in the preview identity so editing a boundary
  // cannot leave an obsolete audition running under the same turn ID.
  const proposalPreviewId = focusedTurn && boundaryProposal
    ? ['boundary-proposal', focusedTurn.segment.id, focusedTurn.segment.start,
      focusedTurn.segment.end, boundaryProposal.start, boundaryProposal.end].join(':')
    : '';
  const isCurrentProposalPreview = Boolean(proposalPreviewId && previewingId &&
    [proposalPreviewId, proposalPreviewId + ':trim-start', proposalPreviewId + ':trim-end'].includes(previewingId));
  const isCurrentEdgePreview = Boolean(focusedTurn && previewingId &&
    (['start', 'end'] as const).some(edge => studioEdgePreview(focusedTurn.segment, duration, edge)?.id === previewingId));
  const canUseBoundaryProposal = Boolean(focusedTurn && boundaryProposal && !busy && !draftBusy && !analyzingSilences);
  // Search, pending filters and edits can change the visible focus without a
  // navigation click. Stop stale bounded playback, including compound audio.
  const previousReviewFocus = useRef<{ mode: boolean; id: string | undefined }>({ mode: false, id: undefined });
  useEffect(() => {
    const previous = previousReviewFocus.current;
    previousReviewFocus.current = { mode: focusMode, id: focusedTurnId };
    if (!focusMode || (previous.mode && previous.id === focusedTurnId)) return;
    if (previewingId && previewingId !== focusedTurnId && !isCurrentProposalPreview && !isCurrentEdgePreview) stopPreview();
    if (pairPreviewId && pairPreviewId !== focusedTurnId) stopPairPreview();
  }, [focusMode, focusedTurnId, previewingId, pairPreviewId, isCurrentProposalPreview, isCurrentEdgePreview, stopPreview, stopPairPreview]);
  useEffect(() => {
    if (!previewingId?.startsWith('boundary-proposal:')) return;
    if (focusMode && (!immersiveMode || workspaceTab === 'edit') &&
        isCurrentProposalPreview && boundaryProposal) return;
    stopPreview();
  }, [previewingId, focusMode, immersiveMode, workspaceTab, isCurrentProposalPreview, boundaryProposal]);
  useEffect(() => {
    if (!previewingId?.startsWith('boundary-edge:')) return;
    if (focusMode && (!immersiveMode || workspaceTab === 'edit') && isCurrentEdgePreview) return;
    stopPreview();
  }, [previewingId, focusMode, immersiveMode, workspaceTab, isCurrentEdgePreview, stopPreview]);
  const applyBoundaryProposal = () => {
    if (!focusedTurn || !boundaryProposal || !canUseBoundaryProposal) return;
    const current = focusedTurn.segment;
    // Recompute against the latest edit; no application of stale suggestions.
    const proposal = proposeStudioBoundaries(current, segments, duration, serverConsent ? detectedSilences : []);
    if (!proposal || proposal.start !== boundaryProposal.start || proposal.end !== boundaryProposal.end) return;
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'ajuste de tiempos', segments: [...segments],
      captions: { ...captionTexts }, expandedId: current.id,
    });
    setSegments(previous => previous.map(turn => turn.id === current.id
      ? { ...turn, start: proposal.start, end: proposal.end, sourceSpeakerGroup: undefined } : turn));
    setTurnActionFeedback(null);
    setError('');
    setNotice('Tiempos ajustados. Escucha el corte completo y confirma de nuevo; puedes deshacer el ajuste.');
  };
  const canConfirmFocused = Boolean(focusedTurn && !focusedReviewIssue && !busy && !draftBusy && !analyzingSilences);
  const confirmAndAdvance = () => {
    if (!focusedTurn || !canConfirmFocused) return;
    endEditGroup();
    const current = focusedTurn.segment;
    const confirmed = new Set(confirmedIds);
    confirmed.add(current.id);
    // Drop stale snapshots and never confirm a different turn by index.
    editorialMetadataRevision.current += 1;
    setConfirmedTurns(new Map(segments.filter(turn => confirmed.has(turn.id)).map(turn => [turn.id, turn])));
    stopPreview();
    stopPairPreview();
    setError('');
    setTurnActionFeedback(null);
    const next = nextUnconfirmedTurn(visibleSegments.map(({ segment }) => segment), current.id, confirmed);
    const remaining = segments.length - confirmed.size;
    setNotice(next
      ? 'Intervención confirmada. Continúa con el siguiente turno sin confirmar.'
      : remaining > 0
        ? `Intervención confirmada. No quedan turnos sin confirmar en esta selección; hay ${remaining} pendientes fuera de los filtros.`
        : 'Intervención confirmada. No quedan turnos sin confirmar en esta selección.');
    if (next) {
      selectFocusedTurn(next.id);
      // Only the explicit confirmation gesture may start one next preview.
      // No timers, effects, hidden turns or playback-driven confirmations.
      if (listenAfterConfirm && validStudioRanges(next, duration)) previewSegment(next, true);
    } else if (showPendingReview) {
      document.getElementById('studio-turns-heading')?.focus({ preventScroll: true });
    }
  };

  const archiveTurns = (turns: Segment[]) => {
    const incoming = turns.filter(turn => !excludedTurns.some(entry => entry.turn.id === turn.id));
    if (excludedTurns.length + incoming.length > STUDIO_MAX_EXCLUDED_TURNS) {
      setError('La papelera está llena. Recupera o elimina definitivamente cortes antes de excluir más.');
      return false;
    }
    setExcludedTurns(previous => [...previous, ...incoming.map(turn => ({ turn, caption: captionTexts[turn.id] }))]);
    return true;
  };
  const restoreExcluded = (id: string) => {
    const entry = excludedTurns.find(item => item.turn.id === id);
    if (!entry || busy || draftBusy || analyzingSilences) return;
    const issue = restoreExcludedIssue(entry.turn, segments, duration, editorLimit);
    if (issue) { setError(issue); return; }
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({ kind: 'recuperación de papelera', segments, captions: captionTexts, expandedId: expandedSegmentId });
    const restored = { ...entry.turn };
    setSegments(previous => [...previous, restored]);
    if (entry.caption) setCaptionTexts(previous => ({ ...previous, [id]: entry.caption! }));
    setExcludedTurns(previous => previous.filter(item => item.turn.id !== id));
    setConfirmedTurns(previous => { const next = new Map(previous); next.delete(id); return next; });
    setSegmentSearch('');
    setShowPendingReview(false);
    setFocusMode(true);
    setWorkspaceTab('edit');
    // Restoration returns the guided administrator to the actual cut, not
    // an empty trash panel. The existing review-focus effect selects it.
    if (guidedDesk) setTrashOpen(false);
    selectFocusedTurn(id);
    setError('');
    setNotice('Intervención recuperada. Revisa el corte antes de confirmar.');
  };
  const discardExcluded = (id: string) => {
    if (!window.confirm('¿Eliminar definitivamente este corte de la papelera? También se limpiará el historial de deshacer y rehacer. La grabación original permanece intacta.')) return;
    subtitleImportRevision.current += 1;
    setExcludedTurns(previous => previous.filter(item => item.turn.id !== id));
    clearEditorialHistory();
    setError('');
    setNotice('Corte retirado de la papelera.');
  };
  const removeIntervention = (id: string, advance = false) => {
    const turn = segments.find(item => item.id === id);
    if (!turn || !archiveTurns([turn])) return;
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    rememberEdit({
      kind: 'eliminación', segments: [...segments],
      captions: { ...captionTexts }, expandedId: advance ? id : expandedSegmentId,
    });
    setSegments(prev => prev.filter(turn => turn.id !== id));
    setCaptionTexts(prev => {
      if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setExpandedSegmentId(prev => prev === id ? null : prev);
    setAdvancedTurnId(null);
    setTurnActionFeedback(null);
    setError('');
    setNotice(advance
      ? 'Intervención excluida. Puedes recuperarla desde la papelera editorial.'
      : 'Intervención movida a la papelera editorial.');
    if (advance) {
      const visible = visibleSegments.map(({ segment }) => segment);
      const next = nextUnconfirmedTurn(visible, id, confirmedIds)
        ?? visible[focusIndex + 1] ?? visible[focusIndex - 1];
      if (next) selectFocusedTurn(next.id);
      else document.getElementById('studio-turns-heading')?.focus({ preventScroll: true });
    }
  };

  const { pendingLanguageIds, profileLanguagePendingIds, pendingSpeakerIds, pendingClientIds, pendingSpanishIds } = useMemo(() => {
    const pendingLanguageIds: string[] = [];
    const profileLanguagePendingIds: string[] = [];
    const pendingSpeakerIds: string[] = [];
    const pendingClientIds: string[] = [];
    const pendingSpanishIds: string[] = [];
    for (const { segment } of visibleSegments) {
      if (segment.language === 'unknown' && segment.speakerRole === 'unknown') pendingLanguageIds.push(segment.id);
      if (segment.language === 'unknown' && segment.speakerRole !== 'interpreter' && studioEditorialProfile(segment.speakerRole)) profileLanguagePendingIds.push(segment.id);
      if (segment.speakerRole === 'unknown') {
        pendingSpeakerIds.push(segment.id);
        if (segment.language === 'unknown' || segment.language === 'en') pendingClientIds.push(segment.id);
        if (segment.language === 'unknown' || segment.language === 'es') pendingSpanishIds.push(segment.id);
      }
    }
    return { pendingLanguageIds, profileLanguagePendingIds, pendingSpeakerIds, pendingClientIds, pendingSpanishIds };
  }, [visibleSegments]);
  const visiblePendingTurns = useMemo(() => visibleSegments.filter(({ segment }) =>
    focusMode ? !confirmedIds.has(segment.id) : needsReview(segment)), [visibleSegments, focusMode, confirmedIds]);
  // When a filtered queue is exhausted, offer an explicit return to global review.
  // Never silently change filters or start playback of a hidden turn.
  const globalReviewEntry = focusMode && !visiblePendingTurns.length
    ? issueTurns[0] ?? readyUnconfirmed[0]
    : undefined;
  const focusPendingTurn = (direction: -1 | 1) => {
    if (!visiblePendingTurns.length) return;
    const activeId = focusMode ? focusedTurn?.segment.id : reviewFocusRequest?.id;
    const next = adjacentPendingTurn(
      visibleSegments.map(({ segment }) => segment), activeId,
      new Set(visiblePendingTurns.map(({ segment }) => segment.id)), direction,
    );
    if (!next) return;
    // Pending navigation is available in the finalization header too.
    // Reveal the editor before the review-focus effect runs.
    setWorkspaceTab('edit');
    selectFocusedTurn(next.id);
  };

  const sourceReady = Boolean(audio && duration > 0);
  const workspaceActive = immersiveMode && focusMode && sourceReady;
  const activeGuideStage = guidedStage === null ? null : !sourceReady ? 'source' : guidedStage === 'finish' && !segments.length ? 'edit' : guidedStage;
  const guidedEditing = activeGuideStage === null || activeGuideStage === 'edit';
  const guidedFinishing = activeGuideStage === null || activeGuideStage === 'finish';
  const guidedFinalizing = workspaceActive ? workspaceTab === 'finish' && activeGuideStage !== null : activeGuideStage === 'finish';
  const finalStep = guidedFinalStep === 'assign' && !readyAssignment ? 'prepare' : guidedFinalStep;
  useEffect(() => {
    if (guidedFinalStep === 'assign' && !readyAssignment) setGuidedFinalStep('prepare');
  }, [guidedFinalStep, readyAssignment]);
  useEffect(() => {
    if (!guidedFinalizing || !focusFinalStep.current) return;
    focusFinalStep.current = false;
    finalStepHeading.current?.focus({preventScroll:true});
    finalStepHeading.current?.scrollIntoView?.({block:'nearest'});
  }, [guidedFinalizing, finalStep]);
  const goFinalStep = (step: StudioFinalStep) => {
    if (busy || draftBusy || analyzingSilences || (step === 'assign' && !readyAssignment) || step === finalStep) return;
    stopPreview();
    stopPairPreview();
    focusFinalStep.current = true;
    setGuidedFinalStep(step);
  };
  const guidedDesk = activeGuideStage === 'edit' && focusMode && !workspaceActive;
  const toolsVisible = guidedToolsOpen || timelineOpen || reviewCenterOpen || trashOpen || focusBatchToolsOpen;
  const [guidedToolFocus, setGuidedToolFocus] = useState<'studio-review-center' | 'studio-focused-timeline' | 'studio-editorial-trash' | null>(null);
  useEffect(() => {
    if (!guidedToolFocus) return;
    setGuidedToolFocus(null);
    if (!guidedDesk) return;
    const target = document.getElementById(guidedToolFocus);
    if (!target || target.closest('[hidden], [inert]')) return;
    target.focus({preventScroll:true});
    target.scrollIntoView?.({block:'nearest'});
  }, [guidedDesk, guidedToolFocus]);
  const showGuidedReviewTool = (tool: 'review' | 'timeline' | 'trash') => {
    setReviewCenterOpen(tool === 'review');
    setTimelineOpen(tool === 'timeline');
    setTrashOpen(tool === 'trash');
    setFocusBatchToolsOpen(false);
    setGuidedToolFocus(tool === 'review' ? 'studio-review-center' : tool === 'timeline' ? 'studio-focused-timeline' : 'studio-editorial-trash');
  };
  // Explicit and contextual openings share the same exclusive guided panel.
  // Full view and immersive workspace retain their existing independent toggles.
  const toggleReviewTool = (tool: 'review' | 'timeline' | 'trash') => {
    if (busy || draftBusy || analyzingSilences) return;
    if (!guidedDesk) {
      if (tool === 'review') { setReviewCenterOpen(previous => !previous); setTrashOpen(false); }
      else if (tool === 'timeline') setTimelineOpen(previous => !previous);
      else { setTrashOpen(previous => !previous); setReviewCenterOpen(false); }
      return;
    }
    const opening = !(tool === 'review' ? reviewCenterOpen : tool === 'timeline' ? timelineOpen : trashOpen);
    if (opening) showGuidedReviewTool(tool);
    else {
      setReviewCenterOpen(false);
      setTimelineOpen(false);
      setTrashOpen(false);
      setFocusBatchToolsOpen(false);
    }
  };
  const guidedCueReview = activeGuideStage === 'transcript' && !guidedCueList;
  const focusedCue = visibleCues.find(entry => entry.index === guidedCueIndex) ??
    visibleCues.find(entry => guidedCueIndex !== null && entry.index > guidedCueIndex) ?? visibleCues[0];
  const focusedCuePosition = focusedCue ? currentCuePage * CUES_PER_PAGE + visibleCues.findIndex(entry => entry.index === focusedCue.index) : -1;
  const focusTranscriptCue = (position: number) => {
    if (position < 0 || position >= filteredCueEntries.length) return;
    stopPreview();
    stopPairPreview();
    setCuePage(Math.floor(position / CUES_PER_PAGE));
    setGuidedCueIndex(filteredCueEntries[position].index);
    setCueAlertFocus(showCueReviewAlertsOnly ? { index: filteredCueEntries[position].index } : null);
    const section = document.getElementById('studio-transcript-review');
    if (section && !section.closest('[hidden], [inert]')) section.focus({ preventScroll: true });
  };
  const focusCueShortcutSurface = () => {
    const section = document.getElementById('studio-transcript-review');
    if (section && !section.closest('[hidden], [inert]')) section.focus({ preventScroll: true });
  };
  // Reuse the editorial action, then wait for its commit before auditioning
  // the next cue: the existing replacement effect stops the old audition.
  const assignShortcutCueProfile = (index: number, label: string | null) => {
    if (busy || draftBusy || !reviewCues[index]) return;
    setGuidedCueIndex(index);
    assignReviewCueProfile(index, label);
    if (cueAutoAdvance) pendingCueAdvance.current = { index, source: audio, revision: subtitleImportRevision.current };
    focusCueShortcutSurface();
  };
  useEffect(() => {
    const pending = pendingCueAdvance.current;
    if (!pending) return;
    pendingCueAdvance.current = null;
    const section = document.getElementById('studio-transcript-review');
    if (pending.source !== audio || pending.revision !== subtitleImportRevision.current ||
        !cueAutoAdvance || !section || section.closest('[hidden], [inert]')) return;
    // Recalculate after profile/selection filters have changed.
    const position = filteredCueEntries.findIndex(entry => entry.index > pending.index);
    if (position < 0) {
      stopPreview();
      setNotice('Último turno de la vista actual. No se reinició la transcripción.');
      focusCueShortcutSurface();
      return;
    }
    const next = filteredCueEntries[position];
    setCuePage(Math.floor(position / CUES_PER_PAGE));
    setGuidedCueIndex(next.index);
    setCueAlertFocus(null);
    previewSubtitleCue(next.cue, next.index);
    focusCueShortcutSurface();
  });
  const onCueShortcut = (event: KeyboardEvent) => {
    const section = document.getElementById('studio-transcript-review');
    if (!section || section.closest('[hidden], [inert]') || workspaceActive ||
        event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        busy || draftBusy || analyzingSilences || !(event.target instanceof Element) ||
        !isStudioShortcutTarget(event.target) ||
        event.target.closest('dialog, [role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [role="tablist"], audio, video')) return;
    // In guided review the transport and heading also belong to the same
    // stage. In the full view only intercept keys within the review section.
    const target = event.target;
    if (!section.contains(target) &&
        !(activeGuideStage === 'transcript' &&
          (target === document.body || section.closest('main')?.contains(target)))) return;
    const key = event.key.toLowerCase();
    if (!['w','a','s','d','e','r','enter',' ','arrowup','arrowdown','arrowleft','arrowright'].includes(key)) return;
    // Keep native keyboard activation on a tab-focused button/link. Mouse
    // review actions restore the review surface so Enter/Space work there.
    if ((key === 'enter' || key === ' ') && target.closest('button, a[href], [role="button"]')) return;
    const row = target.closest('[id^="studio-srt-cue-"]')?.id.match(/^studio-srt-cue-(\d+)$/);
    const entry = row ? visibleCues.find(item => item.index === Number(row[1])) : focusedCue;
    event.preventDefault();
    if (event.repeat && !key.startsWith('arrow')) return;
    if (key === 'r') { setCueAutoAdvance(previous => !previous); focusCueShortcutSurface(); return; }
    if (key === ' ') { stopPreview(); stopPairPreview(); focusCueShortcutSurface(); return; }
    const media = player.current;
    if (key === 'arrowup' || key === 'arrowdown') {
      if (media) {
        media.volume = Math.min(1, Math.max(0, Math.round((media.volume + (key === 'arrowup' ? 0.05 : -0.05)) * 100) / 100));
        if (media.volume > 0) media.muted = false;
      }
      return;
    }
    if (key === 'arrowleft' || key === 'arrowright') {
      if (media && Number.isFinite(media.currentTime)) {
        const seconds = media.currentTime + (key === 'arrowleft' ? -2 : 2);
        // Move through the source even when a subtitle lasts less than 2 s.
        // The shared transport retires any previous bounded audition.
        seekAudio(seconds);
      }
      return;
    }
    if (!entry) return;
    if (key === 'enter') {
      const position = filteredCueEntries.findIndex(item => item.index === entry.index);
      if (position >= 0 && position + 1 < filteredCueEntries.length) {
        focusTranscriptCue(position + 1);
        focusCueShortcutSurface();
      }
      return;
    }
    if (key === 'e') {
      setGuidedCueIndex(entry.index);
      previewSubtitleCue(entry.cue, entry.index, true);
      focusCueShortcutSurface();
      return;
    }
    const label = key === 'w' ? 'Cliente (en)' : key === 'a' ? 'Hispanohablante (es)' :
      key === 'd' ? interpreterReviewLabel(entry.cue.speaker) : null;
    assignShortcutCueProfile(entry.index, label);
    focusCueShortcutSurface();
  };
  useEffect(() => {
    window.addEventListener('keydown', onCueShortcut);
    return () => window.removeEventListener('keydown', onCueShortcut);
  });
  const cueFiltersVisible = !guidedCueReview || guidedCueFiltersOpen || filteredCueEntries.length === 0;
  const guidedTranscriptTools = activeGuideStage === null || (activeGuideStage === 'transcript' && (!reviewCues.length || showGuidedImportTools));
  useEffect(() => {
    if (!requestGuideFocus.current || !activeGuideStage || workspaceActive) return;
    requestGuideFocus.current = false;
    guidedHeading.current?.focus({ preventScroll: true });
    guidedHeading.current?.scrollIntoView?.({block:'start'});
  }, [activeGuideStage, workspaceActive]);
  const workspaceTurnId = focusedTurn?.segment.id;
  const applyRecoveredProject = (saved: RestoredStudioRecovery) => {
    const restored = saved.segments.map(segment => ({ ...segment, id: crypto.randomUUID() }));
    subtitleImportRevision.current += 1;
    stopPreview();
    stopPairPreview();
    setSegments(restored);
    setEditorialTopic(saved.editorialTopic ?? { topic: '', subtopic: '' });
    setExcludedTurns(saved.excluded.map(turn => ({ turn: { ...turn, id: crypto.randomUUID() } })));
    setTrashOpen(false);
    setConfirmedTurns(new Map(restored.filter((turn, index) => saved.confirmed.has(index) &&
      !studioReviewIssue(turn, restored, duration)).map(turn => [turn.id, turn])));
    setCaptionTexts({});
    setReviewCues([]);
    setChosenCueIndices([]);
    setSuggestedClips([]);
    setDetectedSilences([]);
    setOmittedSuggestions(0);
    setLocalVadSnapshot(null);
    clearEditorialHistory();
    setTurnActionFeedback(null);
    setSegmentSearch('');
    setShowPendingReview(false);
    setExpandedEditor(restored.length > ROLEPLAY_MAX_SCENARIOS);
    revealGuidedStage('edit', true);
    setFocusMode(true);
    setWorkspaceTab('edit');
    setAdvancedTurnId(null);
    setExpandedSegmentId(restored[saved.active]?.id ?? restored[0]?.id ?? null);
    setAllowServerZipExport(false);
    setServerConsent(false);
    seekAudio(saved.playhead);
    setNotice('Progreso recuperado. La transcripción privada y las sugerencias sin aplicar no forman parte del respaldo.');
  };
  const recoveryBlocked = busy || draftBusy || analyzingSilences || happyScribeImporting || happyScribeMediaImporting || waitingCombinedMetadata;
  const {
    recoveryEnabled, recoveryAvailable, recoveryStatus, resetRecoveryForSource,
    startRecovery, pauseRecovery, clearRecovery, flushRecovery, canResumeRecovery, resumeRecovery,
    recoveryVerification, recoveryVerifying, recoveryLeasePending, exclusiveRecovery, takeRecoveryLease, preserveBeforeSourceChange, recoveryStorageKey, refreshRecoveryAvailability,
  } = useStudioRecoveryPilot({
    audio, duration, segments, excludedTurns, confirmedIds, workspaceTurnId, editorialTopic, activeProductionKeys,
    activeAudioFile, editorRevision: subtitleImportRevision, editorialMetadataRevision, player,
    disabled: recoveryBlocked, hasActiveEditorWork,
    onRestore: applyRecoveredProject,
  });

  // Internal Next.js navigation may unmount the editor without pagehide.
  // Flush only an explicitly enabled backup, after the user accepts leaving.
  const confirmEditorNavigation = (flushBeforeLeaving = true) => {
    if (hasActiveEditorWork && !window.confirm(leaveEditorPrompt)) return false;
    if (flushBeforeLeaving && recoveryEnabled && !flushRecovery.current?.()) {
      return window.confirm('No se pudo actualizar el respaldo local. Los últimos cambios pueden perderse. ¿Salir de todos modos?');
    }
    return true;
  };

  useEffect(() => {
    const beforeVersionReload = (event: Event) => {
      if (busy || draftBusy || activeDraftOperation.current === draftOperationRevision.current || analyzingSilences ||
          readingSubtitleRevision.current === subtitleImportRevision.current || recoveryVerification.current !== null ||
          (exclusiveRecovery && (recoveryLeasePending.current || recoveryVerifying)) ||
          happyScribeImporting || happyScribeMediaImporting || waitingCombinedMetadata) {
        event.preventDefault();
        return;
      }
      // Only persist a backup if the administrator previously opted in.
      // A failed write must not silently discard the active project.
      if (recoveryEnabled && !flushRecovery.current?.()) event.preventDefault();
    };
    window.addEventListener('app:before-version-reload', beforeVersionReload);
    return () => window.removeEventListener('app:before-version-reload', beforeVersionReload);
  }, [busy, draftBusy, analyzingSilences, happyScribeImporting, happyScribeMediaImporting,
    waitingCombinedMetadata, recoveryEnabled, flushRecovery, recoveryVerification, exclusiveRecovery, recoveryLeasePending, recoveryVerifying]);

  useEffect(() => {
    if (!hasActiveEditorWork && !recoveryEnabled) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      // Preserve the latest opted-in snapshot even if pagehide is delayed.
      if (recoveryEnabled) flushRecovery.current?.();
      if (hasActiveEditorWork) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [hasActiveEditorWork, recoveryEnabled, flushRecovery]);

  useEffect(() => {
    if (workspaceActive && workspaceContent.current) workspaceContent.current.scrollTop = 0;
  }, [workspaceActive, workspaceTab, workspaceTurnId]);
  useEffect(() => {
    if (workspaceActive && !wasWorkspaceActive.current) workspaceExit.current?.focus({ preventScroll: true });
    if (!workspaceActive && wasWorkspaceActive.current) workspaceEnter.current?.focus({ preventScroll: true });
    wasWorkspaceActive.current = workspaceActive;
  }, [workspaceActive]);
  // Re-enter quality when the project still needs editorial attention.
  // This is navigation only; explicit preparation and package validity are unchanged.
  const resumeFinalization = () => {
    if (issueTurns.length || readyUnconfirmedCount || reviewCues.length) setGuidedFinalStep('quality');
  };
  const openFinalization = () => {
    if (activeGuideStage !== null && !guidedFinalizing) resumeFinalization();
    revealGuidedStage('finish');
    stopPreview();
    stopPairPreview();
    pauseEditorialAudio();
    setWorkspaceTab('finish');
    setFinalizationFocusRequested(true);
  };
  useEffect(() => {
    if (!finalizationFocusRequested) return;
    setFinalizationFocusRequested(false);
    const target = document.getElementById('studio-export');
    if (!target || target.closest('[hidden], [inert]')) return;
    target.focus({ preventScroll: true });
    if (!workspaceActive) target.scrollIntoView?.({ block: 'start' });
  }, [finalizationFocusRequested, workspaceActive, workspaceTab]);
  const cardActions = useStudioCardActions({
    seekAudio, splitAtPlayhead, mergeWithNext, separateCompound,
    previewPairWithoutGap, previewSegment, removeIntervention, update,
    insertProtocol, markAtPlayhead, applyBoundaryProposal,
    onToggleExpanded: id => setExpandedSegmentId(previous => previous === id ? null : id),
    onToggleAdvanced: id => setAdvancedTurnId(previous => previous === id ? null : id),
  });
  const renderInterventionCards = () => renderedSegments.map(({ segment, index }) => {
    const nextTurn = orderedSegments[index + 1];
    return <StudioInterventionCard key={segment.id} segment={segment} index={index}
      nextTurn={nextTurn} canPreviewPair={previewablePairIds.has(segment.id)}
      caption={captionTexts[segment.id]} compactRows={compactRows} focusMode={focusMode}
      expandedSegmentId={expandedSegmentId === segment.id ? segment.id : null}
      advancedTurnId={advancedTurnId === segment.id ? segment.id : null}
      turnActionFeedback={turnActionFeedback?.id === segment.id ? turnActionFeedback : null}
      boundaryProposal={focusedTurn?.segment.id === segment.id ? boundaryProposal : null}
      canUseBoundaryProposal={focusedTurn?.segment.id === segment.id && canUseBoundaryProposal}
      proposalPreviewId={focusedTurn?.segment.id === segment.id ? proposalPreviewId : ''}
      previewingId={previewingId === segment.id ||
        (focusedTurn?.segment.id === segment.id && (isCurrentProposalPreview || isCurrentEdgePreview)) ? previewingId : null}
      pairPreviewId={pairPreviewId === segment.id ? segment.id : null} duration={duration}
      {...cardActions}
    />;
  });

  // One visible lock for all guided navigation entry points. The existing
  // recovery guard also covers provider imports and waiting media metadata.
  const guidedNavigationBlocked = recoveryBlocked || recoveryVerifying || waitingCombinedMetadata ||
    happyScribeImporting || happyScribeMediaImporting || busy || draftBusy || analyzingSilences;
  const guidedBlockedReason = recoveryVerifying ? 'Verificando el respaldo local. Espera a que termine para cambiar de etapa.' :
    waitingCombinedMetadata || happyScribeImporting || happyScribeMediaImporting ? 'Importación en curso. Espera a que termine para cambiar de etapa.' :
    busy || draftBusy || analyzingSilences ? 'Operación en curso. Espera a que termine para cambiar de etapa.' : undefined;
  const changeWorkspaceStage = (stage: 'edit' | 'finish') => {
    if (guidedNavigationBlocked) return;
    if (stage === 'finish') {
      openFinalization();
      return;
    }
    stopPreview();
    stopPairPreview();
    pauseEditorialAudio();
    setWorkspaceTab('edit');
  };
  const exitWorkspace = () => {
    if (guidedNavigationBlocked) return;
    stopPreview();
    stopPairPreview();
    pauseEditorialAudio();
    setImmersiveMode(false);
  };
  const studioSteps = [
    { id: 'studio-source', title: '1. Grabación', detail: sourceReady ? 'Grabación lista' : 'Selecciona audio o video', available: true, done: sourceReady },
    { id: reviewCues.length ? 'studio-transcript-review' : 'studio-subtitles', title: '2. Transcripción', detail: reviewCues.length ? 'Turnos para seleccionar' : segments.length ? 'Opcional · continúa con los cortes existentes' : 'Importa subtítulos o usa cortes manuales', available: sourceReady, done: false, optional: true },
    { id: 'studio-turns', title: '3. Intervenciones', detail: segments.length ? `${issueTurns.length} con incidencias · ${readyUnconfirmedCount} por confirmar` : 'Revisa voces, idiomas y cortes', available: sourceReady, done: segments.length > 0 && confirmedIds.size === segments.length },
    { id: 'studio-export', title: '4. Exportación', detail: readyAssignment ? 'Paquete preparado para asignar' : 'Prepara el paquete para asignar', available: sourceReady && segments.length > 0, done: Boolean(readyAssignment) },
  ];
  // Use the same full-project review findings as finalization, never the
  // filtered list or just the speaker/language summary.
  const workflowRecommendation = !sourceReady
    ? { detail: 'Selecciona la grabación original para empezar.', label: 'Ir a la grabación', href: '#studio-source' }
    : reviewCues.length > 0
      ? { detail: 'Hay una selección de transcripción pendiente. Revísala antes de continuar con los cortes.', label: 'Revisar selección pendiente', href: '#studio-transcript-review' }
      : !segments.length
        ? { detail: 'Importa subtítulos o añade un fragmento manual. La transcripción es opcional.', label: 'Ir a las opciones de corte', href: '#studio-subtitles' }
        : issueTurns.length > 0
          ? { detail: 'Corrige las incidencias detectadas en el proyecto, incluso si algún turno está oculto por los filtros.', label: 'Resolver siguiente incidencia', entry: issueTurns[0] }
          : readyUnconfirmedCount > 0
            ? { detail: 'Escucha y confirma las intervenciones sin incidencias antes de preparar el paquete.', label: 'Revisar siguiente intervención', entry: readyUnconfirmed[0] }
            : { detail: readyAssignment ? 'El paquete seleccionado está preparado. Revisa la transferencia antes de asignarlo.' : 'La revisión editorial está completa. Comprueba las opciones de preparación.', label: 'Continuar a finalización', href: '#studio-export' };
  // One recommendation drives both the action and the highlighted workflow step.
  const recommendedStepId = workflowRecommendation.entry ? 'studio-turns' : workflowRecommendation.href?.slice(1);
  const guidedSteps = studioSteps.map(step => ({ ...step, stage: stageForStudioAnchor(step.id)! }));
  const goGuidedStage = (stage: StudioGuidedStage) => {
    if (guidedNavigationBlocked || !guidedSteps.some(step => step.stage === stage && step.available)) return;
    if (activeGuideStage === stage) { guidedHeading.current?.focus({preventScroll:true}); return; }
    if (stage === 'transcript') setShowGuidedImportTools(false);
    stopPreview();
    stopPairPreview();
    pauseEditorialAudio();
    setWorkspaceTab(stage === 'finish' ? 'finish' : 'edit');
    if (stage === 'finish') resumeFinalization();
    if (stage === 'edit') setFocusMode(true);
    requestGuideFocus.current = true;
    setGuidedStage(stage);
    try { sessionStorage.setItem('studio-guided-view','guided'); } catch { /* Optional preference. */ }
  };
  const importGeneratedSrt = async (file: File, source: File, revision: number) => {
    if (activeAudioFile.current !== source || subtitleImportRevision.current !== revision) {
      setNotice('No se aplicó el SRT generado: cambió el audio o la edición.');
      return;
    }
    if (!confirmPendingSrtReviewReplacement(null, true)) return;
    await importSubtitles(file, { revision, edits: audioReplacementEdits.current, forceReview: true });
  };

  return (
    <main data-studio-workspace={workspaceActive ? "active" : undefined} className={workspaceActive ? undefined : "space-y-4"}
      onClick={event => {
        if (!activeGuideStage || workspaceActive || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const anchor = event.target instanceof Element ? event.target.closest('a[href^="#studio-"]') : null;
        const stage = stageForStudioAnchor(anchor?.getAttribute('href') ?? '');
        if (stage && stage !== activeGuideStage) {
          event.preventDefault();
          goGuidedStage(stage);
        }
      }}
      onKeyDown={event => {
        if (!focusMode || (workspaceActive ? workspaceTab !== 'edit' : !guidedEditing) || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing ||
            !isStudioShortcutTarget(event.target)) return;
        // Single-key shortcuts are scoped to the explicitly focused article,
        // never to buttons, fields or the rest of the document.
        if (focusedTurn && event.target instanceof HTMLElement &&
            event.target.id === 'studio-intervention-' + focusedTurn.segment.id &&
            event.target === document.activeElement &&
            !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
            !busy && !draftBusy && !analyzingSilences) {
          const key = event.key;
          if (key === ' ') {
            event.preventDefault();
            previewSegment(focusedTurn.segment);
            return;
          }
          if (key === '1' || key === '2' || key === '3') {
            event.preventDefault();
            update(focusedTurn.segment.id, studioProfileSelection(focusedTurn.segment.speakerRole,
              key === '1' ? 'doctor' : key === '2' ? 'patient' : 'interpreter', focusedTurn.segment.language));
            return;
          }
          if (key === 'ArrowLeft' || key === 'ArrowRight') {
            const next = visibleSegments[focusIndex + (key === 'ArrowLeft' ? -1 : 1)];
            if (next) {
              event.preventDefault();
              selectFocusedTurn(next.segment.id);
            }
            return;
          }
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
          const redo = event.shiftKey || event.key.toLowerCase() === 'y';
          if (redo ? nextStructuralEdit : lastStructuralEdit) { event.preventDefault(); applyEditorialHistory(redo ? 'redo' : 'undo'); }
          return;
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && canConfirmFocused) {
          event.preventDefault();
          confirmAndAdvance();
        }
      }}>
      <div hidden={workspaceActive} className="space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Link href="/admin/roleplays" onClick={event => {
            if (!confirmEditorNavigation()) event.preventDefault();
          }} className="mb-1 inline-flex min-h-11 items-center gap-2 text-sm text-[var(--theme-link)]"><ArrowLeft size={16} /> Volver a roleplays</Link>
          <h1 className="text-2xl font-bold text-[var(--foreground)] sm:text-3xl">Estudio de audio para roleplays</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">Carga, revisa y prepara tus intervenciones.</p>
          <details className="mt-1 max-w-xl text-xs text-[var(--text-secondary)]">
            <summary className="cursor-pointer font-medium text-[var(--theme-link)]">Cómo se procesa la grabación</summary>
            <p className="mt-1">No crea sesiones ni modifica audios publicados. Las fuentes extensas se revisan localmente. Los MP3 pequeños permiten preparar un ZIP sin subirlos, salvo que selecciones expresamente la exportación en servidor.</p>
          </details>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/roleplays/creation-readiness" prefetch={false} target="_blank" rel="noopener noreferrer" className="theme-action-secondary inline-flex min-h-11 items-center rounded-xl px-4 py-3 text-sm font-semibold">Diagnóstico (nueva pestaña)</Link>
          <Link href="/admin/roleplays/library" prefetch={false} target="_blank" rel="noopener noreferrer" className="theme-action-secondary inline-flex min-h-11 items-center rounded-xl px-4 py-3 text-sm font-semibold">Biblioteca (nueva pestaña)</Link>
          <Link href="/admin/roleplays/settings" onClick={event => {
            if (!confirmEditorNavigation()) event.preventDefault();
          }} className="theme-action-secondary rounded-xl px-4 py-3 text-sm font-semibold">Configurar Audio Studio</Link>
          <Link href="/admin/roleplays/new" onClick={event => {
            if (!confirmEditorNavigation()) event.preventDefault();
          }} className="rounded-xl theme-action-primary px-4 py-3 font-semibold">Importar y asignar</Link>
        </div>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
        <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-[var(--foreground)]">Flujo guiado de Audio Studio</p><p className="text-xs text-[var(--text-secondary)]">Una etapa a la vez, sin perder tu edición ni recorrer toda la página.</p></div>
        {activeGuideStage === null ? <button type="button" disabled={guidedNavigationBlocked} onClick={()=>goGuidedStage(stageForStudioAnchor(recommendedStepId ?? '') ?? 'source')} className="theme-action-primary min-h-11 rounded-lg px-4 py-2 text-sm font-semibold">Iniciar flujo guiado</button> : <button type="button" disabled={guidedNavigationBlocked} onClick={()=>{if(guidedNavigationBlocked)return;stopPreview();stopPairPreview();pauseEditorialAudio();setGuidedStage(null);setWorkspaceTab('edit');try{sessionStorage.setItem('studio-guided-view','full');}catch{/* Optional preference. */}}} className="theme-action-secondary min-h-11 rounded-lg px-4 py-2 text-sm font-semibold">Vista completa</button>}
      </div>
      {activeGuideStage !== null && <StudioGuidedNavigation steps={guidedSteps} active={activeGuideStage} recommended={stageForStudioAnchor(recommendedStepId ?? '')} headingRef={guidedHeading} disabled={guidedNavigationBlocked} blockedReason={guidedBlockedReason} onChange={goGuidedStage}/>}
      {activeGuideStage !== null && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-2" aria-label="Recomendación del flujo guiado" role="region">
        <p className="min-w-0 flex-1 text-xs text-[var(--text-secondary)]">{workflowRecommendation.detail}</p>
        {workflowRecommendation.entry ? <button type="button" disabled={guidedNavigationBlocked} onClick={()=>{if(guidedNavigationBlocked)return;const entry=workflowRecommendation.entry;if(entry)openReviewEntry(entry.turn.id,entry.findings[0]?.code);}} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">{workflowRecommendation.label}</button> : stageForStudioAnchor(recommendedStepId ?? '') !== activeGuideStage && <button type="button" disabled={guidedNavigationBlocked} onClick={()=>{const stage=stageForStudioAnchor(recommendedStepId??'');if(stage)goGuidedStage(stage);}} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">{workflowRecommendation.label}</button>}
      </div>}
      <nav hidden={activeGuideStage !== null} aria-label="Ruta de creación del roleplay" className="rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
        <p className="mb-2 text-sm font-semibold text-[var(--foreground)]">Crea tu roleplay en cuatro pasos</p>
        <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {studioSteps.map(step => (
            <li key={step.id} className="min-w-0">
              {step.available ? (
                <a href={`#${step.id}`} aria-current={step.id === recommendedStepId ? 'step' : undefined}
                  className={`block h-full min-h-11 rounded-lg border p-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${step.id === recommendedStepId ? 'border-[var(--theme-link)] bg-[var(--theme-panel)] ring-1 ring-[var(--theme-link)]' : step.done ? 'border-[var(--theme-success)] bg-[var(--theme-panel)]' : 'border-[var(--border)] bg-[var(--theme-surface-muted)]'}`}>
                  <span className="block text-sm font-semibold text-[var(--foreground)]">{step.title}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">{step.detail}</span>
                  <div className="flex flex-wrap gap-x-2">
                    {step.id === recommendedStepId && <span className="mt-1 text-xs font-semibold text-[var(--theme-link)]">Continuar aquí</span>}
                    {step.done && <span className="mt-1 text-xs font-semibold text-[var(--theme-success)]">Listo</span>}
                  </div>
                </a>
              ) : (
                <div className="h-full rounded-lg border border-[var(--border)] p-2">
                  <span className="block text-sm font-semibold text-[var(--text-secondary)]">{step.title}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">{step.detail}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">Aún no disponible</span>
                </div>
              )}
            </li>
          ))}
        </ol>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--theme-control-border)] p-2" aria-label="Siguiente paso recomendado" role="region">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-[var(--foreground)]">Siguiente paso recomendado</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{workflowRecommendation.detail}</p>
          </div>
          {workflowRecommendation.entry ? (
            <button type="button" disabled={busy || draftBusy || analyzingSilences}
              onClick={() => { const entry = workflowRecommendation.entry; if (entry) openReviewEntry(entry.turn.id, entry.findings[0]?.code); }}
              className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">{workflowRecommendation.label}</button>
          ) : (
            <a href={workflowRecommendation.href} className="theme-action-primary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">{workflowRecommendation.label}</a>
          )}
        </div>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">Puedes volver a cualquier paso disponible sin perder los cambios. La transcripción es opcional.</p>
      </nav>
      <section id="studio-source" tabIndex={-1} className="scroll-mt-6 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3 sm:p-4">
        <div hidden={activeGuideStage !== null && activeGuideStage !== 'source'} className={activeGuideStage !== null ? guidedStyles.enter : undefined}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-lg font-semibold text-[var(--foreground)]">Cargar grabación y transcripción</h2>
          <a href="#studio-happyscribe" className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">Desde HappyScribe</a>
          {url && <a href="#studio-subtitles" className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">Subtítulos locales</a>}
        </div>
        {assignmentReturn && <section aria-label="Retorno desde asignación" className="mb-3 space-y-2 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-3">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">Continuar proyecto maestro</h3>
          <p className="text-xs text-[var(--text-secondary)]">Selecciona la grabación original. Después recupera el respaldo local si existe, o abre el JSON maestro guardado. Comprueba que sea el proyecto correcto antes de preparar otra parte.</p>
          <p className="text-xs text-[var(--text-secondary)]">{recoveryAvailable ? 'Hay un respaldo local disponible; aún no se ha verificado contra la grabación.' : 'No hay un respaldo local disponible. Necesitas el JSON maestro y la grabación original para restaurar los cortes.'}</p>
          <p className="text-xs text-[var(--text-secondary)]">Volver desde asignación no confirma ninguna sesión ni recupera audio automáticamente.</p>
          <button type="button" onClick={()=>setAssignmentReturn(false)} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Cerrar guía de recuperación</button>
        </section>}
        <label htmlFor="studio-audio" className="block text-sm font-semibold text-[var(--foreground)]">
          Grabación original MP3 o video/audio largo (local, hasta 8 GiB)
        </label>
        <input id="studio-audio" type="file"
          accept=".mp3,.m4a,.wav,.aac,.ogg,.oga,.opus,.flac,.mp4,.m4v,.mov,.webm,.mkv,audio/*,video/*"
          className="mt-2 block min-h-11 w-full text-sm text-[var(--text-secondary)]"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            // Browsers may dispatch a change event with no files when the
            // picker is cancelled. Preserve the existing source and edits.
            if (file) chooseAudio(file);
          }} />
        {activeGuideStage==='source' && sourceReady && <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--theme-control-border)] p-2">
          <p className="min-w-0 flex-1 text-xs text-[var(--text-secondary)]">Grabación lista · {formatTime(duration)}. Continúa a transcripción o revisa las opciones de recuperación en esta etapa.</p>
          <button type="button" disabled={recoveryBlocked || recoveryVerifying} onClick={()=>goGuidedStage('transcript')} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">Continuar a transcripción</button>
        </div>}
        <div className="mt-2 space-y-2 rounded-lg border border-[var(--border)] p-2 sm:p-3">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">Recuperación local del proyecto</h3>
          <p className="text-xs text-[var(--text-secondary)]">Opcional. Solo en equipos de confianza: otros usuarios de este navegador podrían acceder al respaldo. Elimínalo al terminar.</p>
          <details className="text-xs text-[var(--text-secondary)]">
            <summary className="cursor-pointer font-medium text-[var(--theme-link)]">Qué se guarda y cómo recuperar</summary>
            <p className="mt-1">Guarda cortes, títulos, instrucciones, confirmaciones, tema editorial y huellas de intentos de producción sin audio, destinatarios, enlaces privados ni transcripción privada. Para recuperar, selecciona la misma grabación.</p>
          </details>
          <div className="flex flex-wrap gap-2">
            {!recoveryEnabled && !recoveryAvailable && <button type="button" disabled={!sourceReady || recoveryBlocked || recoveryVerifying}
              onClick={() => void startRecovery(false)} className="theme-action-secondary rounded-lg px-3 py-2 text-xs font-semibold">Activar guardado local</button>}
            {canResumeRecovery && <button type="button" disabled={!sourceReady || recoveryBlocked || recoveryVerifying}
              onClick={resumeRecovery} className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Reanudar guardado local sin recuperar</button>}
            {!recoveryEnabled && recoveryAvailable && <button type="button" disabled={!sourceReady || recoveryBlocked || recoveryVerifying}
              onClick={() => void startRecovery(true)} className="theme-action-primary rounded-lg px-3 py-2 text-xs font-semibold">Recuperar respaldo local</button>}
            {recoveryEnabled && <button type="button" onClick={pauseRecovery}
              className="theme-action-secondary rounded-lg px-3 py-2 text-xs font-semibold">Pausar guardado local</button>}
            {recoveryStorageKey !== STUDIO_RECOVERY_CANDIDATE_KEY && (recoveryAvailable || recoveryEnabled) && <button type="button" onClick={clearRecovery}
              className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--theme-danger)]">Eliminar respaldo local</button>}
          </div>
          {recoveryStatus && <p role="status" aria-label="Estado del respaldo local" className="text-xs text-[var(--text-secondary)]">{recoveryStatus}</p>}
          {recoveryStorageKey === STUDIO_RECOVERY_CANDIDATE_KEY && <StudioRecoveryMigrationPanel audio={audio} duration={duration}
            disabled={recoveryBlocked || recoveryVerifying || recoveryEnabled} candidateAvailable={recoveryAvailable} onCopied={refreshRecoveryAvailability}/>}
          {recoveryStorageKey === STUDIO_RECOVERY_CANDIDATE_KEY && <StudioRecoveryArchivePanel audio={audio} duration={duration}
            disabled={recoveryBlocked || recoveryVerifying || recoveryEnabled} candidateAvailable={recoveryAvailable} onChanged={refreshRecoveryAvailability} download={downloadStudioBlob}/>}
        </div>
        {/* Keep the provider panel available before a source is selected. */}
        <HappyScribeLibraryPanel key={happyScribeFilterEpoch}
          items={happyScribeItems} selectedId={happyScribeSelectedId}
          sourceReady={sourceReady} hasSource={Boolean(audio)} waitingCombinedMetadata={waitingCombinedMetadata}
          audioMatchesSelection={Boolean(audio && happyScribeAudioSource.current?.file === audio && happyScribeAudioSource.current.id === happyScribeSelectedId)}
          loading={happyScribeLoading} importing={happyScribeImporting}
          mediaImporting={happyScribeMediaImporting} mediaEnabled={happyScribeMediaEnabled}
          hasMore={happyScribeHasMore} configUnavailable={happyScribeConfigUnavailable}
          onRefresh={() => void loadHappyScribeItems()}
           onCancelCatalog={() => cancelHappyScribeCatalog('Consulta cancelada. Se conserva la biblioteca anterior.')}
          onLoadMore={() => void loadHappyScribeItems(happyScribePage + 1)}
          onRenew={() => {
            if (!happyScribeSelection) return;
            const page = happyScribeOrigins.current.get(happyScribeSelection.id);
            if (page !== undefined) void loadHappyScribeItems(page, happyScribeSelection.id);
          }}
          onSelect={id => {
            clearCombinedImport();
            // Changing selection invalidates the pending media download.
            happyScribeMediaAbort.current?.abort();
            happyScribeMediaAbort.current = null;
            setHappyScribeMediaImporting(false);
            setHappyScribeSelectedId(id);
          }}
          onImportAudio={() => void importHappyScribeAudio()}
          onImportBoth={() => void importHappyScribeAudio(true)}
          onCancelCombined={() => { clearCombinedImport(); setNotice('Importación conjunta cancelada. La grabación descargada se conserva.'); }}
          onImportTranscript={() => void importHappyScribeTranscript()}
          onCancelAudio={() => {
            happyScribeMediaAbort.current?.abort();
            happyScribeMediaAbort.current = null;
            setHappyScribeMediaImporting(false);
            setNotice('Descarga de audio cancelada. Puedes seguir trabajando con la grabación actual.');
          }}
          onCancelTranscript={() => {
            happyScribeTranscriptAbort.current?.abort();
            happyScribeTranscriptAbort.current = null;
            subtitleImportRevision.current += 1;
            setHappyScribeImporting(false);
          }}
        />
        </div>

        {url && (
          <div className="mt-3 space-y-3">
            {videoSource
              ? <video key={mediaSourceRevision} ref={attachPlayer} src={url} controls preload="metadata" playsInline
                  {...mediaHandlers} className="max-h-64 w-full rounded-lg bg-black"/>
              : <audio key={mediaSourceRevision} ref={attachPlayer} src={url} controls preload="metadata"
                  {...mediaHandlers} className="w-full"/>}
        {url && <audio key={`pair-${mediaSourceRevision}`} ref={pairPlayer} src={url} preload="none"
          aria-label="Reproductor de preescucha sin pausa"
          {...pairMediaHandlers}
           className="hidden" />}
            {activeGuideStage === 'transcript' && reviewCues.length > 0 && <button type="button" aria-expanded={showGuidedImportTools} aria-controls="studio-guided-import-tools" onClick={()=>setShowGuidedImportTools(previous=>!previous)} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">{showGuidedImportTools ? 'Ocultar herramientas de importación' : 'Opciones de transcripción y detección de pausas'}</button>}
            <div id="studio-guided-import-tools" hidden={!guidedTranscriptTools} className={activeGuideStage !== null ? guidedStyles.enter : undefined}>
            <div id="studio-subtitles" tabIndex={-1} className="scroll-mt-6 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-3">
              <label htmlFor="studio-transcript" className="block text-sm font-semibold text-[var(--theme-link)]">
                Opcional: importar tiempos de transcripción SRT / WebVTT
              </label>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">Genera turnos desde los subtítulos o crea cortes manualmente.</p>
              <details className="mt-2 text-xs text-[var(--text-secondary)]">
                <summary className="cursor-pointer font-medium text-[var(--theme-link)]">Ayuda con los formatos de HappyScribe</summary>
                <p className="mt-1">
                ¿HappyScribe descargó un .md? No es un proyecto JSON ni un archivo de subtítulos con tiempos.
                Usa «Importar transcripción» en la biblioteca HappyScribe de arriba (solicita SRT automáticamente),
                o exporta un .srt desde HappyScribe. No es necesario convertir archivos manualmente.
                </p>
              </details>
              {audio && duration > 0 && <GroqTranscriptionPilot
                key={url} audio={audio} duration={duration}
                disabled={busy || draftBusy || analyzingSilences || happyScribeImporting || happyScribeMediaImporting}
                getRevision={() => subtitleImportRevision.current}
                onImport={importGeneratedSrt}
              />}
              {audio && duration > 0 && <PrivateTranscriptionPanel
                key={`${url}-private`} audio={audio} duration={duration}
                disabled={busy || draftBusy || analyzingSilences || happyScribeImporting || happyScribeMediaImporting}
                getRevision={() => subtitleImportRevision.current}
                onImport={importGeneratedSrt}
              />}
              <input id="studio-transcript" type="file" accept=".srt,.vtt,text/vtt,application/x-subrip"
                className="mt-2 block min-h-11 w-full text-sm text-[var(--text-secondary)]"
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void importSubtitles(file);
                }}/>
              <label className="mt-3 flex items-center gap-2 text-sm text-[var(--foreground)]">
                <input type="checkbox" checked={excludeInterpreter}
                  onChange={event => {
                    subtitleImportRevision.current += 1;
                    preferenceEdits.current.exclude = true;
                    setExcludeInterpreter(event.currentTarget.checked);
                  }}
                  className="h-4 w-4 accent-blue-500"/>
                Excluir intervenciones del intérprete original al importar
              </label>
              <p className="mt-2 text-xs text-[var(--text-secondary)]">Revisa los hablantes desconocidos y excluye al intérprete original. La transcripción no se envía al participante.</p>
              <details className="mt-1 text-xs text-[var(--text-secondary)]">
                <summary className="cursor-pointer font-medium text-[var(--theme-link)]">Cómo se filtran los hablantes</summary>
                <p className="mt-1">El filtro solo reconoce etiquetas genéricas exactas (por ejemplo, Interpreter o Intérprete). Se importan los tiempos y las etiquetas genéricas de rol (Médico, Paciente, etc.). Los nombres personales se reemplazan por títulos neutrales.</p>
              </details>
            </div>
            </div>
            {activeGuideStage === 'edit' && <button type="button" aria-expanded={guidedWaveformOpen} aria-controls="studio-waveform-panel" onClick={()=>setGuidedWaveformOpen(previous=>!previous)} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">{guidedWaveformOpen ? 'Ocultar forma de onda' : 'Mostrar forma de onda y cobertura'}</button>}
            <div id="studio-waveform-panel" hidden={activeGuideStage === 'source' || activeGuideStage === 'finish' || (activeGuideStage === 'edit' && !guidedWaveformOpen) || (activeGuideStage === 'transcript' && !guidedTranscriptTools)} className="space-y-3">
            {audio && duration > 0 && (
              <StudioWaveform
                file={audio}
                duration={duration}
                currentTime={playhead}
                segments={segments}
                onSeek={seekAudio}
                onLocalVadResult={(source, snapshot) => {
                  if (activeAudioFile.current === source) setLocalVadSnapshot(snapshot);
                }}
              />
            )}
            <p className="text-xs text-[var(--text-secondary)]">
              Duración: {formatTime(duration)} · Navega por la línea de tiempo
              y marca los límites en el cursor. El zoom no decodifica el archivo completo.
            </p>
            {segments.length > 0 && (
              <section aria-label="Resumen de cortes y espacios" className="rounded-lg border border-cyan-300/15 bg-[var(--theme-surface-muted)] p-2.5">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                  <span className="font-semibold text-[var(--theme-info)]">
                    Seleccionado: {formatTime(coverage.selectedSeconds)}
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    Fuera de cortes: {formatTime(coverage.excludedSeconds)}
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    {segments.length} intervenciones
                  </span>
                </div>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  El paquete reúne únicamente los cortes seleccionados, sin los espacios intermedios.
                  Los intervalos fuera de cortes pueden contener conversaciones: no son silencios detectados.
                </p>
                {coverage.hasOverlaps && (
                  <p className="mt-1 text-xs font-semibold text-[var(--theme-warning)]">
                    Hay intervenciones solapadas. Corrige sus límites antes de exportar.
                  </p>
                )}
                {largestGaps.length > 0 && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-[var(--theme-info)]">
                      Revisar los {largestGaps.length} espacios sin cortes más extensos (al menos 5 s)
                    </summary>
                    <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                      {largestGaps.map(gap => (
                        <button key={`${gap.start}-${gap.end}`} type="button"
                          onClick={() => seekAudio(gap.start + Math.min(2, gap.duration / 2))}
                          aria-label={`Escuchar espacio sin cortes desde ${formatTime(gap.start)}`}
                          className="rounded border border-[var(--border)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:border-cyan-300/40">
                          {formatTime(gap.start)}–{formatTime(gap.end)}
                          <span className="ml-1 text-[var(--theme-info)]">({formatTime(gap.duration)})</span>
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </section>
            )}
            <div hidden={!guidedTranscriptTools} className="space-y-3">
            {audio && !sourceRequiresLocal && (
              <LocalVadAssistant
                key={url}
                snapshot={localVadSnapshot}
                duration={duration}
                existing={segments}
                onPreview={previewVadRegion}
                onApply={(detected) => {
                  if (!detected.length) return;
                  subtitleImportRevision.current += 1;
                  stopPairPreview();
                  // One batch is a single reversible edit; no audio is persisted.
                  rememberEdit({
                    kind: 'adición VAD', segments: [...segments],
                    captions: { ...captionTexts }, expandedId: expandedSegmentId,
                  });
                  setSegments(prev => [...prev, ...detected.map((item, index) => ({
                    id: crypto.randomUUID(),
                    title: 'Intervención ' + (prev.length + index + 1),
                    start: item.start,
                    end: item.end,
                    scriptPrompt: '',
                    responseLimit: 120,
                    speakerRole: 'unknown' as const,
                    language: 'unknown' as const,
                  }))]);
                  revealGuidedStage('edit', true);
                  setNotice('Cortes VAD añadidos sin solaparse con los anteriores. Puedes deshacer esta adición; revisa hablantes, idioma y límites antes de exportar.');
                }}
              />
            )}
            {!sourceRequiresLocal && <div className="rounded-xl border border-violet-400/20 bg-violet-400/5 p-4">
              <h2 className="text-sm font-bold text-[var(--theme-purple)]">Respaldo opcional: detección en servidor</h2>
              <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">
                Utiliza el detector local anterior para no subir la grabación ni consumir
                recursos del servidor. Si el navegador no puede decodificar el MP3,
                puedes autorizar un análisis temporal con FFmpeg en nuestro servidor.
                No transcribe ni identifica al médico, paciente o intérprete.
                No se guarda en la biblioteca, pero el archivo sí se transmite para procesarlo.
              </p>
              <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-[var(--foreground)]">
                <input type="checkbox" className="mt-1 accent-violet-400"
                  checked={serverConsent}
                  onChange={event => {
                    const allowed = event.currentTarget.checked;
                    setServerConsent(allowed);
                    if (!allowed) {
                      // Revocation also releases server-derived pause metadata
                      // held in undo and redo history; keep the older cuts.
                      forgetServerSuggestions();
                      silenceRevision.current += 1;
                      silenceAbort.current?.abort();
                      silenceAbort.current = null;
                      setAnalyzingSilences(false);
                      setDetectedSilences([]);
                      setSuggestedClips([]);
                      setOmittedSuggestions(0);
                    }
                  }}
                  aria-label="Autorizo subir este MP3 al servidor para detectar pausas" />
                Autorizo enviar este MP3 al servidor únicamente para detectar pausas.
                La autorización no se conserva al cambiar de grabación.
              </label>
              <button type="button" onClick={() => void analyzeSilences()}
                disabled={!serverConsent || analyzingSilences || busy || draftBusy}
                className="mt-3 rounded-lg border border-violet-300/30 bg-violet-500/20 px-4 py-2 text-sm font-semibold text-[var(--theme-purple)] disabled:opacity-50">
                {analyzingSilences ? 'Analizando pausas…' : 'Detectar pausas en servidor'}
              </button>
              {detectedSilences.length > 0 && (
                <div className="mt-3 space-y-2">
                  <p className="text-sm text-[var(--foreground)]">
                    {detectedSilences.length} pausas detectadas · {suggestedClips.length} cortes sugeridos
                    {omittedSuggestions > 0 ? ` · ${omittedSuggestions} intervalos omitidos por los límites` : ''}
                  </p>
                  <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto">
                    {detectedSilences.slice(0, 40).map((pause, index) => (
                      <button key={index} type="button"
                        onClick={() => seekAudio((pause.start + pause.end) / 2)}
                        className="rounded-md border border-[var(--border)] bg-[var(--theme-surface-muted)] px-2 py-1 text-xs text-[var(--theme-link)]">
                        Pausa {index + 1}: {formatTime(pause.start)}–{formatTime(pause.end)}
                      </button>
                    ))}
                  </div>
                  {detectedSilences.length > 40 && (
                    <p className="text-xs text-[var(--text-secondary)]">Se muestran las primeras 40 pausas. Navega el resto con la línea de tiempo.</p>
                  )}
                </div>
              )}
              {suggestedClips.length > 0 && (
                <div className="mt-3 space-y-2">
                  <p className="text-xs leading-5 text-[var(--theme-warning)]">
                    Las sugerencias pueden dividir frases o incluir la voz del intérprete original.
                    Aplicarlas reemplazará los segmentos actuales; los títulos e idiomas quedarán por revisar.
                  </p>
                  <button type="button" onClick={applySilenceSuggestions}
                    disabled={analyzingSilences || busy || draftBusy}
                    className="rounded-lg theme-action-primary px-4 py-2 text-sm font-bold">
                    Reemplazar con {suggestedClips.length} cortes sugeridos
                  </button>
                </div>
              )}
            </div>}
            </div>
            </div>
          </div>
        )}
      </section>
      {audio && duration > 0 && reviewCues.length > 0 && (
        <section id="studio-transcript-review" tabIndex={-1} aria-describedby="studio-cue-keyboard-help" hidden={activeGuideStage !== null && activeGuideStage !== 'transcript'} className={`scroll-mt-6 space-y-4 rounded-2xl border border-amber-400/25 bg-amber-400/5 p-5 ${activeGuideStage ? guidedStyles.enter : ''}`}>
          <h2 className="text-lg font-bold text-[var(--foreground)]">Seleccionar turnos de la transcripción</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Hay {reviewCues.length} turnos disponibles y {chosenCueIndices.length} seleccionados. Puedes seleccionar los turnos compatibles para edición sin el límite de un paquete publicable.
            Escucha cada turno, asigna su perfil y después pulsa «Aplicar». Los tiempos y el idioma no identifican por sí solos a quien habla.
            Tus cortes actuales no se reemplazan sin confirmación.
          </p>
          <div role="group" aria-label="Atajos de transcripción" className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--theme-panel)] p-3">
            <button type="button" onClick={focusCueShortcutSurface} disabled={busy || draftBusy || !focusedCue}
              className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40">Activar atajos de teclado</button>
            <button type="button" aria-pressed={cueAutoAdvance} onClick={() => { setCueAutoAdvance(previous => !previous); focusCueShortcutSurface(); }}
              className={`min-h-11 rounded-lg px-3 py-2 text-xs font-semibold ${cueAutoAdvance ? 'theme-action-primary' : 'theme-action-secondary'}`}>
              Avance automático: {cueAutoAdvance ? 'Activado' : 'Desactivado'} · R
            </button>
            <p id="studio-cue-keyboard-help" className="basis-full text-xs leading-5 text-[var(--text-secondary)]">
              W Cliente · A Hispanohablante · D Intérprete · S Sin asignar · E Escuchar · Enter Siguiente · Espacio Parar · R Avance automático · ↑/↓ Volumen (5 %) · ←/→ Audio (2 s). Los atajos funcionan durante la revisión; los campos de edición y los controles nativos conservan sus teclas.
            </p>
            {focusedCue && <span className="text-xs font-semibold text-[var(--foreground)]">Turno de teclado: {focusedCue.index + 1}</span>}
          </div>
          {overlappingSourceCues.size > 0 && <p role="status" aria-label="Solapamientos de origen" className="text-xs leading-5 text-[var(--theme-warning)]">
            {overlappingSourceCues.size} turnos se solapan en la transcripción original. Escucha las zonas marcadas aunque no estén seleccionadas; una selección compatible no garantiza que el audio esté libre de voces simultáneas.
          </p>}
          {acousticPendingCount>0 && <div role="region" aria-label="Revisión acústica pendiente" className="space-y-2 rounded-lg border border-amber-400/30 p-3">
            <p className="text-xs text-[var(--theme-warning)]">{acousticPendingCount} turnos con incertidumbre acústica · {acousticPendingIndices.length} seleccionados por revisar antes de aplicar. El RTTM no demuestra identidad ni separa audio simultáneo.</p>
            <button type="button" disabled={!acousticPendingIndices.length} onClick={()=>{const index=acousticPendingIndices[0];if(index===undefined)return;stopPreview();stopPairPreview();setCueSearch('');setShowOnlySelectedCues(false);setShowCueReviewAlertsOnly(false);setCueAlertFocus(null);setCuePage(Math.floor(index/CUES_PER_PAGE));setGuidedCueIndex(index);}} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">Revisar siguiente turno acústico seleccionado</button>
          </div>}
          <div role="group" aria-label="Estado y aplicación de la selección SRT" className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--theme-panel)] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" aria-label="Estado de selección SRT"
            className="min-w-0 flex-1 text-xs leading-5 text-[var(--foreground)]">
            {cueSelectionStatus.issue
              ? `Selección no válida: ${cueSelectionStatus.issue}`
              : `Audio seleccionado: ${formatTime(cueSelectionStatus.seconds)}. Verifica los roles antes de aplicar.`}
          </p>
          <button type="button" onClick={expandCueProject}
            disabled={chosenCueIndices.length >= cueSelectionLimit || busy || draftBusy}
            className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40">
            Completar selección editorial (hasta {STUDIO_MAX_EDITOR_SEGMENTS})
          </button>
          <button type="button" onClick={applyCueSelection}
            disabled={cueSelectionStatus.issue !== null || acousticPendingIndices.length>0}
            className="theme-action-primary min-h-11 rounded-lg px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40">
            Aplicar selección al editor ({chosenCueIndices.length})
          </button>
            </div>
          {activeSubtitleCue && (
            <div role="group" aria-label="Escucha activa de transcripción"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-2">
              <p role="status" className="min-w-0 flex-1 text-xs leading-5 text-[var(--foreground)]">
                Escuchando turno {activeSubtitleIndex + 1} · {formatTime(activeSubtitleCue.start)}–{formatTime(activeSubtitleCue.end)}
                {!visibleCueIndices.has(activeSubtitleIndex) && ' · Fuera de la página o filtro actual'}
              </p>
              <button type="button" onClick={stopPreview}
                className="theme-action-secondary min-h-11 rounded-md px-3 py-2 text-xs font-semibold">
                Detener escucha activa
              </button>
            </div>
          )}
          {(chosenCueIndices.length > 0 || showCueReviewAlertsOnly) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {chosenCueIndices.length > 0 && <p role="status" aria-label="Resumen de calidad de selección SRT"
                className="text-xs leading-5 text-[var(--theme-warning)]">
                Revisión rápida antes de aplicar: {cueReviewSummary.unknownSpeakers} sin hablante identificado
                {' · '}{cueReviewSummary.originalInterpreters} del intérprete original
                {' · '}{cueReviewSummary.unknownLanguages} con idioma pendiente (sin contar intérprete original)
                {' · '}{cueReviewSummary.languageMismatches} con idioma incompatible con el perfil
                {' · '}{cueReviewSummary.longCues} cortes de más de 1 minuto
                {' · '}{overlappingSelectedCues.length} turnos solapados
                {cueReviewSummary.sourceThirds !== null &&
                  <> · {cueReviewSummary.sourceThirds}/3 partes de la grabación representadas</>}.
                Escucha y confirma cada voz; estos datos se basan solo en etiquetas y tiempos.
              </p>}
              {(selectedCueReviewAlerts > 0 || showCueReviewAlertsOnly) && (
                <button type="button"
                  onClick={() => {
                    const nextAlertsOnly = !showCueReviewAlertsOnly;
                    setShowCueReviewAlertsOnly(nextAlertsOnly);
                    setCueAlertFocus(null);
                    setShowOnlySelectedCues(nextAlertsOnly || chosenCueIndices.length > 0);
                    setCueSearch('');
                    setCuePage(0);
                  }}
                  aria-pressed={showCueReviewAlertsOnly}
                  className="rounded border border-amber-300/30 px-3 py-1.5 text-xs font-semibold text-[var(--theme-warning)] hover:bg-amber-300/10">
                  {showCueReviewAlertsOnly
                    ? chosenCueIndices.length > 0 ? 'Volver a turnos seleccionados' : 'Mostrar todos los turnos'
                    : selectedCueReviewAlerts === 1 ? 'Revisar 1 turno con alerta' : `Revisar ${selectedCueReviewAlerts} turnos con alertas`}
                </button>
              )}
            </div>
          )}
          </div>
          {activeGuideStage === 'transcript' && <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-pressed={!guidedCueList} onClick={()=>setGuidedCueList(false)} className={`min-h-11 rounded-lg px-3 py-2 text-xs font-semibold ${guidedCueList?'theme-action-secondary':'theme-action-primary'}`}>Revisar un turno</button>
            <button type="button" aria-pressed={guidedCueList} onClick={()=>setGuidedCueList(true)} className={`min-h-11 rounded-lg px-3 py-2 text-xs font-semibold ${guidedCueList?'theme-action-primary':'theme-action-secondary'}`}>Ver lista de turnos</button>
            {guidedCueReview && <button type="button" aria-expanded={cueFiltersVisible} aria-controls="studio-guided-cue-filters" disabled={!filteredCueEntries.length} onClick={()=>setGuidedCueFiltersOpen(previous=>!previous)} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">{!filteredCueEntries.length?'Ajusta los filtros para continuar':cueFiltersVisible?'Ocultar filtros y selección':'Filtros y selección'}</button>}
            {guidedCueReview && <button type="button" aria-expanded={guidedCueLanesOpen} aria-controls="studio-guided-cue-lanes" onClick={()=>setGuidedCueLanesOpen(previous=>!previous)} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">{guidedCueLanesOpen?'Ocultar pistas y grupos':'Pistas y grupos de voz'}</button>}
            {guidedCueReview && (cueSearch || showOnlySelectedCues || showCueReviewAlertsOnly) && <span className="text-xs text-[var(--text-secondary)]">Filtros activos · {filteredCueEntries.length} de {reviewCues.length} turnos</span>}
          </div>}
          {guidedCueReview && focusedCue && <nav aria-label="Revisión individual de transcripción" className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--theme-panel)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm font-semibold text-[var(--foreground)]">Turno {focusedCue.index+1} · {focusedCuePosition+1} de {filteredCueEntries.length} visibles</p>
              <span className="text-xs text-[var(--text-secondary)]">{chosenCueIndices.includes(focusedCue.index)?'Incluido en selección':'Fuera de selección'}</span>
            </div>
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
              <button type="button" aria-label="Anterior turno de transcripción" disabled={focusedCuePosition<=0} onClick={()=>focusTranscriptCue(focusedCuePosition-1)} className="theme-action-secondary min-h-11 rounded-lg px-2 py-2 text-xs font-semibold disabled:opacity-40">Anterior</button>
              <label className="min-w-0"><span className="sr-only">Ir a turno de transcripción</span><select value={focusedCue.index} onChange={event=>{const index=filteredCueEntries.findIndex(entry=>entry.index===Number(event.currentTarget.value));if(index>=0)focusTranscriptCue(index);}} className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-2 text-xs text-[var(--theme-control-text)]">
                {(filteredCueEntries.length <= cueSelectionLimit ? filteredCueEntries : visibleCues).map(({index,cue})=><option key={index} value={index}>#{index+1} · {formatTime(cue.start)}–{formatTime(cue.end)}</option>)}
              </select></label>
              <button type="button" aria-label="Siguiente turno de transcripción" disabled={focusedCuePosition>=filteredCueEntries.length-1} onClick={()=>focusTranscriptCue(focusedCuePosition+1)} className="theme-action-primary min-h-11 rounded-lg px-2 py-2 text-xs font-semibold disabled:opacity-40">Siguiente</button>
            </div>
          </nav>}
          <div id="studio-guided-cue-filters" hidden={!cueFiltersVisible} className="space-y-3">
          <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--theme-panel)] p-2.5">
            <p id="studio-cue-search-help" className="text-xs leading-5 text-[var(--text-secondary)]">
              Elige un filtro rápido o busca texto, hablante o número. Los idiomas provienen de las etiquetas importadas; filtrar no modifica la selección.
            </p>
            <div role="group" aria-label="Filtros rápidos de transcripción" className="flex flex-wrap items-center gap-2">
              {[
                { label: 'Cliente', query: 'perfil: cliente' },
                { label: 'Hispanohablante', query: 'perfil: hispanohablante' },
                { label: 'Intérprete original', query: 'perfil: interprete' },
                { label: 'Sin perfil', query: 'perfil: sin perfil' },
                { label: 'Inglés (EN)', query: 'idioma: en' },
                { label: 'Español (ES)', query: 'idioma: es' },
                { label: 'Idioma pendiente', query: 'idioma: pendiente' },
              ].map(filter => (
                <button key={filter.query} type="button"
                  aria-pressed={cueSearch.trim().toLocaleLowerCase('es') === filter.query}
                  onClick={() => { setCueSearch(filter.query); setCueAlertFocus(null); setCuePage(0); }}
                  className={`min-h-11 rounded-md px-3 py-1.5 text-xs font-semibold ${cueSearch.trim().toLocaleLowerCase('es') === filter.query
                    ? 'theme-action-primary' : 'theme-action-secondary'}`}>
                  {filter.label}
                </button>
              ))}
              <button type="button" ref={resetCueFiltersButton}
                disabled={!cueSearch && !showOnlySelectedCues && !showCueReviewAlertsOnly}
                onClick={() => {
                  setCueSearch('');
                  setShowOnlySelectedCues(false);
                  setShowCueReviewAlertsOnly(false);
                  setCueAlertFocus(null);
                  setCuePage(0);
                }}
                className="theme-action-secondary min-h-11 rounded-md px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40">
                Restablecer filtros SRT
              </button>
            </div>
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input type="search" aria-label="Buscar turnos en transcripción"
              aria-describedby="studio-cue-search-help"
              value={cueSearch} placeholder="Buscar texto, perfil o número…"
              onChange={event => { setCueSearch(event.currentTarget.value); setCueAlertFocus(null); setCuePage(0); }}
              className="min-w-0 flex-1 rounded-md border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-2 py-1.5 text-[var(--theme-control-text)] placeholder:text-[var(--text-tertiary)]"/>
            <label className="flex shrink-0 items-center gap-1.5">
              <input type="checkbox" checked={showOnlySelectedCues}
                onChange={event => { setShowOnlySelectedCues(event.currentTarget.checked); setShowCueReviewAlertsOnly(false); setCueAlertFocus(null); setCuePage(0); }}
                className="h-4 w-4 accent-amber-400"/>
              Solo seleccionados
            </label>
            <button type="button"
              onClick={() => completeFilteredCueSelection(visibleCues.map(entry => entry.index))}
              disabled={visibleCues.length === selectedOnCuePage || chosenCueIndices.length >= cueSelectionLimit}
              className="rounded border border-amber-300/30 px-2 py-1 text-xs font-semibold text-[var(--theme-warning)] disabled:opacity-40">
              Completar con turnos compatibles de esta página
            </button>
            <button type="button" onClick={deselectVisibleCuePage}
              disabled={selectedOnCuePage === 0}
              className="min-h-11 rounded-md border border-[var(--theme-control-border)] px-2 py-1 text-xs font-semibold text-[var(--foreground)] disabled:opacity-40">
              Deseleccionar esta página ({selectedOnCuePage})
            </button>
            <button type="button" onClick={restoreBalancedCueSuggestion}
              disabled={reviewCues.length === 0}
              className="rounded border border-blue-300/30 px-2 py-1 text-xs font-semibold text-[var(--theme-link)] disabled:opacity-40">
              Recuperar propuesta equilibrada
            </button>
            <button type="button" onClick={clearCueSelection}
              disabled={chosenCueIndices.length === 0}
              className="rounded border border-[var(--border)] px-2 py-1 text-xs disabled:opacity-40">
              Limpiar selección SRT
            </button>
          </div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>
              {filteredCueEntries.length
                ? `Mostrando ${currentCuePage * CUES_PER_PAGE + 1}–${Math.min((currentCuePage + 1) * CUES_PER_PAGE, filteredCueEntries.length)} de ${filteredCueEntries.length} turnos`
                : 'Ningún turno coincide con los filtros'}
              {filteredCueEntries.length !== reviewCues.length ? ` · ${reviewCues.length} en origen` : ''}
            </span>
            <span className="text-xs tabular-nums text-[var(--text-secondary)]">
              {selectedOnCuePage}/{visibleCues.length} seleccionados en esta página
            </span>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Anterior página SRT"
                onClick={() => { setCueAlertFocus(null); setCuePage(Math.max(0, currentCuePage - 1)); }}
                disabled={currentCuePage === 0} className="rounded border border-[var(--border)] px-2 py-1 disabled:opacity-30">
                Anterior
              </button>
              <label className="flex items-center gap-1">
                Página
                <input type="number" aria-label="Página de intervenciones SRT"
                  min={1} max={pageCount} value={currentCuePage + 1}
                  onChange={event => {
                    const requested = Number(event.currentTarget.value);
                    if (Number.isSafeInteger(requested) && requested >= 1 && requested <= pageCount) {
                      setCueAlertFocus(null);
                      setCuePage(requested - 1);
                    }
                  }}
                  className="w-14 rounded border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-1 py-1 text-center text-xs text-[var(--theme-control-text)]"/>
                / {pageCount}
              </label>
              <button type="button" aria-label="Siguiente página SRT"
                onClick={() => { setCueAlertFocus(null); setCuePage(Math.min(pageCount - 1, currentCuePage + 1)); }}
                disabled={currentCuePage >= pageCount - 1}
                className="rounded border border-[var(--border)] px-2 py-1 disabled:opacity-30">
                Siguiente
              </button>
            </div>
          </div>
          </div>
          {showCueReviewAlertsOnly && filteredCueEntries.length > 0 && (
            <div role="group" aria-label="Navegación de alertas de transcripción"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] p-2">
              <p role="status" className="text-xs text-[var(--text-secondary)]">
                {alertPosition >= 0
                  ? `Alerta ${alertPosition + 1} de ${filteredCueEntries.length} · Turno ${filteredCueEntries[alertPosition].index + 1}`
                  : filteredCueEntries.length === 1 ? '1 turno con alerta en la vista actual' : `${filteredCueEntries.length} turnos con alertas en la vista actual`}
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={alertPosition <= 0}
                  onClick={() => navigateCueAlert(alertPosition - 1)}
                  className="theme-action-secondary min-h-11 rounded-md px-3 py-1 text-xs disabled:opacity-40">
                  Alerta anterior
                </button>
                <button type="button" disabled={alertPosition >= filteredCueEntries.length - 1}
                  onClick={() => navigateCueAlert(alertPosition < 0 ? currentCuePage * CUES_PER_PAGE : alertPosition + 1)}
                  className="theme-action-secondary min-h-11 rounded-md px-3 py-1 text-xs disabled:opacity-40">
                  {alertPosition < 0 ? currentCuePage > 0 ? 'Ir a primera alerta de esta página' : 'Ir a primera alerta' : 'Siguiente alerta'}
                </button>
                <button type="button" disabled={alertPosition < 0}
                  onClick={removeFocusedCueAlert}
                  className="theme-action-secondary min-h-11 rounded-md px-3 py-1 text-xs disabled:opacity-40">
                  Retirar de la selección y continuar
                </button>
              </div>
            </div>
          )}
          <div id="studio-guided-cue-lanes" hidden={guidedCueReview && !guidedCueLanesOpen} className="space-y-3">
          <StudioAcousticReview key={url} cues={reviewCues} duration={duration}
            getRevision={()=>subtitleImportRevision.current}
            onApply={(next,revision)=>{
              if (revision!==subtitleImportRevision.current) return;
              subtitleImportRevision.current+=1;
              setReviewCues(next);
              setNotice('Grupos acústicos añadidos a la revisión. Los turnos dudosos conservan su selección y requieren revisión individual. Los cortes aplicados no se modificaron.');
            }}
            onAssign={(group,label)=>{
              const result=assignAcousticGroupRole(reviewCues,group,label);
              if (!result.changed.length) return;
              subtitleImportRevision.current+=1;
              setReviewCues(result.cues);
              if (excludeInterpreter&&label==='Intérprete') {
                const removed=new Set(result.changed);
                setChosenCueIndices(previous=>previous.filter(i=>!removed.has(i)));
              }
              setNotice(result.changed.length+' turnos clasificados por grupo tras revisión. Confirma el idioma y los límites.');
            }}
            onListen={(cue,index)=>previewSubtitleCue(cue,index)}/>
          <StudioTranscriptLanes cues={reviewCues} visible={visibleCues} chosen={chosenCueIndices}
            activeIndex={activeSubtitleIndex} playhead={playhead} duration={duration}
            onListen={(cue,index)=>{setGuidedCueIndex(index);previewSubtitleCue(cue,index);focusCueShortcutSurface();}}/>
          </div>
          <div className={`${guidedCueReview?'':'max-h-80 overflow-y-auto'} space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3`}>
            {(guidedCueReview?(focusedCue?[focusedCue]:[]):visibleCues).map(({ cue, index }) => {
              const imported = classifyImportedSpeaker(cue.speaker);
              const profile = studioEditorialProfile(imported.speakerRole);
              return (
              <div key={index} id={`studio-srt-cue-${index}`} role="group" tabIndex={-1}
                aria-label={`Turno ${index + 1} de transcripción`}
                className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-lg border p-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] ${guidedCueReview?guidedStyles.enter:''} ${showCueReviewAlertsOnly && alertPosition >= 0 && cueAlertFocus?.index === index ? 'border-[var(--theme-link)] ring-1 ring-[var(--theme-link)]' : 'border-[var(--border)]'}`}>
                <label className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--theme-hover)]">
                  <input type="checkbox" checked={chosenCueIndices.includes(index)}
                    aria-label={`Seleccionar turno ${index + 1}`}
                    onChange={() => toggleCueSelection(index)}
                    onClick={event => { if (event.detail > 0) { setGuidedCueIndex(index); focusCueShortcutSurface(); } }}
                    className="size-5 shrink-0 accent-[var(--theme-link)]"/>
                </label>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[var(--theme-warning)]">
                    {index + 1} · {formatTime(cue.start)}–{formatTime(cue.end)} ·
                    {profile ? ` ${profile.label} · ${imported.language === 'unknown' ? 'Idioma por revisar' : imported.language.toUpperCase()}` : ` Hablante por revisar${imported.language !== 'unknown' ? ' · ' + imported.language.toUpperCase() + ' (etiqueta)' : ''}`}
                    {hasStudioProfileLanguageMismatch(imported.speakerRole, imported.language) && ' · Revisar idioma del perfil'}
                    {overlappingSelectedCues.includes(index) ? (
                      <span className="font-semibold text-[var(--theme-danger)]"> · Solapa otro turno seleccionado</span>
                    ) : overlappingSourceCues.has(index) && (
                      <span className="font-semibold text-[var(--theme-warning)]"> · Solapamiento de origen</span>
                    )}
                  </p>
                  <StudioTranscriptCueText text={cue.text} turnNumber={index + 1}/>
                  {cueAcousticGroup(cue) && <p className="mt-1 text-xs text-[var(--text-secondary)]">Grupo de origen: {cueAcousticGroup(cue)}</p>}
                  {cue.acousticReview && <div className="mt-2 space-y-2 rounded-md border border-amber-400/30 p-2">
                    <p className="text-xs text-[var(--theme-warning)]">{cue.acousticReview==='multiple-groups'?'Más de un grupo acústico intersecta este turno.':'Cobertura acústica insuficiente para atribuir este turno.'} Escucha el fragmento y confirma el perfil e idioma; si no es utilizable, puedes dejarlo fuera de la selección.</p>
                    <button type="button" disabled={imported.speakerRole==='unknown'||imported.language==='unknown'} onClick={()=>{subtitleImportRevision.current+=1;setReviewCues(previous=>previous.map((item,i)=>{if(i!==index)return item;const next={...item};delete next.acousticReview;return next;}));setNotice('Incertidumbre acústica revisada manualmente. No se modificaron los tiempos ni la selección.');}} className="theme-action-secondary min-h-11 rounded-md px-2 text-xs font-semibold disabled:opacity-50">He escuchado y revisado este turno</button>
                  </div>}
                  {<div role="group" aria-label={`Asignar perfil al turno ${index + 1}`} className="mt-2 flex flex-wrap gap-1.5">
                    {([
                      ['Cliente · en','Cliente (en)'],
                      ['Hispanohablante · es','Hispanohablante (es)'],
                      ['Intérprete original','Intérprete'],
                      ['Sin asignar',null],
                    ] as const).map(([label,value]) => <button key={label} type="button"
                      aria-pressed={value === 'Intérprete' ? imported.speakerRole === 'interpreter' : cue.speaker === value}
                      onClick={() => assignShortcutCueProfile(index,value === 'Intérprete' ? interpreterReviewLabel(cue.speaker) : value)}
                      className={`min-h-11 rounded-md px-2 text-xs font-semibold ${(value === 'Intérprete' ? imported.speakerRole === 'interpreter' : cue.speaker === value) ? 'theme-action-primary' : 'theme-action-secondary'}`}>{label} <kbd aria-hidden="true" className="ml-1 opacity-70">{value === 'Cliente (en)' ? 'W' : value === 'Hispanohablante (es)' ? 'A' : value === 'Intérprete' ? 'D' : 'S'}</kbd></button>)}
                  </div>}
                  {imported.speakerRole === 'interpreter' && <div role="group" aria-label={`Idioma del intérprete, turno ${index + 1}`} className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-[var(--text-secondary)]">Idioma hablado:</span>
                    {([['en','Inglés'],['es','Español'],['unknown','Por revisar']] as const).map(([language,label])=>
                      <button key={language} type="button" aria-pressed={imported.language===language}
                        onClick={()=>assignReviewCueProfile(index,interpreterReviewLabel(cue.speaker,language))}
                        className={`min-h-11 rounded-md px-2 text-xs font-semibold ${imported.language===language?'theme-action-primary':'theme-action-secondary'}`}>{label}</button>)}
                  </div>}
                  {imported.speakerRole === 'interpreter' && excludeInterpreter && <p className="mt-1 text-xs text-[var(--theme-warning)]">Intérprete original: excluido al aplicar mientras esté activa esa preferencia.</p>}
                </div>
                <button type="button" onClick={() => { setGuidedCueIndex(index); previewSubtitleCue(cue, index); focusCueShortcutSurface(); }}
                  aria-label={previewingId === `subtitle-${index}`
                    ? `Detener escucha de turno ${index + 1}`
                    : `Escuchar solo turno ${index + 1}`}
                  aria-pressed={previewingId === `subtitle-${index}`}
                  className="theme-action-secondary col-start-2 min-h-11 min-w-11 justify-self-start rounded-md px-3 py-2 text-xs font-semibold sm:col-start-auto">
                  {previewingId === `subtitle-${index}` ? 'Detener' : 'Escuchar turno'}
                </button>
              </div>
            ); })}
          </div>
        </section>
      )}
      {audio && duration > 0 && (
        <section hidden={activeGuideStage !== null && activeGuideStage !== 'source'} className="space-y-3 rounded-2xl border border-indigo-400/20 bg-indigo-400/5 p-5">
          <h2 className="text-lg font-bold text-[var(--foreground)]">Proyecto de edición</h2>
          <p className="text-sm leading-6 text-[var(--text-secondary)]">
            {localOnly
              ? 'Guarda los tiempos y perfiles sin subir el archivo. El proyecto se vincula a la fuente mediante tamaño, duración y SHA-256 de muestras: no es una verificación de todos sus bytes.'
              : 'Guarda los cortes y perfiles. El proyecto se verifica contra el MP3 original mediante SHA-256 completo.'}
            El JSON no contiene audio, video ni transcripción, pero sí títulos e instrucciones:
            protégelo si contienen información sensible. Un .md o un JSON exportado por HappyScribe
            no son proyectos de Audio Studio: importa primero el SRT/VTT, verifica las intervenciones
            y usa «Guardar proyecto JSON» aquí para crear un proyecto compatible.
          </p>
          {hasUnstoredDraftContext && (
            <p className="text-xs leading-5 text-[var(--theme-warning)]" aria-label="Contenido no incluido en el proyecto JSON">
              Atención: el JSON no guarda referencias privadas de transcripción, turnos SRT
              todavía sin aplicar, sugerencias sin confirmar ni el historial de «Deshacer».
              Aplica los cortes que necesites y conserva los SRT/VTT originales antes de abandonar el editor.
            </p>
          )}
          <div className="flex flex-wrap items-end gap-4">
            <button type="button" onClick={() => void saveDraft()}
              disabled={busy || draftBusy}
              className="rounded-xl border border-indigo-300/30 bg-indigo-500/20 px-4 py-2 text-sm font-semibold text-[var(--theme-purple)] disabled:opacity-50">
              {draftBusy ? 'Verificando proyecto…' : 'Guardar proyecto JSON'}
            </button>
            {hasActiveEditorWork && (
              <span className="text-xs text-[var(--theme-purple)]">Atajo: Ctrl/⌘+S · descarga local</span>
            )}
            <div className="space-y-2">
              <label className="block text-sm text-[var(--theme-purple)]">
                Abrir proyecto JSON de la grabación seleccionada
                <input type="file" accept=".json,application/json"
                  disabled={busy || draftBusy}
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void openDraftFile(file);
                  }}
                  className="mt-2 block w-full text-xs text-[var(--text-secondary)] disabled:opacity-50"/>
              </label>
              <div role="group" aria-label="Zona para recuperar proyecto JSON"
                onDragOver={event => {
                  if (!busy && !draftBusy) event.preventDefault();
                }}
                onDrop={event => {
                  event.preventDefault();
                  if (busy || draftBusy) return;
                  const files = event.dataTransfer?.files;
                  if (!files?.length) return;
                  if (files.length !== 1) {
                    setError('Arrastra un único archivo de proyecto JSON. Los proyectos múltiples no se pueden combinar.');
                    return;
                  }
                  // Reuse the same source fingerprint verification and explicit
                  // replacement confirmation as the file input above.
                  void openDraftFile(files[0]);
                }}
                className="rounded-lg border border-dashed border-indigo-300/30 bg-[var(--theme-panel)] px-3 py-2 text-xs text-[var(--theme-purple)]">
                O arrastra aquí un único proyecto JSON. Primero selecciona su grabación original.
                No se sube ningún archivo.
              </div>
            </div>
          </div>
        </section>
      )}
      </div>
      {audio && duration > 0 && (
        <section id="studio-turns" tabIndex={-1} hidden={!workspaceActive && !guidedEditing && !guidedFinishing} className={`min-w-0 scroll-mt-6 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-3 sm:p-4 ${workspaceActive ? 'space-y-2 lg:flex lg:h-[calc(100dvh-9rem)] lg:min-h-0 lg:flex-col lg:overflow-y-auto' : 'space-y-3'}`}>
          {workspaceActive && (
            <StudioWorkspaceHeader stage={workspaceTab} onStageChange={changeWorkspaceStage}
              onExit={exitWorkspace} exitRef={workspaceExit} navigationDisabled={guidedNavigationBlocked}/>
          )}
          {!workspaceActive && activeGuideStage === null && (
            <nav aria-label="Accesos rápidos del editor" className="flex flex-wrap gap-2">
              <a href="#studio-source" className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">Grabación</a>
              <a href={reviewCues.length ? '#studio-transcript-review' : '#studio-subtitles'} className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">Transcripción</a>
              {segments.length > 0 && <a href="#studio-export" className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">Ir a finalizar</a>}
            </nav>
          )}
          {(workspaceActive ? workspaceTab === 'edit' : guidedEditing) && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
            <h2 id="studio-turns-heading" tabIndex={-1} className="flex items-center gap-2 text-lg font-bold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]"><AudioLines size={20} /> Intervenciones ({segments.length}/{editorLimit})</h2>
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
              <input type="search" aria-label="Buscar intervenciones" value={segmentSearch}
                onChange={event => setSegmentSearch(event.currentTarget.value)}
                placeholder="Buscar cliente, hispanohablante o nota…"
                className="min-h-11 w-full min-w-0 rounded-lg sm:min-h-0 sm:w-48 border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-2 py-1.5 text-xs text-[var(--theme-control-text)] placeholder:text-[var(--text-tertiary)]"/>
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 sm:min-h-0 text-xs text-[var(--foreground)]">
                <input type="checkbox" checked={showPendingReview}
                  onChange={event => setShowPendingReview(event.currentTarget.checked)}
                  className="size-5 shrink-0 accent-[var(--theme-link)] sm:size-auto"/>
                {focusMode ? `Sin confirmar (${segments.length - confirmedIds.size})` : `Pendientes (${pendingReviewCount})`}
              </label>
              {visiblePendingTurns.length > 1 && (
                <button type="button" onClick={() => focusPendingTurn(-1)}
                  aria-label="Ir al pendiente anterior"
                  className="min-h-11 min-w-11 rounded-lg border sm:min-h-0 sm:min-w-0 border-cyan-400/30 px-3 py-1.5 text-xs font-semibold text-[var(--theme-info)] hover:bg-cyan-500/10">
                  Anterior pendiente
                </button>
              )}
              {visiblePendingTurns.length > 0 && (
                <button type="button" onClick={() => focusPendingTurn(1)}
                  aria-label="Ir al siguiente pendiente"
                  className="min-h-11 min-w-11 rounded-lg border sm:min-h-0 sm:min-w-0 border-cyan-400/30 px-3 py-1.5 text-xs font-semibold text-[var(--theme-info)] hover:bg-cyan-500/10">
                  Siguiente pendiente
                </button>
              )}
              <button type="button" onClick={() => {
                if (!focusMode && focusedTurn) setExpandedSegmentId(focusedTurn.segment.id);
                setFocusMode(previous => !previous);
                if (focusMode) { setImmersiveMode(false); setFocusBatchToolsOpen(false); }
              }}
                aria-pressed={focusMode}
                className="min-h-11 min-w-11 rounded-lg border sm:min-h-0 sm:min-w-0 border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--theme-link)]">
                {focusMode ? 'Volver a lista' : 'Modo enfoque'}
              </button>
              {!workspaceActive && (
                <button ref={workspaceEnter} type="button" onClick={() => {
                  if (focusedTurn) setExpandedSegmentId(focusedTurn.segment.id);
                  setFocusMode(true);
                  setWorkspaceTab('edit');
                  setImmersiveMode(true);
                }} className="theme-action-secondary min-h-11 min-w-11 rounded-lg sm:min-h-0 sm:min-w-0 px-3 py-1.5 text-xs font-semibold">
                  Abrir escritorio de edición
                </button>
              )}
              {!focusMode && (
                <button type="button" onClick={() => { preferenceEdits.current.compact = true; setCompactPreference(!compactRows); }}
                  aria-pressed={compactRows}
                  className="min-h-11 min-w-11 rounded-lg border sm:min-h-0 sm:min-w-0 border-[var(--border)] px-3 py-1.5 text-xs text-[var(--foreground)]">
                  {compactRows ? 'Vista detallada' : 'Vista compacta'}
                </button>
              )}
              {lastStructuralEdit && (
                <button type="button" onClick={undoLastStructuralEdit} disabled={busy || draftBusy || analyzingSilences}
                  aria-label={lastStructuralEdit.kind === 'exclusión'
                    ? 'Deshacer exclusión de intérpretes'
                    : lastStructuralEdit.kind === 'idiomas'
                      ? 'Deshacer asignación de idiomas'
                      : lastStructuralEdit.kind === 'hablantes'
                        ? 'Deshacer asignación de hablantes'
                      : lastStructuralEdit.kind === 'eliminación'
                        ? 'Deshacer eliminación de intervención'
                        : lastStructuralEdit.kind === 'adición VAD'
                          ? 'Deshacer adición de cortes VAD'
                          : lastStructuralEdit.kind === 'adición manual'
                            ? 'Deshacer adición manual'
                            : lastStructuralEdit.kind === 'importación de subtítulos'
                            ? 'Deshacer importación de subtítulos'
                            : lastStructuralEdit.kind === 'aplicación de pausas'
                              ? 'Deshacer aplicación de pausas'
                              : lastStructuralEdit.kind === 'apertura de proyecto'
                                ? 'Deshacer apertura de proyecto JSON'
                                : lastStructuralEdit.kind === 'ajuste de tiempos'
                                  ? 'Deshacer ajuste de tiempos'
                                  : lastStructuralEdit.kind === 'edición de intervención' ? 'Deshacer edición de intervención'
                                   : lastStructuralEdit.kind === 'recuperación de papelera' ? 'Deshacer recuperación de papelera'
                                   : 'Deshacer última división o unión'}
                  className="min-h-11 min-w-11 rounded-lg border sm:min-h-0 sm:min-w-0 border-amber-400/30 px-3 py-1.5 text-xs font-semibold text-[var(--theme-warning)] hover:bg-amber-400/10">
                  Deshacer {lastStructuralEdit.kind}
                </button>
              )}
              {nextStructuralEdit && <button type="button" onClick={redoLastStructuralEdit}
                disabled={busy || draftBusy || analyzingSilences} aria-label="Rehacer último cambio"
                className="theme-action-secondary min-h-11 min-w-11 rounded-lg sm:min-h-0 sm:min-w-0 px-3 py-1.5 text-xs font-semibold disabled:opacity-50">Rehacer {nextStructuralEdit.kind}</button>}
              {(history.past.length > 0 || history.future.length > 0) && <span className="text-xs text-[var(--text-secondary)]" title="Ctrl/Cmd+Z · Ctrl/Cmd+Shift+Z fuera de campos de texto">Historial: {history.past.length}/{STUDIO_HISTORY_LIMIT} · {history.future.length} para rehacer</span>}
              {!expandedEditor && <button type="button" onClick={() => { setExpandedEditor(true); setFocusMode(true); }}
                className="theme-action-secondary min-h-11 min-w-11 rounded-lg sm:min-h-0 sm:min-w-0 px-3 py-1.5 text-xs font-semibold">Ampliar editor a {STUDIO_MAX_EDITOR_SEGMENTS}</button>}
              {expandedEditor && <span className="text-xs text-[var(--text-secondary)]">Edición ampliada · publicación: {ROLEPLAY_MAX_SCENARIOS}</span>}
              <button type="button" onClick={addSegment} disabled={segments.length >= editorLimit}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg theme-action-primary sm:min-h-0 sm:w-auto px-3 py-1.5 text-sm font-semibold"><Plus size={16}/> Añadir fragmento</button>
            </div>
          </div>
          )}
          {segments.length > 0 && (workspaceActive ? workspaceTab === 'edit' : guidedEditing) && (
            <p role="status" aria-label="Resumen de revisión de intervenciones"
              className="text-xs text-[var(--text-secondary)]">
              Revisión de roles e idiomas: {reviewedCount}/{segments.length} sin pendientes ·
              {' '}{unidentifiedSpeakerCount} sin hablante · {unreviewedLanguageCount} con idioma por revisar
              {originalInterpreterCount > 0 &&
                <> · {originalInterpreterCount} del intérprete original por excluir</>}
            </p>
          )}
          {(workspaceActive ? workspaceTab === 'edit' : guidedEditing) && (segments.length > 0 || excludedTurns.length > 0) && (
            <div role="group" aria-label="Herramientas de revisión" className="flex min-w-0 shrink-0 flex-wrap items-center gap-1.5">
              {segments.length > 0 && <>
                <button type="button" aria-expanded={reviewCenterOpen} aria-controls="studio-review-center"
                  disabled={busy || draftBusy || analyzingSilences} onClick={() => toggleReviewTool('review')}
                  className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--theme-link)]">
                  Centro de revisión ({issueTurns.length})
                </button>
                {issueTurns.length > 0 && <button type="button" onClick={() => openReviewEntry(issueTurns[0].turn.id, issueTurns[0].findings[0]?.code)}
                  className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">Ir a primera incidencia</button>}
              </>}
              {focusMode && (segments.length > 0 || excludedTurns.length > 0) && (
                <button type="button" aria-expanded={timelineOpen} aria-controls="studio-focused-timeline"
                  disabled={busy || draftBusy || analyzingSilences} onClick={() => toggleReviewTool('timeline')}
                  className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--theme-link)]">
                  {timelineOpen ? 'Ocultar línea de tiempo' : 'Mostrar línea de tiempo'}
                </button>
              )}
              {excludedTurns.length > 0 && (
                <button type="button" aria-expanded={trashOpen} aria-controls="studio-editorial-trash" disabled={busy || draftBusy || analyzingSilences} onClick={() => toggleReviewTool('trash')}
                  className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--theme-link)]">Papelera editorial ({excludedTurns.length})</button>
              )}
              {segments.length > 0 && <span className="min-w-0 text-xs text-[var(--text-secondary)]">{issueTurns.length} con incidencias · {readyUnconfirmedCount} listas para confirmar</span>}
            </div>
          )}
          {workspaceActive && recoveryStatus && <p role="status" className="shrink-0 text-xs text-[var(--text-secondary)]">{recoveryStatus}</p>}
          {focusMode && segments.length > 0 && (workspaceActive ? workspaceTab === 'edit' : guidedEditing) && (
            <p role="status" aria-label="Confirmaciones editoriales" className="shrink-0 text-xs text-[var(--text-secondary)]">
              {confirmedIds.size}/{segments.length} intervenciones confirmadas en esta sesión. Los cambios requieren nueva revisión.
            </p>
          )}
          {focusMode && focusedTurn && (workspaceActive ? workspaceTab === 'edit' : guidedEditing) && (
            <StudioFocusNavigation visibleSegments={visibleSegments} focusedTurn={focusedTurn}
              focusIndex={focusIndex} totalTurns={segments.length} workspaceActive={workspaceActive}
              canConfirmFocused={canConfirmFocused} editingDisabled={busy || draftBusy || analyzingSilences}
              confirmed={confirmedIds.has(focusedTurn.segment.id)} focusedReviewIssue={focusedReviewIssue}
              sourceProfileCount={sourceProfilePreview?.eligibleIds.size ?? 0}
              sourceGroupSelected={Boolean(selectedSourceGroup && selectedSourceGroup === focusedTurn.segment.sourceSpeakerGroup)}
              onToggleSourceGroup={() => {
                const group = focusedTurn.segment.sourceSpeakerGroup;
                if (!group || busy || draftBusy || analyzingSilences) return;
                setSegmentSearch(selectedSourceGroup === group ? '' : 'grupo: ' + group);
              }}
              sourceProfilePreview={sourceProfilePreview ?? undefined}
              previewActive={previewingId === focusedTurn.segment.id || pairPreviewId === focusedTurn.segment.id}
              playhead={playhead} duration={duration}
              onFocusCard={() => focusStudioIntervention(focusedTurn.segment.id, !workspaceActive)}
              listenAfterConfirm={listenAfterConfirm} onListenAfterConfirmChange={setListenAfterConfirm}
              onSelect={selectFocusedTurn} onConfirm={confirmAndAdvance}
              onExclude={() => removeIntervention(focusedTurn.segment.id, true)}
              onApplyProfile={() => applySourceSpeakerProfile(focusedTurn.segment.id)}
              onPreview={() => previewSegment(focusedTurn.segment)}
              onPause={() => { stopPreview(); stopPairPreview(); }}
              onSkip={seconds => seekAudio((player.current?.currentTime ?? playhead) + seconds)}
              onSeek={seekAudio}
            />
          )}
          {globalReviewEntry && (workspaceActive ? workspaceTab === 'edit' : guidedEditing) && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--theme-surface-muted)] p-2">
              <span className="text-xs text-[var(--text-secondary)]">{segments.length - confirmedIds.size} pendientes fuera de los filtros.</span>
              <button type="button" disabled={busy || draftBusy || analyzingSilences}
                onClick={() => openReviewEntry(globalReviewEntry.turn.id, globalReviewEntry.findings[0]?.code)}
                className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">
                Continuar revisión del proyecto
              </button>
            </div>
          )}
          {focusMode && (workspaceActive ? workspaceTab === 'edit' : guidedEditing) && segments.length > 0 &&
            !issueTurns.length && !readyUnconfirmedCount && !reviewCues.length && (
            <button type="button" disabled={busy || draftBusy || analyzingSilences} onClick={openFinalization}
              className="theme-action-primary min-h-11 shrink-0 self-start rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50">
              Revisión completa · Ir a finalizar
            </button>
          )}
          <div ref={workspaceContent} className={workspaceActive ? 'min-h-0 space-y-3 lg:min-h-48 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain lg:pr-1' : 'space-y-3'}>
          {workspaceActive && error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-[var(--theme-danger)]">{error}</p>}
          {workspaceActive && notice && <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-[var(--theme-success)]">{notice}</p>}
          <div hidden={workspaceActive ? workspaceTab !== 'edit' : !guidedEditing} className={`space-y-3 ${activeGuideStage ? guidedStyles.enter : ''}`}>
          <div className={guidedDesk ? guidedStyles.editorContainer : undefined}>
          <div className={guidedDesk ? guidedStyles.editorGrid : 'space-y-3'}>
          <div className={guidedDesk ? guidedStyles.activePane+' min-w-0 space-y-3' : 'space-y-3'}>
          {/* Keep the active card next to listening and confirmation; supporting tools follow. */}
          {focusMode && firstConflict && (
            <div role="group" aria-label="Solapamientos de la intervención activa" className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-2">
              <p className="min-w-0 flex-1 text-xs text-[var(--theme-warning)]">
                {focusedConflicts.length} {focusedConflicts.length === 1 ? 'intervención en conflicto' : 'intervenciones en conflicto'} · #{firstConflict.number}
                {Number.isFinite(firstConflict.seconds) && firstConflict.seconds > 0 ? ` · ${firstConflict.seconds.toFixed(3)} s superpuestos` : ''}
              </p>
              <button type="button" disabled={busy || draftBusy || analyzingSilences}
                onClick={() => openReviewEntry(firstConflict.turn.id, 'overlap')}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">
                Revisar conflicto #{firstConflict.number}
              </button>
            </div>
          )}
          {focusMode && renderInterventionCards()}
          </div>
          <div className={guidedDesk ? guidedStyles.toolsPane+' min-w-0 space-y-3' : 'space-y-3'}>
          {guidedDesk && <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--theme-surface-muted)] p-2">
            <div className="min-w-0"><p className="text-sm font-semibold text-[var(--foreground)]">Herramientas de edición</p><p className="text-xs text-[var(--text-secondary)]">{issueTurns.length} incidencias · {sourceGroups.length} grupos de voz</p></div>
            <button type="button" aria-expanded={toolsVisible} aria-controls="studio-guided-tools" className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold" onClick={()=>{
              if(toolsVisible){setGuidedToolsOpen(false);setTimelineOpen(false);setReviewCenterOpen(false);setTrashOpen(false);setFocusBatchToolsOpen(false);}
              else setGuidedToolsOpen(true);
            }}>{toolsVisible?'Plegar herramientas':'Abrir herramientas'}</button>
          </div>}
          <div id="studio-guided-tools" hidden={guidedDesk && !toolsVisible} className="space-y-3">
          {focusMode && timelineOpen && (segments.length > 0 || excludedTurns.length > 0) && (
            <div id="studio-focused-timeline" tabIndex={-1} className="scroll-mt-4 focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]">
              <FocusTimeline duration={duration} playhead={playhead} active={segments}
                excluded={excludedTimelineTurns} selectedId={focusedTurn?.segment.id}
                onSeek={seconds => { stopPreview(); stopPairPreview(); seekAudio(seconds); }}
                onSelect={(id, excluded) => {
                  if (excluded) {
                    if (guidedDesk) showGuidedReviewTool('trash');
                    else { setTrashOpen(true); setReviewCenterOpen(false); }
                    setNotice('Corte excluido localizado. Continúa en la papelera para recuperarlo si lo necesitas.');
                  } else {
                    setTrashOpen(false);
                    setReviewCenterOpen(false);
                    setSegmentSearch('');
                    setShowPendingReview(false);
                    selectFocusedTurn(id);
                  }
                }}/>
            </div>
          )}
          {reviewCenterOpen && segments.length > 0 && (
            <section id="studio-review-center" tabIndex={-1} aria-label="Centro de revisión editorial" className="scroll-mt-4 focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)] space-y-2 rounded-lg border border-[var(--border)] p-3">
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Incidencias de todo el proyecto</h3>
              <p className="text-xs text-[var(--text-secondary)]">Incluye intervenciones ocultas por búsqueda o filtros. No modifica los cortes ni confirma automáticamente las voces.</p>
              <label className="block text-xs text-[var(--text-secondary)]">Tipo de incidencia
                <select value={reviewCategory} onChange={event => setReviewCategory(event.currentTarget.value as typeof reviewCategory)}
                  className="mt-1 block w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                  <option value="all">Todas las incidencias ({issueTurns.length})</option>
                  {reviewCategories.map(category => <option key={category.code} value={category.code}>{category.label} ({issueTurns.filter(item => item.findings.some(finding => finding.code === category.code)).length})</option>)}
                  <option value="unconfirmed">Listas para confirmar ({readyUnconfirmedCount})</option>
                </select>
              </label>
              <div className="max-h-64 space-y-2 overflow-y-auto">
                {reviewEntries.length === 0 && <p className="text-xs text-[var(--text-secondary)]">No hay intervenciones en esta categoría.</p>}
                {reviewEntries.map(entry => <div key={entry.turn.id} className="rounded-md border border-[var(--border)] p-2">
                  <button type="button" onClick={() => openReviewEntry(entry.turn.id)}
                    aria-label={'Revisar intervención ' + entry.number}
                    className="w-full break-words text-left text-sm font-semibold text-[var(--theme-link)]">
                    #{entry.number} · {entry.turn.title}
                  </button>
                  <p className="text-xs text-[var(--text-secondary)]">{formatTime(entry.turn.start)}–{formatTime(entry.turn.end)}</p>
                  {entry.findings.length ? <ul className="mt-2 space-y-2">
                    {entry.findings.map(finding => <li key={finding.code} className="flex flex-wrap items-center gap-2 rounded-md bg-[var(--theme-surface-muted)] p-2">
                      <span className="min-w-0 flex-1 break-words text-xs text-[var(--theme-warning)]">{finding.message}</span>
                      <button type="button" disabled={busy || draftBusy || analyzingSilences}
                        aria-label={reviewActionLabels[finding.code] + ' de intervención ' + entry.number}
                        onClick={() => openReviewEntry(entry.turn.id, finding.code)}
                        className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold">{reviewActionLabels[finding.code]}</button>
                    </li>)}
                  </ul> : <p className="text-xs text-[var(--text-secondary)]">Sin incidencias detectadas; requiere revisión humana.</p>}
                </div>)}
              </div>
            </section>
          )}
          {trashOpen && excludedTurns.length > 0 && <section id="studio-editorial-trash" tabIndex={-1} aria-label="Intervenciones excluidas" className="scroll-mt-4 focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)] space-y-2 rounded-lg border border-[var(--border)] p-3">
            <h3 className="text-sm font-semibold text-[var(--foreground)]">Intervenciones excluidas</h3>
            <p className="text-xs text-[var(--text-secondary)]">No forman parte del roleplay publicable. Recupera un corte si es compatible con los tiempos actuales. El respaldo local opcional conserva la papelera (hasta 100 cortes) sin referencias privadas. Si un corte es inválido o el respaldo supera su tamaño máximo, se conserva el último respaldo válido.</p>
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {excludedTurns.map(({ turn }) => {
                const issue = restoreExcludedIssue(turn, segments, duration, editorLimit);
                return <div key={turn.id} className="rounded-md border border-[var(--border)] p-2">
                  <p className="break-words text-sm font-medium text-[var(--foreground)]">{turn.title}</p>
                  <p className="text-xs text-[var(--text-secondary)]">{formatTime(turn.start)}–{formatTime(turn.end)} · {turn.language.toUpperCase()}</p>
                  {issue && <p className="text-xs text-[var(--theme-warning)]">{issue}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={Boolean(issue) || busy || draftBusy || analyzingSilences} onClick={() => restoreExcluded(turn.id)}
                      aria-label={'Recuperar ' + turn.title} className="theme-action-secondary rounded-lg px-3 py-2 text-xs disabled:opacity-50">Recuperar</button>
                    <button type="button" disabled={busy || draftBusy || analyzingSilences} onClick={() => discardExcluded(turn.id)}
                      aria-label={'Eliminar definitivamente ' + turn.title} className="rounded-lg px-3 py-2 text-xs text-[var(--theme-danger)]">Eliminar definitivamente</button>
                  </div>
                </div>;
              })}
            </div>
          </section>}
          {focusMode && (sourceGroups.length > 0 || pendingSpeakerIds.length > 1 ||
            profileLanguagePendingIds.length > 0 || pendingLanguageIds.length > 1 || focusBatchToolsOpen) && (
            <button type="button" aria-expanded={focusBatchToolsOpen} aria-controls="studio-focus-batch-tools"
              onClick={() => setFocusBatchToolsOpen(previous => !previous)}
              className="theme-action-secondary flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-semibold">
              <span>{focusBatchToolsOpen ? 'Ocultar herramientas agrupadas' : 'Mostrar herramientas agrupadas'}</span>
              <span className="text-xs font-normal">{sourceGroups.length} grupos de voz · {pendingSpeakerIds.length} sin perfil visibles</span>
            </button>
          )}
          <div id="studio-focus-batch-tools" hidden={focusMode && !focusBatchToolsOpen} className={focusMode && !focusBatchToolsOpen ? 'hidden' : 'space-y-3'}>
          {focusMode && focusBatchToolsOpen && !sourceGroups.length && pendingSpeakerIds.length <= 1 &&
            !profileLanguagePendingIds.length && pendingLanguageIds.length <= 1 && (
            <p className="text-xs text-[var(--text-secondary)]">No hay acciones agrupadas disponibles para esta selección.</p>
          )}
          {sourceGroups.length > 0 && (
            <section aria-label="Grupos de voz" className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-panel)] p-3">
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Grupos de voz</h3>
              <p className="text-xs text-[var(--text-secondary)]">Filtra por etiqueta de origen. Escucha una intervención y asigna su perfil; en modo enfoque puedes aplicarlo a otras intervenciones visibles compatibles. No son identidades verificadas.</p>
              <label className="block text-xs font-semibold text-[var(--foreground)]">Etiqueta de voz
                <select value={selectedSourceGroup ?? ''} onChange={event => setSegmentSearch(event.currentTarget.value ? 'grupo: ' + event.currentTarget.value : '')}
                  className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] px-3 text-sm text-[var(--theme-control-text)]">
                  <option value="">Todos los grupos</option>
                  {sourceGroups.map(group => <option key={group.id} value={group.id}>{group.id} · {group.count} intervenciones · {group.pending} con perfil o idioma pendiente</option>)}
                </select>
              </label>
            </section>
          )}
          {pendingSpeakerIds.length > 1 && (
            <section aria-label="Clasificación rápida de perfiles" className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Clasificación rápida</h3>
              <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-xs text-[var(--text-secondary)]">
                {pendingSpeakerIds.length} intervenciones visibles sin hablante. Se respetarán los perfiles revisados y los filtros actuales.
              </span>
              <button type="button" disabled={!pendingClientIds.length} onClick={() => setSpeakerForPendingTurns('doctor', pendingClientIds)}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">
                Cliente · EN ({pendingClientIds.length})
              </button>
              <button type="button" disabled={!pendingSpanishIds.length} onClick={() => setSpeakerForPendingTurns('patient', pendingSpanishIds)}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50">
                Hispanohablante · ES ({pendingSpanishIds.length})
              </button>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">Solo se asignan turnos sin perfil e idioma compatible. Clasifica al intérprete original individualmente para evitar exclusiones accidentales.</p>
            </section>
          )}
          {(profileLanguagePendingIds.length > 0 || pendingLanguageIds.length > 1) && (
            <section aria-label="Idiomas pendientes" className="space-y-2 rounded-lg border border-[var(--border)] p-3">
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Completar idiomas pendientes</h3>
              <p className="text-xs text-[var(--text-secondary)]">Completa solo idiomas desconocidos. Los idiomas incompatibles requieren escuchar el fragmento y corregir su perfil individualmente.</p>
            {profileLanguagePendingIds.length > 0 && (
              <button type="button" onClick={() => applyProfileLanguagePattern(profileLanguagePendingIds)}
                className="rounded-lg theme-action-primary px-3 py-2 text-xs font-semibold">
                Completar cliente EN / hispanohablante ES ({profileLanguagePendingIds.length} pendientes visibles)
              </button>
            )}
          {pendingLanguageIds.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--theme-surface-muted)] px-3 py-2">
              <span className="mr-auto text-xs text-[var(--text-secondary)]">
                {pendingLanguageIds.length} intervenciones visibles sin idioma ni perfil. Solo se cambiarán las que aparecen con los filtros actuales.
              </span>
              <button type="button" onClick={() => setLanguageForPendingTurns('en', pendingLanguageIds)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--theme-link)] hover:bg-blue-500/10">
                Marcar pendientes como inglés
              </button>
              <button type="button" onClick={() => setLanguageForPendingTurns('es', pendingLanguageIds)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--theme-link)] hover:bg-blue-500/10">
                Marcar pendientes como español
              </button>
            </div>
          )}

            </section>
          )}
          </div>
          <details className="space-y-3 rounded-lg border border-teal-400/20 bg-teal-400/5 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-[var(--theme-info)]">
              Protocolos de interpretación consecutiva (opcional)
            </summary>
            <p className="text-xs leading-5 text-[var(--text-secondary)]">
              Plantillas opcionales de apertura, petición de repetición y cierre.
              Solo se insertan en las instrucciones de la intervención que elijas;
              no crean audios ni respuestas modelo. El participante podrá leerlas al abrir «Ver guión».
              Evita incluirlas en evaluaciones sin ayuda si revelarían la respuesta.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm text-[var(--foreground)]">Protocolo
                <select value={protocolKind}
                  onChange={event => setProtocolKind(event.currentTarget.value as StudioProtocolKind)}
                  className="mt-1 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                  <option value="opening">Apertura</option>
                  <option value="repetition">Pedir repetición / aclaración</option>
                  <option value="closing">Cierre</option>
                </select>
              </label>
              <label className="text-sm text-[var(--foreground)]">Idioma del protocolo
                <select value={protocolLanguage}
                  onChange={event => { preferenceEdits.current.protocolLanguage = true; setProtocolLanguage(event.currentTarget.value as StudioProtocolLanguage); }}
                  className="mt-1 w-full rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-control-bg)] p-2 text-[var(--theme-control-text)]">
                  <option value="en">Inglés</option>
                  <option value="es">Español</option>
                </select>
              </label>
            </div>
          </details>
          <details className="space-y-3 rounded-lg border border-[var(--border)] p-2">
            <summary className="cursor-pointer text-sm font-semibold text-[var(--foreground)]">Guía de interpretación y ayuda de clasificación</summary>
          <section aria-label="Flujo de interpretación médica" className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Flujo médico bilingüe</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">El participante inicia con el protocolo en ambos idiomas. Conserva las voces del médico y paciente; el nuevo intérprete realiza las traducciones.</p>
            </div>
            <ol className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-5">
              {[
                ['Apertura · EN + ES', 'Intérprete participante'],
                ['Médico · EN', 'Conservar audio'],
                ['Interpretación · ES', 'Respuesta del participante'],
                ['Paciente · ES', 'Conservar audio'],
                ['Interpretación · EN', 'Respuesta del participante'],
              ].map(([title, detail]) => (
                <li key={title} className="rounded-lg border border-[var(--border)] bg-[var(--theme-panel)] p-2">
                  <span className="block font-semibold text-[var(--foreground)]">{title}</span>
                  <span className="mt-1 block text-[var(--text-secondary)]">{detail}</span>
                </li>
              ))}
            </ol>
            <p className="text-xs text-[var(--text-secondary)]">Repite el ciclo según la grabación. Excluye las traducciones y la apertura del intérprete original; no se identifica una voz por su posición en la secuencia.</p>

          </section>
          </details>
          </div>
          </div>
          <div className={guidedDesk ? guidedStyles.statusPane+' min-w-0 space-y-3' : 'space-y-3'}>
          {originalInterpreterCount > 0 && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-xs text-[var(--theme-warning)]">
              <p>
                {originalInterpreterCount} {originalInterpreterCount === 1 ? 'turno identificado' : 'turnos identificados'}
                {' '}como intérprete original. Excluye esos fragmentos antes de exportar el roleplay.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy || draftBusy || analyzingSilences}
                  onClick={() => {
                    setReviewCategory('interpreter');
                    if (guidedDesk) showGuidedReviewTool('review');
                    else { setReviewCenterOpen(true); setTrashOpen(false); }
                  }}
                  className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 font-semibold disabled:opacity-50">
                  Revisar intervenciones del intérprete
                </button>
                <button type="button" disabled={busy || draftBusy || analyzingSilences} onClick={excludeOriginalInterpreterTurns}
                  className="min-h-11 rounded-lg border border-amber-300/40 px-3 py-2 font-semibold text-[var(--theme-warning)] hover:bg-amber-400/10 disabled:opacity-50">
                  Excluir {originalInterpreterCount} {originalInterpreterCount === 1 ? 'intervención' : 'intervenciones'} del intérprete
                </button>
              </div>
            </div>
          )}
          {segments.length > 0 && (
            <p className="text-xs text-[var(--text-secondary)]">
              Cursor: <span className="font-medium text-[var(--theme-info)]">{formatTime(playhead)}</span>.
              {' '}«Dividir» corta en el cursor cuando está dentro del turno; fuera de él usa el punto medio.
              {' '}«Unir» combina turnos compatibles. Si están separados por más de 2 s,
              crea un único MP3 sin la pausa al exportar localmente el proyecto v2.
            </p>
          )}
          {segments.length === 0 && <p className="text-sm text-[var(--text-secondary)]">Añade una intervención, define inicio y final en segundos y comprueba su título.</p>}
          {segments.length > 0 && visibleSegments.length === 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]">
              <span>{showPendingReview && focusMode && confirmedIds.size === segments.length
                ? 'Todas las intervenciones están confirmadas en esta sesión.'
                : showPendingReview && !focusMode && pendingReviewCount === 0
                  ? 'Todas las intervenciones tienen hablante e idioma revisados.'
                  : 'No hay intervenciones que coincidan con los filtros.'}</span>
              {(showPendingReview || segmentSearch) && (
                <button type="button" onClick={() => { setShowPendingReview(false); setSegmentSearch(''); }}
                  className="rounded-md border border-[var(--border)] px-2 py-1 text-[var(--theme-link)]">Limpiar filtros</button>
              )}
            </div>
          )}
          {!focusMode && segments.length >= 6 && (
            <p className="text-xs text-[var(--text-secondary)]">
              {visibleSegments.length} de {segments.length} turnos. Identifica hablante e idioma
              en la fila compacta; abre «Editar» para ajustar tiempos e instrucciones.
            </p>
          )}
          {!focusMode && renderInterventionCards()}
          </div>
          </div>
          </div>
          </div>
          <div id="studio-export" tabIndex={-1} hidden={workspaceActive ? workspaceTab !== 'finish' : !guidedFinishing} className={`scroll-mt-6 space-y-3 ${activeGuideStage ? guidedStyles.enter : ''}`}>
          {!workspaceActive && segments.length > 0 && <nav aria-label="Volver a edición" className="flex flex-wrap gap-2">
            <a href="#studio-turns" className="theme-action-secondary inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-xs font-semibold">Volver a intervenciones</a>
          </nav>}
          {guidedFinalizing && <StudioFinalizationSteps active={finalStep} hasPackage={Boolean(readyAssignment)} disabled={busy || draftBusy || analyzingSilences}
            issues={issueTurns.length} pending={readyUnconfirmedCount} hasPendingTranscript={reviewCues.length>0} onChange={goFinalStep}/>}
          {guidedFinalizing && <h3 key={finalStep} ref={finalStepHeading} tabIndex={-1} className={guidedStyles.enter+' text-lg font-semibold text-[var(--foreground)]'}>{finalStep==='quality'?'Revisar calidad del proyecto':finalStep==='prepare'?'Preparar los cortes del roleplay':'Paquete listo para asignar'}</h3>}
          {!workspaceActive && error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-[var(--theme-danger)]">{error}</p>}
          {!workspaceActive && notice && <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-[var(--theme-success)]">{notice}</p>}
          {audio && invalidatedPackageSource === audio && !readyAssignment && !busy && (
            <div role="status" aria-label="Vigencia del paquete" className="rounded-lg border border-[var(--theme-control-border)] bg-[var(--theme-surface-muted)] p-3 text-sm text-[var(--theme-warning)]">
              <p className="font-semibold">El paquete anterior ya no está disponible.</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">La grabación y las intervenciones se conservan. Revisa los cambios y prepara un paquete nuevo antes de continuar a asignación.</p>
            </div>
          )}
          <div hidden={guidedFinalizing && finalStep!=='quality'} className={`space-y-3 ${guidedFinalizing?guidedStyles.enter:''}`}>
          {segments.length > 0 && (
            <section aria-label="Calidad antes de publicar" className="space-y-3 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-panel)] p-3">
              <h3 className="text-base font-semibold text-[var(--foreground)]">Calidad antes de publicar</h3>
              <p className="text-xs text-[var(--text-secondary)]">Resumen de todas las intervenciones del proyecto, independientemente de los filtros y de la parte elegida.</p>
              <div className="grid grid-cols-3 gap-2" role="status" aria-label="Estado de calidad del proyecto">
                <div className="min-w-0 rounded-lg bg-[var(--theme-surface-muted)] p-2">
                  <p className="text-xl font-bold tabular-nums text-[var(--theme-warning)]">{issueTurns.length}</p>
                  <p className="break-words text-xs text-[var(--foreground)]">Con incidencias</p>
                </div>
                <div className="min-w-0 rounded-lg bg-[var(--theme-surface-muted)] p-2">
                  <p className="text-xl font-bold tabular-nums text-[var(--theme-info)]">{readyUnconfirmedCount}</p>
                  <p className="break-words text-xs text-[var(--foreground)]">Por confirmar</p>
                </div>
                <div className="min-w-0 rounded-lg bg-[var(--theme-surface-muted)] p-2">
                  <p className="text-xl font-bold tabular-nums text-[var(--theme-success)]">{confirmedIds.size}</p>
                  <p className="break-words text-xs text-[var(--foreground)]">Confirmadas</p>
                </div>
              </div>
              {issueTurns.length > 0 ? (
                <p className="text-xs text-[var(--theme-warning)]">Corrige las incidencias antes de preparar los cortes afectados.</p>
              ) : readyUnconfirmedCount > 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">Sin incidencias detectadas. Escucha las intervenciones pendientes antes de confirmar.</p>
              ) : (
                <p className="text-xs font-semibold text-[var(--theme-success)]">Todas las intervenciones están confirmadas y sin incidencias detectadas.</p>
              )}
              <div className="flex flex-wrap gap-2">
                {issueTurns.length > 0 && <button type="button" disabled={busy || draftBusy || analyzingSilences}
                  onClick={() => openReviewEntry(issueTurns[0].turn.id, issueTurns[0].findings[0]?.code)}
                  className="theme-action-primary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Corregir primera incidencia</button>}
                {readyUnconfirmedCount > 0 && <button type="button" disabled={busy || draftBusy || analyzingSilences}
                  onClick={() => openReviewEntry(readyUnconfirmed[0].turn.id)}
                  className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Revisar primera sin confirmar</button>}
                {(issueTurns.length > 0 || readyUnconfirmedCount > 0) && <button type="button" disabled={busy || draftBusy || analyzingSilences}
                  onClick={() => {
                    revealGuidedStage('edit');
                    setWorkspaceTab('edit');
                    setReviewCategory(issueTurns.length > 0 ? 'all' : 'unconfirmed');
                    if (activeGuideStage !== null && !workspaceActive) {
                      setFocusMode(true);
                      showGuidedReviewTool('review');
                    } else {
                      setTrashOpen(false);
                      setReviewCenterOpen(true);
                      setReviewCenterRequested(true);
                    }
                  }}
                  className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Ver todas las pendientes</button>}
              </div>
              <p className="text-xs text-[var(--text-secondary)]">Esta revisión es editorial; la preparación del paquete mantiene sus validaciones independientes.</p>
            </section>
          )}
          {segments.length > 0 && !sourceRequiresLocal && !hasCompound && (
            <StudioConsecutivePreview
              editorial
              sourceUrl={url}
              sourceDuration={duration}
              segments={segments}
              interruptRevision={editorPlaybackRevision}
              enabled={(workspaceActive ? workspaceTab === 'finish' : guidedFinishing) && (!guidedFinalizing || finalStep==='quality')}
              onStart={pauseEditorialAudio}
            />
          )}
          {hasCompound && !sourceRequiresLocal && (
            <p className="text-xs text-[var(--theme-warning)]">
              El simulador consecutivo de intervalos continuos está deshabilitado para proyectos compuestos.
              Utiliza «Escuchar unido» para revisar cada unión física antes de generar el ZIP local.
            </p>
          )}
          {guidedFinalizing && reviewCues.length>0 && <button type="button" disabled={guidedNavigationBlocked} onClick={()=>{if(guidedNavigationBlocked)return;if(workspaceActive)setImmersiveMode(false);goGuidedStage('transcript');}} className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Revisar selección de transcripción pendiente</button>}
          </div>
          <div hidden={guidedFinalizing && finalStep!=='prepare'} className={`space-y-3 ${guidedFinalizing?guidedStyles.enter:''}`}>
          {segments.length > 0 && <section aria-label="Conservar proyecto antes de asignar" className="space-y-2 rounded-xl border border-[var(--theme-control-border)] bg-[var(--theme-panel)] p-3">
            <h3 className="text-sm font-semibold text-[var(--foreground)]">Conservar proyecto antes de asignar</h3>
            <p className="text-xs text-[var(--text-secondary)]">Guarda el proyecto maestro y conserva la grabación original para continuar con otras partes. El JSON no incluye el audio, la transcripción privada ni el historial de deshacer.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || draftBusy || analyzingSilences} onClick={() => void saveDraft()}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Guardar proyecto maestro (JSON)</button>
              {recoveryEnabled && <button type="button" disabled={busy || draftBusy || analyzingSilences} onClick={() => { flushRecovery.current?.(); }}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Actualizar respaldo local ahora</button>}
              {canResumeRecovery && <button type="button" disabled={recoveryBlocked || recoveryVerifying} onClick={resumeRecovery}
                className="theme-action-secondary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold">Reanudar respaldo del proyecto actual</button>}
            </div>
            <p role="status" aria-label="Respaldo antes de asignar" className="text-xs text-[var(--text-secondary)]">{recoveryStatus || (recoveryEnabled ? 'Guardado local activo.' : 'Guardado local no activo. Conserva el JSON antes de salir.')}</p>
          </section>}
          </div>
          <div hidden={guidedFinalizing && finalStep==='quality'} className="space-y-3">
          {segments.length > 0 && <StudioTopicPicker value={editorialTopic} onChange={selection => {
            editorialMetadataRevision.current += 1;
            setEditorialTopic(selection);
          }} disabled={busy || draftBusy || analyzingSilences}/>}
          <StudioFinalizationPanel
            guidedStep={guidedFinalizing && finalStep!=='quality' ? finalStep : undefined}
            segmentCount={segments.length} expandedEditor={expandedEditor}
            publicationPlan={publicationPlan} currentWavPlan={currentWavPlan} selectedPublicationPart={selectedPublicationPart}
            hasAudio={Boolean(audio)} duration={duration} sourceRequiresLocal={sourceRequiresLocal} hasCompound={hasCompound}
            allowServerZipExport={allowServerZipExport} localOnly={localOnly} wavSource={wavSource}
            localMp3Eligible={localMp3Eligible} convertedMp3Bytes={convertedMp3 && convertedMp3.original === audio ? convertedMp3.wav.size : null}
            busy={busy} draftBusy={draftBusy} analyzingSilences={analyzingSilences}
            preparationProgress={preparationProgress} onCancelPreparation={cancelPreparation}
            activeProductionKeys={activeProductionKeys} readyAssignment={readyAssignment ? { token: readyAssignment.token, partKey: readyAssignment.partKey } : null}
            onSelectPart={setPublicationPartKey} onSaveDraft={() => void saveDraft()}
            onDownloadPart={() => { if (selectedPublicationPart) void exportPackage(selectedPublicationPart, 'plan'); }}
            onChangeMode={mode => {
              subtitleImportRevision.current += 1;
              draftOperationRevision.current += 1;
              exportRevision.current += 1;
              exportAbort.current?.abort();
              exportAbort.current = null;
              setBusy(false);
              setPreparationProgress(null);
              setDraftBusy(false);
              setAssignmentPackage(null);
              setPublicationPartKey('');
              setAllowServerZipExport(mode === 'server');
              setError('');
              setNotice(mode === 'server' ? 'Modo servidor seleccionado: al exportar, el MP3 se enviará para generar el ZIP.' : 'Modo local: prepara los cortes en el navegador si el formato es compatible o guarda el JSON para usar el exportador de escritorio.');
            }}
            onReleaseMp3={releaseLocalMp3} onEnableMp3={() => void enableLocalMp3()}
            onPrepareReviewedMp3={!issueTurns.length && !readyUnconfirmedCount && !reviewCues.length &&
              segments.length > 0 && !genericPublicationPlan.issue && genericPublicationPlan.parts.length === 1
              ? () => void enableLocalMp3(true) : undefined}
            onPrepareLocal={() => void prepareLocalAssignment(currentWavPlan && currentWavPlan.parts.length > 1 ? selectedPublicationPart : undefined)}
            onPrepareServer={() => {
              if (publicationPlan.parts.length > 1 && !selectedPublicationPart) { setError('Selecciona una parte del roleplay.'); return; }
              void exportPackage(publicationPlan.parts.length > 1 ? selectedPublicationPart : undefined, 'assignment');
            }}
            onDownload={() => {
              if (!localOnly && publicationPlan.parts.length > 1) {
                if (!selectedPublicationPart) { setError('Selecciona una parte del roleplay.'); return; }
                void exportPackage(selectedPublicationPart);
              } else void exportPackage();
            }}
            onConfirmNavigation={confirmEditorNavigation}
                  onContinue={event => {
                    if (!readyAssignment) { event.preventDefault(); return; }
                    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) {
                      event.preventDefault(); setError('Continúa en esta misma pestaña para conservar el paquete temporal.'); return;
                    }
                    if (readyAssignment.revision !== subtitleImportRevision.current || busy || draftBusy || (exclusiveRecovery && recoveryVerifying) || !confirmEditorNavigation(false)) {
                      event.preventDefault(); return;
                    }
                    const key = activeProductionKeys?.get(readyAssignment.partKey ?? publicationPlan.parts[0]?.key ?? '');
                    const status = key ? productionStatus(key) : undefined;
                    if ((status === 'created' || status === 'unconfirmed') && !window.confirm('Esta parte ya tiene una creación confirmada o un intento sin confirmar en esta pestaña. Consulta las sesiones existentes para evitar duplicados. ¿Continuar de todos modos?')) {
                      event.preventDefault(); return;
                    }
                    try {
                      const backup = recoveryEnabled ? flushRecovery.current?.() : undefined;
                      if (exclusiveRecovery && recoveryEnabled && (!backup || !key)) {
                        event.preventDefault(); setError('No se pudo verificar el respaldo exclusivo para asignar. Conserva el proyecto y vuelve a intentarlo.'); return;
                      }
                      if (recoveryEnabled && !backup && !window.confirm('No se pudo actualizar el respaldo local. La producción quedará registrada solo en esta pestaña. ¿Continuar?')) {
                        event.preventDefault(); return;
                      }
                      const selection = parseEditorialRoleplayTopic(editorialTopic.topic, editorialTopic.subtopic);
                      if (readyAssignment.files) stageLocalWavHandoff(readyAssignment.token, readyAssignment.files, selection);
                      else stageStudioHandoff(readyAssignment.token, readyAssignment.file, selection);
                      if (exclusiveRecovery && recoveryEnabled) {
                        const lease = takeRecoveryLease();
                        try {
                          if (!lease || !key || !backup || !attachStudioRecoveryLease(readyAssignment.token, lease)) {
                            throw new Error('No se pudo transferir la reserva exclusiva.');
                          }
                          trackProductionTransfer(readyAssignment.token, key, backup, lease.commit, recoveryStorageKey);
                        } catch (cause) {
                          clearStudioHandoff(readyAssignment.token);
                          if (lease) void lease.release().catch(console.error);
                          throw cause;
                        }
                      } else if (key) trackProductionTransfer(readyAssignment.token, key, backup);
                    }
                    catch (cause) { event.preventDefault(); setError(cause instanceof Error ? cause.message : 'No se pudo transferir el paquete.'); }
                  }}
          />
          </div>
          </div>
          </div>
        </section>
      )}
      {error && (!audio || !duration || (activeGuideStage !== null && activeGuideStage !== 'finish')) && <p role="alert" className="text-sm text-[var(--theme-danger)]">{error}</p>}
      {notice && (!audio || !duration || (activeGuideStage !== null && activeGuideStage !== 'finish')) && (
        <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-[var(--theme-success)]">
          {notice}
        </p>
      )}
      <p hidden={workspaceActive} className="text-xs leading-5 text-[var(--text-tertiary)]">
        Solo administración · Los archivos originales locales no se guardan en la biblioteca.
        Verifica consentimiento y ausencia de datos médicos identificables antes de publicar.
      </p>
      {activeGuideStage && !workspaceActive && <StudioGuidedNavigation steps={guidedSteps} active={activeGuideStage} recommended={stageForStudioAnchor(recommendedStepId ?? '')} disabled={guidedNavigationBlocked} blockedReason={guidedBlockedReason} onChange={goGuidedStage} compact
        transport={sourceReady ? <StudioGuidedTransport duration={duration} playhead={playhead} disabled={busy || draftBusy || analyzingSilences}
          onPlay={()=>{playOriginal();if(activeGuideStage==='transcript')focusCueShortcutSurface();}}
          onPause={()=>{stopPreview();stopPairPreview();if(activeGuideStage==='transcript')focusCueShortcutSurface();}}
          onSeek={seconds=>{seekAudio(seconds);if(activeGuideStage==='transcript' && document.activeElement?.closest('button'))focusCueShortcutSurface();}}/> : undefined}/>}
    </main>
  );
}
