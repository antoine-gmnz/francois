---
id: session-env
feature_id: session-env
title: Per-session environment variables (and the Hameau markers)
status: draft
branch: feat/session-env
created: 2026-12-07
depends_on: [session-engine, durable-sessions, multi-account, multi-provider-seam, multi-provider-codex, multi-provider-grok, wsl-filesystem, ext-path-resolution]
reviewed_base:
reviewed_digest:
design_files: []
---

# Per-session environment variables (and the Hameau markers)

> **Status: draft, for Antoine's review.** The implementation already exists on
> branch `feat/session-env` (local commits, not pushed), so the decisions below
> can be read against working code. Nothing is frozen until this spec is.

## 1. Summary

`session_create` gains an optional `env` map. Its variables are checked against
an allow-list of key prefixes (only `HAMEAU_` today), snapshotted onto the
session, persisted with it, and added to every turn child process the session
spawns. That gives a caller a narrow, typed way to tell a tool that watches
Claude Code processes something about *this* session.

It is needed now for one case: **Hameau**. When a `hameau` executable resolves
on the login-shell PATH, the core adds `HAMEAU_CONTROL=observed` and
`HAMEAU_HOST=francois` to every turn it spawns. `HAMEAU_HOST` (Hameau protocol
1.1, forwarded by Hameau's hook as the `x-hameau-host` header) tells Hameau the
session belongs to a host application: Hameau keeps it visible between two
turns, although Francois runs one `claude -p` per turn, and does not notify a
second time, because Francois already does. `HAMEAU_CONTROL=observed` declares
the session's control mode (Hameau's `control` key); it does **not** stop
Hameau's notifications — `HAMEAU_HOST` does (amended FRAN-116, §7.7). If `hameau` is not
installed, nothing changes, and the spawned command's environment stays
byte-identical to what it was before this feature.

## 2. Goals & non-goals

- **Goals**
  - An optional, validated `env` on `francois:session:create`, rejected as a whole when any entry breaks the rules.
  - A prefix allow-list defined once in the core (`child_env::SESSION_ENV_KEY_PREFIXES`) and mirrored as a const in the contract.
  - The env persists with the session, so resumed turns (`--resume`, after a restart) run with the same variables. Older records load without it.
  - Applied to every turn child of every runtime that spawns one: Claude Code turns and their `/compact` side-run, the Codex app-server, and Grok turns.
  - Automatic `HAMEAU_CONTROL=observed` and `HAMEAU_HOST=francois` when Hameau is installed. Detection is cached and can be injected in tests. Hameau is never executed.
- **Non-goals**
  - **No UI.** No form field, palette command or settings row. The only frontend change is the field on the `sessionCreate` wrapper type in `src/lib/api.ts`. A UI, if ever wanted, is its own spec.
  - Arbitrary environment variables. See §7.1. Widening the allow-list is a spec change, not a config option.
  - Editing a session's env after creation. It is a creation-time snapshot, like `systemPrompt`/`extraArgs`.
  - Side spawns that are not turns: the create-time `claude --version` probe, the `/usage`/`/cost` and context-breakdown probes, the SHELL tab PTY and the remote-control PTY. See §7.4.
  - Exposing the env in `SessionMeta` or any event. The core keeps it to itself; nothing echoes it back.
  - Showing in the UI whether Hameau was detected.

## 3. User stories / flows

1. **Hameau installed, nothing else.** The user has `hameau` on their shell PATH and creates sessions as usual. Every turn child sees `HAMEAU_CONTROL=observed` and `HAMEAU_HOST=francois`. Hameau shows the sessions as belonging to Francois, keeps them listed between turns and leaves the notifying to Francois. In Francois, approvals and questions behave as before.
2. **Hameau absent.** Nothing changes, byte for byte. No variable is added and no `WSLENV` entry is invented.
3. **A caller sets env explicitly.** For example, a future integration calls `sessionCreate({ …, env: { HAMEAU_MISSION: 'm-42' } })`. Every turn of that session, including turns resumed after an app restart, carries `HAMEAU_MISSION=m-42` (plus `HAMEAU_CONTROL=observed` and `HAMEAU_HOST=francois` if Hameau is installed).
4. **A caller sets an explicit `HAMEAU_CONTROL` or `HAMEAU_HOST`.** For example, `env: { HAMEAU_CONTROL: 'answer' }`. That value wins over the automatic one for that session only; the other automatic variable is still added (precedence is per key).
5. **A caller sends a disallowed key.** For example, `env: { PATH: '/tmp' }`. `session_create` resolves `Err(SESSION_ENV_DENIED)` with `detail: { key: 'PATH', reason: 'prefix' }`, and no session, worktree or spawn happens.

## 4. Functional requirements

