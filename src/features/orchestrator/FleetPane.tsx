// orchestrator §8 "60" — the Fleet pane (Figma 60c 435:45767, light 435:46549): the meter strip,
// the timeline, then one card per fleet step. What waits on you comes first, then what runs, then
// the compact cards: failed and queued, then done (fleet-card-view.ts owns that order). Past 8 steps
// the done ones are folded into one line (60d 439:46659, fleet-large.ts).
//
// Composition only. Each kind is drawn by its own FleetCard*.tsx, which reads its child's live lines
// from the sessions store and re-renders for that child alone. Nothing here merges anything.

import { useId, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { fleetCardDomId, fleetCards, type FleetCard } from '../../lib/fleet-cards';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { fleetCardGroups, queuedWait } from './fleet-card-view';
import { isLargeFleet } from './fleet-large';
import { FleetCardActive } from './FleetCardActive';
import { FleetCardDone } from './FleetCardDone';
import { FleetCardFailed } from './FleetCardFailed';
import { FleetCardNeedsYou } from './FleetCardNeedsYou';
import { FleetCardQueued } from './FleetCardQueued';
import { FleetDoneFold } from './FleetDoneFold';
import { FleetStrip } from './FleetStrip';
import { FleetTimeline } from './FleetTimeline';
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
  const cards = useMemo(() => fleetCards(fleet, sessions), [fleet, sessions]);
  const pane = useRef<HTMLElement>(null);

  const setDoneOpen = (open: boolean) => useOrchestratorStore.getState().setFleetView(orchestratorId, { doneOpen: open });

  /** Scrolls to the step's card and lands the keyboard on it, unfolding the finished ones if it is there. */
  const showCard = (stepKey: string) => {
    // In this pane: the same orchestrator may be open in another one, with the same ids.
    const find = () => pane.current?.querySelector<HTMLElement>(`#${CSS.escape(fleetCardDomId(stepKey))}`);
    if (!find()) flushSync(() => setDoneOpen(true));
    const card = find();
    card?.scrollIntoView({ block: 'nearest' });
    card?.focus({ preventScroll: true });
  };

  return (
    <section ref={pane} className={compact ? 'fleet fleet--compact' : 'fleet'} aria-label="Fleet">
      {fleet && <FleetStrip fleet={fleet} cards={cards} compact={compact} />}
      <div className="fleet__body scz">
        {fleet && cards.length > 0 && <FleetTimeline fleet={fleet} cards={cards} sessions={sessions} onPick={showCard} />}
        {fleet && cards.length > 0 ? (
          <FleetCards fleet={fleet} cards={cards} sessions={sessions} doneOpen={doneOpen} onToggleDone={() => setDoneOpen(!doneOpen)} />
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
}

export function FleetCards({ fleet, cards, sessions, doneOpen, onToggleDone }: FleetCardsProps): JSX.Element {
  const { needsYou, active, pending, done } = fleetCardGroups(cards);
  const folds = isLargeFleet(cards) && done.length > 0;
  const doneId = useId();
  // No default case: a kind without its card does not compile.
  const draw = (card: FleetCard): JSX.Element => {
    switch (card.kind) {
      case 'needsYou':
        return <FleetCardNeedsYou key={card.key} card={card} />;
      case 'active':
        return <FleetCardActive key={card.key} card={card} />;
      case 'failed':
        return <FleetCardFailed key={card.key} card={card} orchestratorId={fleet.orchestratorId} />;
      case 'queued':
        return <FleetCardQueued key={card.key} card={card} orchestratorId={fleet.orchestratorId} wait={queuedWait(card.step, fleet, sessions)} />;
      case 'done':
        return <FleetCardDone key={card.key} card={card} />;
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
      {folds && <FleetDoneFold cards={done} open={doneOpen} onToggle={onToggleDone} controls={doneId} />}
      {folds && doneOpen && (
        <div id={doneId} className="fleet__grid">
          {done.map(draw)}
        </div>
      )}
    </>
  );
}
