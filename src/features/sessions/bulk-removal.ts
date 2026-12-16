// sessions-sidebar — picking several roster rows (Ctrl/Cmd-click, Shift-click) and removing them in
// one confirm, worktrees included; an orchestrator takes the sessions it spawned with it
// (orchestrator FR-25). Pure: the Sidebar supplies the calls.

import type { SessionId, SessionMeta } from '../../../contract/common';
import { isBusyStatus } from '../../../contract/fleet-board';
import { sessionIsRetired } from '../../lib/runtimeCapability';
import { fleetChildren, removeFleetChildren, type FleetCheck, type FleetRemovalDeps, type FleetRemovalProblem } from './fleet-removal';

export type PickMode = 'toggle' | 'range';

/** Ctrl/Cmd toggles one row, Shift extends from the last one toggled; a plain click is no pick. */
export function pickModeOf(e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): PickMode | undefined {
  if (e.shiftKey) return 'range';
  if (e.ctrlKey || e.metaKey) return 'toggle';
  return undefined;
}

/**
 * The next set of picked sessions. `order` is the painted order of the session rows; a range runs
 * from `anchor` to `id` in it and adds to what is picked. With no usable anchor a range is a toggle.
 */
export function nextPicks(
  picked: ReadonlySet<SessionId>,
  id: SessionId,
  mode: PickMode,
  order: readonly SessionId[],
  anchor: SessionId | null,
): Set<SessionId> {
  const next = new Set(picked);
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (mode === 'range' && from >= 0 && to >= 0) {
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    for (const sid of order.slice(lo, hi + 1)) next.add(sid);
    return next;
  }
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export interface BulkRemovalPlan {
  /** What was picked and still exists, orchestrators first. */
  picked: SessionMeta[];
  /** The children of the picked orchestrators that were not picked themselves. */
  spawned: SessionMeta[];
}

export function bulkRemovalPlan(sessions: readonly SessionMeta[], ids: ReadonlySet<SessionId>): BulkRemovalPlan {
  const picked = sessions.filter((s) => ids.has(s.id) && !sessionIsRetired(s));
  picked.sort((a, b) => Number(!!b.orchestrator) - Number(!!a.orchestrator));
  const seen = new Set(picked.map((s) => s.id));
  const spawned: SessionMeta[] = [];
  for (const o of picked) {
    if (!o.orchestrator) continue;
    for (const c of fleetChildren(sessions, o.id)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      spawned.push(c);
    }
  }
  return { picked, spawned };
}

/** The sessions a removal would take, given whether the fleets go along. */
export function bulkRemovalSessions(plan: BulkRemovalPlan, withFleet: boolean): SessionMeta[] {
  return withFleet ? [...plan.picked, ...plan.spawned] : plan.picked;
}

export interface BulkRemovalView {
  title: string;
  /** Null ⇔ no picked orchestrator has a child left. */
  fleetLabel: string | null;
  busyNote: string | null;
  /** Null ⇔ no session going has a worktree left. */
  worktreesLabel: string | null;
  worktreesWarning: string | null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function bulkRemovalView(plan: BulkRemovalPlan, withFleet: boolean, check: FleetCheck | undefined): BulkRemovalView {
  const going = bulkRemovalSessions(plan, withFleet);
  const busy = going.filter((s) => isBusyStatus(s.status)).length;
  const trees = going.filter((s) => s.worktree && check?.worktrees[s.id] !== 'gone');
  const states = trees.map((s) => check?.worktrees[s.id]);
  const dirty = states.filter((w) => typeof w === 'object' && w.dirty).length;
  const unknown = states.filter((w) => w === 'unknown').length;
  const warnings = [
    dirty > 0 ? `${count(dirty, 'has', 'have')} uncommitted changes that will be lost` : null,
    unknown > 0 ? `${unknown} could not be checked` : null,
  ].filter((w) => w !== null);
  const orchestrators = plan.picked.filter((s) => s.orchestrator).length;
  return {
    title: `Remove ${count(plan.picked.length, 'session', 'sessions')}?`,
    fleetLabel:
      plan.spawned.length === 0
        ? null
        : `And the ${count(plan.spawned.length, 'session', 'sessions')} ${orchestrators === 1 ? 'its orchestrator' : 'their orchestrators'} spawned`,
    busyNote: busy > 0 ? `${count(busy, 'is', 'are')} still working` : null,
    worktreesLabel: trees.length === 0 ? null : trees.length === 1 ? 'And its worktree' : `And their ${trees.length} worktrees`,
    worktreesWarning: warnings.length > 0 ? warnings.join(' · ') : null,
  };
}

/**
 * Removes the picked sessions. Each orchestrator goes before its children (removing a child of a
 * live one would start the next queued step), then the rest. A session already gone — a picked
 * child its orchestrator took — is skipped. One failure never stops the rest.
 */
export async function removeSessions(
  plan: BulkRemovalPlan,
  opts: { withFleet: boolean; removeWorktrees: boolean },
  deps: FleetRemovalDeps,
): Promise<FleetRemovalProblem[]> {
  const problems: FleetRemovalProblem[] = [];
  for (const target of plan.picked) {
    const session = deps.sessions().find((s) => s.id === target.id);
    if (!session) continue;
    const res = await deps.remove(session.id, opts.removeWorktrees && !!session.worktree);
    if (res.ok) {
      deps.forget(session.id);
      if (res.data.worktreeError) problems.push({ name: session.name, error: res.data.worktreeError });
    } else if (res.error.code === 'SESSION_NOT_FOUND') {
      deps.forget(session.id);
      continue;
    } else {
      problems.push({ name: session.name, error: res.error });
      continue;
    }
    if (session.orchestrator && opts.withFleet) {
      problems.push(...(await removeFleetChildren(session.id, opts.removeWorktrees, deps)));
    }
  }
  return problems;
}
