// jira-cohorte-bridge FR-1 + jira-multi-account FR-49 — whether a session's Jira ticket may be
// linked to a cohorte root's tickets, from the stores. Null while Jira or the bridge is off:
// linkage is then cohorte-native-v4's alone.

import { useMemo } from 'react';
import { ticketLinkIn, type TicketLink } from '../../lib/cohorte-jira-root';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useJiraStore, type JiraStoreState } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';

const bridgeMappings = (s: JiraStoreState) => (s.settings?.enabled && s.cohorte?.enabled ? s.settings.mappings : null);

export function useTicketLink(): TicketLink | null {
  const mappings = useJiraStore(bridgeMappings);
  const connections = useJiraStore((s) => s.connections);
  const projects = useStore((s) => s.projects);
  const detections = useCohorteStore((s) => s.detections);
  return useMemo(() => mappings && ticketLinkIn({ mappings, connections, projects, detections }), [mappings, connections, projects, detections]);
}

/** [`useTicketLink`] as of now, outside a component. */
export function ticketLinkNow(): TicketLink | null {
  const jira = useJiraStore.getState();
  const mappings = bridgeMappings(jira);
  const { projects } = useStore.getState();
  const { detections } = useCohorteStore.getState();
  return mappings && ticketLinkIn({ mappings, connections: jira.connections, projects, detections });
}
