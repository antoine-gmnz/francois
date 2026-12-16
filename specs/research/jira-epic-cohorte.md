# Launching a Jira epic through cohorte, conducted by the orchestrator — 2026-12-13

Feasibility study for feature `jira-epic-cohorte`. Read against `origin/main` at `90b315e`
(v0.103.2) and the published `cohorte` 4.2.0 and 4.3.0 packages. Nothing was built and no epic was
run: what is marked *checked* was read in code or queried on the FRAN Jira site, *observed* was seen in
the live probe of §11 (FRAN-104), the rest is design. §8's decisions are settled in §12.
Mock-ups: Figma 72–74 (§9), pending validation.

## 1. Verdict

**Feasible, with no blocker found in the code.** The one assumption that had to be proven live, that a
merge made on GitHub reliably unlocks the next ticket (§4.1, §4.2), **is confirmed on 4.2.0 and 4.3.0**
(§11), with one correction: *merged* must be final (§11.3). The three halves ship today: the Jira client and the cohorte bridge
(`jira-tickets`, `jira-cohorte-bridge`), the fleet (`orchestrator`), the checkpoint cards
(`cohorte-native-v4`). Both Jira specs list "an epic through the orchestrator" as *later*.

What is missing is not a connection between them but **one concept: a fleet step that cohorte
drives**. Today a step is "a child session, done when its first turn ends". A cohorte feature has no
such turn, lives for days, and is done when its PR is merged. Three rules of the fleet break on it:

| Rule today | On a cohorte step |
|---|---|
| Done = the child's first turn settles (orchestrator FR-14, `Engine::settle_child`) | The host session never has a turn (bridge FR-9b): the step would stay *active* for ever |
| After a restart, an active step with no live turn becomes *failed* (FR-24, `normalize_on_load`) | Every running feature would be marked failed at each restart |
| Budget = the children's tokens (FR-17, `orchestrator_tokens`) | cohorte reports dollars (`feature.costUsd`), not tokens: the meter would read 0 and hold nothing |

## 2. The proposed flow

1. **Pick an epic.** *New task › From a ticket* gains an **Epics** tab. Selecting one shows its
   children: which go in, which don't and why (done, project without cohorte, already driven).
2. **Plan.** An orchestrator starts with the epic as its goal. It reads the children and the code,
   and proposes an **order**: one step per ticket, with `after`. It proposes nothing else.
3. **Approve.** The usual plan card and *Edit plan*. Approving files the tickets in cohorte
   (status `validate`), then the CP0 strip asks for a typed `yes` per ticket.
4. **Conduct.** The **core** runs `cohorte take` when a step's dependencies are merged and a slot is
   free. Each step shows its cohorte stage, and its checkpoints are answered from the Fleet card.
5. **Merged ⇒ next.** A merge starts the tickets that waited on it, from an up-to-date `main`.

