import { ROLEPLAY_MAX_SCENARIOS } from '@/lib/roleplay-limits';
import { safePublishableSpeakerLabel } from './speaker-profiles';

export interface TimedTranscriptCue {
  start: number;
  end: number;
  text: string;
  speaker: string | null;
  /** Private local acoustic group, never published as a person or title. */
  acousticGroup?: string;
  /** Local review hint, never a verified speaker identity or a published field. */
  acousticReview?: 'multiple-groups' | 'insufficient-coverage';
}

const MAX_TRANSCRIPT_CHARS = 1_000_000;
const MAX_TOTAL_DURATION = 900;
const MAX_SOURCE_DURATION = 7200;
const MAX_CLIP_DURATION = 300;
const MAX_LOCAL_SOURCE_DURATION = 12 * 3600;
const MAX_LOCAL_TRANSCRIPT_CHARS = 5_000_000;
const MAX_LOCAL_CUES = 10_000;

function decodeTimestamp(value: string): number | null {
  const parts = value.replace(',', '.').split(':');
  if (parts.length !== 2 && parts.length !== 3) return null;
  const hasHours = parts.length === 3;
  const seconds = Number(parts.at(-1));
  const minutes = Number(parts.at(-2));
  const hours = hasHours ? Number(parts.at(-3)) : 0;
  if (![seconds, minutes, hours].every(Number.isFinite) || seconds >= 60 ||
      minutes >= 60 || hours < 0 || minutes < 0 || seconds < 0) return null;
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000) / 1000;
}

const CUE_TIMING = /^((?:\d{2}:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{1,3})(?:\s+.*)?$/;

/**
 * Some providers omit the blank line between adjacent SRT/WebVTT cues.
 * Split only at complete timing lines, leaving caption text and original
 * timestamps intact. A cue identifier is removed from the previous cue only
 * when the first cue in the block also uses an identifier.
 */
function unpackAdjacentTimedCues(block: string): string[] {
  const lines = block.split('\n');
  if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(lines[0]?.trim() ?? '')) return [block];

  const timingLines: number[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (CUE_TIMING.test(lines[index].trim())) timingLines.push(index);
  }
  if (timingLines.length <= 1) return [block];

  const isCueId = (value: string) => /^(?:\d{1,7}|cue[\w:-]{0,60})$/i.test(value.trim());
  const hasCueIds = timingLines[0] > 0 && isCueId(lines[timingLines[0] - 1]);
  const blocks: string[] = [];
  let start = 0;

  for (let index = 1; index < timingLines.length; index++) {
    const currentTimeLine = timingLines[index];
    const priorLine = currentTimeLine - 1;
    // Never delete a line if doing so would leave the previous cue textless.
    const boundary = hasCueIds &&
      priorLine > timingLines[index - 1] + 1 &&
      isCueId(lines[priorLine])
      ? priorLine : currentTimeLine;
    blocks.push(lines.slice(start, boundary).join('\n'));
    start = boundary;
  }
  blocks.push(lines.slice(start).join('\n'));
  return blocks;
}

/**
 * Strict, offline SRT/WebVTT cue import.
 * Transcript text stays in the admin browser; only timestamps and a speaker
 * label may become scenario titles. The transcript is NOT copied into
 * scriptPrompt, so participants never see the source dialogue as a hint.
 */
interface TranscriptParseLimits {
  maxCues?: number;
  maxTotalSeconds?: number;
  maxSourceSeconds?: number;
  maxChars?: number;
  allowOverlaps?: boolean;
  sortOutOfOrder?: boolean;
  splitLongCues?: boolean;
  useSourceTimelineBudget?: boolean;
  skipUnusableTiming?: (kind: 'reversed' | 'tiny') => void;
  onOriginalCue?: (start: number, end: number) => void;
}

