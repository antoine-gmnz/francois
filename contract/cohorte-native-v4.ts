// contract/cohorte-native-v4.ts — canonical payload shapes for the Cohorte 4 native integration
// (frontend <-> core). Authored from specs/cohorte-native-v4.md §5; implementers import read-only.
// Error codes live in contract/error-code.ts.

import type { SessionId, AccountId } from './common';
// `Result<T>` (from ./common) wraps every invoke() below.

// ---------- shared vocabulary ----------

export type CohorteDetectState = 'not-detected' | 'cli-missing' | 'cli-incompatible' | 'detected';

export interface CohorteDetection {
  state: CohorteDetectState;
  root?: string;                 // present iff detected / cli-*; the main checkout or the worktree root
  viaWorktree?: boolean;         // root found through git-common-dir
  cli?: { version: string; path: string };
  supportedRange: '>=4.2.0 <5.0.0';
}

export type CohorteTicketStatus =
  | 'discussion' | 'validate' | 'backlog' | 'framing' | 'building'
  | 'checkpoint' | 'pr' | 'acceptance' | 'done' | 'rejected';

export interface CohorteTicket {
  id: string;
  title: string;
  type: 'feature' | 'bug' | 'tech';
  status: CohorteTicketStatus;
  priority: 'high' | 'medium' | 'low';
  size: 'S' | 'M' | 'L' | '?';
  requester: string;
  need: string;
  criteria: string[];
  parent: string | null;
  pr: string | null;
  updated: string;               // ISO, as Cohorte writes it
}

/** Cohorte's own phase names; unknown future values are kept as-is. */
export type CohortePhase =
  | 'provisioning' | 'framing' | 'freezing' | 'autopilot' | 'building' | 'checkpoint'
  | 'pr' | 'merging' | 'closing' | 'done' | 'failed' | 'abandoned' | (string & {});

export type CohorteCheckpointKind = 'cp0' | 'cp1' | 'cp2' | 'cp3' | 'cp4';

/** What cohorte last read of a feature's PR: the object it writes under `feature.pr`
 *  (jira-epic-cohorte §5, study §11.4). */
export interface CohortePullRequest {
  number: number;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  checks: string | null;
}

export interface CohorteFeature {
  id: string;                    // = ticket id
  ticketId: string;
  title: string;
  phase: CohortePhase;
  checkpoint: { kind: CohorteCheckpointKind; reason: string | null; openedAt: string } | null;
  worktree: string | null;
  branch: string | null;
  pr: string | null;             // the PR's url (cohorte writes an object; this is its `url`)
  /** jira-epic-cohorte §5: the whole object; absent when there is none, or one the core cannot read. */
  pullRequest?: CohortePullRequest | null;
  rounds: number;
  costUsd: number;
  error: string | null;
  warning: string | null;
  updatedAt: string;
  // feature-detail amendment (FR-34): what the ticket screen shows of the feature's history.
  // Optional — an older document or a list entry may not carry them.
  createdAt?: string | null;
  /** Cohorte's ids for the agents' run records (`cohorte_run`). */
  projectId?: string | null;
  leadRunId?: string | null;
  currentRunId?: string | null;
  plan?: CohortePlan | null;
  stages?: CohorteStage[];
  decisions?: CohorteDecision[];
  /** cohorte-lisible CL-8: the feature's spec, an existing file the core confined to the project
   *  root or a linked worktree of the same repository — from the status document's own
   *  `spec`/`specPath` when it names one, else Cohorte's convention `specs/<ticketId>.md` in the
   *  worktree. Wire path form (`/` separators, no `\\?\` prefix; `//wsl.localhost/<distro>/…` for
   *  a WSL project). ABSENT when unknown or refused — hide "Open the spec". Open it with
   *  `cohorte_open({ target: 'spec' })`. */
  spec?: string | null;
}

/** The lead's plan (CP1). Cohorte's shape is not pinned; the core reads it tolerantly. */
export interface CohortePlan {
  summary: string;
  criteria: { id: string; text: string }[];
  surfaces: { key: string; tasks: string[] }[];
  risks: string[];
  assumptions: string[];
  questions: string[];
  size: string | null;
}

