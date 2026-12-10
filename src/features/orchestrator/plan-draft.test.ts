import { describe, expect, it } from 'vitest';
import type { AppError } from '../../../contract/common';
import type { ConversationBlock, ToolConversationBlock } from '../../../contract/conversation-view';
import type { OrchestratorConfig, PlanStep, SpawnPlan } from '../../../contract/orchestrator';
import {
  addStep,
  afterLabel,
  anchorCandidates,
  anchorScanKey,
  bashInFlight,
  parseAnchorScan,
  placePlanCard,
  rebaseDraft,
  type PlanPlacementHeld,
  draftFromPlan,
  dropStep,
  editStep,
  decideInput,
  dropInsertion,
  isApproveChord,
  saveFailure,
  isDirty,
  moveStep,
  planAge,
  planAnchor,
  planChips,
  planErrorOf,
  planHeadline,
  planSummary,
  spawnTitle,
  toEditPlanInput,
  type PlanDraft,
} from './plan-draft';

function step(name: string, over: Partial<PlanStep> = {}): PlanStep {
  return {
    name,
    task: `do ${name}`,
    projectId: 'p-orbit',
    projectName: 'orbit',
    modelId: 'sonnet-5',
    modelLabel: 'Sonnet 5',
    permissionMode: 'acceptEdits',
    worktree: true,
    branch: `feat/${name}`,
    baseRef: 'main',
    after: [],
    ...over,
  };
}

function plan(steps: PlanStep[]): SpawnPlan {
  return { requestId: 'req-1', orchestratorId: 'o1', createdAt: 0, steps, argv: 'francois session spawn ×N' };
}

const config: OrchestratorConfig = {
  goal: 'ship',
  scope: ['p-orbit', 'p-docs'],
  limits: { maxParallel: 4, maxSessions: 8, tokenBudget: 3_000_000 },
  childDefaults: { permissionMode: 'acceptEdits', worktree: true, allowGit: false },
  askBeforeSpawning: true,
};

const names = (d: PlanDraft) => d.steps.map((s) => s.name);
const afters = (d: PlanDraft) => d.steps.map((s) => s.after);

// a, b, c(after 1·2), d, e(after 3)
const five = () =>
  draftFromPlan(
    plan([step('a'), step('b'), step('c', { after: [1, 2] }), step('d'), step('e', { after: [3] })]),
  );

