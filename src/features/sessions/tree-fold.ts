// An orchestrator card can be collapsed in the roster: its fleet's tree folds away behind one
// summary line. Paint only — the children still leave their state bands for the tree
// (orchestrator-placement.ts), a child that needs you still keeps its card in NEEDS YOU, and the
// open session's line stays visible, as the idle fold never hides it either.
//
// The record is window chrome: a set of orchestrator ids in localStorage, absence means expanded.

import type { SessionId } from '../../../contract/common';
import type { TreeLine } from './orchestrator-placement';

type Trees = ReadonlyMap<SessionId, readonly TreeLine[]>;

/** The trees as painted: a collapsed one keeps only the lines of sessions in `keep`. */
export function foldTrees(trees: Trees, collapsed: ReadonlySet<SessionId>, keep: ReadonlySet<SessionId>): Trees {
  if (![...collapsed].some((id) => trees.has(id))) return trees;
  const folded = new Map(trees);
  for (const id of collapsed) {
    const lines = trees.get(id);
    if (lines) folded.set(id, lines.filter((l) => l.child !== null && keep.has(l.child.id)));
  }
  return folded;
}

/** `5 sessions · 1 needs you · 1 failed` — what a collapsed tree hides. */
export function foldedSummary(lines: readonly TreeLine[]): string {
  const parts = [`${lines.length} ${lines.length === 1 ? 'session' : 'sessions'}`];
  const needsYou = lines.filter((l) => l.kind === 'needsYou').length;
  const failed = lines.filter((l) => l.kind === 'failed' || l.kind === 'blocked').length;
  if (needsYou > 0) parts.push(`${needsYou} needs you`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(' · ');
}

/** Flip `id`, and forget the orchestrators that are gone so the record cannot grow forever. */
export function toggleCollapsedTree(prev: ReadonlySet<SessionId>, id: SessionId, orchestrators: ReadonlySet<SessionId>): Set<SessionId> {
  const next = new Set([...prev].filter((k) => orchestrators.has(k)));
  if (prev.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

// ---------- collapse record (localStorage, its own key space) ----------

export const COLLAPSED_TREES_KEY = 'francois.collapsedOrchestratorTrees';

export function parseCollapsedTrees(raw: string | null): Set<SessionId> {
  if (raw === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((k): k is string => typeof k === 'string'));
  } catch {
    return new Set();
  }
}

export function loadCollapsedTrees(): Set<SessionId> {
  try {
    return parseCollapsedTrees(localStorage.getItem(COLLAPSED_TREES_KEY));
  } catch {
    return new Set();
  }
}

export function persistCollapsedTrees(ids: ReadonlySet<SessionId>): void {
  try {
    localStorage.setItem(COLLAPSED_TREES_KEY, JSON.stringify([...ids]));
  } catch {
    /* ignore */
  }
}
