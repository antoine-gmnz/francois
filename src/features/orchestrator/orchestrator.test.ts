import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../../contract/common';
import type { OrchestratorPlan, OrchestratorState, PlanStep } from '../../../contract/orchestrator-session';
import {
  addDraft,
  childView,
  conductingCount,
  dependsLabel,
  draftsFromPlan,
  draftsToEdits,
  draftsUnchanged,
  dropDraft,
  fleetCounts,
  formatTokens,
  headerChip,
  isValidBranch,
  limitsError,
  moveDraft,
  orchestratorNeedsYou,
  orchestratorRosterLine,
  planSummary,
  stepInRange,
  stepGlyph,
  stepTokenBudget,
  stepView,
  tokensLabel,
  updateDraft,
  validateDrafts,
  viaLine,
  waitsLine,
} from './orchestrator';

function step(index: number, over: Partial<PlanStep> = {}): PlanStep {
  return { index, name: `s${index}`, projectId: 'p1', brief: 'do it', dependsOn: [], state: 'queued', argvPreview: '', ...over };
}

function plan(steps: PlanStep[], state: OrchestratorPlan['state'] = 'proposed'): OrchestratorPlan {
  return { id: 'pl', state, steps, proposedAt: 0 };
}

function orch(over: Partial<OrchestratorState> = {}): OrchestratorState {
  return { sessionId: 'o1', plan: null, paused: false, tokensUsed: 0, tokensPartial: false, budgetReached: false, spawnedTotal: 0, liveChildren: 0, ...over };
}

function session(id: string, status: SessionStatus = 'running', over: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id,
    name: id,
    cwd: '/r',
    model: { id: 'm', label: 'M' },
    status,
    contextUsedTokens: 0,
    contextLimitTokens: 0,
    startedAt: 0,
    lastActivityAt: 0,
    permissionMode: 'default',
    permissionModeSince: 0,
    runtime: 'native',
    accountId: 'default',
    agentRuntime: 'claude-code',
    protocol: 'anthropic',
    responseMode: 'default',
    allowGit: false,
    ...over,
  };
}

describe('figures', () => {
  it('formats tokens as the meters read them', () => {
    expect(formatTokens(900)).toBe('900');
    expect(formatTokens(134_000)).toBe('134K');
    expect(formatTokens(1_200_000)).toBe('1.2M');
    expect(formatTokens(3_000_000)).toBe('3M');
  });

  it('labels the Tokens meter with ≈ when the count is partial', () => {
    expect(tokensLabel({ tokensUsed: 1_200_000, tokensPartial: false }, 3_000_000)).toBe('1.2M / 3M');
    expect(tokensLabel({ tokensUsed: 1_200_000, tokensPartial: true }, null)).toBe('≈1.2M');
  });

  it('steps the token budget by 500K with — below the first step', () => {
    expect(stepTokenBudget(null, 1)).toBe(500_000);
    expect(stepTokenBudget(null, -1)).toBeNull();
    expect(stepTokenBudget(500_000, -1)).toBeNull();
    expect(stepTokenBudget(1_000_000, -1)).toBe(500_000);
    expect(stepTokenBudget(750_000, 1)).toBe(1_000_000);
    expect(stepTokenBudget(750_000, -1)).toBe(500_000);
  });

  it('clamps the limit steppers to the contract range', () => {
    expect(stepInRange(16, 1, { min: 1, max: 16 })).toBe(16);
    expect(stepInRange(1, -1, { min: 1, max: 16 })).toBe(1);
    expect(stepInRange(4, 1, { min: 1, max: 16 })).toBe(5);
  });

  it('rejects out-of-range limits with a sentence', () => {
    expect(limitsError({ maxParallel: 4, maxSessions: 8, tokenBudget: null })).toBeNull();
    expect(limitsError({ maxParallel: 0, maxSessions: 8, tokenBudget: null })).toMatch(/parallel/);
    expect(limitsError({ maxParallel: 4, maxSessions: 65, tokenBudget: null })).toMatch(/Max sessions/);
    expect(limitsError({ maxParallel: 8, maxSessions: 4, tokenBudget: null })).toMatch(/at least/);
    expect(limitsError({ maxParallel: 1, maxSessions: 1, tokenBudget: 5_000 })).toMatch(/budget/);
  });
});

