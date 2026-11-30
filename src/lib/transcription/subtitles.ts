import { TranscriptionError, type Transcript } from './groq';

function timestamp(ms: number, separator: ',' | '.') {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor(ms / 60000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return [hours,minutes,seconds].map(value => String(value).padStart(2,'0')).join(':') +
    separator + String(ms % 1000).padStart(3,'0');
}

// No external provider, no tokens, no text rewriting. Escape cue markup and
// normalize embedded newlines so transcript text cannot inject subtitle cues.
export function exportTranscriptSubtitles(segments: Transcript['segments'], format: 'srt' | 'vtt'): string {
  if (format !== 'srt' && format !== 'vtt') throw new TranscriptionError('unsupported_subtitle_format');
  if (!segments.length) throw new TranscriptionError('missing_segments');
  let previousStart = -1;
  const cues = segments.map((segment,index) => {
    const start = Math.round(segment.start * 1000), end = Math.round(segment.end * 1000);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
        start < previousStart || end <= start || typeof segment.text !== 'string' || !segment.text.trim()) {
      throw new TranscriptionError('invalid_segment');
    }
    previousStart = start;
    const text = segment.text.replace(/[\r\n]+/g,' ').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').trim();
    const separator = format === 'srt' ? ',' : '.';
    return (format === 'srt' ? String(index + 1) + '\n' : '') +
      timestamp(start,separator) + ' --> ' + timestamp(end,separator) + '\n' + text;
  });
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.join('\n\n') + '\n';
}
