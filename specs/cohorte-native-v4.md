---
id: cohorte-native-v4
feature_id: cohorte-native-v4
title: Cohorte 4 — native integration over the company-flow CLI
status: in-review
branch: feat/cohorte-native-v4
created: 2026-12-03
depends_on: [projects, multi-account, multiple-shells, notifications, command-palette, app-shell, sessions-sidebar]
reviewed_base: f1334786c3ee69e1bbf999805338976390031100
reviewed_digest: 451476e308ca53bc
design_files: ["figma:YEY4c6AiWq1bKYuaju9qdV?page=124:2 (Graphite & Signal redesign; adapt retired frames 25–28, see §8)"]
---

# Cohorte 4 — native integration over the company-flow CLI

## 1. Summary

Cohorte 4.2.0 (`npm i -g cohorte`, 2026-11-24) drives a ticket from validation to acceptance —
tickets, a lead that frames them, checkpoints CP0–CP4, an autopilot that builds → reviews → fixes →
verifies, merge and acceptance — and exposes all of it as `cohorte <verb> --json` with meaningful exit
codes. This feature makes that flow visible and drivable from Francois: the core detects a Cohorte
project, **polls the CLI** and turns successive documents into change events; the frontend shows
tickets, a feature view, the checkpoint waiting on you (roster "Needs you", notification, inline card),
relays the answers Cohorte lets a pipe give, runs the decisions only a person may take **inside the
session screen** — the command runs in a core-owned PTY and the user types Cohorte's `yes` into the
waiting card itself — launches the `/cohorte-*` skills in a session, and shows health and
cost in Settings · Cohorte.

It replaces the integration retired in #197 (Cohorte v3 runner + Python `cohorte/1` service), whose UI
is partly reused (§10). It also replaces `francois-plugin-cohorte` for the same project: there is never
a native view and a plugin view of the same thing at once (FR-40).

Source of truth for Cohorte's behaviour: the published `cohorte@4.2.0` package (`bin/flow.js`,
`lib/doctor.js`, `ui/dist-server/server/{features,tracker,flow}.js`). Shapes quoted in §5 were read
there; phase 0 pins them with captured fixtures (FR-3).

Decisions taken in the planning doc (2026-12-03): polling of the CLI, not `cohorte ui`'s private SSE ·
no double view with the plugin — replace it · an upstream request for an event stream is filed ·
`CLAUDE_CONFIG_DIR` = the account of the session in use · Figma frames 25–28 adapted if possible,
redrawn otherwise · pause/cancel: not available in 4.2.0, requested upstream, `abandon` (in-card confirmation)
meanwhile (left unanswered in the doc — this default stands until changed).

## 2. Goals & non-goals

- **Goals**
  - Detect a Cohorte 4 project (main checkout or a git worktree of it) and the CLI's version.
  - Show the project's tickets and, per ticket, its feature: phase, open checkpoint, what waits, the
    autopilot drive's last lines, cost.
  - Surface what waits on the user — checkpoint (exit 2), parked question (exit 3) — in the roster,
    as a desktop notification and as an inline card.
  - Relay the answers Cohorte accepts from a pipe: `take`, `lead --note`, `checkpoint` CP1 approve /
    correct / abandon-request, CP2 continue / correct, `autopilot --detach`, `ticket create
    --status validate`.
  - Take every person-only decision (CP0, CP2 reframe, CP3 approve, merge, accept, abandon, take-over,
    ticket to backlog) **in the session screen**: the waiting card runs the command in a core-owned PTY and shows
    Cohorte's own confirmation prompt; the user types the answer in the card. No terminal tab.
  - Launch `/cohorte-po`, `/cohorte-lead <ticket>`, `/cohorte-brainstorm`, `/cohorte-spec`,
    `/cohorte-patch`, `/cohorte-loop <id>` in a session.
  - Settings · Cohorte: `doctor --json`, `metrics --json`, CLI version, detection state.
- **Non-goals**
  - Writing `yes` (or any answer to a confirmation prompt) on the user's behalf — ever. No button
    produces the answer; only characters the user typed reach the PTY.
  - Reading or writing Cohorte's state files (feature records, leases, tickets, journal) — CLI only.
  - Subscribing to `cohorte ui`'s `/api/stream` (private, token-gated, undocumented).
  - Pause / resume / cancel of a drive (no such verb in 4.2.0).
  - `cohorte new-project`, the full ticket board, the founding flow — `cohorte ui` keeps those.
  - Restoring the Cohorte dev pipeline inside the Francois repo.
  - Cohorte 3.x / the Python service (retired; `cli-incompatible`).

## 3. User stories / flows

1. **A checkpoint waits.** The autopilot of ticket `T-42` in project `orbit` reaches CP2 with a parked
   question. Within ≤ 3 s the roster shows `orbit · T-42` under WAITING ON YOU, a notification fires
   ("Cohorte — T-42 asks a question"), and the session panel's Cohorte tab shows the question card.
   The user types an answer and clicks **Continue** → `cohorte checkpoint T-42 continue --note "…"`;
   the card shows busy, then the feature moves on and the row leaves WAITING.
2. **Ship needs a person.** The feature reaches CP3. The card shows **Approve and ship…**. Clicking
   it expands a confirmation strip in the same card: the core has started
   `cohorte checkpoint T-42 approve` in a PTY, the strip shows Cohorte's prompt verbatim and a field
   "Type yes to confirm". The user types `yes` + Enter; the strip shows Cohorte's result (the PR
   link) and collapses; the next poll sees `pr`. **Cancel** (or `Esc`) kills the PTY — nothing ran.