/** One agent run of the feature (`learn`, `build`, `review`, …) — not a phase name. */
export interface CohorteStage {
  stage: string;
  runId?: string | null;         // the run record behind it (`cohorte_run`)
  model: string | null;
  status: string;                // 'running' | 'done' | 'failed' | … as Cohorte writes it
  costUsd: number | null;
  startedAt: string | null;
  endedAt: string | null;
  note: string | null;
}

/** One decision taken on the feature (a checkpoint answer, a parked question).
 *  cohorte-lisible CL-7: the core keeps the newest 20 per feature (stages: newest 60), oldest
 *  first, and cuts every string at a char boundary (`…` marks the cut). */
export interface CohorteDecision {
  stage: string;
  question: string;
  /** The choices offered; ABSENT when there were none (a checkpoint answer). ≤ 12 kept. */
  options?: string[];
  chosen: string;
  by: string;                    // 'human' | 'remote' | 'decider' | 'agent' | …
  /** What the decider leaned on; ABSENT when Cohorte sent none. */
  source?: CohorteDecisionSource;
  rationale: string | null;
  at: string;
}

/** `decisions[].source` as Cohorte writes it, e.g. `{kind: 'spec', ref: '§5', quote: 'zod everywhere'}`. */
export interface CohorteDecisionSource {
  kind: string;                  // 'spec' | 'human' | … as Cohorte writes it
  ref: string | null;
  quote: string | null;
}

export type CohorteWaitingCode = 'none' | 'lead' | 'checkpoint' | 'question' | 'elsewhere' | 'person' | 'error';

export interface CohorteWaiting {
  code: CohorteWaitingCode;
  /** Cohorte's `rest.waiting` word (phase name, 'question', 'lead', 'elsewhere', 'failed', …). */
  word: string;
  reason: string | null;
  questions?: unknown[];         // CP2 questions as Cohorte sends them; rendered as text
  driver?: { by: 'ui' | 'terminal'; pid: number };
  /** cohorte ≥ 4.3.0: this checkpoint takes its answer only at an interactive `cohorte autopilot <id>`
   *  (from `rest.answerAt` / `feature.checkpoint.answerAt`; unknown values dropped). Absent on 4.2.0. */
  answerAt?: 'terminal';
}

export interface CohorteDrive {
  pid: number;                   // 0 = the drive has ended; read back from its log
  log: string;                   // path of the drive's log, as Cohorte wrote it (a Linux path for a
                                 // WSL project) — display only; open it with cohorte_open({ target: 'log' })
  running: boolean;
  tail: string[];                // last lines, oldest first, ≤ 20 kept
  startedAt?: string | null;     // ISO, when the drive started
}

export interface CohorteFeatureState {
  feature: CohorteFeature;
  waiting: CohorteWaiting;
  drive: CohorteDrive | null;
  accountId: AccountId | null;
  polledAt: number;              // epoch ms
  /** cohorte-drive-control: the CLI takes `autopilot --pause|--cancel|--resume` (its documents carry a
   *  `schema: "cohorte.<name>/1"`; cohorte 4.2.0's carry none). Always sent by the core; absent = false. */
  controls?: boolean;
  /** cohorte-drive-control: the pause / cancel the status document says is pending (`autopilot --status`
   *  `control`). `null` = nothing pending; ABSENT = the document did not say (4.2.0, an older 4.3 build,
   *  a list- or action-derived state) — then only the control command's own reply is known. */
  control?: CohorteControlPending | null;
}

export interface CohorteControlPending { action: 'pause' | 'cancel'; at: string; by: 'ui' | 'cli' }

export interface CohorteHealthCheck {
  id: string; label: string; status: 'ok' | 'warn' | 'bad' | 'skip'; detail: string; fix?: string;
}
export interface CohorteHealth {
  checks: CohorteHealthCheck[];
  summary: { ok: number; warn: number; bad: number; skip: number };
  polledAt: number;
}

/** Shape pinned by the phase-0 fixture of `metrics --json --days 30`. */
export interface CohorteMetrics {
  days: number;
  costUsd: number;
  byCommand: { command: string; runs: number; costUsd: number; minutes: number }[];
}

// ---------- francois:cohorte:detect ----------
export interface CohorteDetectPayload { startDir: string }
// invoke('cohorte_detect', p): Promise<Result<CohorteDetection>>
// errors: INVALID_INPUT

// ---------- francois:cohorte:refresh ----------
export interface CohorteRefreshPayload { root?: string }   // omit = every root
// invoke('cohorte_refresh', p): Promise<Result<void>>     — re-probe + immediate poll