describe('draftFromPlan', () => {
  it('copies the steps under stable, unique local keys', () => {
    const d = five();
    expect(d.requestId).toBe('req-1');
    expect(names(d)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(new Set(d.steps.map((s) => s.key)).size).toBe(5);
  });
});

describe('moveStep (reorder remaps after by identity)', () => {
  it('remaps every after to the moved steps’ new indexes', () => {
    // move d (index 3) to the top: d, a, b, c(after a·b = 2·3), e(after c = 4)
    const d = moveStep(five(), 3, 0);
    expect(names(d)).toEqual(['d', 'a', 'b', 'c', 'e']);
    expect(afters(d)).toEqual([[], [], [], [2, 3], [4]]);
  });

  it('keeps keys with their steps', () => {
    const before = five();
    const after = moveStep(before, 0, 4);
    expect(after.steps[4]!.key).toBe(before.steps[0]!.key);
  });

  it('is a no-op for an out-of-range or identical move', () => {
    const d = five();
    expect(moveStep(d, 2, 2)).toBe(d);
    expect(moveStep(d, 9, 0)).toBe(d);
    expect(moveStep(d, 0, -1)).toBe(d);
  });

  it('strips a dependency the dependent was dragged above (dependent moved up)', () => {
    // c (after 1·2) dragged to the top: it now sits above both a and b.
    const d = moveStep(five(), 2, 0);
    expect(names(d)).toEqual(['c', 'a', 'b', 'd', 'e']);
    expect(d.steps[0]!.after).toEqual([]);
    // e still waits on c, now step 1.
    expect(d.steps[4]!.after).toEqual([1]);
  });

  it('strips only the dependencies that ended up below (partial)', () => {
    // c dragged between a and b: a stays above (kept), b falls below (stripped).
    const d = moveStep(five(), 2, 1);
    expect(names(d)).toEqual(['a', 'c', 'b', 'd', 'e']);
    expect(d.steps[1]!.after).toEqual([1]);
  });

  it('strips the dependency from the NON-moved dependent when the dependency is dragged down past it', () => {
    // a dragged to the bottom: c (not moved) loses a, keeps b.
    const d = moveStep(five(), 0, 4);
    expect(names(d)).toEqual(['b', 'c', 'd', 'e', 'a']);
    expect(d.steps[1]!.after).toEqual([1]);
    expect(d.steps[3]!.after).toEqual([2]);
    expect(d.steps[4]!.after).toEqual([]);
  });

  it('never leaves a forward or self reference anywhere', () => {
    for (let from = 0; from < 5; from++) {
      for (let to = 0; to < 5; to++) {
        moveStep(five(), from, to).steps.forEach((s, i) => s.after.forEach((a) => expect(a).toBeLessThan(i + 1)));
      }
    }
  });
});

describe('dropStep', () => {
  it('removes the step from every dependent and shifts later indexes down', () => {
    // drop b (index 1): a, c(after a = 1), d, e(after c = 2)
    const d = dropStep(five(), 1);
    expect(names(d)).toEqual(['a', 'c', 'd', 'e']);
    expect(afters(d)).toEqual([[], [1], [], [2]]);
  });

  it('drops a dependency completely', () => {
    const d = dropStep(five(), 2);
    expect(names(d)).toEqual(['a', 'b', 'd', 'e']);
    expect(d.steps[3]!.after).toEqual([]);
  });

  it('is a no-op out of range', () => {
    const d = five();
    expect(dropStep(d, 7)).toBe(d);
  });
});

describe('addStep', () => {
  const projects = [
    { id: 'p-orbit', name: 'orbit' },
    { id: 'p-docs', name: 'docs' },
  ];

  it('appends a step with the child defaults and the first scope project, no after', () => {
    const d = addStep(five(), { config: { ...config, childDefaults: { ...config.childDefaults, modelId: 'opus-5' } }, projects });
    const s = d.steps[5]!;
    expect(s.projectId).toBe('p-orbit');
    expect(s.projectName).toBe('orbit');
    expect(s.modelId).toBe('opus-5');
    expect(s.permissionMode).toBe('acceptEdits');
    expect(s.worktree).toBe(true);
    expect(s.branch).toBeUndefined();
    expect(s.baseRef).toBeUndefined();
    expect(s.after).toEqual([]);
    expect(s.task).toBe('');
    expect(names(d).filter((n) => n === s.name)).toHaveLength(1);
  });

  it('uses the child defaults baseRef when it has one', () => {
    const d = addStep(five(), { config: { ...config, childDefaults: { ...config.childDefaults, baseRef: 'release' } }, projects });
    expect(d.steps[5]!.baseRef).toBe('release');
  });

  it('falls back to a plan step’s model (same project first) when the defaults name none', () => {
    const base = draftFromPlan(
      plan([step('x', { projectId: 'p-docs', modelId: 'haiku', modelLabel: 'Haiku' }), step('y', { modelId: 'opus-5', modelLabel: 'Opus 5' })]),
    );
    const d = addStep(base, { config, projects });
    expect(d.steps[2]!.modelId).toBe('opus-5');
    expect(d.steps[2]!.modelLabel).toBe('Opus 5');
  });

  it('works without a config (first plan step’s project and model, project checkout off)', () => {
    const base = draftFromPlan(plan([step('x', { projectId: 'p-docs', projectName: 'docs' })]));
    const d = addStep(base, { config: undefined, projects });
    expect(d.steps[1]!.projectId).toBe('p-docs');
    expect(d.steps[1]!.modelId).toBe('sonnet-5');
  });

  it('picks a name not already in the plan', () => {
    const base = draftFromPlan(plan([step('step-2')]));
    const d = addStep(base, { config, projects });
    expect(d.steps[1]!.name).toBe('step-3');
    expect(new Set(d.steps.map((s) => s.key)).size).toBe(2);
  });
});

describe('editStep', () => {
  it('patches one field of one step', () => {
    const d = editStep(five(), 1, { task: 'new task' });
    expect(d.steps[1]!.task).toBe('new task');
    expect(d.steps[0]!.task).toBe('do a');
  });

  it('turning worktree off clears branch and baseRef', () => {
    const d = editStep(five(), 0, { worktree: false });
    expect(d.steps[0]!.branch).toBeUndefined();
    expect(d.steps[0]!.baseRef).toBeUndefined();
  });
});

describe('isDirty', () => {
  const p = plan([step('a'), step('b', { after: [1] })]);

  it('is clean straight from the plan', () => {
    expect(isDirty(draftFromPlan(p), p)).toBe(false);
  });

  it('is dirty after an edit, a move, a drop or an add', () => {
    expect(isDirty(editStep(draftFromPlan(p), 0, { name: 'z' }), p)).toBe(true);
    expect(isDirty(moveStep(draftFromPlan(p), 1, 0), p)).toBe(true);
    expect(isDirty(dropStep(draftFromPlan(p), 1), p)).toBe(true);
    expect(isDirty(addStep(draftFromPlan(p), { config, projects: [] }), p)).toBe(true);
  });

  it('ignores display-only fields', () => {
    const d = editStep(draftFromPlan(p), 0, { projectName: 'renamed', modelLabel: 'Other' });
    expect(isDirty(d, p)).toBe(false);
  });

  it('is clean again once an edit is undone', () => {
    const d = editStep(editStep(draftFromPlan(p), 0, { task: 'x' }), 0, { task: 'do a' });
    expect(isDirty(d, p)).toBe(false);
  });

  it('compares against a different request as dirty', () => {
    expect(isDirty(draftFromPlan(p), { ...p, requestId: 'other' })).toBe(true);
  });
});

describe('toEditPlanInput', () => {
  it('drops projectName/modelLabel and the local key', () => {
    const input = toEditPlanInput(five());
    expect(input.requestId).toBe('req-1');
    const s = input.steps[2] as Record<string, unknown>;
    expect(s).not.toHaveProperty('projectName');
    expect(s).not.toHaveProperty('modelLabel');
    expect(s).not.toHaveProperty('key');
    expect(s.after).toEqual([1, 2]);
  });

  it('carries branch/baseRef only on a worktree step', () => {
    const d = draftFromPlan(plan([step('a'), step('b', { worktree: false, branch: 'stale', baseRef: 'stale' })]));
    const [a, b] = toEditPlanInput(d).steps;
    expect(a).toMatchObject({ branch: 'feat/a', baseRef: 'main' });
    expect(b).not.toHaveProperty('branch');
    expect(b).not.toHaveProperty('baseRef');
  });

  it('omits a blank branch/baseRef so the core resolves its default', () => {
    const d = editStep(five(), 0, { branch: '  ', baseRef: '' });
    const [a] = toEditPlanInput(d).steps;
    expect(a).not.toHaveProperty('branch');
    expect(a).not.toHaveProperty('baseRef');
  });
});

describe('planErrorOf', () => {
  const err = (code: AppError['code'], detail?: unknown): AppError => ({ code, message: 'nope', detail });

  it('maps INVALID_INPUT { step, field }', () => {
    expect(planErrorOf(err('INVALID_INPUT', { step: 2, field: 'branch' }))).toEqual({ step: 2, field: 'branch', message: 'nope' });
  });

  it('maps CLI_CAPABILITY_DENIED { reason, step } with the reason as the field', () => {
    expect(planErrorOf(err('CLI_CAPABILITY_DENIED', { reason: 'scope', step: 5 }))).toEqual({ step: 5, field: 'scope', message: 'nope' });
  });

  it('keeps a step-less error pane-level', () => {
    expect(planErrorOf(err('CLI_CAPABILITY_DENIED', { reason: 'pending' }))).toEqual({ field: 'pending', message: 'nope' });
    expect(planErrorOf(err('INTERNAL'))).toEqual({ message: 'nope' });
  });

  it('ignores a malformed step', () => {
    expect(planErrorOf(err('INVALID_INPUT', { step: 0, field: 'x' }))).toEqual({ field: 'x', message: 'nope' });
    expect(planErrorOf(err('INVALID_INPUT', { step: '2' }))).toEqual({ message: 'nope' });
  });

  it('never routes another code’s step onto a card', () => {
    expect(planErrorOf(err('INTERNAL', { step: 1 }))).toEqual({ message: 'nope' });
  });
});

describe('anchoring (§10.4)', () => {
  const tool = (blockId: string, over: Partial<ToolConversationBlock> = {}): ToolConversationBlock => ({
    kind: 'tool',
    blockId,
    isStreaming: false,
    tool: 'Bash',
    glyph: '●',
    glyphColor: '#8b93a3',
    bodyColor: '#8b93a3',
    summary: "francois session spawn --plan - <<'PLAN'",
    hasDetail: true,
    ...over,
  });
  const user = (blockId: string): ConversationBlock =>
    ({ kind: 'user', blockId, isStreaming: false, text: 'hi' }) as unknown as ConversationBlock;

  it('candidates: Bash rows with a detail record, newest first, capped', () => {
    const blocks: ConversationBlock[] = [
      tool('b1'),
      user('u'),
      tool('b2', { tool: 'Read' }),
      tool('b3', { hasDetail: false }),
      tool('b4'),
      tool('b5'),
    ];
    expect(anchorCandidates(blocks, 10)).toEqual(['b5', 'b4', 'b1']);
    expect(anchorCandidates(blocks, 2)).toEqual(['b5', 'b4']);
  });

  it('candidates skip a still-streaming row', () => {
    expect(anchorCandidates([tool('b1', { isStreaming: true })], 5)).toEqual([]);
  });

  it('picks the row whose output names the requestId', () => {
    const rows = [
      { blockId: 'b1', output: 'nothing here' },
      { blockId: 'b2', output: '{"requestId":"req-1","state":"awaitingApproval"}' },
    ];
    expect(planAnchor(rows, 'req-1')).toBe('b2');
  });

  it('picks the earliest when several do (the spawn, not a later wait)', () => {
    const rows = [
      { blockId: 'b1', output: 'req-1' },
      { blockId: 'b2', output: 'waited on req-1' },
    ];
    expect(planAnchor(rows, 'req-1')).toBe('b1');
  });

  it('returns null when no row matches, an output is unknown, or the id is empty', () => {
    expect(planAnchor([{ blockId: 'b1', output: null }], 'req-1')).toBeNull();
    expect(planAnchor([{ blockId: 'b1', output: 'req-2' }], 'req-1')).toBeNull();
    expect(planAnchor([{ blockId: 'b1', output: 'x' }], '')).toBeNull();
  });
});

describe('card copy', () => {
  it('chips: a per-step value only when identical across steps', () => {
    const same = planChips([step('a'), step('b')], config, undefined);
    expect(same).toEqual([
      { label: 'Model', value: 'Sonnet 5' },
      { label: 'Permissions', value: 'accept edits' },
      { label: 'Parallel', value: '4' },
      { label: 'Budget', value: '3M tokens' },
      { label: 'Git', value: 'ask' },
    ]);
    const mixed = planChips([step('a'), step('b', { modelId: 'opus', modelLabel: 'Opus', permissionMode: 'default' })], config, undefined);
    expect(mixed[0]).toEqual({ label: 'Model', value: 'mixed' });
    expect(mixed[1]).toEqual({ label: 'Permissions', value: 'mixed' });
  });

  it('chips: live meters win over the config fetched once; no config ⇒ no Git chip', () => {
    const meters = { active: 0, maxParallel: 2, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 1_500_000 };
    const chips = planChips([step('a')], undefined, meters);
    expect(chips).toEqual([
      { label: 'Model', value: 'Sonnet 5' },
      { label: 'Permissions', value: 'accept edits' },
      { label: 'Parallel', value: '2' },
      { label: 'Budget', value: '1.5M tokens' },
    ]);
    expect(planChips([step('a')], undefined, undefined)).toHaveLength(2);
    expect(planChips([step('a', { permissionMode: 'default' })], config, undefined)[1]!.value).toBe('ask');
  });

  it('summary: who starts now, who waits on whom, where they run', () => {
    const steps = [step('orbit-api'), step('billing-retry'), step('infra'), step('changelog', { after: [1] }), step('e2e', { after: [1, 2] })];
    expect(planSummary(steps, 4)).toBe(
      '3 start now, 2 wait on orbit-api and billing-retry. Each gets its own worktree off main; nothing merges without you.',
    );
  });

  it('summary: the parallel limit queues the overflow; checkouts and mixed bases', () => {
    expect(planSummary([step('a'), step('b'), step('c')], 2)).toBe(
      '2 start now, 1 waits for a free slot. Each gets its own worktree off main; nothing merges without you.',
    );
    expect(planSummary([step('a', { worktree: false }), step('b', { worktree: false })], 4)).toBe(
      '2 start now. Each runs in its project checkout; nothing merges without you.',
    );
    expect(planSummary([step('a'), step('b', { baseRef: 'dev' })], 4)).toBe(
      '2 start now. Each gets its own worktree; nothing merges without you.',
    );
    expect(planSummary([step('a'), step('b', { worktree: false })], 4)).toBe(
      '2 start now. 1 gets its own worktree; nothing merges without you.',
    );
    expect(planSummary([step('a')], undefined)).toBe('1 starts now. It gets its own worktree off main; nothing merges without you.');
  });

  it('title, headline, after label and age', () => {
    expect(spawnTitle(5)).toBe('Spawn 5 sessions?');
    expect(spawnTitle(1)).toBe('Spawn 1 session?');
    expect(planHeadline([step('a', { projectId: 'x' }), step('b', { projectId: 'y' }), step('c', { projectId: 'x' })])).toBe(
      '3 sessions · 2 projects · draft',
    );
    expect(planHeadline([step('a')])).toBe('1 session · 1 project · draft');
    expect(afterLabel([1, 2])).toBe('after 1 · 2');
    expect(afterLabel([])).toBeNull();
    expect(planAge(10_000)).toBe('now');
    expect(planAge(2 * 60_000)).toBe('2m');
    expect(planAge(3 * 3_600_000)).toBe('3h');
    expect(planAge(50 * 3_600_000)).toBe('2d');
  });
});

describe('isApproveChord', () => {
  const k = (over: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; nativeEvent: { isComposing: boolean } }>) => ({
    key: 'Enter',
    metaKey: false,
    ctrlKey: false,
    ...over,
  });
  it('is ⌘⏎ or Ctrl+Enter, never a bare Enter or a composing one', () => {
    expect(isApproveChord(k({ metaKey: true }))).toBe(true);
    expect(isApproveChord(k({ ctrlKey: true }))).toBe(true);
    expect(isApproveChord(k({}))).toBe(false);
    expect(isApproveChord(k({ key: 'a', metaKey: true }))).toBe(false);
    expect(isApproveChord(k({ ctrlKey: true, nativeEvent: { isComposing: true } }))).toBe(false);
  });
});

