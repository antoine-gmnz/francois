// jira-cohorte-bridge FR-20c (JI-11) — the CP4 proposal from Jira held for one cohorte feature,
// while Jira and the bridge are on. The surfaces that mount a WaitingCard only for a feature
// waiting on the person also mount it for a held proposal: cohorte 4.2's `waiting` at
// `acceptance` is not pinned by a fixture, and a NEEDS YOU row must never lead to no card.

import type { Cp4Proposal } from '../../../contract/jira-cohorte-bridge';
import { useJiraStore } from '../../lib/jiraStore';
import { proposalFor } from './cp4-jira-card';

export function useHeldCp4(root: string | null, cohorteId: string | null): Cp4Proposal | null {
  return useJiraStore((s) =>
    root && cohorteId && (s.settings?.enabled ?? false) && (s.cohorte?.enabled ?? false) ? proposalFor(s.cp4, root, cohorteId) : null,
  );
}