export function parseTimedTranscript(
  raw: string, limits: TranscriptParseLimits = {},
): TimedTranscriptCue[] {
  const maxCues = limits.maxCues ?? ROLEPLAY_MAX_SCENARIOS;
  const maxTotalSeconds = limits.maxTotalSeconds ?? MAX_TOTAL_DURATION;
  const maxSourceSeconds = limits.maxSourceSeconds ?? MAX_SOURCE_DURATION;
  const maxChars = limits.maxChars ?? MAX_TRANSCRIPT_CHARS;
  if (!Number.isSafeInteger(maxCues) || maxCues < 1 || maxCues > MAX_LOCAL_CUES ||
      !Number.isFinite(maxTotalSeconds) || maxTotalSeconds < 1 ||
      !Number.isFinite(maxSourceSeconds) || maxSourceSeconds < 1 ||
      maxSourceSeconds > MAX_LOCAL_SOURCE_DURATION || maxTotalSeconds > maxSourceSeconds ||
      !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > MAX_LOCAL_TRANSCRIPT_CHARS) {
    throw new Error('Los límites de transcripción no son válidos.');
  }
  if (!raw.trim() || raw.length > maxChars) {
    throw new Error('El archivo de subtítulos está vacío o supera el límite de tamaño permitido.');
  }
  const blocks = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
    .split(/\n\s*\n/).flatMap(unpackAdjacentTimedCues);
  const cues: TimedTranscriptCue[] = [];
  let totalMillis = 0;
  let previousEnd = 0;
  let previousStart = 0;
  let originalCueCount = 0;

  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.length || /^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(lines[0])) continue;
    // Valid WebVTT files may place the first timing cue immediately after
    // the WEBVTT header without an empty separator. Discard only the header,
    // never the entire block containing that first intervention.
    if (/^WEBVTT(?:\s|$)/i.test(lines[0])) lines.shift();
    if (!lines.length) continue;
    const timingIndex = lines.findIndex(line => line.includes('-->'));
    if (timingIndex < 0) continue;
    originalCueCount += 1;
    if (originalCueCount > maxCues) {
      throw new Error(`El archivo supera ${maxCues} intervenciones. Divide la transcripción en archivos más pequeños.`);
    }
    const timing = CUE_TIMING.exec(lines[timingIndex]);
    if (!timing) throw new Error(`El subtítulo ${originalCueCount} tiene un intervalo de tiempo no válido.`);
    const start = decodeTimestamp(timing[1]);
    const end = decodeTimestamp(timing[2]);
    // Parsed timestamps have millisecond precision. Subtract integer ticks
    // instead of floats so an exact 100 ms cue cannot be rounded below the minimum.
    const spanMillis = start === null || end === null ? NaN :
      Math.round(end * 1000) - Math.round(start * 1000);
    const outsideSource = start !== null && end !== null &&
      (start > maxSourceSeconds || end > maxSourceSeconds);
    // HappyScribe sometimes emits a zero-length or reversed caption. Keep
    // valid neighbors available for manual review without fabricating timing.
    // In strict/publish mode, the existing rejection behavior remains intact.
    if (limits.skipUnusableTiming && start !== null && end !== null &&
        !outsideSource && spanMillis < 100) {
      limits.skipUnusableTiming(end <= start ? 'reversed' : 'tiny');
      continue;
    }
    if (start === null || end === null || spanMillis < 100 ||
        (!limits.sortOutOfOrder && start < previousStart) ||
        (!limits.allowOverlaps && start < previousEnd) ||
        (!limits.splitLongCues && spanMillis > MAX_CLIP_DURATION * 1000) || outsideSource) {
      const reason = start === null || end === null ? 'marca de tiempo inválida'
        : outsideSource ? 'tiempo posterior al límite de la grabación'
          : spanMillis < 100 ? 'duración inferior a 0,1 segundos o intervalo invertido'
            : !limits.sortOutOfOrder && start < previousStart ? 'intervalo fuera de orden'
              : !limits.allowOverlaps && start < previousEnd ? 'intervalo superpuesto'
                : 'duración superior a 5 minutos';
      throw new Error(`Los tiempos del subtítulo ${originalCueCount} contienen ${reason}. Revisa su SRT/VTT y la duración del audio original.`);
    }
    const originalText = lines.slice(timingIndex + 1).join(' ').trim();
    if (!originalText) throw new Error('Hay una intervención sin texto.');
    const voice = /^<v\s+([^>]{1,60})>/i.exec(originalText);
    const bracket = /^\[([^\]]{1,60})\]/.exec(originalText);
    const prefix = /^([^:]{2,50}):\s+/.exec(originalText);
    const speaker = (voice?.[1] ?? bracket?.[1] ?? prefix?.[1] ?? '').trim().slice(0, 60) || null;
    const text = originalText.replace(/<[^>]*>/g, '').trim();
    if (!text) throw new Error('Hay una intervención sin texto legible.');
    limits.onOriginalCue?.(start, end);
    // Long SRT cues are reference windows, not automatically published clips.
    // Divide their timing into bounded windows without guessing word alignments.
    // Repeating the original reference text is preferable to inventing dialogue.
    const parts = limits.splitLongCues ? Math.ceil(spanMillis / (MAX_CLIP_DURATION * 1000)) : 1;
    if (cues.length + parts > maxCues) {
      throw new Error(`El archivo supera ${maxCues} intervenciones. Divide la transcripción en archivos más pequeños.`);
    }
    for (let part = 0; part < parts; part++) {
      // Even partitions avoid a trailing fragment shorter than 100 ms.
      const partStart = part === 0 ? start : (Math.round(start * 1000) + Math.round(spanMillis * part / parts)) / 1000;
      const partEnd = part === parts - 1 ? end : (Math.round(start * 1000) + Math.round(spanMillis * (part + 1) / parts)) / 1000;
      cues.push({ start: partStart, end: partEnd, speaker, text });
    }
    if (cues.length > maxCues) {
      throw new Error(`El archivo supera ${maxCues} intervenciones. Divide la transcripción en archivos más pequeños.`);
    }
    totalMillis += spanMillis;
    if (!limits.useSourceTimelineBudget && totalMillis > maxTotalSeconds * 1000) {
      throw new Error('La duración acumulada de los subtítulos supera el límite permitido.');
    }
    previousStart = start;
    previousEnd = Math.max(previousEnd, end);
  }

  if (!cues.length) throw new Error('No se encontraron tiempos SRT o WebVTT utilizables. Revisa las marcas de inicio y fin del archivo.');
  // The review timeline must be chronological even if the provider exported
  // SRT blocks in speaker order. Stable sorting preserves ties for inspection.
  if (limits.sortOutOfOrder) cues.sort((a, b) => a.start - b.start || a.end - b.end);
  if (limits.useSourceTimelineBudget) {
    // Caption streams can overlap (e.g. simultaneous bilingual speakers).
    // For review, count seconds of source media covered, not repeated speech
    // streams. The final selected roleplay still has its own 900 s cap.
    let coveredMillis = 0;
    let latestEndMillis = 0;
    for (const cue of cues) {
      const startMillis = Math.round(cue.start * 1000);
      const endMillis = Math.round(cue.end * 1000);
      coveredMillis += Math.max(0, endMillis - Math.max(startMillis, latestEndMillis));
      latestEndMillis = Math.max(latestEndMillis, endMillis);
      if (coveredMillis > maxTotalSeconds * 1000) {
        throw new Error('La duración acumulada de los subtítulos supera el límite permitido.');
      }
    }
  }
  return cues;
}

