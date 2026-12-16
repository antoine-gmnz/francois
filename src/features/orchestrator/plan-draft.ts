// orchestrator FR-10/FR-11, §8 "61 · Pending plan" — the pure half of the plan review: the local
// draft the PROPOSED PLAN pane edits, what it sends (`orchestrator_editPlan`), how a core refusal
// lands on a card, where the plan card anchors in the transcript (§10.4), and the card's copy.
//
// The draft is local: only `orchestratorEditPlan` writes, and a new `requestId` (or none) discards
// it. `after` is 1-based into the CURRENT order. Every structural change goes through `remap`,
// which resolves `after` by step identity and then strips anything that is no longer EARLIER
// than its dependent — the core rejects a forward reference (FR-10), and a reorder that puts a
// step above its own dependency is the user overriding that dependency.

import type { AppError, ProjectId } from '../../../contract/common';
import type { ConversationBlock } from '../../../contract/conversation-view';
import type { DecideInput, EditPlanInput, FleetMeters, OrchestratorConfig, PlanStep, SpawnPlan } from '../../../contract/orchestrator';
import { CHILD_PERMISSION_OPTIONS, formatTokenBudget } from './orchestrator-form';

// ---------- the draft ----------

export interface DraftStep extends PlanStep {
  /** Local identity — React keys, drag, refocus after a keyboard move. Never sent. */
  key: string;
  /** The user typed this step's baseRef in this draft — a project change keeps it. Never sent. */
  baseRefEdited?: boolean;
}

export interface PlanDraft {
  requestId: string;
  steps: DraftStep[];
  /** Next local key number (keys are `k<n>`, unique within the draft's life). */
  nextKey: number;
}

export function draftFromPlan(plan: SpawnPlan): PlanDraft {
  return {
    requestId: plan.requestId,
    steps: plan.steps.map((s, i) => ({ ...s, after: [...s.after], key: `k${i + 1}` })),
    nextKey: plan.steps.length + 1,
  };
}

/**
 * The draft after a successful Save: the core's resolved steps, under the keys the draft already
 * had BY POSITION (so an open step editor, the React keys and a refocus stay on the same card),
 * fresh keys past `nextKey` for any extra step, and `nextKey` never lowered.
 */
export function rebaseDraft(prev: PlanDraft, plan: SpawnPlan): PlanDraft {
  let nextKey = prev.nextKey;
  const steps = plan.steps.map((s, i): DraftStep => {
    const old = prev.steps[i];
    const out: DraftStep = { ...s, after: [...s.after], key: old?.key ?? `k${nextKey++}` };
    if (old?.baseRefEdited) out.baseRefEdited = true;
    return out;
  });
  return { requestId: plan.requestId, steps, nextKey };
}

/** Re-derives every `after` for `next` (a reordered/filtered copy of `prev`'s steps) by identity. */
function remap(prev: readonly DraftStep[], next: DraftStep[]): DraftStep[] {
  const keyAt = (i: number) => prev[i - 1]?.key;
  const pos = new Map(next.map((s, i) => [s.key, i + 1]));
  return next.map((s) => {
    const own = pos.get(s.key)!;
    const after: number[] = [];
    for (const a of s.after) {
      const k = keyAt(a);
      const p = k === undefined ? undefined : pos.get(k);
      if (p !== undefined && p < own && !after.includes(p)) after.push(p);
    }
    return { ...s, after };
  });
}

/** Moves the step at `from` to `to` (0-based). Out of range or identical → the same draft. */
export function moveStep(draft: PlanDraft, from: number, to: number): PlanDraft {
  const n = draft.steps.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return draft;
  const order = [...draft.steps];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved!);
  return { ...draft, steps: remap(draft.steps, order) };
}

/** Drops the step at `index` (0-based): gone from every dependent's `after`, later indexes shift. */
export function dropStep(draft: PlanDraft, index: number): PlanDraft {
  if (index < 0 || index >= draft.steps.length) return draft;
  return { ...draft, steps: remap(draft.steps, draft.steps.filter((_, i) => i !== index)) };
}

export interface AddStepContext {
  config: OrchestratorConfig | undefined;
  /** Known projects (id → name), for the new step's `projectName`. */
  projects: readonly { id: ProjectId; name: string }[];
}