// ---------- francois:cohorte:tickets ----------
export interface CohorteTicketsPayload { root: string }
export interface CohorteTicketsData { tickets: CohorteTicket[]; features: Record<string, CohorteFeatureState> }
// invoke('cohorte_tickets', p): Promise<Result<CohorteTicketsData>>   — last kept documents, no spawn
// errors: COHORTE_NOT_DETECTED

// ---------- francois:cohorte:health / metrics ----------
export interface CohorteRootPayload { root: string; sessionId?: SessionId }
// invoke('cohorte_health', p): Promise<Result<CohorteHealth>>    — spawns doctor --json
// invoke('cohorte_metrics', p): Promise<Result<CohorteMetrics>>  — spawns metrics --json --days 30
// errors: COHORTE_NOT_DETECTED, COHORTE_CLI_FAILED, COHORTE_CLI_TIMEOUT, COHORTE_OUTPUT_INVALID

// ---------- francois:cohorte:run (agent output) ----------
// One agent run as Cohorte records it (`<config dir>/cohorte-ui/runs/<projectId>/<runId>.json`):
// what the agent said, the questions it asked (AskUserQuestion — ONLY recorded here), the replies.
export interface CohorteRunPayload { root: string; projectId: string; runId: string; sessionId?: SessionId }
export interface CohorteQuestion {
  question: string;
  header: string | null;
  multiSelect: boolean;
  options: { label: string; description: string | null }[];
}
export type CohorteRunEntry =
  | { kind: 'text'; at: number; text: string }               // the agent's words (markdown)
  | { kind: 'question'; at: number; questions: CohorteQuestion[] }
  | { kind: 'reply'; at: number; text: string }              // what the developer answered
  | { kind: 'tool'; at: number; name: string; summary: string | null }
  // a tool call that needed the developer's permission; `decision` null = nobody answered it
  | { kind: 'approval'; at: number; tool: string; summary: string | null; decision: string | null }
  | { kind: 'result'; at: number; ok: boolean; costUsd: number | null };
export interface CohorteRun {
  id: string;
  command: string;
  model: string | null;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  dropped: number;               // older entries cut to keep the last 200
  entries: CohorteRunEntry[];
}
// invoke('cohorte_run', p): Promise<Result<CohorteRun | null>>   — null: no record to read
// errors: COHORTE_NOT_DETECTED, COHORTE_OUTPUT_INVALID

// ---------- francois:cohorte:open (cohorte-lisible CL-8) ----------
// Open the feature's spec or its drive's full log in the first detected IDE (same detection order
// and launcher as `editor_open_target`). The webview names the ticket; the PATH is the core's own
// (the last kept state: `feature.spec`, `drive.log` mapped onto this host and required to be an
// existing `*.log` under `cohorte-ui/drives/`). `editor_open` cannot reach either file — the log is in
// the account's config dir and the spec in a sibling worktree, outside every EditorRoot.
export type CohorteOpenTarget = 'log' | 'spec';
export interface CohorteOpenPayload { root: string; ticket: string; target: CohorteOpenTarget }
// invoke('cohorte_open', p): Promise<Result<null>>
// errors: COHORTE_NOT_DETECTED (no kept feature for root/ticket), INVALID_INPUT (no spec / no drive log
//         to open), EDITOR_NOT_FOUND, EDITOR_LAUNCH_FAILED

// ---------- francois:cohorte:act ----------
export type CohorteAction =
  | { verb: 'take'; ticket: string }                                            // take <t> --detach
  | { verb: 'lead'; ticket: string; note: string }
  | { verb: 'checkpoint'; ticket: string; cp: 'cp1'; action: 'approve' | 'correct'; note?: string }
  | { verb: 'checkpoint'; ticket: string; cp: 'cp2'; action: 'continue' | 'correct'; note?: string }   // reframe is person-only: CohortePersonDecision 'cp2-reframe'
  | { verb: 'autopilot'; ticket: string }                                       // autopilot <t> --detach
  | { verb: 'control'; ticket: string; op: CohorteControlOp }                   // autopilot <t> --pause|--cancel|--resume (cohorte-drive-control)
  | {
      verb: 'ticket-create';
      title: string;
      need?: string;
      type?: 'feature' | 'bug' | 'tech';
      criteria?: string[];
      // jira-cohorte-bridge FR-8: cohorte 4.2.0 takes both as flags (pinned by
      // src-tauri/src/cohorte/fixtures/v4.2.0/ticket-create-jira.json).
      requester?: string;
      priority?: 'high' | 'medium' | 'low';
    };
