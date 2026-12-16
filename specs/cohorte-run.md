---
id: cohorte-run
feature_id: cohorte-run
title: Cohorte 1.x — a dead driver, epics, and `cohorte run`
status: in-review
branch: feat/cohorte-run
created: 2026-12-14
depends_on: [cohorte-1x, cohorte-native-v4, cohorte-watch-stream, cohorte-tickets-panel, cohorte-waiting-card, jira-cohorte-bridge]
reviewed_base:
reviewed_digest:
design_files: []
---

# Cohorte 1.x — a dead driver, epics, and `cohorte run`

## 1. Summary

What Cohorte 1.0 added, shown and driven from Francois: a feature whose driver died says so and can be recovered;
a ticket belongs to an epic and depends on others; `cohorte run <epic>` drives an epic's tickets in order.

**Cohorte is the orchestrator of a project that uses it** (decided 2026-12-14). It owns the order, the parallelism
and the resume. Francois starts a run, shows it, relays its controls, and never starts one of its tickets itself.
Francois's own orchestrator (`orchestrator`) is unchanged, for projects without Cohorte. FRAN-103, which planned to
chain an epic's Cohorte tickets from that orchestrator, has to be reframed and is not touched here.

## 2. Goals & non-goals

- **Goals**: §1.
- **Non-goals**: restarting a run automatically; choosing the order or the rule that lets a dependent start (both
  Cohorte's, shown as it gives them); starting a run from a hand-picked list of tickets; a run over several projects.

## 3. User stories / flows

1. **The driver dies.** The card says *The driver stopped*, with Cohorte's reason. *Recover* gives the feature back to
   Cohorte; the next card is whatever Cohorte then asks.
2. **Run an epic.** Open the epic, choose how many tickets at once, *Run this epic*. Each row opens its ticket, where
   its checkpoints are answered. From 1.2.0 the run stays alive until every ticket has ended. When Cohorte has left and a ticket could start, the box says *N tickets can start*
   and offers *Continue the run*.
3. **Merge.** The PR is open: the card offers *Merge…* (typed `yes`), or *I merged it on GitHub*.

## 4. Functional requirements

- **FR-1** `rest.waiting: "lost"` is the waiting code `lost`, before any checkpoint or question of the document. It
  waits on you everywhere (card, roster, tickets, notification). *Recover* relays `autopilot <id>`. What follows is
  read from Cohorte, never assumed: CP2, the lead, or `failed`.
- **FR-2** A `failed` feature offers *Retry* (`autopilot`) and *Take it again* (`take`).
- **FR-3** Phase `pr` with a pull request is `person` / `merge`. `rest` calls it 0, but only the developer merges.
  Only a live run of 1.2.0 or later watches the PR. *I merged it on GitHub* relays `autopilot <id>`: Cohorte reads the PR and closes.
- **FR-4** A ticket carries `type: epic`, `parent`, `dependsOn` and `key`. An epic is run, never taken.
- **FR-5** A ticket's `key`, when it is a Jira key, links it to its issue alone (`jira-cohorte-bridge` FR-5). Where
  `provider` is `jira`, Cohorte is the one writer of Jira: Francois mirrors nothing there. *Through cohorte* passes
  `--key` (cohorte ≥ 1.1.0; before, it is refused and says to update), after checking
  that the key is of the project, and of the site when one is set, that Cohorte writes to: the list document's `jira`
  (cohorte ≥ 1.2.0), else `.claude/profile.json`. Cohorte checks neither. Creating a ticket without a key there runs a Claude session: it gets 330 s, outside the root's spawn lock.
- **FR-6** `run <epic|ids…> --parallel N` (1 to 8, default 2) is started with `--detach` from 1.2.0:
  Cohorte keeps its own orchestrator until every ticket has ended, starts what becomes ready and closes a ticket whose
  PR was merged on GitHub (it looks every 60 s). Before 1.2.0, or with an unknown version, the core leaves the verb
  in its own process group, its output in a temporary file, so that it outlives the window. The action resolves once it has started or
  refused, with Cohorte's message. Exit 2 is a run that rests on the developer.
- **FR-7** `run <key> --pause|--cancel|--resume` is relayed, and answers with the run and the tickets it reached.
- **FR-8** A ticket that a live run has still to start (`waiting`, `ready`) cannot be taken from Francois (no button,
  and the core refuses). Once that orchestrator is gone, it can.
- **FR-9** Runs are named by `cohorte watch` (`hello.runs[]`, `run`) and read by `run <key> --status`: at each change,
  at most every 2 s, and every 30 s while not done. A run already done when the project opens costs no spawn.
  Without the stream, the latest run is read at the list's pace.
- **FR-10** A `ready` ticket with no live orchestrator is said and offers *Continue the run*. So is a run that was
  paused or cancelled and whose orchestrator is gone. Francois never restarts a run by itself.
- **FR-11** `run.paused` is optional: 1.0.x does not send it. There, `--pause` does not hold the queue of a live run,
  and the button's hint says so. Where it is sent, a live run can be paused or cancelled even while no stage runs;
  cancelling ends its orchestrator, and *Continue the run* starts it again.
- **FR-12** A dependent ticket is next in line, not blocked: its row says *starts after …*. When it starts is Cohorte's
  rule (from 1.2.0, once its dependency is merged).

## 5. API contract

`contract/cohorte-native-v4.ts`, edited in place: `CohorteTicketRun`, `CohorteTicketRunRow`, `CohorteTicketRunWait`;
`CohorteTicket.dependsOn`, `.key` and type `epic`; waiting code `lost`; actions `run` and `run-control`; `key` on `ticket-create`;
`CohorteActData.run` and `.applied`; `CohorteTicketsData.runs` and `.provider`; `provider` on `snapshot`; the event
`runs.changed`. No new command.

## 6. Data & state

Per root, in memory: the runs (the 20 newest) and the provider. Cohorte keeps the run's file.

## 7. Edge cases & errors

| Case | Behaviour |
| --- | --- |
| A dependency loop, an unknown ticket, a run already driven | `COHORTE_CLI_FAILED` with Cohorte's message |
| Francois closes during a run | the run goes on; the stream names it again at the next start |
| Cohorte no longer knows a run | its last state stays shown, and it is not read again |
| A driver killed while the lead frames (1.0.x) | Cohorte says `lead`, so Francois shows *The lead asks* |

## 8. Design brief

Existing components and tokens only. A Run box in the epic's summary; one line per unfinished run above the ticket
list. No Figma frame exists for these: they need a design review.

## 9. Acceptance criteria

- [x] A killed driver reads `lost`, and recovering it reopens the feature (fixtures of the real CLI).
- [x] An epic of two tickets, one depending on the other, is started by the core against the real 1.0.1 CLI with a
      fake `claude`, rests at CP1 and is read back (`live_run_of_an_epic`, local only).
- [x] Against the real 1.2.0 CLI, the same epic is started with `--detach`, is still alive at CP1, refuses a second
      start, and ends when cancelled (`live_run_of_an_epic`).
- [x] A loop or an unknown ticket gives Cohorte's message.
- [ ] A run up to its merged PRs, on a real project. Not run: shipping and merging are a person's decisions.
- [ ] The screens, seen in the app.

## Remediation
