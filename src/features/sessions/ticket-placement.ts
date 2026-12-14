// jira-tickets FR-25 (JI-6, FRAN-33) — where the sessions of one Jira ticket paint in the
// state-grouped roster. The orchestrator-placement precedent, one rule apart:
//
// Sessions sharing a ticket (its `ticketUid`: two sites may use one id and key) form a group. The OLDEST live one (non-terminal; the oldest of
// all when none is live) is the lead row; the others nest right under it with the same 1px rail
// as an orchestrator's children — ONLY when they sit in the lead's painted list (same state band
// and, when the band is split into group tiers, the same tier; decision 2026-08-20). Anywhere
// else a session renders as its own row with its key. So a ticket one of whose sessions waits on
// you is in NEEDS YOU — as that session's own keyed row, its inline Allow / Deny intact.
//
// Runs on the output of `placeOrchestratorChildren`: a child in its conductor's tree has already
// left these lists, so the two nestings never fight. The lead is judged
// against the UNFILTERED session list, like a live orchestrator is. Returns the same node / list
// objects when nothing moved.

import type { SessionId, SessionMeta } from '../../../contract/common';
import { isTerminalStatus } from '../../../contract/fleet-board';
import { refUid } from '../../lib/ticket-uid';
import type { RosterGroupTier } from './group-tier';
import type { RosterStateNode } from './state-groups';

export interface TicketPlacement {
  /** Session ids painted nested under their ticket's lead row. */
  nested: ReadonlySet<SessionId>;
}

/** ticketUid → its lead session id (oldest live, else oldest). */
export function ticketLeads(allSessions: readonly SessionMeta[]): Map<string, SessionId> {
  const best = new Map<string, SessionMeta>();
  const rank = (s: SessionMeta) => (isTerminalStatus(s.status) ? 1 : 0);
  for (const s of allSessions) {
    if (!s.ticket) continue;
    const uid = refUid(s.ticket);
    const cur = best.get(uid);
    if (!cur || rank(s) < rank(cur) || (rank(s) === rank(cur) && s.startedAt < cur.startedAt)) best.set(uid, s);
  }
  return new Map([...best].map(([ticket, s]) => [ticket, s.id]));
}

function nestList(
  list: SessionMeta[],
  leads: ReadonlyMap<string, SessionId>,
  nested: Set<SessionId>,
): SessionMeta[] {
  const inList = new Set(list.map((s) => s.id));
  const followers = new Map<SessionId, SessionMeta[]>();
  for (const s of list) {
    const lead = s.ticket ? leads.get(refUid(s.ticket)) : undefined;
    if (!lead || lead === s.id || !inList.has(lead) || s.orchestrator) continue;
    const bucket = followers.get(lead);
    if (bucket) bucket.push(s);
    else followers.set(lead, [s]);
  }
  if (followers.size === 0) return list;

  const moved = new Set([...followers.values()].flat().map((s) => s.id));
  const out: SessionMeta[] = [];
  for (const s of list) {
    if (moved.has(s.id)) continue;
    out.push(s);
    const children = followers.get(s.id);
    if (!children) continue;
    const sorted = [...children].sort((a, b) => a.startedAt - b.startedAt);
    for (const c of sorted) nested.add(c.id);
    out.push(...sorted);
  }
  return out.every((s, i) => s === list[i]) ? list : out;
}

/**
 * Reorders each painted list so a ticket's in-list sessions follow its lead (oldest first), and
 * records which nested.
 */
export function placeTicketSessions(
  nodes: readonly RosterStateNode[],
  allSessions: readonly SessionMeta[],
): { nodes: readonly RosterStateNode[]; placement: TicketPlacement } {
  const nested = new Set<SessionId>();
  if (!allSessions.some((s) => s.ticket)) return { nodes, placement: { nested } };
  const leads = ticketLeads(allSessions);

  let changed = false;
  const placed = nodes.map((node): RosterStateNode => {
    let tiers: RosterGroupTier[] | null | undefined = node.tiers;
    let sessions: SessionMeta[];
    if (node.tiers) {
      const nextTiers = node.tiers.map((tier) => {
        const reordered = nestList(tier.sessions, leads, nested);
        return reordered === tier.sessions ? tier : { ...tier, sessions: reordered };
      });
      if (nextTiers.some((t, i) => t !== node.tiers![i])) tiers = nextTiers;
      sessions = tiers === node.tiers ? node.sessions : nextTiers.flatMap((t) => t.sessions);
    } else {
      sessions = nestList(node.sessions, leads, nested);
    }
    if (sessions === node.sessions && tiers === node.tiers) return node;
    changed = true;
    return { ...node, sessions, tiers };
  });
  return { nodes: changed ? placed : nodes, placement: { nested } };
}