/**
 * Appends a step with the child defaults: the first scope project, `childDefaults.modelId`, else a
 * plan step's model (same project first — `modelId` is required on the wire and an empty one is
 * refused), the default permission mode and worktree, no branch (the core resolves
 * `orch/<name>/<step>`), the default baseRef if any, and no `after`.
 */
export function addStep(draft: PlanDraft, ctx: AddStepContext): PlanDraft {
  const { config, projects } = ctx;
  const first = draft.steps[0];
  const projectId = config?.scope[0] ?? first?.projectId ?? '';
  const projectName =
    projects.find((p) => p.id === projectId)?.name ?? draft.steps.find((s) => s.projectId === projectId)?.projectName ?? projectId;
  const donor = draft.steps.find((s) => s.projectId === projectId) ?? first;
  const modelId = config?.childDefaults.modelId ?? donor?.modelId ?? '';
  const modelLabel = draft.steps.find((s) => s.modelId === modelId)?.modelLabel ?? modelId;
  const worktree = config?.childDefaults.worktree ?? donor?.worktree ?? true;
  const taken = new Set(draft.steps.map((s) => s.name));
  let n = draft.steps.length + 1;
  while (taken.has(`step-${n}`)) n += 1;
  const step: DraftStep = {
    key: `k${draft.nextKey}`,
    name: `step-${n}`,
    task: '',
    projectId,
    projectName,
    modelId,
    modelLabel,
    permissionMode: config?.childDefaults.permissionMode ?? donor?.permissionMode ?? 'auto',
    worktree,
    after: [],
  };
  const baseRef = config?.childDefaults.baseRef;
  if (worktree && baseRef !== undefined) step.baseRef = baseRef;
  return { ...draft, steps: [...draft.steps, step], nextKey: draft.nextKey + 1 };
}

export type StepPatch = Partial<Omit<PlanStep, 'after'>>;

/** The core's FR-8 default branch, `orch/<orchestrator segment>/<step name>` — judged by shape, so a renamed step still counts. */
export function isDefaultBranch(branch: string | undefined): boolean {
  return branch !== undefined && /^orch\/[^/]+\/[^/]+$/.test(branch);
}

/**
 * Patches one step. Turning `worktree` off clears `branch`/`baseRef` (present iff worktree).
 * Moving the step to another project clears what the core resolved against the OLD project — its
 * `baseRef` (unless typed in this draft) and a default-shaped `branch` — so the core re-resolves
 * both on Save.
 */
export function editStep(draft: PlanDraft, index: number, patch: StepPatch): PlanDraft {
  const cur = draft.steps[index];
  if (!cur) return draft;
  const next: DraftStep = { ...cur, ...patch };
  if (patch.baseRef !== undefined) next.baseRefEdited = true;
  if (patch.projectId !== undefined && patch.projectId !== cur.projectId) {
    if (!next.baseRefEdited) delete next.baseRef;
    if (patch.branch === undefined && isDefaultBranch(next.branch)) delete next.branch;
  }
  if (!next.worktree) {
    delete next.branch;
    delete next.baseRef;
  }
  return { ...draft, steps: draft.steps.map((s, i) => (i === index ? next : s)) };
}

// ---------- what Save sends ----------

type WireStep = EditPlanInput['steps'][number];

function wireStep(s: PlanStep): WireStep {
  // jira-epic-cohorte FR-28: a ticket step carries its ticket; model, mode, worktree, branch and
  // base are cohorte's and stay inert. Only name, task and after are the user's.
  if (s.ticket) {
    return {
      name: s.name,
      task: s.task,
      projectId: s.projectId,
      modelId: '',
      permissionMode: 'default',
      worktree: true,
      after: [...s.after],
      ticket: { ref: s.ticket.ref, root: s.ticket.root },
    };
  }
  const out: WireStep = {
    name: s.name,
    task: s.task,
    projectId: s.projectId,
    modelId: s.modelId,
    permissionMode: s.permissionMode,
    worktree: s.worktree,
    after: [...s.after],
  };
  if (s.worktree) {
    // Blank ⇒ omitted, so the core resolves its FR-8 default rather than refusing ''.
    const branch = s.branch?.trim();
    const baseRef = s.baseRef?.trim();
    if (branch) out.branch = branch;
    if (baseRef) out.baseRef = baseRef;
  }
  return out;
}

