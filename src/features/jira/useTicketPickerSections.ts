// jira-multi-account FR-41, FR-42, FR-45 — loads New task's ticket list: one `jira_list` per account
// of the active project, all at once, each answer shown as it comes. A slow or a dead account delays
// nobody. The rules are in ticket-picker-sections.ts.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { JiraListInput } from '../../../contract/jira-tickets';
import type { ProjectId } from '../../../contract/projects';
import { jiraList } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { loadJiraProjects, useJiraStore } from '../../lib/jiraStore';
import { answered, arrivedCount, asked, sectionsInScope, type SectionDef, type SectionStates } from './ticket-picker-sections';

export interface TicketPickerSectionsFeed {
  defs: SectionDef[];
  states: SectionStates;
  /** Every section again, past the 30 s cache. */
  refresh: () => void;
  /** One section alone. */
  retry: (def: SectionDef) => void;
}

export function useTicketPickerSections(scopeId: ProjectId | null): TicketPickerSectionsFeed {
  const settings = useJiraStore((s) => s.settings);
  const connections = useJiraStore((s) => s.connections);
  const mounted = useMounted();
  const defs = useMemo(() => (settings ? sectionsInScope(settings, connections, scopeId) : []), [settings, connections, scopeId]);
  const [states, setStates] = useState<SectionStates>({});
  const turn = useRef(0);

  const ask = (of: readonly SectionDef[], input: JiraListInput) => {
    const me = ++turn.current;
    setStates((s) => asked(s, of, me));
    void jiraList({ ...input, ...(scopeId && { projectId: scopeId }) })
      .catch((e: unknown) => ({ ok: false as const, error: { code: 'INTERNAL' as const, message: e instanceof Error ? e.message : String(e) } }))
      .then((answer) => mounted.current && setStates((s) => answered(s, of, me, answer)));
  };
  const load = (of: readonly SectionDef[], refresh: boolean) => {
    for (const connectionId of new Set(of.map((d) => d.connectionId))) {
      ask(
        of.filter((d) => d.connectionId === connectionId),
        { connectionId, ...(refresh && { refresh: true }) },
      );
    }
  };

  // When the dialog opens, and when the active project brings sections that were never asked for.
  const ids = defs.map((d) => d.id).join(',');
  useEffect(() => {
    const unknown = new Set(defs.filter((d) => !states[d.id]).map((d) => d.connectionId));
    load(
      defs.filter((d) => unknown.has(d.connectionId)),
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ids` is what it reads
  }, [ids]);

  // The heads give each project its name, read once per account.
  const named = defs.length > 1 ? [...new Set(defs.map((d) => d.connectionId))].filter((id) => connections?.find((c) => c.id === id)?.state === 'connected').join(',') : '';
  useEffect(() => {
    for (const id of named.split(',')) if (id && !useJiraStore.getState().jiraProjects[id]) void loadJiraProjects(id);
  }, [named]);

  const count = arrivedCount(defs, states);
  useEffect(() => {
    if (count !== null) useJiraStore.getState().setLastListCount(scopeId, count);
  }, [count, scopeId]);

  return {
    defs,
    states,
    refresh: () => load(defs, true),
    retry: (def) => ask([def], { connectionId: def.connectionId, jiraProjectKey: def.jiraProjectKey, refresh: true }),
  };
}
