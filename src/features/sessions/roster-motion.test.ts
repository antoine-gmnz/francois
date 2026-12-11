import { describe, expect, it } from 'vitest';
import { createRosterMotionLedger, recordRosterMotion, ROSTER_MOTION_MS, rosterMotionOf, type RosterSnapshot } from './roster-motion';

const snap = (over: { sessions?: string[]; attention?: string[]; unseen?: string[]; trees?: Record<string, string[]> } = {}): RosterSnapshot => ({
  sessions: new Set(over.sessions ?? ['a', 'b']),
  attention: new Set(over.attention),
  unseen: new Set(over.unseen),
  trees: new Map(Object.entries(over.trees ?? {})),
});

function run(...snaps: RosterSnapshot[]) {
  const ledger = createRosterMotionLedger();
  snaps.forEach((s, i) => recordRosterMotion(ledger, s, i));
  return (id: string, at = snaps.length) => rosterMotionOf(ledger, id, at);
}

describe('recordRosterMotion', () => {
  it('animates nothing at boot', () => {
    expect(run(snap({ attention: ['a'], unseen: ['b'], trees: { o: ['l1'] } }))('a')).toBeNull();
  });

  it('marks a row entering NEEDS YOU, and a turn that just finished', () => {
    const of = run(snap(), snap({ attention: ['a'], unseen: ['b'] }));
    expect(of('a')).toBe('attention');
    expect(of('b')).toBe('done');
  });

  it('a session that just appeared did not change', () => {
    expect(run(snap({ sessions: ['a'] }), snap({ attention: ['b'] }))('b')).toBeNull();
  });

  it('unfolds a line added to a known tree, not a tree that just loaded', () => {
    const of = run(snap(), snap({ trees: { o: ['l1'] } }), snap({ trees: { o: ['l1', 'l2'] } }));
    expect(of('l1')).toBeNull();
    expect(of('l2')).toBe('unfold');
  });

  it('the newest event replaces the previous one', () => {
    const of = run(snap(), snap({ unseen: ['a'] }), snap({ unseen: ['a'], attention: ['a'] }));
    expect(of('a')).toBe('attention');
  });

  it('is idempotent for the same snapshot, and expires', () => {
    const next = snap({ attention: ['a'] });
    const of = run(snap(), next, next);
    expect(of('a', 3)).toBe('attention');
    expect(of('a', 1 + ROSTER_MOTION_MS)).toBeNull();
  });
});
