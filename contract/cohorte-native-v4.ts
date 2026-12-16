// contract/cohorte-native-v4.ts — canonical payload shapes for the Cohorte (`@plica/cohorte` 1.x) native integration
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
  supportedRange: '>=1.0.0 <2.0.0';
}

export type CohorteTicketStatus =
  | 'discussion' | 'validate' | 'backlog' | 'framing' | 'building'
  | 'checkpoint' | 'pr' | 'done' | 'rejected';

export interface CohorteTicket {
  id: string;
  title: string;
  type: 'epic' | 'feature' | 'bug' | 'tech';   // an epic groups tickets (their `parent`); it is run, never taken
  status: CohorteTicketStatus;
  priority: 'high' | 'medium' | 'low';
  size: 'S' | 'M' | 'L' | '?';
  requester: string;
  need: string;
  criteria: string[];
  parent: string | null;         // the epic it belongs to
  dependsOn: string[];           // the tickets that go first
  key: string | null;            // its key on the team's tracker (`COH-12`); null = none
  pr: string | null;
  updated: string;               // ISO, as Cohorte writes it
}

/** Cohorte's own phase names; unknown future values are kept as-is. */
export type CohortePhase =
  | 'provisioning' | 'framing' | 'cp1' | 'freezing' | 'autopilot' | 'cp2' | 'cp3' | 'shipping'
  | 'pr' | 'merging' | 'closing' | 'done' | 'failed' | 'abandoned' | (string & {});

export type CohorteCheckpointKind = 'cp0' | 'cp1' | 'cp2' | 'cp3';

