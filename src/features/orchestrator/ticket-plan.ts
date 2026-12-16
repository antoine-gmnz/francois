// jira-epic-cohorte FR-37, brief §73 — the pure half of an epic's order card: a plan whose steps are
// *ticket steps* (a fleet holds one kind only, FR-6). The plan card and the PROPOSED ORDER pane keep
// their 61 shape and read their words here: **Take N tickets in this order?**, the chips *Runs on ·
// Parallel · Cost limit* (no Base: cohorte's default branch is in a file Francois does not read), and
// per step the expected cohorte id instead of a branch.
//
// *Edit order* moves, drops, renames, changes `after` and adds a ticket **of this epic only**: the
// list `addableTickets` gives comes from the orchestrator's snapshot, never from Jira or from what the
// agent wrote. Every `after` stays 1-based and points at an earlier step (`setAfter`, and plan-draft's
// `remap` on a move or a drop), which is what the core accepts (orchestrator FR-10).

import type { ProjectId } from '../../../contract/common';
import type { EpicSnapshot, EpicSnapshotChild } from '../../../contract/jira-epic-cohorte';
import type { FleetMeters, FleetStep, OrchestratorConfig, PlanStep } from '../../../contract/orchestrator';
import { cohorteSlug, cohorteTitle, expectedCohorteId } from '../../lib/cohorte-jira-link';
import type { DraftStep, PlanChip, PlanDraft } from './plan-draft';

/** The reason a ticket the user added carries until they write their own. */
export const ADDED_REASON = 'Added by you in Edit order.';

/** EditPlanInput.steps is 1..32 (cli-companion FR-22, amended by jira-epic-cohorte). */
export const MAX_PLAN_STEPS = 32;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function isTicketPlan(steps: readonly PlanStep[]): boolean {
  return steps.length > 0 && steps.some((s) => s.ticket !== undefined);
}

export function ticketTitle(n: number): string {
  return `Take ${plural(n, 'ticket')} in this order?`;
}

/** PROPOSED ORDER's count: `5 tickets · orbit · draft`, the project named when there is one. */
export function ticketHeadline(steps: readonly PlanStep[]): string {
  const projects = [...new Set(steps.map((s) => s.projectName || s.projectId))];
  const where = projects.length === 1 ? projects[0]! : plural(projects.length, 'project');
  return `${plural(steps.length, 'ticket')} · ${where} · draft`;
}

/**
 * *1 starts now, 4 wait for a merge.* — kept by the user (brief §Corrections). Nothing starts before
 * its CP0 `yes`, so it reads as what happens once the sitting is done.
 */
export function ticketSummary(steps: readonly PlanStep[], maxParallel: number | undefined): string {
  const free = steps.filter((s) => s.after.length === 0).length;
  const now = maxParallel === undefined ? free : Math.min(free, maxParallel);
  const parts = [`${now} ${now === 1 ? 'starts' : 'start'} now`];
  const merge = steps.length - free;
  if (merge > 0) parts.push(`${merge} ${merge === 1 ? 'waits' : 'wait'} for a merge`);
  const slot = free - now;
  if (slot > 0) parts.push(`${slot} ${slot === 1 ? 'waits' : 'wait'} for a free slot`);
  return `${parts.join(', ')}. Each ticket still asks you for its plan, its PR and its merge.`;
}

/** `$40`, `$40.50`. */
export function formatLimitUsd(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/** `4.3.0` → `4.3`. */
function shortVersion(v: string): string {
  const m = /^(\d+)\.(\d+)/.exec(v.trim());
  return m ? `${m[1]}.${m[2]}` : v.trim();
}

/** Runs on (when cohorte's version is known) · Parallel · Cost limit. The live meters win over the config. */
export function ticketChips(config: OrchestratorConfig | undefined, meters: FleetMeters | undefined, cohorteVersion: string | null): PlanChip[] {
  const chips: PlanChip[] = [];
  if (cohorteVersion) chips.push({ label: 'Runs on', value: `cohorte ${shortVersion(cohorteVersion)}` });
  const parallel = meters?.maxParallel ?? config?.limits.maxParallel;
  if (parallel !== undefined) chips.push({ label: 'Parallel', value: String(parallel) });
  const cost = meters?.costBudgetUsd ?? config?.limits.costBudgetUsd;
  chips.push({ label: 'Cost limit', value: cost === undefined ? 'off' : formatLimitUsd(cost) });
  return chips;
}

/** The id cohorte is expected to give the ticket (bridge FR-3/FR-8), from the step's current name. */
export function expectedIdOf(step: PlanStep): string | null {
  return step.ticket ? expectedCohorteId(cohorteTitle(step.ticket.ref.key, step.name)) : null;
}

/** Sets step `index`'s `after` (1-based): earlier steps only, once each, in order. */
export function setAfter(draft: PlanDraft, index: number, after: readonly number[]): PlanDraft {
  if (index < 0 || index >= draft.steps.length) return draft;
  const own = index + 1;
  const kept = [...new Set(after.filter((a) => Number.isInteger(a) && a >= 1 && a < own))].sort((a, b) => a - b);
  return { ...draft, steps: draft.steps.map((s, i) => (i === index ? { ...s, after: kept } : s)) };
}

const takeable = (c: EpicSnapshotChild): boolean => c.excluded === undefined && c.leftEpic !== true && c.projectId !== undefined && c.root !== undefined;

/**
 * The tickets *+ Add a ticket from <EPIC>* offers: the snapshot's takeable children (chosen or not —
 * the click is the choice) that are neither in this draft nor held by a step of the fleet that is not
 * dropped (FR-27 `planned`). Snapshot order, which is Jira's rank.
 */
export function addableTickets(epic: EpicSnapshot | undefined, steps: readonly PlanStep[], fleet: readonly FleetStep[]): EpicSnapshotChild[] {
  if (!epic) return [];
  const used = new Set(steps.flatMap((s) => (s.ticket ? [s.ticket.ref.key] : [])));
  for (const f of fleet) if (f.state !== 'dropped' && f.step.ticket) used.add(f.step.ticket.ref.key);
  return epic.children.filter((c) => takeable(c) && !used.has(c.ref.key));
}

/** A short name from the ticket's summary: the step name's grammar (`^[a-z0-9][a-z0-9._-]{0,47}$`), unique. */
function shortName(summary: string, taken: ReadonlySet<string>): string {
  const base = cohorteSlug(summary, 32);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const name = `${base.slice(0, 32 - String(n).length - 1)}-${n}`;
    if (!taken.has(name)) return name;
  }
}

/** Appends `child` as a ticket step: no `after`, no reason yet (the agent's `task`), its own project. */
export function addTicketStep(draft: PlanDraft, child: EpicSnapshotChild, projects: readonly { id: ProjectId; name: string }[]): PlanDraft {
  if (child.projectId === undefined || child.root === undefined) return draft;
  const projectId = child.projectId;
  const step: DraftStep = {
    key: `k${draft.nextKey}`,
    name: shortName(child.ref.summary, new Set(draft.steps.map((s) => s.name))),
    // The core refuses an empty task (cli-companion FR-22); the user may say more in Edit order.
    task: ADDED_REASON,
    projectId,
    projectName: projects.find((p) => p.id === projectId)?.name ?? draft.steps.find((s) => s.projectId === projectId)?.projectName ?? projectId,
    modelId: '',
    modelLabel: '',
    permissionMode: 'default',
    worktree: true,
    after: [],
    ticket: { ref: child.ref, root: child.root },
  };
  return { ...draft, steps: [...draft.steps, step], nextKey: draft.nextKey + 1 };
}