describe('decideInput', () => {
  it('sends no reason on approve, nor a blank one on deny; trims and caps a deny reason', () => {
    expect(decideInput('r', 'approve', 'ignored')).toEqual({ requestId: 'r', decision: 'approve' });
    expect(decideInput('r', 'deny', '   ')).toEqual({ requestId: 'r', decision: 'deny' });
    expect(decideInput('r', 'deny', undefined)).toEqual({ requestId: 'r', decision: 'deny' });
    expect(decideInput('r', 'deny', '  too risky ')).toEqual({ requestId: 'r', decision: 'deny', reason: 'too risky' });
    expect(decideInput('r', 'deny', 'x'.repeat(600)).reason).toHaveLength(500);
  });
});

describe('saveFailure', () => {
  const err = (code: AppError['code'], detail?: unknown): AppError => ({ code, message: 'm', detail });
  it('a decided request reloads the fleet and leaves edit mode', () => {
    expect(saveFailure(err('ORCH_REQUEST_NOT_PENDING'))).toEqual({ kind: 'gone' });
  });
  it('a refusal naming a step lands on that card', () => {
    expect(saveFailure(err('INVALID_INPUT', { step: 3, field: 'task' }))).toEqual({ kind: 'step', error: { step: 3, field: 'task', message: 'm' } });
  });
  it('anything else, and no answer at all, is pane-level', () => {
    expect(saveFailure(err('INVALID_INPUT', { step: 0, field: 'steps' }))).toEqual({ kind: 'pane', message: 'm' });
    expect(saveFailure(null)).toEqual({ kind: 'pane', message: 'Could not reach the app core' });
  });
  it('a paused fleet says what to do instead of the core’s words', () => {
    expect(saveFailure(err('CLI_CAPABILITY_DENIED', { reason: 'paused' }))).toEqual({
      kind: 'pane',
      message: 'The fleet is paused — resume it to save edits; you can still approve the plan as it is.',
    });
  });
  it('a used-up budget says what to do instead of the core’s words', () => {
    expect(saveFailure(err('CLI_CAPABILITY_DENIED', { reason: 'budget' }))).toEqual({
      kind: 'pane',
      message: 'The token budget is used up — raise it under Limits to save edits.',
    });
  });
  it('a paused/budget reason tied to a step, or under another code, is not rewritten', () => {
    expect(saveFailure(err('CLI_CAPABILITY_DENIED', { reason: 'budget', step: 2 }))).toEqual({
      kind: 'step',
      error: { step: 2, field: 'budget', message: 'm' },
    });
    expect(saveFailure(err('INVALID_INPUT', { field: 'paused' }))).toEqual({ kind: 'pane', message: 'm' });
  });
});

