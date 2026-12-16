// orchestrator FR-25 (amended 2026-12-14) — removing an orchestrator together with the sessions it
// spawned and their worktrees, in one confirm. Pure: the Sidebar supplies the calls.

import type { AppError, Result, SessionId, SessionMeta } from '../../../contract/common';
import { isBusyStatus } from '../../../contract/fleet-board';
import type { SessionRemoveData } from '../../../contract/session-engine';
import type { WorktreeStatusData } from '../../../contract/session-worktree';
import { sessionIsRetired } from '../../lib/runtimeCapability';

/** What the confirm step learnt about one child's worktree: `gone` ⇒ the directory no longer exists. */
export type ChildWorktree = WorktreeStatusData | 'gone' | 'unknown';

export interface FleetCheck {
  checking: boolean;
  worktrees: Readonly<Record<SessionId, ChildWorktree>>;
}

export function childWorktreeOf(res: Result<WorktreeStatusData>): ChildWorktree {
  if (res.ok) return res.data;
  return res.error.code === 'WORKTREE_NOT_FOUND' ? 'gone' : 'unknown';
}

/**
 * The sessions an orchestrator spawned. One level deep: a child never spawns (FR-6). An epic's
 * orchestrator offers none: its children are the hosts of cohorte's features, which stay and go on
 * as plain cohorte tickets when it is removed (jira-epic-cohorte §7).
 */
export function fleetChildren(sessions: readonly SessionMeta[], orchestratorId: SessionId): SessionMeta[] {
  const orchestrator = sessions.find((s) => s.id === orchestratorId)?.orchestrator;
  if (!orchestrator || orchestrator.epic) return [];
  return childrenOf(sessions, orchestratorId);
}

function childrenOf(sessions: readonly SessionMeta[], parentId: SessionId): SessionMeta[] {
  return sessions.filter((s) => s.parentId === parentId && !sessionIsRetired(s));
}

export interface FleetRemovalView {
  sessionsLabel: string;
  /** `2 are still working`; null when nothing would be cut short. */
  busyNote: string | null;
  /** Null ⇔ no child has a worktree left to remove. */
  worktreesLabel: string | null;
  /** What removing the worktrees would lose; null when every one of them is clean. */
  worktreesWarning: string | null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function fleetRemovalView(children: readonly SessionMeta[], check: FleetCheck | undefined): FleetRemovalView | null {
  if (children.length === 0) return null;
  const busy = children.filter((s) => isBusyStatus(s.status)).length;
  const trees = children.filter((s) => s.worktree && check?.worktrees[s.id] !== 'gone');
  const states = trees.map((s) => check?.worktrees[s.id]);
  const dirty = states.filter((w) => typeof w === 'object' && w.dirty).length;
  const unknown = states.filter((w) => w === 'unknown').length;
  const warnings = [
    dirty > 0 ? `${count(dirty, 'has', 'have')} uncommitted changes that will be lost` : null,
    unknown > 0 ? `${unknown} could not be checked` : null,
  ].filter((w) => w !== null);
  return {
    sessionsLabel: children.length === 1 ? 'Also remove the session it spawned' : `Also remove the ${children.length} sessions it spawned`,
    busyNote: busy > 0 ? `${count(busy, 'is', 'are')} still working` : null,
    worktreesLabel: trees.length === 0 ? null : trees.length === 1 ? 'And its worktree' : `And their ${trees.length} worktrees`,
    worktreesWarning: warnings.length > 0 ? warnings.join(' · ') : null,
  };
}

export interface FleetRemovalDeps {
  /** The store's sessions NOW: a step that was starting lands after the orchestrator is gone. */
  sessions: () => readonly SessionMeta[];
  remove: (id: SessionId, removeWorktree: boolean) => Promise<Result<SessionRemoveData>>;
  /** Drops a removed session from the caches. */
  forget: (id: SessionId) => void;
}

export interface FleetRemovalProblem {
  name: string;
  error: AppError;
}

/**
 * Removes every child of an orchestrator that is ALREADY removed. That order matters: removing a
 * child of a live one frees its slot, and the next queued step would start mid-removal. One failure
 * never stops the rest.
 */
export async function removeFleetChildren(
  orchestratorId: SessionId,
  removeWorktrees: boolean,
  deps: FleetRemovalDeps,
): Promise<FleetRemovalProblem[]> {
  const problems: FleetRemovalProblem[] = [];
  const tried = new Set<SessionId>();
  for (;;) {
    const child = childrenOf(deps.sessions(), orchestratorId).find((s) => !tried.has(s.id));
    if (!child) return problems;
    tried.add(child.id);
    const res = await deps.remove(child.id, removeWorktrees && !!child.worktree);
    if (res.ok) {
      deps.forget(child.id);
      if (res.data.worktreeError) problems.push({ name: child.name, error: res.data.worktreeError });
    } else if (res.error.code === 'SESSION_NOT_FOUND') {
      deps.forget(child.id);
    } else {
      problems.push({ name: child.name, error: res.error });
    }
  }
}

/** One toast for the whole removal; null when everything went. */
export function fleetProblemsMessage(problems: readonly FleetRemovalProblem[]): string | null {
  const [first] = problems;
  if (!first) return null;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
  return `${first.name}: ${first.error.message}${more}`;
}
