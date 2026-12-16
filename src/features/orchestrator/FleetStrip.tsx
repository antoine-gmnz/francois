// The Fleet's meter strip (Figma 60c "Fleet header" 435:45822): how many cards of each kind, the
// parallel slots, the token budget — and Limits, which the mock leaves out.

import type { FleetState } from '../../../contract/orchestrator';
import { tokenMeter, type FleetCard } from '../../lib/fleet-cards';
import { Meter } from '../../ui/Meter';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { fleetCountItems, fleetCounts, parallelMeter, parallelSlots, type FleetCountKey } from './fleet-view';
import { FleetLimits } from './FleetLimits';
import { costMeter, isEpicFleet } from './ticket-card-view';
import './fleet-strip.css';

const COUNT_GLYPH: Record<FleetCountKey, StateKind> = {
  running: 'running',
  needsYou: 'approval',
  done: 'done',
  queued: 'pending',
  failed: 'failed',
};

export function FleetStrip({ fleet, cards, compact }: { fleet: FleetState; cards: readonly FleetCard[]; compact: boolean }): JSX.Element {
  const epic = isEpicFleet(fleet);
  const counts = fleetCountItems(fleetCounts(cards), { merged: epic });
  const cost = costMeter(fleet.meters);
  const parallel = parallelMeter(fleet.meters);
  const slots = parallelSlots(fleet.meters);
  const tokens = tokenMeter(fleet.meters);
  return (
    <div className="fleet__strip">
      <div className="fleet__counts">
        {counts.map((c) => (
          <span key={c.key} className={`fleet__count fleet__count--${c.key}`}>
            <StateIcon kind={COUNT_GLYPH[c.key]} size={11} />
            {c.label}
          </span>
        ))}
        {fleet.paused && <span className="fleet__count fleet__count--paused">paused</span>}
      </div>
      <span className="fleet__gap" />
      <div className="fleet__meters">
        {!compact && (
          <>
            <span className="fleet__meter">
              <span className="fleet__meter-label">Parallel</span>
              {slots ? (
                <span className={slots.length > 4 ? 'fleet__slots fleet__slots--many' : 'fleet__slots'} aria-hidden>
                  {slots.map((busy, i) => (
                    <i key={i} className={busy ? 'fleet__slot fleet__slot--busy' : 'fleet__slot'} />
                  ))}
                </span>
              ) : (
                <Meter fraction={parallel.fraction} width={36} className="fleet__bar fleet__bar--running" />
              )}
              <span className="fleet__meter-value">{parallel.text}</span>
            </span>
            {cost ? (
              // jira-epic-cohorte FR-44: Cost replaces Tokens, with a bar only when a limit is set.
              <span className="fleet__meter">
                <span className="fleet__meter-label">Cost</span>
                {cost.fraction !== null && <Meter fraction={cost.fraction} width={36} className="fleet__bar" />}
                <span className="fleet__meter-value">{cost.text}</span>
              </span>
            ) : (
              <span className="fleet__meter" title={tokens.title ?? undefined}>
                <span className="fleet__meter-label">Tokens</span>
                <Meter fraction={tokens.fraction} width={36} className="fleet__bar" />
                <span className="fleet__meter-value">{tokens.text}</span>
              </span>
            )}
          </>
        )}
        <FleetLimits fleet={fleet} />
      </div>
    </div>
  );
}
