// orchestrator FR-20 as amended by FRAN-70 — where an orchestrator's children paint in the
// state-grouped roster (Figma S3, 417:44026).
//
// An orchestrator is a card and its fleet is a TREE under it: one line per step, in plan order. Its
// children leave their own state bands for that tree, with one exception — a child in NEEDS YOU
// keeps its full card there, marked `via <orchestrator> · step <n>`, because what waits on you is
// never reduced to a line. The band is read from node membership, never recomputed from status, so
// a row moved by another rule (cohorte's forceAttention) is judged where it is painted.
//
// The tree follows the orchestrator's row, so it only takes children whose orchestrator is itself
// painted outside ARCHIVED: one filtered out of view, or finished and folded away, would hide
// running sessions with it. Those children paint in their own band with the `via` line.
//
// Runs on the flat bands, BEFORE the group tiers: an orchestrator has no project, so it sits in the
// ungrouped tier whatever its children's projects are.
//
// "Live orchestrator" is judged against the UNFILTERED session list; one that was removed leaves its
// children as ordinary rows (FR-25).

import type { SessionId, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { fleetCards, stepDeadDeps, type FleetAsk } from '../../lib/fleet-cards';
import { fleetStepNumberOf } from '../../lib/fleet-steps';
import type { RosterStateNode } from './state-groups';

export type TreeLineKind = 'done' | 'needsYou' | 'active' | 'queued' | 'blocked' | 'failed';

/** One step of the fleet, as the tree and the step strip both read it. */
export interface TreeLine {
  /** Cursor / React id — a prefix no session id can carry, since a waiting child is painted twice. */
  id: string;
  name: string;
  /** The step's painted number; null for a child the fleet does not (yet) know. */
  number: number | null;
  kind: TreeLineKind;
  ask: FleetAsk | null;
  child: SessionMeta | null;
  /** Painted numbers of the steps a queued one waits on. */
  after: number[];
}

export interface RosterPlacement {
  /** Child id → its `via <name> · step n` line, for a child painted outside its orchestrator's tree. */
  via: ReadonlyMap<SessionId, string>;
  /** Orchestrator id → its tree. An entry (possibly empty) exists for every painted orchestrator. */
  trees: ReadonlyMap<SessionId, readonly TreeLine[]>;
}

export type Fleets = Readonly<Record<SessionId, FleetState | undefined>>;

export function viaLine(orchestratorName: string, step?: number): string {
  return step === undefined ? `via ${orchestratorName}` : `via ${orchestratorName} · step ${step}`;
}

export function treeLineId(orchestratorId: SessionId, key: string): string {
  return `step:${orchestratorId}:${key}`;
}

const isLive = (s: SessionMeta | null) => s?.status === 'running' || s?.status === 'starting';

function sessionKind(s: SessionMeta): { kind: TreeLineKind; ask: FleetAsk | null } {
  if (s.status === 'awaiting_approval') return { kind: 'needsYou', ask: 'approval' };
  if (s.status === 'awaiting_input') return { kind: 'needsYou', ask: 'question' };
  if (s.status === 'error') return { kind: 'failed', ask: null };
  return { kind: isLive(s) ? 'active' : 'done', ask: null };
}

/**
 * The fleet's steps in plan order, then any child it does not name (its fleet is still loading). A
 * child talked to again after its step settled reads as live — the line says what the session does.
 */
export function orchestratorTree(
  orchestratorId: SessionId,
  fleet: FleetState | undefined,
  allSessions: readonly SessionMeta[],
): TreeLine[] {
  const cards = fleetCards(fleet, allSessions);
  const numberOf = new Map(cards.map((c) => [c.key, c.number]));
  const named = new Set<SessionId>();
  const lines = cards.map((c): TreeLine => {
    if (c.step.sessionId) named.add(c.step.sessionId);
    const kind: TreeLineKind =
      c.kind === 'queued' && fleet && stepDeadDeps(c.step, fleet).length > 0
        ? 'blocked'
        : c.kind === 'done' && isLive(c.child)
          ? 'active'
          : c.child?.status === 'error'
            ? 'failed'
            : c.kind;
    return {
      id: treeLineId(orchestratorId, c.key),
      name: c.child?.name ?? c.step.step.name,
      number: c.number,
      kind,
      ask: c.ask,
      child: c.child,
      after: c.step.afterKeys.map((k) => numberOf.get(k)).filter((n): n is number => n !== undefined),
    };
  });
  for (const s of allSessions) {
    if (s.parentId !== orchestratorId || s.orchestrator || named.has(s.id)) continue;
    lines.push({ id: treeLineId(orchestratorId, s.id), name: s.name, number: null, ...sessionKind(s), child: s, after: [] });
  }
  return lines;
}

/** The strip's `1 / 5`: numbered steps only. */
export function stepProgress(lines: readonly TreeLine[]): { steps: TreeLine[]; done: number } {
  const steps = lines.filter((l) => l.number !== null);
  return { steps, done: steps.filter((l) => l.kind === 'done').length };
}

export function placeOrchestratorChildren(
  nodes: readonly RosterStateNode[],
  allSessions: readonly SessionMeta[],
  fleets: Fleets,
): { nodes: readonly RosterStateNode[]; placement: RosterPlacement } {
  const orchestrators = new Map<SessionId, SessionMeta>();
  for (const s of allSessions) if (s.orchestrator) orchestrators.set(s.id, s);

  const via = new Map<SessionId, string>();
  const trees = new Map<SessionId, TreeLine[]>();
  if (orchestrators.size === 0) return { nodes, placement: { via, trees } };

  for (const node of nodes) {
    if (node.state === 'archived') continue;
    for (const s of node.sessions) if (s.orchestrator) trees.set(s.id, orchestratorTree(s.id, fleets[s.id], allSessions));
  }

  let changed = false;
  const placed: RosterStateNode[] = [];
  for (const node of nodes) {
    const sessions = node.sessions.filter((s) => {
      if (s.orchestrator || !s.parentId) return true;
      if (node.state !== 'attention' && trees.has(s.parentId)) return false;
      const parent = orchestrators.get(s.parentId);
      if (parent) via.set(s.id, viaLine(parent.name, fleetStepNumberOf(fleets[parent.id], s.id)));
      return true;
    });
    if (sessions.length === node.sessions.length) placed.push(node);
    else {
      changed = true;
      if (sessions.length > 0) placed.push({ ...node, sessions });
    }
  }
  return { nodes: changed ? placed : nodes, placement: { via, trees } };
}
