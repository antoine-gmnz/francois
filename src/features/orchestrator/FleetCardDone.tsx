// A finished step: the last line its session said, its diff, and Review, which opens that diff.

import { memo } from 'react';
import { Button } from '../../ui/Button';
import { sameCardProps, type FleetCardProps } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { CardDiff } from './FleetCardWork';
import { openChild } from './open-child';
import { useLastSaid } from './useLastSaid';

export const FleetCardDone = memo(function FleetCardDone({ card, motion }: FleetCardProps): JSX.Element {
  const { child } = card;
  const said = useLastSaid(child);
  return (
    <FleetCardFrame card={card} motion={motion}>
      <FleetCardHead card={card} line={said ?? 'Finished'} />
      {child && (
        <footer className="fleet-card__foot">
          <CardDiff child={child} clean="no changes" />
          <span className="fleet__gap" />
          <Button size="sm" variant="ghost" onClick={() => openChild(child.id, 'diff')}>
            Review
          </Button>
        </footer>
      )}
    </FleetCardFrame>
  );
}, sameCardProps);
