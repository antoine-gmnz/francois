// orchestrator FR-20 — where an orchestrator's children paint in the state-grouped roster.
//
// A child stays in ITS OWN state band (decision 2026-08-20). It nests under its orchestrator's
// row — indented, with a 1px rail — only when both are in the same painted list, i.e. the same
// band AND, when the band is split into group tiers, the same tier: an orchestrator has no
// projectId, so it always sits in the ungrouped tier while its children may sit in a group's.
// Anywhere else the child paints in place with a second line `via <orchestrator> · step <n>`.
// The band is read from node membership, never recomputed from status, so a row moved by
// another rule (cohorte's forceAttention, FR-21's pending plan) is judged where it is painted.
//
// "Live orchestrator" is judged against the UNFILTERED session list: an orchestrator filtered
// out of view still names itself on its children; one that was removed leaves them as ordinary
// top-level rows (FR-25).
//
// Queued fleet steps are not sessions: they come back as placeholders keyed by the row they
// follow — the orchestrator's LAST nested child, or the orchestrator itself when none nests — so
// they never sit between it and its children. No cursor stop, no band count.
//
// `step n` and the nesting order use the fleet's one numbering rule (src/lib/fleet-steps), the
// same the Fleet pane's cards are numbered by.

import type { SessionId, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { fleetStepNumberOf, fleetStepNumbers } from '../../lib/fleet-steps';
import type { RosterGroupTier } from './group-tier';
import type { RosterStateNode } from './state-groups';

export interface QueuedPlaceholder {
  /** The FleetStep key — stable React key. */
  key: string;
  name: string;
  projectName: string;
  /** Names of the steps it waits on (`afterKeys`), for *Waits on …*. */
  waitsOn: string[];
}

export interface RosterPlacement {
  /** Child ids painted nested right under their orchestrator's row. */
  nested: ReadonlySet<SessionId>;
  /** Child id → its `via <name> · step n` line, for a child painted away from its orchestrator. */
  via: ReadonlyMap<SessionId, string>;
  /** Row id → the queued steps painted right after it: its orchestrator's last nested child, or the orchestrator. */
  queued: ReadonlyMap<SessionId, QueuedPlaceholder[]>;
}

type Fleets = Readonly<Record<SessionId, FleetState | undefined>>;

export function viaLine(orchestratorName: string, step?: number): string {
  return step === undefined ? `via ${orchestratorName}` : `via ${orchestratorName} · step ${step}`;
}

function queuedOf(fleet: FleetState | undefined): QueuedPlaceholder[] {
  if (!fleet) return [];
  const nameByKey = new Map(fleet.steps.map((s) => [s.key, s.step.name]));
  return fleet.steps
    .filter((s) => s.state === 'queued')
    .map((s) => ({
      key: s.key,
      name: s.step.name,
      projectName: s.step.projectName,
      waitsOn: s.afterKeys.map((k) => nameByKey.get(k)).filter((n): n is string => n !== undefined),
    }));
}

/**
 * Reorders one painted list so each orchestrator's in-list children follow it (plan order,
 * unknown steps last, otherwise incoming order), recording what nested. Returns the SAME array
 * when nothing moved.
 */
function nestList(
  list: SessionMeta[],
  orchestrators: ReadonlyMap<SessionId, SessionMeta>,
  fleets: Fleets,
  nested: Set<SessionId>,
  lastNested: Map<SessionId, SessionId>,
): SessionMeta[] {
  const inList = new Set(list.map((s) => s.id));
  const childrenOf = new Map<SessionId, SessionMeta[]>();
  for (const s of list) {
    if (!s.parentId || s.orchestrator || !orchestrators.has(s.parentId) || !inList.has(s.parentId)) continue;
    const bucket = childrenOf.get(s.parentId);
    if (bucket) bucket.push(s);
    else childrenOf.set(s.parentId, [s]);
  }
  if (childrenOf.size === 0) return list;

  const out: SessionMeta[] = [];
  for (const s of list) {
    if (s.parentId && childrenOf.get(s.parentId)?.includes(s)) continue;
    out.push(s);
    const children = childrenOf.get(s.id);
    if (!children) continue;
    const fleet = fleets[s.id];
    const numbers = fleetStepNumbers(fleet);
    const keyOf = new Map(fleet?.steps.map((st) => [st.sessionId, st.key]) ?? []);
    const order = (c: SessionMeta) => numbers.get(keyOf.get(c.id) ?? '') ?? Number.MAX_SAFE_INTEGER;
    const sorted = [...children].sort((a, b) => order(a) - order(b));
    for (const c of sorted) nested.add(c.id);
    lastNested.set(s.id, sorted[sorted.length - 1]!.id);
    out.push(...sorted);
  }
  return out;
}

export function placeOrchestratorChildren(
  nodes: readonly RosterStateNode[],
  allSessions: readonly SessionMeta[],
  fleets: Fleets,
): { nodes: readonly RosterStateNode[]; placement: RosterPlacement } {
  const orchestrators = new Map<SessionId, SessionMeta>();
  for (const s of allSessions) if (s.orchestrator) orchestrators.set(s.id, s);

  const nested = new Set<SessionId>();
  const via = new Map<SessionId, string>();
  const queued = new Map<SessionId, QueuedPlaceholder[]>();
  const lastNested = new Map<SessionId, SessionId>();
  if (orchestrators.size === 0) return { nodes, placement: { nested, via, queued } };

  let changed = false;
  const placed = nodes.map((node): RosterStateNode => {
    let tiers: RosterGroupTier[] | null | undefined = node.tiers;
    let sessions: SessionMeta[];
    if (node.tiers) {
      const nextTiers = node.tiers.map((tier) => {
        const reordered = nestList(tier.sessions, orchestrators, fleets, nested, lastNested);
        return reordered === tier.sessions ? tier : { ...tier, sessions: reordered };
      });
      if (nextTiers.some((t, i) => t !== node.tiers![i])) tiers = nextTiers;
      // Keep the band's flat list in the painted (tier) order too.
      sessions = tiers === node.tiers ? node.sessions : nextTiers.flatMap((t) => t.sessions);
    } else {
      sessions = nestList(node.sessions, orchestrators, fleets, nested, lastNested);
    }
    if (sessions === node.sessions && tiers === node.tiers) return node;
    changed = true;
    return { ...node, sessions, tiers };
  });

  for (const node of placed) {
    for (const s of node.sessions) {
      if (s.orchestrator) {
        const q = queuedOf(fleets[s.id]);
        if (q.length > 0) queued.set(lastNested.get(s.id) ?? s.id, q);
        continue;
      }
      if (!s.parentId || nested.has(s.id)) continue;
      const parent = orchestrators.get(s.parentId);
      if (parent) via.set(s.id, viaLine(parent.name, fleetStepNumberOf(fleets[parent.id], s.id)));
    }
  }

  return { nodes: changed ? placed : nodes, placement: { nested, via, queued } };
}
