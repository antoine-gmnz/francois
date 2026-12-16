// orchestrator §8 "60" — the Fleet pane (Figma 60c 435:45767, light 435:46549): the meter strip,
// the timeline, then one card per fleet step. What waits on you comes first, then what runs, then
// the compact cards: failed and queued, then done (fleet-card-view.ts owns that order). Past 8 steps
// the done ones are folded into one line (60d 439:46659, fleet-large.ts).
//
// Composition only. Each kind is drawn by its own FleetCard*.tsx, which reads its child's live lines
// from the sessions store and re-renders for that child alone. Nothing here merges anything.

import { useId, useMemo, useRef, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { fleetCardDomId, fleetCards, findFleetCard, type FleetCard } from '../../lib/fleet-cards';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { fleetCardGroups, queuedWait } from './fleet-card-view';
import { onFleetKey } from './fleet-keys';
import { isLargeFleet } from './fleet-large';
import type { FleetMotion } from './fleet-motion';
import { FleetCardActive } from './FleetCardActive';
import { FleetCardDone } from './FleetCardDone';
import { FleetCardFailed } from './FleetCardFailed';
import { FleetCardNeedsYou } from './FleetCardNeedsYou';
import { FleetCardQueued } from './FleetCardQueued';
import { FleetCardTicketActive, FleetCardTicketDone, FleetCardTicketFailed, FleetCardTicketQueued } from './FleetCardTicket';
import { FleetCardTicketAsk } from './FleetCardTicketAsk';
import { useCohorteRoots } from './useTicketFeature';
import { FleetClock } from './FleetClock';
import { FleetDoneFold } from './FleetDoneFold';
import { FleetStrip } from './FleetStrip';
import { FleetTimeline } from './FleetTimeline';
import { openChild } from './open-child';
import { useFleetFocus } from './useFleetFocus';
import { useFleetMotion } from './useFleetMotion';
import './fleet.css';

export interface FleetPaneProps {
  orchestratorId: SessionId;
  /** Below 840px of window (design brief §Responsive): no diff/context line, counts-only strip. */
  compact?: boolean;
}

export function FleetPane({ orchestratorId, compact = false }: FleetPaneProps) {
  const fleet = useOrchestratorStore((s) => s.fleets[orchestratorId]);
  const sessions = useStore((s) => s.sessions);
  const doneOpen = useOrchestratorStore((s) => s.fleetViews[orchestratorId]?.doneOpen ?? false);
  const roots = useCohorteRoots();
  const cards = useMemo(() => fleetCards(fleet, sessions, roots), [fleet, sessions, roots]);
  const pane = useRef<HTMLElement>(null);
  const motionOf = useFleetMotion(cards);
  const folded = useMemo(() => {
    const hidden = isLargeFleet(cards) && !doneOpen ? cards.filter((c) => c.kind === 'done') : [];
    return new Set(hidden.map((c) => fleetCardDomId(c.key)));
  }, [cards, doneOpen]);
  useFleetFocus(pane, folded);

  const setDoneOpen = (open: boolean) => useOrchestratorStore.getState().setFleetView(orchestratorId, { doneOpen: open });

  /** Scrolls to the step's card and lands the keyboard on it, unfolding the finished ones if it is there. */
  const showCard = (stepKey: string) => {
    const find = () => findFleetCard(pane.current, stepKey);
    if (!find()) flushSync(() => setDoneOpen(true));
    const card = find();
    card?.scrollIntoView({ block: 'nearest' });
    card?.focus({ preventScroll: true });
  };

  const openStep = (stepKey: string): boolean => {
    const child = cards.find((c) => c.key === stepKey)?.child;
    if (child) openChild(child.id);
    return !!child;
  };

  return (
    <section
      ref={pane}
      className={compact ? 'fleet fleet--compact' : 'fleet'}
      aria-label="Fleet"
      onKeyDown={(e: KeyboardEvent<HTMLElement>) => onFleetKey(e.nativeEvent, e.currentTarget, openStep)}
    >
      {fleet && <FleetStrip fleet={fleet} cards={cards} compact={compact} />}
      <div className="fleet__body scz">
        {fleet && cards.length > 0 ? (
          <FleetClock cards={cards}>
            <FleetTimeline fleet={fleet} cards={cards} sessions={sessions} motionOf={motionOf} onPick={showCard} />
            <FleetCards fleet={fleet} cards={cards} sessions={sessions} motionOf={motionOf} doneOpen={doneOpen} onToggleDone={() => setDoneOpen(!doneOpen)} />
          </FleetClock>
        ) : (
          <div className="fleet__empty">No sessions yet — the orchestrator will propose a plan.</div>
        )}
      </div>
    </section>
  );
}

export interface FleetCardsProps {
  fleet: FleetState;
  cards: readonly FleetCard[];
  sessions: readonly SessionMeta[];
  /** Past 8 steps: the finished cards are shown under their line. */
  doneOpen: boolean;
  onToggleDone: () => void;
  /** What a step just did, while its animation plays. */
  motionOf?: (stepKey: string) => FleetMotion | null;
}

const still = () => null;

export function FleetCards({ fleet, cards, sessions, doneOpen, onToggleDone, motionOf = still }: FleetCardsProps): JSX.Element {
  const { needsYou, active, pending, done } = fleetCardGroups(cards);
  const folds = isLargeFleet(cards) && done.length > 0;
  const doneId = useId();
  // No default case: a kind without its card does not compile.
  const draw = (card: FleetCard): JSX.Element => (card.step.step.ticket ? drawTicket(card) : drawSession(card));
  // jira-epic-cohorte FR-41 – FR-43a: an epic's steps are cohorte tickets. No default case either.
  const drawTicket = (card: FleetCard): JSX.Element => {
    switch (card.kind) {
      case 'needsYou':
        return <FleetCardTicketAsk key={card.key} card={card} motion={motionOf(card.key)} fleet={fleet} />;
      case 'active':
        return <FleetCardTicketActive key={card.key} card={card} motion={motionOf(card.key)} fleet={fleet} />;
      case 'failed':
        return <FleetCardTicketFailed key={card.key} card={card} motion={motionOf(card.key)} fleet={fleet} />;
      case 'queued':
        return <FleetCardTicketQueued key={card.key} card={card} motion={motionOf(card.key)} fleet={fleet} deps={queuedWait(card.step, fleet, sessions).deps} />;
      case 'done':
        return <FleetCardTicketDone key={card.key} card={card} motion={motionOf(card.key)} fleet={fleet} />;
    }
  };
  const drawSession = (card: FleetCard): JSX.Element => {
    switch (card.kind) {
      case 'needsYou':
        return <FleetCardNeedsYou key={card.key} card={card} motion={motionOf(card.key)} />;
      case 'active':
        return <FleetCardActive key={card.key} card={card} motion={motionOf(card.key)} />;
      case 'failed':
        return <FleetCardFailed key={card.key} card={card} motion={motionOf(card.key)} orchestratorId={fleet.orchestratorId} />;
      case 'queued':
        return <FleetCardQueued key={card.key} card={card} motion={motionOf(card.key)} orchestratorId={fleet.orchestratorId} wait={queuedWait(card.step, fleet, sessions)} />;
      case 'done':
        return <FleetCardDone key={card.key} card={card} motion={motionOf(card.key)} />;
    }
  };
  return (
    <>
      {needsYou.map(draw)}
      {active.length > 0 && <div className="fleet__grid">{active.map(draw)}</div>}
      {(pending.length > 0 || (done.length > 0 && !folds)) && (
        <div className="fleet__grid">
          {pending.map(draw)}
          {!folds && done.map(draw)}
        </div>
      )}
      {folds && <FleetDoneFold cards={done} open={doneOpen} onToggle={onToggleDone} controls={doneId} landed={done.some((c) => motionOf(c.key) === 'done')} />}
      {folds && doneOpen && (
        <div id={doneId} className="fleet__grid">
          {done.map(draw)}
        </div>
      )}
    </>
  );
}
