// orchestrator FR-20 as amended by FRAN-70 — where a child of an orchestrator paints in the state-grouped roster.

import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../../contract/common';
import type { FleetState, FleetStep, FleetStepState } from '../../../contract/orchestrator';
import { flattenStateGroups, groupSessionsByState } from './state-groups';
import { orchestratorTree, placeOrchestratorChildren, stepProgress, viaLine } from './orchestrator-placement';
import type { RosterStateNode } from './state-groups';

function session(id: string, over: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id,
    name: id,
    cwd: '/repo',
    model: { id: 'm', label: 'M' },
    status: 'idle',
    contextUsedTokens: 0,
    contextLimitTokens: 0,
    startedAt: 0,
    lastActivityAt: 0,
    permissionMode: 'default',
    runtime: 'native',
    accountId: 'default',
    agentRuntime: 'claude-code',
    protocol: 'anthropic',
    ...over,
  } as SessionMeta;
}

const orch = (id: string, status: SessionStatus = 'running', name = id) =>
  session(id, { status, name, orchestrator: { scope: ['p1'] } });
const child = (id: string, parentId: string, status: SessionStatus = 'running') => session(id, { parentId, status, projectId: 'p1' });

function step(index: number, state: FleetStepState, sessionId?: string, afterKeys: string[] = [], name = `s${index}`, requestId = 'r1'): FleetStep {
  return {
    key: `${requestId}:${index}`,
    requestId,
    index,
    step: {
      name,
      task: 't',
      projectId: 'p1',
      projectName: 'orbit',
      modelId: 'm',
      modelLabel: 'M',
      permissionMode: 'acceptEdits',
      worktree: true,
      after: [],
    },
    state,
    sessionId,
    afterKeys,
  };
}

function fleet(orchestratorId: string, steps: FleetStep[]): FleetState {
  return {
    orchestratorId,
    paused: false,
    steps,
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 1 },
  };
}

const ids = (nodes: readonly RosterStateNode[]) => flattenStateGroups(nodes).map((s) => s.id);

const place = (all: SessionMeta[], fleets: Record<string, FleetState> = {}, forced?: ReadonlySet<string>) =>
  placeOrchestratorChildren(groupSessionsByState(all, undefined, forced), all, fleets);
const treeIds = (p: ReturnType<typeof place>, id = 'o1') => p.placement.trees.get(id)?.map((l) => l.child?.id ?? l.name);

describe('placeOrchestratorChildren', () => {
  it('moves children out of their own bands into the tree, in plan order', () => {
    const all = [child('c2', 'o1'), session('x', { status: 'running' }), orch('o1'), child('c1', 'o1'), child('c3', 'o1', 'idle')];
    const fleets = { o1: fleet('o1', [step(1, 'active', 'c1'), step(2, 'active', 'c2'), step(3, 'done', 'c3')]) };
    const placed = place(all, fleets);
    expect(ids(placed.nodes)).toEqual(['x', 'o1']);
    expect(treeIds(placed)).toEqual(['c1', 'c2', 'c3']);
    expect(placed.placement.via.size).toBe(0);
  });

  it('a child waiting on you keeps its NEEDS YOU row, marked via, and stays in the tree too', () => {
    const all = [orch('o1', 'running', 'release-0.47'), child('c2', 'o1', 'awaiting_approval')];
    const placed = place(all, { o1: fleet('o1', [step(1, 'done'), step(2, 'active', 'c2')]) });
    expect(placed.nodes.map((n) => [n.state, n.sessions.map((s) => s.id)])).toEqual([
      ['attention', ['c2']],
      ['running', ['o1']],
    ]);
    expect(placed.placement.via.get('c2')).toBe('via release-0.47 · step 2');
    expect(placed.placement.trees.get('o1')?.[1]).toMatchObject({ kind: 'needsYou', ask: 'approval', number: 2 });
  });

  it('a heading still counts the sessions that moved into the tree', () => {
    const placed = place([orch('o1'), child('c1', 'o1'), session('z'), child('c2', 'o1', 'idle')]);
    expect(placed.nodes.map((n) => [n.state, n.sessions.length, n.count])).toEqual([
      ['running', 1, 2],
      ['idle', 1, 2],
    ]);
  });

  it('a failed child keeps its NEEDS YOU row as well', () => {
    const placed = place([orch('o1'), child('c1', 'o1', 'error')], { o1: fleet('o1', [step(1, 'failed', 'c1')]) });
    expect(ids(placed.nodes)).toEqual(['c1', 'o1']);
  });

  it('band follows node membership — a cohorte-forced row keeps its card', () => {
    const placed = place([orch('o1'), child('c1', 'o1')], {}, new Set(['c1']));
    expect(placed.placement.via.get('c1')).toBe('via o1');
    expect(ids(placed.nodes)).toEqual(['c1', 'o1']);
  });

  it('an orchestrator filtered out of view leaves its children in their bands, with via', () => {
    const o = orch('o1', 'running', 'rel');
    const c = child('c1', 'o1');
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState([c]), [o, c], {});
    expect(ids(nodes)).toEqual(['c1']);
    expect(placement.via.get('c1')).toBe('via rel');
    expect(placement.trees.size).toBe(0);
  });

  it('an ARCHIVED orchestrator never hides a running child behind its collapsed band', () => {
    const placed = place([orch('o1', 'done'), child('c1', 'o1')]);
    expect(placed.nodes.map((n) => [n.state, n.sessions.map((s) => s.id)])).toEqual([
      ['running', ['c1']],
      ['archived', ['o1']],
    ]);
    expect(placed.placement.via.get('c1')).toBe('via o1');
  });

  it('drops a band the tree emptied', () => {
    const placed = place([orch('o1'), child('c1', 'o1', 'idle')], { o1: fleet('o1', [step(1, 'done', 'c1')]) });
    expect(placed.nodes.map((n) => n.state)).toEqual(['running']);
  });

  it('a child whose orchestrator was removed is an ordinary row', () => {
    const placed = place([child('c1', 'gone'), session('x', { status: 'running' })]);
    expect(ids(placed.nodes)).toEqual(['c1', 'x']);
    expect(placed.placement.via.size).toBe(0);
  });

  it('a parentId naming an ordinary session is ignored', () => {
    const placed = place([session('p', { status: 'running' }), child('c1', 'p'), orch('o1')]);
    expect(ids(placed.nodes)).toEqual(['p', 'c1', 'o1']);
    expect(placed.placement.via.size).toBe(0);
  });

  it('numbers `step n` by painted position — past a dropped step, and across a second plan', () => {
    const all = [orch('o1', 'running', 'rel'), child('c3', 'o1', 'awaiting_approval'), child('c4', 'o1', 'awaiting_input')];
    const { placement } = place(all, {
      o1: fleet('o1', [step(1, 'done'), step(2, 'dropped'), step(3, 'active', 'c3'), step(1, 'active', 'c4', [], 'second', 'r2')]),
    });
    expect(placement.via.get('c3')).toBe('via rel · step 2');
    expect(placement.via.get('c4')).toBe('via rel · step 3');
    expect(placement.trees.get('o1')?.map((l) => l.number)).toEqual([1, 2, 3]);
  });

  it('returns the very same nodes when there is no orchestrator relation at all', () => {
    const all = [session('a', { status: 'running' }), session('b')];
    const before = groupSessionsByState(all);
    expect(placeOrchestratorChildren(before, all, {}).nodes).toBe(before);
  });
});

