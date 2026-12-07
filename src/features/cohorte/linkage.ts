// cohorte-native-v4 FR-21/FR-35 — which session belongs to which feature, and
// what a roster row says about it. Pure; the roster/panel read the store and
// hand the facts in.

import type { CohorteDetection, CohorteFeatureState, CohorteWaitingCode } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import { pathKey } from '../../lib/path';
import type { CohorteRootState } from '../../lib/cohorteStore';
import { askLine } from './waiting-card';

/** Blocked on the person: a failure counts (it needs a decision); `elsewhere` does not (someone else holds it). */
export function isWaitingOnYou(code: CohorteWaitingCode): boolean {
  return code === 'lead' || code === 'checkpoint' || code === 'question' || code === 'person' || code === 'error';
}

/** The detected Cohorte root for a session, from the detection of its cwd (a worktree resolves to the main checkout). */
export function sessionRoot(session: Pick<SessionMeta, 'cwd'>, detections: Readonly<Record<string, CohorteDetection>>): string | null {
  const d = detections[session.cwd];
  return d?.state === 'detected' && d.root ? d.root : null;
}

/** FR-21: linked when the session's cwd is the feature's worktree or its branch equals the feature's branch. */
export function linkedFeature(session: SessionMeta, root: CohorteRootState | undefined): CohorteFeatureState | null {
  if (!root) return null;
  const features = Object.values(root.features);
  const cwd = pathKey(session.cwd);
  const wt = session.worktree?.path ? pathKey(session.worktree.path) : null;
  const branch = session.worktree?.branch ?? null;
  return (
    features.find((f) => f.feature.worktree !== null && (pathKey(f.feature.worktree) === cwd || pathKey(f.feature.worktree) === wt)) ??
    features.find((f) => branch !== null && f.feature.branch !== null && f.feature.branch === branch) ??
    null
  );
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
}

export function rosterModel(
  sessions: readonly SessionMeta[],
  detections: Readonly<Record<string, CohorteDetection>>,
  roots: Readonly<Record<string, CohorteRootState>>,
): CohorteRosterModel {
  const bySession = new Map<string, CohorteRosterAsk>();
  const claimed = new Set<string>();
  for (const s of sessions) {
    const root = sessionRoot(s, detections);
    if (!root) continue;
    const f = linkedFeature(s, roots[root]);
    if (!f || !isWaitingOnYou(f.waiting.code)) continue;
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
  return { bySession, orphans };
}
