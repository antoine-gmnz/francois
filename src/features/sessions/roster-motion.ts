// FRAN-72 (Figma 418:44554, "Motion — what moves") — which rows just CHANGED, as opposed to rows
// that were merely mounted: a row that enters NEEDS YOU slides in with one violet pulse, a turn that
// finishes pops its Done badge, a step that joins a tree unfolds. A row changes band by being
// unmounted in one and mounted in another, so the row itself cannot tell — this ledger, held above
// the bands, can. The first snapshot seeds it: nothing animates at boot.
//
// One entry per row, the newest wins, and it expires on its own: ten events a second replace each
// other instead of queueing.

export type RosterMotionKind = 'attention' | 'done' | 'unfold';

/** The longest animation (the 600ms tint pulse) — the class is dropped after it. */
export const ROSTER_MOTION_MS = 600;

export interface RosterSnapshot {
  attention: ReadonlySet<string>;
  unseen: ReadonlySet<string>;
  /** Every session in view: one absent from the previous snapshot arrived, it did not change. */
  sessions: ReadonlySet<string>;
  /** orchestrator id → its tree line ids, only once its fleet is loaded. */
  trees: ReadonlyMap<string, readonly string[]>;
}

export interface RosterMotionLedger {
  prev: RosterSnapshot | null;
  live: Map<string, { kind: RosterMotionKind; at: number }>;
}

export function createRosterMotionLedger(): RosterMotionLedger {
  return { prev: null, live: new Map() };
}

/** Folds the new snapshot in. Idempotent for the same one, so a re-run changes nothing. */
export function recordRosterMotion(ledger: RosterMotionLedger, next: RosterSnapshot, now: number): void {
  const { prev, live } = ledger;
  ledger.prev = next;
  for (const [id, m] of live) if (now - m.at >= ROSTER_MOTION_MS) live.delete(id);
  if (!prev) return;
  for (const id of next.sessions) {
    if (!prev.sessions.has(id)) continue;
    if (next.attention.has(id) && !prev.attention.has(id)) live.set(id, { kind: 'attention', at: now });
    else if (next.unseen.has(id) && !prev.unseen.has(id)) live.set(id, { kind: 'done', at: now });
  }
  for (const [id, lines] of next.trees) {
    const before = prev.trees.get(id);
    if (!before) continue;
    for (const line of lines) if (!before.includes(line)) live.set(line, { kind: 'unfold', at: now });
  }
}

export function rosterMotionOf(ledger: RosterMotionLedger, id: string, now: number): RosterMotionKind | null {
  const m = ledger.live.get(id);
  return m && now - m.at < ROSTER_MOTION_MS ? m.kind : null;
}