export interface CohorteActPayload { root: string; sessionId?: SessionId; action: CohorteAction }
/** cohorte-drive-control — the drive controls of cohorte ≥ 4.3 and their reply (`cohorte.autopilot-control/1`). */
export type CohorteControlOp = 'pause' | 'cancel' | 'resume';
export type CohorteControlState = 'requested' | 'applied' | 'withdrawn';
export interface CohorteControlReply { action: CohorteControlOp; state: CohorteControlState }
export interface CohorteActData {
  exitCode: number;
  feature: CohorteFeatureState | null;
  ticket: CohorteTicket | null;
  control?: CohorteControlReply;  // present iff the action was a `control` and Cohorte answered with its document
}
// invoke('cohorte_act', p): Promise<Result<CohorteActData>>
// errors: COHORTE_NOT_DETECTED, COHORTE_DRIVEN_ELSEWHERE {by, pid}, COHORTE_PERSON_ONLY,
//         COHORTE_CLI_FAILED {exitCode, stderr}, COHORTE_CLI_TIMEOUT, COHORTE_OUTPUT_INVALID, INVALID_INPUT

// ---------- francois:cohorte:confirmStart / confirmInput / confirmCancel ----------
export type CohortePersonDecision =
  | { kind: 'cp0'; ticket: string; to: 'backlog' | 'rejected' }                 // ticket move
  | { kind: 'cp1-abandon' | 'cp2-abandon' | 'cp3-abandon'; ticket: string }     // checkpoint <t> abandon
  | { kind: 'abandon'; ticket: string }                                          // checkpoint <t> abandon, outside a checkpoint (cohorte-abandon)
  | { kind: 'cp3-approve'; ticket: string }                                      // checkpoint <t> approve
  | { kind: 'cp2-reframe'; ticket: string; note: string }                        // checkpoint <t> reframe --note=<text> (note required, non-blank)
  | { kind: 'merge'; ticket: string }
  | { kind: 'accept'; ticket: string; verdict: 'ok' | 'not-quite'; note?: string } // accept <t> <verdict> [--note=<text>] (jira-cohorte-bridge FR-20c; ≤ 8 KiB, the user's own words)
  | { kind: 'take-over'; ticket: string };
export interface CohorteConfirmStartPayload { root: string; sessionId?: SessionId; decision: CohortePersonDecision }
export interface CohorteConfirmStartData { confirmId: string; command: string }   // command = what Cohorte will show as typed
// invoke('cohorte_confirm_start', p): Promise<Result<CohorteConfirmStartData>>
// errors: COHORTE_NOT_DETECTED, COHORTE_CONFIRM_BUSY, PTY_ERROR, INVALID_INPUT
export interface CohorteConfirmInputPayload { confirmId: string; text: string }   // the user's typed text, ≤ 256 printable chars
// invoke('cohorte_confirm_input', p): Promise<Result<void>>
// errors: COHORTE_CONFIRM_GONE, INVALID_INPUT
export interface CohorteConfirmCancelPayload { confirmId: string }
// invoke('cohorte_confirm_cancel', p): Promise<Result<void>>

// ---------- francois:cohorte:event (core → frontend) ----------
export type CohorteEvent =
  | { type: 'detection'; startDir: string; detection: CohorteDetection }
  | { type: 'snapshot'; root: string; tickets: CohorteTicket[]; features: Record<string, CohorteFeatureState> }
  | { type: 'ticket.changed'; root: string; ticket: CohorteTicket }
  | { type: 'ticket.removed'; root: string; ticketId: string }
  | { type: 'feature.changed'; root: string; state: CohorteFeatureState; previousWaiting: CohorteWaitingCode | null }
  | { type: 'health.changed'; root: string; health: CohorteHealth }
  | { type: 'poll.error'; root: string; error: { code: string; message: string }; retryInMs: number }
  | { type: 'confirm.output'; confirmId: string; chunk: string }                 // raw PTY bytes as UTF-8
  | { type: 'confirm.exited'; confirmId: string; exitCode: number };
// listen('francois://cohorte/event', (e: { payload: CohorteEvent }) => …)
