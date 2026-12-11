// cohorte-native-v4 FR-35 — the roster's view of Cohorte: sessions linked to a
// waiting feature move under WAITING ON YOU with the ask; waiting features with
// no linked session become project-level rows in the same group.

import { useMemo } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useJiraStore } from '../../lib/jiraStore';
import { pathKey } from '../../lib/path';
import { cp4Asks } from './cp4-jira-card';
import { rosterModel, type CohorteRosterModel } from './linkage';

export function useCohorteRoster(sessions: readonly SessionMeta[], activeProjectRoot: string | null): CohorteRosterModel {
  const detections = useCohorteStore((s) => s.detections);
  const roots = useCohorteStore((s) => s.roots);
  // jira-cohorte-bridge FR-1: hosts link through their Jira key only while the bridge is on.
  const ticketLink = useJiraStore((s) => (s.settings?.enabled ?? false) && (s.cohorte?.enabled ?? false));
  const cp4 = useJiraStore((s) => s.cp4);
  return useMemo(() => {
    const base = rosterModel(sessions, detections, roots, ticketLink);
    // jira-cohorte-bridge FR-20b: a CP4 proposal from Jira puts its ticket's row in NEEDS YOU
    // with *CP4 · Léa accepted in Jira — confirm*, over the feature's own ask.
    const asks = cp4Asks(sessions, cp4, ticketLink);
    const model = asks.size === 0 ? base : { ...base, bySession: new Map([...base.bySession, ...asks]) };
    if (activeProjectRoot === null) return model;
    // A scoped roster lists only that project's features. A project's Cohorte root is its
    // folder or the main checkout above it, so compare by containment either way.
    const scope = pathKey(activeProjectRoot);
    const inScope = (root: string) => {
      const r = pathKey(root);
      return r === scope || r.startsWith(`${scope}/`) || scope.startsWith(`${r}/`);
    };
    return { ...model, orphans: model.orphans.filter((o) => inScope(o.root)) };
  }, [sessions, detections, roots, activeProjectRoot, ticketLink, cp4]);
}
