# Cohorte

[Cohorte](https://www.npmjs.com/package/@plica/cohorte) 1 takes a ticket from validation to merge —
a lead frames it, checkpoints CP0–CP3 stop for a person, an autopilot builds, reviews, fixes and
verifies, then you merge and the feature is done. Cohorte exposes all of that as
`cohorte <verb> --json` with meaningful exit codes. Francois reads those documents and shows the flow
next to your sessions: the tickets, each feature's phase, and the checkpoint that is **waiting on
you** — and it lets you answer from the app.

::: info Cohorte 1.x only
Cohorte moved to a new package, `@plica/cohorte`, and restarted at 1.0. Francois needs that one:
the old `cohorte` package (4.x) is no longer supported. Install it with
`npm uninstall -g cohorte`, then `npm i -g @plica/cohorte && cohorte install`. A project set up with
4.x is set up again with `/cohorte-setup`.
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
**`>=1.0.0 <2.0.0`**. The outcome is one of four states:

| State | Meaning | What you see |
| --- | --- | --- |
| `detected` | a Cohorte root and a supported CLI | everything below |
| `cli-missing` | a root, but no `cohorte` on your login-shell `PATH` | an install hint (`npm i -g @plica/cohorte && cohorte install`) in Settings · Cohorte |
| `cli-incompatible` | a root, but another version, such as the old 4.x package | the version found and the supported range |
| `not-detected` | no root (e.g. `PIPELINE.md` without `.claude/pipeline.json`) | a button that starts `/cohorte-setup` in a session |

Only `detected` starts any polling.

## Only through the CLI

Francois talks to Cohorte **only through its public CLI**. It never reads or writes Cohorte's own
state — feature records, leases, tickets, the journal — and the only files it looks at under the
Cohorte root are the two detection markers. 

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
- **Notifications** — when a feature starts waiting on a checkpoint, the lead or a question, when
  its driver stops, and when it fails, following your [notification](/guide/notifications) settings.
- **Session panel · Cohorte tab** — for sessions in a detected project: the linked feature's phase
  strip, its waiting card, the last lines of the autopilot drive and the cost — or, unlinked, the
  project's waiting features.
- **Tickets tab** (**⌘K → `Cohorte: Tickets`**) — tickets grouped by Cohorte status, with type,
  priority, phase and a waiting badge. **Take** a backlog ticket, **Open** a feature view, or **New
  ticket** (`n`), which creates it in `validate`. Cohorte asks a feature or a bug for a need and at
  least one criterion; the form says so before sending. A ticket shows its epic, the tickets it
  depends on and its key on your team's tracker. An **epic** lists its tickets and is run, not taken.
- **Feature view** — header (title, branch, worktree, PR, cost), phase strip, stages, waiting card
  and drive tail.
- **Settings · Cohorte** (**⌘K → `Cohorte: Settings`**) — the detection line (root, CLI version,
  account), `doctor`'s checks that are not `ok` with their fix, and the 30-day cost.
- **Actions menu** — `Ctrl/Cmd+Shift+C`, **⌘K → `Cohorte: Actions…`**, or the composer control
  (shown in a detected project only).
  Each item starts a new session in the project whose first message is a Cohorte skill:
  `/cohorte-ticket`, `/cohorte-plan <ticket>`, `/cohorte-spec`, `/cohorte-check`. Hold `Alt` to send it into the focused
  idle session of that project instead.

## What Francois relays, and what only you can decide

Cohorte separates answers a pipe may give from decisions a person must take. Francois keeps that
line.

**Relayed** — one `cohorte` call per click, with your text passed as a single argument:

- `take <ticket> --detach`
- reply to the lead (`lead --note`)
- CP1: approve, correct
- CP2: continue, correct
- start, retry or recover the autopilot (`autopilot --detach`)
- run an epic, and pause, cancel or resume its run
- create a ticket in `validate`

**Person-only** — CP0 (move a ticket to backlog or rejected), abandon at CP1/CP2/CP3, CP3 approve
and ship, merge, reframe at CP2, and taking over a feature driven elsewhere. These
buttons end in `…`, and the card reminds you that you confirm them by typing yes. Clicking one runs the Cohorte command in a
**pseudo-terminal owned by the core** and opens a strip inside the waiting card showing Cohorte's own
prompt and an empty field, *"Type yes to confirm"*. You type the answer and press Enter.

- Francois **never** types `yes` for you: no default value, no autofill, no button that sends it.
  The only write path to that terminal is the field you type in.
- **Cancel** or `Esc` kills the process before anything ran. So does the strip going away (closing
  the view) or quitting the app.
- Anything other than `yes` is forwarded as typed; Cohorte declines and the strip shows its output.
- After 5 minutes without input the process is killed: *"Timed out — nothing was changed"*.

If a feature is being driven by another terminal or app, its card turns read-only —
*"Driven by … (pid N)"* — with only **Take over…**, itself a typed confirmation.

If the process driving a feature dies, its card says **The driver stopped**. **Recover** hands the
feature back to Cohorte, and the card then shows what it needs: usually **Continue** at CP2, sometimes a
reply to the lead, or **Take it again** when nothing could be saved.

When the PR is open, the card offers **Merge…**. If you merged on GitHub instead, click **I merged it
on GitHub**: Cohorte reads the PR and closes the feature.

## Run an epic

Open an epic in the Tickets tab and click **Run this epic**. `cohorte run` then takes its tickets in
the order of their dependencies, 1 to 4 at once (2 by default). It starts one Claude session per
stage, on your account. The run goes on if you close Francois.

- The Run box lists every ticket with what it is doing or waiting for. Click one to open its feature,
  where you answer its checkpoints. A run that is not finished also has a line above the ticket list.
- A ticket that depends on another is next in line: its row says what it starts after. From Cohorte 1.2,
  that is once the other's pull request is merged.
- From Cohorte 1.2, the run stays alive until every ticket has ended. It starts what becomes ready, and
  closes a ticket within about a minute when you merge its pull request on GitHub.
- Before 1.2, Cohorte leaves when nothing can move without you. After your answers, the box may say
  **N tickets can start**: click **Continue the run**. Francois never restarts a run by itself.
- **Pause** stops each running autopilot when its stage ends. With Cohorte 1.0 a live run may still
  start its next ticket. **Cancel…** (two clicks) stops the stages in flight. **Resume** continues the tickets that
  rest at CP2.
- A ticket that belongs to a live run has no **Take**: Cohorte starts it when its turn comes.
- A ticket must have passed CP0 before a run can start it.

If the project keeps its tickets in Jira through Cohorte (`tickets.provider: jira`), Cohorte is the
one that writes to Jira. *Through cohorte* then needs Cohorte 1.1 or later: the new ticket is linked to
its issue, and nothing is created twice. The issue must belong to the Jira project (and the site, when
one is set) named in the project's profile.

## The old plugin

The `francois-plugin-cohorte` [extension](/guide/extensions) that used to show Cohorte's health,
specs and metrics is **retired**: this integration is the only path. If it is still installed,
remove it with `francois ext remove cohorte` — Francois no longer hides it for you.

## Known limitations

- **The autopilot is not a Francois session.** Cohorte runs it in its own detached processes; Francois
  shows its phase, waiting state, cost and the last 20 lines of the drive's log — not its transcript.
- **Pause, cancel, resume.** A running autopilot shows **Pause** (stops at CP2 when the stage in
  flight ends), **Cancel…** (stops the stage now — click twice) and, while a pause is pending,
  **Resume**.
- **Questions only a terminal may answer.** A CP2 opened for a security, irreversible, cost or ship
  question cannot be answered from the card: it shows the `cohorte autopilot <id> --project <root>`
  command to copy and run in a terminal.
- **Polling, unless the CLI streams.** With `cohorte watch` a change triggers a poll at once;
  otherwise it shows up on the next poll (3 s for an active feature, 15 s for the ticket list).
- **A confirmation timeout cannot yet be told apart from a decline** by the exit alone; the UI infers
  it from the elapsed time (backlog item in `specs/refactor-backlog.md`).
- **WSL**: spawns and the confirmation terminal are routed into the project's WSL distro, and a
  distro without `cohorte` is meant to read as `cli-missing`. The spec still lists two WSL
  follow-ups as open (probing the CLI through the distro, and mapping exit 127 there to
  `cli-missing`); the code carries both behaviours, but neither has been checked on a real WSL
  install.
