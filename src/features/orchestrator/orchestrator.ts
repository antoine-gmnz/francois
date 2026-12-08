// orchestrator-session — the pure half of the Conductor / Fleet pane, the plan
// approval card, the draft-card editor and the orchestrator's roster line.
// Everything here derives from OrchestratorState (core-owned), the session's
// OrchestratorConfig and the children's live SessionMeta; nothing is stored.

import type { ProjectId, SessionId, SessionMeta, SessionStatus } from '../../../contract/common';
import {
  ORCHESTRATOR_MAX_PARALLEL,
  ORCHESTRATOR_MAX_SESSIONS,
  ORCHESTRATOR_MIN_TOKEN_BUDGET,
  ORCHESTRATOR_TEXT_MAX,
  PLAN_STEP_NAME_PATTERN,
  type OrchestratorLimits,
  type OrchestratorPlan,
  type OrchestratorState,
  type PlanStep,
  type PlanStepEdit,
} from '../../../contract/orchestrator-session';
import type { StateKind } from '../../ui/state-kind';

// ---------- figures ----------

/** `1.2M` · `134K` · `900` — the meters' and the token foot's mono figures. */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n >= 1_000_000) return `${trimZero(n / 1_000_000)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(Math.round(n));
}

function trimZero(v: number): string {
  return (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
}

/** The Token budget stepper moves in 500K steps; below the first step it reads `—` (no budget). */
export const TOKEN_BUDGET_STEP = 500_000;

export function stepTokenBudget(current: number | null, direction: 1 | -1): number | null {
  if (current === null) return direction === 1 ? TOKEN_BUDGET_STEP : null;
  if (direction === -1) {
    const next = (Math.ceil(current / TOKEN_BUDGET_STEP) - 1) * TOKEN_BUDGET_STEP;
    return next < Math.max(TOKEN_BUDGET_STEP, ORCHESTRATOR_MIN_TOKEN_BUDGET) ? null : next;
  }
  return (Math.floor(current / TOKEN_BUDGET_STEP) + 1) * TOKEN_BUDGET_STEP;
}

/** A stepper value moved by one and clamped to its contract range. */
export function stepInRange(value: number, direction: 1 | -1, range: { min: number; max: number }): number {
  return Math.min(range.max, Math.max(range.min, Math.round(value) + direction));
}

/** FR-1/FR-17 bounds, checked before a limits change is sent (the core re-checks). */
export function limitsError(l: OrchestratorLimits): string | null {
  const intIn = (v: number, r: { min: number; max: number }) => Number.isInteger(v) && v >= r.min && v <= r.max;
  if (!intIn(l.maxParallel, ORCHESTRATOR_MAX_PARALLEL)) return `Max in parallel is ${ORCHESTRATOR_MAX_PARALLEL.min}–${ORCHESTRATOR_MAX_PARALLEL.max}.`;
  if (!intIn(l.maxSessions, ORCHESTRATOR_MAX_SESSIONS)) return `Max sessions is ${ORCHESTRATOR_MAX_SESSIONS.min}–${ORCHESTRATOR_MAX_SESSIONS.max}.`;
  if (l.maxSessions < l.maxParallel) return 'Max sessions must be at least max in parallel.';
  if (l.tokenBudget !== null && (!Number.isInteger(l.tokenBudget) || l.tokenBudget < ORCHESTRATOR_MIN_TOKEN_BUDGET)) {
    return `A token budget is at least ${formatTokens(ORCHESTRATOR_MIN_TOKEN_BUDGET)}.`;
  }
  return null;
}

/** The Tokens meter: `≈` before a partial count (design brief §Data shown). */
export function tokensLabel(state: Pick<OrchestratorState, 'tokensUsed' | 'tokensPartial'>, budget: number | null): string {
  const used = `${state.tokensPartial ? '≈' : ''}${formatTokens(state.tokensUsed)}`;
  return budget === null ? used : `${used} / ${formatTokens(budget)}`;
}

export function fraction(used: number, limit: number | null): number {
  if (limit === null || limit <= 0) return 0;
  return Math.min(1, used / limit);
}

// ---------- step + child state ----------

/** One Fleet card's variant. */
export type StepView = 'draft' | 'queued' | 'blocked' | 'failed' | 'dropped' | 'removed' | 'running' | 'needs-you' | 'done' | 'errored';

/** A spawned child's status → its card variant. `idle` after a turn reads as done: it is what unblocks a dependent (FR-10). */
export function childView(status: SessionStatus): StepView {
  switch (status) {
    case 'starting':
    case 'running':
      return 'running';
    case 'awaiting_approval':
    case 'awaiting_input':
      return 'needs-you';
    case 'error':
      return 'errored';
    case 'idle':
    case 'done':
    default:
      return 'done';
  }
}

export function stepView(step: PlanStep, child: SessionMeta | undefined): StepView {
  if (step.state !== 'spawned') return step.state;
  if (!child) return 'removed'; // §7: child removed by the user — the step stays spawned
  return childView(child.status);
}

/** A step's state glyph — `pending` (hollow) for anything that is not yet a live session. */
export function stepGlyph(view: StepView): StateKind {
  switch (view) {
    case 'running':
      return 'running';
    case 'needs-you':
      return 'approval';
    case 'done':
      return 'done';
    case 'failed':
    case 'errored':
    case 'blocked':
      return 'failed';
    default:
      return 'pending';
  }
}

export interface FleetCounts {
  running: number;
  needsYou: number;
  done: number;
  queued: number;
}

export function fleetCounts(steps: readonly PlanStep[], sessionsById: ReadonlyMap<SessionId, SessionMeta>): FleetCounts {
  const counts: FleetCounts = { running: 0, needsYou: 0, done: 0, queued: 0 };
  for (const step of steps) {
    const view = stepView(step, step.sessionId ? sessionsById.get(step.sessionId) : undefined);
    if (view === 'running') counts.running += 1;
    else if (view === 'needs-you') counts.needsYou += 1;
    else if (view === 'done') counts.done += 1;
    else if (view === 'queued' || view === 'blocked') counts.queued += 1;
  }
  return counts;
}

/** `after 1 · 2` — the queued card's dependency chip. Empty for none. */
export function dependsLabel(dependsOn: readonly number[]): string {
  return dependsOn.length === 0 ? '' : `after ${dependsOn.join(' · ')}`;
}

/** "Starts when orbit-api and billing-retry finish" — names, not indices, for the clock line. */
export function waitsLine(step: PlanStep, steps: readonly PlanStep[]): string {
  const names = step.dependsOn.map((i) => steps.find((s) => s.index === i)?.name ?? `step ${i}`);
  if (names.length === 0) return 'Starts when a slot frees up';
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Starts when ${list} ${names.length === 1 ? 'finishes' : 'finish'}`;
}

