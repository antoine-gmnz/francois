# DESIGN BRIEF — Jira epic × cohorte (`jira-epic-cohorte`)

**Status:** validated by the user on 2026-12-13 (frames 72–74 and 72a–74f, both themes). Aligned on
2026-12-14 (FRAN-106) with the spec, `specs/jira-epic-cohorte.md`: **the spec decides what the app does, this
brief decides the words and the layout.** Where a frame and the text below differ, build the text; the spec's §8
lists those places. The frames were not redrawn.

**Goal:** pick a Jira epic, approve the order its tickets go in, then watch them run through
cohorte and answer each one from the fleet.

**Design system:** Graphite & Signal (Figma `YEY4c6AiWq1bKYuaju9qdV`, page `124:2`, section
*Jira epic × cohorte · 72–74* `449:47165`). Drawn for FRAN-105 (EP-1), used by FRAN-110 (72),
FRAN-111 (73, 73b) and FRAN-112 (74). The frames are authoritative, except where §Corrections says
otherwise. Compose from `src/ui/`; no new primitive. Desktop only, minimum window 720px.

Base briefs: `specs/design/orchestrator.md` (61, 60c, 60d) and `specs/design/jira-tickets.md` (63,
67). This brief only says what an epic changes.

## Frames

| # | Frame | Dark | Light |
|---|---|---|---|
| note | Epic through cohorte — 72 → 74 | `449:47909` | — |
| 72 | Pick up an epic | `449:47166` | `449:50512` |
| 73 | The order to approve | `449:47333` | `449:50699` |
| 73b | CP0 in one sitting | `449:50511` | `449:51281` |
| 74 | Conducting through cohorte | `449:47612` | `449:50984` |
| note | Missing states — 72a → 74f | `458:56611` | — |
| 72a | Loading | `456:49647` | `458:54025` |
| 72b | Nothing to take | `456:49980` | `458:54250` |
| 72c | Already conducted | `456:50316` | `458:54438` |
| 72d | More than 32 tickets | `456:50737` | `458:54677` |
| 72e | Jira does not answer | `456:51096` | `458:54886` |
| 74a | Needs you, one card per checkpoint | `457:51824` | `458:55087` |
| 74b | Queued and failed tickets, one card per reason | `457:52179` | `458:55253` |
| 74c | Several asks, one confirmation open | `458:52007` | `458:55475` |
| 74d | A drive that cannot be paused (cohorte 4.2) | `458:52420` | `458:55770` |
| 74e | Pane content under 520px (drawn at 480) | `458:53068` | `458:56074` |
| 74f | Pane content under 400px (drawn at 360) | `458:53429` | `458:56343` |

74a and 74b are state sheets: the uppercase line above each card is a caption, not interface text.

## Two rules above all

1. **Francois never types `yes` and never fills a note.** Every note and every confirmation field
   opens empty. A button that needs words stays disabled until there are some. The reply in 74c
   shows words the user typed.
2. **Colour is state only.** Violet = waits for your answer. Cyan = running. Green = merged. Red =
   failed. Holds that are not failures (no slot, fleet paused, cost limit, cohorte not available)
   are neutral text. Cards are tinted in two cases only: needs you and failed. The figures of the
   diffstat keep their green and red, as everywhere, and project tiles keep their hue.

## Components and tokens

Reused as they are: `Button` `125:7935` (Sm in cards, Md in the modal footer), `State` `125:7904`,
`Tag` `125:7945`, `Jira / Ticket row` `338:32109`, `Jira / Ticket key` `338:32107`, `Roster Live /
Row` `415:42574`, project tile `414:42317`, provider mark `363:36578`, icons `125:2` and
`Icon/cohorte` `168:17296`.

| Part | Figma source | Code today |
|---|---|---|
| Needs-you card | 60c `435:46348` | `FleetCardNeedsYou` |
| Answer zone inside it | compact cards of C2 `421:45062`, C4 `427:45526` | `WaitingCard` (`compact`), `QuestionChoices`, `TerminalAnswer` |
| Confirmation strip | 73b, 74c | `ConfirmStrip` |
| Queued and failed cards | 60c, 60d `439:46659` | `FleetCardQueued`, `FleetCardFailed` |
| Skeleton, error notice | 72a, 72e | `.ticket-task__bar`, `.ticket-task__notice` |

