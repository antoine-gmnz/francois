---
id: orchestrator
feature_id: orchestrator
title: Orchestrator — a session that spawns and steers other sessions
status: frozen
migrations: true
branch: feat/orchestrator
created: 2026-12-09
depends_on: [cli-companion, session-engine, session-worktree, projects, durable-sessions, permission-guardrails, sessions-sidebar, notifications, session-brake, session-settings-sheet, multi-account, wsl-filesystem]
reviewed_base:
reviewed_digest:
design_files:
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-32369 — Note · Orchestrator session"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=330-30603 (light L60 335-31569) — 60 · Orchestrator / Conducting"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=334-30777 (light L61 335-31928) — 61 · Orchestrator / Spawn plan — approval"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-30944 (light L62 335-32207) — 62 · Orchestrator / New orchestrator"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=356-35614 — 63 · Orchestrator / Conducting — calm (supersedes 60's Fleet cards and Conductor spawn table)"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=356-35973 — 64 · Orchestrator / New orchestrator — bypass"
---

# Orchestrator — a session that spawns and steers other sessions

> **Status: frozen (2026-12-09)**, from Jira FRAN-15 (epic FRAN-10). It builds on
> `cli-companion` (frozen the same day): this spec replaces that spec's `DenyAllGate` and imports
> its wire types. Settled with Antoine: **one spec** (no fleet split), **no merge path**, **a step
> is done when its first turn ends clean**, **the orchestrator runs in `default` mode with
> `francois` calls auto-allowed**. §10 records the rest, decided at the freeze.

## 1. Summary

An **orchestrator** is a Claude Code session whose job is to split a goal into child sessions and
watch them. It never edits code itself: it reads the projects in its scope, proposes a plan by
running `francois session spawn --plan …` from its Bash tool, and waits on the result with
`francois session wait`. Every spawn arrives at the core through `cli-companion`'s socket with the
caller's identity, and **this spec's `OrchestratorGate` decides**: scope, limits, token budget,
child defaults, and approval by default ("Ask before spawning", Figma 61). Children are ordinary
sessions with a `parentId`. They nest under their orchestrator in the roster, and when one is
blocked its approval goes to *Needs you* like any other session's. **The orchestrator can never
answer one.** The orchestrator's main pane splits into the **Conductor** (its own transcript and
composer) and the **Fleet** (one card per step, in plan order, with live state, dependencies,
`Start now`, `Pause fleet` and `Stop all`).

## 2. Goals & non-goals

- **Goals**
  - The **Orchestrator** session kind, created from a **New task** modal with a `Session |
    Orchestrator` toggle (Figma 62). The modal sets the goal, name, scope, model, limits, child
    defaults and three toggles.
  - `OrchestratorGate`, the real `SpawnGate` (cli-companion §5.2): policy, approval, queueing with
    `after`, and child creation. *Let sessions spawn sessions* ships as a disabled switch
    marked *not yet*, so the tree stays one level deep (§10.3).
  - A plan approval card with the canonical argv. **Approve / Edit plan / Deny**, where Edit plan
    lets you edit, reorder, drop and add steps (Figma 61).
  - `SessionMeta.parentId`, roster nesting, and the `via <orchestrator> · step N` line (Figma 60).
  - The Conductor + Fleet main pane, with meters for parallel slots and tokens (Figma 60).
  - Refusing a WSL-runtime orchestrator, worded as *not yet*.
- **Non-goals**
  - **Merging.** No verb, gate step or button merges anything. Children commit in their own
    worktrees. Pushing and merging are ordinary `git`/`gh` tool calls, and with the default
    *Git ask* they wait for you. Merging stays in the Changes/GitHub views.
  - **Answering approvals or questions from the orchestrator.** cli-companion §2 already forbids
    it on the wire, and this spec adds no other path.
  - Orchestrators on a non–Claude Code runtime (Codex, Grok, the OpenAI loop). They can be
    **children**, but not orchestrators *yet*.
  - Cross-orchestrator scheduling, saved plan templates, re-planning a step after it fails
    automatically, and a fleet view outside the orchestrator's own pane (Overview is unchanged).

## 3. User stories / flows

1. **Create.** `n` / `+` opens the modal, now titled **New task**, and you flip the header
   segment to **Orchestrator**. You type the goal, a name (`release-0.47`), pick scope chips (orbit, docs, infra) and keep the
   defaults (4 parallel · 8 sessions · 3M tokens · Sonnet 5 · accept edits · own worktree each ·
   Git ask · base main). Then you press **Start orchestrator** or `⌘⏎`. The session appears in RUNNING,
   tagged *Orchestrator*, and its goal is sent as the first turn.
2. **Plan.** The orchestrator reads the code and pipes a JSON plan through a quoted heredoc
   (`francois session spawn --plan - <<'PLAN' … PLAN`, FR-5b), with no approval needed for the call itself. With
   *Ask before spawning* on, the core parks the request. The roster row moves to NEEDS YOU
   (*Wants to spawn 5 sessions*), a notification fires, and the main pane shows the plan card in
   the Conductor plus PROPOSED PLAN on the right.
3. **Review.** You edit step 3's task, drop a step, drag step 5 up, add one, and click
   **Approve & spawn** (`⌘⏎`). Or you click **Deny**, which asks for an optional reason. The
   orchestrator's `session wait --request` returns `accepted` or `denied`.
4. **Conduct.** The steps without `after` start, up to *Max in parallel*. The rest show as dashed
   `queued` cards (`after 1 · 2`). Children appear nested under the orchestrator. When a child
   asks to `git push`, it goes to NEEDS YOU with *via release-0.47 · step 2*. You answer it inline
   from the roster or its Fleet card. When steps 1 and 2 finish their first turns, step 5 starts.
5. **Steer.** You type into the Conductor's composer (*Steer the orchestrator…*). **Start now**
   on a queued card starts it ignoring `after`. **Pause fleet** holds the queue, and **Stop
   all** brakes every running turn in the tree and pauses.

## 4. Functional requirements

**Session kind & creation**

- **FR-1 Kind.** A session is an orchestrator iff `SessionMeta.orchestrator` (a small marker: scope ids only) is present; the full `OrchestratorConfig` is fetched by id (`orchestrator_config`), never inlined in `SessionMeta` or an event (decision 2026-08-25). It is
  set at creation and never added, removed or edited afterwards, except for the three limits
  (FR-27).
- **FR-2 `orchestrator_create`.** It validates every field before writing anything. `goal` must
  be 1–32 KiB, `name` must be non-empty and unique among live sessions, and `scope` must hold
  1–16 known project ids. Limits are `maxParallel` 1–8, `maxSessions` 1–32 with
  `maxSessions ≥ maxParallel`, and `tokenBudget` 100 000–50 000 000. The account must be a
  Claude Code account. `childDefaults.permissionMode` may be any known mode, `bypassPermissions`
  included (amendment 2026-12-10: the user picks it in the modal and is accountable for it; Figma 64).
  `runtime: 'wsl'` returns `INVALID_INPUT 'an orchestrator cannot run under WSL yet'`. Any
  failure returns `INVALID_INPUT` with `detail: { field }`.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* An epic orchestrator is created by
  `jira_epic_start`, with the same checks on what it passes. `orchestrator_create` refuses
  `config.epic`.
