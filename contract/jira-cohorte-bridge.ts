// contract/jira-cohorte-bridge.ts — canonical payload shapes for Jira × cohorte (frontend <-> core).
// Authored from specs/jira-cohorte-bridge.md §5 (frozen 2026-12-10); implementers import read-only.
// Same domain `jira`; `Result<T>` (from ./common) wraps every invoke(). The two error codes below
// are also members of `ErrorCode` in contract/error-code.ts, which the core is compile-checked against.
//
// Layering (FRAN-26 stack): JI-9 (FRAN-36) ships the link, `jira_cohorte_settings` (read only —
// defaults until JI-12 adds the save), `jira_cohorte_draft` and `jira_cohorte_host`. The mirror
// (JI-10), the CP4 watch (JI-11) and Settings › With cohorte (JI-12) add `jira_links`,
// `jira_cp4_proposals`, `jira_save_cohorte_settings` and the `link.update` / `mirror` /
// `cp4.proposal` events on `francois://jira/event`.
import type { JiraIssueId, JiraKey, JiraSite, TicketRef } from './common';
import type { CohorteAction, CohorteTicketStatus } from './cohorte-native-v4';
import type { JiraConnectionId } from './jira-tickets';

export type StageGroup = 'intake' | 'backlog' | 'working' | 'review' | 'acceptance' | 'done' | 'rejected';

export interface StageMapping {
  group: StageGroup;
  status: string | null; // null = not mirrored; default per FR-12
  post?: boolean; // groups with an "also posts": working(false) review acceptance rejected(true)
}

/** jira-multi-account FR-52: the stage table of one Jira account. */
export interface JiraCohorteTable {
  connectionId: JiraConnectionId;
  stages: StageMapping[]; // exactly one per group
  /**
   * The table has been saved at least once. Until then Settings preselects it from the workflow's
   * own names (FR-12); after, never again — so a table set to "not mirrored" everywhere on purpose
   * stays that way. The core only ever turns it on.
   */
  tableSaved: boolean;
}

export interface JiraCohorteSettings {
  enabled: boolean; // FR-22, default true — the bridge switch, for every account
  tables: JiraCohorteTable[]; // at most one per connection; none = nothing mirrored
  todoCountsAsValidated: boolean; // default true
  offerCohorteFirst: boolean; // default true
  cp4FromJira: boolean; // default true
}

export interface JiraCohorteLink {
  site: JiraSite; // with ticketId, the ticket's identity
  ticketId: JiraIssueId;
  key: JiraKey;
  root: string; // cohorte root
  cohorteId: string;
  via: 'prefix' | 'ref'; // FR-3/FR-4 or FR-5
  status: CohorteTicketStatus;
  group: StageGroup;
  others: string[]; // also filed as … (FR-3)
}

export interface Cp4Proposal {
  site: JiraSite; // with ticketId, the ticket's identity
  ticketId: JiraIssueId;
  key: JiraKey;
  cohorteId: string;
  root: string;
  verdict: 'ok' | 'not-quite';
  movedTo: string; // Jira status name
  by: { accountId: string; displayName: string };
  at: number;
  comment?: { body: string; at: number };
}

/**
 * Additive (JI-11, FRAN-38): FR-20's "a change by anyone else ⇒ no proposal; the tab notes
 * *moved to Done by X — not the requester*". Carried beside a `null` proposal on `cp4.proposal`.
 */
export interface Cp4OtherMove {
  movedTo: string; // Jira status name
  by: { accountId: string; displayName: string };
  at: number;
}

/** `jira_cp4_proposals` row: the watch's current reading of one linked ticket in `acceptance`. */
export interface Cp4State {
  site: JiraSite; // with ticketId, the ticket's identity
  ticketId: JiraIssueId;
  key: JiraKey;
  proposal: Cp4Proposal | null;
  otherMove?: Cp4OtherMove;
}

// ---- requests ----

/**
 * `jira_cohorte_draft`. `name` (additive, FRAN-36): the modal's short name, so the title is
 * `"<KEY> <name>"` as edited; omitted ⇒ the name template's default (FR-8).
 */
export interface CohorteDraftInput {
  site: JiraSite;
  key: JiraKey;
  root: string;
  name?: string;
}
export interface CohorteDraftData {
  action: Extract<CohorteAction, { verb: 'ticket-create' }>;
  expectedId: string; // norm(key)-slug, cut at 48 (FR-8)
  folded: ('requester' | 'priority')[]; // sent inside need because the CLI lacks the flag — empty on 4.2.0
}
export interface LinksInput {
  root?: string; // omit = every root
}
export interface CohorteHostInput {
  ticket: TicketRef; // from the modal's jira_get, `site` required
  root: string;
  cohorteId: string; // must satisfy FR-3 for ticket.key
  sessionName: string; // the short name, 1..60
}
// Status names for the table come from jira-tickets' francois:jira:projectStatuses.

export type JiraCohorteErrorCode =
  | 'JIRA_COHORTE_ID_MISMATCH' // created id does not carry the key prefix (FR-9.1)
  | 'JIRA_COHORTE_ALREADY_FILED' // a linked cohorte ticket exists (FR-7), detail: { cohorteId }
  | 'JIRA_COHORTE_READING' // the root's cohorte tickets are not read yet, so "driven" is unknown (FR-10) — retryable
  | 'JIRA_COHORTE_AMBIGUOUS'; // jira-multi-account FR-49, detail: { jiraProjectKey, sites: JiraSite[] }

// | Channel                          | Tauri command               | Payload → data                              |
// |----------------------------------|-----------------------------|---------------------------------------------|
// | francois:jira:cohorteSettings    | jira_cohorte_settings       | void → JiraCohorteSettings                  |
// | francois:jira:saveCohorteSettings| jira_save_cohorte_settings  | { settings: JiraCohorteSettings } → JiraCohorteSettings |
// |   errors: INVALID_INPUT { field: 'tables' }, JIRA_CONNECTION_NOT_FOUND, INTERNAL — writes jira.json › cohorte only |
// | francois:jira:cohorteDraft       | jira_cohorte_draft          | CohorteDraftInput → CohorteDraftData        |
// |   errors: JIRA_TICKET_NOT_FOUND, JIRA_PROJECT_NOT_MAPPED, COHORTE_NOT_DETECTED,                 |
// |           JIRA_COHORTE_ALREADY_FILED, JIRA_COHORTE_READING, JIRA_COHORTE_AMBIGUOUS, INVALID_INPUT |
// | francois:jira:cohorteHost        | jira_cohorte_host           | CohorteHostInput → SessionMeta              |
// |   errors: INVALID_INPUT { field }, JIRA_PROJECT_NOT_MAPPED, JIRA_COHORTE_ID_MISMATCH, JIRA_COHORTE_AMBIGUOUS, |
// |           every session_create error                                                           |
// | francois:jira:cp4Proposals      | jira_cp4_proposals          | void → Cp4State[]  (memory only; FR-20)  |
// Filing itself uses cohorte_act / cohorte_confirm_start / cohorte_confirm_input (FR-9).
