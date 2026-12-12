// contract/orchestrator.ts — an Orchestrator session that spawns and steers other sessions.
// Spec: specs/orchestrator.md §5. Domain `orchestrator`; commands resolve to Result<T> and never
// reject; event stream `francois://orchestrator/event`. OrchestratorMarker and the SessionMeta
// fields (`parentId`, `orchestrator`) live in common.ts; SpawnRequestId / SpawnRequestState are
// cli-companion's and are imported, never redefined.

import type { AppError, PermissionMode, ProjectId, SessionId } from './common';
import type { SessionCreateInput } from './session-engine';
import type { SpawnRequestId, SpawnRequestState } from './cli-companion';

export interface OrchestratorLimits {
  maxParallel: number; // 1..8, default 4
  maxSessions: number; // 1..32, >= maxParallel, default 8
  tokenBudget: number; // 100_000..50_000_000, default 3_000_000
}

export interface ChildDefaults {
  modelId?: string; // omitted ⇒ each project's default
  permissionMode: PermissionMode; // default 'acceptEdits'; 'bypassPermissions' is the user's explicit choice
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
   *  has not ended, and on one that ended before this field existed. */
  endedAt?: number;
}

export interface FleetMeters {
  active: number;
  maxParallel: number;
  sessions: number; // live steps (FR-7 limit)
  maxSessions: number;
  tokensUsed: number;
  tokensPartial: boolean; // some child's counters were null (FR-17)
  tokenBudget: number;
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
  steps: Omit<PlanStep, 'projectName' | 'modelLabel'>[]; // 1..16
}
export interface DecideInput {
  requestId: SpawnRequestId;
  decision: 'approve' | 'deny';
  reason?: string; // deny only, ≤ 500 chars
}
export interface StepInput {
  orchestratorId: SessionId;
  stepKey: string;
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
  | 'paused';

/** Mirrored, one per line, in the ErrorCode union of contract/error-code.ts. */
export type OrchestratorErrorCode =
  | 'ORCH_NOT_ORCHESTRATOR' // the id is not an orchestrator session
  | 'ORCH_REQUEST_NOT_PENDING' // edit/decide on a request that left awaitingApproval
  | 'ORCH_STEP_NOT_QUEUED' // startNow/drop on a non-queued step
  | 'ORCH_LIMIT_REACHED'; // FR-16; detail: { limit: 'parallel' | 'budget' }

export type { SpawnRequestState };
