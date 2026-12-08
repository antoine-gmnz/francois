// orchestrator-session FR-25 — the New task dialog's Orchestrator mode, the pure
// half (Figma 62 · New orchestrator `335:30944`, light L62 `335:32207`).
// NewOrchestratorForm.tsx renders it; FR-4 (the goal as first message) is the
// caller's job once `session_create` succeeds.

import type { ProjectId } from '../../../contract/common';
import type { ProjectMeta } from '../../../contract/projects';
import {
  ORCHESTRATOR_TEXT_MAX,
  type OrchestratorChildDefaults,
  type OrchestratorConfig,
  type OrchestratorLimits,
} from '../../../contract/orchestrator-session';

/** The dialog's head segment. */
export type NewTaskKind = 'session' | 'orchestrator';

export interface OrchestratorForm {
  goal: string;
  name: string;
  scope: ProjectId[];
  modelId: string;
  limits: OrchestratorLimits;
  childDefaults: OrchestratorChildDefaults;
  askBeforeSpawn: boolean;
  allowNested: boolean;
}

/** FR-25 defaults: scope = the current project; limits 4 / 8 / no budget; the
 *  project's child defaults (absent = project default) with a worktree each;
 *  ask before spawning on, nesting off. */
export function defaultOrchestratorForm(project: ProjectMeta | null): OrchestratorForm {
  return {
    goal: '',
    name: '',
    scope: project ? [project.id] : [],
    modelId: '',
    limits: { maxParallel: 4, maxSessions: 8, tokenBudget: null },
    childDefaults: { worktree: true, allowGit: project?.defaults.allowGit ?? false },
    askBeforeSpawn: true,
    allowNested: false,
  };
}

/** A name from the goal's first words — `ship-0.47-fix-the-oauth` — until the user types one. */
export function nameFromGoal(goal: string): string {
  return goal
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .join('-')
    .slice(0, 40);
}

export function toggleScope(scope: readonly ProjectId[], id: ProjectId): ProjectId[] {
  return scope.includes(id) ? scope.filter((p) => p !== id) : [...scope, id];
}

/** Why Start orchestrator is disabled, or null. The core re-validates (FR-1). */
export function orchestratorFormError(form: OrchestratorForm, limitsProblem: string | null): string | null {
  const goal = form.goal.trim();
  if (goal === '') return 'Describe the goal.';
  if (goal.length > ORCHESTRATOR_TEXT_MAX) return `The goal is over ${ORCHESTRATOR_TEXT_MAX} characters.`;
  if (form.name.trim() === '') return 'Name the orchestrator.';
  if (form.scope.length === 0) return 'Add at least one project to the scope.';
  if (limitsProblem) return limitsProblem;
  if (form.modelId === '') return 'Pick the orchestrator model.';
  return null;
}

/** `SessionCreateInput.orchestrator` (FR-1) — trimmed, scope de-duplicated. */
export function orchestratorConfig(form: OrchestratorForm): OrchestratorConfig {
  const defaults: OrchestratorChildDefaults = { worktree: form.childDefaults.worktree, allowGit: form.childDefaults.allowGit };
  if (form.childDefaults.model) defaults.model = form.childDefaults.model;
  if (form.childDefaults.effort) defaults.effort = form.childDefaults.effort;
  if (form.childDefaults.permissionMode) defaults.permissionMode = form.childDefaults.permissionMode;
  if (form.childDefaults.baseRef?.trim()) defaults.baseRef = form.childDefaults.baseRef.trim();
  return {
    goal: form.goal.trim(),
    scope: [...new Set(form.scope)],
    limits: { ...form.limits },
    childDefaults: defaults,
    askBeforeSpawn: form.askBeforeSpawn,
    allowNested: form.allowNested,
  };
}
