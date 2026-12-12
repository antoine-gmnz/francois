// The one clock of the Fleet pane: the timeline and every card read the same second, off a single
// interval. A tick re-renders those that read it (useFleetNow), not the pane nor the cards.

import type { ReactNode } from 'react';
import type { FleetCard } from '../../lib/fleet-cards';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { fleetTick } from './fleet-card-view';
import { FleetNow } from './useFleetNow';

export function FleetClock({ cards, children }: { cards: readonly FleetCard[]; children: ReactNode }): JSX.Element {
  const tick = fleetTick(cards);
  const now = useElapsedClock(tick !== null, tick ?? undefined);
  return <FleetNow.Provider value={now}>{children}</FleetNow.Provider>;
}
