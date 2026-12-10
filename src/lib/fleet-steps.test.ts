// orchestrator FR-20 / §8 "60" — one numbering rule for a fleet's steps, shared by the Fleet's
// cards and the roster's `via … · step n`.

import { describe, expect, it } from 'vitest';
import type { FleetState, FleetStep, FleetStepState } from '../../contract/orchestrator';
import { fleetStepNumbers, fleetStepNumberOf } from './fleet-steps';

function step(requestId: string, index: number, state: FleetStepState, sessionId?: string): FleetStep {
  return {
    key: `${requestId}:${index}`,
    requestId,
    index,
    step: {
      name: `s${index}`,
      task: 't',
      projectId: 'p',
      projectName: 'p',
      modelId: 'm',
      modelLabel: 'M',
      permissionMode: 'acceptEdits',
      worktree: true,
      after: [],
    },
    state,
    sessionId,
    afterKeys: [],
  };
}

function fleet(steps: FleetStep[]): FleetState {
  return {
    orchestratorId: 'o1',
    paused: false,
    steps,
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 1 },
  };
}

describe('fleetStepNumbers', () => {
  it('numbers by painted position among the non-dropped steps, in fleet order', () => {
    const f = fleet([step('r1', 1, 'done', 'a'), step('r1', 2, 'dropped'), step('r1', 3, 'active', 'c')]);
    expect([...fleetStepNumbers(f)]).toEqual([
      ['r1:1', 1],
      ['r1:3', 2],
    ]);
    expect(fleetStepNumberOf(f, 'c')).toBe(2);
  });

  it('keeps counting across a second accepted plan (whose index restarts at 1)', () => {
    const f = fleet([step('r1', 1, 'done', 'a'), step('r1', 2, 'done', 'b'), step('r2', 1, 'active', 'c')]);
    expect(fleetStepNumberOf(f, 'c')).toBe(3);
    expect(fleetStepNumberOf(f, 'a')).toBe(1);
  });

  it('a dropped step, an unknown child, or no fleet has no number', () => {
    const f = fleet([step('r1', 1, 'dropped', 'gone')]);
    expect(fleetStepNumberOf(f, 'gone')).toBeUndefined();
    expect(fleetStepNumberOf(f, 'nope')).toBeUndefined();
    expect(fleetStepNumberOf(undefined, 'a')).toBeUndefined();
    expect(fleetStepNumbers(undefined).size).toBe(0);
  });
});
