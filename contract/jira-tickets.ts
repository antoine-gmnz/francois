// contract/jira-tickets.ts — canonical payload shapes for the Jira integration (frontend <-> core).
// Authored from specs/jira-tickets.md §5 (frozen 2026-12-10); implementers import read-only.
// `Result<T>` (from ./common) wraps every invoke(). The JiraErrorCode members below are also
// declared in contract/error-code.ts, which is the union the core is compile-checked against.
import type { AppError, JiraIssueId, JiraKey, JiraSite, ProjectId, SessionId, SessionMeta, TicketIdentity, TicketRef } from './common';
import type { Cp4OtherMove, Cp4Proposal, StageGroup } from './jira-cohorte-bridge';

// The ticket's own vocabulary lives in common.ts (below), next to the SessionMeta that carries
// TicketRef; this file imports it and never redefines it.
export type { JiraIssueId, JiraKey, JiraSite, TicketIdentity, TicketRef };

export type JiraConnectionId = string;            // uuid-v4, minted by the core, never reused

// FRAN-29 (L8): REST v3 + an API token is the only transport (epic decision 1). `signed-out` =
// no token saved, or Jira refused the saved one (`tokenSavedAt` present then: reconnect).
// `checking` (jira-multi-account FR-6) = not probed yet; the result comes as a `connection` event.
export type JiraConnectionState = 'checking' | 'signed-out' | 'connected' | 'error';
export interface JiraConnection {
  id: JiraConnectionId;
  label: string;                                  // 1..60, one line, unique ignoring case; only ever shown
  state: JiraConnectionState;
  transport: 'rest';
  site: JiraSite;                                 // 'acme.atlassian.net' — connected or not
  email: string;                                  // the account email (not a secret)
  tokenSavedAt?: number;                          // present ⇔ a token is saved; the token itself never crosses IPC
  user?: { accountId: string; displayName: string };
  checkedAt: number;                              // 0 while 'checking'; grows with every reading of one connection
  error?: AppError;                               // state === 'error', or why a saved token was refused; detail.connectionId = id
}

/** `jira_connect` — the only payload that ever carries the API token, frontend → core, once. */
export interface JiraConnectInput {
  connectionId?: JiraConnectionId;                // present = replace this connection's token (same site and email)
  label?: string;                                 // a new connection only; defaults to the site's name
  site: string;                                   // 'acme', 'acme.atlassian.net' or 'https://acme.atlassian.net/'
  email: string;
  token: string;                                  // write-only: never echoed, logged, or returned
}
/** `jira_test`, `jira_disconnect`, `jira_remove_connection`, `jira_projects`, `jira_project_statuses`. */
export interface JiraConnectionInput { connectionId: JiraConnectionId }
export interface JiraRenameConnectionInput { connectionId: JiraConnectionId; label: string }

// jira-multi-account FR-20/FR-21. A site + key maps to one Francois project, whichever account sees
// it; one Francois project never takes the same key of two sites.
export interface JiraProjectMapping {
  connectionId?: JiraConnectionId;                // absent = unattached, from before the upgrade: shown, never queried, never resolved
  jiraProjectKey: string;                         // ^[A-Z][A-Z0-9_]{0,49}$
  projectId: ProjectId;
  baseBranch?: string;                            // omitted ⇒ the repo's default branch
  jql?: string;                                   // its own query; absent = JiraSettings.jql
}

export type CriteriaSource =
  | { kind: 'section'; heading: string }          // default { heading: 'Acceptance criteria' }
  | { kind: 'field'; fieldId: string };           // 'customfield_10042'

/** What is set per connection (jira-multi-account FR-22). One without a row has the defaults. */
export interface JiraConnectionOptions {
  connectionId: JiraConnectionId;
  criteriaSource: CriteriaSource;
  startStatus: string | null;                     // picked from the workflows (FR-11); null ⇒ the write is disabled
  handBackStatus: string | null;                  // idem
}

/** The four switches, for every connection. The two statuses are in JiraConnectionOptions. */
export interface JiraWriteSettings {
  startTransition: boolean;                       // default true
  handBackTransition: boolean;                    // default true
  handBackComment: boolean;                       // default true
  worklog: boolean;                               // default false
}

