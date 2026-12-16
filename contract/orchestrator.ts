// contract/orchestrator.ts — an Orchestrator session that spawns and steers other sessions.
// Spec: specs/orchestrator.md §5. Domain `orchestrator`; commands resolve to Result<T> and never
// reject; event stream `francois://orchestrator/event`. OrchestratorMarker and the SessionMeta
// fields (`parentId`, `orchestrator`) live in common.ts; SpawnRequestId / SpawnRequestState are
// cli-companion's and are imported, never redefined.

import type { AppError, PermissionMode, ProjectId, SessionId, TicketRef } from './common';
import type { CohortePhase, CohortePullRequest, CohorteTicketStatus } from './cohorte-native-v4';
import type { EpicSnapshot } from './jira-epic-cohorte';
import type { SessionCreateInput } from './session-engine';
import type { SpawnRequestId, SpawnRequestState } from './cli-companion';

export interface OrchestratorLimits {
  maxParallel: number; // 1..8, default 4
  maxSessions: number; // 1..32, >= maxParallel, default 8
  tokenBudget: number; // 100_000..50_000_000, default 3_000_000
  /** jira-epic-cohorte FR-13: in dollars, > 0, ≤ 10_000; absent = no limit. Once the fleet's cost
   *  reaches it no ticket step starts; nothing running is stopped. */
  costBudgetUsd?: number;
}

export interface ChildDefaults {
  modelId?: string; // omitted ⇒ each project's default
  permissionMode: PermissionMode; // default 'auto'; 'bypassPermissions' is the user's explicit choice
  worktree: boolean; // default true ("own worktree each")
  allowGit: boolean; // default false ("Git ask")
  baseRef?: string; // omitted ⇒ each project's default branch
}

/** Persisted on the orchestrator's durable record; fetched by id (orchestrator_config). */
export interface OrchestratorConfig {
  goal: string;
  scope: ProjectId[];
  limits: OrchestratorLimits;
  childDefaults: ChildDefaults;
  askBeforeSpawning: boolean; // default true
  /** jira-epic-cohorte: present ⇔ this orchestrator conducts a Jira epic (set by jira_epic_start). */
  epic?: EpicSnapshot;
}

export interface OrchestratorCreateInput {
  name: string;
  /** Only these keys of SessionCreateInput are accepted; cwd/permissionMode/profile/systemPrompt
   *  are the core's (FR-3) and sending them is INVALID_INPUT. */
  session: Pick<SessionCreateInput, 'modelId' | 'accountId' | 'effort' | 'runtime'>;
  config: OrchestratorConfig;
}

export interface PlanStep {
  name: string;
  task: string;
  projectId: ProjectId;
  projectName: string;
  modelId: string;
  modelLabel: string;
  permissionMode: PermissionMode;
  worktree: boolean;
  branch?: string; // present iff worktree
  baseRef?: string; // present iff worktree
  after: number[]; // 1-based, earlier steps only
  /** jira-epic-cohorte FR-6: present ⇔ a *ticket step*, driven by cohorte. Its modelId and modelLabel
   *  are then '', permissionMode 'default', worktree true, no branch or baseRef: inert, never shown. */
  ticket?: TicketStep;
}

/** jira-epic-cohorte §5: what makes a plan step a ticket step. */
export interface TicketStep {
  ref: TicketRef;
  root: string; // the cohorte root
  acceptedAt?: number; // set when the plan is accepted (§4.3 row 6)
  cohorteId?: string; // once filed or adopted
  accountId?: string; // the Claude account (FR-22)
  startedWithout?: string[]; // step keys (FR-43)
  hostRemoved?: true; // FR-21
}

/** Why a queued ticket step does not start (jira-epic-cohorte §7). */
export type TicketHold =
  | 'notFiled'
  | 'cp0'
  | 'fetchFailed'
  | 'takeFailed'
  | 'cohorteUnavailable'
  | 'cohorteMissing';

/** `FleetStep.cohorte`: the last projection of a ticket step (jira-epic-cohorte §4.3). Persisted
 *  without `pause`, so a card has something to show before the root's first snapshot. */
export interface FleetStepCohorte {
  status: CohorteTicketStatus | null;
  phase: CohortePhase | null;
  pr: CohortePullRequest | null;
  costUsd: number;
  holdsSlot: boolean;
  hold?: TicketHold;
  holdError?: AppError;
  behind?: number; // FR-23
  pause?: 'requested' | 'unsupported' | 'notPausable' | 'elsewhere' | 'failed'; // memory only, FR-50
}

