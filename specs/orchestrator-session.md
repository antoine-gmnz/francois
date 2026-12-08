---
id: orchestrator-session
feature_id: orchestrator-session
title: Orchestrator session
status: blocked
branch: feat/orchestrator-session
created: 2026-12-08
depends_on: [cli-companion, session-engine, session-worktree, projects, durable-sessions, sessions-sidebar, notifications, permission-guardrails]
reviewed_base:
reviewed_digest:
design_files:
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=330-30603   # 60 · Orchestrator / Conducting
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=334-30777   # 61 · Spawn plan — approval
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-30944   # 62 · New orchestrator
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-31569   # L60
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-31928   # L61
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-32207   # L62
loop_pass: 1
loop_phase: build
---

# Orchestrator session

> **Builds on `cli-companion`** (branch `feat/francois-cli`, not merged when this was written):
> the local socket, `FRANCOIS_SESSION_ID` / `FRANCOIS_SOCKET` in every turn child,
> `SessionMeta.parentSessionId`, `session.create` with core-side default resolution, `wait`,
> and the roster's one-level child nesting (its FR-38–40) are **its** requirements, not this
> spec's. This feature cannot be built before that one lands.

## 1. Summary

An **orchestrator** is a Claude Code session created with a goal, a project scope, limits and child
defaults. It decomposes the goal into a **plan** of child sessions and proposes it with
`francois plan propose`. The user reviews the plan as editable draft cards, then approves it. On
approval the **core** spawns the steps, applies the limits, and starts a dependent step once the
steps it depends on are done. Children are ordinary sessions, nested under their orchestrator in the
roster. A child that needs a human goes to the user, never to the orchestrator. The orchestrator's
main pane is a **Conductor** (its own transcript and composer) beside a **Fleet** (one card per
plan step, with live state).

## 2. Goals & non-goals

- **Goals**
  - The orchestrator is a kind of session, fixed at creation, with a persisted configuration (`OrchestratorConfig`).
  - The core owns the plan: it proposes, gets a user decision, spawns the steps and schedules the dependencies.
  - The core enforces cooperative guardrails: limits, project scope, ask-before-spawn, approvals routed to the user, and nesting off by default.
  - Conductor/Fleet main pane, plan approval card, and the Orchestrator mode of the New task dialog.
- **Non-goals**
  - **A security boundary.** The guardrails key on the caller's `FRANCOIS_SESSION_ID`, which an agent can drop (`--no-parent`) or forge. That is deliberate: cli-companion settled that the socket is gated by OS permissions only. A hard boundary would be a new decision that supersedes that one.
  - Non-Claude-Code orchestrators. Children may use any runtime `session.create` accepts.
  - Merging, PR creation or result aggregation across children. The orchestrator does that through its own tools.
  - Editing a plan after approval. The orchestrator proposes a new plan instead (FR-12).
  - `francois mcp`.

## 3. User stories / flows

1. **Create.** Click `+` (or New task), switch the segment to **Orchestrator** and fill in the goal,
   name, scope chips, orchestrator model, the three limits, the child defaults and the three
   guardrail switches. Then `Start orchestrator` (⌘⏎). The session starts with the goal as its first
   prompt.
2. **Approve a plan.** The orchestrator runs `francois plan propose --file plan.json`, and that call
   blocks. The orchestrator moves to WAITING ON YOU with "Wants to spawn N sessions", and a
   notification fires. In the Fleet the steps appear as dashed draft cards. The user can edit a
   step (✎), drop one (✕ or ⌫ on the focused card), reorder them (drag), or add one. Then they click
   **Approve & spawn** (⌘⏎), **Edit plan** (focuses the first card) or **Deny**. Approving unblocks
   the call: steps without dependencies spawn at once, up to `maxParallel`.
3. **Conduct.** Fleet cards go live. A child that asks for approval shows **Allow / Deny** on its card and in
   WAITING ON YOU with `via release-0.47 · step 2`. The queued step `after 1 · 2` starts by itself
   when steps 1 and 2 are idle. **Start now** forces it. **Pause fleet** stops new spawns, and
   **Stop all** interrupts the orchestrator and every live child.
4. **Budget reached.** Further spawns are refused and the orchestrator goes to WAITING ON YOU with
   "Budget reached". Running children continue. Raising the budget from the Fleet header meter
   resumes scheduling.

## 4. Functional requirements

**Creation & configuration**

