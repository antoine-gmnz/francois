// FRAN-42 (Transcript calme · TC-1): which transcript blocks just ARRIVED, and
// so get the `.arrive` fade (src/styles.css) — as opposed to blocks that were
// merely mounted: the hydrated page on open, an "earlier" page fetched by
// scrollback, the render window widening, a view remounted after the session
// host evicted it, or a block that landed while its transcript was hidden.
// Mounting is not arriving, so the decision cannot be "first mount".
//
// The rule: once the transcript has hydrated, an id is new iff it was never
// seen AND it sits after the newest id already seen — appended at the tail.
// Older pages are prepended at the head, so they never qualify. Blocks that
// land while the view is hidden are recorded as seen without arriving: the
// session host hides with `display: none`, and an animation still on a block
// would replay the moment its pane is shown again.
//
// An arrival is also time-boxed (arriveWindowMs): `useArrive` reads it once at
// mount and drops the class on a timer when the window closes, so a block
// that is unmounted and remounted later (render window, eviction) is not
// animated twice. Pure — the hook lives in ./useArrive.

/** The arrive duration — `--dur-base` in src/styles.css. */
export const ARRIVE_MS = 200;
/** Stagger between blocks landing together — the 40ms in `.arrive`'s delay. */
export const ARRIVE_STAGGER_MS = 40;
/** A burst of N blocks never makes the last one wait more than this many steps. */
export const ARRIVE_MAX_INDEX = 4;

interface Arrival {
  at: number;
  index: number;
}

export interface ArrivalLedger {
  seeded: boolean;
  seen: Set<string>;
  arrivals: Map<string, Arrival>;
}

export function createArrivalLedger(): ArrivalLedger {
  return { seeded: false, seen: new Set(), arrivals: new Map() };
}

/** How long a block at stagger `index` is still landing. */
export function arriveWindowMs(index: number): number {
  return ARRIVE_MS + index * ARRIVE_STAGGER_MS;
}

/**
 * Fold the transcript's current blocks (oldest → newest) into the ledger —
 * the blocks themselves rather than a mapped id list, so a streamed token
 * costs no O(blocks) copy on the way in.
 * Mutates it; idempotent for an unchanged list, so a StrictMode re-run of the
 * memo that calls it changes nothing.
 */
export function recordArrivals(
  ledger: ArrivalLedger,
  blocks: readonly { blockId: string }[],
  opts: { hydrated: boolean; visible: boolean; now: number },
): void {
  if (!opts.hydrated) return;
  if (!ledger.seeded) {
    ledger.seeded = true;
    for (const b of blocks) ledger.seen.add(b.blockId);
    return;
  }
  for (const [id, a] of ledger.arrivals) {
    if (opts.now - a.at >= arriveWindowMs(a.index)) ledger.arrivals.delete(id);
  }
  let lastSeen = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (ledger.seen.has(blocks[i]!.blockId)) {
      lastSeen = i;
      break;
    }
  }
  // Only the tail past the newest seen id is walked, so a streamed token (the
  // list unchanged but for one block's content) costs O(1), not O(blocks).
  // Ids prepended before it are history and never need recording: they can
  // only ever sit before an id already seen.
  let ordinal = 0;
  for (let i = lastSeen + 1; i < blocks.length; i++) {
    const id = blocks[i]!.blockId;
    if (ledger.seen.has(id)) continue;
    ledger.seen.add(id);
    if (opts.visible) {
      ledger.arrivals.set(id, { at: opts.now, index: Math.min(ordinal, ARRIVE_MAX_INDEX) });
      ordinal++;
    }
  }
}

/** The block's stagger index if it is still landing at `now`, else null. */
export function arrivalOf(ledger: ArrivalLedger | null, id: string, now: number): number | null {
  const a = ledger?.arrivals.get(id);
  if (a === undefined) return null;
  return now - a.at < arriveWindowMs(a.index) ? a.index : null;
}
