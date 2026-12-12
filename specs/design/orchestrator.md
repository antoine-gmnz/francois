# DESIGN BRIEF — Orchestrator (`orchestrator`)

**Goal:** give one session a goal, approve the plan it proposes, then watch and steer the sessions
it spawns, without ever losing sight of what needs *you*.

**Design system:** Graphite & Signal (Figma `YEY4c6AiWq1bKYuaju9qdV`). The frames are
authoritative: `60` `330:30603` / `L60` `335:31569`, `61` `334:30777` / `L61` `335:31928`, `62`
`335:30944` / `L62` `335:32207`, and the note `335:32369`. Compose from `src/ui/` (Button, Chip,
Switch, StatusDot, Modal, ListRow); no new primitive unless two features need it. Desktop app with
a minimum window of 720px. There is no mobile layout.

## Screens / views

- **New task modal (62)**: the existing new-session modal, titled **New task**, with a
  `Session | Orchestrator` segment in its header. The Orchestrator body:
  - Elements:
    - *What is the goal?* (multiline, required) and *Name*.
    - *Scope — projects it may spawn into*: chips with ×, `+ add` opens the project picker.
    - *Orchestrator model* (Claude Code models only).
    - *Sessions it spawns*: three steppers (*Max in parallel* 1–8 · *Max sessions* 1–32 ·
      *Token budget*, shown as `3M`).
    - A chip row of child defaults: *Model · Permissions (no bypass) · Where (own worktree each
      | project checkout) · Git (ask | allow) · Base*. Each chip opens a small menu.
    - The line *Each spawned session shows up in your roster under <name>, like any other.*
    - Three switch rows: *Ask before spawning* (on by default); *Approvals come to you* (on,
      **locked**); *Let sessions spawn sessions* (**disabled**, subtitle *Not yet: only <name>
      can spawn. Keeps the tree one level deep.*).
    - Footer: *Every spawn goes through the francois CLI* · Cancel · **Start orchestrator ⌘⏎**
      (ivory primary).
  - States: invalid field (inline message under it, nothing sent); submitting (button busy);
    error (inline above the footer). WSL runtime: the Start button is disabled with *An
    orchestrator cannot run under WSL yet*.
- **Orchestrator session: pending plan (61)**
  - Header: name · *Orchestrator* tag · violet pill *Waiting on you · plan of N* · second line
    `orchestrator / <scope project names>` · **Stop**.
  - **Conductor** (left, 452px): the transcript, then an inline violet **Spawn N sessions?** card
    in place of the spawn tool row. It holds a summary, resolved chips (*Model · Permissions ·
    Parallel · Budget · Git*), the argv in a mono block, **Approve & spawn ⌘⏎**, **Edit plan**
    and **Deny**. Deny reveals an optional reason field and Confirm. The composer placeholder
    reads *Change the plan…*, and its run chip shows the real mode (`default`).
  - **PROPOSED PLAN** (right): the header reads *N sessions · P projects · draft* and *Drag to
    reorder · ⌫ drops a step*. Each step is a dashed card: index, circle, name, task, chips
    *Project · ⑂ branch · Model*, and `after i · j` when set. Pencil + × show in edit mode.
    *+ Add a session to the plan* sits last.
  - States: read-only until *Edit plan*; while editing, a validation error from the core sits
    inline on the offending card (`detail.step/field`), and Approve is disabled until the draft
    is saved or reverted.