- **FR-1** `SessionCreateInput.orchestrator?: OrchestratorConfig`. When present, the core validates
  the following before creating anything (first failure wins):
  - `agentRuntime` must resolve to `'claude-code'`, else `INVALID_INPUT 'orchestrator requires claude-code'`.
  - `goal` must be non-empty after trimming, ≤ 8000 chars.
  - `scope` must be non-empty, and every id must exist (`PROJECT_NOT_FOUND`).
  - The limits must be in range (§5).
  - `childDefaults.model`, if set, must be in the catalog (`INVALID_INPUT`).
  - The input must not also carry `parentSessionId` (`INVALID_INPUT 'an orchestrator has no parent'`).
- **FR-2** The config is stored on `SessionMeta.orchestrator`, persisted with the session, and
  immutable except `limits`, which can only be changed through `orchestrator_updateLimits` (FR-17).
  A non-orchestrator session never gains or loses the field.
- **FR-3** Every turn of an orchestrator appends a core-owned system prompt. It states the role, the
  goal, the scope (project names and roots), the limits, the child defaults, the guardrails, and the
  `francois` verbs it may use, with `plan propose` documented as the only way to spawn when
  `askBeforeSpawn` is on. Its text never crosses IPC (decision 2026-08-23 · api).
- **FR-4** The goal is sent as the session's first message (`session_send`) right after creation.
  A send failure leaves the session, and the error surfaces as in New task.

**Plan**

- **FR-5** CLI method `plan.propose {steps: PlanStepInput[]}`. The caller is `CliRequest.caller`
  (FR-20); it must be an orchestrator, else `INVALID_INPUT 'not an orchestrator'`. Steps are
  validated in order, and the first failure is returned with `detail: {step: <1-based index>}`:
  - 1–`maxSessions` steps.
  - Each `name` is unique in the plan and matches `^[a-z0-9][a-z0-9._-]{0,63}$`.
  - `project` resolves by id, or else by exact name, and is in scope (`ORCHESTRATOR_OUT_OF_SCOPE`).
  - `brief` is non-empty, ≤ 8000 chars.
  - Each entry of `dependsOn` is the index of an *earlier* step (this rules out cycles).
  - `model`, if set, is in the catalog.
  - `branch`, if set, is a valid ref name.
  - The plan does not exceed the remaining session budget: `steps.length + spawnedSoFar ≤ maxSessions`, else `ORCHESTRATOR_LIMIT {limit:'maxSessions'}`.
- **FR-6** A valid proposal becomes `OrchestratorPlan{state:'proposed'}`. Each step is in state
  `draft` and gets its `argvPreview`: the exact `francois new …` line that spawns it, built by the
  core from the resolved inputs. The core emits `orchestrator.update`. At most one plan is
  `proposed` per orchestrator; a second proposal gets `INVALID_INPUT 'a plan is already pending'`.
- **FR-7** If `askBeforeSpawn` is false, the plan is approved immediately (FR-9) and the call
  returns at once.
- **FR-8** Otherwise the call blocks, with no timeout, until the plan is decided. It returns
  `PlanProposeResult` with `decision: 'approved' | 'denied' | 'withdrawn'`, plus the final plan as
  edited by the user. If the client disconnects, the core marks the plan `withdrawn`.