/** True ⇔ the orchestrator is blocked on the user (FR-23): a proposed plan or a reached budget. */
export function orchestratorNeedsYou(state: OrchestratorState | undefined): boolean {
  return !!state && (state.plan?.state === 'proposed' || state.budgetReached);
}

/** How many sessions it is conducting: the latest approved plan's live steps, else its children. */
export function conductingCount(state: OrchestratorState | undefined, children: readonly SessionMeta[]): number {
  const plan = state?.plan;
  if (plan && plan.state === 'approved') return plan.steps.filter((s) => s.state !== 'dropped').length;
  return children.length;
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** The roster's orchestrator meta line (FR-23). */
export function orchestratorRosterLine(
  state: OrchestratorState | undefined,
  children: readonly SessionMeta[],
): { text: string; needsYou: number; attention: boolean } {
  if (state?.plan?.state === 'proposed') return { text: `Wants to spawn ${plural(state.plan.steps.length, 'session')}`, needsYou: 0, attention: true };
  if (state?.budgetReached) return { text: 'Budget reached', needsYou: 0, attention: true };
  const needsYou = children.filter((c) => c.status === 'awaiting_approval' || c.status === 'awaiting_input').length;
  return { text: `Conducting ${plural(conductingCount(state, children), 'session')}`, needsYou, attention: false };
}

/** The header's state chip (frames 60/61). */
export function headerChip(
  state: OrchestratorState | undefined,
  children: readonly SessionMeta[],
): { tone: 'running' | 'approval' | 'idle'; label: string } {
  if (state?.plan?.state === 'proposed') return { tone: 'approval', label: `Waiting on you · plan of ${state.plan.steps.length}` };
  if (state?.budgetReached) return { tone: 'approval', label: 'Waiting on you · budget reached' };
  const n = conductingCount(state, children);
  if (state?.paused) return { tone: 'idle', label: `Paused · ${plural(n, 'session')}` };
  if (n === 0) return { tone: 'idle', label: 'No plan yet' };
  return { tone: 'running', label: `Conducting · ${plural(n, 'session')}` };
}

/** `via <orchestrator> · step N` for a child's row and approval card (FR-23). Null when unparented. */
export function viaLine(
  child: SessionMeta,
  sessions: readonly SessionMeta[],
  states: Readonly<Record<SessionId, OrchestratorState>>,
): string | null {
  if (!child.parentSessionId) return null;
  const parent = sessions.find((s) => s.id === child.parentSessionId);
  if (!parent || !parent.orchestrator) return null;
  const step = states[parent.id]?.plan?.steps.find((s) => s.sessionId === child.id);
  return step ? `via ${parent.name} · step ${step.index}` : `via ${parent.name}`;
}

// ---------- plan approval ----------

/** "3 start now, 2 wait on orbit-api and billing-retry." */
export function planSummary(plan: OrchestratorPlan, maxParallel: number): string {
  const free = plan.steps.filter((s) => s.dependsOn.length === 0).length;
  const now = Math.min(free, maxParallel);
  const later = plan.steps.length - now;
  if (later === 0) return `${now === 1 ? 'It starts' : `All ${now} start`} as soon as you approve.`;
  return `${now} start now, ${later} ${later === 1 ? 'waits' : 'wait'} on earlier steps or a free slot.`;
}

export function projectCount(plan: OrchestratorPlan): number {
  return new Set(plan.steps.map((s) => s.projectId)).size;
}

/** ⌘⏎ / Ctrl⏎ — Approve & spawn, Start orchestrator. */
export function isApproveChord(e: { key: string; metaKey: boolean; ctrlKey: boolean; isComposing?: boolean }): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing;
}

