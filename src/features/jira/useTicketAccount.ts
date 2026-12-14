// jira-multi-account FR-48 — the account of the ticket a surface shows, from the store. The
// accounts are read the first time a surface needs them: the Ticket tab and Hand back can be the
// first Jira surface of the run.

import { useEffect, useMemo } from 'react';
import type { TicketRef } from '../../../contract/common';
import { hydrateJira, useJiraStore } from '../../lib/jiraStore';
import { ticketAccount, type TicketAccount } from './ticket-account';

/** `key`: where the ticket lives now — its own key unless it moved. */
export function useTicketAccount(ticket: Pick<TicketRef, 'site' | 'key'> | undefined, key = ticket?.key ?? ''): TicketAccount {
  const settings = useJiraStore((s) => s.settings);
  const connections = useJiraStore((s) => s.connections);
  const site = ticket?.site;
  const unknown = !!ticket && settings?.enabled === true && connections === null;
  useEffect(() => {
    if (unknown) void hydrateJira();
  }, [unknown]);
  return useMemo(() => ticketAccount(settings, connections, { site, key }), [settings, connections, site, key]);
}