export function toEditPlanInput(draft: PlanDraft): EditPlanInput {
  return { requestId: draft.requestId, steps: draft.steps.map(wireStep) };
}

/** Whether Save would change anything — compared on the wire shape, so labels never count. */
export function isDirty(draft: PlanDraft, plan: SpawnPlan): boolean {
  if (draft.requestId !== plan.requestId) return true;
  return JSON.stringify(draft.steps.map(wireStep)) !== JSON.stringify(plan.steps.map(wireStep));
}

// ---------- core refusals ----------

export interface PlanError {
  /** 1-based step the core named, in the order that was SENT. */
  step?: number;
  /** `detail.field` (INVALID_INPUT) or `detail.reason` (CLI_CAPABILITY_DENIED). */
  field?: string;
  message: string;
}

/** `INVALID_INPUT { step, field }` / `CLI_CAPABILITY_DENIED { reason, step }` → the step's card; anything else → pane-level. */
export function planErrorOf(error: AppError): PlanError {
  const out: PlanError = { message: error.message };
  if (error.code !== 'INVALID_INPUT' && error.code !== 'CLI_CAPABILITY_DENIED') return out;
  const d = (typeof error.detail === 'object' && error.detail !== null ? error.detail : {}) as Record<string, unknown>;
  const field = error.code === 'INVALID_INPUT' ? d.field : d.reason;
  if (typeof d.step === 'number' && Number.isInteger(d.step) && d.step >= 1) out.step = d.step;
  if (typeof field === 'string') out.field = field;
  return out;
}

export const DENY_REASON_MAX = 500;

/** The decide payload: no `reason` on approve (the core refuses one) nor a blank one; ≤ 500 chars. */
export function decideInput(requestId: string, decision: DecideInput['decision'], reason: string | undefined): DecideInput {
  const trimmed = decision === 'deny' ? (reason ?? '').trim().slice(0, DENY_REASON_MAX) : '';
  return trimmed === '' ? { requestId, decision } : { requestId, decision, reason: trimmed };
}

export type SaveFailure = { kind: 'gone' } | { kind: 'step'; error: PlanError } | { kind: 'pane'; message: string };

/**
 * The core re-runs the fleet-wide holds on an edit, so a plan pending over a paused fleet or a
 * spent budget can never be saved — say what unblocks it rather than the bare refusal.
 */
const FLEET_HOLD_MESSAGE: Readonly<Record<string, string>> = {
  paused: 'The fleet is paused — resume it to save edits; you can still approve the plan as it is.',
  budget: 'The token budget is used up — raise it under Limits to save edits.',
};

/** Where a failed Save lands: a decided request (reload, leave edit mode), a step's card, or the pane. `null` = no answer. */
export function saveFailure(error: AppError | null): SaveFailure {
  if (error === null) return { kind: 'pane', message: 'Could not reach the app core' };
  if (error.code === 'ORCH_REQUEST_NOT_PENDING') return { kind: 'gone' };
  const e = planErrorOf(error);
  if (e.step !== undefined) return { kind: 'step', error: e };
  const hold = error.code === 'CLI_CAPABILITY_DENIED' && e.field !== undefined ? FLEET_HOLD_MESSAGE[e.field] : undefined;
  return { kind: 'pane', message: hold ?? e.message };
}

/**
 * The drag's insertion index (moveStep's `to`): how many OTHER cards have their midpoint above
 * the pointer. `mids[i]` is card i's vertical midpoint, `null` when unmeasured.
 */
export function dropInsertion(mids: readonly (number | null)[], from: number, y: number): number {
  let to = 0;
  mids.forEach((m, i) => {
    if (i !== from && m !== null && y > m) to += 1;
  });
  return to;
}

// ---------- anchoring (§10.4) ----------

/**
 * The rows whose output may name the plan's `requestId`: settled Bash rows that carry a
 * StepDetail record (the output is only readable there), newest first, at most `cap`. Bounded by
 * count, not by the command text — the card never depends on the agent's wording.
 */