| Use | Token |
|---|---|
| Needs-you card | `--tint-attention`, border `--tint-attention-line`, words `--state-attention-text` |
| Failed card | `--tint-danger`, border `--tint-danger-line`, words `--state-danger-text` |
| Queued card | no fill, dashed `--line-default` |
| Running, merged | `--state-running`, `--state-success`, `--state-success-text` |
| Note, options, command, strip | `--bg-input`, border `--line-subtle`; focused field `--bg-canvas`, border `--state-attention` |
| Terminal block | `--bg-terminal` |
| Disabled button | opacity 0.45 (`.btn.is-disabled`) |

No raw colour in any frame of the section (checked on 2026-12-13).

## 72 · Pick up an epic (FRAN-110)

- Header segment: `From a ticket · Blank task · Orchestrator`, as in the app.
- `Tickets n | Epics n` above the list, same filter box. The Epics tab shows only when a mapped
  project has cohorte.
- Epic row: key, *Epic*, status, summary, then the project it is mapped to (`orbit`). The frame's
  `7 tickets · orbit · docs` is not available: Jira gives it only with one query per epic. A conducted epic
  adds *conducted by billing-ledger · 4 of 11 merged* in cyan.
- Several Jira accounts: one section per account, with its label and its own loading, empty and error state,
  as the Tickets tab has (`specs/design/jira-multi-account.md`). With one account, no heading.
- Right: key · `Epic · High · reported by Léa M. · 7 tickets` · **Open in Jira**; **THE EPIC**;
  **TICKETS IT TAKES** with `5 of 7` and one row per child (checkbox, key, summary).
- A child left out is faint, unticked, and ends with its reason:

  | `excluded` | Text |
  |---|---|
  | `done` | *— already done in Jira*, or *— already delivered by cohorte* when Jira still has it open |
  | `projectNotMapped` | *— OPS is not mapped to a project* |
  | `noCohorte` | *— docs has no cohorte* |
  | `ambiguous` | *— ORB is mapped from two Jira sites in this project* |
  | `cohorteReading` | *— reading cohorte's tickets…*, with **Refresh** |
  | `keyTooLong` | *— its key is too long for cohorte* |
- A ticket cohorte already has is **not** left out: it is ticked, and ends with *— in cohorte · review round 1*,
  muted. The order picks it up where it is.
- **HOW TO WORK IT**: *Ticket by ticket* goes back to the Tickets tab, filtered on the epic.
  *Conduct the epic through cohorte* reads: *An orchestrator proposes the order. Each ticket then
  runs through cohorte, and starts once what it waits on is merged. You still approve each plan,
  ship and merge.* then `cohorte <version> · <project>`.
- Chips: *Conductor · Parallel 2 · Cost limit off*.
- Footer: *Sends the text of these 5 tickets to the orchestrator. Nothing starts before you approve
  the order.* · Cancel · **Plan ORB-400 ⌘⏎** (the one ivory action).

| State | Frame | What changes | Footer and primary |
|---|---|---|---|
| Loading | 72a | No count on Epics. Four skeleton rows, and the detail's skeleton, after 300ms | *Nothing starts before you approve the order.* · **Plan epic**, disabled |
| Nothing to take | 72b | `0 of 5`, every reason visible, then *No ticket of this epic can be taken. Each line says why.* The cohorte option is dimmed, the chips go | *Nothing to plan: none of these 5 tickets can be taken.* · **Plan ORB-371**, disabled |
| Already conducted | 72c | *billing-ledger conducts this epic* · `since Mon · $31.40`, then **ITS TICKETS** `4 of 11 merged`: state glyph instead of the checkbox, state at the right. No option, no chip | *One orchestrator per epic. Open it to change the order or add a ticket.* · **Open billing-ledger ⌘⏎** |
| More than 32 | 72d | `32 of 41` and *An orchestrator takes 32 tickets at most. The first 32 in Jira order are ticked: untick one to take another.* The others end with *— over the limit of 32* and cannot be ticked until one is free. The list scrolls on its own | *Sends the text of these 32 tickets…* · **Plan INF-20** |
| Jira error | 72e | List: *Couldn't reach acme.atlassian.net* + **Retry**. Detail: *Pick an epic to see its tickets.* Other codes keep the lines of `listErrorLine` | **Plan epic**, disabled |

