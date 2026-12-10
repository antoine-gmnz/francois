// FRAN-42: the React half of ./arrival — a block reads its arrival ONCE, at
// mount, and drops the `.arrive` class on a timer when its window closes.
// Timer, not `animationend`: that event never fires under `display: none`,
// and a class left on a hidden block would replay the fade when its pane is
// shown again (an animation restarts whenever its box is regenerated).

import { createContext, useContext, useEffect, useState, type CSSProperties } from 'react';
import { arrivalOf, arriveWindowMs, type ArrivalLedger } from './arrival';

/** The transcript's ledger. Absent (null) outside ConversationView — an agent
 *  trail or any other reuse of the block components never animates. A stable
 *  object, so providing it never re-renders a memoised Turn. */
export const ArrivalLedgerContext = createContext<ArrivalLedger | null>(null);

/** The block's stagger index while it is landing, else null. `off` opts a
 *  block out (a prompt already playing its own send animation). */
export function useArrive(blockId: string, off = false): number | null {
  const ledger = useContext(ArrivalLedgerContext);
  const [index, setIndex] = useState(() => (off ? null : arrivalOf(ledger, blockId, Date.now())));
  useEffect(() => {
    if (index === null) return undefined;
    const t = setTimeout(() => setIndex(null), arriveWindowMs(index));
    return () => clearTimeout(t);
  }, [index]);
  return index;
}

/** `' arrive'` to append to a className while landing, else `''`. */
export function arriveClass(index: number | null): string {
  return index === null ? '' : ' arrive';
}

/** The runtime stagger — the one inline style the convention allows here. */
export function arriveStyle(index: number | null): CSSProperties | undefined {
  return index === null ? undefined : ({ '--arrive-index': index } as CSSProperties);
}
