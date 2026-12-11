// FRAN-62 (TC-14, Folding rules "Search & links"): ⌘F inside the transcript.
// The webview's own find cannot see what Focus folded (folded steps are not in
// the DOM), so the transcript searches its blocks itself (./transcript-reveal
// `findMatches`) and every hit is revealed — its digest reopened, its work line
// opened — by the host. This bar is the input and the stepping only.

import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import './transcript-find.css';

export function TranscriptFind({
  query,
  onQuery,
  index,
  count,
  onStep,
  onClose,
  focusSeq,
}: {
  query: string;
  onQuery: (q: string) => void;
  /** The current hit, 0-based; -1 before the first Enter (nothing revealed yet). */
  index: number;
  count: number;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
  /** Bumped by every ⌘F, so a second press re-focuses and selects the query. */
  focusSeq: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSeq]);
  const status =
    query.trim() === '' ? '' : count === 0 ? 'No matches' : index === -1 ? `${count} ${count === 1 ? 'match' : 'matches'} · ⏎` : `${index + 1} / ${count}`;
  return (
    <div className="transcript-find" role="search">
      <input
        ref={input}
        className="transcript-find__input"
        type="text"
        placeholder="Find in transcript"
        aria-label="Find in transcript"
        value={query}
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className="transcript-find__count" aria-live="polite">
        {status}
      </span>
      <button type="button" className="transcript-find__btn" title="Previous match (⇧⏎)" aria-label="Previous match" disabled={count === 0} onClick={() => onStep(-1)}>
        <ChevronUp size={14} aria-hidden="true" />
      </button>
      <button type="button" className="transcript-find__btn" title="Next match (⏎)" aria-label="Next match" disabled={count === 0} onClick={() => onStep(1)}>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <button type="button" className="transcript-find__btn" title="Close (Esc)" aria-label="Close find" onClick={onClose}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
