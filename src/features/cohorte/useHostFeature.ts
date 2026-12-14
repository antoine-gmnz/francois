// jira-cohorte-bridge FR-9c (JI-11) — the cohorte feature a HOST session follows: a session
// working a Jira ticket, linked to its cohorte ticket through the key (FR-3) while Jira and the
// bridge are on, and only while cohorte still drives it (not done / abandoned). Worktree/branch-
// linked sessions are cohorte-native-v4's and are not hosts.

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import { useCohorteStore } from '../../lib/cohorteStore';
import { hostActive } from './host-line';
import { sessionRoot, ticketFeature } from './linkage';
import { linksSession } from './ticket-link';
import { useTicketLink } from './useTicketLink';

export function useHostFeature(session: Pick<SessionMeta, 'cwd' | 'ticket'> | null): { root: string; state: CohorteFeatureState } | null {
  const link = useTicketLink();
  const root = useCohorteStore((s) => {
    const r = session ? sessionRoot(session, s.detections) : null;
    return session && linksSession(link, r, session) ? r : null;
  });
  const state = useCohorteStore((s) => (session && root && s.roots[root] ? ticketFeature(session, s.roots[root]) : null));
  return root && state && hostActive(state.feature) ? { root, state } : null;
}
