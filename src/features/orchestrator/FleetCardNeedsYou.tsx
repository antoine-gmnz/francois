// A step whose child waits on you. An approval is answered here through useInlineDecision — the
// same path, and the same once-only decisions, as the roster's NEEDS YOU card (FR-22); a question
// is answered in its session. FV-2 (FRAN-84) redraws this card.

import { memo } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { askLine } from '../../lib/ask-line';
import { useInlineDecision } from '../../lib/hooks/useInlineDecision';
import type { RosterAsk } from '../../lib/rosterStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { sameCardProps, type FleetCardProps } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { CardContext, CardDiff } from './FleetCardWork';
import { fleetAskBlock } from './fleet-view';
import { openChild } from './open-child';
import './fleet-card-needs-you.css';

export const FleetCardNeedsYou = memo(function FleetCardNeedsYou({ card }: FleetCardProps): JSX.Element {
  const { child, ask } = card;
  const parked = useStore((s) => (child && ask === 'approval' ? s.pendingAsk.get(child.id) : undefined));
  return (
    <FleetCardFrame card={card}>
      <FleetCardHead card={card} />
      {child && parked ? (
        <div className="fleet-ask">
          <div className="fleet-ask__cmd truncate" title={parked.ask.summary || parked.ask.toolName}>
            {fleetAskBlock(parked.ask.toolName, askLine(parked.ask))}
          </div>
          <ChildDecision session={child} parked={parked} />
        </div>
      ) : (
        <div className="fleet-ask__words">{ask === 'question' ? 'Asked you a question' : 'Needs you'}</div>
      )}
      {child && (
        <footer className="fleet-card__foot">
          <CardDiff child={child} />
          <CardContext child={child} />
          <span className="fleet__gap" />
          {!parked && (
            <Button size="sm" variant="ghost" onClick={() => openChild(child.id)}>
              Open
            </Button>
          )}
        </footer>
      )}
    </FleetCardFrame>
  );
}, sameCardProps);

/** FR-22: the roster's own once-only Allow / Deny, on the parked ask of this card's child. */
function ChildDecision({ session, parked }: { session: SessionMeta; parked: RosterAsk }) {
  const { actions, writable, inFlight, failed, decide } = useInlineDecision(session, parked);
  return (
    <span className="fleet-ask__actions">
      {failed && (
        <span className="fleet__error truncate" title={failed}>
          {failed}
        </span>
      )}
      {actions.map((action) => (
        <Button
          key={action.decision}
          size="sm"
          variant={action.allow ? 'attention' : 'secondary'}
          title={action.label}
          disabled={inFlight || !writable}
          onClick={() => decide(action.decision)}
        >
          {action.short}
        </Button>
      ))}
      <Button size="sm" variant="ghost" title="open the session" onClick={() => openChild(session.id)}>
        Open
      </Button>
    </span>
  );
}
