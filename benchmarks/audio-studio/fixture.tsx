import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useState, type ComponentProps } from 'react';
import StudioTranscriptReview from '@/app/admin/roleplays/studio/StudioTranscriptReview';
import { overlappingSelectedTimedCueIndices, summarizeTimedCueReview, proposeSelectedCueEdgeTrim } from '@/lib/roleplay-studio/cue-review-summary';
import type { TimedTranscriptCue } from '@/lib/roleplay-studio/transcript';
import '@/app/globals.css';
import FocusTimeline from '@/app/admin/roleplays/studio/FocusTimeline';
import StudioWaveform from '@/app/admin/roleplays/studio/StudioWaveform';
import StudioFocusNavigation from '@/app/admin/roleplays/studio/StudioFocusNavigation';
import { STUDIO_MAX_EDITOR_SEGMENTS } from '@/lib/roleplay-studio/draft';
import { MAX_LOCAL_MEDIA_SECONDS } from '@/lib/roleplay-studio/long-media';

type Turn = ComponentProps<typeof FocusTimeline>['active'][number];
export type BenchmarkSample = {
  ticks: number;
  intervalReads: number;
  mediaReads: number;
  commitMs: number[];
  frameIntervalMs: number[];
  finalPosition: number;
};

declare global {
  interface Window {
    runStudioBenchmark: (ticks: number) => Promise<BenchmarkSample>;
  }
}

const duration = MAX_LOCAL_MEDIA_SECONDS;
const count = STUDIO_MAX_EDITOR_SEGMENTS;
let intervalReads = 0;
let mediaReads = 0;
let position = duration / 2;
const contrastScenario = new URLSearchParams(location.search).has('contrast');
const speakerRoles: Turn['speakerRole'][] = ['doctor', 'patient', 'nurse', 'operator', 'interpreter', 'unknown'];
const active: Turn[] = Array.from({ length: count }, (_, index) => {
  const start = 10 + index * Math.floor(duration / count);
  return {
    id: 'turn-' + index,
    title: 'Intervención ' + (index + 1),
    get start() { intervalReads++; return start; },
    end: start + 5,
    speakerRole: contrastScenario ? speakerRoles[index % speakerRoles.length] : index % 2 === 0 ? 'doctor' : 'patient',
  };
});
const excluded: Turn[] = contrastScenario ? [{ id: 'excluded-test', start: 60, end: 65, title: 'Corte excluido de prueba', speakerRole: 'interpreter' }] : [];
const file = new File(['synthetic metadata fixture'], 'long.mp4', { type: 'video/mp4' });
Object.defineProperty(file, 'arrayBuffer', {
  value: async () => { mediaReads++; return new ArrayBuffer(0); },
});
const onSelect = () => {};
const onSeek = () => {};
const root = createRoot(document.getElementById('root')!);
const focusScenario = new URLSearchParams(location.search).has('focus');
const visibleSegments = active.map((segment, index) => ({ segment, index }));
let focusIndex = 1;
let previewActive = false;
let listenAfterConfirm = false;
const selectFocus = (id: string) => {
  const index = visibleSegments.findIndex(item => item.segment.id === id);
  if (index >= 0) { focusIndex = index; previewActive = false; renderProject(); }
};
const advanceFocus = () => {
  const next = visibleSegments[focusIndex + 1];
  if (next) selectFocus(next.segment.id);
};
const togglePreview = () => { previewActive = !previewActive; renderProject(); };
const pausePreview = () => { previewActive = false; renderProject(); };
const seekFocus = (value: number) => { position = Math.max(0, Math.min(duration, value)); renderProject(); };

const transcriptScenario = new URLSearchParams(location.search).has('transcript');

