---
id: cohorte-1x
feature_id: cohorte-1x
title: Cohorte 1.x — follow the new package
status: in-review
branch: feat/cohorte-1x
created: 2026-12-14
depends_on: [cohorte-native-v4, cohorte-drive-control, cohorte-waiting-card, cohorte-readable, jira-cohorte-bridge, jira-multi-account]
reviewed_base:
reviewed_digest:
design_files: []
---

# Cohorte 1.x — follow the new package

## 1. Summary

Cohorte restarted as `@plica/cohorte` 1.0 (2026-12-13). The command is still `cohorte` and its JSON documents are
still major 1, but verbs, a checkpoint and a stage are gone, and 1.0 is a smaller number than the 4.3 it replaces: a
Francois that was not updated calls it `cli-incompatible`. This spec moves the integration to 1.x and removes what no
longer exists. It amends `cohorte-native-v4`, `cohorte-drive-control` and `jira-cohorte-bridge`.

Sources: the package's `schemas/`, `docs/reference/{json,commands,tickets}.md` of `plica-app/cohorte`, and what the
real 1.0.1 CLI printed (§5). Where they disagree, the schemas win.

## 2. Goals & non-goals

- **Goals**: accept 1.x; say how to install it; drop CP4 and the acceptance stage everywhere, the Jira bridge
  included; rename the skills the actions menu starts; test against documents the real CLI printed.
- **Non-goals**: 4.x compatibility; a migration of a 4.x project (Cohorte has none: `/cohorte-setup` again); a
  dead driver, epics and `cohorte run` (the next change, on top of this one).

## 3. User stories / flows

1. **Upgrade.** Settings · Cohorte says `cli-incompatible` for a 4.x CLI and gives the command to run. After it, the
   project is detected again.
2. **Merge.** Once the PR is merged through Cohorte, the feature closes by itself and reads `done`. Nobody accepts it.
3. **A Jira ticket.** It goes to the status mapped to `done` when its feature is merged. A status that was mapped to
   the acceptance stage is no longer written.

## 4. Functional requirements

- **FR-1** The supported range is `>=1.0.0 <2.0.0` (core and contract). It is a range, never a minimum: 4.2 and 4.3
  are `cli-incompatible`. Capabilities are read from a document's `schema`, not from the version.
- **FR-2** Every install hint is `npm i -g @plica/cohorte && cohorte install`.
- **FR-3** No `accept` decision, no `cp4`, no `acceptance` ticket status. The core refuses an `accept` decision as
  it refuses any unknown one.
- **FR-4** The phases are `provisioning framing cp1 freezing autopilot cp2 cp3 shipping pr merging closing done
  abandoned failed`. An unknown one is shown as it is.
- **FR-5** A checkpoint is terminal-only when `answerAt` is `"terminal"`. The wording of its reason decides nothing.
- **FR-6** `feature.pr` is `{number, url, state}`: Francois keeps its `url`.
- **FR-7** The actions menu offers `/cohorte-ticket`, `/cohorte-plan <ticket>`, `/cohorte-spec` and `/cohorte-check`.
  A project that is not set up is offered `/cohorte-setup`. `/cohorte-loop` is gone: the autopilot has its button.
- **FR-8** The CLI refuses a `feature` or a `bug` on its way to CP0 without a need and a criterion. *New ticket* and
  *Through cohorte* say what is missing before they send anything. Francois never writes a criterion itself.
- **FR-9** A Jira *Task* is filed as `tech`, as Cohorte maps it; *Bug* as `bug`, the rest as `feature`.
- **FR-10** The bridge has six stage groups: intake, backlog, working, review, done, rejected. The CP4 watch, its
  switch, `jira_cp4_proposals` and the `cp4.proposal` event are removed.
- **FR-11** What an earlier version saved stays readable. In `jira.json` the `acceptance` row and `cp4FromJira` are
  ignored and every other row is kept, in the per-account tables and in the older single one. In `jira-bridge.json`
  a ticket last seen in `acceptance` reads as `review`, so that its move to `done` is still written once.
- **FR-12** A project whose `tickets.provider` is `jira` cannot be filed into from Jira: Cohorte pushes every ticket
  it creates and cannot be told that this one exists, so Jira would get it twice. The error says to run
  `cohorte ticket pull`. To be lifted when a released CLI takes the key of an existing issue.

## 5. API contract

`contract/cohorte-native-v4.ts`, `contract/jira-cohorte-bridge.ts`, `contract/jira-tickets.ts` (edited in place).
No new channel. Removed: `CohortePersonDecision` `accept`, `CohorteCheckpointKind` `cp4`, `CohorteTicketStatus` and
`StageGroup` `acceptance`, `JiraCohorteSettings.cp4FromJira`, `Cp4Proposal`, `Cp4OtherMove`, `Cp4State`,
`francois:jira:cp4Proposals`, the `cp4.proposal` event.

Fixtures: `src-tauri/src/cohorte/fixtures/v1.0.1/`, recorded by `scripts/cohorte-live/capture.mjs` from the published
package, with Cohorte's own stand-ins for `claude` and `gh`, under a throw-away home. A ticket already in the backlog
is written through Cohorte's engine, since CP0 is a person's. The script never types a `yes`: the documents it cannot
record (an abandoned feature, a parked question, real run records) are built by hand and named `*.synthetic.json`.

## 6. Data & state

Nothing new is persisted. `RootDocs.provider` keeps the list document's `provider`, in memory.

## 7. Edge cases & errors

| Case | Behaviour |
| --- | --- |
| The old `cohorte` package is installed | `cli-incompatible`, with the version found and the range |
| A settings table saved with an `acceptance` row | read without it; the next save writes six rows |
| An older Francois reads a newer file | a missing group is its default row: not mirrored |
| `ticket create` is refused | `COHORTE_CLI_FAILED` with the message of `cohorte.error/1` |

## 8. Design brief

No new screen. The phase bar has one segment per phase of FR-4. The Ticket tab ends on a *Merged* row where CP4 was.

## 9. Acceptance criteria

- [x] 1.0.1 is detected; 2.0.0 and 4.3.0 are incompatible (unit and live tests).
- [x] Settings and memory saved by the previous version load, minus acceptance (unit tests).
- [x] Create, CP0, take, CP1, a parked question, pause, resume, cancel and "driven elsewhere" run against the real
      1.0.1 CLI with a fake `claude` (`live_tests.rs`, local only).
- [ ] CP3 ship, merge and take-over on a real project. Not run: they are a person's decisions.

## Remediation