export interface CohorteFeature {
  id: string;                    // = ticket id
  ticketId: string;
  title: string;
  phase: CohortePhase;
  checkpoint: { kind: CohorteCheckpointKind; reason: string | null; openedAt: string } | null;
  worktree: string | null;
  branch: string | null;
  pr: string | null;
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

/** `lost` (cohorte-run FR-1): the process driving the feature died mid-run. `autopilot <id>` takes it
 *  back: the feature then rests where Cohorte says (CP2, the lead, or failed).
 *  `person` + word `merge` (FR-3): the PR is open, the merge is yours. */
export type CohorteWaitingCode = 'none' | 'lead' | 'checkpoint' | 'question' | 'elsewhere' | 'person' | 'error' | 'lost';

export interface CohorteWaiting {
  code: CohorteWaitingCode;
  /** Cohorte's `rest.waiting` word (phase name, 'question', 'lead', 'elsewhere', 'failed', …). */
  word: string;
  reason: string | null;
  questions?: unknown[];         // CP2 questions as Cohorte sends them; rendered as text
  driver?: { by: 'ui' | 'terminal'; pid: number };
  /** This checkpoint takes its answer only at an interactive `cohorte autopilot <id>` (from
   *  `rest.answerAt` / `feature.checkpoint.answerAt`; unknown values dropped). */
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
   *  `schema: "cohorte.<name>/1"`). Always sent by the core; absent = false. */
  controls?: boolean;
  /** cohorte-drive-control: the pause / cancel the status document says is pending (`autopilot --status`
   *  `control`). `null` = nothing pending; ABSENT = the document did not say
   *  (a list- or action-derived state) — then only the control command's own reply is known. */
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

// ---------- `cohorte run` (specs/cohorte-run.md) ----------
// The orchestrator's plan and where each ticket stands: `cohorte.run/1`, read through
// `cohorte run <key> --status --json`. Not to be confused with `CohorteRun`, one agent's record.

/** Where a ticket of a run stands; an unknown future word is kept as it is. */
export type CohorteTicketRunState =
  | 'waiting'                    // held by other tickets (`waitingOn`); the rule is Cohorte's
  | 'ready' | 'running'
  | 'you'                        // rests on the developer
  | 'shipped'                    // its PR is open
  | 'done' | 'abandoned' | 'failed' | (string & {});

export interface CohorteTicketRunRow {
  id: string;
  title: string;
  state: CohorteTicketRunState;
  phase: CohortePhase | null;
  dependsOn: string[];
  waitingOn: string[];           // the tickets it waits for, to start or (state `shipped`) to merge
  pr: string | null;             // URL
  error: string | null;
}

/** Something of the run that waits on the developer. Answer it on the ticket's own feature. */
export interface CohorteTicketRunWait {
  kind: 'cp1' | 'cp2' | 'cp3' | 'lead' | 'question' | 'merge' | 'lost' | (string & {});
  ticket: string;
  reason: string;
  answerAt?: 'terminal';
}

export interface CohorteTicketRun {
  key: string;                   // the epic's id, or a key made of the ticket ids
  epic: { id: string; title: string } | null;
  /** `waiting`: only the developer can move it · `stopped`: its orchestrator is gone. */
  state: 'running' | 'waiting' | 'done' | 'stopped' | (string & {});
  /** An orchestrator process is alive. When false, a `ready` ticket starts only once the run is started again. */
  running: boolean;
  /** Its queue is held (`--pause`) until `--resume`. ABSENT = the CLI does not say (1.0.x). */
  paused?: boolean;
  parallel: number;
  order: string[];               // the dependency order
  startedAt: string | null;      // ISO
  updatedAt: string | null;
  tickets: CohorteTicketRunRow[];   // in `order`
  waiting: CohorteTicketRunWait[];
  /** The last push to the remote tracker failed (provider `jira`); absent = none. */
  trackerError?: string;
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
export interface CohorteTicketsData {
  tickets: CohorteTicket[];
  features: Record<string, CohorteFeatureState>;
  runs: CohorteTicketRun[];      // newest first
  /** Where the project's tickets live: `jira` = cohorte itself mirrors them to Jira. null = not read yet. */
  provider: 'markdown' | 'jira' | (string & {}) | null;
}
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
      type?: 'epic' | 'feature' | 'bug' | 'tech';   // an epic needs its `need`, and has no parent
      criteria?: string[];
      parent?: string;           // an epic's id
      dependsOn?: string[];      // ticket ids
      key?: string;              // cohorte ≥ 1.1.0: the issue it already is on the team's tracker — linked, not created there
      // jira-cohorte-bridge FR-8: cohorte takes both as flags (pinned by
      // src-tauri/src/cohorte/fixtures/v1.0.1/ticket-create-jira.json).
      requester?: string;
      priority?: 'high' | 'medium' | 'low';
    }
  /** `cohorte run <epic|ids…> [--parallel N]`, left running in the background (it outlives the window). Starting a run
   *  that stopped resumes it. Resolves once it has started, or refused to: COHORTE_CLI_FAILED carries Cohorte's message. */
  | { verb: 'run'; tickets: string[]; parallel?: number }   // 1..8, default 2
  /** `cohorte run <key> --pause|--cancel|--resume`, on every ticket of the run that is in the autopilot. */
  | { verb: 'run-control'; key: string; op: CohorteControlOp };
export interface CohorteActPayload { root: string; sessionId?: SessionId; action: CohorteAction }
/** cohorte-drive-control — the drive controls of cohorte and their reply (`cohorte.autopilot-control/1`). */
export type CohorteControlOp = 'pause' | 'cancel' | 'resume';
export type CohorteControlState = 'requested' | 'applied' | 'withdrawn';
export interface CohorteControlReply { action: CohorteControlOp; state: CohorteControlState }
export interface CohorteActData {
  exitCode: number;
  feature: CohorteFeatureState | null;
  ticket: CohorteTicket | null;
  control?: CohorteControlReply;  // present iff the action was a `control` and Cohorte answered with its document
  run?: CohorteTicketRun;         // `run-control`: the run after it. A `run` action answers through `runs.changed`
  applied?: { ticket: string; state: string }[];   // `run-control`: the tickets it reached; [] = none was in the autopilot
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
  | { type: 'snapshot'; root: string; tickets: CohorteTicket[]; features: Record<string, CohorteFeatureState>; provider: string | null }
  | { type: 'runs.changed'; root: string; runs: CohorteTicketRun[] }              // the whole list, newest first
  | { type: 'ticket.changed'; root: string; ticket: CohorteTicket }
  | { type: 'ticket.removed'; root: string; ticketId: string }
  | { type: 'feature.changed'; root: string; state: CohorteFeatureState; previousWaiting: CohorteWaitingCode | null }
  | { type: 'health.changed'; root: string; health: CohorteHealth }
  | { type: 'poll.error'; root: string; error: { code: string; message: string }; retryInMs: number }
  | { type: 'confirm.output'; confirmId: string; chunk: string }                 // raw PTY bytes as UTF-8
  | { type: 'confirm.exited'; confirmId: string; exitCode: number };
// listen('francois://cohorte/event', (e: { payload: CohorteEvent }) => …)