3. **Take a ticket.** In the Tickets list the user picks `T-43` → **Take** →
   `cohorte take T-43 --detach`. The feature appears in `framing`; the lead's question shows as a
   card; the user replies (`lead --note`), then approves CP1 → autopilot starts (Cohorte starts it).
4. **Driven elsewhere.** `cohorte ui` drives `T-42`. Every action returns exit 4; the card is
   read-only with "Driven by cohorte ui (pid 812)" and a **Take over…** button that opens the same
   in-card confirmation (person-only).
5. **New idea.** From the Cohorte actions menu (`Ctrl/Cmd+Shift+C`, palette, composer control) the
   user picks **Talk to the product owner** → a new session in the project starts with
   `/cohorte-po` as its first message.
6. **Health.** Settings · Cohorte for `orbit` shows `cohorte 4.2.0 · 11 ok · 2 warn`, the failing
   checks with their `fix`, and the 30-day cost.

Keyboard: `Ctrl/Cmd+Shift+C` opens the actions menu; on a focused checkpoint card `Enter` = primary
action, `Esc` = blur (gate-keys reuse); `n` in the Tickets list = New ticket.

## 4. Functional requirements

### 4.1 Core — module, spawn, detection

- **FR-1 [core]** Module `src-tauri/src/cohorte/` (domain `cohorte`, re-added to CONVENTIONS.md
  §Domains). `mod.rs` owns the model; children: `cli` (spawn), `detect`, `documents` (parsing),
  `poller`, `actions`, `commands` (Tauri commands).
- **FR-2 [core]** Every spawn: argv only, never a shell; binary `cohorte` resolved through
  `process_util`'s login-shell PATH; `cwd = root`; always `--json --no-interactive --project <root>`
  where the verb takes them; env = Francois' env **minus `COHORTE_RUN_ID`**, plus
  `CLAUDE_CONFIG_DIR` per FR-9; stdin closed; timeout 10 s (`doctor`/`metrics` 30 s); stdout capped
  at 4 MiB (over → `COHORTE_OUTPUT_INVALID`); stderr kept (≤ 2 KiB, sanitised) for error detail.
  At most one spawn at a time per root.
- **FR-3 [core]** Phase 0 captures fixtures from a real `cohorte@4.2.0` on a throwaway project for
  every document in §5 (each exit code 0–5 at least once) into `src-tauri/src/cohorte/fixtures/v4.2.0/`.
  Parsers are tested against them. Unknown fields are ignored; a missing required field →
  `COHORTE_OUTPUT_INVALID`.
- **FR-4 [core]** Detection `cohorte_detect(startDir)`: walk up from `startDir`; a directory is a
  Cohorte root iff it holds `PIPELINE.md` **and** `.claude/pipeline.json` (Cohorte's own test).
  When `startDir` is inside a linked worktree, resolve `git rev-parse --git-common-dir` and test the
  main checkout too; the worktree's own root wins if it qualifies. Result cached per `startDir`,
  invalidated on project switch or `cohorte_refresh`.
- **FR-5 [core]** CLI probe `cohorte version` (5 s), first semver token. Supported range
  `>=4.2.0 <5.0.0`. States: `not-detected` · `cli-missing` · `cli-incompatible` (incl. any 3.x) ·
  `detected`. Probe cached per process, re-run on `cohorte_refresh`.
- **FR-6 [core]** Francois never opens a file under the Cohorte root or `CLAUDE_CONFIG_DIR` for
  writing, and reads only the two detection markers.

### 4.2 Core — polling and events

- **FR-7 [core]** One poller per detected root, started when a project with that root is open in
  Francois, stopped when none is. Cadence:
  | document | when | interval |
  |---|---|---|
  | `ticket list --json` | always | 15 s |
  | `autopilot <id> --status --json` | per *active* feature (phase not `done`/`abandoned`/`failed`, or exit 2/3/4 last time) | 3 s |
  | `doctor --json` | Settings · Cohorte open, or every 10 min | — |
  | `metrics --json --days 30` | Settings · Cohorte open | on open |
  Backoff ×2 per consecutive failure up to 60 s; the app window hidden → intervals ×4.
- **FR-8 [core]** The poller diffs each new document against the last one kept for the same key and
  emits only changes on `francois://cohorte/event` (§5). First document after start = a full
  `snapshot` event. The frontend never polls the CLI itself.
- **FR-9 [core]** `CLAUDE_CONFIG_DIR` for a spawn = the `configDir` of the account of the session the
  action comes from; for polling and Settings, the account of the most recently focused session in
  that project, else the project's default account; `configDir: null` → variable unset. The account
  used is reported in every document event (`accountId`).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-4.)* A verb the **core** sends on its own,
  for an epic, has no session: it uses the project's default account, the one the poller already
  reads with. It must be the same one, because cohorte keeps its tickets per config dir: filed with
  one account, a ticket is invisible to another.
- **FR-10 [core]** Exit codes map to `CohorteWaiting.code`: 0 `none`, 2 `checkpoint` or `lead`,
  3 `question`, 4 `elsewhere`, 5 `person`, 1 `error`. Exit 1 with a parseable document → the
  document wins (`failed` features exit 1); without → `COHORTE_CLI_FAILED`.

