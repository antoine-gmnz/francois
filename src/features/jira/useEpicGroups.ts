// jira-epic-cohorte FR-1a, FR-34 — loads the Epics tab: one `jira_epics` per account with a mapping in
// scope, all at once, each answer shown as it comes, so a slow or dead account delays nobody. The rules
// are in epic-picker.ts. Asked only while the tab can show (`enabled`).

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectId } from '../../../contract/projects';
import { jiraEpics } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { useJiraStore } from '../../lib/jiraStore';
import { groupsAnswered, groupsAsked, type EpicAccount, type GroupStates } from './epic-picker';
import { sectionsInScope } from './ticket-picker-sections';

export interface EpicGroupsFeed {
  /** The accounts asked, in the order Settings names them. */
  accounts: EpicAccount[];
  states: GroupStates;
  /** Every account again, past the 30 s cache. */
  refresh: () => void;
  /** One account alone. */
  retry: (connectionId: string) => void;
}

export function useEpicGroups(scopeId: ProjectId | null, enabled: boolean): EpicGroupsFeed {
  const settings = useJiraStore((s) => s.settings);
  const connections = useJiraStore((s) => s.connections);
  const mounted = useMounted();
  const accounts = useMemo(() => {
    const out: EpicAccount[] = [];
    for (const d of settings ? sectionsInScope(settings, connections, scopeId) : []) {
      if (!out.some((a) => a.id === d.connectionId)) out.push({ id: d.connectionId, label: d.account, site: d.site });
    }
    return out;
  }, [settings, connections, scopeId]);
  const [states, setStates] = useState<GroupStates>({});
  const turn = useRef(0);

  const ask = (connectionId: string, refresh: boolean) => {
    const me = ++turn.current;
    setStates((s) => groupsAsked(s, [connectionId], me));
    void jiraEpics({ connectionId, ...(scopeId && { projectId: scopeId }), ...(refresh && { refresh: true }) })
      .catch((e: unknown) => ({ ok: false as const, error: { code: 'INTERNAL' as const, message: e instanceof Error ? e.message : String(e) } }))
      .then((answer) => mounted.current && setStates((s) => groupsAnswered(s, [connectionId], me, answer)));
  };

  // When the tab first can show, and when the project switcher changes what is in scope.
  const ids = `${scopeId ?? ''}|${accounts.map((a) => a.id).join(',')}`;
  useEffect(() => {
    if (!enabled) return;
    for (const a of accounts) ask(a.id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ids` and `enabled` are what it reads
  }, [ids, enabled]);

  return {
    accounts,
    states,
    refresh: () => accounts.forEach((a) => ask(a.id, true)),
    retry: (connectionId) => ask(connectionId, true),
  };
}
