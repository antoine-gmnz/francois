# Is the native Cohorte integration optional? — 2026-12-07

Audit of PR #210 (`a364742`, spec `cohorte-native-v4`) at `origin/main` `23deec9`. Question:
does Francois still start, create sessions and work normally **without `cohorte` on the PATH
and in a project without `PIPELINE.md`**, and how much of the core does the integration touch?
Nothing was moved or rewritten; the proposal at the end is for Antoine to decide.

(The brief asked for `specs/reports/`; that folder is gitignored here — "never committed" —
so the report lives next to the other research notes.)

## 1. Without Cohorte: what runs

Verified by reading the code, plus the live run of `specs/research/cohorte-native-v4-validation.md`
for the detection paths. **The app window itself was not launched for this check** (see §4).

| Situation | What happens | Evidence |
|---|---|---|
| Project without `PIPELINE.md` + `.claude/pipeline.json` (walking up) | `cohorte_detect` answers `not-detected` **without spawning anything**: no CLI probe, no poller | `detect::detect` returns before calling `probe` when `resolve_root` finds no marker; `commands::resolve` starts a poller only on `Detected` |
| Markers present, `cohorte` not on PATH | `cli-missing`; the probe is a PATH lookup, no spawn; no poller | `detect::probe_cli_for` → `cli::program()` → `CliProbe::Missing`; live journal `detect absent` |
| `cohorte` 3.x / 5.x | `cli-incompatible`, one `cohorte version` spawn per process (cached), no poller | live journal `detect fake 3.0.0 / 5.0.0` |
| Detected | one poller per root: `ticket list` every 15 s, `autopilot <id> --status` every 3 s per active feature, `doctor` every 10 min (×4 when the window is hidden, ×2 backoff capped at 60 s); stopped when no open project resolves to that root | `poller.rs` constants, `reconcile_open` |
| Session creation | untouched: `session_create` and the turn spawn have no Cohorte branch | `git show a364742 -- src-tauri/src/session/` adds one read-only accessor, `Engine::project_cwds` |

What a user **sees** in a project that is not a Cohorte project:

- Session panel **Cohorte** tab and the composer's Cohorte control: hidden (`available` /
  `return null` unless `state === 'detected'`).
- **Settings → project → Cohorte**: always listed; shows the not-detected page ("Not a
  Cohorte project — run /cohorte-init-pipeline"). Not an empty tab, but always present.
- **`Cmd/Ctrl+Shift+C`** and the palette's "Cohorte: …" commands: available in every project
  by design (FR-37, so `/cohorte-init-pipeline` can start one). On a machine where Cohorte's
  skills are not installed they start a Claude session whose first message is an unknown
  `/cohorte-*` command.
- Front-end cost when not detected: one `cohorte_detect` IPC per open project root and session
  cwd (a directory walk, no process), and one app-wide event listener.

**Verdict: optional in behaviour.** No process, no poll and no error without Cohorte; the only
always-visible traces are the Settings entry and the actions menu.

Two small proposals (for Antoine, not done):
1. Gate the actions menu, its shortcut and its palette entries on "Cohorte's skills are
   installed" (a `cohorte-*.md` under the account's `commands/`, which the slash menu already
   lists), or on a detected root, except for an explicit "Set up Cohorte here" item.
2. List Settings · Cohorte only for projects that are detected / have the markers.

## 2. Coupling: what #210 touched outside its own folders

112 files, +11 028 / −70. Outside `src-tauri/src/cohorte/`, `src/features/cohorte/`,
`contract/cohorte-native-v4.ts`, `specs/` and tests:

**Core (7 files, ~100 lines)**

| File | Why |
|---|---|
| `main.rs` (+23) | `mod cohorte`, `.manage(CohorteState)`, 9 commands in `invoke_handler`, `cohorte::kill_all` on exit |
| `lib.rs` (+1) | `pub mod cohorte` |
| `ipc/error_code.rs` (+40) + `contract/error-code.ts` | the `COHORTE_*` codes in the shared `ErrorCode` enum |
| `project/registry.rs` (+20) | read-only `default_account_of_root` (FR-9 account for polling) |
| `session/mod.rs` (+9) | read-only `Engine::project_cwds` (FR-7: keep a poller while a session sits in the root) |
| `wsl.rs` (+7) / `lsp/servers.rs` (−) | `WSL_EXEC` moved from `lsp` to `wsl` so both spawn through WSL the same way (a sound refactor, not Cohorte-specific) |

**Frontend (27 files, ~750 lines, of which `lib/cohorteStore.ts` 271 and `demo/` 119)**