- **FR-1 Field.** `SessionCreateInput` gains `env?: SessionEnvVars` (`Record<string,string>`). Absent, `null` and `{}` are all equivalent and mean no variables.
- **FR-2 Allow-list.** A key is accepted only if it starts with one of `SESSION_ENV_KEY_PREFIXES`, which is exactly `['HAMEAU_']`, and is strictly longer than that prefix. The list is defined once in the core (`src-tauri/src/session/child_env.rs`) and mirrored in `contract/session-env.ts` in the same order. A test pins each side.
- **FR-3 Shape.** Keys match `[A-Z_][A-Z0-9_]*` and are at most `MAX_SESSION_ENV_KEY_LENGTH` (128) characters. Values are at most `MAX_SESSION_ENV_VALUE_LENGTH` (4096) UTF-8 bytes and contain no NUL. An empty value is allowed. There are at most `MAX_SESSION_ENV_VARS` (32) entries. Non-string values fail at deserialization and are never coerced.
- **FR-4 Reject, don't drop.** The first entry (in key order) that breaks FR-2 or FR-3 fails the whole `session_create` with `SESSION_ENV_DENIED` and `detail: SessionEnvDeniedDetail { key?, reason }`. This runs before account resolution, the create-time probe, the project-link check and worktree creation, so nothing is created or spawned.
- **FR-5 Persistence.** The env is written to the session's `sessions.json` record as an `env` object, and only when non-empty (the omit-not-null convention). A record without `env` loads with no variables. That covers every record written before this feature. On load, each entry is re-checked against FR-2 and FR-3. A failing entry is dropped by itself and the session still loads, matching every other best-effort persisted field. Anything past the count cap is dropped in key order.
- **FR-6 Snapshot.** `TurnContext.session_env` is copied from the session when the turn context is built, alongside `systemPrompt`/`extraArgs`. No adapter re-reads the session mid-turn.
- **FR-7 Every runtime's turn child.** `runtime_bridge::resolve_execution` builds `execution.environment` as account env, then session env, then the Hameau marker. That is the environment the Claude turn and the Codex app-server spawn with. The legacy Grok runner and the Claude `/compact` side-run apply the same composition (`child_env::with_session_env`). The OpenAI-compatible runtime runs in-process and spawns no child, so the env is stored but has no effect there.
- **FR-8 Core variables win.** Session entries are appended after the core's own entries and never override them: a key already present in the base environment is skipped, whatever the allow-list says. The allow-list is also re-applied at composition time, so no construction path can bypass it. The advisor switch (`CLAUDE_CODE_DISABLE_ADVISOR_TOOL`) is applied after the session env, as before.
- **FR-9 Hameau detection.** "Hameau is installed" means `process_util::resolve_program("hameau")` finds an executable on the login-shell PATH (or the process PATH when that does not resolve). On Windows that includes the `hameau.cmd` shim Hameau installs (candidates `.exe`, `.cmd`, `.bat`); a test pins it against a temp-dir PATH through `process_util::resolve_program_in`. It is resolved at most once per app run (`OnceLock`), so installing or removing Hameau takes effect at the next launch. `hameau` is never executed. Detection is injected: the pure `detect_hameau(resolve)` and `resolve_execution_with(…, hameau_detected)`. Under `cfg(test)` the production detector returns `false`, so no test depends on the machine.
- **FR-10 The markers.** If Hameau is detected, the session's children get `HAMEAU_CONTROL=observed` and `HAMEAU_HOST=francois`, each one only when the session's own env does not carry that key. An explicit value in the session's env wins, key by key (§7.3). Both are added at the same place and to the same processes (turns and `/compact`, every runtime of FR-7), and they are recomputed at every spawn rather than persisted, so a session reopened after an app restart carries them too. *(`HAMEAU_HOST` added by FRAN-116.)*
- **FR-11 Byte-identical when inert.** If Hameau is not detected and the env is empty, the composed environment equals the pre-feature one exactly: same entries, same order, and no `WSLENV` entry added.
- **FR-12 WSL.** Under `runtime: 'wsl'`, each added key is forwarded into the distro as `KEY/u` — the automatic `HAMEAU_CONTROL` and `HAMEAU_HOST` included — merged into the existing `WSLENV` entry rather than added as a second one (the same merge `advisor_env` and `account_env` use).

## 5. API contract

Channel `francois:session:create`, Tauri command `session_create`, amended. The new file is `contract/session-env.ts`, imported by `contract/session-engine.ts`:

```ts
// contract/session-env.ts
export const SESSION_ENV_KEY_PREFIXES: readonly string[] = ['HAMEAU_'];
export const MAX_SESSION_ENV_VARS = 32;
export const MAX_SESSION_ENV_KEY_LENGTH = 128;
export const MAX_SESSION_ENV_VALUE_LENGTH = 4096;
export type SessionEnvVars = Record<string, string>;
export type SessionEnvDenialReason = 'prefix' | 'name' | 'valueTooLong' | 'valueNul' | 'tooMany';
export interface SessionEnvDeniedDetail { key?: string; reason: SessionEnvDenialReason }

// contract/session-engine.ts — SessionCreateInput gains:
env?: SessionEnvVars;
```

