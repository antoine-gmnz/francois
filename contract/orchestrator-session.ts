// contract/orchestrator-session.ts — orchestrator-session (specs/orchestrator-session.md §5).
// An orchestrator is a claude-code session created with an OrchestratorConfig. It proposes a plan
// of child sessions over the `francois` CLI (`plan.propose`); the CORE owns the plan, spawns the
// approved steps and schedules dependencies. Guardrails are cooperative (not a security boundary).
//
// Tauri binding (CONVENTIONS.md): `francois:orchestrator:<verb>` → command `orchestrator_<verb>`;
// updates ride the shared session stream as the `orchestrator.update` SessionEvent member
// (contract/common.ts). Every command RESOLVES a Result<T>, never rejects.
//
// Additions elsewhere: SessionMeta.orchestrator? + SessionMeta.parentSessionId? + the
// `orchestrator.update` member (common.ts); SessionCreateInput.orchestrator? + parentSessionId?
// (session-engine.ts); the ORCHESTRATOR_* / PLAN_NOT_PENDING codes (error-code.ts).
// The CLI method types below (PlanPropose*, OrchestratorStatusParams) move into
// contract/cli-companion.ts once that file exists (cli-companion, branch feat/francois-cli).

/** Inclusive bounds the core validates (FR-1, FR-17). */
export const ORCHESTRATOR_MAX_PARALLEL = { min: 1, max: 16 } as const;
export const ORCHESTRATOR_MAX_SESSIONS = { min: 1, max: 64 } as const;
export const ORCHESTRATOR_MIN_TOKEN_BUDGET = 10_000;
export const ORCHESTRATOR_TEXT_MAX = 8000; // goal and brief, chars after trim
export const PLAN_STEP_NAME_PATTERN = '^[a-z0-9][a-z0-9._-]{0,63}$';

import type { SessionId, ProjectId, PermissionMode, Result } from './common';

export type PlanId = string; // uuid-v4

export interface OrchestratorLimits {
  maxParallel: number;        // integer 1..16
  maxSessions: number;        // integer 1..64, ≥ maxParallel
  tokenBudget: number | null; // integer ≥ 10_000, or null = no budget
}

export interface OrchestratorChildDefaults {
  model?: string;             // catalog id; absent = project default
  effort?: string;
  permissionMode?: PermissionMode; // absent = project default
  worktree: boolean;          // one worktree per child
  allowGit: boolean;
  baseRef?: string;           // worktree base; absent = project default base
}

export interface OrchestratorConfig {
  goal: string;               // 1..8000 chars after trim
  scope: ProjectId[];         // non-empty, unique
  limits: OrchestratorLimits;
  childDefaults: OrchestratorChildDefaults;
  askBeforeSpawn: boolean;
  allowNested: boolean;
}

/** What the orchestrator sends (CLI) — `project` is an id or exact name. */
export interface PlanStepInput {
  name: string;               // ^[a-z0-9][a-z0-9._-]{0,63}$, unique in plan
  project: string;
  brief: string;              // 1..8000 chars; the child's first prompt, verbatim
  branch?: string;            // worktree branch override
  model?: string;
  dependsOn?: number[];       // 1-based indices of EARLIER steps
}

export type PlanStepState =
  | 'draft'     // proposed, not decided
  | 'queued'    // approved, waiting for scheduling
  | 'spawned'   // child exists (sessionId set)
  | 'blocked'   // a dependency errored or was removed
  | 'failed'    // spawn failed (error set)
  | 'dropped';  // superseded plan or orchestrator removed

export interface PlanStep {
  index: number;              // 1-based, dense
  name: string;
  projectId: ProjectId;
  brief: string;
  branch?: string;
  model?: string;
  dependsOn: number[];
  state: PlanStepState;
  sessionId?: SessionId;      // set ⇔ state === 'spawned'
  error?: string;             // set ⇔ state === 'failed'
  argvPreview: string;        // exact `francois new …` equivalent, core-built
}

export type PlanState = 'proposed' | 'approved' | 'denied' | 'withdrawn';

export interface OrchestratorPlan {
  id: PlanId;
  state: PlanState;
  steps: PlanStep[];
  proposedAt: number;
  decidedAt?: number;
}

export interface OrchestratorState {
  sessionId: SessionId;       // the orchestrator
  plan: OrchestratorPlan | null; // latest plan only
  paused: boolean;
  tokensUsed: number;
  tokensPartial: boolean;
  budgetReached: boolean;
  spawnedTotal: number;       // children ever spawned (counts against maxSessions)
  liveChildren: number;
}

/** User edits on the draft cards; `index` is the NEW order. */
export interface PlanStepEdit extends PlanStepInput { project: ProjectId }

// ---- Tauri commands (domain `orchestrator`) — all resolve to Result<T>, never reject ----
// invoke('orchestrator_get',          { sessionId })                                  → Result<OrchestratorState>
// invoke('orchestrator_decide_plan',  { sessionId, planId, decision: 'approve'|'deny', steps?: PlanStepEdit[] }) → Result<OrchestratorState>
// invoke('orchestrator_start_step',   { sessionId, index })                           → Result<OrchestratorState>
// invoke('orchestrator_set_paused',   { sessionId, paused })                          → Result<OrchestratorState>
// invoke('orchestrator_update_limits',{ sessionId, limits: OrchestratorLimits })       → Result<OrchestratorState>
// invoke('orchestrator_stop_all',     { sessionId })                                  → Result<{ interrupted: SessionId[] }>
// Every command: unknown sessionId ⇒ SESSION_NOT_FOUND; not an orchestrator ⇒ INVALID_INPUT 'not an orchestrator'.

export type OrchestratorDecidePlanResult = Result<OrchestratorState>;

// ---- SessionEvent member (added to contract/common.ts) ----
// | { type: 'orchestrator.update'; state: OrchestratorState }
//   emitted on every change to plan, step states, paused, tokens, budget, live count.

// ---- CLI (added to contract/cli-companion.ts) ----
// CliRequest gains `caller?: SessionId`.
// CliMethod gains 'plan.propose' | 'orchestrator.status'.
export interface PlanProposeParams { steps: PlanStepInput[] }
export interface PlanProposeResult {
  decision: 'approved' | 'denied' | 'withdrawn';
  plan: OrchestratorPlan;     // as decided (user edits applied)
}
export interface OrchestratorStatusParams { session?: string } // SessionRef

export interface OrchestratorStopAllResult { interrupted: SessionId[] }

/** `AppError.detail` shapes for the orchestrator codes. */
export interface OrchestratorLimitDetail { limit: 'maxParallel' | 'maxSessions'; value: number }
export interface OrchestratorBudgetDetail { tokensUsed: number; tokenBudget: number }
export interface OrchestratorScopeDetail { project: string; step?: number }
export interface PlanNotPendingDetail { state: PlanState }
