// FRAN-91 (FV-7) — which steps just CHANGED, as opposed to cards that were merely mounted: a step
// that starts to wait on you, one that finishes, a queued one that starts. A card that changes kind
// is another component in another place, so it cannot tell by itself; this ledger, held by the pane,
// can. Same model as the roster's (features/sessions/roster-motion.ts): the first read seeds it, so
// nothing plays when a session opens or the done cards unfold; one entry per step, the newest wins.

import type { FleetCard } from '../../lib/fleet-cards';

export type FleetMotion = 'attention' | 'done' | 'start';

/** The longest animation, three times --dur-base; the class is dropped after it. */
export const FLEET_MOTION_MS = 600;

export interface FleetMotionLedger {
  prev: ReadonlyMap<string, FleetCard> | null;
  live: Map<string, { motion: FleetMotion; at: number }>;
}

export function createFleetMotion(): FleetMotionLedger {
  return { prev: null, live: new Map() };
}

function motionBetween(before: FleetCard, after: FleetCard): FleetMotion | null {
  if (before.kind === after.kind) return null;
  // Without its session before, it may have been waiting all along: it loaded, it did not change.
  if (after.kind === 'needsYou') return before.child ? 'attention' : null;
  if (after.kind === 'done') return before.step.state === 'done' ? null : 'done';
  return before.kind === 'queued' && after.kind === 'active' ? 'start' : null;
}

/** Folds the new cards in. Idempotent for the same ones, so a re-run changes nothing. */
export function recordFleetMotion(ledger: FleetMotionLedger, cards: readonly FleetCard[], now: number): void {
  const { prev, live } = ledger;
  ledger.prev = new Map(cards.map((c) => [c.key, c]));
  for (const [key, m] of live) if (now - m.at >= FLEET_MOTION_MS) live.delete(key);
  if (!prev) return;
  for (const card of cards) {
    const before = prev.get(card.key);
    const motion = before && motionBetween(before, card);
    if (motion) live.set(card.key, { motion, at: now });
  }
}

export function fleetMotionOf(ledger: FleetMotionLedger, key: string, now: number): FleetMotion | null {
  const m = ledger.live.get(key);
  return m && now - m.at < FLEET_MOTION_MS ? m.motion : null;
}