export interface SpawnPlan {
  requestId: SpawnRequestId;
  orchestratorId: SessionId;
  createdAt: number;
  steps: PlanStep[];
  argv: string; // FR-11
}

export type FleetStepState = 'queued' | 'active' | 'done' | 'failed' | 'dropped';

export interface FleetStep {
  key: string; // `${requestId}:${index}` — stable across reorder-free lifetimes
  requestId: SpawnRequestId;
  index: number; // 1-based position in its accepted plan
  step: PlanStep;
  state: FleetStepState;
  sessionId?: SessionId; // present once started
  afterKeys: string[];
  error?: AppError; // failed only
  /** Epoch ms the step became done or failed (FR-14a); never moves afterwards. Absent on a step that
   *  has not ended, and on one that ended before this field existed. A failed ticket step that runs
   *  again loses it (jira-epic-cohorte FR-9). */
  endedAt?: number;
  cohorte?: FleetStepCohorte; // a ticket step only
}

export interface FleetMeters {
  active: number; // slots in use: a ticket step whose PR is open holds none (jira-epic-cohorte FR-10)
  maxParallel: number;
  sessions: number; // live steps (FR-7 limit)
  maxSessions: number;
  tokensUsed: number;
  tokensPartial: boolean; // some child's counters were null (FR-17)
  tokenBudget: number;
  costUsd?: number; // present ⇔ the orchestrator conducts an epic (jira-epic-cohorte FR-12)
  costBudgetUsd?: number;
}

export interface FleetState {
  orchestratorId: SessionId;
  paused: boolean;
  pending?: SpawnPlan; // at most one (FR-7 pending) — memory-only, never persisted (FR-23)
  steps: FleetStep[]; // plan order, requests in acceptance order
  meters: FleetMeters; // memory-only, recomputed from children's RuntimeMetrics
}

// ---- requests ----
export interface OrchestratorIdInput {
  orchestratorId: SessionId;
}
export interface EditPlanInput {
  requestId: SpawnRequestId;
  steps: Omit<PlanStep, 'projectName' | 'modelLabel'>[]; // 1..32
}
export interface DecideInput {
  requestId: SpawnRequestId;
  decision: 'approve' | 'deny';
  reason?: string; // deny only, ≤ 500 chars
}
export interface StepInput {
  orchestratorId: SessionId;
  stepKey: string;
  acknowledgeUnmerged?: boolean; // startNow only, jira-epic-cohorte FR-43
}
export interface SetPausedInput {
  orchestratorId: SessionId;
  paused: boolean;
}
export interface SetLimitsInput {
  orchestratorId: SessionId;
  limits: OrchestratorLimits;
}

// ---- events ----
export type OrchestratorEvent = { type: 'fleet.update'; fleet: FleetState };

/** `detail.reason` of a CLI_CAPABILITY_DENIED from the orchestrator gate (with `step?: number`). */
export type GateDeniedReason =
  | 'notOrchestrator'
  | 'nested'
  | 'scope'
  | 'escalation'
  | 'model'
  | 'limit'
  | 'budget'
  | 'pending'
  | 'paused'
  | 'ticket'; // jira-epic-cohorte FR-27, first check; detail.why: TicketDeniedWhy

/** `detail.why` of a `ticket` refusal (jira-epic-cohorte FR-27). The whole plan is refused. */
export type TicketDeniedWhy = 'noEpic' | 'missing' | 'notInEpic' | 'excluded' | 'planned';

/** Mirrored, one per line, in the ErrorCode union of contract/error-code.ts. */
export type OrchestratorErrorCode =
  | 'ORCH_NOT_ORCHESTRATOR' // the id is not an orchestrator session
  | 'ORCH_REQUEST_NOT_PENDING' // edit/decide on a request that left awaitingApproval
  | 'ORCH_STEP_NOT_QUEUED' // startNow/drop on a non-queued step
  | 'ORCH_LIMIT_REACHED' // FR-16; detail: { limit: 'parallel' | 'budget' | 'cost' }
  | 'ORCH_STEP_HELD' // jira-epic-cohorte FR-43; detail: { hold: TicketHold | 'unmergedDependency' }
  | 'ORCH_STEP_NOT_FAILED'; // jira-epic-cohorte FR-43a: nothing to retry

export type { SpawnRequestState };