describe('orchestratorTree', () => {
  it('a queued step says what it waits on, by painted number', () => {
    const lines = orchestratorTree('o1', fleet('o1', [step(1, 'active', 'c1'), step(2, 'active', 'c2'), step(3, 'queued', undefined, ['r1:1', 'r1:2'], 'e2e')]), []);
    expect(lines[2]).toMatchObject({ name: 'e2e', kind: 'queued', after: [1, 2], child: null });
  });

  it('a queued step behind a failed or dropped one is blocked', () => {
    const lines = orchestratorTree('o1', fleet('o1', [step(1, 'failed'), step(2, 'queued', undefined, ['r1:1']), step(3, 'dropped'), step(4, 'queued', undefined, ['r1:3'])]), []);
    expect(lines.map((l) => l.kind)).toEqual(['failed', 'blocked', 'blocked']);
  });

  it('a child talked to again after its step settled reads live', () => {
    const lines = orchestratorTree('o1', fleet('o1', [step(1, 'done', 'c1')]), [child('c1', 'o1', 'running')]);
    expect(lines[0].kind).toBe('active');
  });

  it('lists children the fleet does not name yet, without a number, outside the strip', () => {
    const lines = orchestratorTree('o1', undefined, [child('c1', 'o1', 'running'), child('other', 'o2')]);
    expect(lines.map((l) => [l.child?.id, l.number, l.kind])).toEqual([['c1', null, 'active']]);
    expect(stepProgress(lines)).toEqual({ steps: [], done: 0 });
  });

  it('keeps a line whose child session was removed', () => {
    const lines = orchestratorTree('o1', fleet('o1', [step(1, 'done', 'gone', [], 'notes')]), []);
    expect(lines[0]).toMatchObject({ name: 'notes', kind: 'done', child: null });
  });

  it('gives each line an id no session can take', () => {
    const lines = orchestratorTree('o1', fleet('o1', [step(1, 'active', 'c1')]), [child('c1', 'o1')]);
    expect(lines[0].id).not.toBe('c1');
  });
});

describe('stepProgress', () => {
  it('counts done steps over all numbered ones', () => {
    const lines = orchestratorTree('o1', fleet('o1', [step(1, 'done'), step(2, 'active'), step(3, 'queued'), step(4, 'dropped')]), []);
    expect([stepProgress(lines).done, stepProgress(lines).steps.length]).toEqual([1, 3]);
  });
});

describe('viaLine', () => {
  it('formats the second line', () => {
    expect(viaLine('rel', 3)).toBe('via rel · step 3');
    expect(viaLine('rel')).toBe('via rel');
  });
});