### 4.3 Core — actions

- **FR-11 [core]** `cohorte_act(root, action)` runs exactly one relayed verb (§5 `CohorteAction`),
  then triggers an immediate poll of that ticket. Allowed: `take` (+`--detach`), `lead --note`,
  `checkpoint <cp1 approve|correct · cp2 continue|correct> --note`, `autopilot --detach`, `ticket
  create --status validate`. Any other verb is not representable in the contract. CP2 `reframe` is
  **not** relayed: cohorte 4.2.0's `bin/flow.js` relays only `cp1 approve|reply` and `cp2
  continue|correct` from a pipe and refuses anything else with exit 5, so a reframe is a person-only
  decision (`cp2-reframe`, FR-14).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-4.)* The core may send `ticket create`,
  `take`, `autopilot --detach` and `autopilot --pause` itself for an epic the user approved, one at a
  time per root, through the same function and the same allow-list. It never sends `lead`, a
  `checkpoint` answer or a person-only decision.
- **FR-12 [core]** `--note` text is the user's own words, passed as one argv element, ≤ 8 KiB,
  control characters stripped except `\n`. Every relayed checkpoint answer (CP1 approve/correct, CP2 continue/correct)
  requires a non-blank note; Francois never supplies a default text (decision 2026-12-07).
- **FR-13 [core]** Exit 4 → `COHORTE_DRIVEN_ELSEWHERE {by, pid}`; exit 5 → `COHORTE_PERSON_ONLY`
  (should not happen for allowed verbs; logged as a contract bug).
- **FR-14 [core]** `cohorte_confirm_start(root, decision)` spawns the person-only command
  (§5 `CohortePersonDecision`) in a core-owned PTY (portable-pty; same argv rules as FR-2 except no
  `--no-interactive`/`--json`, and stdin = the PTY), 80×24, one per root at a time; streams its output
  as `confirm.output` events; ends with `confirm.exited {exitCode}`. Timeout: 5 min without input →
  killed.
- **FR-15 [core]** `cohorte_confirm_input(confirmId, text)` forwards `text` + `\r` to that PTY. The
  core accepts it only while the PTY is alive, ≤ 256 chars, printable characters only (no control
  bytes, no `\r`/`\n` inside). It is the **only** write path to that PTY. `cohorte_confirm_cancel`
  kills it.
- **FR-16 [core+front]** No code path writes to a confirmation PTY except FR-15, and FR-15 is called
  only from the card's input field on a user `keydown Enter` / submit event, with the field's value
  as typed. No default value, no autofill, no paste of a canned `yes`, no programmatic submit. Covered
  by a test that greps the frontend for `cohorte_confirm_input` callers (exactly one) and a core test
  that the PTY receives nothing before the first input call.

### 4.4 Frontend — state and linkage

- **FR-20 [front]** `src/lib/cohorteStore.ts` (zustand) keyed by root: detection, tickets, features,
  waiting, health, metrics; fed only by `francois://cohorte/event`; `src/lib/api.ts` wrappers for
  every command in §5.
- **FR-21 [front]** A session is linked to a feature when its cwd is the feature's `worktree` or the
  session's branch equals the feature's `branch`; otherwise to the project only.
- **FR-22 [front]** Detection runs for every open project on project open and on `cohorte_refresh`
  (palette "Cohorte: Refresh").

### 4.5 Frontend — views

- **FR-30 [front] Session panel · Cohorte tab** (sessions in a detected project): the linked feature
  (phase strip, waiting card, drive tail ≤ 20 lines, cost) or, unlinked, the project's waiting
  features. Empty state per §8.
- **FR-31 [front] Waiting card** — one per waiting feature:
  - `lead`: the lead's reason + reply box → **Reply** (`lead --note`).
  - `checkpoint` CP1: **Approve** (`checkpoint approve --note`, the user's words required) · **Correct** (reply box) ·
    **Abandon…** (confirmed in the card).
  - `question` / CP2: the question(s) + answer box → **Continue** · **Correct** · **Reframe…** ·
    **Abandon…**. Reframe and Abandon are confirmed in the card; Reframe requires the answer box's
    text (Cohorte refuses a reframe without words) and runs `checkpoint <t> reframe --note=<text>`
    without `--detach` — 4.2.0 runs a confirmed reframe in the foreground regardless, so the strip
    follows the lead's re-framing turn until it rests. A confirmed reframe clears the answer box.
  - CP2 parked on a question Cohorte answers **only at a terminal** (a security / irreversible /
    cost question met by a detached drive). cohorte ≥ 4.3.0 marks it with `answerAt: "terminal"` on
    `rest` and on `feature.checkpoint`; the core copies it to `CohorteWaiting.answerAt` (only the value
    `terminal`; unknown values dropped) and the card reads the field first. Without the field
    (4.2.0 says so only in prose) the card falls back to the reason containing "answered only at the
    terminal" and/or `` run `cohorte autopilot ``. Either way: **no Continue** (the
    detached drive re-asks and re-parks at CP2, forever), Correct, Reframe… and Abandon… stay, and the card
    explains that Cohorte takes this answer only at a terminal and shows the exact command
    `cohorte autopilot <id> --project <root>` with a **Copy** button. Without the phrase the card is
    the plain CP2 card.
  - CP3: summary + PR link → **Approve and ship…** · **Correct** · **Abandon…** — approve and abandon
    confirmed in the card.
  - CP0 / CP4 / merge: action buttons all confirmed in the card (`ticket move … backlog|rejected`,
    `accept ok|not-quite`, `merge`).
  - `elsewhere`: read-only, "Driven by <cohorte ui | another terminal> (pid N)", **Take over…**
    (confirmed in the card).
  - `failed`: the error + **Retry** (`autopilot --detach`).
  A busy state per card while an action runs; errors inline under the buttons (reuse `GateCard`).
