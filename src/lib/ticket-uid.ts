// jira-multi-account FR-13 — which Jira ticket is which. Issue ids and keys are unique within one
// site only, so every map and every comparison of tickets goes through this uid, never through
// `ticket.id` or `ticket.key` alone. The core's twin is `jira::ticket_uid`, tested on the same vectors.

import type { JiraIssueId, JiraSite, TicketIdentity, TicketRef } from '../../contract/common';

/** `<site>/<id>`, or the bare `<id>` when the site is unknown. */
export function ticketUid(site: JiraSite | undefined, id: JiraIssueId): string {
  return site ? `${site}/${id}` : id;
}

/** The uid of a `TicketRef` — or of a list row or a detail, which carry the same two fields. */
export function refUid(t: Pick<TicketRef, 'site' | 'id'>): string {
  return ticketUid(t.site, t.id);
}

export function identityUid(t: TicketIdentity): string {
  return ticketUid(t.site, t.ticketId);
}

export function identityOf(t: Pick<TicketRef, 'site' | 'id'>): TicketIdentity {
  return { site: t.site, ticketId: t.id };
}
