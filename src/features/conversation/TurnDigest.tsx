// FRAN-61 (TC-13, Figma T2 · "Earlier turns" 391:41146) — Focus folds a
// finished exchange into one line: ▸ · the ask · the provider mark · the
// outcome · the prompt's clock, gathered under a quiet EARLIER label. Hover
// tints the row and previews the assistant's last answer; a click reopens the
// exchange in place, under this same row (now ▾), which folds it back.
//
// The fold and every string are pure (./transcript-fold); DOM assembly only.

import { memo, useId } from 'react';
import { ProviderMark } from '../../ui/ProviderMark';
import type { ProviderKind } from '../../ui/provider-mark';
import { formatClock } from './transcript-turns';
import type { TurnDigest } from './transcript-fold';
import './turn-digest.css';

export function EarlierTurnsLabel({ count, from, to }: { count: number; from: number | null; to: number | null }) {
  const span = from === null || to === null ? null : from === to ? formatClock(from) : `${formatClock(from)} – ${formatClock(to)}`;
  return (
    <div className="conv-item conv-item--digest earlier-turns">
      <span className="earlier-turns__title">EARLIER</span>
      <span className="earlier-turns__meta">
        {count === 1 ? '1 turn' : `${count} turns`}
        {span !== null && ` · ${span}`}
      </span>
    </div>
  );
}

function TurnDigestRowImpl({
  digest,
  open,
  provider,
  inert,
  onToggle,
}: {
  digest: TurnDigest;
  open: boolean;
  /** The vendor behind the replies; absent ⇒ no mark. */
  provider: ProviderKind | null;
  /** split-session: an unfocused pane shows the row but does not toggle it. */
  inert: boolean;
  onToggle: (promptId: string, row: HTMLElement) => void;
}) {
  const previewId = useId();
  const showPreview = !open && digest.preview !== null;
  return (
    <div className={`conv-item conv-item--digest turn-digest${open ? ' turn-digest--open' : ''}`} data-digest-id={digest.promptId}>
      <button
        type="button"
        className="turn-digest__row"
        aria-expanded={open}
        aria-describedby={showPreview ? previewId : undefined}
        disabled={inert}
        onClick={(e) => onToggle(digest.promptId, e.currentTarget)}
      >
        <span className="turn-digest__caret" aria-hidden="true">
          ▸
        </span>
        <span className="turn-digest__ask">{digest.ask !== '' ? digest.ask : '—'}</span>
        <span className="turn-digest__sp" />
        {provider !== null && <ProviderMark provider={provider} size={12} title="" />}
        {digest.outcome.map((c, i) => (
          <span key={i} className={`turn-digest__chip turn-digest__chip--${c.tone}`}>
            {c.text}
          </span>
        ))}
        {digest.at !== null && <span className="turn-digest__clock">{formatClock(digest.at)}</span>}
      </button>
      {showPreview && (
        <div id={previewId} role="tooltip" className="turn-digest__preview">
          {digest.preview}
        </div>
      )}
    </div>
  );
}

// transcript-perf FR-2: the fold rebuilds every digest on each streamed flush,
// so the row compares what it draws rather than the digest's identity.
export const TurnDigestRow = memo(TurnDigestRowImpl, (a, b) => {
  const x = a.digest;
  const y = b.digest;
  return (
    a.open === b.open &&
    a.provider === b.provider &&
    a.inert === b.inert &&
    a.onToggle === b.onToggle &&
    x.promptId === y.promptId &&
    x.ask === y.ask &&
    x.at === y.at &&
    x.preview === y.preview &&
    x.outcome.length === y.outcome.length &&
    x.outcome.every((c, i) => c.tone === y.outcome[i]!.tone && c.text === y.outcome[i]!.text)
  );
});
