// Shared builders for the fleet tests — fleet-view, fleet-card-view, and the card rendering.

import type { SessionMeta, SessionStatus } from '../../../contract/common';
import type { FleetState, FleetStep, FleetStepState, PlanStep } from '../../../contract/orchestrator';

export function plan(name: string, over: Partial<PlanStep> = {}): PlanStep {
  return {
    name,
    task: `do ${name}`,
    projectId: 'p1',
    projectName: 'orbit',
    modelId: 'm',
    modelLabel: 'Opus',
    permissionMode: 'acceptEdits',
    worktree: true,
    branch: `feat/${name}`,
    baseRef: 'main',
    after: [],
    ...over,
  };
}

export function step(index: number, name: string, state: FleetStepState, over: Partial<FleetStep> = {}): FleetStep {
  return { key: `r1:${index}`, requestId: 'r1', index, step: plan(name), state, afterKeys: [], ...over };
}

export function child(id: string, status: SessionStatus, over: Partial<SessionMeta> = {}): SessionMeta {
  return { id, name: id, status, parentId: 'orch', startedAt: 0, lastActivityAt: 0, contextUsedTokens: 0, contextLimitTokens: 0, ...over } as SessionMeta;
}

export function fleet(steps: FleetStep[], over: Partial<FleetState> = {}, meters: Partial<FleetState['meters']> = {}): FleetState {
  return {
    orchestratorId: 'orch',
    paused: false,
    steps,
    meters: { active: 0, maxParallel: 4, sessions: steps.length, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000, ...meters },
    ...over,
  };
}
