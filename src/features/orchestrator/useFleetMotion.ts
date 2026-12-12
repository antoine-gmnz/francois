import { useEffect, useMemo, useRef, useState } from 'react';
import type { FleetCard } from '../../lib/fleet-cards';
import { createFleetMotion, FLEET_MOTION_MS, fleetMotionOf, recordFleetMotion, type FleetMotion } from './fleet-motion';

/** The React half of ./fleet-motion: `cards` must be memoised; the timer drops spent classes. */
export function useFleetMotion(cards: readonly FleetCard[]): (stepKey: string) => FleetMotion | null {
  const ledger = useRef(createFleetMotion()).current;
  const [, expire] = useState(0);
  useMemo(() => {
    if (cards.length > 0) recordFleetMotion(ledger, cards, Date.now());
  }, [ledger, cards]);
  useEffect(() => {
    if (ledger.live.size === 0) return undefined;
    const t = setTimeout(() => expire((n) => n + 1), FLEET_MOTION_MS);
    return () => clearTimeout(t);
  }, [ledger, cards]);
  return (key) => fleetMotionOf(ledger, key, Date.now());
}
