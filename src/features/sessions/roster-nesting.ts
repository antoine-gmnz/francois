// Roster child nesting — cli-companion FR-38–40, built here by orchestrator-session
// because cli-companion has not landed (its spec owns these rules; this module is
// the self-contained stand-in, to be reconciled when it merges).
//
//   · a child whose parent sits in the SAME painted list (state band, or group
//     tier inside it) renders right after its parent, indented one level with a
//     1px rail — one level only, whatever the depth of the chain;
//   · a child whose parent is elsewhere (another band, filtered out) stays where
//     its own state put it and says `↳ <parent name>`;
//   · a parent says `· N sub-sessions`.
//
// Pure: reorders lists, never filters them, so the keyboard cursor
// (flattenStateGroups) walks exactly what is painted.

import type { SessionMeta } from '../../../contract/common';
import type { RosterStateNode } from './state-groups';

export interface RosterNesting {
  /** Indented under its parent, which is the row painted above it. */
  nested: boolean;
  /** `↳ <name>` — the parent exists but is painted in another list. */
  parentName: string | null;
  /** Sessions anywhere in the fleet that name this one as parent. */
  childCount: number;
}

/** Children directly after their in-list parent (depth-first), everything else in incoming order. */
export function nestSessions(list: readonly SessionMeta[]): SessionMeta[] {
  const ids = new Set(list.map((s) => s.id));
  const childrenOf = new Map<string, SessionMeta[]>();
  for (const s of list) {
    if (s.parentSessionId && s.parentSessionId !== s.id && ids.has(s.parentSessionId)) {
      const bucket = childrenOf.get(s.parentSessionId);
      if (bucket) bucket.push(s);
      else childrenOf.set(s.parentSessionId, [s]);
    }
  }
  if (childrenOf.size === 0) return [...list];
  const out: SessionMeta[] = [];
  const placed = new Set<string>();
  const visit = (s: SessionMeta) => {
    if (placed.has(s.id)) return;
    placed.add(s.id);
    out.push(s);
    for (const child of childrenOf.get(s.id) ?? []) visit(child);
  };
  for (const s of list) {
    const isChild = s.parentSessionId !== undefined && s.parentSessionId !== s.id && ids.has(s.parentSessionId);
    if (!isChild) visit(s);
  }
  // A parent cycle (a dangling chain the core never re-validates) has no root — keep it, in order.
  for (const s of list) visit(s);
  return out;
}

/** `nestSessions` over every painted list of every band. */
export function nestStateNodes(nodes: readonly RosterStateNode[]): RosterStateNode[] {
  return nodes.map((node) => ({
    ...node,
    sessions: nestSessions(node.sessions),
    ...(node.tiers ? { tiers: node.tiers.map((tier) => ({ ...tier, sessions: nestSessions(tier.sessions) })) } : {}),
  }));
}

/** Per-row nesting facts for the painter. `all` is the whole fleet (for names and counts). */
export function rosterNesting(nodes: readonly RosterStateNode[], all: readonly SessionMeta[]): Map<string, RosterNesting> {
  const byId = new Map(all.map((s) => [s.id, s]));
  const childCount = new Map<string, number>();
  for (const s of all) {
    if (s.parentSessionId && byId.has(s.parentSessionId)) childCount.set(s.parentSessionId, (childCount.get(s.parentSessionId) ?? 0) + 1);
  }
  const info = new Map<string, RosterNesting>();
  const lists = nodes.flatMap((node) => (node.tiers ? node.tiers.map((t) => t.sessions) : [node.sessions]));
  for (const list of lists) {
    const ids = new Set(list.map((s) => s.id));
    for (const s of list) {
      const parent = s.parentSessionId ? byId.get(s.parentSessionId) : undefined;
      const nested = parent !== undefined && parent.id !== s.id && ids.has(parent.id);
      info.set(s.id, {
        nested,
        parentName: parent && !nested ? parent.name : null,
        childCount: childCount.get(s.id) ?? 0,
      });
    }
  }
  return info;
}

/** `· 3 sub-sessions` — empty for a session with none. */
export function subSessionsLabel(n: number): string {
  return n <= 0 ? '' : `· ${n} sub-session${n === 1 ? '' : 's'}`;
}