- **FR-32 [front] In-card confirmation**: a "…" button calls `cohorte_confirm_start` and expands a
  confirmation strip inside the waiting card (session panel or feature view): Cohorte's PTY output
  rendered as plain monospace text (ANSI stripped), an empty input "Type yes to confirm", **Cancel**.
  Enter submits the field as typed (FR-15/16). After `confirm.exited`: exit 0 → the strip shows the
  last output lines for 3 s then collapses; non-zero → the output stays with **Close**. One strip per
  root at a time; a second "…" while one is open focuses the open one.
- **FR-33 [front] Tickets list** (main-pane tab `cohorte:<root>`, palette "Cohorte: Tickets"): rows
  grouped by Cohorte status (`validate · backlog · framing · building · checkpoint · pr · acceptance ·
  done`, `discussion`/`rejected` collapsed), each with id, title, type, priority, feature phase and
  a waiting badge. *(Layout, rows and CP0 amended by `cohorte-tickets-panel`.)* Row actions: **Take** (backlog), **Open** (feature view). **New ticket** opens a
  sheet (title, need, type, criteria) → `ticket create --status validate`.
- **FR-34 [front] Feature view** (`cohorte:<root>/<ticket>`), layout from Figma `26 · Cohorte / Run
  view` (156:15293): header (title, ticket, a **status pill** — Waiting on you · Lead is working ·
  Autopilot is running · Driven elsewhere · Failed · Abandoned · Done · Nothing running — with how
  long, cost); a **five-step track** (Frame · Build · Review · Ship · Close, folding Cohorte's ten
  phases; an open checkpoint sits on its own step; a failed/abandoned feature shows the step it
  stopped in) whose labels share a grid column with their segment; then the waiting card or a
  **Now** line, the **ticket** (need, criteria), the lead's **plan** (summary, open questions,
  criteria, tasks per surface, assumptions, risks), the **runs** (stage, model, duration, cost,
  state — a run still marked running on a finished feature reads *stopped*), the **decisions**
  (who chose what, when), and an aside with the drive's log and the facts (phase, branch, worktree,
  PR, cost, started, updated). Sections without data are not drawn. Amended 2026-12-07
  (`feat/cohorte-ticket-screen`); layout amended 2026-12-11 by `cohorte-readable`.
- **FR-35 [front] Roster**: a session linked to a waiting feature goes under WAITING ON YOU with the
  ask ("T-42 · CP2 question"); waiting features with no linked session appear as a project-level row
  in the same group. No inline Allow/Deny for Cohorte rows (answers need text or a typed confirmation).
- **FR-36 [front] Notifications**: on transition into `checkpoint`/`lead`/`question`, and into
  `failed`, a desktop notification per the notifications feature's rules (focus gate, prefs);
  `audio-cues` class "attention" for the first three.
- **FR-37 [front] Actions menu**: `Ctrl/Cmd+Shift+C`, palette "Cohorte: …", composer control. Items:
  Talk to the product owner (`/cohorte-po`), Frame a ticket (`/cohorte-lead <ticket>` — ticket
  picker), Brainstorm (`/cohorte-brainstorm`), Write a spec (`/cohorte-spec`), Patch a bug
  (`/cohorte-patch`), Loop a feature (`/cohorte-loop <id>`), Doctor (`/cohorte-doctor`). Each sends
  the slash command as the first message of a new session in the project (current account), or into
  the focused idle session of that project when the user holds `Alt`.
- **FR-38 [front] Settings · Cohorte** (per project): detection line (`<root> · cohorte <version> ·
  account <label>`), `doctor` summary + every check not `ok`/`skip` with its `detail` and `fix`,
  30-day cost from `metrics`, an **Install** hint when `cli-missing`
  (`npm i -g cohorte`), an "unsupported version" line with the range when `cli-incompatible`, and
  "Not a Cohorte project — run /cohorte-init-pipeline" with a button (FR-37 path) when
  `not-detected`.
- **FR-39 [front] Demo mode** (`VITE_FRANCOIS_DEMO=1`): a fake project with one ticket per waiting
  kind, from the fixtures.

### 4.6 Plugin coexistence

- **FR-40 — retired 2026-12-07** (the extension itself is retired; native is the only path; the
  hiding code is removed — an installed copy is an ordinary extension the user removes with
  `francois ext remove cohorte`). Original text, kept for history:
  When the native integration is `detected` for a project, the
  `francois-plugin-cohorte` extension's panels are hidden for that project (its tab and pin), with a
  one-line note in the extension's row: "Replaced by the built-in Cohorte integration". Detection
  `not-detected` / `cli-*` leaves the plugin untouched.

## 5. API contract

File `contract/cohorte-native-v4.ts`. Imports `Result`, `AppError`, `ProjectId`, `SessionId`,
`AccountId` from `contract/common.ts`; adds error codes to `contract/error-code.ts`.

