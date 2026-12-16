// Test builders for an epic's fleet (jira-epic-cohorte): ticket steps and the cohorte roots their
// features are read from.

import type { CohorteFeatureState } from '../../contract/cohorte-native-v4';
import type { FleetState, FleetStep, FleetStepCohorte, FleetStepState, TicketStep } from '../../contract/orchestrator';
import type { CohorteRoots } from './fleet-ticket';

export const ROOT = '/repo/orbit';

export function ticketStep(
  index: number,
  state: FleetStepState,
  over: { key?: string; name?: string; after?: number[]; cohorte?: Partial<FleetStepCohorte>; ticket?: Partial<TicketStep>; sessionId?: string; error?: FleetStep['error']; endedAt?: number } = {},
): FleetStep {
  const key = over.key ?? `ORB-${400 + index}`;
  return {
    key: `r1:${index}`,
    requestId: 'r1',
    index,
    step: {
      name: over.name ?? `step-${index}`,
      task: `Summary of ${key}`,
      projectId: 'p',
      projectName: 'orbit',
      modelId: '',
      modelLabel: '',
      permissionMode: 'default',
      worktree: true,
      after: over.after ?? [],
      ticket: { ref: { key, site: 'acme.atlassian.net', id: String(index), url: `https://acme.atlassian.net/browse/${key}`, summary: `Summary of ${key}`, type: 'Story' }, root: ROOT, cohorteId: `${key.toLowerCase()}-x`, ...over.ticket },
    },
    state,
    sessionId: over.sessionId,
    afterKeys: (over.after ?? []).map((i) => `r1:${i}`),
    error: over.error,
    endedAt: over.endedAt,
    cohorte: { status: null, phase: null, pr: null, costUsd: 0, holdsSlot: false, ...over.cohorte },
  };
}

export function epicFleet(steps: FleetStep[], over: Partial<FleetState['meters']> = {}, paused = false): FleetState {
  return {
    orchestratorId: 'o1',
    paused,
    steps,
    meters: { active: 0, maxParallel: 2, sessions: steps.length, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000, costUsd: 0, ...over },
  };
}

/** The roots that hold these features, each keyed by its ticket id. */
export function rootsOf(...states: CohorteFeatureState[]): CohorteRoots {
  return { [ROOT]: { features: Object.fromEntries(states.map((s) => [s.feature.ticketId, s])) } };
}