- **FR-3 Where it runs.** Its `cwd` is a scratch directory the core creates,
  `<appDataDir>/orchestrators/<sessionId>/`, which is empty and outside every repository. Each
  turn gets `--add-dir <root>` for every scope project's root, so it can read code. *(Its
  permission mode is `auto` since the 2026-12-13 amendment below, which supersedes `default` in
  what follows.)* It has no
  profile, no `systemPrompt` replace, and `allowGit: false`. Each turn passes
  **`--permission-mode default` explicitly**, so the user's `defaultMode` (for example
  `acceptEdits`) never applies. It also passes `--disallowedTools Edit MultiEdit Write
  NotebookEdit PowerShell`, so the orchestrator has **no file-editing tool at all**, and
  Bash is its only shell. The FR-5 grammar is Bash-only. Bash calls other than
  FR-5's still follow the user's own allow rules. That is the honest limit of *never edits*:
  it cannot edit through a tool, and every other shell command asks unless the user pre-allowed
  it.
- **FR-4 Orchestrator prompt** *(content extended 2026-12-13, see the amendment)*. Every turn gets `--append-system-prompt` with a core-authored text
  covering the goal, the scope (names and roots), the limits, the CLI verbs and the rule
  *propose a plan, wait, report — never edit*. The text lives in the core only, and no IPC
  payload or event carries it. The goal is then sent as the first user turn.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* For an epic, the block adds the keys
  and summaries of its tickets and the rule *propose an order, one step per ticket, nothing else*. No
  other Jira text enters it: the rest is in the first message. `config.goal` is a fixed sentence
  naming the epic.
  *(Amended 2026-12-14, FRAN-106.)* The plan part of the CLI reference (example plan, step fields,
  defaults) has an epic version, made of ticket steps (`jira-epic-cohorte` FR-26a).
- **FR-5 `francois` auto-allow.** For orchestrator sessions only, the permission control channel
  auto-approves a `Bash` request in exactly two shapes:
  - **(a) a single companion invocation.** The trimmed command's first word is `francois` and
    its second word is one of `version`, `sessions`, `agents` or `session`. The command
    contains no `;`, `&`, `|`, `` ` ``, `$(`, `>`, `<` or newline, and it is tokenized with
    POSIX shell-word rules.
  - **(b) the plan heredoc.** The first line is exactly
    `francois session spawn --plan - [--parent <word>] [--json] <<'<TAG>'` with a **quoted**
    tag, so the shell expands nothing. The last line is exactly `<TAG>`, and the body between
    them is anything.

  Every other `francois` verb (`ext install`, anything forwarded to the app) and every other
  tool request follows the normal flow. Auto-approved calls appear in the transcript like any
  tool row.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* The grammar is unchanged, and no
  `cohorte` command enters it. An **epic** orchestrator also runs without the user's own permission
  rules, hooks and `defaultMode` (D8). FR-3's *Bash calls still follow the user's own allow rules*
  stays true for every other orchestrator.
  *(Amended 2026-12-14, FRAN-106.)* It runs in `auto` like them, so the classifier judges its other
  commands, under the `--settings` rules of the 2026-12-13 amendment.

**The gate (replaces `DenyAllGate`)**

- **FR-6 Who may spawn.** Only an orchestrator may spawn. A caller with a `parentId` (any
  orchestrator's child) gets `CLI_CAPABILITY_DENIED` with `detail.reason: 'nested'`. Any other
  session gets `detail.reason: 'notOrchestrator'`. The tree is one level deep in v1.
- **FR-7 Policy checks.** The gate checks the whole request before parking or creating anything.
  The first failure refuses the entire request with `CLI_CAPABILITY_DENIED`,
  `detail: { reason, step? }`. The checks run **in the order listed below, each across every
  step in plan order**, and the first failure wins (§10.7). The checks are:
  - **`scope`**: `step.project` must resolve to a scope project, by id or by name
    (case-insensitive). An omitted `project` is allowed only when the scope holds exactly one
    project.
  - **`escalation`**: no step may ask for `permissionMode: 'bypassPermissions'` unless
    `childDefaults.permissionMode` is already `bypassPermissions` (amendment 2026-12-10).
  - **`model`**: `step.model` must not be unknown to the child's account catalog.
  - **`limit`**: live steps plus the new ones must not exceed `maxSessions`. Live steps are
    started, done or queued; dropped and failed steps don't count.
  - **`budget`**: `tokensUsed` must be below `tokenBudget`.
  - **`pending`**: no other request from the same orchestrator may already be `awaitingApproval`.
  - **`paused`**: the fleet must not be paused.

  After the policy checks and FR-8 resolution, a **branch shape check** runs on every worktree
  step's resolved branch (agent-supplied or the default `orch/…/<step>`): it must satisfy
  `git check-ref-format --branch` (no `..`; no ASCII control character, space, `~ ^ : ? * [ \`;
  no leading or trailing `/`, no `//`; no component starting with `.` or ending in `.lock`; no
  `@{`; not `@`; no trailing `.`; and no leading `-`) and be unique within the plan. A failure is
  `INVALID_INPUT` with `detail: { step, field: 'branch' }` — a shape error, not a
  `GateDeniedReason` — and the whole request is refused with nothing parked (§10.8).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* A new check, **`ticket`**, runs first:
  the step's ticket is not in the epic, is excluded or not chosen, is already planned, is missing
  from an epic's plan, or sits in a plan that has no epic (`detail.why`). `escalation` and `model`
  skip ticket steps. The branch shape check too: a ticket step has no branch of ours.
- **FR-8 Resolution.** Each accepted step resolves against `childDefaults`: `model ?? defaults.modelId ??
  project default`, `permissionMode ?? defaults.permissionMode`,
  `worktree ?? defaults.worktree`, `baseRef ?? defaults.baseRef ?? project default branch`, and
  `branch ?? orch/<orchestrator name>/<step name>`. The resolved values are what the
  card shows and what FR-12 creates.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* A ticket step resolves nothing but its
  project, taken from the epic. Model, permission mode, worktree, branch and base are cohorte's, and
  `childDefaults` does not apply.
- **FR-9 Approval.** With `askBeforeSpawning: true`, the request is parked as
  `awaitingApproval` and the gate emits `plan.update`. With it off, the request goes straight to
  FR-12.
- **FR-10 Edit plan.** `orchestrator_editPlan` replaces the pending plan's steps wholesale. The
  core runs cli-companion FR-22's shape checks and FR-7's policy checks on **every** step before
  writing, and any failure rejects the whole edit. `after` holds indexes into the **new** order.
  The frontend remaps them on reorder and strips a dropped step from its dependents. The core
  rejects a dangling or forward reference. FR-7's branch shape check runs on the edited plan
  too, and a failure (`INVALID_INPUT { step, field: 'branch' }`) leaves the pending plan
  unchanged. An edited plan re-renders its argv (FR-11).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-7.)* On a ticket step the user edits the
  name, the order and `after`, drops it, or adds a takeable ticket of the epic. The `ticket` check
  runs again on the whole edit. An edited plan holds 1 to 32 steps, like a submitted one.
