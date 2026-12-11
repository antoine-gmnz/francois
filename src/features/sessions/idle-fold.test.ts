import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import { foldAge, foldIdle, foldIdleList, foldRange, parseOpenedFolds, type IdleFoldOptions } from './idle-fold';
import { listCursorRows, rosterCursorRows, stateGroupKey, type RosterStateNode } from './state-groups';

const DAY = 86_400_000;
const s = (id: string, lastActivityAt: number) => ({ id, name: id, status: 'idle', lastActivityAt }) as unknown as SessionMeta;
/** a…h, `a` the most recent. */
const eight = 'abcdefgh'.split('').map((id, i) => s(id, 100 - i));
const options = (over: Partial<IdleFoldOptions> = {}): IdleFoldOptions => ({
  keep: new Set(),
  unseen: {},
  nested: new Set(),
  trees: new Map(),
  opened: new Set(),
  ...over,
});
const fold = (list: SessionMeta[], over: Partial<IdleFoldOptions> = {}) => {
  const out = foldIdleList(list, 'fold:x', options(over));
  return { shown: out.sessions.map((x) => x.id).join(''), hidden: out.fold?.hidden.map((x) => x.id).join('') ?? null };
};

describe('foldIdleList', () => {
  it('leaves five or fewer alone', () => {
    expect(fold(eight.slice(0, 5))).toEqual({ shown: 'abcde', hidden: null });
  });

  it('keeps the five most recent, in the roster’s own order', () => {
    expect(fold([...eight].reverse())).toEqual({ shown: 'edcba', hidden: 'hgf' });
  });

  it('never folds the open session, a paned one or the cursor row — on top of the five', () => {
    expect(fold(eight, { keep: new Set(['h', 'f']) })).toEqual({ shown: 'abcdefh', hidden: 'g' });
  });

  it('has no fold row when the exemptions leave nothing to hide', () => {
    expect(fold(eight.slice(0, 6), { keep: new Set(['f']) })).toEqual({ shown: 'abcdef', hidden: null });
  });

  it('an unseen finished turn outranks recency', () => {
    expect(fold(eight, { unseen: { h: true } })).toEqual({ shown: 'abcdh', hidden: 'efg' });
  });

  it('nested rows travel with their lead and count as one', () => {
    const list = [...eight.slice(0, 5), s('p', 10), s('q', 9), s('r', 8)];
    expect(fold(list, { nested: new Set(['q']) })).toEqual({ shown: 'abcde', hidden: 'pqr' });
    expect(fold(list, { nested: new Set(['q']), keep: new Set(['q']) })).toEqual({ shown: 'abcdepq', hidden: 'r' });
  });

  it('an open fold keeps its rows in place under the cursor or the open session', () => {
    expect(fold(eight, { opened: new Set(['fold:x']), keep: new Set(['f']) })).toEqual({ shown: 'abcde', hidden: 'fgh' });
  });

  it('a conductor stays when the open session is in its tree', () => {
    const trees = new Map([['h', [{ id: 'step:h:1', name: 'x', number: 1, kind: 'done' as const, ask: null, child: s('kid', 0), after: [] }]]]);
    expect(fold(eight, { trees, keep: new Set(['kid']) }).shown).toBe('abcdeh');
    expect(fold(eight, { trees, keep: new Set(['step:h:1']) }).shown).toBe('abcdeh');
  });
});

describe('foldIdle', () => {
  const band = (state: RosterStateNode['state'], over: Partial<RosterStateNode> = {}): RosterStateNode => ({
    key: stateGroupKey(state),
    state,
    label: state,
    count: eight.length,
    sessions: eight,
    ...over,
  });

  it('folds IDLE and nothing else', () => {
    const [running, idle, archived] = foldIdle([band('running'), band('idle'), band('archived')], options());
    expect(running.fold).toBeUndefined();
    expect(archived.fold).toBeUndefined();
    expect(idle.fold?.hidden).toHaveLength(3);
  });

  it('counts per group tier', () => {
    const tier = (key: string, sessions: SessionMeta[]) => ({ key, groupKey: key, label: key, sessions });
    const [idle] = foldIdle([band('idle', { tiers: [tier('t1', eight), tier('t2', eight.slice(0, 4))] })], options());
    expect(idle.tiers?.map((t) => t.fold?.hidden.length ?? 0)).toEqual([3, 0]);
    expect(idle.tiers?.[0].fold?.id).toBe('fold:t1');
  });

  it('the keyboard skips what is folded, stops on the fold, and walks it once open', () => {
    const closed = foldIdle([band('idle')], options());
    expect(rosterCursorRows(closed, new Set(), undefined, []).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'fold:state:idle']);
    const open = foldIdle([band('idle')], options({ opened: new Set(['fold:state:idle']) }));
    expect(listCursorRows(open[0]).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'fold:state:idle', 'f', 'g', 'h']);
  });
});

describe('the fold row’s words', () => {
  it('reads weeks from seven days on', () => {
    expect(foldAge(0, 3 * DAY)).toBe('3d');
    expect(foldAge(0, 6 * DAY)).toBe('6d');
    expect(foldAge(0, 22 * DAY)).toBe('3w');
  });

  it('spans newest to oldest, or one age', () => {
    expect(foldRange([s('a', 19 * DAY), s('b', 0)], 22 * DAY)).toBe('3d – 3w');
    expect(foldRange([s('a', 0), s('b', 1000)], 22 * DAY)).toBe('3w');
  });
});

describe('parseOpenedFolds', () => {
  it('defaults to everything folded and survives garbage', () => {
    expect([...parseOpenedFolds(null)]).toEqual([]);
    expect([...parseOpenedFolds('nope')]).toEqual([]);
    expect([...parseOpenedFolds('{"a":1}')]).toEqual([]);
    expect([...parseOpenedFolds('["fold:x",3]')]).toEqual(['fold:x']);
  });
});
