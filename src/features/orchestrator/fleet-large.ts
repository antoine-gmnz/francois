// FRAN-90 (FV-6) — the pure half of large plans (Figma 60d 439:46659). Past 8 steps two things
// change together: the timeline shows 8 rows and scrolls inside its card, and the finished cards
// fold into one line. What waits on you, what runs and what failed is never folded.

import type { SessionId } from '../../../contract/common';
import type { SessionDerived } from '../../../contract/fleet-board';
import type { FleetCard } from '../../lib/fleet-cards';
import { workLine } from '../../ui/diff-stat';

/** The rows the timeline shows at once, and the largest fleet that is shown whole. */
export const TIMELINE_ROWS = 8;

export function isLargeFleet(cards: readonly FleetCard[]): boolean {
  return cards.length > TIMELINE_ROWS;
}

/**
 * The row the timeline puts on top: a live step, the one that brings the most live steps in view
 * (the earliest on a tie), else the first queued one. Null when every step has settled: there is
 * nothing to follow, and the timeline stays where it is.
 */
export function liveWindowStart(cards: readonly FleetCard[]): number | null {
  const rows = (kinds: readonly FleetCard['kind'][]) => cards.flatMap((c, i) => (kinds.includes(c.kind) ? [i] : []));
  const live = rows(['active', 'needsYou']);
  const targets = live.length > 0 ? live : rows(['queued']).slice(0, 1);
  const last = Math.max(0, cards.length - TIMELINE_ROWS);
  let best: { start: number; seen: number } | null = null;
  for (const row of targets) {
    const start = Math.min(row, last);
    const seen = targets.filter((r) => r >= start && r < start + TIMELINE_ROWS).length;
    if (!best || seen > best.seen) best = { start, seen };
  }
  return best && best.start;
}

/** Whether a `scroll` event is the timeline's own doing: it was placed there, or its list got shorter. */
export function isOwnScroll({ top, placed, max }: { top: number; placed: number; max: number }): boolean {
  return Math.abs(top - Math.min(placed, max)) <= 1;
}

/** The lines changed by all these steps; a session whose diff is not known counts for nothing. */
export function diffTotal(cards: readonly FleetCard[], derived: ReadonlyMap<SessionId, SessionDerived>): { added: number; deleted: number } | null {
  const works = cards.flatMap((c) => (c.child ? (workLine(derived.get(c.child.id)) ?? []) : []));
  if (works.length === 0) return null;
  return works.reduce((sum, w) => ({ added: sum.added + w.added, deleted: sum.deleted + w.deleted }), { added: 0, deleted: 0 });
}