- **FR-11 Canonical argv.** The card shows the plan as a `francois` command line. It is rendered
  by the core from the **resolved** request, never echoed from what the agent typed:
  `francois session spawn --parent <name>` followed by the flags whose value is identical across
  all steps (`--worktree`, `--model <m>`, `--permission <p>` or `--accept-edits`,
  `--base-ref <r>`), then `×N` when N > 1. Values that differ per step appear only on the step
  cards.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* For an epic: `francois session spawn
  --parent <name> --tickets <KEY>,<KEY>,…`, in plan order. It is a rendering, like `×N`: the CLI has
  no such flag.
- **FR-12 Accept.** On approval, or right away when FR-9 doesn't park, the request becomes
  `accepted`. Steps with no unmet `after` start, up to `maxParallel` active steps. The others are
  `queued: true`. A step starts by creating its child through session-engine's own create path,
  with:
  - name = step name;
  - `parentId` = the caller;
  - `projectId`;
  - `cwd` = the project root, or a worktree (`WorktreeCreateOptions { branch, baseRef }`);
  - the resolved model and mode;
  - `allowGit = childDefaults.allowGit`;
  - the account = the project's default.

  The task is then sent as its first turn. If creation fails (for example
  `WORKTREE_BRANCH_IN_USE`), that step becomes `failed` with the error, and the other steps are
  unaffected.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-4.)* Accepting an epic's plan files every
  ticket in cohorte first. A ticket step then starts through the driver (`git fetch origin`, `cohorte
  take`, host session) and no task is sent. A failed start leaves it **queued with the reason**, not
  `failed`.
- **FR-13 Deny.** `orchestrator_decide { decision: 'deny', reason? }` sets the request to
  `denied` with that reason. Nothing is created. The CLI then exits 3 (cli-companion FR-29).
- **FR-14 Active, done, failed.** A started step is *active* while its child's **first turn**
  is in flight (`isBusyStatus`, including the parked approval and question states). The step is
  **done** when that turn settles with the child in `idle` or `done`. It is **failed** when the
  turn settles in `error`, or when the child is removed first. Later turns on the same child, the
  user continuing the conversation, never change the step's state.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-3.)* Session steps only. A ticket step is a
  projection of its cohorte feature (`jira-epic-cohorte` §4.3): *done* when its PR is merged, and
  never moved by a turn of its host.
- **FR-14a End date** *(added 2026-12-12, FRAN-89).* A step that becomes `done` or `failed` is
  dated: `FleetStep.endedAt`, epoch ms, set by the core in the same transition and persisted with
  the fleet. It covers every way a step ends: the first turn settling, a creation that failed, a
  child removed, a turn that did not survive a restart. The date never moves afterwards, whatever
  the child's session does next, and clearing a failed step (FR-16) keeps it. It is absent on a
  `queued` or `active` step, on a step dropped from the queue, and on a step that ended before
  this field existed: such a fleet loads unchanged, and no date is made up for it.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-3.)* *The date never moves* holds for
  session steps and for a *done* ticket step. A **failed** ticket step whose feature runs again goes
  back to `active` and loses its date.
- **FR-15 Queue.** Whenever a step becomes done, the fleet resumes, or a slot frees up, the core
  starts queued steps in plan order. A step starts only when all of its `after` steps are done,
  fewer than `maxParallel` steps are active, the fleet isn't paused, and the budget isn't
  exhausted. A failed dependency leaves its dependents queued and never auto-drops them.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-3.)* *Active* here means *holds a slot*: a
  ticket step whose PR is open holds none. A ticket step also needs its CP0, and a cost under the
  limit when there is one.
- **FR-16 Start now.** `orchestrator_startNow { orchestratorId, stepKey }` starts a queued step
  and ignores its `after`. It still respects `maxParallel` and the budget. When either is reached
  it returns `ORCH_LIMIT_REACHED`, `detail: { limit: 'parallel' | 'budget' }`, and the step stays
  queued. `orchestrator_dropStep` drops a queued step, or clears a failed one off the fleet
  (§10.11).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-8.)* On a ticket step, *Start now* also
  needs the CP0 done (`ORCH_STEP_HELD`). When a dependency is not merged the ticket starts **without
  it**: the card says so and asks for a second click, and the core refuses the start without
  `acknowledgeUnmerged`. `limit` gains `cost`.
  *(Amended 2026-12-14, FRAN-106, EP-8.)* A failed ticket step whose feature failed can be **retried**
  with `orchestrator_retryStep` (`jira-epic-cohorte` FR-43a): a start, under the same two limits.
- **FR-17 Token budget.** `tokensUsed` is the sum, over every child in the tree, of cumulative
  `RuntimeMetrics.inputTokens + outputTokens`. Cache reads and writes don't count: they would
  swamp a budget the user reads as "work done". A `null` counter counts as 0 and sets
  `tokensPartial: true`. Once the budget is reached, new requests are refused (FR-7 `budget`) and
  queued steps don't start. **Running children are never stopped** by the budget.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-3.)* cohorte reports dollars, not tokens.
  An epic's fleet has its own optional limit, `limits.costBudgetUsd`, which holds the queue. Its
  token budget counts the orchestrator's and the hosts' own turns, refuses new plans, and does not
  hold the queue.
- **FR-18 Pause / Stop all.** `orchestrator_setPaused` holds or releases the queue, and running
  children continue either way. `orchestrator_stopAll` brakes the orchestrator's turn and every
  busy child's turn through `session-brake`, then pauses the fleet.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-9.)* *Stop all* on an epic also sends
  `autopilot --pause` to each running drive, when cohorte has it (≥ 4.3), and says which ones it
  could not pause. *Resume* releases the queue only.

**Children, roster, attention**

- **FR-19 `parentId`.** `SessionMeta.parentId` is set at creation by FR-12 only and persisted. It
  makes `francois sessions --parent` work (cli-companion FR-16).
- **FR-20 Roster placement** *(amended 2026-12-11, FRAN-70 — supersedes "a child stays in its own
  state band", 2026-08-20).* An orchestrator is a card, and its fleet is a **tree** under it: one
  line per non-dropped step in plan order, with its state, its name and its clock, `needs you`,
  `done 6m`, `after 1, 2`, `blocked` or `failed`. Its children leave their own state bands for that
  tree. Exception: a child in NEEDS YOU (an approval, a question, a failure) **also** keeps its full
  card there, with the line `via <orchestrator> · step <n>`. A conducting orchestrator (an active
  step, or a child whose turn is live) reads RUNNING between its own turns. When the orchestrator is
  not painted (filtered out, or ARCHIVED), its children stay in their own bands with the `via` line.
  A child whose orchestrator was removed renders as an ordinary top-level row.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-8.)* A host's line reads its cohorte stage,
  and its state follows the feature. It sits in this tree, not under its ticket (jira-tickets FR-25).
  A step still queued has a line too, as today.
