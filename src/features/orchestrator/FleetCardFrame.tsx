// The box every fleet card shares (Figma 60c 435:45767): its surface by kind, and the DOM id the
// Conductor's *needs you* step and the timeline scroll to. Focusable from script only, so that a
// jump lands the keyboard on the card.

import type { ReactNode } from 'react';
import { fleetCardDomId, type FleetCard } from '../../lib/fleet-cards';
import './fleet-card.css';

export function FleetCardFrame({ card, children }: { card: FleetCard; children: ReactNode }): JSX.Element {
  return (
    <article id={fleetCardDomId(card.key)} className={`fleet-card fleet-card--${card.kind}`} tabIndex={-1} aria-label={card.step.step.name}>
      {children}
    </article>
  );
}