```ts
import type { Result, ProjectId, SessionId, AccountId } from './common';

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
}

export type CohorteWaitingCode = 'none' | 'lead' | 'checkpoint' | 'question' | 'elsewhere' | 'person' | 'error';

export interface CohorteWaiting {
  code: CohorteWaitingCode;
  /** Cohorte's `rest.waiting` word (phase name, 'question', 'lead', 'elsewhere', 'failed', …). */
  word: string;
  reason: string | null;
  questions?: unknown[];         // CP2 questions as Cohorte sends them; rendered as text
  driver?: { by: 'ui' | 'terminal'; pid: number };
  answerAt?: 'terminal';         // cohorte ≥ 4.3.0 only (rest / checkpoint `answerAt`); FR-31
}

export interface CohorteDrive {
  pid: number;
  log: string;                   // path of the drive's log
  running: boolean;
  tail: string[];                // last lines, oldest first, ≤ 20 kept
}

export interface CohorteFeatureState {
  feature: CohorteFeature;
  waiting: CohorteWaiting;
  drive: CohorteDrive | null;
  accountId: AccountId | null;
  polledAt: number;              // epoch ms
}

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

// ---------- francois:cohorte:act ----------
export type CohorteAction =
  | { verb: 'take'; ticket: string }                                            // take <t> --detach
  | { verb: 'lead'; ticket: string; note: string }
  | { verb: 'checkpoint'; ticket: string; cp: 'cp1'; action: 'approve' | 'correct'; note?: string }
  | { verb: 'checkpoint'; ticket: string; cp: 'cp2'; action: 'continue' | 'correct'; note?: string }   // reframe is person-only: CohortePersonDecision 'cp2-reframe'
  | { verb: 'autopilot'; ticket: string }                                       // autopilot <t> --detach
  | { verb: 'ticket-create'; title: string; need?: string; type?: 'feature' | 'bug' | 'tech'; criteria?: string[] };
export interface CohorteActPayload { root: string; sessionId?: SessionId; action: CohorteAction }
export interface CohorteActData { exitCode: number; feature: CohorteFeatureState | null; ticket: CohorteTicket | null }
// invoke('cohorte_act', p): Promise<Result<CohorteActData>>
// errors: COHORTE_NOT_DETECTED, COHORTE_DRIVEN_ELSEWHERE {by, pid}, COHORTE_PERSON_ONLY,
//         COHORTE_CLI_FAILED {exitCode, stderr}, COHORTE_CLI_TIMEOUT, COHORTE_OUTPUT_INVALID, INVALID_INPUT

// ---------- francois:cohorte:confirmStart / confirmInput / confirmCancel ----------
export type CohortePersonDecision =
  | { kind: 'cp0'; ticket: string; to: 'backlog' | 'rejected' }                 // ticket move
  | { kind: 'cp1-abandon' | 'cp2-abandon' | 'cp3-abandon'; ticket: string }     // checkpoint <t> abandon
  | { kind: 'cp3-approve'; ticket: string }                                      // checkpoint <t> approve
  | { kind: 'cp2-reframe'; ticket: string; note: string }                        // checkpoint <t> reframe --note=<text> (note required, non-blank)
  | { kind: 'merge'; ticket: string }
  | { kind: 'accept'; ticket: string; verdict: 'ok' | 'not-quite' }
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
```

*(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-3.)* Seen on the real 4.2.0 and 4.3.0: `feature.pr` is an
**object** `{ number, url, state, checks }`, not a string, so `CohorteFeature.pr` has always been `null`.
`CohorteFeature` gains `pullRequest?: CohortePullRequest | null`, and `pr` becomes its `url`. Fixture:
`status-pr-open.json`.

New `ErrorCode` members: `COHORTE_NOT_DETECTED`, `COHORTE_CLI_MISSING`, `COHORTE_CLI_INCOMPATIBLE`
(`{version, supportedRange}`), `COHORTE_CLI_FAILED` (`{exitCode, stderr}`), `COHORTE_CLI_TIMEOUT`,
`COHORTE_OUTPUT_INVALID`, `COHORTE_DRIVEN_ELSEWHERE` (`{by, pid}`), `COHORTE_PERSON_ONLY`,
`COHORTE_CONFIRM_BUSY`, `COHORTE_CONFIRM_GONE`.

## 6. Data & state

- **Core**: per root — detection, CLI probe, last `ticket list` document, last `autopilot --status`
  document per feature, last health; poller handle; in memory only (Cohorte owns persistence).
- **Frontend**: `cohorteStore` mirrors the core per root; UI-only state (open cards, drafts of replies)
  in component state. Reply drafts survive a tab switch (store keyed by `root/ticket`), not a restart.
- **Derived**: roster WAITING rows, notification transitions (`previousWaiting` → `code`), the
  plugin-hidden flag per project (FR-40).

## 7. Edge cases & errors

