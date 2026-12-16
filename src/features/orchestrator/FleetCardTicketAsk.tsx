// jira-epic-cohorte FR-41, FR-45, brief §74a (Figma 457:51824) and §74c (458:52007) — a ticket that
// waits on you, the full width of the pane on the violet tint. The answer zone is the cohorte view's
// own waiting card, compact, without *Reject…*, *Reframe…* and *Abandon…*: they stay behind **Open**.
// A required note stays required and empty. A ticket held by its CP0 alone has no feature yet: its
// card is cohorte's CP0 confirmation and **Open** goes to cohorte's Tickets list.
//
// One confirmation per root (FR-40): another ticket's strip open there disables only the buttons
// that ask for a `yes`; Reply, Approve, Correct and Continue stay.

import { memo } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { FleetState, FleetStep } from '../../../contract/orchestrator';
import { useCohorteStore } from '../../lib/cohorteStore';
import { confirmLock, confirmLockLine } from '../../lib/confirm-lock';
import type { FleetCard } from '../../lib/fleet-cards';
import { WAITING_ASK } from '../../lib/fleet-ticket';
import { Button } from '../../ui/Button';
import { focusStrip, openTickets } from '../cohorte/actions';
import WaitingCard from '../cohorte/WaitingCard';
import { answeredAtTerminal, cardKind } from '../cohorte/waiting-card';
import { cardTitle, sameCardProps } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { CardClock, CardProvider, CardTile } from './FleetCardHead';
import { FleetCardNeedsYou } from './FleetCardNeedsYou';
import { Cp0Button, Cp0Strip, type TicketCardProps } from './FleetCardTicket';
import { keyOf, openTicket } from './ticket-open';
import { closeRefusedLine, cohorteLine, cp0Body, FLEET_OMITTED_ACTIONS, pauseLine, startedWithoutLine, ticketTitle, ticketWants } from './ticket-card-view';
import { useTicketFeature } from './useTicketFeature';
import './fleet-card-needs-you.css';
import './fleet-card-ticket.css';

export const FleetCardTicketAsk = memo(
  function FleetCardTicketAsk({ card, motion, fleet }: TicketCardProps): JSX.Element {
    const feature = useTicketFeature(card.step);
    if (card.step.state === 'queued') return <Cp0Ask card={card} motion={motion} fleet={fleet} />;
    // The host's own approval or question, cohorte waiting on nothing: the session card answers it.
    if (!feature || WAITING_ASK[feature.waiting.code] === null) return <FleetCardNeedsYou card={card} motion={motion} />;
    return <FeatureAsk card={card} motion={motion} fleet={fleet} feature={feature} />;
  },
  (a, b) => sameCardProps(a, b) && a.fleet === b.fleet,
);

function AskHead({ card, wants }: { card: FleetCard; wants: string }) {
  return (
    <header className="fleet-ask__head fleet-ticket-ask__head" title={cardTitle(card)}>
      <CardProvider card={card} />
      <span className="fleet-ask__name truncate">{ticketTitle(card.step)}</span>
      <span className="fleet-ask__wants">{wants}</span>
      <span className="fleet__gap" />
      <CardClock card={card} />
    </header>
  );
}

function FeatureAsk({ card, motion, fleet, feature }: TicketCardProps & { feature: CohorteFeatureState }) {
  const t = card.step.step.ticket;
  const kind = cardKind(feature);
  const pr = mergeLine(card.step, fleet, feature);
  const without = startedWithoutLine(card.step, fleet);
  const pause = pauseLine(card.step.cohorte);
  const refused = closeRefusedLine(card.step.cohorte);
  const behind = cohorteLine(card.step, feature).behind;
  return (
    <FleetCardFrame card={card} motion={motion}>
      <CardTile card={card} />
      <div className="fleet-ask fleet-ticket-ask">
        <AskHead card={card} wants={ticketWants(kind, answeredAtTerminal(feature))} />
        {pr && <div className="fleet-ticket-ask__pr">{pr}</div>}
        {refused && <div className="fleet-ticket__note fleet-ticket__note--danger" role="status">{refused}</div>}
        {behind && <div className="fleet-ticket__note">{behind}</div>}
        {without && <div className="fleet-ticket__note">{without}</div>}
        {pause && <div className="fleet-ticket__note">{pause}</div>}
        {t && (
          <WaitingCard
            root={t.root}
            state={feature}
            sessionId={card.child?.id}
            compact
            omitActions={FLEET_OMITTED_ACTIONS}
            lockName={(id) => keyOf(fleet, id)}
          />
        )}
        <footer className="fleet-card__foot">
          <span className="fleet__gap" />
          <Button size="sm" variant="ghost" title="Reject, reframe or abandon it there" onClick={() => openTicket(card)}>
            Open
          </Button>
        </footer>
      </div>
    </FleetCardFrame>
  );
}

/** `PR #236 · ORB-417 starts once it is merged` (74). No word about CI: the documents don't carry it. */
function mergeLine(step: FleetStep, fleet: FleetState, feature: CohorteFeatureState): string | null {
  const pr = step.cohorte?.pr ?? feature.feature.pullRequest ?? null;
  if (cardKind(feature) !== 'merge' || !pr) return null;
  const next = fleet.steps.filter((s) => s.state === 'queued' && s.afterKeys.includes(step.key)).map((s) => s.step.ticket?.ref.key ?? s.step.name);
  return next.length > 0 ? `PR #${pr.number} · ${next.join(', ')} ${next.length === 1 ? 'starts' : 'start'} once it is merged` : `PR #${pr.number}`;
}

function Cp0Ask({ card, motion, fleet }: TicketCardProps) {
  const t = card.step.step.ticket;
  const lock = useCohorteStore((s) => (t?.cohorteId ? confirmLock(s.confirms[t.root], t.cohorteId) : null));
  return (
    <FleetCardFrame card={card} motion={motion}>
      <CardTile card={card} />
      <div className="fleet-ask fleet-ticket-ask">
        <AskHead card={card} wants={ticketWants('cp0', false)} />
        <div className="fleet-ticket-ask__checkpoint">Checkpoint 0 · the ticket</div>
        <p className="fleet-ticket-ask__body">{cp0Body(card.step, fleet)}</p>
        {lock && t && (
          <p className="cohorte-card__lock">
            {confirmLockLine(keyOf(fleet, lock.ticket))}{' '}
            <Button size="sm" variant="ghost" onClick={() => focusStrip(t.root)}>
              Go to it
            </Button>
          </p>
        )}
        <footer className="fleet-card__foot">
          <span className="fleet__gap" />
          <Button size="sm" variant="ghost" title="cohorte's Tickets list" onClick={() => t && openTickets(t.root)}>
            Open
          </Button>
          <Cp0Button step={card.step} fleet={fleet} />
        </footer>
        <Cp0Strip step={card.step} />
      </div>
    </FleetCardFrame>
  );
}
