// The New task modal's Orchestrator body (orchestrator FR-2, §8 "62 · New task
// modal", Figma 335:30944 / L62 335:32207) — the pure half: defaults, the
// client-side copy of FR-2's limit checks, the token-budget ladder, the form →
// OrchestratorCreateInput mapping and the core-error → field routing.
// OrchestratorBody.tsx renders it.
//
// Two switches in the modal are deliberately absent here: *Approvals come to
// you* is locked on and stored nowhere, and *Let sessions spawn sessions* is
// disabled with no field anywhere (decision 3). Neither reaches the wire.

import type { AppError, ClaudeRuntime, PermissionMode, ProjectId } from '../../../contract/common';
import type { AccountId, AccountKind } from '../../../contract/multi-account';
import { DEFAULT_ACCOUNT_ID } from '../../../contract/multi-account';
import type { ChildDefaults, OrchestratorCreateInput } from '../../../contract/orchestrator';
import { accountSupportsClaudeTools } from '../../lib/runtimeCapability';

/** Any mode — `bypassPermissions` included since the 2026-12-10 amendment (Figma 64). */
export type ChildPermissionMode = PermissionMode;

export interface OrchestratorForm {
  goal: string;
  name: string;
  scope: ProjectId[];
  /** '' = the account catalog's default (omitted from the wire). */
  modelId: string;
  maxParallel: number;
  maxSessions: number;
  tokenBudget: number;
  /** '' = each project's default (omitted). */
  childModelId: string;
  childPermissionMode: ChildPermissionMode;
  childWorktree: boolean;
  childAllowGit: boolean;
  /** '' = each project's default branch (omitted). */
  childBaseRef: string;
  askBeforeSpawning: boolean;
}

export type LimitKey = 'maxParallel' | 'maxSessions' | 'tokenBudget';
/** The three limits — the modal's form and the Fleet's mid-run Limits popover (FR-27) both step them. */
export type LimitValues = Pick<OrchestratorForm, LimitKey>;

/** FR-2's ranges. `maxSessions` additionally must be ≥ `maxParallel`. */
export const LIMIT_BOUNDS: Record<LimitKey, { min: number; max: number }> = {
  maxParallel: { min: 1, max: 8 },
  maxSessions: { min: 1, max: 32 },
  tokenBudget: { min: 100_000, max: 50_000_000 },
};

/** The rungs the Token budget stepper walks; ends exactly at FR-2's bounds. */
export const TOKEN_BUDGET_LADDER: readonly number[] = [
  100_000, 250_000, 500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 30_000_000, 50_000_000,
];

export const MAX_GOAL_BYTES = 32 * 1024;
export const MAX_SCOPE = 16;
export const WSL_REFUSAL = 'An orchestrator cannot run under WSL yet';

export function defaultOrchestratorForm(scope: ProjectId[]): OrchestratorForm {
  return {
    goal: '',
    name: '',
    scope: [...new Set(scope)],
    modelId: '',
    maxParallel: 4,
    maxSessions: 8,
    tokenBudget: 3_000_000,
    childModelId: '',
    childPermissionMode: 'auto',
    childWorktree: true,
    childAllowGit: false,
    childBaseRef: '',
    askBeforeSpawning: true,
  };
}