- `invoke('session_create', req)` returns `Promise<Result<SessionMeta>>`. `SessionMeta` is unchanged and never carries the env.
- New error code `SESSION_ENV_DENIED` in `contract/error-code.ts`, with its mirror `ErrorCode::SessionEnvDenied`. The `build.rs` parity test keeps the two sets equal. Every existing `session_create` error is unchanged.
- No events are added or consumed.
- Frontend: `sessionCreate` in `src/lib/api.ts` adds `'env'` to its `Pick<SessionCreateInput, …>`. Nothing else changes.

## 6. Data & state

- **Core:** `Session.session_env: BTreeMap<String,String>`. It is key-sorted, so spawn order is deterministic. It is empty for every session created without an env, including cloud-adopted ones.
- **Persisted:** the `env` key of the session record in `sessions.json`, written only when non-empty.
- **Per turn:** `TurnContext.session_env`, then folded into `ExecutionConfig.environment`.
- **Process-wide:** one `OnceLock<bool>` holding the Hameau detection result for the app run.
- **Frontend:** none.

## 7. Edge cases & errors

### 7.1 Why an allow-list, and not arbitrary env

A session's environment is a code-execution surface. The turn child is `claude`, a Node program, and it runs the user's hooks, MCP servers and tools. `NODE_OPTIONS=--require …`, `LD_PRELOAD`/`DYLD_INSERT_LIBRARIES`, `PATH`, `BASH_ENV`, `GIT_*`, `ANTHROPIC_BASE_URL` or `ANTHROPIC_API_KEY` would each let whoever calls `session_create` run code in, or redirect the credentials of, every turn of that session. `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `GROK_HOME` would point a session at another account's home. Overriding `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` or `WSLENV` would quietly undo core decisions.

The IPC caller is the webview today, but `session_create` is a stable channel the CLI companion and future integrations reach too. A denylist would have to name every dangerous variable of every runtime, forever. An allow-list names only what one consumer needs. A prefix owned by that consumer (`HAMEAU_`) cannot collide with anything the core, Node, git or the vendor CLIs read. That collision-freedom is also what guarantees FR-8, and FR-8 enforces it a second time at composition time.

### 7.2 Why reject rather than silently drop

Dropping a variable on the floor would create a session that behaves differently from what the caller asked for, with no signal. The caller would find out turns later, as an unexplained difference in Hameau. A disallowed key is a programming error in the caller, and the cheapest place to surface it is the create call, before a worktree exists. `PROFILE_ARG_DENIED` follows the same precedent for `extraArgs`. The load path is the exception and drops entries one by one (FR-5): by the time a record is reloaded there is no caller left to tell, and refusing the whole session would cost the user their transcript over one tampered key.

### 7.3 Precedence: an explicit `HAMEAU_CONTROL` / `HAMEAU_HOST` wins

The automatic marker is a machine-wide default, inferred from "Hameau is installed". An explicit value is a per-session statement of intent from whoever created it, for example an integration that does want Hameau to answer one session. The explicit value can only ever name a `HAMEAU_*` variable, so letting it win widens nothing.

### 7.4 Which children get the env

Turn children (Claude turn and `/compact`, Codex app-server, Grok turn) are the processes a watcher sees as "the session", and they are the ones whose stdio control channel Francois answers. The create-time `claude --version` probe and the `/usage`, `/cost` and context-breakdown side-probes run no tools and ask nothing. The SHELL PTY is the user's own terminal, not the agent. The remote-control PTY is an interactive Claude whose questions the user answers on another device, not Francois, so marking it `observed` would be wrong in the opposite direction. All of these are left unchanged and can be revisited in a follow-up if Hameau needs them.

### 7.5 Applying it to every runtime

Applying the env to every runtime is the simplest uniform rule, and it is the one the execution snapshot already gives. Codex reconnect identity includes `execution.environment`. That stays stable because the session's env is immutable and detection is fixed for the app run. Limiting the env to Claude Code would need a runtime check at the one place that today has none.

### 7.6 Other edge cases

| Case | Behaviour |
|---|---|
| Key fails the allow-list (`PATH`, `CLAUDE_CONFIG_DIR`, …) | `SESSION_ENV_DENIED`, `{ key, reason: 'prefix' }` |
| Bare prefix `HAMEAU_` | `SESSION_ENV_DENIED`, `reason: 'prefix'` |
| Lowercase, dash, `=`, space, non-ASCII, leading digit, or key over 128 chars | `SESSION_ENV_DENIED`, `reason: 'name'` |
| Value over 4096 bytes | `SESSION_ENV_DENIED`, `reason: 'valueTooLong'` |
| Value containing NUL | `SESSION_ENV_DENIED`, `reason: 'valueNul'` |
| More than 32 entries | `SESSION_ENV_DENIED`, `{ reason: 'tooMany' }` (no `key`) |
| Non-string value (`{ HAMEAU_X: 1 }`) | Deserialization failure at the Tauri boundary. The command never runs. |
| Hand-edited `sessions.json` with a bad entry | That entry is dropped on load and the session loads normally |
| Hameau installed after launch | Picked up at the next launch (detection is cached per run) |
| Francois itself launched with `HAMEAU_*` in its own environment | Inherited by children as before. That is ambient environment, not this feature's concern, and a session entry overrides it. |
| WSL session | Keys forwarded via the merged `WSLENV` (`KEY/u`) |
| OpenAI-compatible session | Env accepted and persisted, but has no effect (no child process) |


### 7.7 What `observed` does and does not do (FRAN-116)

The first version of this spec presented `HAMEAU_CONTROL=observed` as the marker that keeps Hameau from acting on Francois's sessions. In Hameau as shipped (plica-app/hameau #6–#13, protocol 1.1), `HAMEAU_CONTROL` is a declaration (the `control` key, sent as `x-hameau-control`); `observed` does not stop Hameau's notifications. What does is `HAMEAU_HOST`, which names "the application that starts the session and answers it": Hameau's hook forwards it as the `x-hameau-host` header, the daemon cleans it and cuts it to 40 characters, clients don't notify for such a session, and the daemon follows it turn by turn, so the end of one `claude -p` process leaves it visible in its resting state instead of hiding it (Hameau `docs/spec/declarations.md`, "Sessions with a host application"). Each event says the host again, which is why it is set on every turn and not once. Francois therefore sends both. No code is shared with Hameau: the link is these environment variables and Claude Code's hooks, nothing else.

## 8. Design brief

No UI. Not applicable.

## 9. Acceptance criteria

- [ ] `session_create` with `env: { HAMEAU_MISSION: 'x' }` succeeds, and every turn child of the session sees `HAMEAU_MISSION=x` (FR-1, FR-7).
- [ ] `session_create` with any key outside `HAMEAU_*`, including each variable the core sets itself (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `CLAUDE_CODE_DISABLE_ADVISOR_TOOL`, `WSLENV`, `PATH`, `TERM`), resolves `SESSION_ENV_DENIED` with `reason: 'prefix'`, and no session is created (FR-2, FR-4).
- [ ] Malformed names, over-long or NUL-bearing values, and more than 32 entries are each refused with their own `reason` (FR-3).
- [ ] After quit and reopen, a resumed turn carries the same env. A pre-feature `sessions.json` loads, and its sessions carry no env and write no `env` key (FR-5, FR-6).
- [ ] With Hameau absent and no env, the turn command's environment equals the pre-feature one exactly, for both native and WSL (FR-11).
- [ ] With Hameau detected, every turn child (Claude turn, `/compact`, Codex, Grok) gets `HAMEAU_CONTROL=observed` and `HAMEAU_HOST=francois`, including after an app restart. An explicit `HAMEAU_CONTROL` or `HAMEAU_HOST` wins, key by key (FR-9, FR-10).
- [ ] On Windows, a `hameau.cmd` shim alone on PATH counts as Hameau installed (FR-9).
- [ ] A session env can never override a variable the core set (FR-8).
- [ ] Under WSL, added keys ride a single merged `WSLENV` (FR-12).
- [ ] `hameau` is looked up and never executed, and the test suite passes on machines with and without it (FR-9).

## 10. Proposed decision line (for `specs/_decisions.md`, not added here)

> - 2026-12-07 · security · A session's environment is extended only through an allow-list of consumer-owned key PREFIXES (`HAMEAU_` today), validated at create (reject the whole create, `SESSION_ENV_DENIED`) and re-applied at composition so a core-set variable always wins — because a denylist over a Node/git/vendor-CLI child can never be complete, and a prefix the consumer owns cannot collide with anything the core sets · session-env

## Remediation

(Empty until a review returns findings.)

## Decisions taken — 2026-12-07

- **Remote-control PTY: no marker.** Kept as in §7.4: the user answers that session from another device, so neither "Francois answers" nor `observed` describes it. Revisit only if Hameau asks for it.
- **Hameau detection: once per app run, no TTL.** Installing or removing `hameau` takes effect at the next launch; a TTL would add a timer for a change that happens a few times a year.
- **A `HAMEAU_*` variable inherited by Francois itself** keeps reaching its children as before: the allow-list governs what a session *adds*, not the app's own environment.