| Case | Behaviour |
|---|---|
| `cohorte` not on PATH | `cli-missing`; Settings shows install hint; no poller |
| 3.x or ≥ 5.0 installed | `cli-incompatible` with version + range; no poller |
| Repo has `PIPELINE.md` but no `.claude/pipeline.json` | `not-detected` (matches Cohorte's test); Settings suggests `/cohorte-init-pipeline` |
| Opened from a worktree of a Cohorte repo | root = the worktree's own root when it qualifies, else the main checkout with `viaWorktree: true` (FR-4, decision 2026-12-03) |
| Spawn > 10 s | killed; `COHORTE_CLI_TIMEOUT`; `poll.error`, backoff |
| Output > 4 MiB or unparseable | `COHORTE_OUTPUT_INVALID`; last good document kept |
| Exit 4 on an action | card read-only, "Driven by …", Take over… confirmed in the card |
| Exit 5 on a relayed verb | `COHORTE_PERSON_ONLY`; card offers the in-card confirmation; logged |
| Ticket disappears from the list | `ticket.removed`; its feature view shows "Ticket no longer exists" |
| Session's account has no `configDir` | `CLAUDE_CONFIG_DIR` unset (Cohorte's default `~/.claude`) |
| Two accounts see different Cohorte state | each document event carries `accountId`; the view labels the account |
| `python3` missing (gate hook fails) | not ours to fix; the existing "missing python3" banner covers sessions |
| Francois launched with `COHORTE_RUN_ID` set | stripped from every spawn (FR-2) |
| WSL project | spawns and the confirmation PTY go through the project's runtime (wsl-filesystem); paths translated |
| User cancels / closes the card before typing | PTY killed; nothing ran; card unchanged |
| User types something other than `yes` | forwarded as typed; Cohorte declines; strip shows its output + Close |
| Confirmation idle 5 min | PTY killed; strip shows "Timed out — nothing was changed" |
| App quits with a strip open | PTY killed with the app; nothing ran |

## 8. Design brief

Adapt the retired integration's Figma frames 25 (gate in a session), 26 (run view), 27/28 (Settings ·
Cohorte, detected / not detected) to the "Graphite & Signal" redesign (file `YEY4c6AiWq1bKYuaju9qdV`,
page `124:2`); redraw only where adaptation fails. New or changed surfaces:

- **Waiting card** (session panel + feature view): violet `--state-attention` left rule + label
  "WAITING ON YOU · CP2"; the question/reason as text; reply box (`--bg-input`); primary action ivory
  `--action-primary`; secondary ghost; "…" actions carry a `ShieldCheck` icon and the hint
  "You confirm by typing yes". Elsewhere variant: neutral, no actions but Take over….
- **Confirmation strip** (inside the waiting card): `--bg-input` block, Cohorte's prompt in Geist Mono
  (`--text-secondary`), an empty single-line field with placeholder "Type yes to confirm", **Cancel**
  ghost button; no primary button (Enter submits). Result state: output lines + **Close**.
- **Tickets tab**: grouped list (`ListRow`), status headings in the roster's style, waiting badge =
  violet dot, phase as a `Tag`.
- **Feature view**: header, phase strip (cyan `--state-running` for the live phase), stages,
  drive tail in Geist Mono on `--bg-card`.
- **Settings · Cohorte**: detection line, health list (green/amber/red dots, `fix` in mono),
  30-day cost figure.
- Light twins for each (`L` frames).

## 9. Acceptance criteria