/** `3M`, `1.5M`, `250k` — the stepper's face. */
export function formatTokenBudget(n: number): string {
  const trim = (v: number) => String(Math.round(v * 10) / 10);
  if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trim(n / 1_000)}k`;
  return String(n);
}

function nextRung(value: number, dir: 1 | -1): number {
  if (dir > 0) return TOKEN_BUDGET_LADDER.find((r) => r > value) ?? LIMIT_BOUNDS.tokenBudget.max;
  for (let i = TOKEN_BUDGET_LADDER.length - 1; i >= 0; i--) if (TOKEN_BUDGET_LADDER[i] < value) return TOKEN_BUDGET_LADDER[i];
  return LIMIT_BOUNDS.tokenBudget.min;
}

/** Whether the − / + of a stepper does anything (it renders disabled otherwise). */
export function canStepLimit(form: LimitValues, key: LimitKey, dir: 1 | -1): boolean {
  const { min, max } = LIMIT_BOUNDS[key];
  const floor = key === 'maxSessions' ? Math.max(min, form.maxParallel) : min;
  return dir > 0 ? form[key] < max : form[key] > floor;
}

/**
 * One click of a stepper. Raising *Max in parallel* past *Max sessions* carries
 * sessions up with it; *Max sessions* never steps below parallel — so no click
 * sequence can produce the FR-2 `maxSessions < maxParallel` refusal.
 */
export function stepLimit<T extends LimitValues>(form: T, key: LimitKey, dir: 1 | -1): T {
  if (!canStepLimit(form, key, dir)) return form;
  if (key === 'tokenBudget') return { ...form, tokenBudget: nextRung(form.tokenBudget, dir) };
  const next = form[key] + dir;
  if (key === 'maxParallel') return { ...form, maxParallel: next, maxSessions: Math.max(form.maxSessions, next) };
  return { ...form, maxSessions: next };
}

/** The slots an inline message can sit under; `form` = the banner above the footer. */
export type FormField = 'goal' | 'name' | 'scope' | 'model' | 'limits' | 'childDefaults';
export type FormErrors = Partial<Record<FormField | 'form', string>>;

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

function inRange(v: number, key: LimitKey): boolean {
  return Number.isInteger(v) && v >= LIMIT_BOUNDS[key].min && v <= LIMIT_BOUNDS[key].max;
}

/** FR-2's limit checks (re-run by FR-27 on every mid-run change); null = valid. */
export function validateLimits(limits: LimitValues): string | null {
  if (!inRange(limits.maxParallel, 'maxParallel') || !inRange(limits.maxSessions, 'maxSessions') || !inRange(limits.tokenBudget, 'tokenBudget')) {
    return 'Max in parallel is 1–8, max sessions 1–32, token budget 100k–50M.';
  }
  if (limits.maxSessions < limits.maxParallel) return 'Max sessions must be at least max in parallel.';
  return null;
}

/** FR-2's checks the modal can make before sending anything. Empty object = valid. */
export function validateOrchestratorForm(form: OrchestratorForm, ctx: { runtime: ClaudeRuntime }): FormErrors {
  const errors: FormErrors = {};
  const goal = form.goal.trim();
  if (!goal) errors.goal = 'Describe the goal.';
  else if (utf8Bytes(goal) > MAX_GOAL_BYTES) errors.goal = 'The goal is over 32 KiB.';
  if (!form.name.trim()) errors.name = 'Name the orchestrator.';
  if (form.scope.length === 0) errors.scope = 'Add at least one project.';
  else if (form.scope.length > MAX_SCOPE) errors.scope = `At most ${MAX_SCOPE} projects.`;
  const limits = validateLimits(form);
  if (limits) errors.limits = limits;
  if (ctx.runtime === 'wsl') errors.form = WSL_REFUSAL;
  return errors;
}

/** The modal's form as `orchestrator_create`'s input (§5). Project-default fields are omitted. */
export function toCreateInput(form: OrchestratorForm, ctx: { accountId: AccountId; runtime: ClaudeRuntime }): OrchestratorCreateInput {
  const childDefaults: ChildDefaults = {
    ...(form.childModelId ? { modelId: form.childModelId } : {}),
    permissionMode: form.childPermissionMode,
    worktree: form.childWorktree,
    allowGit: form.childAllowGit,
    ...(form.childBaseRef.trim() ? { baseRef: form.childBaseRef.trim() } : {}),
  };
  return {
    name: form.name.trim(),
    session: {
      ...(form.modelId ? { modelId: form.modelId } : {}),
      accountId: ctx.accountId,
      ...(ctx.runtime !== 'native' ? { runtime: ctx.runtime } : {}),
    },
    config: {
      goal: form.goal.trim(),
      scope: form.scope,
      limits: { maxParallel: form.maxParallel, maxSessions: form.maxSessions, tokenBudget: form.tokenBudget },
      childDefaults,
      askBeforeSpawning: form.askBeforeSpawning,
    },
  };
}

/**
 * Which slot a core refusal belongs under, from `detail.field` (FR-2) whatever
 * the code — an unknown scope project comes back `PROJECT_NOT_FOUND` with
 * `field: 'config.scope'`. Null = the banner above the footer.
 */
export function errorFieldOf(error: AppError): FormField | null {
  const detail = error.detail as { field?: unknown } | null | undefined;
  const field = detail && typeof detail === 'object' ? detail.field : undefined;
  if (typeof field !== 'string') return null;
  if (field === 'name') return 'name';
  if (field === 'config.goal') return 'goal';
  if (field === 'config.scope') return 'scope';
  if (field === 'config.limits' || field.startsWith('config.limits.')) return 'limits';
  if (field === 'config.childDefaults' || field.startsWith('config.childDefaults.')) return 'childDefaults';
  if (field === 'session.modelId' || field === 'session.accountId') return 'model';
  return null;
}

/**
 * The account the orchestrator runs on: FR-2 requires a Claude Code account.
 * The session form's account when it is one, else the default Claude Code
 * account, else the first; null when there is none (Start stays disabled).
 */
export function orchestratorAccountId(accounts: { id: AccountId; kind: AccountKind }[], preferred: AccountId): AccountId | null {
  const claude = accounts.filter(accountSupportsClaudeTools);
  return (claude.find((a) => a.id === preferred) ?? claude.find((a) => a.id === DEFAULT_ACCOUNT_ID) ?? claude[0])?.id ?? null;
}

/** The `+ add` menu: projects not yet in scope that can back a session. */
export function scopeAddable<P extends { id: ProjectId; rootExists: boolean }>(projects: P[], scope: ProjectId[]): P[] {
  return projects.filter((p) => p.rootExists && !scope.includes(p.id));
}

const shownName = (name: string) => name.trim() || 'this orchestrator';

export function rosterLine(name: string): string {
  return `Each spawned session shows up in your roster under ${shownName(name)}, like any other.`;
}

export function nestedSpawnLine(name: string): string {
  return `Not yet: only ${shownName(name)} can spawn. Keeps the tree one level deep.`;
}

export interface PermissionOption {
  value: ChildPermissionMode;
  label: string;
  /** The menu row's second line. */
  note: string;
  /** Only bypass: the row and the chip turn danger-tinted. */
  danger?: boolean;
}

/** A plan step's Permissions menu (Edit plan): never offers bypass — that is the user's call, made in the modal. */
export const CHILD_PERMISSION_OPTIONS: PermissionOption[] = [
  { value: 'auto', label: 'auto', note: 'Claude judges each action, pushes and PRs ask' },
  { value: 'default', label: 'ask', note: 'Every tool call waits for you' },
  { value: 'acceptEdits', label: 'accept edits', note: 'Edits run, shell commands ask' },
  { value: 'plan', label: 'plan', note: 'Read-only until a plan is approved' },
];

/** The modal's child-default Permissions menu (Figma 64): the step options plus bypass, last and tinted. */
export const DEFAULT_PERMISSION_OPTIONS: PermissionOption[] = [
  ...CHILD_PERMISSION_OPTIONS,
  { value: 'bypassPermissions', label: 'bypass', note: 'Children run every tool without asking', danger: true },
];

/** The strip under the defaults row while bypass is chosen; null otherwise. */
export function bypassWarning(mode: ChildPermissionMode): string | null {
  if (mode !== 'bypassPermissions') return null;
  return 'Bypass: every spawned session runs its tools without asking, and you answer for what they do. The orchestrator still never merges.';
}

/** *Approvals come to you* — moot under bypass, where no child ever stops to ask. */
export function approvalsGuard(mode: ChildPermissionMode): { moot: boolean; desc: string } {
  return mode === 'bypassPermissions'
    ? { moot: true, desc: 'Nothing to route under bypass — children never stop to ask.' }
    : { moot: false, desc: 'A child blocked on a tool call goes to Needs you — never auto-answered by the orchestrator.' };
}
export const CHILD_WHERE_OPTIONS: { value: 'worktree' | 'checkout'; label: string }[] = [
  { value: 'worktree', label: 'own worktree each' },
  { value: 'checkout', label: 'project checkout' },
];
export const CHILD_GIT_OPTIONS: { value: 'ask' | 'allow'; label: string }[] = [
  { value: 'ask', label: 'ask' },
  { value: 'allow', label: 'allow' },
];
