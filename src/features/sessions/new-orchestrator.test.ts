import { describe, expect, it } from 'vitest';
import type { ProjectMeta } from '../../../contract/projects';
import { defaultOrchestratorForm, nameFromGoal, orchestratorConfig, orchestratorFormError, toggleScope } from './new-orchestrator';

const project = { id: 'p1', name: 'orbit', root: '/r/orbit', defaults: { allowGit: true }, createdAt: 0, lastUsedAt: 0, rootExists: true } as unknown as ProjectMeta;

describe('New orchestrator form (FR-25)', () => {
  it('defaults: current project scope, 4 / 8 / no budget, worktree each, ask before spawning, no nesting', () => {
    const form = defaultOrchestratorForm(project);
    expect(form.scope).toEqual(['p1']);
    expect(form.limits).toEqual({ maxParallel: 4, maxSessions: 8, tokenBudget: null });
    expect(form.childDefaults).toEqual({ worktree: true, allowGit: true });
    expect(form.askBeforeSpawn).toBe(true);
    expect(form.allowNested).toBe(false);
    expect(defaultOrchestratorForm(null).scope).toEqual([]);
  });

  it('names itself from the goal', () => {
    expect(nameFromGoal('Ship 0.47: fix the OAuth retry bug')).toBe('ship-0.47-fix-the');
  });

  it('toggles a scope chip', () => {
    expect(toggleScope(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleScope(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('says why it cannot start yet', () => {
    const form = { ...defaultOrchestratorForm(project), goal: 'g', name: 'n', modelId: 'm' };
    expect(orchestratorFormError(form, null)).toBeNull();
    expect(orchestratorFormError({ ...form, goal: ' ' }, null)).toMatch(/goal/);
    expect(orchestratorFormError({ ...form, goal: 'x'.repeat(8001) }, null)).toMatch(/8000/);
    expect(orchestratorFormError({ ...form, name: '' }, null)).toMatch(/Name/);
    expect(orchestratorFormError({ ...form, scope: [] }, null)).toMatch(/scope/);
    expect(orchestratorFormError(form, 'bad limits')).toBe('bad limits');
    expect(orchestratorFormError({ ...form, modelId: '' }, null)).toMatch(/model/);
  });

  it('builds the config, trimmed, absent child defaults left to the project', () => {
    const form = { ...defaultOrchestratorForm(project), goal: '  ship it ', scope: ['p1', 'p1', 'p2'] };
    form.childDefaults = { ...form.childDefaults, baseRef: ' ', permissionMode: 'acceptEdits' };
    expect(orchestratorConfig(form)).toEqual({
      goal: 'ship it',
      scope: ['p1', 'p2'],
      limits: { maxParallel: 4, maxSessions: 8, tokenBudget: null },
      childDefaults: { worktree: true, allowGit: true, permissionMode: 'acceptEdits' },
      askBeforeSpawn: true,
      allowNested: false,
    });
  });
});
