---
id: cli-companion
feature_id: cli-companion
title: CLI companion — the `francois` CLI talks to the running app
status: frozen
branch: feat/cli-companion
created: 2026-07-18
depends_on: [session-engine, session-env, session-worktree, projects, durable-sessions, wsl-filesystem]
reviewed_base:
reviewed_digest:
design_files:
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-32369 — Note · Orchestrator session (the CLI is the orchestrator's only spawn path)"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=330-30603 (light 335-31569) — 60 · Orchestrator / Conducting (`francois session spawn --worktree --parent … ×5`)"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=334-30777 (light 335-31928) — 61 · Orchestrator / Spawn plan — approval (exact argv shown before anything runs)"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=335-30944 (light 335-32207) — 62 · Orchestrator / New orchestrator (\"Every spawn goes through the francois CLI\")"
---

# CLI companion — the `francois` CLI talks to the running app

> **Status: frozen (2026-12-09).** This rewrite replaces the July spec, which was marked
> `frozen`/`shipped` but never built (see *History*). The orchestrator agent (Figma 60–62) spawns
> and watches its children *through this CLI*, so v1 carries caller identity, `session wait` and
> `session spawn` behind a gate; the policy itself is `specs/orchestrator.md`. §10 records the
> decisions settled at the freeze.

## 1. Summary

The `francois` command that `npm i -g francois` already puts on `PATH` gains a set of verbs that
talk to the **running** app over a local, per-user socket (unix) or named pipe (Windows):
`version`, `sessions`, `agents --status`, `session status`, `session wait` and `session spawn`.
Anyone can use the read verbs from any terminal. The one mutating verb, `session spawn`, is
reserved for **callers the app itself launched**: every turn child the core spawns receives its
session id and an unguessable per-session token in its environment, so when a Claude Code session
runs `francois session spawn …` from its Bash tool, the core knows *exactly* which session is
asking — never trusting what the command line claims. That identity is the foundation the
`orchestrator` feature builds on: an orchestrator session plans the work, asks for child sessions
through the CLI, and every policy (approval before spawning, limits, scope, one level deep) is
enforced **in the core**, at the socket, not in the CLI.

## 2. Goals & non-goals

- **Goals**
  - A small, versioned, line-delimited JSON protocol (`contract/cli-companion.ts`) between the
    `francois` CLI and the Rust core, over a named pipe (Windows) or a unix domain socket
    (macOS/Linux), reachable only by the current OS user.
  - **Caller identity**: the core injects `FRANCOIS_SOCKET`, `FRANCOIS_SESSION_ID` and
    `FRANCOIS_SESSION_TOKEN` into every turn child of every runtime, and the server authenticates
    a caller by token. A caller without a valid token is *anonymous* and can only read.
  - Read verbs — `francois version`, `francois sessions`, `francois agents --status`,
    `francois session status` — plain-text tables or `--json`.
  - A watch verb — `francois session wait` — a bounded long-poll that returns when the watched
    sessions settle, so an agent can wait on children without a polling loop in its Bash tool.
  - The spawn verb — `francois session spawn` — with its full argv and request/response shape,
    served through a **spawn gate** the core consults. This spec ships the gate's default
    (*deny*: `CLI_CAPABILITY_DENIED`); the `orchestrator` spec replaces it with the real policy.
  - Fail fast and predictably when the app is not running; never let a second app instance or
    the side-by-side "Francois Dev" build steal or clobber the listener.
- **Non-goals**
  - **Answering approvals or questions over the CLI. Ever.** No method allows, denies or answers
    anything — a child blocked on you goes to *Needs you* and is answered by a human in the app
    (Figma note: "never through the orchestrator"). The server rejects any such method name the
    same way as an unknown one, and the contract reserves none.
  - The orchestrator itself: the session kind, the Conductor/Fleet panes, the plan-approval card,
    roster nesting, `SessionMeta.parentId`, limits/meters, dependencies between steps, the
    queue. All of it lives in `specs/orchestrator.md` (frozen 2026-12-09; see §11).
  - Other mutations from the CLI (send a prompt, stop, remove, rename, attach MCP, run a skill).
    The envelope can carry them later; v1's server knows none of them.
  - WSL-runtime sessions as CLI callers (§7.6): the core still injects the variables, but a
    process inside WSL cannot reach the Windows named pipe in v1.
  - Network access of any kind, tokens that outlive the app process, colour output, shell
    completions, man pages.
  - Installing the CLI: it is the existing npm launcher; native installers do not put anything
    new on `PATH` (§5.3).

## 3. User stories / flows

1. **Status from any terminal.** Francois runs `acme-api`. In another terminal, inside
   `~/projects/acme-api`, the user runs `francois agents --status`; the CLI resolves the session
   from the cwd and prints the subagents table, exit 0.
2. **Explicit session.** From an unrelated directory: `francois agents --status --session <id>`.
3. **Scripting.** `francois sessions --json | jq '.sessions[] | select(.status=="error")'` —
   stdout carries only JSON.
4. **App not running.** Any verb exits 1 within ~700 ms with
   `francois is not running — start the app first`.
5. **A session asks about itself.** Inside a session's Bash tool, `francois session status`
   (no id) reports *that* session — the caller id comes from `FRANCOIS_SESSION_ID`, not the cwd,
   so two sessions sharing a worktree never answer for each other.
6. **An orchestrator spawns children** (served once `orchestrator` ships). The orchestrator
   session `release-0.47` runs
   `francois session spawn --plan plan.json`. The core authenticates the caller, hands the plan
   to the spawn gate, and — with *Ask before spawning* on — parks it: the CLI prints
   `awaiting approval · request <id>` and exits 0. The app shows the Spawn-plan card (Figma 61)
   with the exact argv. The orchestrator then runs `francois session wait --request <id>`, which
   returns when the user approves (with the new session ids) or denies.
7. **An orchestrator watches children.** `francois session wait <id1> <id2> --timeout 300`
   returns as soon as every listed session is settled (idle / done / error / waiting on you) or
   the timeout hits, with each session's status — exit 0 either way, `timedOut` in the JSON.
8. **A plain terminal tries to spawn.** `francois session spawn …` from the user's own shell
   (no token) → `francois: session spawn must be run by a Francois session`, exit 2. The user's
   way to start sessions is the app.
9. **Version check.** `francois --version` (existing, offline: launcher + installed app versions)
   vs `francois version` (new, asks the running app: app version + protocol). Both stay.

## 4. Functional requirements

**Transport & server lifecycle**

- **FR-1 Address.** `<appId>` is the Tauri `identifier` of the running build
  (`com.francois.desktop`; `com.francois.dev` for the side-by-side dev build), so the two never
  share an address. Windows: named pipe `\\.\pipe\<appId>-<username>` (username as returned by
  the OS, verbatim). macOS/Linux: `$XDG_RUNTIME_DIR/<appId>.sock` when that directory exists and
  is owned by and writable for the current user; otherwise `~/.francois/<appId>.sock`
  (`~/.francois` created `0700` if missing). The client uses `FRANCOIS_SOCKET` when set
  (FR-10, FR-28), else computes the **production** address — a plain terminal never reaches the dev build
  unless the user exports `FRANCOIS_SOCKET`.
- **FR-2 Access.** The unix socket file is `0600`; the named pipe is created with a security
  descriptor granting access to the current user's SID only and **rejects remote clients**
  (`PIPE_REJECT_REMOTE_CLIENTS`). No TCP listener exists anywhere in this feature.
- **FR-3 Exclusive bind, no single-instance plugin.** The repo has no single-instance mechanism,
  and this feature does not add one; exclusivity comes from the bind itself.
  Windows: the first pipe instance is created with `FILE_FLAG_FIRST_PIPE_INSTANCE`; if that fails
  because the name exists, another instance owns it — this instance logs one line and runs
  **without** a CLI server. Unix: before binding, the core **connects** to the path. A successful
  connect means a live owner → run without a server, never unlink. `ECONNREFUSED` (stale file)
  → unlink, then bind. `ENOENT` → bind.
- **FR-4 Server off the main thread.** The listener runs on its own task; a connection never
  blocks the UI or session-engine for longer than one read of in-memory state. At most 16
  connections are served concurrently; a 17th is accepted and immediately answered
  `{ id: -1, error: { code: 'CLI_BUSY' } }`.
- **FR-5 Framing.** Every frame is exactly one line of UTF-8 JSON ending in `\n`, at most
  1 MiB. A longer line is answered `INVALID_INPUT 'frame too large'` and the connection closed.
- **FR-6 One request per connection.** Client: connect → write `CliHello` then `CliRequest` →
  read exactly one response line → close. Server: reads one hello + one request, writes one
  `CliResponse`, closes. No keep-alive, no pipelining. The server drops a connection that sends
  nothing for 2 s.
- **FR-7 Handshake.** If `hello.protocol !== CLI_PROTOCOL_VERSION` the server answers
  `{ id: -1, error: { code: 'INVALID_INPUT', message: 'protocol version mismatch: client <c>, app <a>' } }`
  and closes without reading the request.
- **FR-8 Malformed request.** If the second line does not parse, or is not an object with a
  numeric `id` and a string `method`, the answer is
  `{ id: -1, error: { code: 'INVALID_INPUT', message: 'malformed request' } }`.
- **FR-9 Unknown method.** A well-formed request whose `method` this build does not know is
  answered with the real `id` and `INVALID_INPUT 'unknown method: <m>'` (forward compatibility
  for a newer CLI talking to an older app).

**Caller identity**

- **FR-10 Injection.** For every turn child of every runtime (Claude Code turns and their
  `/compact` side-run, Codex, Grok, the OpenAI loop's tool processes), the core adds:
  `FRANCOIS_SOCKET` = this build's address (FR-1); `FRANCOIS_SESSION_ID` = the session id;
  `FRANCOIS_SESSION_TOKEN` = that session's token. The SHELL tab PTY, the remote-control PTY
  and the probes (`--version`, `/usage`, context breakdown) get **none** of them: a human's shell
  is not a session. On Windows with the WSL runtime the variables are added to `WSLENV` like the
  session-env ones (they reach the child, even though the pipe does not — §7.6).
- **FR-11 Token.** 32 random bytes from the OS CSPRNG, hex-encoded, minted per session per app
  process the first time a turn child is spawned, held **in memory only** — never persisted,
  logged, written to `SessionMeta`, any event, the transcript store or diagnostics. An app
  restart mints new tokens; a resumed session gets its new token on its next turn spawn.
  Removing a session revokes its token immediately.
- **FR-12 Reserved keys.** `FRANCOIS_` is a reserved prefix: `session-env` must refuse it
  (`SESSION_ENV_DENIED`, `reason: 'prefix'`) even if a future change widens the allow-list, and a
  profile's `extraArgs` cannot reach the child environment anyway. The core's values always win.
- **FR-13 Authentication.** `CliHello.caller` (optional) carries `{ sessionId, token }`. The
  server compares the token in constant time against the live token for that session id.
  Match → the request runs as that session. Present but wrong / unknown session → the whole
  request is refused with `CLI_CALLER_INVALID` (never silently downgraded to anonymous, so a stale
  token after a restart is loud). Absent → anonymous.
- **FR-14 What each caller may do.** Anonymous: every read method (`version`, `sessions.list`,
  `agents.status`, `session.status`, `session.wait` on session ids). Authenticated: the same, plus
  `session.spawn` and `session.wait` on a spawn `requestId` it owns. `session.spawn` from an
  anonymous caller → `CLI_CALLER_REQUIRED`.

**Read methods**

- **FR-15 `version`.** No params. `VersionResult { app, protocol }`. Always succeeds.
- **FR-16 `sessions.list`.** Params `SessionsListParams { parentId? }` (optional). Returns
  `SessionsListResult { sessions: SessionMeta[] }` in session-engine's own creation order, read
  live (archiving is a roster-only grouping; the core lists every session it tracks). `parentId` filters to that orchestrator's children; until
  `orchestrator` adds `SessionMeta.parentId`, passing it returns an empty list.
- **FR-17 `agents.status`.** Params `AgentsStatusParams { sessionId?, cwd? }`, resolved in this
  order: `sessionId` (exact; miss → `SESSION_NOT_FOUND`) → the authenticated caller's own session
  → `cwd` per FR-18 → otherwise `INVALID_INPUT 'agents.status requires sessionId or cwd'`.
  Returns `AgentsStatusResult { sessionId, agents: AgentInfo[] }` in dispatch order.
- **FR-18 cwd resolution.** Normalise both paths (case-insensitive on Windows and macOS,
  case-sensitive on Linux; WSL `/mnt/c/…` and `\\wsl$\…` forms translated per `wsl-filesystem`).
  Candidates are tracked sessions whose `cwd` equals the given path or is a proper ancestor
  of it. Keep only those with the **longest** `cwd`. Exactly one → it. Several (two sessions in
  one worktree, or the same session shown in two panes counts once) →
  `SESSION_AMBIGUOUS` with `detail: { candidates: { id, name }[] }`. None → `SESSION_NOT_FOUND`.
- **FR-19 `session.status`.** Params `SessionStatusParams { sessionId? }`, resolved like
  FR-17 (without the cwd step: anonymous callers must pass an id). Returns
  `SessionStatusResult { session: SessionMeta, waitingOnUser: boolean, agentsRunning: number }`
  where `waitingOnUser` is `status === 'awaiting_approval' || status === 'awaiting_input'`.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* The result gains two optional fields:
  `cohorte`, the stage of the ticket a session hosts, and `epic`, the steps of the fleet, queued ones
  included, when the session is an epic orchestrator. Both are read only. `waitingOnUser` still
  speaks of the session itself.
- **FR-20 `session.wait`.** Params `SessionWaitParams { sessionIds?, requestId?, timeoutMs? }` —
  exactly one of `sessionIds` (1–16 ids) or `requestId`, else `INVALID_INPUT`.
  `timeoutMs` defaults to 110 000 and is clamped to [1 000, 540 000] (Claude Code's Bash tool
  kills a command at 120 s by default and 600 s at most).
  - With `sessionIds`: returns as soon as **every** listed session is *settled* — not busy per
    `isBusyStatus`, or `waitingOnUser` — or at the timeout. Result
    `SessionWaitResult { timedOut, sessions: SessionStatusResult[] }`. A session removed while
    waited on is reported once with `status: 'removed'` in a `removed: SessionId[]` field; an
    unknown id up front → `SESSION_NOT_FOUND`.
  - With `requestId`: only its authenticated owner may wait — anonymous → `CLI_CALLER_REQUIRED`,
    another session → `CLI_CALLER_INVALID`. Returns
    when the spawn request leaves `awaitingApproval`, or at the timeout, with the current
    `SpawnRequestState`.
  - The server answers from session-engine's existing state changes (no polling loop of its own
    faster than 250 ms). Waiting never holds a lock across the wait.

**Spawn**

- **FR-21 `session.spawn` — what this spec owns.** The method name, its params and result types
  (§5), caller authentication (FR-13/FR-14), validation of the request's *shape* (below), and a
  call into a core trait `SpawnGate` with the authenticated caller and the validated request.
  The gate returns `SpawnRequestState` or an `AppError`; the server relays it verbatim.
  **The gate this spec ships denies everything** with
  `CLI_CAPABILITY_DENIED 'session spawn is not enabled for this session'`, so v1 is complete
  and safe on its own. `orchestrator` provides the real gate: whether the caller may spawn at all,
  scope, limits, approval, worktree/branch creation, nesting.
- **FR-22 Shape validation (before the gate).** 1–16 steps per request. Each step has a
  non-empty `task` (≤ 32 KiB) and a `name` matching `^[a-z0-9][a-z0-9._-]{0,47}$`, unique within
  the request. `after` holds 1-based indexes of **earlier** steps only (no cycles by
  construction). `permissionMode` is one of the four `PermissionMode` values; `model` and
  `project` are opaque strings resolved by the gate. Failures → `INVALID_INPUT` with
  `detail: { step, field }`.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* **1–32 steps** per request, was 16:
  `after` cannot point into another request, and an epic can have more than 16 tickets. `SpawnStep`
  gains `ticket`, a Jira key (`^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,9}$`). With it, `model`,
  `permissionMode`, `worktree`, `branch` and `baseRef` are refused (`INVALID_INPUT { step, field }`):
  they are cohorte's. `session.wait` keeps its own limit of 16 ids.
- **FR-23 The parent is never taken from argv.** The parent of every spawned session is the
  authenticated caller. The CLI's `--parent <name|id>` (it appears in the Figma argv) is an
  assertion: if given and it does not match the caller's session id or name, the CLI refuses
  before connecting (`--parent does not match this session`), and the server ignores the field
  if a client sends one anyway — there is none in the contract.
- **FR-24 Escalation is the gate's to refuse, not the CLI's.** The CLI does not know the
  caller's limits and must not pretend to: a child asking `--permission bypassPermissions`,
  a project outside scope, or more sessions than the budget is sent as-is and refused by the
  gate. Nothing the CLI prints may suggest a request was granted unless the server said so.

**Client (the `francois` launcher)**

- **FR-25 Where the client lives.** The verbs are implemented in the npm launcher
  (`packaging/npm/bin/francois.js` dispatching to a new `packaging/npm/lib/companion.js`), in
  plain CommonJS with Node's `net` module — **not** by forwarding argv to the app executable,
  whose release build is a Windows GUI-subsystem binary with no console stdout. The launcher
  routes `version`, `sessions`, `agents` and `session` to the companion and keeps forwarding
  anything else to the app as today.
- **FR-26 Connect.** 250 ms connect timeout. `ENOENT` → `APP_NOT_RUNNING` at once. `ECONNREFUSED`
  (unix stale file / app mid-bind) or a busy pipe (`ERROR_PIPE_BUSY`) → wait 200 ms, retry once;
  a second failure → `APP_NOT_RUNNING`. `EACCES` → exit 2 with the system message.
- **FR-27 Response timeout.** 5 000 ms after the write; for `session.wait`, `timeoutMs + 5 000`.
  On timeout: close, exit 2, `francois: the app did not respond in time`.
- **FR-28 Identity.** When `FRANCOIS_SESSION_ID` and `FRANCOIS_SESSION_TOKEN` are both set, the
  client sends them as `caller`; otherwise it omits `caller`. It never reads a token from argv or a
  file.
- **FR-29 Exit codes.** `0` success (including zero rows, a `session wait` that timed out, and a
  spawn that is `awaitingApproval`). `1` only for `APP_NOT_RUNNING`
  (`francois is not running — start the app first`, verbatim). `3` only for a spawn whose result is
  `state: 'denied'` (the user or the gate's policy said no), so an agent can branch on it; a gate
  that returns an `AppError` (e.g. `CLI_CAPABILITY_DENIED`) is a `2` like any other error. `2` for everything else — usage errors,
  any other `AppError` (`francois: <message>`), timeouts, transport errors. stdout carries only the
  requested table/JSON; everything else goes to stderr.

**Verbs**

- **FR-30 `francois version [--json]`** → `francois <app> (protocol <n>)`.
- **FR-31 `francois sessions [--parent <id>] [--json]`** → table `name · status · model.label ·
  cwd` (§8).
- **FR-32 `francois agents --status [--session <id>] [--json]`** — `--status` is required (it is
  the mock's literal invocation; `francois agents` alone is a usage error). Without `--session`:
  the caller's own session if authenticated, else `cwd = process.cwd()`. Table: `name · status ·
  elapsed · detail`, where `elapsed` is `m:ss`/`h:mm:ss` from `startedAt` to `endedAt` (or now),
  and `detail` is `lastActivity` while `running`/`idle` (else `task`) and `task` once
  `done`/`error`. `AgentInfo` has no progress percentage; the CLI does not invent one.
- **FR-33 `francois session status [<id>] [--json]`** → one line `name · status · model.label ·
  context used/limit · waiting on you|—`.
- **FR-34 `francois session wait (<id>… | --request <id>) [--timeout <s>] [--json]`** — prints
  one `session status` line per session (or the spawn request's state), then `timed out` on
  stderr if it did. `--timeout` is in seconds.
- **FR-35 `francois session spawn`** — two forms, mutually exclusive:
  - one step: `--task <text|@file> [--name <n>] [--project <p>] [--model <m>]
    [--permission default|plan|acceptEdits|bypassPermissions | --accept-edits] [--worktree]
    [--branch <b>] [--base-ref <ref>] [--parent <name|id>] [--json]`. No `--after`: a one-step request
    has no earlier step to depend on; dependencies exist only inside a `--plan`.
    `--accept-edits` is shorthand for `--permission acceptEdits` (the Figma argv uses it).
  - a plan: `--plan <file|->` — a JSON `SpawnStep[]` (stdin with `-`), plus `--parent`/`--json`.
  Output: `awaiting approval · request <id>` or `spawned · <name> <id>` per session, or
  `queued · <name> after <i,j>` for steps the gate accepted but has not started. `@file` and
  `--plan file` are read relative to the cwd, ≤ 1 MiB.
- **FR-36 No mutation besides spawn.** v1's server implements exactly the methods in
  `CliMethod`; anything else is FR-9.

## 5. API contract

### 5.1 Wire protocol — `contract/cli-companion.ts`

No Tauri command or event: the frontend is not involved in v1 (the `orchestrator` spec adds the
approval UI and its own channels). The contract types are the wire shapes between the launcher
and the core.

```ts
// contract/cli-companion.ts
import type { AgentInfo, AppError, PermissionMode, SessionId, SessionMeta } from './common';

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
  sessions: SessionMeta[];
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
  waitingOnUser: boolean; // a pending approval or question
  agentsRunning: number;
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
}

export interface SessionSpawnParams {
  steps: SpawnStep[]; // 1..16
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
```

`AppError` comes from `contract/common.ts`. Existing codes used: `APP_NOT_RUNNING` (client-side
only, never on the wire), `INVALID_INPUT`, `SESSION_NOT_FOUND`, `INTERNAL`.

| Code | When |
|---|---|
| `APP_NOT_RUNNING` | client cannot reach a server (FR-26) |
| `INVALID_INPUT` | protocol mismatch, malformed request, frame too large, unknown method, missing/invalid params, bad spawn shape (`detail: { step, field }`) |
| `SESSION_NOT_FOUND` | unknown id, or a cwd that resolves to nothing |
| `SESSION_AMBIGUOUS` | a cwd that resolves to several sessions |
| `CLI_CALLER_REQUIRED` | `session.spawn` without a caller |
| `CLI_CALLER_INVALID` | wrong/revoked token, or waiting on someone else's request |
| `CLI_CAPABILITY_DENIED` | the spawn gate refuses (always, until `orchestrator`) |
| `CLI_BUSY` | over 16 concurrent connections |
| `INTERNAL` | unexpected server failure |

### 5.2 Core seam for `orchestrator`

```rust
// src-tauri/src/cli/gate.rs — the only thing orchestrator replaces.
// No async runtime: the core has none (decision 2026-08-16), so change notification is a plain
// std channel per waiter.
pub trait SpawnGate: Send + Sync {
    fn submit(&self, caller: &CallerSession, req: SessionSpawnParams)
        -> Result<SpawnRequestState, AppError>;
    fn state(&self, caller: &CallerSession, id: &SpawnRequestId)
        -> Result<SpawnRequestState, AppError>;
    /// Registers a waiter; the gate sends every state change of any request on it, and drops
    /// the sender when the receiver is gone (FR-20). session.wait filters by request id and
    /// uses `recv_timeout` for its deadline.
    fn subscribe(&self) -> std::sync::mpsc::Receiver<SpawnRequestState>;
}
pub struct DenyAllGate; // v1 default: CLI_CAPABILITY_DENIED for submit and state
```

### 5.3 Mirrors

- Rust: `src-tauri/src/cli/` (new module directory: `mod.rs` model, `transport.rs`, `auth.rs`,
  `methods.rs`, `gate.rs`, `resolve.rs`) with serde structs mirroring §5.1.
- Launcher: `packaging/npm/lib/companion.js` hand-mirrors only `CLI_PROTOCOL_VERSION`, the
  `CLI_ENV` names and the method strings (packaging is zero-dependency CommonJS and cannot import
  TypeScript). A packaging test reads `contract/cli-companion.ts` as text and fails when those
  mirrored constants drift.

## 6. Data & state

- **No persisted state.** The server is a stateless query layer over session-engine's in-memory
  `SessionMeta`/`AgentInfo`; tokens (FR-11) and spawn requests (owned by the gate) live in memory.
- The socket file can outlive a crash; FR-3 handles it on the next launch.
- The CLI keeps nothing between invocations: no config, no cache.
- `CLI_PROTOCOL_VERSION` is compiled into the core and mirrored into the launcher from the same
  release, so the two only disagree when a stale global npm install meets a newer app (FR-7).

## 7. Edge cases & errors

1. **App not running / mid-startup** — FR-26: `ENOENT` → exit 1 immediately; `ECONNREFUSED`
   or pipe busy → one retry after 200 ms, then exit 1.
2. **Second instance / dev build running beside prod** — FR-1 gives them different addresses;
   FR-3 makes a second instance of the *same* build run without a server instead of stealing
   the listener. A CLI inside a dev-build session reaches the dev build through `FRANCOIS_SOCKET`.
3. **App restarted under a running child** — the child still holds the old token →
   `CLI_CALLER_INVALID` on its next call (loud, not a silent downgrade). Its next turn gets the
   new one.
4. **Token leakage** — a token only lives in the turn child's environment and the core's
   memory; it is never printed (`--json` output never echoes `caller`), and it dies with the app
   process. Anyone who can read another process's environment as the same OS user can already
   drive the app's sockets anyway; the token separates *sessions from each other and from the
   user's shell*, it is not a defence against the user.
5. **Two sessions in one directory** — `SESSION_AMBIGUOUS` lists both; the CLI prints them and
   suggests `--session <id>`. Inside a session the caller id wins, so this only reaches humans.
6. **WSL-runtime session** — the variables are injected (FR-10) but Windows named pipes are not
   reachable from inside WSL, and the `francois` launcher may not be installed there. The CLI, if
   present, fails with `APP_NOT_RUNNING`. Out of scope for v1 (§2); `orchestrator` must refuse to
   make a WSL session an orchestrator until a bridge exists.
7. **`session wait` longer than the Bash tool allows** — the default (110 s) fits Claude Code's
   120 s default; a timed-out wait is exit 0 with `timedOut: true`, so the agent simply waits
   again.
8. **Session removed during a wait** — reported in `removed`, the wait does not hang on it.
9. **Huge or hostile input** — frames > 1 MiB rejected (FR-5); idle connections dropped after
   2 s (FR-6); at most 16 concurrent (FR-4); `--plan` / `@file` capped at 1 MiB client-side.
10. **Bad invocation** — unknown flag, missing value, `--plan` with step flags, `francois agents`
    without `--status` → one usage line on stderr, exit 2.
11. **Zero rows** — empty table prints nothing; `--json` prints `{"sessions":[]}` /
    `{"sessionId":"…","agents":[]}`; exit 0.

## 8. Design brief

No GUI in this spec — output is terminal text, in whatever font the terminal uses. The GUI side
of spawning (plan card, Fleet, roster nesting — Figma 60–62) belongs to `orchestrator`.

**Tables**: no header row, no colour, no width detection, no truncation. Every column but the
last is padded to `max(cell length) + 3` with spaces; the last is printed as-is. Rows in the
server's order.

```
$ francois agents --status
test-writer     running   4:12   Editing src/charge.test.ts
code-reviewer   running   1:03   Reading billing/src/params.ts
dep-auditor     done      0:41   Audit dependencies for known CVEs
```

```
$ francois sessions
acme-api      running   Sonnet 5   ~/projects/acme-api
billing-svc   idle      Opus 5     ~/work/billing
```

```
$ francois session spawn --task @fix.md --name orbit-api --project orbit --worktree --accept-edits
awaiting approval · request 3f2c…
```

**JSON** (`--json`): `JSON.stringify(result, null, 2)` on stdout, nothing else.
**Errors**: one stderr line prefixed `francois: `, except the verbatim `APP_NOT_RUNNING` line.

## 9. Acceptance criteria

- [ ] `francois version` prints `francois <app> (protocol 1)` while the app runs; `--json` prints `VersionResult`. (FR-15, FR-30)
- [ ] `francois sessions` prints one padded row per tracked session in engine order; `--json` prints `SessionsListResult`. (FR-16, FR-31)
- [ ] `francois agents --status` from a session's cwd or a subdirectory prints its agents with real elapsed times; from inside a session it reports that session even when another shares its cwd. (FR-17, FR-18, FR-32)
- [ ] Two sessions with the same cwd → `SESSION_AMBIGUOUS` listing both, exit 2. (FR-18)
- [ ] With no app running every verb exits 1 with the verbatim message within ~250 ms; with a stale socket file it retries once, then exits 1. (FR-26)
- [ ] A second instance of the same build starts without a CLI server and never removes the first one's socket/pipe; the dev build and the prod build each answer on their own address. (FR-1, FR-3)
- [ ] The socket is `0600` / the pipe admits only the current user and no remote clients. (FR-2)
- [ ] Every turn child of every runtime sees `FRANCOIS_SOCKET`, `FRANCOIS_SESSION_ID`, `FRANCOIS_SESSION_TOKEN`; the SHELL PTY and the probes see none; the token appears in no persisted file, event, log or `SessionMeta`. (FR-10, FR-11)
- [ ] `session-env` refuses a `FRANCOIS_*` key. (FR-12)
- [ ] A wrong token → `CLI_CALLER_INVALID`; no token on `session.spawn` → `CLI_CALLER_REQUIRED`. (FR-13, FR-14)
- [ ] With the v1 gate, an authenticated `session spawn` is shape-validated and then refused with `CLI_CAPABILITY_DENIED`, exit 2; no session, worktree or branch is created. (FR-21, FR-22)
- [ ] A `--parent` that does not match the caller is refused before connecting; the wire has no parent field. (FR-23)
- [ ] `francois session wait <id>` returns as soon as the session settles or waits on the user, and exits 0 with `timedOut: true` at the timeout. (FR-20, FR-34)
- [ ] Malformed line → `id: -1 INVALID_INPUT`; mismatched protocol → rejected before the request is read; unknown method → real `id`, `INVALID_INPUT`. (FR-7, FR-8, FR-9)
- [ ] No method answers an approval or a question. (§2)
- [ ] The packaging drift test fails when `companion.js`'s protocol constants differ from `contract/cli-companion.ts`. (§5.3)

## 10. Decisions (settled 2026-12-09, at the freeze)

1. **The client lives in the npm launcher**, not in a Rust CLI binary: the launcher is already
   what is on `PATH`, and the release `.exe` has no console. Native-installer users get no CLI,
   which is acceptable because npm is the primary route.
2. **Exit code 3 is a denied spawn** (FR-29), so an agent can branch on it.
3. **`session.wait` is a long-poll** (FR-20), not an agent polling loop.
4. **One plan request, not N calls.** The orchestrator sends one `--plan` request, so the user
   approves the whole plan once, `after` included. The approval card renders it compactly
   (shared flags + `×N`, orchestrator FR-11).
5. **The gate is here, the policy is in `orchestrator`**, so the transport and identity can ship
   and be reviewed on their own.
6. **No single-instance plugin**: FR-3's exclusive bind is enough for the CLI.
7. **The gate seam is synchronous** (§5.2, `std::sync::mpsc`). The draft's
   `tokio::sync::broadcast` contradicted the core's no-async-runtime decision.

## 11. What `orchestrator` consumes from this spec

- The spawn gate seam (§5.2): it replaces `DenyAllGate` with the policy from Figma 62 — *Ask
  before spawning* (default on: park as `awaitingApproval`, show the plan card with the exact
  argv, Figma 61), scope (projects it may spawn into), limits (max parallel, max sessions, token
  budget), child defaults, *Approvals come to you* (always — this spec gives the CLI no way to
  answer them), and *Let sessions spawn sessions* (default off: a child's spawn is
  `CLI_CAPABILITY_DENIED`).
- Caller identity (FR-10–FR-14) to know which orchestrator is asking.
- `SessionMeta.parentId` (its addition) to light up `sessions --parent` (FR-16).
- `session.wait` for its conductor loop, and `SpawnRequestState.queued` for steps with `after`.

## History

- 2026-07-18: first written as a read-only companion (`version`, `sessions`, `agents --status`).
- 2026-11-26: commit 0d4b4ea marked it `shipped`; none of it was built.
- 2026-12-07: returned to `frozen`, noting the gap (`docs/reference/cli.md` already said "not built").
- 2026-12-09: rewritten as `draft` for the orchestrator — caller identity, `session status/wait/
  spawn`, the spawn gate; corrected against the repo (no single-instance plugin, no
  `AgentInfo.progress`, the CLI is the npm launcher, dev/prod address collision, ambiguous cwd).

## Remediation

(Empty until a review returns findings.)