Not drawn, same patterns: no epic (*No epics match your query*), a filter with no result (*No epic
matches this filter*), more than 50 children (*Showing the first 50*: Jira gives no total), the detail alone failing
(the notice of 72e in the right pane).

## 73 · The order to approve (FRAN-111)

As 61, with tickets. Header pill *Waiting on you · order of 5 tickets*; second line `ORB-400 / orbit`.

- Card **Take 5 tickets in this order?**, chips *Runs on · Parallel · Cost limit* (no *Base*), the command,
  **Approve & file ⌘⏎** (violet), **Edit order**, **Deny**.
- The command is the one that runs, so every key is written in full:
  `--tickets ORB-412,ORB-398,ORB-405,ORB-416,ORB-417`.
- **PROPOSED ORDER**: one dashed card per ticket (`KEY · short-name`, `after n`, summary and why,
  chips *Project · expected cohorte id · Type*). The frame shows a branch there: Francois does not know it
  before cohorte takes the ticket, because its prefix and the base are in a file Francois does not read. The
  card shows neither.
- Read-only until **Edit order**, as in 61. The last line adds a ticket of this epic only: *+ Add a
  ticket from ORB-400*.

## 73b · CP0 in one sitting (FRAN-111)

Shown in the Conductor, in place of the plan card, once the tickets are filed.

- *Validated in Jira: confirm each ticket* · `3 of 5` (the ticket being asked). *cohorte asks once per
  ticket. Only what you type is sent. Stop any time: the rest waits at CP0.*
- One line per ticket: `confirmed`, `now` or `waits`. No green: nothing is merged yet.
- The strip: *Move orb-405-backoff-cap to backlog*, then cohorte's own question, shown as it comes:
  `CP0 — validate "ORB-405 backoff-cap" — type yes to confirm:`. Francois never rewrites it.
- The field is empty for each ticket, with *Type yes to confirm*. One answer serves one ticket: a
  paste never reaches the next question.
- **Stop here**, or Escape, closes the sitting. Confirmed tickets stay confirmed; the others wait on
  their fleet card (74b). A refusal does the same and keeps cohorte's output.
- Another confirmation is open in the project: the text of 74c, and no strip.

## 74 · Conducting (FRAN-112)

As 60c, with these differences:

- Strip: *merged* instead of *done*; **Cost** `$14.20` instead of Tokens, with a bar only when a
  limit is set; *paused* when it applies; **Limits** last.
- Timeline: days past 24 hours. *N of M merged*; *ORB-417 starts when 2 is merged*.
- Running card: `KEY · short-name`, the line `cohorte · <stage>`, the last two stages and the one in
  flight, diffstat, cost, **Open**. When main moved on, the line gains *· 3 behind main*, muted.
- Merged card: `merged 1d` in green and the line *cohorte · CP4 · waiting on Léa M.* CP4 does not
  hold anything.
- Merge card: *is ready to merge*, `PR #236 · ORB-417 starts once it is merged`, **Open · Open PR**,
  *confirm by typing yes*, **Merge…**. No word about CI: cohorte's documents don't carry it.
- Roster: a ticket in NEEDS YOU leads with its key (*ORB-398 · max-attempts*), then *via
  oauth-retries · step 2* and what it wants. **No button**: a cohorte answer needs words or a typed
  `yes` (cohorte-native-v4 FR-35). The row opens the card.

### Needs you (74a)

Head: what it wants beside the name, then the checkpoint on its own line. **Open** leads to the
ticket's session and the cohorte view, where *Reject…*, *Reframe…* and *Abandon…* are. The card keeps
only the answers that move the ticket on (decided by the user, 2026-12-13). At CP0 the ticket has no
session yet: **Open** goes to cohorte's Tickets list, on that ticket.

