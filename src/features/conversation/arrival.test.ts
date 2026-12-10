import { describe, expect, it } from 'vitest';
import {
  ARRIVE_MAX_INDEX,
  arrivalOf,
  arriveWindowMs,
  createArrivalLedger,
  recordArrivals,
} from './arrival';

const T = 1_000;
/** Blocks as the transcript holds them — only the id matters here. */
const ids = (...xs: string[]) => xs.map((blockId) => ({ blockId }));

describe('recordArrivals', () => {
  it('records nothing before hydration', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: false, visible: true, now: T });
    expect(arrivalOf(l, 'a', T)).toBeNull();
  });

  it('seeds the hydrated page as history — nothing in it arrives', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'a', T)).toBeNull();
    expect(arrivalOf(l, 'b', T)).toBeNull();
  });

  it('an id appended at the tail after hydration arrives, at index 0', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: T + 5 });
    expect(arrivalOf(l, 'b', T + 5)).toBe(0);
  });

  it('several ids landing in one commit stagger by ordinal', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b', 'c'), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'b', T)).toBe(0);
    expect(arrivalOf(l, 'c', T)).toBe(1);
  });

  it('caps the stagger index so a burst never waits long', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    const burst = Array.from({ length: 12 }, (_, i) => `n${i}`);
    recordArrivals(l, ids('a', ...burst), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'n11', T)).toBe(ARRIVE_MAX_INDEX);
    expect(ARRIVE_MAX_INDEX).toBeLessThan(11);
  });

  it('an earlier page prepended at the head is history, not an arrival', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('c', 'd'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b', 'c', 'd'), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'a', T)).toBeNull();
    expect(arrivalOf(l, 'b', T)).toBeNull();
  });

  it('blocks that land while the transcript is hidden never arrive', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: false, now: T });
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: T + 1 });
    expect(arrivalOf(l, 'b', T + 1)).toBeNull();
  });

  it('is idempotent — a re-run (StrictMode) keeps the recorded arrival', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'b', T)).toBe(0);
  });

  it('a block that streams in place does not re-arrive', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: T });
    const later = T + arriveWindowMs(0) + 1;
    recordArrivals(l, ids('a', 'b'), { hydrated: true, visible: true, now: later });
    expect(arrivalOf(l, 'b', later)).toBeNull();
  });

  it('an empty session hydrated empty still animates its first block', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids(), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'a', T)).toBe(0);
  });
});

describe('arrivalOf', () => {
  it('expires once the block has had time to land — a remount later does not replay', () => {
    const l = createArrivalLedger();
    recordArrivals(l, ids('a'), { hydrated: true, visible: true, now: T });
    recordArrivals(l, ids('a', 'b', 'c'), { hydrated: true, visible: true, now: T });
    expect(arrivalOf(l, 'c', T + arriveWindowMs(1) - 1)).toBe(1);
    expect(arrivalOf(l, 'c', T + arriveWindowMs(1))).toBeNull();
  });

  it('unknown ids and a missing ledger never arrive', () => {
    expect(arrivalOf(createArrivalLedger(), 'x', T)).toBeNull();
    expect(arrivalOf(null, 'x', T)).toBeNull();
  });
});

describe('arriveWindowMs', () => {
  it('is the 200ms arrive plus 40ms per stagger step', () => {
    expect(arriveWindowMs(0)).toBe(200);
    expect(arriveWindowMs(2)).toBe(280);
  });
});