describe('step + child state', () => {
  it('maps child statuses onto card variants (idle reads as done — FR-10)', () => {
    expect(childView('running')).toBe('running');
    expect(childView('starting')).toBe('running');
    expect(childView('awaiting_approval')).toBe('needs-you');
    expect(childView('awaiting_input')).toBe('needs-you');
    expect(childView('idle')).toBe('done');
    expect(childView('error')).toBe('errored');
  });

  it('a spawned step whose child is gone reads as removed (§7)', () => {
    expect(stepView(step(1, { state: 'spawned', sessionId: 'c1' }), undefined)).toBe('removed');
    expect(stepView(step(1, { state: 'spawned', sessionId: 'c1' }), session('c1', 'idle'))).toBe('done');
    expect(stepView(step(1, { state: 'blocked' }), undefined)).toBe('blocked');
  });

  it('picks the state glyph per variant', () => {
    expect(stepGlyph('running')).toBe('running');
    expect(stepGlyph('needs-you')).toBe('approval');
    expect(stepGlyph('done')).toBe('done');
    expect(stepGlyph('blocked')).toBe('failed');
    expect(stepGlyph('queued')).toBe('pending');
    expect(stepGlyph('draft')).toBe('pending');
  });

  it('counts the Fleet header by state', () => {
    const sessions = new Map([
      ['a', session('a', 'running')],
      ['b', session('b', 'awaiting_approval')],
      ['c', session('c', 'idle')],
    ]);
    const steps = [
      step(1, { state: 'spawned', sessionId: 'a' }),
      step(2, { state: 'spawned', sessionId: 'b' }),
      step(3, { state: 'spawned', sessionId: 'c' }),
      step(4, { state: 'queued' }),
      step(5, { state: 'failed' }),
    ];
    expect(fleetCounts(steps, sessions)).toEqual({ running: 1, needsYou: 1, done: 1, queued: 1 });
  });

  it('names the dependencies of a queued step', () => {
    const steps = [step(1, { name: 'orbit-api' }), step(2, { name: 'billing-retry' }), step(3, { dependsOn: [1, 2] })];
    expect(dependsLabel([1, 2])).toBe('after 1 · 2');
    expect(dependsLabel([])).toBe('');
    expect(waitsLine(steps[2], steps)).toBe('Starts when orbit-api and billing-retry finish');
    expect(waitsLine(step(4, { dependsOn: [1] }), steps)).toBe('Starts when orbit-api finishes');
  });
});

describe('orchestrator lines (FR-23)', () => {
  const children = [session('a', 'running'), session('b', 'awaiting_approval')];

  it('a proposed plan or a reached budget is blocked on you', () => {
    expect(orchestratorNeedsYou(orch({ plan: plan([step(1)]) }))).toBe(true);
    expect(orchestratorNeedsYou(orch({ budgetReached: true }))).toBe(true);
    expect(orchestratorNeedsYou(orch({ plan: plan([step(1)], 'approved') }))).toBe(false);
    expect(orchestratorNeedsYou(undefined)).toBe(false);
  });

  it('reads the roster line', () => {
    expect(orchestratorRosterLine(orch({ plan: plan([step(1), step(2)]) }), [])).toEqual({ text: 'Wants to spawn 2 sessions', needsYou: 0, attention: true });
    expect(orchestratorRosterLine(orch({ budgetReached: true }), children).text).toBe('Budget reached');
    const approved = orch({ plan: plan([step(1), step(2), step(3, { state: 'dropped' })], 'approved') });
    expect(orchestratorRosterLine(approved, children)).toEqual({ text: 'Conducting 2 sessions', needsYou: 1, attention: false });
    expect(conductingCount(undefined, children)).toBe(2);
  });

  it('reads the header chip', () => {
    expect(headerChip(orch({ plan: plan([step(1)]) }), [])).toEqual({ tone: 'approval', label: 'Waiting on you · plan of 1' });
    expect(headerChip(orch({ plan: plan([step(1)], 'approved') }), []).label).toBe('Conducting · 1 session');
    expect(headerChip(orch({ paused: true, plan: plan([step(1)], 'approved') }), []).tone).toBe('idle');
    expect(headerChip(orch(), []).label).toBe('No plan yet');
  });

  it('says which orchestrator and step a child belongs to', () => {
    const parent = session('o1', 'running', {
      name: 'release-0.47',
      orchestrator: {
        goal: 'g',
        scope: ['p1'],
        limits: { maxParallel: 4, maxSessions: 8, tokenBudget: null },
        childDefaults: { worktree: true, allowGit: false },
        askBeforeSpawn: true,
        allowNested: false,
      },
    });
    const child = session('c1', 'awaiting_approval', { parentSessionId: 'o1' });
    const states = { o1: orch({ plan: plan([step(1), step(2, { state: 'spawned', sessionId: 'c1' })], 'approved') }) };
    expect(viaLine(child, [parent, child], states)).toBe('via release-0.47 · step 2');
    expect(viaLine(child, [parent, child], {})).toBe('via release-0.47');
    expect(viaLine(session('x'), [parent], states)).toBeNull();
    // a plain (non-orchestrator) parent carries no via line
    expect(viaLine(session('c2', 'idle', { parentSessionId: 'p' }), [session('p')], {})).toBeNull();
  });

  it('summarises a plan for the approval card', () => {
    expect(planSummary(plan([step(1), step(2), step(3, { dependsOn: [1] })]), 4)).toBe('2 start now, 1 waits on earlier steps or a free slot.');
    expect(planSummary(plan([step(1), step(2)]), 4)).toBe('All 2 start as soon as you approve.');
  });
});

