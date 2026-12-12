// A running step: the tool in flight behind a caret, then its diff, its context and Open. The
// recessed block is a list, so the steps already settled can sit above the live one (FV-3).

import { memo } from 'react';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Caret } from '../../ui/Loaders';
import { activeLine, sameCardProps, type FleetCardProps } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { CardContext, CardDiff } from './FleetCardWork';
import { openChild } from './open-child';
import './fleet-card-active.css';

export const FleetCardActive = memo(function FleetCardActive({ card }: FleetCardProps): JSX.Element {
  const { child } = card;
  const activity = useStore((s) => (child ? s.sessionActivity.get(child.id) : undefined));
  const { verb, target } = activeLine(card, activity);
  return (
    <FleetCardFrame card={card}>
      <FleetCardHead card={card} />
      <ul className="fleet-steps">
        <li className="fleet-steps__row fleet-steps__row--live">
          <span className="fleet-steps__verb">{verb}</span>
          {target && (
            <span className="fleet-steps__target truncate" title={target}>
              {target}
            </span>
          )}
          <Caret className="fleet-steps__caret" />
        </li>
      </ul>
      {child && (
        <footer className="fleet-card__foot">
          <CardDiff child={child} />
          <span className="fleet__gap" />
          <CardContext child={child} />
          <Button size="sm" variant="ghost" onClick={() => openChild(child.id)}>
            Open
          </Button>
        </footer>
      )}
    </FleetCardFrame>
  );
}, sameCardProps);
