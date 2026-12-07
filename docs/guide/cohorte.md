# Cohorte

[Cohorte](https://www.npmjs.com/package/cohorte) 4 takes a ticket from validation to acceptance —
a lead frames it, checkpoints CP0–CP4 stop for a person, an autopilot builds, reviews, fixes and
verifies, then it merges and asks for acceptance. Cohorte exposes all of that as
`cohorte <verb> --json` with meaningful exit codes. Francois reads those documents and shows the flow
next to your sessions: the tickets, each feature's phase, and the checkpoint that is **waiting on
you** — and it lets you answer from the app.

::: info Status
Added in v0.82.0 (spec `specs/cohorte-native-v4.md`). It is covered by unit tests against captured
`cohorte@4.2.0` output, but its acceptance criteria have **not yet been checked against a live
Cohorte install** — expect rough edges.
:::

## It is optional

Francois never installs Cohorte, and nothing Cohorte-related runs unless a project you have open
**is** a Cohorte project. For every other project the cost is one check for two marker files (plus
a `git` call to find the main checkout of a worktree): `cohorte` is never spawned, no poller starts,
and no Cohorte tab, panel, composer control or roster row appears. The one exception is the actions
menu (below), which stays reachable from the palette and its shortcut in any project — it only
starts a session with a `/cohorte-*` skill, and does nothing useful unless Cohorte's skills are
installed.

## Detection

When a project opens (and on **⌘K → `Cohorte: Refresh`**), Francois walks up from the project's
directory looking for a Cohorte root — a directory holding **both** `PIPELINE.md` and
`.claude/pipeline.json`, the same test Cohorte applies. From a linked `git worktree`, the worktree's
own root wins if it qualifies; otherwise the main checkout is tested.

Then it asks the CLI for its version (`cohorte version`). The supported window is
**`>=4.2.0 <5.0.0`**. The outcome is one of four states:

| State | Meaning | What you see |
| --- | --- | --- |
| `detected` | a Cohorte root and a supported CLI | everything below |
| `cli-missing` | a root, but no `cohorte` on your login-shell `PATH` | an install hint (`npm i -g cohorte`) in Settings · Cohorte |
| `cli-incompatible` | a root, but Cohorte 3.x or ≥ 5.0 | the version found and the supported range |
| `not-detected` | no root (e.g. `PIPELINE.md` without `.claude/pipeline.json`) | a button that starts `/cohorte-init-pipeline` in a session |

Only `detected` starts any polling.

## Only through the CLI

Francois talks to Cohorte **only through its public CLI**. It never reads or writes Cohorte's own
state — feature records, leases, tickets, the journal — and the only files it looks at under the
Cohorte root are the two detection markers. It does not use `cohorte ui`'s private event stream.

Every spawn is an argument list (never a shell), run in the root with `--json --no-interactive`
where the verb takes them, a 10 s timeout (30 s for `doctor` and `metrics`), and output capped at
4 MiB. `COHORTE_RUN_ID` is stripped from the environment, and `CLAUDE_CONFIG_DIR` is set to the
account of the session the action came from (for background polling: the most recently focused
session in that project, else the project's default account).

## Polling cadence

One poller per detected root, running while a project with that root is open:

| Document | When | Every |
| --- | --- | --- |
| `cohorte ticket list --json` | always | 15 s |
| `cohorte autopilot <id> --status --json` | per active feature (not done/abandoned/failed, or waiting on someone) | 3 s |
| `cohorte doctor --json` | when Settings · Cohorte opens, and in the background | 10 min |
| `cohorte metrics --json --days 30` | when Settings · Cohorte opens | — |

A failing call backs off (doubling, capped at 60 s); with the window hidden every interval is
multiplied by 4. The core turns successive documents into change events — the UI never runs the CLI
itself. An action you take triggers an immediate poll of that ticket.

## Where it appears

- **Roster** — a session linked to a waiting feature (its cwd is the feature's worktree, or its
  branch is the feature's branch) moves under **WAITING ON YOU** with the ask, e.g. `T-42 · CP2
  question`. A waiting feature with no linked session gets a project-level row in the same group.
  Cohorte rows have no inline Allow/Deny: their answers need text or a typed confirmation.
- **Notifications** — when a feature starts waiting on a checkpoint, the lead or a question, and
  when it fails, following your [notification](/guide/notifications) settings.
- **Session panel · Cohorte tab** — for sessions in a detected project: the linked feature's phase
  strip, its waiting card, the last lines of the autopilot drive and the cost — or, unlinked, the
  project's waiting features.
- **Tickets tab** (**⌘K → `Cohorte: Tickets`**) — tickets grouped by Cohorte status, with type,
  priority, phase and a waiting badge. **Take** a backlog ticket, **Open** a feature view, or **New
  ticket** (`n`), which creates it in `validate`.
- **Feature view** — header (title, branch, worktree, PR, cost), phase strip, stages, waiting card
  and drive tail.
- **Settings · Cohorte** (**⌘K → `Cohorte: Settings`**) — the detection line (root, CLI version,
  account), `doctor`'s checks that are not `ok` with their fix, and the 30-day cost.
- **Actions menu** — `Ctrl/Cmd+Shift+C`, **⌘K → `Cohorte: Actions…`**, or the composer control
  (shown in a detected project only).
  Each item starts a new session in the project whose first message is a Cohorte skill:
  `/cohorte-po`, `/cohorte-lead <ticket>`, `/cohorte-brainstorm`, `/cohorte-spec`,
  `/cohorte-patch`, `/cohorte-loop <id>`, `/cohorte-doctor`. Hold `Alt` to send it into the focused
  idle session of that project instead.

## What Francois relays, and what only you can decide

Cohorte separates answers a pipe may give from decisions a person must take. Francois keeps that
line.

**Relayed** — one `cohorte` call per click, with your text passed as a single argument:

- `take <ticket> --detach`
- reply to the lead (`lead --note`)
- CP1: approve, correct
- CP2: continue, correct, reframe
- start or retry the autopilot (`autopilot --detach`)
- create a ticket in `validate`

**Person-only** — CP0 (move a ticket to backlog or rejected), abandon at CP1/CP2/CP3, CP3 approve
and ship, merge, acceptance (`ok` / `not-quite`), and taking over a feature driven elsewhere. These
buttons end in `…`, and the card reminds you that you confirm them by typing yes. Clicking one runs the Cohorte command in a
**pseudo-terminal owned by the core** and opens a strip inside the waiting card showing Cohorte's own
prompt and an empty field, *"Type yes to confirm"*. You type the answer and press Enter.

- Francois **never** types `yes` for you: no default value, no autofill, no button that sends it.
  The only write path to that terminal is the field you type in.
- **Cancel** or `Esc` kills the process before anything ran. So does the strip going away (closing
  the view) or quitting the app.
- Anything other than `yes` is forwarded as typed; Cohorte declines and the strip shows its output.
- After 5 minutes without input the process is killed: *"Timed out — nothing was changed"*.

If a feature is being driven by `cohorte ui` or another terminal, its card turns read-only —
*"Driven by … (pid N)"* — with only **Take over…**, itself a typed confirmation.

## The old plugin

The `francois-plugin-cohorte` [extension](/guide/extensions) that used to show Cohorte's health,
specs and metrics is **retired**: this integration is the only path. If it is still installed,
remove it with `francois ext remove cohorte` — Francois no longer hides it for you.

## Known limitations

- **The autopilot is not a Francois session.** Cohorte runs it in its own detached processes; Francois
  shows its phase, waiting state, cost and the last 20 lines of the drive's log — not its transcript.
- **Pause, resume and cancel need Cohorte 4.3.** With a 4.3 CLI, a running autopilot shows **Pause**
  (stops at CP2 when the stage in flight ends), **Cancel…** (stops the stage now — click twice) and,
  while a pause is pending, **Resume**. With 4.2 there are no such buttons: Abandon (a typed
  confirmation) is the only way to stop a feature.
- **Questions only a terminal may answer.** A CP2 opened for a security, irreversible, cost or ship
  question cannot be answered from the card: it shows the `cohorte autopilot <id> --project <root>`
  command to copy and run in a terminal (Cohorte 4.3 marks it `answerAt: "terminal"`; with 4.2 the
  card recognises Cohorte's wording).
- **Polling, unless the CLI streams.** With `cohorte watch` (4.3) a change triggers a poll at once;
  otherwise it shows up on the next poll (3 s for an active feature, 15 s for the ticket list).
- **A confirmation timeout cannot yet be told apart from a decline** by the exit alone; the UI infers
  it from the elapsed time (backlog item in `specs/refactor-backlog.md`).
- **The full ticket board, new-project and founding flows** stay in `cohorte ui`.
- **WSL**: spawns and the confirmation terminal are routed into the project's WSL distro, and a
  distro without `cohorte` is meant to read as `cli-missing`. The spec still lists two WSL
  follow-ups as open (probing the CLI through the distro, and mapping exit 127 there to
  `cli-missing`); the code carries both behaviours, but neither has been checked on a real WSL
  install.