- [ ] Opening a Cohorte 4.2.0 project (main checkout and a linked worktree) shows `detected` with the CLI version (FR-4, FR-5).
  — 2026-12-07: core verified live against cohorte 4.2.0 (main + worktree); the screen was not observed (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [ ] With `cohorte` absent / 3.0.0 / 5.0.0 the Settings page shows the matching state and no CLI poll runs (FR-5, FR-7).
  — 2026-12-07: states verified at core level (fake 3.0.0 / 5.0.0 binaries, missing); Settings page not observed (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [ ] A feature reaching CP2 with a question appears under WAITING ON YOU and notifies within 3 s of the CLI reporting it (FR-7, FR-35, FR-36).
  — 2026-12-07: CP2 read on the next status poll (core, live) and notify logic unit-tested; roster/notification not observed. A CP2 parked for a security question cannot be answered from the card (defect D1) (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [ ] Continue / Correct / Reply / Approve (CP1) / Take / Autopilot / New ticket each run exactly one argv-only `cohorte` call, visible in the debug log, and the view updates on the next poll (FR-11, FR-31).
  — 2026-12-07: live ✓ for New ticket, Take, Approve, Continue; Reply only on the exit-4 path; Correct and Autopilot not run live; Reframe (not in this list) fails, defect D2 (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [x] Every person-only decision completes inside the waiting card: Cohorte's prompt is shown, the user types `yes`, Cohorte accepts it (exit 0); with nothing typed, nothing reaches the PTY (FR-14…16, FR-32) — core test on the PTY input log + frontend test on the single caller.
  — 2026-12-07: live against cohorte 4.2.0, CP0 empty → exit 5 / `yes` → exit 0 through `confirm::start`; CP3, merge, CP4 by hand at a PTY (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [ ] Exit 4 renders the read-only "Driven by" card (FR-13).
  — 2026-12-07: exit 4 → `COHORTE_DRIVEN_ELSEWHERE {by, pid}` and status → `elsewhere` verified live; the card was not observed (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [x] Spawns never carry `COHORTE_RUN_ID` and carry the session account's `CLAUDE_CONFIG_DIR` (FR-2, FR-9) — unit-tested on the built `Command`.
  — 2026-12-07: `cli.rs` tests green (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [ ] Each actions-menu item starts a session whose first message is the slash command (FR-37).
  — 2026-12-07: unit-tested (`actions.test.ts`); not observed in the app (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [ ] Settings · Cohorte shows doctor's non-ok checks with their fix and the 30-day cost (FR-38).
  — 2026-12-07: real `doctor --json` (exit 1) and `metrics --json` parse; page not observed (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- ~~With the native integration detected, the plugin's panels are hidden for that project (FR-40).~~ Retired 2026-12-07 with the plugin.
  — 2026-12-07: unit-tested (`plugin.test.ts`); not observed in the app (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)
- [x] Parsers pass on every phase-0 fixture, and ignore an added unknown field (FR-3).
  — 2026-12-07: fixture tests green, and every real 4.2.0 document of the live run parsed (validation 2026-12-07: `specs/research/cohorte-native-v4-validation.md`)

## 10. Reuse from `591f29ce^` (retired integration)

| Code | Fate |
|---|---|
| `src/features/cohorte/GateCard.tsx`, `useGateKeys.ts`, `gate-keys.ts` | reuse → waiting card |
| `CohorteRunView.tsx`, `PhasesList.tsx`, `RunLog.tsx`, `run-view.ts` | adapt → feature view |
| `CohorteRosterCard.tsx`, `useCohorteRoster.ts`, `roster.ts`, `notify.ts` | reuse with `CohorteWaiting` |
| `CohorteSettingsPage.tsx`, `settings.ts` | adapt → FR-38 |
| `CohorteActionsMenu.tsx`, `CohorteActionSheet.tsx`, `cohortePaletteCommands.ts`, `useCohorteActionsShortcut.ts` | adapt → FR-37 |
| `PreparationInbox.tsx` | adapt → tickets tab |
| `src-tauri/src/cohorte/cli.rs`, `sanitize.rs`, `detect.rs`, `watcher/` | adapt (spawn bounds, sanitising, worktree detection, polling loop) |
| `python_service/`, `python_rpc.rs`, `catalogue.rs`, `projection/`, `contract/cohorte-{events,integration,actions}.ts`, brainstorm/spec sheets | not restored |

## 11. Phases

0. Fixtures (FR-3) + this spec frozen + contract.
1. Read-only: FR-1…10, FR-20…22, FR-30, FR-33…36, FR-38 (health/metrics), FR-39.
2. Relays: FR-11…13, FR-31 (relayed actions).
3. Person-only decisions in the session screen: FR-14…16, FR-32.
4. Actions menu + plugin replacement: FR-37, FR-40.

Upstream requests (filed separately): `cohorte watch --json` (or `autopilot --follow --json`) event
stream; pause/resume/cancel of a drive; a sanctioned confirmation channel for a host UI such as
Francois (so the in-card PTY can be replaced by an explicit API without weakening the check); a
structured marker on a question that is answered only at a terminal (e.g. `rest.answerAt:
"terminal"`, mirrored on `feature.checkpoint`) instead of prose in `reason`, so a host UI does not
have to match Cohorte's wording to know Continue cannot get past it.

## Remediation

### Decisions — build

- 2026-12-03 — 1 decision (worktree-first root, FR-4), applied in fix 1

### Review 1 — 2026-12-03

- 2026-12-03 — 16 findings (1 HIGH, 8 MEDIUM, 7 LOW), all fixed in fix 1

### Fix 1 follow-ups — 2026-12-03

- 2026-12-03 — 2 findings, all fixed (already in tree, verified in fix 2)

### 2026-12-03 — cohorte-loop round 1

- 2026-12-03 — 1 finding (CRITICAL), all fixed

### Review 2 — 2026-12-03

- 2026-12-03 — 8 findings (2 MEDIUM lead-fixed/core, 6 LOW), all fixed in fix 2; 1 LOW parked in specs/refactor-backlog.md (confirm timeout vs decline — needs a contract change)

### Fix 2 follow-ups — 2026-12-03

- [ ] MEDIUM · src-tauri/src/cohorte/detect.rs · spec-violation · §7 WSL: `probe_cli()` only checks the Windows side, so a WSL root with `cohorte` installed only in the distro reads `cli-missing` and never reaches the new WSL routing; the version check also probes the wrong binary. Probe (and version-check) through `cli::target` for WSL roots · test: a WSL root probes via wsl.exe
- [ ] LOW · src-tauri/src/cohorte/cli.rs · quality · under WSL a distro without `cohorte` surfaces as exit 127 / COHORTE_CLI_FAILED instead of COHORTE_CLI_MISSING. Map exit 127 on a WSL target to CLI_MISSING · test: exit 127 on a WSL target is CLI_MISSING

### 2026-12-07 — CP2 reframe is person-only (found against the real cohorte 4.2.0)

- 2026-12-07 — 1 finding (HIGH), fixed on `fix/cohorte-cp2-reframe-person-only`: the card's **Reframe** relayed `checkpoint <t> reframe --note=… --detach --json --no-interactive`, which 4.2.0 refuses from a pipe (exit 5 → `COHORTE_PERSON_ONLY`, logged as a contract bug), so Reframe always failed. Reframe is now `CohortePersonDecision` `cp2-reframe {ticket, note}` through the confirmation PTY (FR-14…16), `reframe` is gone from the relayed CP2 actions, the note is required (Cohorte: "say what the lead should change"; the card used to mark it optional), and `--detach` is not passed (4.2.0 ignores it for a confirmed reframe: "this decision runs here, in the foreground").

### 2026-12-07 — CP2 terminal-only question (found against the real cohorte 4.2.0)

- 2026-12-07 — 1 finding (HIGH), fixed on `fix/cohorte-cp2-terminal-question`: a detached drive that meets a security / irreversible / cost question parks at CP2 with `waiting: []` and a prose reason ("… is answered only at the terminal that runs it: run `cohorte autopilot <id>` in a terminal"); the card's **Continue** relay exits 0, the drive re-asks and re-parks with a new `openedAt`, an endless loop with no way out. The card now recognises the phrase (frontend-only, conservative match; absent → unchanged), drops Continue, and shows the `cohorte autopilot <id> --project <root>` command with Copy. Fixture `status-cp2-terminal-question.json` pins the captured document (parses to `checkpoint` / `cp2`). Upstream request filed for a structured marker (§11).

### Decision — 2026-12-07

- 2026-12-07 — relayed CP1 approve / CP2 continue no longer send `--note=approved from Francois (no comment)` when nothing was typed: the note is required (card and core). Cohorte records a relayed `--note` as the developer's own validation, so the host must not write it. Branch `fix/cohorte-relay-own-words`.

### Validation run — 2026-12-07

- 2026-12-07 — first run against cohorte 4.2.0 (core live checks + suites): 3 of 11 criteria ticked, the rest annotated; 2 defects (D1 CP2 security question loops, D2 Reframe relayed but person-only), fixes on `fix/cohorte-cp2-terminal-question` and `fix/cohorte-cp2-reframe-person-only`. The two WSL follow-ups above are **not testable on macOS**; the code paths they ask for exist and are unit-tested. Details: `specs/research/cohorte-native-v4-validation.md`.
- 2026-12-07 — status `shipped` → `in-review`: 3 of 11 acceptance criteria are proven and the live window has not been checked yet; back to `shipped` once the manual pass of `specs/research/cohorte-native-v4-validation.md` is done and D1/D2 are merged.

### 2026-12-07 — `answerAt` marker (cohorte 4.3.0)

- 2026-12-07 — cohorte 4.3.0 ships the structured marker requested above (§11, `cohorte-watch-stream` §5): `rest.answerAt: "terminal"` and `feature.checkpoint.answerAt: "terminal"`. Branch `feat/cohorte-answer-at`: `CohorteWaiting.answerAt?: 'terminal'` (contract), set by `documents::derive_waiting` (rest first, then the checkpoint; any other value ignored), and `answeredAtTerminal()` reads it before the prose match, which stays for 4.2.0. Fixture `fixtures/v4.3.0/status-cp2-answer-at-terminal.json`; the 4.2.0 fixture parses with the field absent.

### 2026-12-07 — ticket screen rework (`feat/cohorte-ticket-screen`)

- The feature view showed no plan, no runs and no decisions, and its phase labels were laid out apart from their segments. `CohorteFeature` gains optional `createdAt`, `plan`, `stages`, `decisions` (read tolerantly — Cohorte's shapes are not pinned) and `CohorteDrive` an optional `startedAt`; FR-34 is rewritten above.
- A lead wait while **our own drive is running** (a reply was just relayed) is now `none`, not `lead`: the screen said "waiting on you · lead" with a reply box while the lead was still working on the previous reply.
- **Agent output.** A lead's `AskUserQuestion` is recorded **only** in Cohorte's run record (`<config dir>/cohorte-ui/runs/<projectId>/<runId>.json`) — neither `autopilot --status` nor the drive log carries it, so the card offered a reply box with no question. New request `francois:cohorte:run` (`cohorte_run` → `CohorteRun | null`) reads that record tolerantly (last 200 entries, 8 000 chars per text, ids checked before they become a path; a WSL root with no account dir → `null`). `CohorteFeature` gains `projectId`/`leadRunId`/`currentRunId`, `CohorteStage` a `runId`. The waiting card (lead, CP1, CP2) shows the pending questions with their options — a pick only writes `Header: label` into the reply box, nothing is sent until the person presses the button — and the feature view gains an **Agent output** section (the agent's words, its questions, your replies, tool calls folded per burst), one run at a time. The record's shape is Cohorte-internal and unpinned: worth an upstream `--json` verb.

### 2026-12-11 — cohorte-lisible CL-7 / CL-8 (contract + core, `feat/fran-75-contract-core`)

- `CohorteDecision` gains optional `options` and `source {kind, ref, quote}`; the core keeps the newest 20 decisions / 60 stages and caps string sizes. `CohorteFeature` gains `spec?` (confined to the root or its linked worktree) and a new request `francois:cohorte:open` (`cohorte_open`) opens the spec or the drive log in the IDE. Details: `specs/cohorte-lisible-core.md`.

### 2026-12-12 — a lead stopped on a permission showed no reason (found against the real cohorte 4.2.0)

- The card said only "The lead asks · the lead run stopped". A background drive cannot take a **permission**, so Cohorte stops the run; while framing it opens no checkpoint and keeps no reason. The ask is only in the run record, as an `approval` event, which `cohorte_run` dropped. `CohorteRunEntry` gains `approval {tool, summary, decision}` (`decision` from the matching `resolved` event, `null` = nobody answered). The lead and CP1 cards show what it wanted to run; the lead card adds the terminal verb that can answer it, `cohorte lead <id> --note "Try that again"` (checked against 4.2.0; CP1 offers Correct only). Not `cohorte autopilot <id>`, which Cohorte's log suggests but which starts nothing while framing.
- "Agent output" was empty as soon as a drive ended: Cohorte deletes `drives/<project>/<id>.json` then, so the status says `drive: null`. The core now reads the drive back from the `.log` beside it (`drive_log.rs`, `running: false`, `pid: 0`), unless another process drives the feature.