function TranscriptFixture() {
  const [cues, setCues] = useState<TimedTranscriptCue[]>([
    { start: 1, end: 3.25, speaker: 'Doctor', text: 'Synthetic reference for the first intervention.' },
    { start: 3, end: 5, speaker: 'Patient', text: 'Referencia sintética para la segunda intervención.' },
    { start: 6, end: 8, speaker: null, text: 'TextoSinEspacios'.repeat(12) },
  ]);
  const [selected, setSelected] = useState([0, 1]);
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [last, setLast] = useState<{ index: number; before: TimedTranscriptCue; after: TimedTranscriptCue } | null>(null);
  const overlaps = overlappingSelectedTimedCueIndices(cues, selected);
  const entries = cues.map((cue, index) => ({ cue, index })).filter(({ cue, index }) =>
    (!only || selected.includes(index)) && (!alerts || overlaps.includes(index)) &&
    (!search || cue.text.toLowerCase().includes(search.toLowerCase())));
  const noop = () => {};
  return <main className="theme-workspace mx-auto w-full min-w-0 max-w-5xl p-3 sm:p-5">
    <StudioTranscriptReview reviewCues={cues} chosenCueIndices={selected} editorLimit={25} expandedEditor={false}
      cueSearch={search} setCueSearch={setSearch} setCuePage={setPage} showOnlySelectedCues={only} setShowOnlySelectedCues={setOnly}
      showCueReviewAlertsOnly={alerts} setShowCueReviewAlertsOnly={setAlerts} completeFilteredCueSelection={noop}
      visibleCues={entries} expandCueProject={noop} restoreBalancedCueSuggestion={() => setSelected([0, 1])}
      clearCueSelection={() => setSelected([])} filteredCueEntries={entries} currentCuePage={page} CUES_PER_PAGE={60} pageCount={1}
      overlappingSelectedCues={overlaps} duration={10} localVadSnapshot={{ status: 'ready', segments: [{ start: 3.1, end: 3.5, signalLevel: 0.5 }] }}
      toggleCueSelection={index => setSelected(previous => previous.includes(index) ? previous.filter(i => i !== index) : [...previous, index])}
      previewSubtitleCue={(_cue, index, adjusted) => {
        const id = adjusted === 'removed' ? `subtitle-removed-${index}` : adjusted ? `subtitle-trim-${index}` : `subtitle-${index}`;
        setPreview(previous => previous === id ? null : id);
      }} previewingId={preview}
      applyCueEdgeTrim={index => {
        const trim = proposeSelectedCueEdgeTrim(cues, selected, index, 10);
        if (!trim) return;
        const before = cues[index], after = { ...before, ...trim };
        setCues(previous => previous.map((cue, i) => i === index ? after : cue));
        setLast({ index, before, after }); setPreview(null);
      }}
      keepCueAndRemoveConflicts={index => { setSelected([index]); setPreview(null); }}
      lastCueTrim={last} undoCueEdgeTrim={() => {
        if (!last) return;
        setCues(previous => previous.map((cue, i) => i === last.index ? last.before : cue));
        setLast(null); setPreview(null);
      }}
      cueSelectionStatus={{ issue: overlaps.length ? 'Intervenciones solapadas' : selected.length ? null : 'Selecciona un turno', seconds: 4 }}
      cueReviewSummary={summarizeTimedCueReview(cues, selected, 10)} selectedCueReviewAlerts={overlaps.length} applyCueSelection={noop}/>
  </main>;
}

function renderProject() {
  if (transcriptScenario) {
    flushSync(() => root.render(<TranscriptFixture/>));
    return;
  }
  flushSync(() => root.render(<>
    {focusScenario && <StudioFocusNavigation visibleSegments={visibleSegments} focusedTurn={visibleSegments[focusIndex]}
      focusIndex={focusIndex} totalTurns={count} workspaceActive canConfirmFocused editingDisabled={false}
      confirmed={false} focusedReviewIssue={null} sourceProfileCount={2} previewActive={previewActive}
      playhead={position} duration={duration} onFocusCard={onSelect}
      listenAfterConfirm={listenAfterConfirm} onListenAfterConfirmChange={enabled => { listenAfterConfirm = enabled; renderProject(); }}
      onSelect={selectFocus} onConfirm={advanceFocus}
      onExclude={advanceFocus} onApplyProfile={onSelect} onPreview={togglePreview} onPause={pausePreview}
      onSkip={seconds => seekFocus(position + seconds)} onSeek={seekFocus}/>}

    <StudioWaveform file={file} duration={duration} currentTime={position} segments={active} onSeek={onSeek}/>
    <FocusTimeline duration={duration} playhead={position} active={active} excluded={excluded}
      selectedId={active[0].id} onSelect={onSelect} onSeek={onSeek}/>
  </>));
}

const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
renderProject();
let running = false;
window.runStudioBenchmark = async (ticks) => {
  if (running || !Number.isInteger(ticks) || ticks < 1 || ticks > 256) throw new Error('Invalid benchmark request');
  running = true;
  try {
    intervalReads = 0;
    const initialMediaReads = mediaReads;
    const commitMs: number[] = [];
    const frameIntervalMs: number[] = [];
    let frame = await nextFrame();
    for (let tick = 0; tick < ticks; tick++) {
      position += 0.25;
      const start = performance.now();
      renderProject();
      commitMs.push(performance.now() - start);
      const next = await nextFrame();
      frameIntervalMs.push(next - frame);
      frame = next;
    }
    return { ticks, intervalReads, mediaReads: mediaReads - initialMediaReads, commitMs, frameIntervalMs, finalPosition: position };
  } finally {
    running = false;
  }
};
