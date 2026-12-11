// thinking-blocks (IMPROVEMENTS C1), FRAN-44 (Figma T1 · "Thinking" 360:36542):
// the model's extended thinking, as one quiet line inside the reply it precedes.
//
//   Thinking  — live. Cyan dot + caret; the core has not sent the text yet,
//               so there is nothing to open and no figure to show.
//   Collapsed — settled, the default. "• Thought for 6s ▸" in --text-faint,
//               no fill: a thought is context for the answer, never louder
//               than the prose under it. The span comes from the core's stamps
//               when the transcript carries them (a reload), else from this
//               row's own clock if it watched the thought live; with neither
//               it reads "Thought" rather than inventing a figure.
//   Open      — the thought under a 1px rule aligned with the label.
//
// The whole row is a real <button>, so click, Enter and Space all work and the
// state is announced.

import { memo, useEffect, useRef, useState } from 'react';
import type { ThinkingConversationBlock } from '../../../contract/conversation-view';
import { Caret } from '../../ui/Loaders';
import { thinkingExpandable, thinkingLabel } from './thinking-blocks';
import './conversation.css';

function ThinkingBodyImpl({ b, durationMs }: { b: ThinkingConversationBlock; durationMs?: number | null }) {
  const [open, setOpen] = useState(false);
  const liveMs = useLiveThinkingMs(b.isStreaming);
  const label = thinkingLabel(b, durationMs ?? liveMs);
  if (!thinkingExpandable(b)) {
    return (
      <div className={'thinking' + (b.isStreaming ? ' thinking--live' : '')} data-block-id={b.blockId}>
        <div className="thinking__row">
          <span className="thinking__dot" aria-hidden="true" />
          <span className="thinking__label">{label}</span>
          {b.isStreaming && <Caret />}
        </div>
      </div>
    );
  }
  const bodyId = `thinking-${b.blockId}`;
  return (
    <div className={'thinking' + (open ? ' thinking--open' : '')} data-block-id={b.blockId}>
      <button
        type="button"
        className="thinking__row thinking__toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="thinking__dot" aria-hidden="true" />
        <span className="thinking__label">{label}</span>
        <span className="thinking__caret" aria-hidden="true">
          ▸
        </span>
      </button>
      {open && (
        <div id={bodyId} className="thinking__body">
          <div className="thinking__text">{b.text}</div>
        </div>
      )}
    </div>
  );
}

/**
 * FRAN-44: live blocks carry no stamp (the core stamps what it persists), so a
 * thought watched as it streams is timed here — from the first render that saw
 * it streaming to the render that saw it settle. A block restored settled was
 * never watched and gets null, leaving the stamps (or "Thought") to speak.
 */
function useLiveThinkingMs(isStreaming: boolean): number | null {
  const startedAt = useRef<number | null>(isStreaming ? Date.now() : null);
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    if (isStreaming) {
      startedAt.current ??= Date.now();
    } else if (startedAt.current !== null) {
      setMs(Date.now() - startedAt.current);
      startedAt.current = null;
    }
  }, [isStreaming]);
  return ms;
}

export const ThinkingBody = memo(ThinkingBodyImpl);
