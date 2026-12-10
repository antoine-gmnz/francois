// orchestrator FR-20 — where a child of an orchestrator paints in the state-grouped roster.

import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../../contract/common';
import type { FleetState, FleetStep, FleetStepState } from '../../../contract/orchestrator';
import { flattenStateGroups, groupSessionsByState } from './state-groups';
import { placeOrchestratorChildren, viaLine } from './orchestrator-placement';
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

describe('placeOrchestratorChildren', () => {
  it('nests children that share the orchestrator’s band right after it, in plan order', () => {
    const o = orch('o1', 'running', 'release');
    const c1 = child('c1', 'o1');
    const c2 = child('c2', 'o1');
    const other = session('x', { status: 'running' });
    const all = [c2, other, o, c1];
    const fleets = { o1: fleet('o1', [step(1, 'active', 'c1'), step(2, 'active', 'c2')]) };
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(ids(nodes)).toEqual(['x', 'o1', 'c1', 'c2']);
    expect([...placement.nested].sort()).toEqual(['c1', 'c2']);
    expect(placement.via.size).toBe(0);
  });

  it('keeps the band count: nesting reorders, it never moves a row between bands', () => {
    const all = [orch('o1'), child('c1', 'o1'), child('c2', 'o1', 'awaiting_approval')];
    const { nodes } = placeOrchestratorChildren(groupSessionsByState(all), all, {});
    expect(nodes.map((n) => [n.state, n.sessions.length])).toEqual([
      ['attention', 1],
      ['running', 2],
    ]);
  });

  it('a child in another band stays there, with a `via <name> · step n` line', () => {
    const all = [orch('o1', 'running', 'release-0.47'), child('c2', 'o1', 'awaiting_approval')];
    const fleets = { o1: fleet('o1', [step(1, 'done'), step(2, 'active', 'c2')]) };
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(nodes[0].state).toBe('attention');
    expect(nodes[0].sessions.map((s) => s.id)).toEqual(['c2']);
    expect(placement.via.get('c2')).toBe('via release-0.47 · step 2');
    expect(placement.nested.has('c2')).toBe(false);
  });

  it('omits the step when the fleet does not (yet) know the child', () => {
    const all = [orch('o1', 'running', 'rel'), child('c2', 'o1', 'idle')];
    const { placement } = placeOrchestratorChildren(groupSessionsByState(all), all, {});
    expect(placement.via.get('c2')).toBe('via rel');
  });

  it('an orchestrator painted out of view (filtered) still names it on the child', () => {
    const o = orch('o1', 'running', 'rel');
    const c = child('c1', 'o1');
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState([c]), [o, c], {});
    expect(ids(nodes)).toEqual(['c1']);
    expect(placement.via.get('c1')).toBe('via rel');
  });

  it('a child whose orchestrator was removed is an ordinary top-level row', () => {
    const all = [child('c1', 'gone'), session('x', { status: 'running' })];
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState(all), all, {});
    expect(ids(nodes)).toEqual(['c1', 'x']);
    expect(placement.nested.size).toBe(0);
    expect(placement.via.size).toBe(0);
  });

  it('a parentId naming an ordinary session is ignored', () => {
    const all = [session('p', { status: 'running' }), child('c1', 'p')];
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState(all), all, {});
    expect(ids(nodes)).toEqual(['p', 'c1']);
    expect(placement.nested.size).toBe(0);
    expect(placement.via.size).toBe(0);
  });

  it('band follows node membership — a cohorte-forced row is judged in the band it is painted in', () => {
    const all = [orch('o1'), child('c1', 'o1')];
    const forced = groupSessionsByState(all, undefined, new Set(['c1']));
    const { placement } = placeOrchestratorChildren(forced, all, {});
    expect(placement.via.has('c1')).toBe(true);
  });

  it('nests only inside the same painted tier list', () => {
    const o = orch('o1');
    const c = child('c1', 'o1');
    const node: RosterStateNode = {
      key: 'state:running',
      state: 'running',
      label: 'running',
      sessions: [o, c],
      tiers: [
        { key: 't:a', groupKey: 'group:a', label: 'a', sessions: [c] },
        { key: 't:none', groupKey: 'group:none', label: 'elsewhere', sessions: [o] },
      ],
    };
    const { nodes, placement } = placeOrchestratorChildren([node], [o, c], {});
    expect(placement.via.get('c1')).toBe('via o1');
    expect(nodes[0].tiers!.map((t) => t.sessions.map((s) => s.id))).toEqual([['c1'], ['o1']]);
  });

  it('nests inside a tier list when both sit in it', () => {
    const o = orch('o1');
    const c = child('c1', 'o1');
    const x = session('x', { status: 'running' });
    const node: RosterStateNode = {
      key: 'state:running',
      state: 'running',
      label: 'running',
      sessions: [c, x, o],
      tiers: [{ key: 't:none', groupKey: 'group:none', label: 'elsewhere', sessions: [c, x, o] }],
    };
    const { nodes, placement } = placeOrchestratorChildren([node], [o, c, x], {});
    expect(nodes[0].tiers![0].sessions.map((s) => s.id)).toEqual(['x', 'o1', 'c1']);
    expect(nodes[0].sessions.map((s) => s.id)).toEqual(['x', 'o1', 'c1']);
    expect(placement.nested.has('c1')).toBe(true);
  });

  it('numbers `step n` by painted position — past a dropped step, and across a second plan', () => {
    const all = [orch('o1', 'running', 'rel'), child('c3', 'o1', 'awaiting_approval'), child('c4', 'o1', 'awaiting_input')];
    const fleets = {
      o1: fleet('o1', [
        step(1, 'done'),
        step(2, 'dropped'),
        step(3, 'active', 'c3'),
        step(1, 'active', 'c4', [], 'second', 'r2'),
      ]),
    };
    const { placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(placement.via.get('c3')).toBe('via rel · step 2');
    expect(placement.via.get('c4')).toBe('via rel · step 3');
  });

  it('nests a second plan’s children after the first plan’s, never interleaved by index', () => {
    const all = [orch('o1'), child('b1', 'o1'), child('a2', 'o1'), child('a1', 'o1')];
    const fleets = {
      o1: fleet('o1', [step(1, 'active', 'a1'), step(2, 'active', 'a2'), step(1, 'active', 'b1', [], 'b1', 'r2')]),
    };
    const { nodes } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(ids(nodes)).toEqual(['o1', 'a1', 'a2', 'b1']);
  });

  it('queued placeholders follow the orchestrator’s LAST nested child, not the orchestrator row', () => {
    const all = [orch('o1'), child('c1', 'o1'), child('c2', 'o1')];
    const fleets = {
      o1: fleet('o1', [step(1, 'active', 'c1'), step(2, 'active', 'c2'), step(3, 'queued', undefined, ['r1:1'], 'later')]),
    };
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(ids(nodes)).toEqual(['o1', 'c1', 'c2']);
    expect(placement.queued.get('c2')?.map((q) => q.key)).toEqual(['r1:3']);
    expect(placement.queued.has('o1')).toBe(false);
    expect(placement.queued.has('c1')).toBe(false);
  });

  it('queued placeholders follow the orchestrator itself when no child nests under it', () => {
    const all = [orch('o1'), child('c1', 'o1', 'awaiting_approval')];
    const fleets = { o1: fleet('o1', [step(1, 'active', 'c1'), step(2, 'queued', undefined, [], 'later')]) };
    const { placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(placement.queued.get('o1')?.map((q) => q.key)).toEqual(['r1:2']);
  });

  it('queued steps become placeholders under their orchestrator, with the names they wait on', () => {
    const all = [orch('o1'), child('c1', 'o1'), child('c2', 'o1', 'awaiting_approval')];
    const fleets = {
      o1: fleet('o1', [
        step(1, 'active', 'c1', [], 'orbit-api'),
        step(2, 'active', 'c2', [], 'billing-retry'),
        step(3, 'queued', undefined, ['r1:1', 'r1:2'], 'e2e-release'),
        step(4, 'dropped', undefined, [], 'gone'),
      ]),
    };
    const { nodes, placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    // c1 nests under o1 (same band), so the placeholders follow c1.
    expect(placement.queued.get('c1')).toEqual([
      { key: 'r1:3', name: 'e2e-release', projectName: 'orbit', waitsOn: ['orbit-api', 'billing-retry'] },
    ]);
    // Placeholders are not sessions: no cursor stop, no band count.
    expect(ids(nodes)).toEqual(['c2', 'o1', 'c1']);
  });

  it('no queued entry for an orchestrator with none queued, or with no fleet', () => {
    const all = [orch('o1'), orch('o2')];
    const fleets = { o1: fleet('o1', [step(1, 'done', 'c1')]) };
    const { placement } = placeOrchestratorChildren(groupSessionsByState(all), all, fleets);
    expect(placement.queued.size).toBe(0);
  });

  it('returns the very same nodes when there is no orchestrator relation at all', () => {
    const all = [session('a', { status: 'running' }), session('b')];
    const before = groupSessionsByState(all);
    const { nodes } = placeOrchestratorChildren(before, all, {});
    expect(nodes).toBe(before);
  });
});

describe('viaLine', () => {
  it('formats the second line', () => {
    expect(viaLine('rel', 3)).toBe('via rel · step 3');
    expect(viaLine('rel')).toBe('via rel');
  });
});