- **FR-9** `orchestrator_decidePlan {sessionId, planId, decision, steps?}`.
  - The plan must be `proposed`, else `PLAN_NOT_PENDING`.
  - On `approve`, `steps` (the user's edited list, if given) replaces the proposal and is
    re-validated as in FR-5 (decision 2026-08-24 · api: every key is validated before anything is
    written). Steps the user dropped are absent from the list. Indices are renumbered 1…n in the
    order given, and `dependsOn` is expressed in the new indices.
  - The plan becomes `approved` (steps `queued`) or `denied`. The pending `plan.propose` returns,
    and the scheduler runs (FR-10).

**Scheduling & spawning**

- **FR-10** The scheduler runs when a plan is approved, when a child's status changes, on
  `orchestrator_startStep`, on unpause and on a limits change. It walks the `queued` steps in index
  order and spawns a step when all of these hold:
  1. The orchestrator is not paused.
  2. The budget is not reached.
  3. The number of live children (`starting | running | awaiting_*`) is below `maxParallel`.
  4. Every step it depends on is `spawned` and its session is `idle`/`done` with an empty queue.

  If a dependency's session is `error` or removed, the dependent step becomes `blocked`.
- **FR-11** Spawning a step calls cli-companion's `session.create` core path (its FR-18) with these
  inputs:
  - `parentSessionId` is the orchestrator; `name` is the step name; `cwd` is the project root.
  - `prompt` is the brief, verbatim.
  - Each field resolves in this order: the step's value, else `childDefaults`, else the project default.
  - If `childDefaults.worktree` is true, the child gets a worktree on the step's `branch`, else on
    `orch/<orchestrator name>/<step name>`, based on `childDefaults.baseRef`, else the project's
    default base.

  On success the step becomes `spawned` with its `sessionId`. On failure the step becomes `failed`
  with the `AppError` message, and the scheduler moves on.
- **FR-12** A new `plan.propose` after a plan has been `approved` starts a new plan. Steps of the old
  plan that are not yet spawned become `dropped`, and spawned children are untouched. The Fleet shows
  only the latest plan; children spawned under an earlier plan stay in the roster.
- **FR-13** `orchestrator_startStep {sessionId, index}` spawns a `queued` or `blocked` step now. It
  ignores dependencies and pause, but not `maxParallel`, `maxSessions` or the budget (each refusal
  has its code, §5).

**Guardrails (cooperative, core-enforced)**

- **FR-14** cli-companion's `session.create`, when the resolved parent is an orchestrator:
  - with `askBeforeSpawn` on → `ORCHESTRATOR_PLAN_REQUIRED`;
  - otherwise the limits in FR-10 items 2–3, `maxSessions` and the scope apply, with their codes,
    and the child defaults are applied as in FR-11.
- **FR-15** cli-companion's `session.create`, when the resolved parent has itself an orchestrator
  parent whose `allowNested` is false → `ORCHESTRATOR_NESTING_OFF`.
- **FR-16** `permission.decide` and `question.answer` over the socket, when `caller` is an
  orchestrator and the target session's `parentSessionId` is that orchestrator →
  `ORCHESTRATOR_CANNOT_DECIDE`. The UI path (`permissions_decide`) is unaffected.
- **FR-17** Budget accounting.
  - `tokensUsed` is the sum of input and output tokens, as reported by each completed turn, over the
    orchestrator and every session whose `parentSessionId` is the orchestrator. A turn that reports
    no usage counts nothing and sets `tokensPartial: true`.
  - When `tokenBudget` is non-null and `tokensUsed ≥ tokenBudget`, `budgetReached` becomes true and
    an `orchestrator.update` is emitted. While it is true, spawns are refused with
    `ORCHESTRATOR_BUDGET_REACHED` and running sessions are not interrupted.
  - `orchestrator_updateLimits` can raise any limit. Lowering one below current usage is accepted:
    it stops new spawns and never stops running ones (decision 2026-08-19 · ui).
- **FR-18** `orchestrator_setPaused {sessionId, paused}` sets `paused`. `orchestrator_stopAll`
  interrupts the orchestrator and every live child (same path as `session_interrupt`), sets
  `paused: true`, and returns the ids it interrupted.
- **FR-19** A child stays an ordinary session. Removing the orchestrator leaves its children alone
  (cli-companion FR-23). Its unspawned steps become `dropped`, and its plan record is deleted with it.

**CLI additions** (edits `contract/cli-companion.ts` in place — decision 2026-08-04 · api)

- **FR-20** `CliRequest.caller?: SessionId`. The Node client sets it from `$FRANCOIS_SESSION_ID` on
  every request. The core resolves it against live sessions only; a value that does not resolve
  counts as no caller.
- **FR-21** New `CliMethod`s:
  - `plan.propose` (FR-5);
  - `orchestrator.status {session?}` returns `OrchestratorState`. Without `session` it uses the
    caller, which must be an orchestrator; if it is not, the call fails with
    `INVALID_INPUT 'not an orchestrator'`.

  Verbs:
  - `francois plan propose --file <path|->` prints the decision. Exit codes: `0` approved,
    `6` denied, `7` withdrawn, `2` error. `--json` prints the `PlanProposeResult`.
  - `francois plan status [<ref>]` prints one line per step: `<index> <name> <state> <session-short|->`.

**Frontend**

- **FR-22** For an orchestrator session, the main pane renders the **Conductor / Fleet** split
  (§8) instead of the plain transcript. The session panel starts closed and `]` still opens it.
  Other tabs (DIFF, SHELL, …) are unchanged.
- **FR-23** Roster (adds to cli-companion FR-38–40):
  - The orchestrator row has the `flow` glyph, and its meta line reads `Conducting N sessions` plus
    `· K needs you` when K > 0.
  - An orchestrator with a `proposed` plan, or with `budgetReached`, renders in WAITING ON YOU
    (meta `Wants to spawn N sessions` / `Budget reached`), whatever its `status`.
  - A child's approval card and its row carry `via <orchestrator> · step <index>`.
- **FR-24** Notifications and audio cues treat "plan proposed" and "budget reached" as the
  *blocked on you* class, through the shared trigger source (decision 2026-08-17 · surfaces).
- **FR-25** The New task dialog gets a `Session | Orchestrator` segment. Orchestrator mode shows the
  fields in §8 and calls `session_create` with `orchestrator`. The defaults are: scope = the
  current project; limits 4 / 8 / no budget; child defaults are the project's, with
  `worktree: true`; guardrails `askBeforeSpawn: true`, `allowNested: false`.

## 5. API contract

New file `contract/orchestrator-session.ts`. New domain `orchestrator`, added to CONVENTIONS.md
§Domains. It also adds to `contract/common.ts` (`SessionMeta.orchestrator?`, a new `SessionEvent`
member), to `contract/session-engine.ts` (`SessionCreateInput.orchestrator?`), to
`contract/cli-companion.ts` (FR-20/21) and to `contract/error-code.ts`.

```ts
// contract/orchestrator-session.ts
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
// invoke('orchestrator_decidePlan',   { sessionId, planId, decision: 'approve'|'deny', steps?: PlanStepEdit[] }) → Result<OrchestratorState>
// invoke('orchestrator_startStep',    { sessionId, index })                           → Result<OrchestratorState>
// invoke('orchestrator_setPaused',    { sessionId, paused })                          → Result<OrchestratorState>
// invoke('orchestrator_updateLimits', { sessionId, limits: OrchestratorLimits })       → Result<OrchestratorState>
// invoke('orchestrator_stopAll',      { sessionId })                                  → Result<{ interrupted: SessionId[] }>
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
```

**Additions to `contract/common.ts`**: `SessionMeta.orchestrator?: OrchestratorConfig` (set only
at creation; only `limits` can change, via FR-17).
**Addition to `SessionCreateInput`**: `orchestrator?: OrchestratorConfig`.

**New `ErrorCode`s** (`contract/error-code.ts`, comment `// orchestrator-session`):

| Code | When | `detail` |
|---|---|---|
| `ORCHESTRATOR_PLAN_REQUIRED` | FR-14: direct spawn while `askBeforeSpawn` | — |
| `ORCHESTRATOR_LIMIT` | parallel / total limit hit | `{ limit: 'maxParallel' \| 'maxSessions', value }` |
| `ORCHESTRATOR_BUDGET_REACHED` | FR-17 | `{ tokensUsed, tokenBudget }` |
| `ORCHESTRATOR_OUT_OF_SCOPE` | project not in scope | `{ project, step? }` |
| `ORCHESTRATOR_NESTING_OFF` | FR-15 | — |
| `ORCHESTRATOR_CANNOT_DECIDE` | FR-16 | `{ session }` |
| `PLAN_NOT_PENDING` | decide on a non-`proposed` plan | `{ state }` |

## 6. Data & state

- **Core**
  - `OrchestratorConfig` lives on the durable session record.
  - Each orchestrator has a `<session>.orchestrator.json` sidecar beside the transcript. It holds
    `{plan, paused, tokensUsed, tokensPartial, spawnedTotal}`. It is written on every change and
    deleted with the session.
  - The scheduler state (`liveChildren`, `budgetReached`) is derived from the sidecar and the
    children's live meta, never stored separately.
  - A pending `plan.propose` connection is held in memory, keyed by orchestrator id.
- **On relaunch**: every orchestrator loads with `paused: true`, and a plan that was `proposed`
  becomes `withdrawn` (its CLI call died with the app). Nothing spawns until the user unpauses.
- **Frontend**: an `orchestratorStore` (zustand), keyed by session id, fed by `orchestrator_get` on
  first view and by `orchestrator.update` through the single event router
  (decision 2026-08-17 · surfaces). The draft-card edits are local component state until **Approve**.

## 7. Edge cases & errors

| Case | Behaviour |
|---|---|
| Orchestrator spawns with `--no-parent` / a forged env | Not prevented (non-goal); the child is unparented and outside the Fleet |
| Child removed by the user | Its step stays `spawned` and the card shows "removed"; dependents become `blocked` |
| Dependency step `failed` | Dependents become `blocked`; **Start now** remains |
| User denies | The CLI call exits 6; the Fleet shows the denied plan greyed with "Denied" until the next proposal |
| Second `plan.propose` while one is pending | `INVALID_INPUT 'a plan is already pending'` |
| `plan propose` client killed (orchestrator turn interrupted) | Plan becomes `withdrawn`; the draft cards disappear with the note "Withdrawn" |
| Project in scope removed from the registry | Its unspawned steps become `failed` (`PROJECT_NOT_FOUND`) when scheduled |
| Worktree branch already in use | Step `failed` with the `WORKTREE_BRANCH_IN_USE` message; nothing is retried |
| Orchestrator's own runtime switched away from claude-code | Refused: `INVALID_INPUT 'orchestrator requires claude-code'` from the settings verb |
| `maxSessions` lowered below `spawnedTotal` | Accepted; queued steps stay queued with the meter over limit (FR-17) |

## 8. Design brief

The source is Figma *Redesign · Graphite & Signal*, frames 60–62 and their light twins L60–L62.
The note `335:32369` holds the rationale.
- **60 · Conducting**: the main column has no session panel.
  - Header: name, an `Orchestrator` tag with the `flow` glyph, a state chip (`Conducting · N sessions · mm:ss`), `Pause fleet`, `Stop all`.
  - **Conductor** column, 452px wide with a `line/subtle` rule on its right: a `CONDUCTOR` label row, the transcript (spawn rows, the CLI hint line, the "routed to you" notice), and the composer (`Steer the orchestrator…`).
  - **Fleet**: a header with state counts and the `Parallel` / `Tokens` meters, then numbered step cards. Each card shows its state glyph, the name, project · branch, a time, the brief, an activity box, a diff and context foot, and `Open` / `Review` / inline `Allow·Deny`. A queued step is a dashed outline with an `after i · j` chip and `Start now`.
- **61 · Plan approval**: the header chip turns violet (`Waiting on you · plan of N`).
  - Conductor: the approval card has a title, a summary, chips (Model, Permissions, Parallel, Budget, Git), an argv preview, and `Approve & spawn ⌘⏎` · `Edit plan` · `Deny`.
  - Fleet: `PROPOSED PLAN`, dashed draft cards with ✎ and ✕, chips (Project, worktree, Model), and `Add a session to the plan`.
- **62 · New orchestrator**: the `Session | Orchestrator` segment, the goal, the name, scope chips, the orchestrator model, three limit steppers, child default chips, three guardrail switches, and `Start orchestrator`.
- Colour carries state only: cyan for running, violet for blocked on you, green for done, dashed for queued or draft.

> full brief: specs/design/orchestrator-session.md

## 9. Acceptance criteria

- [ ] Creating an orchestrator with a non-claude-code runtime, an empty scope, or out-of-range limits fails with the specified code, and nothing is created. (FR-1)
- [ ] The orchestrator's first turn carries the core system prompt; the text is absent from every IPC payload. (FR-3)
- [ ] `francois plan propose` from the orchestrator blocks, the roster shows it in WAITING ON YOU, and a notification fires. Approve returns exit 0 and spawns the dependency-free steps up to `maxParallel`. (FR-5–9, FR-23, FR-24)
- [ ] User edits (drop, reorder, rename, brief) are what get spawned. (FR-9)
- [ ] A step `after 1 · 2` starts once 1 and 2 are idle. It becomes `blocked` if either errors, and **Start now** spawns it. (FR-10, FR-13)
- [ ] With `askBeforeSpawn` on, a direct `francois new` from the orchestrator fails with `ORCHESTRATOR_PLAN_REQUIRED`. With it off, the limits and scope codes fire. (FR-14)
- [ ] `francois approve <child>` from the orchestrator fails with `ORCHESTRATOR_CANNOT_DECIDE`; the same approval from the UI works. (FR-16)
- [ ] Budget reached: spawns are refused and running children continue. Raising the budget resumes scheduling. (FR-17)
- [ ] Pause stops scheduling. Stop all interrupts the orchestrator and its live children and pauses the fleet. (FR-18)
- [ ] After a relaunch the orchestrator is paused and a pending plan is withdrawn. (§6)
- [ ] Frames 60–62 and L60–L62 match in both themes. (FR-22, FR-23, FR-25)

## Remediation

(Empty until a review returns findings.)
