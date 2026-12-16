// cohorte-native-v4 FR-35 — the roster's view of Cohorte: sessions linked to a
// waiting feature move under WAITING ON YOU with the ask; waiting features with
// no linked session become project-level rows in the same group.

import { useMemo } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { useCohorteStore } from '../../lib/cohorteStore';
import { pathKey } from '../../lib/path';
import { rosterModel, type CohorteRosterModel } from './linkage';
import { useTicketLink } from './useTicketLink';

export function useCohorteRoster(sessions: readonly SessionMeta[], activeProjectRoot: string | null): CohorteRosterModel {
  const detections = useCohorteStore((s) => s.detections);
  const roots = useCohorteStore((s) => s.roots);
  // jira-cohorte-bridge FR-1: hosts link through their Jira key only while the bridge is on.
  const ticketLink = useTicketLink();
  return useMemo(() => {
    const model = rosterModel(sessions, detections, roots, ticketLink);
    if (activeProjectRoot === null) return model;
    // A scoped roster lists only that project's features. A project's Cohorte root is its
    // folder or the main checkout above it, so compare by containment either way.
    const scope = pathKey(activeProjectRoot);
    const inScope = (root: string) => {
      const r = pathKey(root);
      return r === scope || r.startsWith(`${scope}/`) || scope.startsWith(`${r}/`);
    };
    return { ...model, orphans: model.orphans.filter((o) => inScope(o.root)) };
  }, [sessions, detections, roots, activeProjectRoot, ticketLink]);
}
