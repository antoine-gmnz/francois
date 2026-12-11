// orchestrator FR-21 — what an orchestrator asks of you, derived from its FleetState and the
// sessions store. Pure: the roster row, the header pill and the plan notification all read it.

import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../contract/common';
import type { FleetState, FleetStep, FleetStepState, PlanStep, SpawnPlan } from '../../contract/orchestrator';
import {
  budgetHolds,
  conductingOrchestratorIds,
  needsYouCount,
  orchestratorPhase,
  orchestratorPillText,
  orchestratorRosterLine,
  pendingOrchestratorIds,
  rosterAttentionIds,
  sessionNeedsYou,
  spawnPlanLabel,
} from './orchestrator-attention';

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

const orch = (id: string, status: SessionStatus = 'idle') => session(id, { status, orchestrator: { scope: ['p1'] } });
const child = (id: string, parentId: string, status: SessionStatus = 'running') => session(id, { parentId, status, projectId: 'p1' });

function planStep(name: string): PlanStep {
  return {
    name,
    task: `do ${name}`,
    projectId: 'p1',
    projectName: 'orbit',
    modelId: 'm',
    modelLabel: 'M',
    permissionMode: 'acceptEdits',
    worktree: true,
    branch: `feat/${name}`,
    baseRef: 'main',
    after: [],
  };
}

function step(index: number, state: FleetStepState, sessionId?: string): FleetStep {
  return { key: `r1:${index}`, requestId: 'r1', index, step: planStep(`s${index}`), state, sessionId, afterKeys: [] };
}

function plan(n: number, requestId = 'r2'): SpawnPlan {
  return { requestId, orchestratorId: 'o1', createdAt: 0, steps: Array.from({ length: n }, (_, i) => planStep(`p${i}`)), argv: '' };
}

function fleet(over: Partial<FleetState> = {}): FleetState {
  return {
    orchestratorId: 'o1',
    paused: false,
    steps: [],
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000 },
    ...over,
  };
}

describe('orchestratorPhase', () => {
  it('is quiet without a fleet, and with a fleet that has nothing active or pending', () => {
    expect(orchestratorPhase(undefined, [])).toEqual({ kind: 'quiet' });
    expect(orchestratorPhase(fleet({ steps: [step(1, 'done', 'c1')] }), [])).toEqual({ kind: 'quiet' });
  });

  it('is pending with the plan size when a plan waits on you', () => {
    expect(orchestratorPhase(fleet({ pending: plan(3) }), [])).toEqual({ kind: 'pending', planSize: 3 });
  });

  it('pending wins over conducting — the plan is what asks for you', () => {
    const f = fleet({ pending: plan(2), steps: [step(1, 'active', 'c1')] });
    expect(orchestratorPhase(f, [child('c1', 'o1')]).kind).toBe('pending');
  });

  it('conducts while a step is active; N is the live-step meter, k the children blocked on you', () => {
    const f = fleet({
      steps: [step(1, 'active', 'c1'), step(2, 'active', 'c2'), step(3, 'done', 'c3'), step(4, 'queued')],
      meters: { active: 2, maxParallel: 4, sessions: 4, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 1 },
    });
    const sessions = [child('c1', 'o1'), child('c2', 'o1', 'awaiting_approval'), child('c3', 'o1', 'idle')];
    expect(orchestratorPhase(f, sessions)).toEqual({ kind: 'conducting', sessions: 4, needsYou: 1 });
  });

  it('a queued-only (paused) fleet is not conducting', () => {
    expect(orchestratorPhase(fleet({ paused: true, steps: [step(1, 'queued')] }), []).kind).toBe('quiet');
  });
});

describe('needsYouCount', () => {
  it('counts only this orchestrator’s children parked on an approval or a question', () => {
    const sessions = [
      child('a', 'o1', 'awaiting_approval'),
      child('b', 'o1', 'awaiting_input'),
      child('c', 'o1', 'running'),
      child('d', 'other', 'awaiting_approval'),
      session('e', { status: 'awaiting_approval' }),
    ];
    expect(needsYouCount('o1', sessions)).toBe(2);
  });
});

describe('orchestratorRosterLine', () => {
  it('reads Wants to spawn N sessions, singular for one', () => {
    expect(orchestratorRosterLine({ kind: 'pending', planSize: 3 })).toEqual({ text: 'Wants to spawn 3 sessions', needsYou: null });
    expect(orchestratorRosterLine({ kind: 'pending', planSize: 1 })).toEqual({ text: 'Wants to spawn 1 session', needsYou: null });
  });

  it('reads Conducting N sessions · k needs you, dropping the suffix at 0', () => {
    expect(orchestratorRosterLine({ kind: 'conducting', sessions: 5, needsYou: 1 })).toEqual({
      text: 'Conducting 5 sessions',
      needsYou: '· 1 needs you',
    });
    expect(orchestratorRosterLine({ kind: 'conducting', sessions: 1, needsYou: 0 })).toEqual({ text: 'Conducting 1 session', needsYou: null });
  });

  it('says nothing when quiet', () => {
    expect(orchestratorRosterLine({ kind: 'quiet' })).toBeNull();
  });
});