/** Diagnostics are private editor hints; no original dialogue enters publishable metadata. */
export interface TranscriptReviewDiagnostics {
  reordered: number;
  overlapping: number;
  divided: number;
  skipped: number;
}

/**
 * Keep imperfect provider timestamps visible to the editor, but surface
 * automatic repairs for explicit human review before any cuts are applied.
 */
export function parseTimedTranscriptForReviewWithDiagnostics(
  raw: string, longLocalSource = false,
): { cues: TimedTranscriptCue[]; diagnostics: TranscriptReviewDiagnostics } {
  const diagnostics: TranscriptReviewDiagnostics = { reordered: 0, overlapping: 0, divided: 0, skipped: 0 };
  let lastOriginalStart = -1;
  const cues = parseTimedTranscript(raw, {
    // Long MP3 recordings can have thousands of short SRT cues. Both modes
    // are bounded to 10k reference cues; the standard MP3 mode remains
    // capped to 1 MB / 2 hours and only 25 selected cues may be exported.
    maxCues: MAX_LOCAL_CUES,
    maxTotalSeconds: longLocalSource ? MAX_LOCAL_SOURCE_DURATION : MAX_SOURCE_DURATION,
    maxSourceSeconds: longLocalSource ? MAX_LOCAL_SOURCE_DURATION : MAX_SOURCE_DURATION,
    maxChars: longLocalSource ? MAX_LOCAL_TRANSCRIPT_CHARS : MAX_TRANSCRIPT_CHARS,
    allowOverlaps: true,
    sortOutOfOrder: true,
    splitLongCues: true,
    useSourceTimelineBudget: true,
    skipUnusableTiming: () => { diagnostics.skipped += 1; },
    onOriginalCue: (start, end) => {
      if (start < lastOriginalStart) diagnostics.reordered += 1;
      if (Math.round(end * 1000) - Math.round(start * 1000) > MAX_CLIP_DURATION * 1000) diagnostics.divided += 1;
      lastOriginalStart = start;
    },
  });

  // Count actual overlaps chronologically, not false overlaps introduced
  // solely by the provider's original unsorted block order.
  let latestEnd = 0;
  for (const cue of cues) {
    if (cue.start < latestEnd - 0.0005) diagnostics.overlapping += 1;
    latestEnd = Math.max(latestEnd, cue.end);
  }
  return { cues, diagnostics };
}

/** Parse a source transcript for manual selection, never publish all cues automatically. */
export function parseTimedTranscriptForReview(raw: string, longLocalSource = false): TimedTranscriptCue[] {
  return parseTimedTranscriptForReviewWithDiagnostics(raw, longLocalSource).cues;
}

/** Build publishable metadata without copying personal names or transcript text. */
export function toPublishableStudioSegments(cues: TimedTranscriptCue[]) {
  return cues.map((cue, index) => {
    const role = safePublishableSpeakerLabel(cue.speaker);
    return {
      title: role ? `${role} · ${index + 1}` : `Intervención ${index + 1}`,
      start: cue.start,
      end: cue.end,
      scriptPrompt: '',
      responseLimit: 120,
    };
  });
}