- **FR-21 Orchestrator attention.** An orchestrator with a pending plan counts as **needs you**.
  It sits in NEEDS YOU with *Wants to spawn N sessions*, and notifications and audio cues fire
  through the one trigger source (decision 2026-08-17). That source also consumes
  `fleet.update` and derives "a plan became pending" there, so no component opens a listener of
  its own. Its status pill reads
  *Waiting on you · plan of N*. While steps are active the pill reads *Conducting · N sessions ·
  elapsed*. A child's own approval never changes the orchestrator's band.
  *(Amended 2026-12-11, FRAN-71.)* In the roster only, a spent token budget also puts the
  orchestrator in NEEDS YOU while a step is active or queued (*Budget reached — new spawns paused*).
  The app-wide badge, the notification and its cue still follow the pending plan alone.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-8.)* An epic orchestrator also needs you
  while a ticket could start but for its CP0: *N tickets wait for your yes*.
- **FR-22 Approvals come to you.** A child's approvals and questions use permission-guardrails and
  session-questions unchanged. The Fleet card and the roster row offer the same inline
  **Allow / Deny** as any NEEDS YOU row. The modal shows this toggle **on and locked**, and no
  field stores it.
- **FR-22a Waiting since** *(added 2026-12-12, FRAN-89).* For any session, orchestrated or not, the
  app knows since when it waits on the user: epoch ms, set when it enters `awaiting_approval` or
  `awaiting_input`, cleared as soon as it is in neither. Going straight from one to the other (an
  approval answered while a question was already parked behind it) is one wait and keeps its
  start. Two waits separated by any other status have two starts. When the start is unknown (§6),
  a surface says that the session waits and shows no duration.

**Persistence & lifecycle**

- **FR-23 Persisted.** The orchestrator config, `parentId` and the fleet's accepted steps (with
  their states and session ids) persist with the orchestrator session (durable-sessions). A
  **pending** request is live-only and simply vanishes on restart (decision 2026-09-21
  *requests*). The orchestrator's in-flight `session wait` loses its connection, and its next
  CLI call with the old token gets `CLI_CALLER_INVALID` (cli-companion §7.3). Its next turn
  re-plans.
- **FR-24 Restart.** A fleet with queued steps loads **paused**, and nothing auto-starts after a
  restart. Active steps whose child's turn didn't survive the restart become `failed`, with
  `endedAt` = the time of that load: nothing recorded when the turn died.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-3.)* Session steps only. An active ticket
  step is never failed at load: cohorte kept working. The fleet still loads paused when something is
  queued.
- **FR-25 Removing.** Removing an orchestrator drops its queued steps and denies its pending
  request. Its children are kept, with `parentId` left dangling (FR-20). Removing a child fails
  its step (FR-14).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-4.)* Removing the host of a ticket step
  does not fail the step: cohorte goes on without it.
  *(Amended 2026-12-14.)* The remove confirm of an orchestrator with children also offers **Also
  remove the N sessions it spawned**, and under it **And their N worktrees**. *(2026-12-16)* Both
  start **ticked**: removing an orchestrator takes its fleet and their worktrees unless the user
  unticks them, in which case the rule above holds. The same applies when an orchestrator is part of
  a multi-row removal (sessions-sidebar, bulk removal). The confirm says how many children
  are still working, how many worktrees have uncommitted changes (they are lost) and how many could
  not be checked; branches are always kept. The orchestrator goes first, so that no freed slot
  starts a queued step; then each child, its processes stopped before its worktree is removed. One
  failure does not stop the rest, and a single toast reports them. A worktree another session
  works in is kept. A step caught mid-start when its orchestrator goes, whose task was never sent, is
  removed with its new worktree, whatever was ticked.
- **FR-26 Header & pane.** For an orchestrator the session header shows the *Orchestrator* tag,
  the pill (FR-21), and **Pause fleet / Resume** plus **Stop all** in place of `Stop`. The
  SESSION tab renders Conductor + Fleet (§8), and the right-hand session panel defaults to
  closed for this session.
- **FR-27 Limits mid-run.** `orchestrator_setLimits` may raise or lower the three limits. It
  re-validates them per FR-2, and a lower limit never stops anything already running. No other
  config field is editable after creation. The orchestrator's own `permissionMode`, `allowGit`
  and `responseMode` are also fixed: its run chip and its settings sheet show them read-only,
  and `session_updateSettings` on an orchestrator rejects those keys with `INVALID_INPUT`.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-9.)* `costBudgetUsd` is a fourth limit, for
  an epic only. Absent means no limit.
- **FR-28 Project filter.** An orchestrator has no `projectId`. It is listed under every
  project in its marker's `scope` and under *All projects*. A child is filtered by its own
  `projectId`, like any session.

## 5. API contract