describe('editStep — a project change re-resolves what the core resolved (finding 3)', () => {
  const d0 = () =>
    draftFromPlan(
      plan([
        step('api', { projectId: 'p-orbit', branch: 'orch/release/api', baseRef: 'main' }),
        step('docs', { projectId: 'p-orbit', branch: 'feat/my-own', baseRef: 'main' }),
      ]),
    );

  it('clears the resolved baseRef and the default-shaped branch', () => {
    const d = editStep(d0(), 0, { projectId: 'p-docs', projectName: 'docs' });
    expect(d.steps[0]!.projectId).toBe('p-docs');
    expect(d.steps[0]!.baseRef).toBeUndefined();
    expect(d.steps[0]!.branch).toBeUndefined();
  });

  it('keeps a branch the agent or the user chose (not the default shape)', () => {
    const d = editStep(d0(), 1, { projectId: 'p-docs', projectName: 'docs' });
    expect(d.steps[1]!.branch).toBe('feat/my-own');
    expect(d.steps[1]!.baseRef).toBeUndefined();
  });

  it('recognises the default shape even after the step was renamed in the draft', () => {
    const renamed = editStep(d0(), 0, { name: 'api-v2' });
    const d = editStep(renamed, 0, { projectId: 'p-docs', projectName: 'docs' });
    expect(d.steps[0]!.branch).toBeUndefined();
  });

  it('keeps a baseRef the user edited in this draft', () => {
    const edited = editStep(d0(), 0, { baseRef: 'release-1' });
    const d = editStep(edited, 0, { projectId: 'p-docs', projectName: 'docs' });
    expect(d.steps[0]!.baseRef).toBe('release-1');
  });

  it('the same project, or a patch without a project, changes nothing', () => {
    const same = editStep(d0(), 0, { projectId: 'p-orbit' });
    expect(same.steps[0]!.baseRef).toBe('main');
    expect(same.steps[0]!.branch).toBe('orch/release/api');
    expect(editStep(d0(), 0, { task: 't' }).steps[0]!.baseRef).toBe('main');
  });

  it('the edit marker never reaches the wire nor makes the draft dirty', () => {
    const p = plan([step('a')]);
    const d = editStep(editStep(draftFromPlan(p), 0, { baseRef: 'x' }), 0, { baseRef: 'main' });
    expect(isDirty(d, p)).toBe(false);
    expect(toEditPlanInput(d).steps[0]).not.toHaveProperty('baseRefEdited');
  });
});