describe('draft cards', () => {
  const proposed = plan([
    step(1, { name: 'orbit-api', state: 'draft' }),
    step(2, { name: 'billing', state: 'draft', branch: 'feat/b' }),
    step(3, { name: 'e2e', state: 'draft', dependsOn: [1, 2] }),
  ]);
  const ctx = { scope: ['p1', 'p2'], maxSessions: 8, spawnedTotal: 0 };

  it('round-trips an untouched plan and sends no edits', () => {
    const drafts = draftsFromPlan(proposed);
    expect(draftsUnchanged(proposed, drafts)).toBe(true);
    expect(draftsToEdits(drafts)[2]).toEqual({ name: 'e2e', project: 'p1', brief: 'do it', dependsOn: [1, 2] });
    expect(draftsToEdits(drafts)[1].branch).toBe('feat/b');
  });

  it('renumbers dependencies after a drop and a reorder (FR-9)', () => {
    let drafts = draftsFromPlan(proposed);
    drafts = dropDraft(drafts, drafts[0].key);
    expect(draftsToEdits(drafts).map((e) => [e.name, e.dependsOn])).toEqual([
      ['billing', []],
      ['e2e', [1]],
    ]);
    drafts = moveDraft(draftsFromPlan(proposed), 1, 0);
    expect(draftsToEdits(drafts).map((e) => [e.name, e.dependsOn])).toEqual([
      ['billing', []],
      ['orbit-api', []],
      ['e2e', [2, 1]],
    ]);
    expect(draftsUnchanged(proposed, drafts)).toBe(false);
  });

  it('edits and adds steps with unique names', () => {
    let drafts = updateDraft(draftsFromPlan(proposed), 'step-1', { name: 'auth', brief: ' new ' });
    expect(draftsToEdits(drafts)[0]).toMatchObject({ name: 'auth', brief: 'new' });
    drafts = addDraft(drafts, 'p2');
    expect(drafts[3]).toMatchObject({ name: 'session-4', projectId: 'p2', brief: '' });
  });

  it('validates with the FR-5 rules, first failure wins', () => {
    const drafts = draftsFromPlan(proposed);
    expect(validateDrafts(drafts, ctx)).toBeNull();
    expect(validateDrafts([], ctx)?.step).toBe(0);
    expect(validateDrafts(drafts, { ...ctx, maxSessions: 4, spawnedTotal: 2 })?.message).toMatch(/max sessions/);
    expect(validateDrafts(updateDraft(drafts, 'step-2', { name: 'Bad Name' }), ctx)).toMatchObject({ step: 2 });
    expect(validateDrafts(updateDraft(drafts, 'step-2', { name: 'orbit-api' }), ctx)?.message).toMatch(/already named/);
    expect(validateDrafts(updateDraft(drafts, 'step-1', { projectId: 'p9' }), ctx)?.message).toMatch(/scope/);
    expect(validateDrafts(updateDraft(drafts, 'step-1', { brief: '  ' }), ctx)?.message).toMatch(/brief/);
    expect(validateDrafts(updateDraft(drafts, 'step-1', { branch: 'bad..ref' }), ctx)?.message).toMatch(/branch/);
    // a reorder that puts e2e before its dependency is refused
    expect(validateDrafts(moveDraft(drafts, 2, 0), ctx)).toMatchObject({ step: 1, message: expect.stringMatching(/earlier/) });
  });

  it('checks branch names loosely', () => {
    expect(isValidBranch('feat/auth-retry')).toBe(true);
    expect(isValidBranch('release/0.47')).toBe(true);
    expect(isValidBranch('a b')).toBe(false);
    expect(isValidBranch('x.lock')).toBe(false);
    expect(isValidBranch('/x')).toBe(false);
  });
});