- **Orchestrator session: conducting (60)**
  - Header pill: cyan *Conducting · N sessions · mm:ss*. Controls: **Pause fleet** (→ *Resume*)
    and **Stop all** (red square), in place of Stop.
  - Conductor: spawn log rows (*Spawn <name> <project> · <branch>* + state glyph and
    elapsed/`done`/`queued`), the argv line, an inline violet *<child> needs you · Open* notice,
    and a live footer *Watching N sessions · k of N done*. Placeholder: *Steer the
    orchestrator…*.
  - **Fleet** (right), frames 60c `435:45767` / `435:46549` and 60d `439:46659` / `439:47112`:
    a meter strip (*N running · N needs you · N done · N queued · N failed*, then *Parallel* as one
    slot per session with `a / b`, a bar past 8; *Tokens* bar `used / budget`, prefixed `~` when
    partial; **Limits**). Then the timeline (one row per step: session pale, current turn solid,
    wait violet, queued *next* chips linked to their dependencies; past 8 steps it shows 8 rows and
    scrolls). Then one card per step: needs you first and full width, then on two
    columns running, failed and queued, done; plan order inside each group. Every card has the same
    head: project tile with the state badge, provider mark, name, subagent dots, clock, and the
    step's task on one line.
    - **running** (cyan badge and elapsed): the last two finished steps in grey, then the tool in
      flight behind a caret, in a recessed block; then diffstat, context and **Open**;
    - **needs you** (violet tint and border; `435:46348`, `439:46993`): what it wants beside its
      name, *waiting 2m*, then the task, the command block, the diffstat and **Open · Deny ·
      Allow**; or the question and **Answer in session**;
    - **done** (green badge): the last known line in place of the task, diffstat and **Review**
      (opens its DIFF);
    - **failed** (danger tint and border): the error in place of the task, the branch and **Drop**;
    - **queued** (dashed, neutral): the live state of each dependency, what else holds it,
      **Start now** and × to drop it.
    - Past 8 steps the done cards fold into one line, last: *N done*, the names, the total diffstat,
      a chevron that unfolds them.
- **Roster (60)**: the orchestrator row shows *Conducting N sessions · k needs you*. Children that
  share its state band nest under it with a 1px rail, and queued steps nest as muted dashed rows
  (*Waits on …*). A child in another band shows in that band with a second line `via <name> ·
  step n`; in NEEDS YOU it carries its inline Allow / Deny. An orchestrator with a pending plan
  sits in NEEDS YOU: *Wants to spawn N sessions*.

## Flows

Create (62) → the first turn plans → the card parks (61) → edit / approve or deny → conducting
(60) → a child asks → answer it from the roster or the Fleet card → dependents start → Pause /
Stop all / Start now as needed.

## Responsive

The Conductor is fixed at 452px and the Fleet takes the rest. Below 1120px the session panel stays
closed. Below 840px the Fleet cards drop their diff and context figures and the meter strip keeps
only the counts and Limits. The card columns become one when the pane's content is under 520px; under 400px a
needs-you card stacks what it wants, its diff and its answers. Nothing is cut mid-word or overflows
from 760px of pane up.

## Data shown

From `contract/orchestrator.ts`: `FleetState` (steps, meters, pending `SpawnPlan` with `argv`) and
`OrchestratorConfig`. A child's live status, tool in flight, diff and context come from its own
`SessionMeta` in the sessions store, its subagents from the same store, and a finished child's last
line from the tail of its transcript.

## Notes / constraints

- Colour is state only: cyan = active, violet = needs you (the plan card included), green =
  done, red = failed, a dashed neutral outline = queued. The one ivory action per view is **Start
  orchestrator** (62); in 61 the strong action is the violet **Approve & spawn**.
- The mocks' step 5 (`orbit-web`, outside scope) and the `plan` mode chip are illustrative
  errors. The gate refuses the first, and the chip shows `default`.
- Fleet motion: a step that starts to wait rises under a violet pulse, one that finishes pulses
  green, a queued one that starts rises under a cyan one; `--dur-base`, `--ease-calm`, and nothing
  moves under *reduce motion*.
- Fleet keys: the arrows, Home and End walk the timeline's rows and the cards, Enter opens the
  session, and a card that moves keeps the focus.
- Copy is in English. Font weight is capped at 600. Every control is keyboard-reachable, and
  Approve is `⌘⏎` when the card or plan has focus.
