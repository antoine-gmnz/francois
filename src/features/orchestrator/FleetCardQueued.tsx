// A step that has not started: the live state of each dependency, whatever else holds it, *Start
// now* (FR-16) and the × that drops it. A dependency that will never finish is named in red.

import { memo } from 'react';
import type { SessionId } from '../../../contract/common';
import { deepEqual } from '../../lib/deep-equal';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { StateIcon } from '../../ui/StateIcon';
import { sameCardProps, type FleetCardProps, type FleetDep, type QueuedWait } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { useStepCommand } from './useStepCommand';
import './fleet-card-queued.css';

export interface FleetCardQueuedProps extends FleetCardProps {
  orchestratorId: SessionId;
  wait: QueuedWait;
}

export const FleetCardQueued = memo(
  function FleetCardQueued({ card, motion, orchestratorId, wait }: FleetCardQueuedProps): JSX.Element {
    const { pending, error, run } = useStepCommand(orchestratorId, card.key);
    const waits = wait.deps.length > 0;
    return (
      <FleetCardFrame card={card} motion={motion}>
        <FleetCardHead card={card} />
        {wait.note && waits && <div className={wait.blocked ? 'fleet-wait__note fleet-wait__note--blocked' : 'fleet-wait__note'}>{wait.note}</div>}
        {error && <div className="fleet__error">{error}</div>}
        <footer className="fleet-card__foot">
          {waits ? (
            <ul className="fleet-wait__deps" aria-label="Waits on">
              {wait.deps.map((dep) => (
                <Dependency key={dep.key} dep={dep} />
              ))}
            </ul>
          ) : (
            <span className="fleet-wait__note">{wait.note}</span>
          )}
          <span className="fleet__gap" />
          <Button size="sm" variant="ghost" busy={pending === 'start'} disabled={pending !== null} onClick={() => void run('start')}>
            Start now
          </Button>
          <button
            type="button"
            className="fleet-wait__drop"
            aria-label={`Drop ${card.step.step.name}`}
            title="Drop this step"
            disabled={pending !== null}
            onClick={() => void run('drop')}
          >
            <Icon name="x" size={12} />
          </button>
        </footer>
      </FleetCardFrame>
    );
  },
  (a, b) => sameCardProps(a, b) && a.orchestratorId === b.orchestratorId && deepEqual(a.wait, b.wait),
);

function Dependency({ dep }: { dep: FleetDep }) {
  return (
    <li className={dep.gone ? 'fleet-wait__dep fleet-wait__dep--gone' : 'fleet-wait__dep'} title={dep.gone ? `${dep.name} · ${dep.gone}` : dep.name}>
      <StateIcon kind={dep.state} size={11} title={dep.gone ?? dep.state} />
      <span className="truncate">{dep.name}</span>
      {dep.gone === 'dropped' && <span className="fleet-wait__why">dropped</span>}
    </li>
  );
}
