// thinking-blocks (IMPROVEMENTS C1): the model's extended thinking, as a
// collapsed disclosure inside the reply it precedes. Figma: "Transcript /
// Thinking" (283:30601) — three states:
//
//   Thinking  — live. Cyan spark + caret; the core has not sent the text yet,
//               so there is nothing to open and no figure to show.
//   Collapsed — settled, the default. Spark, "Thought", a word count and a
//               one-line preview of the thought, so the row says something
//               before it is opened. No fill until hovered.
//   Open      — the row on the rail surface, the thought under a 1px rule
//               aligned with the label.
//
// Collapsed by default — a thought is context for the answer, not the answer —
// and the whole row is a real <button>, so click, Enter and Space all work and
// the state is announced. The preview is aria-hidden: the button's name stays
// "Thought, 214 words".

import { memo, useState } from 'react';
import { Sparkle } from 'lucide-react';
import type { ThinkingConversationBlock } from '../../../contract/conversation-view';
import { Caret } from '../../ui/Loaders';
import { thinkingExpandable, thinkingLabel, thinkingMeta, thinkingPreview } from './thinking-blocks';
import './conversation.css';

function ThinkingBodyImpl({ b }: { b: ThinkingConversationBlock }) {
  const [open, setOpen] = useState(false);
  const label = thinkingLabel(b);
  if (!thinkingExpandable(b)) {
    return (
      <div className={'thinking' + (b.isStreaming ? ' thinking--live' : '')}>
        <div className="thinking__row">
          <Sparkle className="thinking__icon" size={14} aria-hidden="true" />
          <span className="thinking__label">{label}</span>
          {b.isStreaming && <Caret />}
        </div>
      </div>
    );
  }
  const bodyId = `thinking-${b.blockId}`;
  return (
    <div className={'thinking' + (open ? ' thinking--open' : '')}>
      <button
        type="button"
        className="thinking__row thinking__toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
      >
        <Sparkle className="thinking__icon" size={14} aria-hidden="true" />
        <span className="thinking__label">{label}</span>
        <span className="thinking__meta">{thinkingMeta(b.text)}</span>
        <span className="thinking__preview" aria-hidden="true">
          {open ? '' : thinkingPreview(b.text)}
        </span>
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

export const ThinkingBody = memo(ThinkingBodyImpl);
