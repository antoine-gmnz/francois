// The box every fleet card shares (Figma 60c 435:45767): its surface by kind, and the DOM id the
// Conductor's *needs you* step and the timeline scroll to. It takes the focus: a jump lands on it,
// the arrows walk from card to card, and Enter opens its session (fleet-keys.ts).

import type { ReactNode } from 'react';
import { fleetCardDomId, type FleetCard } from '../../lib/fleet-cards';
import { cardStateWords } from './fleet-card-view';
import type { FleetMotion } from './fleet-motion';
import './fleet-card.css';

export function FleetCardFrame({ card, motion, children }: { card: FleetCard; motion?: FleetMotion | null; children: ReactNode }): JSX.Element {
  const name = `fleet-card fleet-card--${card.kind}`;
  return (
    <article
      id={fleetCardDomId(card.key)}
      data-step={card.key}
      className={motion ? `${name} fleet-card--in-${motion}` : name}
      tabIndex={0}
      aria-label={`${card.step.step.name}, ${cardStateWords(card)}`}
    >
      {children}
    </article>
  );
}
