---
id: cohorte-abandon
feature_id: cohorte-abandon
title: Cohorte — abandon a task from the Cohorte view, at any pre-merge phase
status: in-review
branch: feat/quit-cohorte-task
created: 2026-12-11
depends_on: [cohorte-native-v4, cohorte-drive-control]
reviewed_base:
reviewed_digest:
---

# Cohorte — abandon a task from the Cohorte view

> **Amended 2026-12-14 by [`cohorte-1x`](cohorte-1x.md)**: Francois follows `@plica/cohorte` 1.x. Where this
> spec names cohorte 4.x, CP4, `accept`, the `acceptance` stage or a `/cohorte-*` command that was renamed,
> `cohorte-1x` wins.

## 1. Summary

`cohorte-native-v4` offered **Abandon…** only on the CP1/CP2/CP3 cards. A feature that was framing,
building, failed or had a PR open could not be dropped from Francois. cohorte 4.2.0's
`checkpoint <t> abandon` needs no open checkpoint: it stops the feature's run (in its own process),
marks it `abandoned` and moves the ticket back to `backlog`, in any phase. This patch offers it from
the feature view and from the tickets list (the selected ticket's summary panel since cohorte-tickets-panel).

## 2. Goals & non-goals

- **Goals**: abandon a feature from the feature view and the tickets list in any pre-merge phase,
  confirmed like every other abandon (the user types Cohorte's `yes` in the confirmation strip).
- **Non-goals**: killing a drive process. Cohorte refuses an abandon while another live process holds the
  feature's lease. Francois offers Cohorte's own way out instead: **Take over…** (lands at CP2), then abandon.

## 4. Functional requirements

- **FR-1 [contract/core]** New `CohortePersonDecision` `{kind: 'abandon', ticket}`. It runs
  `checkpoint <ticket> abandon --project <root>` in the confirmation PTY, the same argv as `cpN-abandon`.
  The ticket id is validated by `check_ticket`.
- **FR-2 [frontend]** `abandonOffer(state, {cardShown})` (`src/features/cohorte/abandon.ts`) returns:
  - `null` when the phase is not in the allow-list (provisioning, framing, freezing, cp1, autopilot,
    building, checkpoint, cp2, cp3, pr, failed). Shipping, merging, closing, done, abandoned and any
    unknown phase → nothing.
  - `null` when a waiting card on screen already carries the move (CP1/CP2/CP3 Abandon…, driven-elsewhere
    Take over…).
  - `take-over` while a drive is running or the feature is driven elsewhere.
  - `abandon` otherwise.
- **FR-3 [frontend]** The feature view's aside shows the offer under the drive controls, with one line
  saying what it does. It mounts the confirmation strip itself only when no waiting card is on screen
  (one strip per root). In the tickets list the button sits in the selected ticket's summary panel, between
  Take and Open, when the ticket has a feature; the panel mounts the strip (amended 2026-12-11 with
  cohorte-tickets-panel, which took the actions off the rows).
