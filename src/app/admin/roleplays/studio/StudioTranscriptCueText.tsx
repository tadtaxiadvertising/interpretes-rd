'use client';

import { memo, useId, useState } from 'react';

const PREVIEW_LENGTH = 200;

/** Private reference text stays local; expansion does not change the selection or player. */
function StudioTranscriptCueText({ text, turnNumber }: { text: string; turnNumber: number }) {
  const textId = useId();
  const [expandedText, setExpandedText] = useState<string | null>(null);
  const hasMore = text.length > PREVIEW_LENGTH;
  const expanded = hasMore && expandedText === text;
  const visibleText = hasMore && !expanded ? text.slice(0, PREVIEW_LENGTH) + '…' : text;

  return (
    <div className="min-w-0">
      <p id={textId} className="mt-1 whitespace-pre-wrap break-words text-xs text-[var(--text-secondary)]">{visibleText}</p>
      {hasMore && (
        <button type="button" aria-controls={textId} aria-expanded={expanded}
          aria-label={`${expanded ? 'Reducir texto' : 'Ver texto completo'} del turno ${turnNumber}`}
          onClick={() => setExpandedText(expanded ? null : text)}
          className="min-h-11 rounded-md px-2 py-1 text-xs font-semibold text-[var(--theme-link)] hover:bg-[var(--theme-hover)]">
          {expanded ? 'Reducir texto' : 'Ver texto completo'}
        </button>
      )}
    </div>
  );
}

export default memo(StudioTranscriptCueText);