export function anchorCandidates(blocks: readonly ConversationBlock[], cap: number): string[] {
  const out: string[] = [];
  for (let i = blocks.length - 1; i >= 0 && out.length < cap; i--) {
    const b = blocks[i]!;
    if (b.kind === 'tool' && b.tool === 'Bash' && b.hasDetail === true && !b.isStreaming) out.push(b.blockId);
  }
  return out;
}

/**
 * Which row the plan card replaces: the EARLIEST (transcript order) whose output contains the
 * `requestId` — the spawn itself, not a later `session wait` that echoes it. `null` ⇒ pin the card
 * above the composer. Rows whose output is not known (yet) never match.
 */
export function planAnchor(rows: readonly { blockId: string; output: string | null | undefined }[], requestId: string): string | null {
  if (requestId === '') return null;
  return rows.find((r) => typeof r.output === 'string' && r.output.includes(requestId))?.blockId ?? null;
}

/**
 * Whether the newest Bash row is still running. The core emits `fleet.update` with `pending`
 * BEFORE the CLI's spawn row settles, so while it streams the row that will name the request is
 * not a candidate yet.
 */
export function bashInFlight(blocks: readonly ConversationBlock[]): boolean {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    if (b.kind === 'tool' && b.tool === 'Bash') return b.isStreaming;
  }
  return false;
}

/** The transcript's anchoring facts as one primitive: `<0|1 in flight>|<candidate ids, newest first>`. */
export function anchorScanKey(blocks: readonly ConversationBlock[]): string {
  return `${bashInFlight(blocks) ? 1 : 0}|${anchorCandidates(blocks, Number.POSITIVE_INFINITY).join(' ')}`;
}

/** `anchorScanKey` read back; `null` (not reported yet) reads as nothing. */
export function parseAnchorScan(key: string | null): { bashInFlight: boolean; candidates: string[] } {
  if (key === null) return { bashInFlight: false, candidates: [] };
  const bar = key.indexOf('|');
  const ids = key.slice(bar + 1);
  return { bashInFlight: key.slice(0, bar) === '1', candidates: ids === '' ? [] : ids.split(' ') };
}

export type PlanPlacement = { kind: 'resolving' } | { kind: 'row'; blockId: string } | { kind: 'pinned' };

/** The placement already chosen for a request — the card never moves once placed. */
export interface PlanPlacementHeld {
  requestId: string;
  at: { kind: 'row'; blockId: string } | { kind: 'pinned' };
}

export interface PlanPlacementInput {
  requestId: string;
  /** Candidate rows, transcript order. `output`: `undefined` = not read yet, `null` = unreadable. */
  rows: readonly { blockId: string; output: string | null | undefined }[];
  /** The transcript has reported its rendered rows at least once. */
  reported: boolean;
  /** The newest Bash row is still running (`bashInFlight`). */
  bashInFlight: boolean;
  /** The bounded wait for this request is over — pin rather than keep the card hidden. */
  expired: boolean;
  placed: PlanPlacementHeld | null;
}

/**
 * Where the plan card renders (§10.4), decided ONCE per request so it never remounts (a remount
 * drops focus and the ⌘⏎ scope):
 * - already placed for this request → stay (a held row that is no longer rendered → pinned);
 * - a known output names the request → that row (the earliest, `planAnchor`);
 * - the bounded wait expired → pinned;
 * - the transcript has not reported, the spawn row is still running, or an output is still being
 *   read → `resolving` (render nothing yet);
 * - otherwise → pinned.
 */
export function placePlanCard(input: PlanPlacementInput): PlanPlacement {
  const { placed, rows } = input;
  if (placed !== null && placed.requestId === input.requestId) {
    if (placed.at.kind === 'pinned') return placed.at;
    const blockId = placed.at.blockId;
    return rows.some((r) => r.blockId === blockId) ? placed.at : { kind: 'pinned' };
  }
  const blockId = planAnchor(rows, input.requestId);
  if (blockId !== null) return { kind: 'row', blockId };
  if (input.expired) return { kind: 'pinned' };
  if (!input.reported || input.bashInFlight || rows.some((r) => r.output === undefined)) return { kind: 'resolving' };
  return { kind: 'pinned' };
}

// ---------- keys ----------