describe('rebaseDraft — the core’s answer to a Save (finding 2)', () => {
  it('keeps the existing keys by position, so an open editor stays on its step', () => {
    const before = addStep(five(), { config, projects: [] });
    const answer = { ...plan(before.steps.map(({ key: _k, ...s }) => ({ ...s, baseRef: 'resolved' }))), requestId: 'req-1' };
    const after = rebaseDraft(before, answer);
    expect(after.steps.map((s) => s.key)).toEqual(before.steps.map((s) => s.key));
    expect(after.steps.every((s) => s.baseRef === 'resolved')).toBe(true);
    expect(after.nextKey).toBe(before.nextKey);
    expect(isDirty(after, answer)).toBe(false);
  });

  it('mints fresh keys past nextKey for extra steps, and never lowers nextKey', () => {
    const before = draftFromPlan(plan([step('a')]));
    const after = rebaseDraft(before, plan([step('a'), step('b')]));
    expect(after.steps[0]!.key).toBe(before.steps[0]!.key);
    expect(after.steps[1]!.key).toBe(`k${before.nextKey}`);
    expect(after.nextKey).toBe(before.nextKey + 1);
    const shrunk = rebaseDraft(after, plan([step('a')]));
    expect(shrunk.nextKey).toBe(after.nextKey);
  });

  it('keeps the baseRef edit marker by position', () => {
    const before = editStep(draftFromPlan(plan([step('a')])), 0, { baseRef: 'dev' });
    const after = rebaseDraft(before, plan([step('a', { baseRef: 'dev' })]));
    const moved = editStep(after, 0, { projectId: 'p-docs', projectName: 'docs' });
    expect(moved.steps[0]!.baseRef).toBe('dev');
  });
});