| Case | Wants | Line | Body | Answers |
|---|---|---|---|---|
| CP0 | *waits for your yes* | *Checkpoint 0 · the ticket* | *ORB-398 is merged and a slot is free. cohorte takes this ticket once you confirm it.* | **Move to backlog…** |
| Lead | *asks you a question* | *The lead asks · framing* | Question, context, note (*Reply to the lead…*) | **Reply** |
| CP1 | *wants its plan approved* | *Checkpoint 1 · the plan* | *The plan is ready*, *3 decisions taken by the lead · 4 criteria*, **Read the plan**, **Open the spec**, note (*Your words — required for Approve and for Correct*) | **Correct · Approve** |
| CP2 | *asks you a question* | *Checkpoint 2 · a question* | Tag and question, one row per option, none picked, note (*Your note — required*) | **Correct · Continue** |
| CP2 at a terminal | *needs an answer at a terminal* | *Checkpoint 2 · a question* | The question, `TerminalAnswer`'s text, the command, **Copy**, note | **Correct** |
| CP3 | *is ready to ship* | *Checkpoint 3 · the review* | *The review has no blocking finding after 2 rounds. Shipping opens the pull request.* | **Approve and ship…** |
| Merge | *is ready to merge* | the ticket's summary | the PR line | **Merge…** |

Under each note, its rule (`noteRule`): *Required — the lead reads it as-is*; *Required for Approve
and for Correct — Cohorte keeps them as your validation*; *Required — the chosen option is sent first,
your words after it*; *Required — Cohorte records your words* when no option can be sent. *confirm by
typing yes* sits before a button that ends in `…`.

A lead stopped on a permission keeps `PermissionAsk`'s text and command, in the terminal block of the
CP2 case. A feature driven elsewhere shows `drivenByLine` and **Open**, untinted.

### Queued (74b)

Dashed card: the ticket's summary, the reason, each dependency with its live state, one action, ×. **Try
again** is *Start now* under another name: it retries the step that failed, at once.

| Why | Text | Tone | Action |
|---|---|---|---|
| CP0, dependencies still running (`cp0`) | *Waits for your yes (CP0).* | violet | **Move to backlog…** |
| Not filed (`notFiled`) | *Not filed in cohorte: <reason>.* | red | **Try again** |
| `git fetch` failed (`fetchFailed`) | *Not taken: git fetch origin failed, <reason>. It would start from an old main.* | red | **Try again** |
| cohorte not available (`cohorteUnavailable`) | *Held: cohorte is not on the PATH of this machine.* or *Held: cohorte <version> is installed, it takes 4.2 or later.* | muted | **Open Settings · Try again** |
| Gone from cohorte's list (`cohorteMissing`) | *Held: not in cohorte's list. It was filed with the Claude account <label>.* | muted | **Try again** |
| cohorte refused (`takeFailed`) | *Not taken: cohorte answered "<first line>".* | red | **Try again** |
| Dependency failed | *Won't start on its own: ORB-398 did not finish* | red | **Start now** |
| No slot | *Waits for a free slot* | muted | **Start now**: refused, the card keeps this line |
| Cost limit | *Held: cost limit reached, $40.10 of $40* | muted | **Start now**: refused, the card keeps this line; **Limits** raises it |
| Fleet paused (74d) | *Held: fleet paused* | muted | **Start now** |

- A ticket held **only** by CP0 is blocked on you: it leaves the queue for the CP0 card of 74a and
  counts in *needs you*. While a dependency is still running it stays here and counts as queued.
- **Start now** with an unmerged dependency asks first, in the card: *ORB-398 is not merged. Started
  now, this ticket is built without its changes.* · **Keep waiting · Start without it**.

### Failed (74b)

The reason in place of the summary, the cost, then **Drop · Open · Retry**. *Abandoned in cohorte, its
branch is kept* and a rejected ticket have no Retry. Both states are reversible: a ticket resumed in
cohorte goes back to running.

**Retry** relaunches the drive, as **Retry** does in the cohorte view (decided by the user, 2026-12-14). With no
free slot, or past the cost limit, it is refused and the card says so with the line of the table above.

### Several asks at once (74c)

One confirmation at a time per project. While a strip is open:

- the buttons of the **other** cards that end in a `yes` (*Merge…*, *Approve and ship…*, *Move to
  backlog…*) are disabled, and the card says *A confirmation for ORB-398 is still open — finish or
  cancel it first.* with **Go to it**, which focuses the field;