New domain **`orchestrator`** (to be added to CONVENTIONS' domain list). Commands resolve to
`Result<T>` and never reject. Event: `francois://orchestrator/event`.

```ts
// contract/orchestrator.ts
import type { AppError, OrchestratorMarker, PermissionMode, ProjectId, SessionId } from './common';
import type { SessionCreateInput } from './session-engine';
import type { SpawnRequestId, SpawnRequestState } from './cli-companion';

export interface OrchestratorLimits {
  maxParallel: number; // 1..8, default 4
  maxSessions: number; // 1..32, >= maxParallel, default 8
  tokenBudget: number; // 100_000..50_000_000, default 3_000_000
}

export interface ChildDefaults {
  modelId?: string; // omitted ⇒ each project's default
  permissionMode: PermissionMode; // default 'auto' (amendment 2026-12-13); bypass allowed (amendment 2026-12-10)
  worktree: boolean; // default true ("own worktree each")
  allowGit: boolean; // default false ("Git ask")
  baseRef?: string; // omitted ⇒ each project's default branch
}

// OrchestratorMarker lives in common.ts (below), next to the SessionMeta that carries it.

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
  endedAt?: number; // epoch ms, set once on done / failed (FR-14a)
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
  pending?: SpawnPlan; // at most one (FR-7 pending)
  steps: FleetStep[]; // plan order, requests in acceptance order
  meters: FleetMeters;
}

// ---- requests ----
export interface OrchestratorIdInput { orchestratorId: SessionId }
export interface EditPlanInput {
  requestId: SpawnRequestId;
  steps: Omit<PlanStep, 'projectName' | 'modelLabel'>[]; // 1..16
}
export interface DecideInput {
  requestId: SpawnRequestId;
  decision: 'approve' | 'deny';
  reason?: string; // deny only, ≤ 500 chars
}
export interface StepInput { orchestratorId: SessionId; stepKey: string }
export interface SetPausedInput { orchestratorId: SessionId; paused: boolean }
export interface SetLimitsInput { orchestratorId: SessionId; limits: OrchestratorLimits }

// ---- events ----
export type OrchestratorEvent = { type: 'fleet.update'; fleet: FleetState };

export type GateDeniedReason =
  | 'notOrchestrator' | 'nested' | 'scope' | 'escalation' | 'model'
  | 'limit' | 'budget' | 'pending' | 'paused';

export type OrchestratorErrorCode =
  | 'ORCH_NOT_ORCHESTRATOR' // the id is not an orchestrator session
  | 'ORCH_REQUEST_NOT_PENDING' // edit/decide on a request that left awaitingApproval
  | 'ORCH_STEP_NOT_QUEUED' // startNow/drop on a non-queued step
  | 'ORCH_LIMIT_REACHED'; // FR-16; detail: { limit: 'parallel' | 'budget' }

export type { SpawnRequestState };
```

| Channel | Tauri command | Payload → data | Errors |
|---|---|---|---|
| `francois:orchestrator:create` | `orchestrator_create` | `OrchestratorCreateInput` → `SessionMeta` | `INVALID_INPUT`, `PROJECT_NOT_FOUND`, `ACCOUNT_NOT_FOUND`, `INTERNAL` |
| `francois:orchestrator:config` | `orchestrator_config` | `OrchestratorIdInput` → `OrchestratorConfig` | `SESSION_NOT_FOUND`, `ORCH_NOT_ORCHESTRATOR` |
| `francois:orchestrator:fleet` | `orchestrator_fleet` | `OrchestratorIdInput` → `FleetState` | `SESSION_NOT_FOUND`, `ORCH_NOT_ORCHESTRATOR` |
| `francois:orchestrator:editPlan` | `orchestrator_editPlan` | `EditPlanInput` → `SpawnPlan` | `INVALID_INPUT` (`detail: { step, field }`), `CLI_CAPABILITY_DENIED` (`detail: { reason, step }`), `ORCH_REQUEST_NOT_PENDING` |
| `francois:orchestrator:decide` | `orchestrator_decide` | `DecideInput` → `SpawnRequestState` | `ORCH_REQUEST_NOT_PENDING`, `INVALID_INPUT` |
| `francois:orchestrator:startNow` | `orchestrator_startNow` | `StepInput` → `FleetState` | `ORCH_STEP_NOT_QUEUED`, `ORCH_LIMIT_REACHED` |
| `francois:orchestrator:dropStep` | `orchestrator_dropStep` | `StepInput` → `FleetState` | `ORCH_STEP_NOT_QUEUED` |
| `francois:orchestrator:setPaused` | `orchestrator_setPaused` | `SetPausedInput` → `FleetState` | `ORCH_NOT_ORCHESTRATOR` |
| `francois:orchestrator:stopAll` | `orchestrator_stopAll` | `OrchestratorIdInput` → `FleetState` | `ORCH_NOT_ORCHESTRATOR` |
| `francois:orchestrator:setLimits` | `orchestrator_setLimits` | `SetLimitsInput` → `FleetState` | `INVALID_INPUT`, `ORCH_NOT_ORCHESTRATOR` |
| `francois:orchestrator:event` | `francois://orchestrator/event` | `OrchestratorEvent`, emitted on every `FleetState` change | — |

**Edits in place, never redefined**: `contract/common.ts` defines

```ts
/** orchestrator FR-1: presence on SessionMeta = the session kind. Kept tiny, because SessionMeta
 *  rides every session.meta event and sessions.list row (decision 2026-08-25). */
export interface OrchestratorMarker {
  scope: ProjectId[]; // the header's `orchestrator / orbit · docs · infra`, and FR-28
}
```

and `SessionMeta` gains `parentId?: SessionId` and `orchestrator?: OrchestratorMarker`. `OrchestratorErrorCode` joins the `ErrorCode` union in
`contract/error-code.ts`. The gate's policy refusals keep cli-companion's `CLI_CAPABILITY_DENIED`
and add `detail: { reason: GateDeniedReason, step?: number }`, which is a detail shape and not a
new code. `SpawnRequestId` and `SpawnRequestState` are imported from `cli-companion.ts`
unchanged, and `PlanStep` is the gate's *resolved* view of a `SpawnStep`, not a redefinition.
`FleetStep.endedAt` is `Option<u64>` in the core, omitted (never `null`) when absent. The start of a
wait (FR-22a) is **not** on the wire: it is frontend state, see §6.

**Core**: `src-tauri/src/orchestrator/` holds `mod.rs` (the config, `FleetState` model and
persistence), `gate.rs` (`OrchestratorGate: SpawnGate`), `queue.rs` (FR-14–FR-18), `argv.rs`
(FR-11), `prompt.rs` (FR-4) and `commands.rs`. The FR-5 auto-allow is one predicate in the
permission control channel, with a unit test for each forbidden character.

## 6. Data & state

- **Core** — persisted on the orchestrator's durable record: `OrchestratorConfig`, `paused`, the
  accepted `FleetStep[]`; on its `SessionMeta`: the `OrchestratorMarker`. Persisted on every child: `parentId`. **Memory-only**: the pending
  `SpawnPlan` (FR-23), `FleetMeters` (recomputed from children's `RuntimeMetrics` on every
  `session.meta`/usage change), the scratch `cwd` contents.
- **Frontend** — an `orchestratorStore` (zustand) keyed by orchestrator id, holding the latest
  `FleetState` (and the config, fetched once), and what the user did to each Fleet pane
  (`fleetViews`, §8 *Large plans*; never persisted). It hydrates with `orchestrator_fleet` on session switch and is updated by
  `fleet.update`. The plan editor keeps a local draft and only `editPlan` writes it. Child live
  state (status, diff, context, tool in flight) is read from the sessions store, never
  duplicated into `FleetState`.
- **Frontend, the wait clock (FR-22a)** — `waitingSince: Map<SessionId, number>` in the roster
  slice (`src/lib/rosterStore.ts`), read with `useStore((s) => s.waitingSince.get(id))`. It has one
  writer, the single session subscription `useSessionFleetSync` (`trackWaiting`), and goes with the
  session on removal or `/clear`.
  - *Why derived and not a `SessionMeta` field:* the date would never outlive the process. A
    restart kills the turn and every session loads `idle`, so there is nothing to persist. The core
    writes a session's status in about ten places, all of which would have to keep the field
    right. And `session.status` carries no meta, so the webview would have to patch the field
    itself anyway. `runningSince`, the turn clock, already works this way.
  - *After an app restart:* no session is waiting, so there is no date and nothing to show.
  - *After a reload of the window alone* (the core still runs): a session that was already waiting
    has no date, so it shows as waiting with no duration until its next wait. `lastActivityAt` is
    not used as a substitute, since other events move it while the session is parked.
- **Derived**: roster placement (FR-20) and orchestrator attention (FR-21) are selectors over the
  sessions and orchestrator stores.

## 7. Edge cases & errors

1. **Plan references a project outside scope**, as Figma 61's step 5 (`orbit-web`) does → the
   whole request gets `CLI_CAPABILITY_DENIED`, `detail: { reason: 'scope', step: 5 }`. The
   orchestrator reads the error and re-plans. The mock is illustrative, not a rule.
2. **A second plan while one is pending** → `reason: 'pending'`. The agent should be waiting on
   the first one anyway.
3. **Edit races the agent**: the orchestrator's `wait --request` times out and it submits again
   → `pending`. Editing a request that was decided in the meantime → `ORCH_REQUEST_NOT_PENDING`.
   The UI reloads the fleet.
4. **Branch already used** by another worktree → that step is `failed` with
   `WORKTREE_BRANCH_IN_USE`, and the card offers *Drop*. Its dependents stay queued.
5. **Budget unknown** (Codex/Grok counters `null`) → those children count as 0, and the meter
   shows a `~` prefix with the tooltip *some sessions don't report usage*.
6. **Account limits / rate limit on a child** → that's the child's own error. The step fails only
   if the first turn ends in `error`.
7. **The orchestrator's turn ends while the fleet still runs** → that's fine: the fleet is core
   state and doesn't depend on its turn. The pill keeps *Conducting*. Steering it later starts a
   new turn.
8. **A child cannot become an orchestrator.** Kinds are fixed at creation (FR-1).
9. **WSL**: creating a WSL orchestrator is refused (FR-2). Children in a WSL project are allowed.
   They never call the CLI, because children cannot spawn (FR-6).
10. **The orchestrator is removed mid-approval** → the request is denied
    (`reason: 'orchestrator removed'`), and its waiting CLI call returns.

## 8. Design brief

Figma 60/61/62 and the note `335:32369` are authoritative, with their light twins (`L60`–`L62`).
The full brief will be authored to `specs/design/orchestrator.md` on freeze.

> full brief: specs/design/orchestrator.md

- **62 · New task modal**: the existing new-session modal gets a `Session | Orchestrator`
  segment in its header (title *New task*). The Orchestrator body has these fields:
  - goal (multiline);
  - name;
  - scope chips with `+ add`;
  - orchestrator model;
  - three steppers (*Max in parallel · Max sessions · Token budget*);
  - a chip row of child defaults (*Model · Permissions · Where · Git · Base*);
  - the line *Each spawned session shows up in your roster under <name>*;
  - three switch rows, with *Approvals come to you* on and locked;
  - the footer *Every spawn goes through the francois CLI*;
  - **Start orchestrator ⌘⏎**.
- **61 · Pending plan**: the Conductor (452px) holds the transcript and an inline **Spawn N
  sessions?** card with the attention icon. It carries a summary sentence, the resolved chips,
  the FR-11 argv in a mono block, **Approve & spawn ⌘⏎** (violet/attention), **Edit plan** and
  **Deny**. On the right is **PROPOSED PLAN · N sessions · P projects · draft**: dashed draft
  cards (index, name, task, chips *Project · branch · Model*, pencil + ×), *Drag to reorder ·
  ⌫ drops a step*, and *+ Add a session to the plan*. The composer placeholder reads *Change the
  plan…*.
- **60 · Conducting**: the Conductor shows spawn log rows (*Spawn name project · branch* +
  state), the FR-11 argv, an inline *<child> needs you* notice and *Watching N sessions · k of N
  done*. The Fleet is a column of cards, below.
- **60c · Live fleet** (FRAN-84 / FV-1, 2026-12-12; Figma `435:45767`, light `435:46549`, failure
  close-up `439:46659`, note `435:46841`). It replaces the single-line rows of the 2026-12-10
  amendment (Figma 63), in the Fleet only; the Conductor is unchanged.
  - **Strip**: the counts, which are those of the cards painted under it (*2 running · 1 needs you ·
    1 done · 1 queued · 1 failed*, *N need you* past one). *Parallel* is one slot per parallel
    session, the busy ones cyan, with `a / b`; past 8 it is a bar. Then *Tokens used / budget* and
    **Limits** (FR-27), which the mock leaves out.
  - **Order**: needs you, running, failed and queued together, then done; plan order inside each.
    Two columns, one when the pane is narrow (FV-7). A needs-you card takes the full width. The timeline
    (FV-4) goes above every card.
  - **Every card** has the project tile with the state badged on it, the provider mark, the name,
    the subagent dots, the clock, and one line under them: the step's task, unless noted below. Its
    DOM id comes from the step's key (`fleetCardDomId`), because a queued or failed step may have
    no session; the Conductor's *needs you* line scrolls to it and focuses it.
  - **Running**: the steps (FV-3, Figma `435:46418`), the diffstat (*no changes yet* on a clean
    tree), the context, **Open**. The steps are the last two tools the session finished, in grey,
    then the one in flight behind a caret, *Working…* between two tools.
    - A finished step reads as in the transcript (T1): tool, target, result. The result is the lines
      read, `+34 −19`, or how long a command ran (from one second, and not when an approval
      interrupted it). A failure is red. A result that is unknown, or only *done*, shows nothing.
    - The session's own calls only: a subagent's tools, and the call that dispatched it, are not
      listed.
    - They live in the roster slice (`sessionSteps`, `src/lib/session-steps.ts`), fed by the single
      session subscription and cleared with the session or on `/clear`. Nothing is persisted: after
      a restart or a reload the list starts from what is seen next, without an empty row.
  - **Needs you** (violet tint; FV-2, Figma `435:46348`, question `439:46993`): the name is followed
    by what it wants, and the clock reads *waiting 2m* (FR-22a), or *waiting* when the start is
    unknown.
    - An approval says *wants to run git push*, the program its rule covers, or *a command* when it
      has no such rule. Under it: the task, the exact command on one line (a click unfolds all of
      it), the reason a hook gave, the diffstat, then **Open · Deny · Allow**. A decision sent from
      any surface disables Deny and Allow on every inline card; a refused one is written on the card
      that sent it.
    - A question says *asks you a question*, then its text (two lines at most, *Asked you a
      question.* when it is unknown) and **Answer in session**.
  - **Done**: its clock counts from the end of the step (FR-14a), like its bar, or from the session's
    last activity on a fleet saved before that date existed. Then the last known line of the session
    (the first line of its last message, *Finished* when there is none), the diffstat, **Review**
    (opens the diff).
  - **Queued** (dashed outline): each dependency with its live state, **Start now** and ×. A
    failed, dropped or unknown dependency is in red, over *Won't start on its own: … did not
    finish*. A hold that the dependencies do not explain is written out (*Held: fleet paused*,
    *Held: budget reached*, *Waits for a free slot*).
  - **Failed** (danger tint): the core's message, the branch, **Drop**, and **Open** when a session
    had started.
  - Only needs-you and failed cards are tinted. A child's stream re-renders its own card only. The
    timeline and the cards read one clock (`FleetClock`), a single interval for the pane.
  - **Timeline** (FV-4, FRAN-88): one row per step in plan order, with its number, its state glyph
    and its name. A pale bar runs from the session's creation to now, or to the step's end; the
    current turn is solid, a wait on you is violet. A queued step has a dashed *next* chip linked to
    each step it waits on, in red from one that failed. A row with no bar says why (*did not start*).
    0:00 is the orchestrator's start, so the *now* label is the header's clock; once every step has
    settled the axis stops at the last end. The head reads *N of M done* and what the next step
    waits on. A click scrolls to the card. A missing date gives a plainer row, never a guess: a
    session reloaded after a restart has no known creation, and its row keeps only its end.
  - **Large plans** (FV-6, FRAN-90; Figma 60d `439:46659`, light `439:47112`): past 8 steps, dropped
    ones not counted, two things change together. At 8, neither does.
    - The timeline shows 8 rows and scrolls inside its card. The axis and its lines stay; the links
      scroll with the rows, so one that leaves the view is cut, never moved. It stands on the live
      steps: the window that shows the most of them, the first on top; with none, the next queued
      step. It follows them until the user scrolls it, and holds still under the pointer or the
      keyboard's focus.
    - The done cards fold into one line: *N done*, their names, the total `+312 −88` of the diffs
      that are known (nothing when none is), a chevron. A click unfolds them under it. Needs-you and
      failed cards never fold, so a done step that asks again leaves the line.
    - A click in the timeline on a folded step unfolds the line, then goes to the card.
    - Both choices, unfolded and scrolled, are per orchestrator and last as long as its session is in
      the list (`orchestratorStore.fleetViews`). Nothing is persisted.
  - **Finish** (FV-7, FRAN-91):
    - *Width.* The cards are on one column when the pane's content is under 520px, where two would
      not fit. Under 400px, what a needs-you card wants goes under its name and its diff above its
      answers. A label or a file count that does not fit whole is left out, never cut. Below 840px of
      window: no diff (the fold's total included), no context, counts and Limits only in the strip.
      The column is hidden under 760px of pane.
    - *Keyboard.* Two lists, the timeline's rows (one Tab stop) and the cards with the *N done* line.
      The arrows, Home and End walk them. Enter opens the session; on a step without one it does
      what a click does. On a row, Space goes to the card, like a click. These keys never reach the
      roster. A card that moves keeps the focus, the *Allow* just pressed included: it goes to the
      step's new card, to the *N done* line if it was folded, or to the next card if it was dropped.
    - *Motion*, on `--dur-base` and `--ease-calm` (`fleet-motion.ts`): a step that starts to wait
      rises into place under one violet pulse; one that finishes pulses green, on its card or on the
      *N done* line, and its bar settles from solid green; a queued one that starts rises under a
      cyan pulse. Nothing plays on mount. With *reduce motion* the same changes happen at once.
    - *Contrast.* The pale bars keep the mock's 30% fill inside a 1px edge of the same colour, at 3:1
      or more on the card in both themes: the fill alone is under 2:1.
- **Colour is state only**: cyan = active, violet = needs you (the plan card included), green =
  done, red = failed, dashed neutral = queued. The plan card is anchored in place of the Bash tool row whose
  output names its `requestId`. If no row matches, it is pinned above the composer.
- **Corrections to the mocks**: the Conductor composer chip shows the real mode (`default`), not
  `plan` (FR-3/FR-5).

## 9. Acceptance criteria

- [ ] `orchestrator_create` with valid input returns a `SessionMeta` with `orchestrator` set,
  `cwd` under `orchestrators/<id>/`, `permissionMode: 'default'`, and a first turn = the goal;
  every invalid field → `INVALID_INPUT { field }` and nothing created. (FR-1–FR-3)
- [ ] `runtime: 'wsl'` → `INVALID_INPUT` with the *yet* message. (FR-2)
- [ ] The appended prompt text appears in no IPC payload, event or persisted file. (FR-4)
- [ ] `francois sessions` and the quoted-heredoc plan run without an approval in an orchestrator;
  `francois sessions; rm -rf .`, `echo | francois …`, an unquoted heredoc and `francois ext install x`
  still ask; Edit/Write are unavailable to it even when the user's defaultMode is acceptEdits. (FR-3, FR-5)
- [ ] A non-orchestrator caller's spawn → `CLI_CAPABILITY_DENIED { reason: 'notOrchestrator' }`;
  a child's spawn → `{ reason: 'nested' }`. (FR-6)
- [ ] Each FR-7 check refuses the whole request with its `reason` and creates nothing. (FR-7)
- [ ] With *Ask before spawning* on, a plan parks as `awaitingApproval`; the orchestrator appears
  in NEEDS YOU and a notification fires; with it off, steps start at once. (FR-9, FR-21)
- [ ] An edit with a forward `after` or an out-of-scope step is rejected whole and the pending plan
  is unchanged. (FR-10)
- [ ] The argv shows shared flags + `×N` and matches the resolved steps, not the agent's text. (FR-11)
- [ ] Approve creates ≤ `maxParallel` children with `parentId`, their worktrees/branches, and
  `allowGit: false` by default; deny creates nothing and the CLI exits 3. (FR-12, FR-13)
- [ ] A dependent step starts only after every `after` step's first turn ends idle; an errored
  dependency leaves it queued; Start now starts it, bounded by parallel/budget. (FR-14–FR-16)
- [ ] Reaching the token budget refuses new plans and holds the queue without stopping running
  children; `null` usage shows as partial. (FR-17)
- [ ] Pause holds the queue; Stop all brakes every busy turn in the tree and pauses. (FR-18)
- [ ] Every step is a line of the orchestrator's tree; a child needing you also shows in NEEDS
  YOU with `via <name> · step n`. (FR-20)
- [ ] A child's approval is answered inline from its Fleet card; no orchestrator-side path exists. (FR-22)
- [ ] After a restart: a pending plan is gone (no card, old token → `CLI_CALLER_INVALID`), the fleet loads paused,
  children keep `parentId`. (FR-23, FR-24) · runtime
- [ ] No code path merges a branch or runs `git merge`/`gh pr merge` outside a child's own gated
  tool call. (§2)

## 10. Decisions (settled 2026-12-09, at the freeze)

1. **cli-companion is frozen**, with its gate seam made synchronous (`std::sync::mpsc`, no
   `tokio`), and its decision 4 (one `--plan` request) is what FR-9 to FR-11 build on.
2. **Scratch cwd + `--add-dir`** (FR-3), not the first scope project's checkout. An orchestrator
   spans projects, and a checkout of its own would be one it could edit by accident.
3. **No nested spawning in v1.** The switch in the modal is shown disabled, with *Not yet: only
   <name> can spawn. Keeps the tree one level deep.*, and `OrchestratorConfig` carries no field
   for it. A child's plan would have no Conductor to approve it in, and `GateDeniedReason
   'nested'` keeps the refusal explicit.
4. **The plan card is anchored** to the Bash tool row whose output names its `requestId`, and
   otherwise pinned above the composer (§8). It never depends on the agent's wording.
5. **The modal is titled *New task* in both modes**: the segment names the kind, and the title
   names the act.
6. **Approve is `⌘⏎` while the plan card or PROPOSED PLAN has focus.** *Edit plan* puts the
   PROPOSED PLAN pane into edit mode (pencil, ×, drag, *+ Add*). Until then the cards are
   read-only.
7. **Check order (2026-12-10).** FR-7's checks run in their listed order — `scope`,
   `escalation`, `model`, `limit`, `budget`, `pending`, `paused` — each across every step in plan
   order, and the first failure wins. So an out-of-scope step is reported as `scope` even when
   the fleet is also paused, and the agent always fixes the most specific problem first.
8. **Branches are validated at plan time (2026-12-10).** The resolved branch of every worktree
   step is checked against `git check-ref-format` rules and for uniqueness within the plan when
   the plan is submitted and on every Edit plan, not first at worktree creation (FR-12). A bad
   branch then comes back to the agent as `INVALID_INPUT { step, field: 'branch' }` and it can
   re-plan, instead of a step failing after approval. The check is pure (no `git` call), so it
   cannot see branches already used by other worktrees: that stays FR-12's
   `WORKTREE_BRANCH_IN_USE` (§7.4).
9. **Approving a stale plan (2026-12-10).** The FR-7 checks run when a plan is submitted and when
   it is edited, not again at approval. A plan parked before the limits were lowered, the fleet
   was paused or the budget ran out is still accepted on approve. Its steps join the fleet
   `queued`, and the FR-15 queue decides when — or whether — they start.
10. **Queue gaps (2026-12-10).** Where FR-12..FR-18 are silent, the plain reading holds. An `after`
    that points at a **dropped** (or unknown) step is unmet, exactly like a failed one: its
    dependents stay `queued` and are never auto-dropped, and *Start now* is the way out. **Start
    now works while the fleet is paused**: pausing holds the queue, and starting one named step is
    the user overriding it; it does not resume the fleet. When *Start now* hits both limits at once
    it reports `parallel` before `budget`. The budget is reached when `tokensUsed >= tokenBudget`
    (the FR-7 `budget` comparison). A step whose child was **braked** by *Stop all* settles in
    `idle`, so it is `done` (FR-14 reads the status, not the cause). A start that fails frees its
    slot, so the pump goes round again until nothing is startable.
11. **Dropping a failed step (2026-12-10).** §7.4 and the Fleet card offer *Drop* on a failed
    step, so `orchestrator_dropStep` accepts `failed` as well as `queued`; any other state is
    still `ORCH_STEP_NOT_QUEUED`. The step becomes `dropped` and leaves the Fleet. Its child
    session, if one was created, is kept, and its dependents stay queued (§10.10).

## Rollback

`migrations: true` because the contract changes what is persisted. There is no database: the
durable-sessions JSON records gain optional fields.

- **What is added**: `SessionMeta.parentId` and `SessionMeta.orchestrator` (marker) on session
  records, plus the orchestrator's `OrchestratorConfig`, `paused` and `FleetStep[]` on its own
  durable record. Scratch directories are added under `<appDataDir>/orchestrators/`.
- **Revert**: revert the feature's merge commit. Every added field is optional, and the session
  records are read with serde's default of ignoring unknown fields, so a previous build loads
  them. Orchestrators then open as plain sessions and children as top-level sessions. Nothing
  fails to load.
- **What is lost**: the fleet state (steps, queue, limits) and the parent links become invisible
  to the older build, and are dropped the first time it re-writes those records. Children,
  their worktrees, branches and transcripts are untouched.
- **Down step on a dev profile**: quit the app, delete `<appDataDir>/orchestrators/`, and remove
  orchestrator sessions from the session list (or leave them as plain sessions). No schema step
  exists to run.

## Remediation

(Empty until a review returns findings.)

## Amendment 2026-12-10 — bypass and the calm conducting view

- **Bypass for children.** The New task modal's Permissions chip offers `bypass` last, tinted
  danger, with a red strip under the defaults row while it is chosen; *Approvals come to you*
  dims, since no child stops to ask. FR-2 accepts it; the gate's `escalation` check refuses a
  step's `bypassPermissions` only when the defaults are not bypass. A plan step's own
  Permissions menu still never offers it. Figma 64 (`356:35973`).
- **Calm conducting view.** The Fleet's per-child cards become one list of single-line rows in
  the transcript's Thinking pattern (glyph · name · project · one-line activity · time · chevron),
  collapsed by default, opening to the activity trail and the diff/token meta line; a child
  that needs you is forced open with its command and Allow / Deny inline. In the Conductor, the
  spawn table folds into one `Spawned N sessions` line and the needs-you box into a one-line
  pointer to the fleet row. Figma 63 (`356:35614`).

## Amendment 2026-12-13 — auto mode, and the CLI in the prompt

Measured on three real epics: about 100 approval cards, none denied. They came from compound read
commands, MCP reads, and files outside the working directory. The conductors also lost calls to
`--help`, to a plan sent as `{"steps": […]}` (refused), to a project named by its path (refused),
and to reading Francois' own sources to find the plan format.

- **`auto` is a `PermissionMode`.** It is Claude Code's own mode: a classifier judges each action
  instead of asking. Where the account or the model does not support it, the CLI itself starts in
  its asking mode. Codex, Grok and OpenAI-compatible sessions have no classifier and read `auto` as
  `acceptEdits`.
- **Children (FR-2, FR-8).** `childDefaults.permissionMode` defaults to `auto`.
- **Git: ask, under `auto`.** With `allowGit` off, `--settings` carries `ask` rules for what leaves
  the machine: `git push` (`git -C <dir> push` included) and the writing `gh` / `glab` verbs.
  Commits, branches and reads pass. This holds for every `auto` session, orchestrated or not. It is
  best effort: `gh api`, `git -c … push` or a script are left to the classifier. An `ask` rule beats
  an `allow` one, so *Always allow* does not silence these cards; Git *allow* does. Where the rules
  cannot travel (WSL, or a profile with its own `--settings`, of which the CLI keeps only the last),
  an `auto` session with git on *ask* runs as `acceptEdits`.
- **Conductor (FR-3).** Its turns run in `auto`, saved orchestrators included. It keeps
  `--disallowedTools`, and gains an `autoMode.hard_deny` rule against writing to, or changing the
  git state of, any checkout (`$defaults` kept). The honest limit moves: a shell command is now
  judged by the classifier against that rule, not by the user. FR-5's grammar still applies whenever
  the CLI asks.
- **Escalation (FR-7).** The conductor may ask for `auto` on a step only when the children's default
  is `auto` or `bypassPermissions`. The user may still pick it while editing the plan (FR-10).
- **Prompt (FR-4).** It carries the whole `francois` reference: verbs, flags, wait limits, exit
  codes, a valid example plan, every step field, and the children's defaults.
- **Epics** *(2026-12-14, FRAN-106)*. All of this applies to the orchestrator of a Jira epic, which in
  addition ignores the user's own rules, hooks and `defaultMode` (`jira-epic-cohorte` FR-30), and whose
  prompt teaches ticket steps instead (its FR-26a).