**The agent plans, the core executes, the user decides.** This is decision 2026-12-09 ("an agent may
plan and spawn sessions but never decides for the user") applied as is. The orchestrator gets no
`cohorte` command: its auto-allow stays the exact `francois` grammar (FR-5), and the checkpoints that
matter refuse a pipe anyway (*checked*: exit 5).

**Why an agent at all?** The order could come from Jira's "blocks" links. On FRAN it can't: the
issues read (FRAN-36, 93, 94, 95) have empty `issuelinks`, and the dependencies are written in the
text (« Dépend de : MJ-0 »). An agent reads that, and can also see that two tickets touch the same
file. Links, when present, are passed to it as facts.

## 3. The step model

`PlanStep` and `SpawnStep` gain an optional `ticket`. Present ⇒ cohorte drives the step.

A ticket step's state is a **projection of the cohorte feature**, recomputed from the documents the
poller already keeps. It is never advanced by the host session's turns.

**The feature's phase decides; the ticket's status is read only when there is no feature yet.** The
phases below are those the 4.2.0 server writes (*checked*, `flow.js`); an unknown one keeps the step's
last state.

| cohorte | Step | Holds a slot |
|---|---|---|
| no feature: not filed · status `validate` (CP0 waits) · `backlog` | `queued` | no |
| phase `provisioning` · `framing` · `cp1` · `freezing` · `autopilot` · `cp2` · `cp3` · `shipping` | `active` | **yes** |
| phase `pr` (open, waits on you or CI) · `merging` | `active` | no |
| phase `closing` · `acceptance` · `done`, **or a merged PR whatever the phase** (§11.3) | **`done`**, final | no |
| phase `failed` · `abandoned` · status `rejected` | `failed` | no |

- **Done means merged, not accepted.** CP4 may take days and does not change the code. Read it from
  the *phase*: cohorte goes `closing` as soon as the PR is merged, and if its acceptance note fails
  the ticket's own status stays behind (*checked*, `onMerged`, `onAcceptanceEnd`).
- **A dependent cannot start earlier.** cohorte always branches off `origin/<default>` (*checked*,
  `ops.js`), with no base option. Stacked branches are out of reach.
- **An open PR frees its slot**, otherwise three PRs waiting on you freeze the fleet. The step still
  isn't *done*, so its dependents wait.
- **`failed` is reversible** for a ticket step: a feature resumed in cohorte takes it back to
  `active`, and `endedAt` is cleared. FR-14a's "the date never moves" stays true for session steps.
- **Restart:** ticket steps are not failed by `normalize_on_load`; they are re-projected at the
  first snapshot. The fleet still loads paused when something is queued (FR-24).

## 4. Findings that shape the build

1. **cohorte may start from a stale `main`** (*observed*, both versions, §11.2). Without an isolation script, `take`
   runs `git worktree add` off `origin/<default>` and never fetches: after a merge, the next ticket
   would miss the very dependency it waited for. With the script (`new-feature.sh`), it fetches but
   ignores a failure (`|| true`). ⇒ Francois runs `git fetch origin` right before each
   `take`, in both cases. (All branches: the default branch cohorte uses is named in `PIPELINE.md`,
   which Francois does not parse.) If it fails, the step stays queued with the reason.
2. **A PR merged on GitHub is invisible to cohorte 4.x** unless `cohorte ui` runs: only it polls PRs
   (*observed*, §11.1). The step would stay at `pr` and block its dependents. But
   `cohorte autopilot <id> --detach` on a feature at `pr` checks it once and closes it (*observed*).
   ⇒ For a step at `pr`, Francois watches the PR state through `gh` and sends that already-relayed
   verb when it reads *merged*.
3. **The natural code path is forbidden.** The queue lives in `session/`, and `cohorte/` already
   references `session` (`poller.rs`). `session → cohorte` would be a new module cycle, which fails
   `npm run quality`. ⇒ The driver lives in `jira/` (which may name `cohorte` and is named by
   `session`), and `session` only calls `jira`. The way back (a cohorte event that moves a fleet held
   by `Engine`) must not name `session` either: the driver takes a trait for it, implemented in
   `session/` and wired at the crate root, as `install_orchestrator_gate` does.
4. **Filing lives in the webview** (`fileThroughCohorte`, `useThroughCohorte.ts`). A step that starts
   at 3 a.m. can't depend on an open modal. ⇒ file, take and host move to the core; only the typed
   `yes` stays in the UI.
5. **16 steps per request, and `after` can't cross requests** (cli-companion FR-22, `MAX_STEPS`).
   FRAN-41 has 20 children. ⇒ The cap rises to 32 (= the `maxSessions` ceiling).
6. **cohorte's `parent` is not an epic.** It marks a follow-up to a *delivered* ticket and feeds the
   PO's prompt (*checked*, `startPO`, `acceptanceHeld`). Don't use it. The epic is named in the need's
   first lines, nowhere else.
7. **Epics never show in today's picker.** The default JQL asks for `sprint in openSprints()`.
   `hierarchyLevel = 1` and `parent = <KEY> ORDER BY rank` both work on FRAN (*checked*), whatever the
   site's language; matching the type name « Epic » would not.

## 5. What you still have to do, per ticket

The feature removes the launching, the ordering and the watching. It does **not** remove decisions:

| Checkpoint | You do | Can it be grouped? |
|---|---|---|
| CP0 | type `yes` | One strip, ticket after ticket. A single `yes` for all needs a change in cohorte (§8.2) |
| CP1 plan | approve with a note in your own words | No |
| CP2 | answer, when it happens | No |
| CP3 ship | type `yes` | No |
| Merge | type `yes` | No |
| CP4 | type `yes`, or answered from Jira (bridge FR-20) | No |

About **5 decisions per ticket, so ~40 for an epic of 8**. Francois never types `yes` nor fills a
note (decisions 2026-12-07, 2026-12-10). Two consequences:

- **Default parallel = 2**, not 4: your attention is the limit, not the machine.
- **One queue of asks.** The confirmation PTY is one per root (`COHORTE_CONFIRM_BUSY`), so while one
  strip is open, the same buttons on the other cards are disabled and say why.

## 6. Contract

Additive only. New file `contract/jira-epic-cohorte.ts`; types live next to their owner.

```ts
// cli-companion.ts — SpawnStep
ticket?: JiraKey;            // cohorte drives this step. model, permissionMode, worktree, branch and
                             // baseRef are then refused (INVALID_INPUT { step, field }): cohorte's.

// orchestrator.ts
interface TicketStep { ref: TicketRef; root: string; cohorteId?: string } // cohorteId once filed
interface PlanStep { /* … */ ticket?: TicketStep }
interface FleetStep { /* … */ cohorte?: { status: CohorteTicketStatus; phase: CohortePhase | null;
                       pr: string | null; costUsd: number; holdsSlot: boolean; hold?: TicketHold } }
type TicketHold = 'cp0' | 'fetchFailed' | 'cohorteUnavailable' | 'takeFailed';
interface OrchestratorConfig { /* … */ epic?: EpicSnapshot; costBudgetUsd?: number }
interface FleetMeters { /* … */ costUsd?: number; costBudgetUsd?: number }
type GateDeniedReason = /* … */ | 'ticket';   // not a child of the epic, excluded, or planned twice

// common.ts — OrchestratorMarker
epic?: TicketRef;            // NOT SessionMeta.ticket: that would switch on the four Jira writes
```

| Channel | Command | Payload → data |
|---|---|---|
| `francois:jira:epics` | `jira_epics` | `{ projectId?, refresh? }` → `{ epics: JiraEpicSummary[], total, truncated }` |
| `francois:jira:epic` | `jira_epic` | `{ key }` → `JiraEpicDetail` (children, `blockedBy`, `excluded?: reason`) |
| `francois:jira:epicStart` | `jira_epic_start` | `{ key, tickets: JiraKey[], name, modelId?, limits }` → `SessionMeta` |
| `francois:jira:epicRefresh` | `jira_epic_refresh` | `{ orchestratorId }` → `EpicSnapshot` |

Checkpoints keep using `cohorte_act` / `cohorte_confirm_*`, unchanged.

**Core layout.** `jira/epic.rs` (JQL, children, exclusions, goal text: pure), `jira/epic_drive.rs`
(file → fetch → take, over a trait so tests use a fake), `orchestrator/queue.rs` (slots, projection:
pure), `session/orchestrator_pump.rs` (a ticket branch in `start_step`). `cohorte::act` becomes
`pub(crate)`. The listener on `francois://cohorte/event` follows `mirror::start`.

**Idempotence.** Before filing or taking, the driver looks the ticket up by its key prefix (bridge
FR-3). Already filed ⇒ adopted at its current stage. So a crash between two commands, or an epic
half-done by hand, resumes without a duplicate and without a side table.

## 7. Specs and decisions amended

| Where | Change |
|---|---|
| `jira-tickets` §2 | *An epic picked up as an orchestrator* leaves the non-goals |
| `jira-tickets` FR-16, decision 2026-12-10 *scope* | Two fixed queries join the settings JQL: epics (≤ 50), children of one epic (≤ 50). Still fetched on open |
| `jira-tickets` privacy rule | The orchestrator receives the text of the **selected** children. The modal says so |
| `jira-cohorte-bridge` §2, FR-9, FR-9b | *Epics through the orchestrator* leaves the non-goals; filing can be run by the core; a host may carry `parentId` |
| `cli-companion` FR-19, FR-22 | `SpawnStep.ticket`, cap 16 → 32, cohorte stage in `session status` |
| `orchestrator` FR-4, 7, 8, 10, 11, 12 | Prompt block, `ticket` gate check, no model/branch resolution, `--tickets` in the argv, start through the driver |
| `orchestrator` FR-14, 14a, 15, 16, 17, 18, 24 | §3 projection, slots, *Start now* warns when a dependency is unmerged, cost budget, pause, restart |
| `cohorte-native-v4` FR-9, FR-11 | A verb sent by the core has no session: it uses the project's default account |
| `cohorte-drive-control` | *Stop all* pauses several drives |
| `orchestrator` FR-20 vs `jira-tickets` FR-25 | A host is both a ticket session and a child: the **orchestrator's tree wins** |

**Pause / Stop all.** Pausing the fleet holds the queue, as today. *Stop all* sends
`autopilot --pause` to each running drive, which ends at the stage in flight and loses nothing. It
needs cohorte ≥ 4.3 (4.2.0 is what this machine has); on 4.2 the cards say the drive can't be
paused. A lead that is framing can't be paused on either version.

**The epic's own Jira status is not written.** Its children are mirrored one by one, as today.

## 8. Risks and open points

1. **Parallel features drift.** Nothing rebases the live branches after a merge; cohorte leaves that
   to `/cohorte-fleet sync`. The card shows *N behind main*; fixing it stays manual in v1.
2. **CP0 ×N.** Ask cohorte for `ticket move <id…> backlog` with one `yes`. Optional, not blocking.
3. **Ticket text is untrusted input** to an agent. It has no edit tool, its plan can only name the
   epic's children, and you approve it. What remains is its Bash, which follows your own allow rules
   and can read every project in scope: a broad rule such as `Bash(curl:*)` is the path an injected
   instruction would take. EP-5 decides whether an epic orchestrator ignores those rules.
4. **Cost.** An epic of 8 runs 8 full pipelines. `costBudgetUsd` stops *starting* steps and never
   stops a running one (decision 2026-12-09 *ui*). cohorte reports cost when a run ends, so the
   figure lags.
5. **Mirroring needs Francois open** (bridge FR-11), and so does starting the next step.
6. **Multi-Jira (FRAN-92).** The fleet persists `TicketRef`s, and MJ-3 (FRAN-96) changes their
   identity. Build after MJ-3 to avoid migrating fleets; the Epics tab after MJ-5 (FRAN-98).

**To settle at the freeze** (recommendation first; answers in §12):

| # | Question | Recommendation |
|---|---|---|
| D1 | When is a step done? | PR merged |
| D2 | Who orders the tickets? | The orchestrator, from Jira links + text + code; you edit |
| D3 | File all tickets at approval, or one by one at start? | All at approval, so CP0 is one sitting |
| D4 | Default parallel | 2 |
| D5 | Children in a project without cohorte | Excluded in v1, shown with the reason |
| D6 | Budget unit for an epic | Dollars, off by default; tokens still cover the conductor |
| D7 | A ticket added to the epic later | *Refresh epic* by hand, then ask the conductor to plan it |

**Non-goals v1:** epics without cohorte (plain sessions per ticket), mixing ticket and session steps
in one plan, stacked branches, automatic rebase, writing the epic in Jira, an orchestrator under WSL.

## 9. Design

Figma « Redesign · Graphite & Signal », section **Jira epic × cohorte · 72–74**, *pending validation*:

| Frame | Dark | Light |
|---|---|---|
| 72 · Pick up an epic | [`449:47166`](https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=449-47166) | `449:50512` |
| 73 · The order to approve | [`449:47333`](https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=449-47333) | `449:50699` |
| 73b · CP0 in one sitting | [`449:50511`](https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=449-50511) | `449:51281` |
| 74 · Conducting through cohorte | [`449:47612`](https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=449-47612) | `449:50984` |

Note: [`449:47909`](https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=449-47909). Built from 67, 61 and 60c. Not drawn yet (EP-1): the CP1, CP2 and
CP3 cards inside the fleet, the error and hold states, the narrow widths.

## 10. Breakdown

Jira epic **FRAN-103**.

| | Jira | Scope | Size |
|---|---|---|---|
| EP-0 | FRAN-104 | Live probe of cohorte, then spec and amendments | M |
| EP-1 | FRAN-105 | Design: validate, draw the missing states | M |
| EP-2 | FRAN-106 | Contract + core: epics and their tickets | M |
| EP-3 | FRAN-107 | The cohorte-driven fleet step | L |
| EP-4 | FRAN-108 | Core driver: file, fetch, take, host | L |
| EP-5 | FRAN-109 | Epic orchestrator: launch, gate, CLI status | L |
| EP-6 | FRAN-110 | Epics tab (72), merged last | M |
| EP-7 | FRAN-111 | Plan of tickets and the CP0 sitting (73, 73b) | M |
| EP-8 | FRAN-112 | Fleet cards and roster (74) | L |
| EP-9 | FRAN-113 | PR merged on GitHub, Stop all, cost limit | M |
| EP-10 | FRAN-114 | cohorte upstream, optional | S |
| EP-11 | FRAN-115 | Real run on a 3-ticket epic, guide page | M |

Order: (EP-0 ∥ EP-1) → (EP-2 ∥ EP-3) → EP-4 → EP-5 → (EP-7 ∥ EP-8 ∥ EP-9) → EP-6 → EP-11. EP-10 is
independent. EP-6 opens the entry point, and every push to `main` ships, so it goes last.

## 11. Live probe (FRAN-104, 2026-12-13)

Windows 11, Claude Code 2.1.345, `cohorte` 4.2.0 (global install) and 4.3.0 (local copy), a one-file
project in a private throw-away GitHub repository, `cohorte ui` closed throughout.

**Both versions share one state per machine**: `cohorte.projects.json`, `cohorte-ui/` (tickets,
features, runs, drives, leases) and the installed `commands/` all live in
`$CLAUDE_CONFIG_DIR`, else `~/.claude`. Each version therefore ran on its own temporary
`CLAUDE_CONFIG_DIR`. Two consequences for Francois:

- what cohorte knows about a ticket depends on the **account** a command runs with;
- every verb that is not a read goes over **all** the registered projects and sends any feature it
  finds interrupted to CP2 (`recover()`). In 4.2.0 even `autopilot --status` and `ticket list` do.

**Cost: $0.** The two config dirs were never signed in to Claude, so no paid pipeline ran. The features
that reached `pr` were **adopted**: branch, PR and a spec marked `shipped` were written by hand, then
`cohorte adopt`. They never went through CP0, CP1 or CP3. The user agreed to that shortcut.

### 11.1 A merge made on GitHub (*observed*, same on 4.2.0 and 4.3.0)

| Step | `phase` | ticket `status` | `feature.pr.state` | `rest` |
|---|---|---|---|---|
| `adopt`, PR open | `pr` | `pr` | `OPEN` | `pr`, exit 0 |
| `autopilot <id> --detach`, PR still open | `pr` | `pr` | `OPEN` | exit 0, `detached: null`, about 2 s, no run started |
| PR merged on GitHub, nothing run | **`pr`** | `pr` | **`OPEN`** | `pr` |
| `autopilot <id> --detach` | **`closing`** in under 4 s | `pr` | `MERGED` | `closing`, exit 0 after about 2 s |
| its `learn` run ends | `closing` | `pr` | `MERGED` | `closing` |
| its acceptance run fails | `acceptance` | **`pr`** | `MERGED` | `acceptance` |

- **The hypothesis holds.** Nothing notices the merge until a driving verb runs; then one command closes
  the feature. The command is safe to send while the PR is still open.
- After the merge cohorte starts **three more runs**: `learn`, `acceptance`, `reconcile`. They cost
  money, so a step's cost keeps rising after it is done.
- **The ticket's status cannot be trusted after a merge.** When the acceptance note fails it stays `pr`
  while the phase says `acceptance`, and CP4 is then refused (*checked*: `accept` wants the ticket in
  `acceptance`).

### 11.2 The base of `take` after a remote merge (*observed*, same on 4.2.0 and 4.3.0)

| | Base of the new worktree |
|---|---|
| No isolation script | the **stale** local `origin/main`: the merge is missing, exit 0, no warning |
| With `scripts/new-feature.sh` | the merge commit: the script fetched |
| With the script, remote unreachable | the **stale** `origin/main`, exit 0, no warning |

On Windows the script runs through whichever `bash` comes first on `PATH`. The probe had Git Bash first;
from a GUI app it can be the WSL one (*not verified*).

### 11.3 A drive killed while `closing` (*observed*)

The feature goes **back to `cp2`** (*cohorte ui restarted while this feature was running — continue to
resume*) although it was merged. The features killed here had been adopted from a spec marked `merged`,
so `feature.pr` was `null`; that a real PR keeps `state: MERGED` at `cp2` is *checked*, not observed. In 4.2.0 the next status poll is enough, and Francois polls every
3 s; in 4.3.0 the status stays `closing` until the next driving verb. A reboot, or a permission asked
during `learn` (*checked*, `park()`), has the same effect. ⇒ **`done` is final, and a merged PR means
done whatever the phase says.** What *Continue* does on such a CP2 is *not verified*.

### 11.4 Other facts met on the way

- `feature.pr` is an **object** `{ number, url, state, checks }` (*observed*). Francois reads it as a
  string (`documents.rs`, `s(v, "pr")`), so `CohorteFeature.pr` is always `null` today: no PR link on the
  CP3 card, no PR state to project from. The ticket's own `pr` is the string `"#2"`.
- A `yes` sent through a pipe to CP0 is refused: exit 5, nothing moves. (Sent by mistake during the
  probe, against its own rules, on a throw-away ticket.)
- CP0 for 7 tickets, one typed `yes` each, took the user about **15 s**.
- `cohorte metrics` takes `--days=N`, as Francois sends it; `--days N` is refused by both (*observed*).

### 11.5 Fixtures

`src-tauri/src/cohorte/fixtures/v4.2.0/` and `v4.3.0/`, scrubbed of paths, pids and the repository name:
`status-pr-open`, `autopilot-pr-still-open`, `autopilot-pr-merged`, `status-closing-learn`,
`status-closing-acceptance-note`, `status-acceptance-note-failed`, `status-closing-drive-killed` and
`status-closing-back-to-cp2` (adopted as merged, `pr: null`), `take-no-lead`, `ticket-list-merged-epic`; and for 4.3.0
`watch-pr-merged.ndjson`, the `watch --json` stream of a merge.

### 11.6 Not verified

| What | How to check it by hand |
|---|---|
| The full path on one feature, CP0 → PR, with its real cost: phases `provisioning`, `cp1`, `freezing`, `autopilot`, `cp2`, `cp3`, `shipping` | In a cohorte project: `ticket create --status validate`, `ticket move <id> backlog` (type `yes`), `take <id> --detach`, then each checkpoint at a terminal; run `autopilot <id> --status --json` in a loop and keep one document per change. EP-11 does it on a real epic |
| `merging` then `closing`, after `cohorte merge <id>` | Same feature, at `pr`: type `cohorte merge <id>` and `yes` |
| `acceptance` with its note, then `done` | `cohorte accept <id> ok`, then `yes` |
| `abandoned` in real, and the ticket going back to `backlog` (*checked*, and in the older stand-in fixture) | `cohorte checkpoint <id> abandon`, then `yes`, then `--status --json` |
| A `take` right after Francois's own `git fetch origin` | Merge a PR on GitHub, `git fetch origin`, `take <id> --no-lead`, compare the new branch with `origin/main` |
| A merged **PR** still reading `state: MERGED` after its feature went back to CP2 | Merge a PR on GitHub, `autopilot <id> --detach`, kill the drive during `learn`, then any driving verb and `--status --json` |
| *Continue* on a merged feature sent back to CP2 | Kill the drive during `learn`, then `cohorte checkpoint <id> continue --note "…"` |

`phase: failed` was not met either; it is *checked* only (a worktree that cannot be created).

## 12. Decisions (Antoine, 2026-12-13)

D1 to D7 follow the recommendations of §8, with D1 corrected by §11.3: **done = PR merged, and final**.
D8, from FRAN-109: an **epic orchestrator ignores the user's own permission rules** and auto-allows the
`francois` commands only. They are written as rules in `specs/jira-epic-cohorte.md`, whose §10 also holds the
answers of 2026-12-14: D8 in `auto` mode, and what *Retry* does.

## 13. FR-30 probe (FRAN-109, 2026-12-15)

Claude Code **2.1.345**, the installed native CLI (`~/.local/bin/claude`). A temporary directory with
its own `.claude/settings.json` and `.claude/settings.local.json`, and `CLAUDE_CONFIG_DIR` pointed at a
temporary user directory with its own `settings.json` and `.claude.json`: `~/.claude` was never read
or written. Every settings file carried a `SessionStart` hook writing a marker file, `defaultMode:
"plan"` and an `allow` rule. The input was `/cost` over `--input-format stream-json`, answered
locally: **no model call**, `total_cost_usd: 0` on every run. Five runs in all.

| Run | Flags | Hooks that ran | `permissionMode` in `init` | MCP servers in `init` |
|---|---|---|---|---|
| baseline | none | user, project, local | `plan` (the files') | user, project, local |
| epic | `--setting-sources ""` `--settings '{hooks: flag}'` `--permission-mode auto` | flag only | `auto` | none |
| joined form | `--setting-sources=` | none | `default` (no `--permission-mode` given) | — |

**Observed**: the three sources' hooks and `defaultMode` stop applying; a hook given by `--settings`
still runs, so the `--settings` of #280 still travels; the user, project and local MCP servers are
gone (and `enableAllProjectMcpServers` with them, being a local setting).
**Inferred, not observed**: that an `allow` rule of those files is ignored (it lives in the same
files, whose hooks and `defaultMode` were ignored), and that the `ask` / `autoMode.hard_deny` of
`--settings` keep their effect under this flag (the `--settings` source loads; what it does in `auto`
was probed by #280). Observing either needs a model call.
**Also dropped**: `env`, `apiKeyHelper`, `model` and the plugins enabled in those files. An account
whose access rests on an `apiKeyHelper` or an `env` (a proxy, Bedrock) in the user's settings cannot
run an epic's orchestrator.

Chosen: `--setting-sources=` (joined, so no empty argument has to cross a Windows command line).
Not `--settings`: `claude_auto::effective_mode` would read it as a profile's and fall back to
`acceptEdits`. Not `--restricted` (it removes Bash unless `--tools` names it and confines the file
tools), `--bare` or `--safe-mode` (they change much more). `jira_epic_start` refuses with
`JIRA_EPIC_CLI_UNSUPPORTED` when `claude --help` does not name the flag.