| Area | Files | Why |
|---|---|---|
| Shell | `App.tsx`, `MainPaneBody.tsx`, `appShell.ts`, `agentTabStore.ts` | feed init, detection watch, `Ctrl+Shift+C`, the menu, the `cohorte:<root>` main-pane branch |
| Session panel | `SessionPanel.tsx`, `sections.ts`, `sessionPanelStore.ts` | the Cohorte tab + a new `available(session, ctx)` hook whose context type names `cohorteDetections` |
| Settings | `SettingsView.tsx`, `settings-nav.ts` | the Cohorte page and its palette deep-link |
| Roster | `Sidebar.tsx`, `StateRosterBody.tsx`, `state-groups.ts`, `useRowCursorClamp.ts`, `useSidebarKeyboard.ts`, `ProjectScopePicker.tsx`, `sidebar.css` | waiting features join WAITING ON YOU (`forceAttention`), feature rows with no session ("orphans") join the keyboard cursor |
| Composer | `ComposerPane.tsx` | the Cohorte control next to the run chip |
| Extensions | `ExtensionsBarMenu.tsx`, `ext-bar.ts` | FR-40: hide `francois-plugin-cohorte` where native is detected |
| Notifications | `notifications.ts`, `sound.ts` | a session-less desktop notification and attention cue |
| Shared | `lib/api.ts`, `lib/cohorteStore.ts`, `ui/icons.ts`, `assets/icons/cohorte.svg`, `demo/*` | wrappers, store, icon, demo fleet |

The core is cleanly bounded (a module plus registration). The frontend is not: about fifteen
shell/roster/settings files import from `features/cohorte/` or `lib/cohorteStore`, and two
shared types now name Cohorte (`MainPaneBranch` includes `'cohorte'`,
`SectionAvailabilityContext.cohorteDetections`). Removing the integration today means editing
those files, which is what PR #197 had to do last time (−29 957 lines in 286 files).

## 3. Proposal: an integration that can be removed without touching the core

For Antoine's decision — **nothing here has been done**.

1. **Core: one registration call.** `cohorte::register(builder)` adds the state, the 9
   commands and the exit hook; `main.rs` keeps a single line (behind a cargo feature
   `cohorte`, on by default, if a build without it is wanted). The two read-only helpers stay
   where they are — they are generic (`default_account_of_root`, `project_cwds`) and could
   serve another integration.
2. **Error codes**: keep them in the shared enum (the contract convention wants one
   `ErrorCode`), but group them under one `// cohorte-native-v4` block so removal is a block
   delete.
3. **Frontend: small extension points instead of edits.** The shell already has registries
   (palette commands, session-panel sections). Generalise that pattern:
   - session panel: `registerPanelSection()` instead of a literal entry in `sections.ts`, with
     an opaque `available(session)` (no `cohorteDetections` in the shared context type);
   - main pane: `registerMainPaneBranch(prefix, render)` instead of the `'cohorte'` union member;
   - settings: `registerProjectSettingsPage(id, label, Page, visible?)`;
   - roster: a "waiting providers" hook (`registerAttentionSource`) that returns session ids
     to force into WAITING ON YOU and extra orphan rows — the roster would no longer import
     `features/cohorte`;
   - composer: a "run-chip accessories" slot;
   - one `features/cohorte/install.ts` that calls all of the above, imported once by `main.tsx`.
   Removing Cohorte would then be: delete two folders, one contract file, one import, one
   `main.rs` line and the error-code block.
4. Cost: a few hundred lines of plumbing, all in shell code with existing tests around it.
   The roster provider is the delicate one (keyboard cursor and collapse state). It also
   pays off for the next optional integration (a Hameau panel, if that is ever decided).

## 4. What was not verified

- The app was **not launched** for this check. Launching a GUI window from this session
  would have covered the user's screen, so the runtime claims above rest on the code paths
  and on the core run against the real CLI. A 5-minute manual confirmation: start the debug
  build with `cohorte` off the PATH, open a project without `PIPELINE.md`, create a session,
  send a message, and check `ps -ax | grep cohorte` stays empty and no Cohorte tab appears.

## 5. Decisions — 2026-12-07

- The actions menu, its shortcut and the Settings · Cohorte entry **stay visible in every project**: they are how a project starts using Cohorte (`/cohorte-init-pipeline`, FR-37/FR-38). Proposals 1 and 2 of §1 are dropped.
- The isolation refactor of §3 is **not done now**: worth it only when a second optional integration arrives (a Hameau panel, if that is ever decided). Until then the coupling is documented here.
