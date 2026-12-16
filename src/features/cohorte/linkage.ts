// cohorte-native-v4 FR-21/FR-35 — which session belongs to which feature, and
// what a roster row says about it. Pure; the roster/panel read the store and
// hand the facts in.

import type { CohorteDetection, CohorteFeatureState, CohorteWaitingCode } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import { findCohorteTicket } from '../../lib/cohorte-jira-link';
import type { TicketLink } from '../../lib/cohorte-jira-root';
import { pathKey } from '../../lib/path';
import type { CohorteRootState } from '../../lib/cohorteStore';
import { hostActive, hostRosterLine } from './host-line';
import { askLine } from './waiting-card';
import { linksSession } from './ticket-link';

/** Blocked on the person: a failure or a dead driver counts (it needs a decision); `elsewhere` does not (someone else holds it). */
export function isWaitingOnYou(code: CohorteWaitingCode): boolean {
  return code === 'lead' || code === 'checkpoint' || code === 'question' || code === 'person' || code === 'error' || code === 'lost';
}

/** The detected Cohorte root for a session, from the detection of its cwd (a worktree resolves to the main checkout). */
export function sessionRoot(session: Pick<SessionMeta, 'cwd'>, detections: Readonly<Record<string, CohorteDetection>>): string | null {
  const d = detections[session.cwd];
  return d?.state === 'detected' && d.root ? d.root : null;
}

/** FR-21: linked when the session's cwd is the feature's worktree or its branch equals the feature's branch. */
/**
 * `ticketLink` (jira-cohorte-bridge FR-1/FR-9b): also link a Jira-ticket session through its key —
 * only while the bridge is on and the root's keys are of the ticket's site (`linksSession`); else
 * linkage is cohorte-native-v4's alone.
 */
export function linkedFeature(session: SessionMeta, root: CohorteRootState | undefined, ticketLink = false): CohorteFeatureState | null {
  if (!root) return null;
  const features = Object.values(root.features);
  const cwd = pathKey(session.cwd);
  const wt = session.worktree?.path ? pathKey(session.worktree.path) : null;
  const branch = session.worktree?.branch ?? null;
  return (
    features.find((f) => f.feature.worktree !== null && (pathKey(f.feature.worktree) === cwd || pathKey(f.feature.worktree) === wt)) ??
    features.find((f) => branch !== null && f.feature.branch !== null && f.feature.branch === branch) ??
    (ticketLink ? ticketFeature(session, root) : null)
  );
}

/**
 * jira-cohorte-bridge FR-9b: a session that works a Jira ticket (a host, or a plain session on
 * that ticket) is linked to the feature of the cohorte ticket carrying its key (FR-3's prefix +
 * title rule) — cohorte drives it in its own worktree, so no cwd/branch match exists.
 */
export function ticketFeature(session: Pick<SessionMeta, 'ticket'>, root: CohorteRootState): CohorteFeatureState | null {
  if (!session.ticket) return null;
  const found = findCohorteTicket(session.ticket.key, root.tickets);
  if (!found) return null;
  const id = found.ticket.id;
  return root.features[id] ?? Object.values(root.features).find((f) => f.feature.ticketId === id) ?? null;
}

export interface CohorteRosterAsk {
  root: string;
  ticket: string;
  line: string;
}

export interface CohorteRosterModel {
  /** sessionId → the ask of the waiting feature it is linked to */
  bySession: Map<string, CohorteRosterAsk>;
  /** waiting features with no linked session: a project-level row each */
  orphans: Array<CohorteRosterAsk & { feature: CohorteFeatureState }>;
  /** jira-cohorte-bridge FR-9c: sessions whose linked feature is being driven (not waiting on you) — RUNNING. */
  driving: Set<string>;
  /** jira-cohorte-bridge FR-9c (JI-11): a host's second line, `cohorte · <stage> · <drive state>`. */
  hostLines: Map<string, string>;
}

export function rosterModel(
  sessions: readonly SessionMeta[],
  detections: Readonly<Record<string, CohorteDetection>>,
  roots: Readonly<Record<string, CohorteRootState>>,
  /** jira-cohorte-bridge FR-1: while the bridge is on, which Jira-ticket sessions link through their key. */
  ticketLink: TicketLink | null = null,
): CohorteRosterModel {
  const bySession = new Map<string, CohorteRosterAsk>();
  const driving = new Set<string>();
  const hostLines = new Map<string, string>();
  const claimed = new Set<string>();
  for (const s of sessions) {
    const root = sessionRoot(s, detections);
    if (!root) continue;
    const byTicket = linksSession(ticketLink, root, s);
    const f = linkedFeature(s, roots[root], byTicket);
    if (!f) continue;
    // FR-9c is about hosts: only a session linked through its Jira ticket follows the feature.
    const viaTicket = byTicket && roots[root] ? ticketFeature(s, roots[root]) === f : false;
    if (viaTicket && hostActive(f.feature)) hostLines.set(s.id, hostRosterLine(f));
    if (!isWaitingOnYou(f.waiting.code)) {
      if (viaTicket && f.drive?.running) driving.add(s.id);
      continue;
    }
    bySession.set(s.id, { root, ticket: f.feature.ticketId, line: askLine(f) });
    claimed.add(`${root}\u0000${f.feature.ticketId}`);
  }
  const orphans: CohorteRosterModel['orphans'] = [];
  for (const [root, state] of Object.entries(roots)) {
    for (const f of Object.values(state.features)) {
      if (!isWaitingOnYou(f.waiting.code) || claimed.has(`${root}\u0000${f.feature.ticketId}`)) continue;
      orphans.push({ root, ticket: f.feature.ticketId, line: askLine(f), feature: f });
    }
  }
  return { bySession, orphans, driving, hostLines };
}
