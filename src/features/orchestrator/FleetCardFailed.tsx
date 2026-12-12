// A step that failed: the core's message, its branch, Drop — and Open when a session did start.

import { memo } from 'react';
import type { SessionId } from '../../../contract/common';
import { Button } from '../../ui/Button';
import { failedLine, sameCardProps, type FleetCardProps } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { openChild } from './open-child';
import { useStepCommand } from './useStepCommand';

export interface FleetCardFailedProps extends FleetCardProps {
  orchestratorId: SessionId;
}

export const FleetCardFailed = memo(
  function FleetCardFailed({ card, motion, orchestratorId }: FleetCardFailedProps): JSX.Element {
    const { pending, error, run } = useStepCommand(orchestratorId, card.key);
    const { child } = card;
    const { branch, projectName } = card.step.step;
    return (
      <FleetCardFrame card={card} motion={motion}>
        <FleetCardHead card={card} line={failedLine(card)} />
        {error && <div className="fleet__error">{error}</div>}
        <footer className="fleet-card__foot">
          <span className="fleet-card__note truncate" title={branch}>
            {branch ?? projectName}
          </span>
          <span className="fleet__gap" />
          <Button size="sm" variant="ghost" busy={pending === 'drop'} onClick={() => void run('drop')}>
            Drop
          </Button>
          {child && (
            <Button size="sm" variant="ghost" onClick={() => openChild(child.id)}>
              Open
            </Button>
          )}
        </footer>
      </FleetCardFrame>
    );
  },
  (a, b) => sameCardProps(a, b) && a.orchestratorId === b.orchestratorId,
);
