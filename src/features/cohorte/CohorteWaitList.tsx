// cohorte-lisible-front FR-6/FR-8 (CL-6, Figma C3 421:45514) — an unlinked session's waits: one
// row each, and at most one card open. Closing a card whose `yes` strip is open cancels that
// confirmation (ConfirmStrip's own rule: nothing runs unseen); its reply draft is kept.

import { useState } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionId } from '../../../contract/common';
import { StateIcon } from '../../ui/StateIcon';
import { isWaitingOnYou } from './linkage';
import { toggleOpen, waitAsk, waitSince, waitTitle } from './panel-model';
import { useHeldCp4 } from './useHeldCp4';
import { cardHeading, cardKind } from './waiting-card';
import WaitingCard from './WaitingCard';
import './cohorte-panel.css';

export interface CohorteWaitListProps {
  root: string;
  sessionId: SessionId;
  states: readonly CohorteFeatureState[];
  now: number;
  initialOpen?: string | null;
}

export default function CohorteWaitList({ root, sessionId, states, now, initialOpen = null }: CohorteWaitListProps): JSX.Element {
  const [open, setOpen] = useState<string | null>(initialOpen);
  return (
    <ul className="cohorte-waits">
      {states.map((s) => {
        const id = s.feature.ticketId;
        return <Wait key={s.feature.id} root={root} sessionId={sessionId} state={s} now={now} open={open === id} onToggle={() => setOpen((o) => toggleOpen(o, id))} />;
      })}
    </ul>
  );
}

interface WaitProps {
  root: string;
  sessionId: SessionId;
  state: CohorteFeatureState;
  now: number;
  open: boolean;
  onToggle: () => void;
}

function Wait({ root, sessionId, state, now, open, onToggle }: WaitProps): JSX.Element {
  const id = state.feature.ticketId;
  const held = useHeldCp4(root, id);
  const kind = cardKind(state);
  const since = waitSince(state, now);
  const tone = kind === 'failed' ? 'failed' : isWaitingOnYou(state.waiting.code) ? 'attention' : 'idle';
  return (
    <li className="cohorte-wait">
      <button type="button" className={`cohorte-wait__row cohorte-wait__row--${tone}`} aria-expanded={open} title={waitTitle(state)} onClick={onToggle}>
        <span className="cohorte-wait__caret" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        <StateIcon kind={cardHeading(kind).icon} size={14} />
        <span className="cohorte-wait__what">
          <span className="cohorte-wait__id">{id}</span>
          <span className="cohorte-wait__ask">{waitAsk(state, held)}</span>
        </span>
        {since && <span className="cohorte-wait__since">{since}</span>}
      </button>
      {open && <WaitingCard root={root} state={state} sessionId={sessionId} compact />}
    </li>
  );
}