describe('bashInFlight', () => {
  const bash = (blockId: string, isStreaming: boolean, tool = 'Bash'): ConversationBlock =>
    ({ kind: 'tool', blockId, isStreaming, tool, glyph: '●', glyphColor: '#8b93a3', bodyColor: '#8b93a3', summary: '' }) as ConversationBlock;

  it('round-trips through the scan key with the candidates', () => {
    const settled = { ...(bash('b1', false) as object), hasDetail: true } as ConversationBlock;
    const key = anchorScanKey([settled, bash('b2', true)]);
    expect(parseAnchorScan(key)).toEqual({ bashInFlight: true, candidates: ['b1'] });
    expect(parseAnchorScan(anchorScanKey([]))).toEqual({ bashInFlight: false, candidates: [] });
    expect(parseAnchorScan(null)).toEqual({ bashInFlight: false, candidates: [] });
  });

  it('is the newest Bash row’s streaming flag', () => {
    expect(bashInFlight([bash('a', false), bash('b', true)])).toBe(true);
    expect(bashInFlight([bash('a', true), bash('b', false)])).toBe(false);
    expect(bashInFlight([bash('a', true), bash('r', false, 'Read')])).toBe(true);
    expect(bashInFlight([])).toBe(false);
  });
});

describe('placePlanCard (§10.4 — one placement per request, no jump)', () => {
  const base = {
    requestId: 'req-1',
    rows: [] as { blockId: string; output: string | null | undefined }[],
    reported: true,
    bashInFlight: false,
    expired: false,
    placed: null as PlanPlacementHeld | null,
  };

  it('resolves while the spawn row is still running', () => {
    expect(placePlanCard({ ...base, bashInFlight: true })).toEqual({ kind: 'resolving' });
  });

  it('resolves until the transcript has reported its rows once', () => {
    expect(placePlanCard({ ...base, reported: false })).toEqual({ kind: 'resolving' });
  });

  it('resolves while a candidate’s output is still being read', () => {
    expect(placePlanCard({ ...base, rows: [{ blockId: 'b1', output: undefined }] })).toEqual({ kind: 'resolving' });
  });

  it('a settled row naming the request is the anchor', () => {
    const rows = [
      { blockId: 'b1', output: 'x' },
      { blockId: 'b2', output: '{"requestId":"req-1"}' },
    ];
    expect(placePlanCard({ ...base, rows })).toEqual({ kind: 'row', blockId: 'b2' });
  });

  it('settled with no match pins', () => {
    expect(placePlanCard({ ...base, rows: [{ blockId: 'b1', output: 'x' }] })).toEqual({ kind: 'pinned' });
  });

  it('a bounded wait pins even while something is still in flight', () => {
    expect(placePlanCard({ ...base, bashInFlight: true, reported: false, expired: true })).toEqual({ kind: 'pinned' });
  });

  it('a match wins even once the wait expired', () => {
    expect(placePlanCard({ ...base, expired: true, rows: [{ blockId: 'b1', output: 'req-1' }] })).toEqual({ kind: 'row', blockId: 'b1' });
  });

  it('once pinned for a request, stays pinned when a row later names it', () => {
    const placed: PlanPlacementHeld = { requestId: 'req-1', at: { kind: 'pinned' } };
    expect(placePlanCard({ ...base, placed, rows: [{ blockId: 'b1', output: 'req-1' }] })).toEqual({ kind: 'pinned' });
  });

  it('once in a row, stays there while that row is rendered — even if an earlier row matches later', () => {
    const placed: PlanPlacementHeld = { requestId: 'req-1', at: { kind: 'row', blockId: 'b2' } };
    const rows = [
      { blockId: 'b1', output: 'req-1' },
      { blockId: 'b2', output: 'req-1' },
    ];
    expect(placePlanCard({ ...base, placed, rows, bashInFlight: true })).toEqual({ kind: 'row', blockId: 'b2' });
  });

  it('a held row no longer rendered falls back to pinned, never to nowhere', () => {
    const placed: PlanPlacementHeld = { requestId: 'req-1', at: { kind: 'row', blockId: 'gone' } };
    expect(placePlanCard({ ...base, placed, rows: [] })).toEqual({ kind: 'pinned' });
  });

  it('a placement held for another request is ignored', () => {
    const placed: PlanPlacementHeld = { requestId: 'req-0', at: { kind: 'pinned' } };
    expect(placePlanCard({ ...base, placed, bashInFlight: true })).toEqual({ kind: 'resolving' });
  });
});

describe('dropInsertion', () => {
  // three cards of height 40 at y = 0, 50, 100 (mids 20, 70, 120)
  const mids = [20, 70, 120];
  it('counts the OTHER cards whose midpoint is above the pointer', () => {
    expect(dropInsertion(mids, 0, 10)).toBe(0);
    expect(dropInsertion(mids, 0, 80)).toBe(1);
    expect(dropInsertion(mids, 0, 130)).toBe(2);
    expect(dropInsertion(mids, 2, 10)).toBe(0);
    expect(dropInsertion(mids, 2, 75)).toBe(2);
  });
  it('skips cards with no measured position', () => {
    expect(dropInsertion([20, null, 120], 0, 200)).toBe(1);
  });
});
