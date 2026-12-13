// contract/ticket-ref.ts — jira-tickets FR-19: the Jira vocabulary SessionMeta carries, split out
// of common.ts (which re-exports it) so the shared-vocabulary file stays under the 1000-line cap,
// the same way error-code.ts was. Feature contracts import these from './common'.

export type JiraIssueId = string; // Jira's numeric issue id, as a string — unique within ONE site
export type JiraKey = string; // e.g. 'ORB-412', 'A_1-7' — unique within ONE site
/** A normalised Jira host: lowercase, no scheme, no slash. 'acme.atlassian.net' */
export type JiraSite = string;
/** jira-tickets FR-19: the session's ticket. Tiny on purpose (decision 2026-08-25). */
export interface TicketRef {
  id: JiraIssueId;
  key: JiraKey; // the key at creation; a later move does not rewrite it (§7 *moved*)
  url: string;
  summary: string;
  type: string; // Jira's issue type name, rendered as neutral text
  /** Absent only on a ref from before jira-multi-account whose `url` has no readable host (FR-14). */
  site?: JiraSite;
}

/**
 * jira-multi-account FR-13: a ticket's identity — site + Jira id, never the connection. As a map
 * key it is the `ticketUid`: `src/lib/ticket-uid.ts`, `jira::ticket_uid` in the core.
 */
export interface TicketIdentity {
  site?: JiraSite; // as TicketRef.site
  ticketId: JiraIssueId;
}
