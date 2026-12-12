import { createContext, useContext } from 'react';

/** The pane's shared time (FleetClock.tsx); null outside of it. */
export const FleetNow = createContext<number | null>(null);

export function useFleetNow(): number {
  return useContext(FleetNow) ?? Date.now();
}
