// orchestrator FR-25 (amended 2026-12-14) — removing an orchestrator with its children and worktrees.

import { describe, expect, it } from 'vitest';
import type { AppError, Result, SessionMeta } from '../../../contract/common';
import type { SessionRemoveData } from '../../../contract/session-engine';
import type { WorktreeStatusData } from '../../../contract/session-worktree';
import { childWorktreeOf, fleetChildren, fleetProblemsMessage, fleetRemovalView, removeFleetChildren } from './fleet-removal';

const session = (id: string, over: Partial<SessionMeta> = {}) =>
  ({ id, name: id, status: 'idle', agentRuntime: 'claude-code', ...over }) as SessionMeta;
const orch = (id: string) => session(id, { orchestrator: { scope: ['p1'] } });
const worktree = { path: '/t/x', branch: 'feat/x' } as SessionMeta['worktree'];
const child = (id: string, over: Partial<SessionMeta> = {}) => session(id, { parentId: 'o', worktree, ...over });

const clean: WorktreeStatusData = { dirty: false, dirtyCount: 0, unpushed: false, unpushedCount: 0, upstream: null };
const error = (code: string, message = code) => ({ code, message }) as AppError;

describe('fleetChildren', () => {
  it('takes only the orchestrator’s own children, retired sessions aside', () => {
    const all = [orch('o'), child('a'), child('b', { parentId: 'other' }), session('c'), child('d', { agentRuntime: 'pi' })];
    expect(fleetChildren(all, 'o').map((s) => s.id)).toEqual(['a']);
  });

  it('is empty for an ordinary session', () => {
    expect(fleetChildren([session('o'), child('a')], 'o')).toEqual([]);
  });

  it('is empty for an epic’s orchestrator: its hosts stay and go on as plain cohorte tickets (jira-epic-cohorte §7)', () => {
    const epic = session('o', { orchestrator: { scope: ['p1'], epic: { id: '10400', key: 'ORB-400', site: 'acme.atlassian.net', url: '', summary: '', type: 'Epic' } } });
    const host = child('h', { worktree: undefined, ticket: { id: '10401', key: 'ORB-401', site: 'acme.atlassian.net', url: '', summary: '', type: 'Story' } } as Partial<SessionMeta>);
    expect(fleetChildren([epic, host], 'o')).toEqual([]);
  });
});

describe('fleetRemovalView', () => {
  it('offers nothing for an orchestrator with no child', () => {
    expect(fleetRemovalView([], undefined)).toBeNull();
  });

  it('counts sessions, worktrees and what is still working', () => {
    const view = fleetRemovalView([child('a', { status: 'running' }), child('b'), child('c', { worktree: undefined })], undefined);
    expect(view).toEqual({
      sessionsLabel: 'Also remove the 3 sessions it spawned',
      busyNote: '1 is still working',
      worktreesLabel: 'And their 2 worktrees',
      worktreesWarning: null,
    });
  });

  it('warns about uncommitted files and failed checks, not about unpushed commits (the branch is kept)', () => {
    const view = fleetRemovalView([child('a'), child('b'), child('c')], {
      checking: false,
      worktrees: { a: { ...clean, dirty: true, dirtyCount: 4 }, b: { ...clean, unpushed: true, unpushedCount: 2 }, c: 'unknown' },
    });
    expect(view?.worktreesWarning).toBe('1 has uncommitted changes that will be lost · 1 could not be checked');
  });

  it('drops the worktree option when every directory is already gone', () => {
    expect(fleetRemovalView([child('a')], { checking: false, worktrees: { a: 'gone' } })?.worktreesLabel).toBeNull();
  });
});

describe('childWorktreeOf', () => {
  it('tells a missing directory from a failed check', () => {
    expect(childWorktreeOf({ ok: true, data: clean })).toBe(clean);
    expect(childWorktreeOf({ ok: false, error: error('WORKTREE_NOT_FOUND') })).toBe('gone');
    expect(childWorktreeOf({ ok: false, error: error('GIT_ERROR') })).toBe('unknown');
  });
});

describe('removeFleetChildren', () => {
  const removed: Result<SessionRemoveData> = { ok: true, data: { worktreeError: null } };

  function harness(initial: SessionMeta[], answer: (id: string) => Result<SessionRemoveData> = () => removed) {
    let sessions = initial;
    const calls: [string, boolean][] = [];
    return {
      calls,
      left: () => sessions.map((s) => s.id),
      add: (s: SessionMeta) => (sessions = [...sessions, s]),
      deps: {
        sessions: () => sessions,
        remove: async (id: string, wt: boolean) => {
          calls.push([id, wt]);
          return answer(id);
        },
        forget: (id: string) => {
          sessions = sessions.filter((s) => s.id !== id);
        },
      },
    };
  }

  it('removes every child, its worktree only when asked and only if it has one', async () => {
    const h = harness([child('a'), child('b', { worktree: undefined }), session('keep')]);
    expect(await removeFleetChildren('o', true, h.deps)).toEqual([]);
    expect(h.calls).toEqual([['a', true], ['b', false]]);
    expect(h.left()).toEqual(['keep']);

    const kept = harness([child('a')]);
    await removeFleetChildren('o', false, kept.deps);
    expect(kept.calls).toEqual([['a', false]]);
  });

  it('also takes a child that appears while the others are being removed', async () => {
    const h = harness([child('a')]);
    const { remove } = h.deps;
    h.deps.remove = async (id, wt) => {
      if (id === 'a') h.add(child('late'));
      return remove(id, wt);
    };
    await removeFleetChildren('o', true, h.deps);
    expect(h.calls.map(([id]) => id)).toEqual(['a', 'late']);
  });

  it('carries on past a failure, tries each child once, and reports', async () => {
    const h = harness([child('a'), child('b'), child('c'), child('d')], (id) => {
      if (id === 'a') return { ok: false, error: error('INTERNAL', 'nope') };
      if (id === 'b') return { ok: true, data: { worktreeError: error('GIT_ERROR', 'in use') } };
      if (id === 'c') return { ok: false, error: error('SESSION_NOT_FOUND') };
      return removed;
    });
    const problems = await removeFleetChildren('o', true, h.deps);
    expect(h.calls).toHaveLength(4);
    expect(h.left()).toEqual(['a']);
    expect(problems.map((p) => p.name)).toEqual(['a', 'b']);
    expect(fleetProblemsMessage(problems)).toBe('a: nope (and 1 more)');
    expect(fleetProblemsMessage([])).toBeNull();
  });
});
