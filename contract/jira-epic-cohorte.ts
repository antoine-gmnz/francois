// contract/jira-epic-cohorte.ts — canonical payload shapes for a Jira epic run through cohorte
// (frontend <-> core). Authored from specs/jira-epic-cohorte.md §5 (frozen 2026-12-13, amended
// 2026-12-14); implementers import read-only. Same domain `jira`; `Result<T>` (from ./common) wraps
// every invoke().
//
// Layering (FRAN-103 stack): EP-2 (FRAN-106) ships the two reads below, `jira_epics` and `jira_epic`.
// EP-3 adds the snapshot a fleet keeps; EP-5 adds `jira_epic_start`, `jira_epic_refresh`, their two
// error codes and `conductedBy` (which live orchestrator conducts an epic) on the two reads.
import type { AppError, JiraKey, JiraSite, ProjectId, SessionId, TicketRef } from './common';
import type { JiraConnectionId, JiraStatus } from './jira-tickets';

/** Why a ticket of an epic cannot be taken (FR-4): the first that applies, in this order. */
export type EpicExclusion =
  | 'done' // done in Jira, or delivered by cohorte
  | 'projectNotMapped'
  | 'ambiguous' // two sites share its key in its cohorte root
  | 'noCohorte' // not detected for its project, or the bridge is off
  | 'cohorteReading' // cohorte's tickets are not read yet: ask again in a moment
  | 'keyTooLong';

export interface JiraEpicSummary {
  ref: TicketRef; // `site` is always set
  status: JiraStatus;
  projectId: ProjectId;
  conductedBy?: SessionId; // EP-5: a live orchestrator already conducts it (compared on ticketUid)
}

/** What one connection found (FR-1a). Two accounts of one site give two groups. */
export interface JiraEpicGroup {
  connectionId: JiraConnectionId;
  site: JiraSite;
  epics: JiraEpicSummary[]; // ≤ 50, last updated first; [] with error
  truncated: boolean; // more exist; Jira gives no total
  error?: AppError; // this connection's query failed; the other groups are whole
}

export interface EpicChild {
  ref: TicketRef; // `site` is always set: the epic's
  status: JiraStatus;
  projectId?: ProjectId; // absent ⇔ its Jira project is mapped to none on this site
  root?: string; // the cohorte root, when detected and the bridge is on
  blockedBy: JiraKey[]; // Jira's "Blocks" links, inward; may name tickets outside the epic
  excluded?: EpicExclusion; // absent = it can be taken
  /** Already in cohorte and not delivered: `stage` is its feature's phase, else the ticket's status. */
  filed?: { cohorteId: string; stage: string };
}

export interface JiraEpicDetail {
  ref: TicketRef;
  connectionId: JiraConnectionId; // the account that read it
  status: JiraStatus;
  priority?: string;
  reporter?: { accountId: string; displayName: string };
  goal: string; // the epic's description, ≤ 4 KiB
  children: EpicChild[]; // in Jira's rank order, ≤ 50
  truncated: boolean;
  conductedBy?: SessionId; // EP-5
}

/** `jira_epics` — the epics of the mapped projects, one group per connection in scope. */
export interface JiraEpicsInput {
  projectId?: ProjectId; // one Francois project's mappings
  connectionId?: JiraConnectionId; // one group alone
  refresh?: boolean; // ask Jira again (an answer is kept 30 s)
}
export interface JiraEpicsData {
  groups: JiraEpicGroup[]; // in the order the settings first name their connections
}

/** `jira_epic` — one epic and its tickets. Without `site`, every mapping must be on one site. */
export interface JiraEpicInput {
  key: JiraKey;
  site?: JiraSite;
}

// ---------- EP-3 (fleet), EP-5 (launch) ----------
/** Persisted with the orchestrator in `OrchestratorConfig.epic`: identities only, no Jira prose (FR-25). */
export interface EpicSnapshot {
  epic: TicketRef;
  site: JiraSite; // = epic.site. One site per epic: inside a fleet a bare key names one ticket
  children: EpicSnapshotChild[];
  takenAt: number;
}
export interface EpicSnapshotChild {
  ref: TicketRef;
  projectId?: ProjectId;
  root?: string;
  blockedBy: JiraKey[];
  excluded?: EpicExclusion;
  chosen: boolean;
  leftEpic?: true; // planned, then no longer a child (FR-32)
}

// ---------- EP-5 ----------
/** `jira_epic_start` → `SessionMeta` (FR-24). Reads the epic again; nothing is filed before approval. */
export interface JiraEpicStartInput {
  key: JiraKey;
  site?: JiraSite; // as JiraEpicInput
  tickets: JiraKey[]; // 1..32, unique, children of the epic that are not excluded
  name: string; // orchestrator FR-2's rules
  modelId?: string;
  accountId?: string;
  maxParallel?: number; // 1..8, default 2 (D4)
  costBudgetUsd?: number; // > 0, ≤ 10_000; absent = no limit
}
/** `jira_epic_refresh` → `EpicSnapshot` (FR-32). Never on a timer. */
export interface JiraEpicRefreshInput {
  orchestratorId: SessionId;
}

/** Mirrored in the ErrorCode union of contract/error-code.ts. */
export type JiraEpicErrorCode =
  | 'JIRA_EPIC_CONDUCTED' // detail: { orchestratorId }
  | 'JIRA_EPIC_CLI_UNSUPPORTED'; // FR-30: the installed claude cannot leave the user's rules out; detail: { version }
// TicketStep.accountId is the Claude account; no persisted type names a Jira connection.
