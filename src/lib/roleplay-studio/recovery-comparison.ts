import { openStudioRecovery } from './recovery';

type SourceIdentity = { size: number; fingerprint: string; duration: number };
type Snapshot = ReturnType<typeof openStudioRecovery>;

function summarize(saved: Snapshot) {
  return { cuts: saved.segments.length, confirmed: saved.confirmed.size,
    excluded: saved.excluded.length, receipts: saved.production.length };
}

// Compare validated, allowlisted content only. Counts alone do not establish
// equivalence. Playback position is separate from the editorial project.
// Neither slot establishes recency, publication authority or a merge order.
export function compareStudioRecoveryCopies(legacy: string, candidate: string, source: SourceIdentity) {
  const a = openStudioRecovery(legacy,source.size,source.fingerprint,source.duration);
  const b = openStudioRecovery(candidate,source.size,source.fingerprint,source.duration);
  const editorial = (saved: Snapshot) => JSON.stringify([
    saved.segments, saved.excluded, saved.editorialTopic, [...saved.confirmed].sort((x,y)=>x-y),
  ]);
  const receipts = (saved: Snapshot) => JSON.stringify(saved.production);
  return {
    legacy: summarize(a), candidate: summarize(b),
    editorialDiffers: editorial(a) !== editorial(b),
    receiptsDiffer: receipts(a) !== receipts(b),
    playbackDiffers: a.active !== b.active || a.playhead !== b.playhead,
  };
}