// A refused save names its row: `INVALID_INPUT { field, why?, connectionId?, jiraProjectKey? }` — `why` is
// 'alreadyMapped' | 'sameKeyTwoSites' — and `JIRA_JQL_INVALID { message, connectionId?, jiraProjectKey? }`,
// without the last two for the default query.
export interface JiraSettings {
  enabled: boolean;                               // default true; false = Turn off (FR-11b)
  mappings: JiraProjectMapping[];                 // of every connection
  jql: string;                                    // the default query
  branchTemplate: string;                         // default '{type}/{key}-{slug}'
  sessionNameTemplate: string;                    // default '{slug}'
  writes: JiraWriteSettings;
  connections: JiraConnectionOptions[];           // at most one per connection; none = defaults
}

export interface JiraProjectRef { key: string; name: string }
/** Status names per Jira project key mapped with one connection, read from its workflow (FR-11). */
export interface JiraStatusesData { byProject: Record<string, JiraStatus[]> }

export interface JiraStatus { name: string; category: 'todo' | 'inProgress' | 'done' }

export interface JiraTicketSummary {
  id: JiraIssueId;
  site: JiraSite;                                 // of the connection that read it (jira-multi-account FR-14)
  key: JiraKey;
  url: string;
  summary: string;
  type: string;
  status: JiraStatus;
  priority?: string;
  sprint?: string;
  points?: number;
  projectId: ProjectId;                           // the mapped Francois project
  connectionId: JiraConnectionId;                 // the account that read it — no part of its identity
}

export interface JiraComment { id: string; author: string; createdAt: number; body: string }

export interface JiraTicketDetail extends JiraTicketSummary {
  reporter?: { accountId: string; displayName: string };
  createdAt: number;
  description: string;                            // plain text / markdown per the transport
  criteria: string[];                             // FR-13
  criteriaSource: CriteriaSource;
  comments: JiraComment[];                        // last 10, oldest first
  brief: string;                                  // FR-14 draft
  /** Resolved names for the two transitions from the CURRENT status (FR-33). */
  transitions: { start: TransitionPreview; handBack: TransitionPreview };
  /** Present when the requested key now resolves to another key (moved, §7). */
  movedTo?: JiraKey;
}

export interface TransitionPreview {
  from: string;
  to: string;
  available: boolean;                             // false ⇒ notInWorkflow
  reason?: 'notInWorkflow' | 'already';
}

// mirrorTransition / mirrorComment: jira-cohorte-bridge FR-14/FR-18 (JI-10) — the mirror's writes,
// the only caller kinds besides the four user writes that writes.rs accepts.
export type JiraWriteKind =
  | 'startTransition' | 'handBackTransition' | 'handBackComment' | 'worklog'
  | 'mirrorTransition' | 'mirrorComment';
export interface JiraWriteResult {
  kind: JiraWriteKind;
  outcome: 'done' | 'skipped' | 'failed';
  // noStatus: none picked (FR-11). cohorte: the ticket is driven by cohorte (jira-cohorte-bridge FR-10).
  // backward (additive, JI-10): Jira's status already maps to a later stage group — the mirror never
  // moves a ticket back. `already` on a mirrorComment: the same text is on the issue (no double post).
  reason?: 'notInWorkflow' | 'already' | 'disabled' | 'notMapped' | 'noStatus' | 'cohorte' | 'backward' | 'ambiguous';
  error?: AppError;                               // outcome === 'failed'
  at: number;
}

export interface CriterionState {
  text: string;
  checked: boolean;
  proposal?: { sessionId: SessionId; met: boolean; evidence: string; at: number };
}

export interface TicketWork {
  ticketId: JiraIssueId;
  site?: JiraSite;                                // as TicketRef.site
  key: JiraKey;
  sessionIds: SessionId[];                        // oldest first
  criteria: CriterionState[];
  activeMs: number;                               // FR-35
  pr: { url: string; number: number; state: 'open' | 'closed' | 'merged' | 'draft' } | null;
  lastWrites: JiraWriteResult[];
}