- **Reply**, **Approve**, **Correct** and **Continue** stay available: they don't use the
  confirmation terminal (decided by the user, 2026-12-13);
- cards of another project are not concerned.

The strip replaces the card's footer: title, command, cohorte's question, empty field, **Cancel**,
*Idle for 5 minutes and it is cancelled — nothing runs until you type.*

### A drive that cannot be paused (74d)

After **Stop all** with cohorte 4.2. No ticket starts any more; what runs goes on.

- Pill *Paused · 2 drives go on · 2 d 4 h*, still cyan since something runs. **Resume**; **Stop all**
  disabled. Conductor: *Paused: no ticket starts. 2 drives can't be paused*.
- Autopilot: *Can't be paused: cohorte 4.2 has no pause. It goes on until it needs you.*
- Lead, on any version: *Can't be paused: the lead is framing. It stops at its plan, for your
  approval.*
- With cohorte 4.3 or later the card shows the existing *Pause requested — the autopilot stops at CP2
  when this stage ends*.

## Narrow widths

Container widths of the fleet's content (`fleet-body`), as in 60c.

| | Under 520px (74e) | Under 400px (74f) |
|---|---|---|
| Strip | Wraps on two lines, nothing is dropped | Same |
| Timeline | Label column 104px; the sentence at the right goes | Only the first day and *now* on the axis |
| Cards | One column | Same |
| Needs-you head | What it wants goes **under** the name (60c does it under 400px: these words are longer) | The clock drops *waiting*: `9h` |
| CP1 | **Read the plan** and **Open the spec** on their own line | Same |
| Note | Full width, its rule wraps | Same |
| Confirmation strip | Command under the title, field and **Cancel** on one line | **Cancel** under the field |
| Answers | One line, the strongest at the right | Same; they wrap rather than shrink |

A name may end in an ellipsis. A clock, a figure or a button never does. Below 840px of window the
strip keeps the counts and **Limits** only (60c).

## Corrections made to 72–74

Accepted by the user on 2026-12-13, in both themes:

1. **72** — the *Orchestrator* segment; checkboxes aligned; cohorte's version and project on the
   cohorte option; what you still approve.
2. **73** — full ticket keys in the command.

Left to the designer by the user, and made:

3. **73b** — empty field instead of a typed `yes`; cohorte's real question instead of two invented
   ones; **Stop here**; `3 of 5`; words instead of ticks and an arrow.
4. **74** — no button on the roster's cohorte row, which now leads with the key; **Limits**, the × of
   the queued card and *confirm by typing yes*; *checks green* removed; no cost bar without a limit.

Proposed for 73 and **not retained**. What to build:

- *1 starts now, 4 wait for a merge.* stays: the user kept it. Open point for FRAN-111: nothing
  starts before the CP0 `yes`, so the sentence is true only once 73b is done.
- The composer chip reads `plan` in 73, 74 and 74d. Build what the app does: the real mode, `auto` since
  2026-12-13 (`specs/orchestrator.md`), for an epic too (decided by the user, 2026-12-14).
- 73 shows the roster from before the live roster. Build the live roster, as in 74.

## Not drawn

- *3 behind main*, the rejected ticket, the incompatible version of cohorte, the feature driven
  elsewhere, the lead stopped on a permission: same cards, texts above.
- The **Limits** popover with a cost limit: the stepper of 60 with dollars.
- Plans past 8 tickets: 60d as is, *N merged* instead of *N done*.
- Under 400px, the CP2 options and the terminal block: full width, same order.

## Constraints for the build

- The new texts of this brief are the ones to build. Those that exist in the code
  (`cardHeading`, `noteRule`, `TerminalAnswer`, `ConfirmStrip`, *Held: …*, *Won't start on its own: …*)
  are reused, not copied.
- The compact `WaitingCard` draws every action of `cardActions` today. In the fleet it must leave out
  *Reject…*, *Reframe…* and *Abandon…*; the cohorte view and the session panel keep them.
- Copy in English. Font weight 600 at most. Everything is reachable by keyboard: `⌘⏎` is the modal's
  primary action, Escape closes an open strip before anything else.
- Ids of the cohorte ticket appear only in a command, in cohorte's own words, or as the expected id on the
  order card (73). Elsewhere the Jira key names the ticket.