/** ⌘⏎ on macOS, Ctrl+Enter elsewhere — Approve while the plan card or the plan pane has focus. */
export function isApproveChord(e: { key: string; metaKey: boolean; ctrlKey: boolean; nativeEvent?: { isComposing?: boolean } }): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.nativeEvent?.isComposing !== true;
}

// ---------- the card's copy ----------

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function spawnTitle(n: number): string {
  return `Spawn ${plural(n, 'session')}?`;
}

export function planHeadline(steps: readonly PlanStep[]): string {
  const projects = new Set(steps.map((s) => s.projectId)).size;
  return `${plural(steps.length, 'session')} · ${plural(projects, 'project')} · draft`;
}

export function afterLabel(after: readonly number[]): string | null {
  return after.length === 0 ? null : `after ${after.join(' · ')}`;
}

export function planAge(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function same<T>(steps: readonly PlanStep[], pick: (s: PlanStep) => T): T | undefined {
  if (steps.length === 0) return undefined;
  const v = pick(steps[0]!);
  return steps.every((s) => pick(s) === v) ? v : undefined;
}

function permissionLabel(mode: PlanStep['permissionMode']): string {
  return CHILD_PERMISSION_OPTIONS.find((o) => o.value === mode)?.label ?? (mode === 'bypassPermissions' ? 'bypass' : mode);
}

export interface PlanChip {
  label: string;
  value: string;
}

/**
 * The card's resolved chips: Model · Permissions (a value only when every step agrees, else
 * `mixed`), Parallel · Budget (the live meters, else the config), Git (config only).
 */
export function planChips(steps: readonly PlanStep[], config: OrchestratorConfig | undefined, meters: FleetMeters | undefined): PlanChip[] {
  const modelId = same(steps, (s) => s.modelId);
  const mode = same(steps, (s) => s.permissionMode);
  const chips: PlanChip[] = [
    { label: 'Model', value: modelId === undefined ? 'mixed' : steps[0]!.modelLabel || modelId },
    { label: 'Permissions', value: mode === undefined ? 'mixed' : permissionLabel(mode) },
  ];
  const parallel = meters?.maxParallel ?? config?.limits.maxParallel;
  const budget = meters?.tokenBudget ?? config?.limits.tokenBudget;
  if (parallel !== undefined) chips.push({ label: 'Parallel', value: String(parallel) });
  if (budget !== undefined) chips.push({ label: 'Budget', value: `${formatTokenBudget(budget)} tokens` });
  if (config) chips.push({ label: 'Git', value: config.childDefaults.allowGit ? 'allow' : 'ask' });
  return chips;
}

/**
 * *3 start now, 2 wait on orbit-api and billing-retry. Each gets its own worktree off main;
 * nothing merges without you.* — who starts at once (bounded by `maxParallel`), who waits on
 * which steps, and where they run.
 */
export function planSummary(steps: readonly PlanStep[], maxParallel: number | undefined): string {
  const free = steps.filter((s) => s.after.length === 0).length;
  const now = maxParallel === undefined ? free : Math.min(free, maxParallel);
  const slot = free - now;
  const waiting = steps.filter((s) => s.after.length > 0);
  const depNames: string[] = [];
  for (const s of waiting) {
    for (const a of s.after) {
      const name = steps[a - 1]?.name;
      if (name !== undefined && !depNames.includes(name)) depNames.push(name);
    }
  }
  const parts = [`${now} ${now === 1 ? 'starts' : 'start'} now`];
  if (waiting.length > 0) parts.push(`${waiting.length} ${waiting.length === 1 ? 'waits' : 'wait'} on ${joinNames(depNames)}`);
  if (slot > 0) parts.push(`${slot} ${slot === 1 ? 'waits' : 'wait'} for a free slot`);

  const one = steps.length === 1;
  const trees = steps.filter((s) => s.worktree);
  let where: string;
  if (trees.length === steps.length) {
    const base = same(steps, (s) => s.baseRef);
    where = `${one ? 'It gets' : 'Each gets'} its own worktree${base ? ` off ${base}` : ''}`;
  } else if (trees.length === 0) {
    where = `${one ? 'It runs' : 'Each runs'} in its project checkout`;
  } else {
    where = `${trees.length} ${trees.length === 1 ? 'gets its' : 'get their'} own worktree`;
  }
  return `${parts.join(', ')}. ${where}; nothing merges without you.`;
}
