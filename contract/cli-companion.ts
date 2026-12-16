// contract/cli-companion.ts — the wire protocol between the `francois` CLI (npm launcher,
// packaging/npm/lib/companion.js) and the Rust core (src-tauri/src/cli/). Spec: specs/cli-companion.md §5.1.
// No Tauri command or event: the frontend is not involved. packaging/npm mirrors CLI_PROTOCOL_VERSION,
// CLI_ENV and the method strings by hand; a packaging test fails when they drift from this file.

import type { AgentInfo, AppError, JiraKey, PermissionMode, SessionId, SessionMeta } from './common';
import type { FleetStepState, TicketHold } from './orchestrator';

/** Bump only on a breaking change to CliHello / CliRequest / CliResponse or method
 *  semantics. Adding a method is not breaking (FR-9). */
export const CLI_PROTOCOL_VERSION = 1;

/** Environment variables the core sets on every turn child (FR-10). Reserved prefix FRANCOIS_. */
export const CLI_ENV = {
  socket: 'FRANCOIS_SOCKET',
  sessionId: 'FRANCOIS_SESSION_ID',
  token: 'FRANCOIS_SESSION_TOKEN',
} as const;

export interface CliCaller {
  sessionId: SessionId;
  token: string; // 64 hex chars, in-memory only on the core side (FR-11)
}

/** First frame on every connection. */
export interface CliHello {
  protocol: number;
  caller?: CliCaller; // absent ⇒ anonymous (FR-13)
}

export type CliMethod =
  | 'version'
  | 'sessions.list'
  | 'agents.status'
  | 'session.status'
  | 'session.wait'
  | 'session.spawn';

export interface CliRequest {
  id: number; // the CLI always sends 1
  method: CliMethod;
  params?: unknown;
}

export interface CliResponse {
  id: number; // echoes CliRequest.id; -1 for hello/malformed/busy rejections
  result?: unknown;
  error?: AppError;
}

// ---- version ----
export interface VersionResult {
  app: string;
  protocol: number;
}

// ---- sessions.list ----
export interface SessionsListParams {
  parentId?: SessionId; // empty result until orchestrator adds SessionMeta.parentId
}
export interface SessionsListResult {
  /** jira-epic-cohorte FR-31: a ticket's host also carries `cohorte`, which only the CLI reads. */
  sessions: (SessionMeta & { cohorte?: SessionStatusResult['cohorte'] })[];
}

// ---- agents.status ----
export interface AgentsStatusParams {
  sessionId?: SessionId;
  cwd?: string; // absolute
}
export interface AgentsStatusResult {
  sessionId: SessionId; // the session it resolved to
  agents: AgentInfo[];
}

// ---- session.status ----
export interface SessionStatusParams {
  sessionId?: SessionId; // omitted ⇒ the authenticated caller's own session
}
export interface SessionStatusResult {
  session: SessionMeta;
  waitingOnUser: boolean; // a pending approval or question — of the session itself
  agentsRunning: number;
  /** jira-epic-cohorte FR-31: the ticket this session hosts, read only. */
  cohorte?: { key: JiraKey; cohorteId: string; phase: string | null; step: FleetStepState };
  /** jira-epic-cohorte FR-31: an epic's orchestrator, one line per step, queued ones included. */
  epic?: {
    key: JiraKey;
    name: string;
    step: FleetStepState;
    phase: string | null;
    after: JiraKey[];
    hold?: TicketHold;
  }[];
}

// ---- session.wait ----
export interface SessionWaitParams {
  sessionIds?: SessionId[]; // 1..16; exactly one of sessionIds | requestId
  requestId?: SpawnRequestId;
  timeoutMs?: number; // default 110_000, clamped to [1_000, 540_000]
}
export interface SessionWaitResult {
  timedOut: boolean;
  sessions?: SessionStatusResult[]; // sessionIds form
  removed?: SessionId[]; // sessionIds form: removed while waited on
  request?: SpawnRequestState; // requestId form
}

// ---- session.spawn ----
export type SpawnRequestId = string; // uuid-v4

export interface SpawnStep {
  name: string; // ^[a-z0-9][a-z0-9._-]{0,47}$, unique in the request
  task: string; // the child's first prompt, ≤ 32 KiB
  /** project id or name, resolved by the gate; what an omitted value means is the gate's
   *  policy too (orchestrator FR-7: allowed only for a one-project scope). */
  project?: string;
  model?: string; // model id or alias — resolved by the gate
  permissionMode?: PermissionMode;
  worktree?: boolean; // true ⇒ the gate builds a WorktreeCreateOptions (session-worktree)
  branch?: string; // → WorktreeCreateOptions.branch; omitted ⇒ the gate derives one from `name`
  baseRef?: string; // → WorktreeCreateOptions.baseRef; omitted ⇒ the project's default branch
  after?: number[]; // 1-based indexes of EARLIER steps (FR-22)
  /** jira-epic-cohorte FR-28: a Jira key makes it a ticket step. `model`, `permissionMode`,
   *  `worktree`, `branch` and `baseRef` are then refused (INVALID_INPUT { step, field }), and
   *  `after` means *merged*. */
  ticket?: JiraKey;
}

export interface SessionSpawnParams {
  steps: SpawnStep[]; // 1..32 (was 16: jira-epic-cohorte, an epic can have more tickets)
  // No parent field: the parent is the authenticated caller (FR-23).
}

export type SpawnRequestState =
  | { requestId: SpawnRequestId; state: 'awaitingApproval' }
  | {
      requestId: SpawnRequestId;
      state: 'accepted';
      steps: { name: string; sessionId?: SessionId; queued: boolean }[];
    }
  | { requestId: SpawnRequestId; state: 'denied'; reason?: string };

export type SessionSpawnResult = SpawnRequestState;

/** Feature error codes (added to the ErrorCode union in contract/error-code.ts). */
export type CliErrorCode =
  | 'SESSION_AMBIGUOUS' // FR-18; detail: { candidates: { id: SessionId; name: string }[] }
  | 'CLI_CALLER_REQUIRED' // FR-14: spawn from an anonymous caller
  | 'CLI_CALLER_INVALID' // FR-13: token present but wrong / revoked / unknown session
  | 'CLI_CAPABILITY_DENIED' // FR-21: the spawn gate refuses (v1 gate: always)
  | 'CLI_BUSY'; // FR-4: too many concurrent connections

/** Documents params/result per method; not sent over the wire. */
export interface CliMethodMap {
  version: { params: undefined; result: VersionResult };
  'sessions.list': { params: SessionsListParams | undefined; result: SessionsListResult };
  'agents.status': { params: AgentsStatusParams; result: AgentsStatusResult };
  'session.status': { params: SessionStatusParams | undefined; result: SessionStatusResult };
  'session.wait': { params: SessionWaitParams; result: SessionWaitResult };
  'session.spawn': { params: SessionSpawnParams; result: SessionSpawnResult };
}
