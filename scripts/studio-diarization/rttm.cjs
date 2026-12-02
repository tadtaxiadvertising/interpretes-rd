'use strict';

// A diarization result contains time intervals, not role or language claims.
// Preserve overlaps; anonymize IDs; reject inconsistent metadata.
function toRttm(segments, duration) {
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(segments) ||
      !segments.length || segments.length > 10000) throw new Error('invalid_segments');
  const sorted = segments.map(s => {
    if (!s || !Number.isFinite(s.start) || !Number.isFinite(s.end) ||
        s.start < 0 || s.end <= s.start || s.end > duration + 0.02 ||
        !Number.isSafeInteger(s.speaker) || s.speaker < 0) throw new Error('invalid_segment');
    const start = Math.round(s.start * 1000);
    const end = Math.min(Math.floor(duration * 1000), Math.round(s.end * 1000));
    if (end <= start) throw new Error('invalid_rounded_segment');
    return {start,end,speaker:s.speaker};
  }).sort((a,b)=>a.start-b.start||a.end-b.end||a.speaker-b.speaker);
  const groups = new Map();
  return sorted.map(s => {
    if (!groups.has(s.speaker)) {
      if (groups.size >= 20) throw new Error('too_many_groups');
      groups.set(s.speaker, 'voice_'+(groups.size+1));
    }
    return ['SPEAKER','studio',1,(s.start/1000).toFixed(3),((s.end-s.start)/1000).toFixed(3),
      '<NA>','<NA>',groups.get(s.speaker),'<NA>','<NA>'].join(' ');
  }).join('\n')+'\n';
}
module.exports={toRttm};