// ---- requests ----
/** jira-multi-account FR-30: what to list. One query is sent per mapping in scope, none for the others. */
export interface JiraListInput {
  projectId?: ProjectId;                          // one Francois project's mappings; omitted = all. Ignored with `jql`
  connectionId?: JiraConnectionId;                // narrows to one connection
  jiraProjectKey?: string;                        // needs connectionId: one mapping
  refresh?: boolean;                              // FR-23 Refresh: drops the 30 s memory cache of the mappings in scope
  /**
   * A Settings dry run (its FR-34): this query, counts only, never cached. With connectionId + jiraProjectKey:
   * that project, which need not be mapped yet. Alone: every mapping that uses the default query.
   */
  jql?: string;
  countOnly?: boolean;                            // the groups of the scope without their tickets
}
/** What one mapping's query found. Its failure is here, never the whole call's. */
export interface JiraTicketGroup {
  connectionId: JiraConnectionId;
  site: JiraSite;
  jiraProjectKey: string;
  projectId?: ProjectId;                          // absent only in a dry run of a project not mapped yet
  tickets: JiraTicketSummary[];                   // ≤ 50, in the query's order; [] with error or countOnly
  total: number;
  truncated: boolean;
  error?: AppError;                               // this query failed; the other groups are whole
}
/** One group per mapping in scope, in the order of the settings — never empty (`JIRA_NO_MAPPING`). */
export interface JiraListData { groups: JiraTicketGroup[] }
export interface JiraKeyInput { site: JiraSite; key: JiraKey }
export type JiraTicketInput = TicketIdentity;
// JI-4 (FRAN-31) build note 5: `jira_ticket_sessions` takes `JiraTicketInput` and returns
// `SessionMeta[]` — every session on that ticket (site + id), oldest first (additive verb).

export interface JiraStartInput {
  ticket: TicketRef;                              // from the modal's jira_get, `site` required — no Jira call at create (FR-18)
  brief: string;                                  // 1 B..64 KiB, as edited
  branch: string;
  sessionName: string;                            // 1..60 chars, the modal's short name
  modelId?: string;                               // omitted ⇒ project default
  startTransition: boolean;                       // the modal's per-ticket switch
}
export interface JiraStartData { session: SessionMeta; writes: JiraWriteResult[] }

export interface SetCriterionInput extends TicketIdentity { index: number; checked: boolean }
export interface RequestReportInput { sessionId: SessionId; handBack: boolean }

export interface JiraHandBackInput extends TicketIdentity {
  sessionId: SessionId;
  transition?: true;
  comment?: { body: string };
  worklog?: { seconds: number };                  // >= 60
}
export interface JiraHandBackData { writes: JiraWriteResult[] }

// ---- events ---- (`site` with `ticketId` = the ticket's identity, as in TicketIdentity)
export type JiraEvent =
  | { type: 'connection'; connection: JiraConnection }              // one connection, by id (jira-multi-account FR-6)
  | { type: 'connection.removed'; connectionId: JiraConnectionId }  // jira-multi-account FR-8
  | { type: 'work.update'; work: TicketWork }
  | { type: 'report'; sessionId: SessionId; site?: JiraSite; ticketId: JiraIssueId;
      proposals: { index: number; met: boolean; evidence: string }[];
      handBackDraft?: string }
  | { type: 'report.failed'; sessionId: SessionId; site?: JiraSite; ticketId: JiraIssueId; reason: 'busy' | 'noBlock' | 'malformed' }
  // jira-cohorte-bridge FR-14 (JI-10): the mirror acted on a stage-group change (each write done /
  // skipped / failed). Same results land in the ticket's `TicketWork.lastWrites` (+ `work.update`).
  | { type: 'mirror'; site?: JiraSite; ticketId: JiraIssueId; group: StageGroup; writes: JiraWriteResult[] }
  // jira-cohorte-bridge FR-20 (JI-11): the CP4 watch read a change — emitted once per change, never
  // per poll. `proposal: null` withdraws one (stage left acceptance, switch off, move undone).
  | { type: 'cp4.proposal'; proposal: Cp4Proposal | null; site?: JiraSite; ticketId: JiraIssueId; key?: JiraKey; otherMove?: Cp4OtherMove };

export type JiraErrorCode =
  | 'JIRA_NOT_CONNECTED'      // no API token saved, or Jira refused it (401)
  | 'JIRA_UNREACHABLE'        // network / site down / timeout / 429 / 5xx
  | 'JIRA_JQL_INVALID'        // detail: { message }
  | 'JIRA_NO_MAPPING'         // list with zero mappings
  | 'JIRA_PROJECT_NOT_MAPPED' // detail: { projectKey, site? }
  | 'JIRA_TICKET_NOT_FOUND'   // deleted, or no permission
  | 'JIRA_WRITE_FAILED'       // detail: { kind, message }
  | 'JIRA_OUTPUT_INVALID'
  | 'JIRA_CONNECTION_NOT_FOUND'; // detail: { connectionId, jiraProjectKey? }