describe('orchestratorPillText', () => {
  it('reads Waiting on you · plan of N / Conducting · N sessions (elapsed is the caller’s)', () => {
    expect(orchestratorPillText({ kind: 'pending', planSize: 4 })).toBe('Waiting on you · plan of 4');
    expect(orchestratorPillText({ kind: 'conducting', sessions: 5, needsYou: 2 })).toBe('Conducting · 5 sessions');
    expect(orchestratorPillText({ kind: 'conducting', sessions: 1, needsYou: 0 })).toBe('Conducting · 1 session');
    expect(orchestratorPillText({ kind: 'quiet' })).toBeNull();
  });
});

describe('pendingOrchestratorIds', () => {
  it('names orchestrators whose fleet holds a pending plan — and only orchestrators', () => {
    const fleets = { o1: fleet({ pending: plan(2) }), o2: fleet({ orchestratorId: 'o2' }), x: fleet({ orchestratorId: 'x', pending: plan(1) }) };
    const sessions = [orch('o1'), orch('o2'), session('x'), child('c1', 'o1', 'awaiting_approval')];
    expect([...pendingOrchestratorIds(sessions, fleets)]).toEqual(['o1']);
  });
});

describe('sessionNeedsYou (FR-21 — one rule app-wide)', () => {
  it('a parked session needs you, a pending orchestrator too, nothing else', () => {
    const pending = new Set(['o1']);
    expect(sessionNeedsYou(session('a', { status: 'awaiting_approval' }), pending)).toBe(true);
    expect(sessionNeedsYou(session('q', { status: 'awaiting_input' }), pending)).toBe(true);
    expect(sessionNeedsYou(orch('o1', 'idle'), pending)).toBe(true);
    expect(sessionNeedsYou(orch('o2', 'running'), pending)).toBe(false);
    expect(sessionNeedsYou(session('r', { status: 'running' }), pending)).toBe(false);
  });

  it('without pending ids it is the status rule alone', () => {
    expect(sessionNeedsYou(orch('o1', 'idle'))).toBe(false);
    expect(sessionNeedsYou(session('a', { status: 'awaiting_approval' }))).toBe(true);
  });
});

describe('spawnPlanLabel', () => {
  it('names the ask the notification carries', () => {
    expect(spawnPlanLabel(3)).toBe('spawn 3 sessions');
    expect(spawnPlanLabel(1)).toBe('spawn 1 session');
  });
});

describe('a spent token budget (FRAN-71)', () => {
  const spent = { ...fleet().meters, tokensUsed: 3_000_000 };

  it('holds the fleet while a step is active or queued', () => {
    expect(budgetHolds(fleet({ meters: spent, steps: [step(1, 'done'), step(2, 'queued')] }))).toBe(true);
    expect(budgetHolds(fleet({ meters: spent, steps: [step(1, 'active')] }))).toBe(true);
  });

  it('says nothing once every step settled, under budget, or without a fleet', () => {
    expect(budgetHolds(fleet({ meters: spent, steps: [step(1, 'done'), step(2, 'failed')] }))).toBe(false);
    expect(budgetHolds(fleet({ steps: [step(1, 'active')] }))).toBe(false);
    expect(budgetHolds(undefined)).toBe(false);
  });

  it('puts the orchestrator in the roster’s NEEDS YOU without touching the app-wide rule', () => {
    const fleets = { o1: fleet({ meters: spent, steps: [step(1, 'active')] }), o2: fleet({ orchestratorId: 'o2', pending: plan(1) }) };
    const sessions = [orch('o1'), orch('o2')];
    expect([...rosterAttentionIds(sessions, fleets)].sort()).toEqual(['o1', 'o2']);
    expect([...pendingOrchestratorIds(sessions, fleets)]).toEqual(['o2']);
  });
});

describe('conductingOrchestratorIds (FRAN-70)', () => {
  it('names an orchestrator with an active step, or a child whose turn is live', () => {
    const fleets = { o1: fleet({ steps: [step(1, 'active')] }), o2: fleet({ orchestratorId: 'o2', steps: [step(1, 'done', 'c2')] }) };
    const sessions = [orch('o1'), orch('o2'), orch('o3'), child('c2', 'o2', 'running'), child('c3', 'o3', 'idle')];
    expect([...conductingOrchestratorIds(sessions, fleets)].sort()).toEqual(['o1', 'o2']);
  });
});