// ---------- draft cards (local until Approve — §6) ----------

/** One editable draft card. `dependsOn` holds KEYS so drop and reorder never re-point a dependency. */
export interface DraftStep {
  key: string;
  name: string;
  projectId: ProjectId;
  brief: string;
  branch: string;
  model: string;
  dependsOn: string[];
}

const keyOf = (index: number) => `step-${index}`;

export function draftsFromPlan(plan: OrchestratorPlan): DraftStep[] {
  return plan.steps.map((s) => ({
    key: keyOf(s.index),
    name: s.name,
    projectId: s.projectId,
    brief: s.brief,
    branch: s.branch ?? '',
    model: s.model ?? '',
    dependsOn: s.dependsOn.map(keyOf),
  }));
}

export function dropDraft(drafts: readonly DraftStep[], key: string): DraftStep[] {
  return drafts.filter((d) => d.key !== key).map((d) => (d.dependsOn.includes(key) ? { ...d, dependsOn: d.dependsOn.filter((k) => k !== key) } : d));
}

export function moveDraft(drafts: readonly DraftStep[], from: number, to: number): DraftStep[] {
  if (from === to || from < 0 || from >= drafts.length || to < 0 || to >= drafts.length) return [...drafts];
  const next = [...drafts];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function updateDraft(drafts: readonly DraftStep[], key: string, patch: Partial<Omit<DraftStep, 'key'>>): DraftStep[] {
  return drafts.map((d) => (d.key === key ? { ...d, ...patch } : d));
}

let added = 0;
export function addDraft(drafts: readonly DraftStep[], projectId: ProjectId): DraftStep[] {
  const names = new Set(drafts.map((d) => d.name));
  let n = drafts.length + 1;
  while (names.has(`session-${n}`)) n += 1;
  added += 1;
  return [...drafts, { key: `added-${added}-${n}`, name: `session-${n}`, projectId, brief: '', branch: '', model: '', dependsOn: [] }];
}

/** The decided list for `orchestrator_decidePlan` — renumbered 1…n in the order shown (FR-9). */
export function draftsToEdits(drafts: readonly DraftStep[]): PlanStepEdit[] {
  const indexOf = new Map(drafts.map((d, i) => [d.key, i + 1]));
  return drafts.map((d) => {
    const edit: PlanStepEdit = {
      name: d.name.trim(),
      project: d.projectId,
      brief: d.brief.trim(),
      dependsOn: d.dependsOn.map((k) => indexOf.get(k)).filter((i): i is number => i !== undefined),
    };
    if (d.branch.trim()) edit.branch = d.branch.trim();
    if (d.model.trim()) edit.model = d.model.trim();
    return edit;
  });
}

/** Whether the drafts still say exactly what was proposed — then Approve sends no `steps`. */
export function draftsUnchanged(plan: OrchestratorPlan, drafts: readonly DraftStep[]): boolean {
  const original = draftsToEdits(draftsFromPlan(plan));
  return JSON.stringify(original) === JSON.stringify(draftsToEdits(drafts));
}

const NAME_RE = new RegExp(PLAN_STEP_NAME_PATTERN);

/** A loose `git check-ref-format` — the core is authoritative. */
export function isValidBranch(ref: string): boolean {
  if (ref === '' || ref === '@' || ref.length > 255) return false;
  if (/[\s~^:?*[\\]/.test(ref) || [...ref].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return false;
  if (ref.includes('..') || ref.includes('@{') || ref.includes('//')) return false;
  if (ref.startsWith('/') || ref.endsWith('/') || ref.startsWith('-') || ref.endsWith('.') || ref.endsWith('.lock')) return false;
  return ref.split('/').every((part) => part !== '' && !part.startsWith('.'));
}

export interface DraftProblem {
  /** 1-based, in the order shown; 0 for the whole plan. */
  step: number;
  message: string;
}

/** FR-5's rules, first failure wins — disables Approve locally; the core re-validates (FR-9). */
export function validateDrafts(
  drafts: readonly DraftStep[],
  ctx: { scope: readonly ProjectId[]; maxSessions: number; spawnedTotal: number },
): DraftProblem | null {
  if (drafts.length === 0) return { step: 0, message: 'The plan has no sessions.' };
  if (drafts.length + ctx.spawnedTotal > ctx.maxSessions) {
    return { step: 0, message: `The plan exceeds max sessions (${ctx.maxSessions}${ctx.spawnedTotal > 0 ? `, ${ctx.spawnedTotal} already spawned` : ''}).` };
  }
  const seen = new Set<string>();
  const position = new Map(drafts.map((d, i) => [d.key, i]));
  for (let i = 0; i < drafts.length; i += 1) {
    const d = drafts[i];
    const step = i + 1;
    const name = d.name.trim();
    if (!NAME_RE.test(name)) return { step, message: 'Name: lowercase letters, digits, . _ - (max 64).' };
    if (seen.has(name)) return { step, message: `Another step is already named ${name}.` };
    seen.add(name);
    if (!ctx.scope.includes(d.projectId)) return { step, message: 'Project is not in the orchestrator scope.' };
    const brief = d.brief.trim();
    if (brief === '') return { step, message: 'The brief is empty.' };
    if (brief.length > ORCHESTRATOR_TEXT_MAX) return { step, message: `The brief is over ${ORCHESTRATOR_TEXT_MAX} characters.` };
    for (const dep of d.dependsOn) {
      const at = position.get(dep);
      if (at === undefined || at >= i) return { step, message: 'It can only wait on an earlier step.' };
    }
    if (d.branch.trim() !== '' && !isValidBranch(d.branch.trim())) return { step, message: 'Invalid branch name.' };
  }
  return null;
}
