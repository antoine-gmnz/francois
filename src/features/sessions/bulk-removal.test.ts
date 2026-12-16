import { describe, expect, it } from 'vitest';
import type { AppError, Result, SessionMeta } from '../../../contract/common';
import type { SessionRemoveData } from '../../../contract/session-engine';
import { bulkRemovalPlan, bulkRemovalView, nextPicks, pickModeOf, removeSessions } from './bulk-removal';

const session = (id: string, over: Partial<SessionMeta> = {}) =>
  ({ id, name: id, status: 'idle', agentRuntime: 'claude-code', ...over }) as SessionMeta;
const orch = (id: string) => session(id, { orchestrator: { scope: ['p1'] } });
const worktree = { path: '/t/x', branch: 'feat/x' } as SessionMeta['worktree'];
const child = (id: string, parentId = 'o') => session(id, { parentId, worktree });

describe('pickModeOf', () => {
  it('reads the modifiers', () => {
    expect(pickModeOf({ ctrlKey: false, metaKey: false, shiftKey: false })).toBeUndefined();
    expect(pickModeOf({ ctrlKey: true, metaKey: false, shiftKey: false })).toBe('toggle');
    expect(pickModeOf({ ctrlKey: false, metaKey: true, shiftKey: false })).toBe('toggle');
    expect(pickModeOf({ ctrlKey: false, metaKey: false, shiftKey: true })).toBe('range');
  });
});

describe('nextPicks', () => {
  const order = ['a', 'b', 'c', 'd'];
  it('toggles one row', () => {
    expect([...nextPicks(new Set(), 'b', 'toggle', order, null)]).toEqual(['b']);
    expect([...nextPicks(new Set(['b']), 'b', 'toggle', order, 'b')]).toEqual([]);
  });

  it('extends a range from the anchor, either way, adding to the picks', () => {
    expect([...nextPicks(new Set(['a']), 'c', 'range', order, 'a')].sort()).toEqual(['a', 'b', 'c']);
    expect([...nextPicks(new Set(['d']), 'b', 'range', order, 'd')].sort()).toEqual(['b', 'c', 'd']);
  });

  it('falls back to a toggle with no anchor in view', () => {
    expect([...nextPicks(new Set(), 'c', 'range', order, 'gone')]).toEqual(['c']);
  });
});

describe('bulkRemovalPlan', () => {
  it('puts orchestrators first and gathers the children nobody picked', () => {
    const all = [session('s'), orch('o'), child('a'), child('b'), session('x')];
    const plan = bulkRemovalPlan(all, new Set(['s', 'o', 'b']));
    expect(plan.picked.map((s) => s.id)).toEqual(['o', 's', 'b']);
    expect(plan.spawned.map((s) => s.id)).toEqual(['a']);
  });

  it('skips retired sessions', () => {
    expect(bulkRemovalPlan([session('p', { agentRuntime: 'pi' })], new Set(['p'])).picked).toEqual([]);
  });
});

describe('bulkRemovalView', () => {
  it('counts what goes, the fleet only when it goes along', () => {
    const all = [orch('o'), child('a'), child('b', 'o'), session('s', { status: 'running', worktree })];
    const plan = bulkRemovalPlan(all, new Set(['o', 's']));
    expect(bulkRemovalView(plan, true, undefined)).toEqual({
      title: 'Remove 2 sessions?',
      fleetLabel: 'And the 2 sessions its orchestrator spawned',
      busyNote: '1 is still working',
      worktreesLabel: 'And their 3 worktrees',
      worktreesWarning: null,
    });
    expect(bulkRemovalView(plan, false, undefined).worktreesLabel).toBe('And its worktree');
  });

  it('warns about dirty and unchecked worktrees, ignores gone ones', () => {
    const plan = bulkRemovalPlan([child('a', 'x'), child('b', 'x'), child('c', 'x')], new Set(['a', 'b', 'c']));
    const view = bulkRemovalView(plan, true, {
      checking: false,
      worktrees: { a: { dirty: true, dirtyCount: 2, unpushed: false, unpushedCount: 0, upstream: null }, b: 'unknown', c: 'gone' },
    });
    expect(view.worktreesLabel).toBe('And their 2 worktrees');
    expect(view.worktreesWarning).toBe('1 has uncommitted changes that will be lost · 1 could not be checked');
  });
});

describe('removeSessions', () => {
  const ok: Result<SessionRemoveData> = { ok: true, data: { worktreeError: null } };
  const harness = (initial: SessionMeta[], fail: Record<string, AppError> = {}) => {
    let store = [...initial];
    const calls: [string, boolean][] = [];
    return {
      calls,
      deps: {
        sessions: () => store,
        remove: async (id: string, wt: boolean): Promise<Result<SessionRemoveData>> => {
          calls.push([id, wt]);
          return fail[id] ? { ok: false, error: fail[id] } : ok;
        },
        forget: (id: string) => {
          store = store.filter((s) => s.id !== id);
        },
      },
    };
  };

  it('removes each orchestrator before its children, then the rest, worktrees where they exist', async () => {
    const all = [session('s'), orch('o'), child('a'), child('b')];
    const h = harness(all);
    const problems = await removeSessions(bulkRemovalPlan(all, new Set(['s', 'o', 'b'])), { withFleet: true, removeWorktrees: true }, h.deps);
    expect(problems).toEqual([]);
    expect(h.calls).toEqual([
      ['o', false],
      ['a', true],
      ['b', true],
      ['s', false],
    ]);
  });

  it('keeps the fleet when asked, still removing a picked child', async () => {
    const all = [orch('o'), child('a'), child('b')];
    const h = harness(all);
    await removeSessions(bulkRemovalPlan(all, new Set(['o', 'b'])), { withFleet: false, removeWorktrees: false }, h.deps);
    expect(h.calls).toEqual([
      ['o', false],
      ['b', false],
    ]);
  });

  it('goes on past a failure and reports it', async () => {
    const all = [session('s'), session('t')];
    const h = harness(all, { s: { code: 'GIT_ERROR', message: 'boom' } as AppError });
    const problems = await removeSessions(bulkRemovalPlan(all, new Set(['s', 't'])), { withFleet: true, removeWorktrees: true }, h.deps);
    expect(problems).toEqual([{ name: 's', error: { code: 'GIT_ERROR', message: 'boom' } }]);
    expect(h.calls.map(([id]) => id)).toEqual(['s', 't']);
  });
});
