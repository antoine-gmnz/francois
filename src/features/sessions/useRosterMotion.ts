import { useEffect, useMemo, useRef, useState } from 'react';
import { createRosterMotionLedger, recordRosterMotion, ROSTER_MOTION_MS, rosterMotionOf, type RosterMotionKind, type RosterSnapshot } from './roster-motion';

/** The React half of ./roster-motion: `snapshot` must be memoised; the timer drops spent classes. */
export function useRosterMotion(snapshot: RosterSnapshot): (id: string) => RosterMotionKind | null {
  const ledger = useRef(createRosterMotionLedger()).current;
  const [, expire] = useState(0);
  useMemo(() => recordRosterMotion(ledger, snapshot, Date.now()), [ledger, snapshot]);
  useEffect(() => {
    if (ledger.live.size === 0) return undefined;
    const t = setTimeout(() => expire((n) => n + 1), ROSTER_MOTION_MS);
    return () => clearTimeout(t);
  }, [ledger, snapshot]);
  return (id) => rosterMotionOf(ledger, id, Date.now());
}
