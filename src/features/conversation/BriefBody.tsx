// jira-tickets FR-25c (JI-6, Figma 64): a ticket session's first message — the brief Francois
// built from the ticket — rendered as a block rather than a user bubble: collapsed to three lines
// with an expander. The turn header above it reads `Brief · <KEY>` (Turn.tsx).

import { useState } from 'react';
import type { UserConversationBlock } from '../../../contract/conversation-view';
import { TargetText } from '../../ui/TargetText';
import './conversation.css';

export function BriefBody({ b }: { b: UserConversationBlock }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className="block-brief">
      <div className={open ? 'block-brief__body' : 'block-brief__body block-brief__body--collapsed'}>
        <TargetText text={b.text} />
      </div>
      <button type="button" className="block-brief__toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? '▾ Show less' : '▸ Show the whole brief'}
      </button>
    </div>
  );
}
