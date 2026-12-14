---
id: cohorte-lisible-front
feature_id: cohorte-lisible-front
title: Cohorte lisible — session panel (CL-6), stages and decisions (CL-7 front), Open log / Open the spec (CL-8 front)
status: in-review
branch: feat/fran-75-wave-2
created: 2026-12-12
depends_on: [cohorte-waiting-card, cohorte-readable, cohorte-tickets-panel, cohorte-lisible-core, cohorte-native-v4, cohorte-drive-control, cohorte-abandon, jira-cohorte-bridge]
reviewed_base:
reviewed_digest:
design_files:
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-44610   # C1 · linked panel (pending validation)
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-45062   # C2 · step rows, terminal-only panel
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-45514   # C3 · unlinked panel
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=427-45526   # C4 · CP1, What the lead decided
---

# Cohorte lisible — second wave (FRAN-81 · FRAN-82 · FRAN-83)

> **Amended 2026-12-14 by [`cohorte-1x`](cohorte-1x.md)**: Francois follows `@plica/cohorte` 1.x. Where this
> spec names cohorte 4.x, CP4, `accept`, the `acceptance` stage or a `/cohorte-*` command that was renamed,
> `cohorte-1x` wins.

Epic FRAN-75. Frontend only: the contract and the core are those of `cohorte-lisible-core`.

## 1. Summary

The session panel's Cohorte tab takes the first wave's cards in compact form and never stacks two
of them (CL-6). The agent output's step rows read `stages[]` — state, duration — and the CP1 card
lists what the lead decided (CL-7). The drive's full log and the spec open in the IDE (CL-8).

## 2. Goals & non-goals

- **Goals**: one open card at most in the panel; every rule of the full card kept in the compact one;
  stages and decisions drawn once each; a file that cannot open says why.
- **Non-goals**: no contract or core change; no read-only viewer in the CODE tab (cohorte-lisible-core §2).

## 3. Flows

1. *Linked session*: `COHORTE · <id> · $1.84`, title, phase bar, the compact card, the drive's last three
   lines, then **Open feature** and **Tickets** in the footer.
2. *Unlinked session*: one row per wait. Click (or Enter / Space) opens its card under the row; a
   second click closes it; opening another closes the first.
3. *CP1*: the card lists question → answer with the source as a tag; **Open the spec** opens the file.
4. *Feature view*: **Open log** beside Readable | Raw.

## 4. Functional requirements

### CL-6 — the session panel

- **FR-1** Header row `Cohorte` with, linked: the ticket id as a tag and the cost; unlinked: `N waiting`
  (violet), N being `CohorteBadge`'s figure. `CohorteBadge` is unchanged.
- **FR-2** Linked: title, the feature view's ten-segment bar (`PhaseSegments`, shared), then the card
  when something waits on you, is driven elsewhere, or a CP4 is held from Jira (`useHeldCp4`).
  With no card: `<Phase> · step N of 10` and one sentence saying what is going on (`headline`).
- **FR-3** The compact card is `WaitingCard` with `compact` — the same component, so the required note,
  the `yes` strip, the terminal-only block, Jira's CP4, Abandon… and Take over… are the full card's.
  Compact changes only its head: the age without the word `waiting`, no ticket tag (the header or the row
  already names it), and the context clamped to 3 lines with **Show the whole question** (`message`
  for a kind that asks nothing). The toggle shows only when the text is really cut (`isClipped`).
- **FR-4** `DriveControls` stays under the card.
- **FR-5** **Agent output**: `DriveOutput compact`, replacing the `<pre>`. The header line becomes the
  section's caption (`lead · 17:02`) and is not repeated among the three lines.
- **FR-6** Unlinked: **Waiting on you · this project**, one row per wait — state icon, id, what is asked
  (`waitAsk`), how long (`waitSince`). Waits on you first, then the features driven elsewhere (kept as today).
  What is asked is the card's own heading; a terminal-only CP2 reads `Checkpoint 2 · at a terminal`; a CP4 held from Jira
  reads its roster line. The reason's title is the row's tooltip.
- **FR-7** How long: since the checkpoint opened, else since the feature's last update (the rule of the
  feature view's pill — a lead's question has no checkpoint); nothing for a feature driven elsewhere.
- **FR-8** One card open at a time (`toggleOpen`). Closing a card while its `yes` strip is open
  unmounts the strip, which cancels the confirmation (ConfirmStrip's existing rule); the reply draft is kept.

### CL-7 — stages and decisions

- **FR-9** `withStages(lines, rows)` is a separate pass after `parseDriveTail`, whose "no line lost" rule
  stands. Cohorte prints two lines per stage — `▶ build · sonnet`, then `✓ build · done ($0.50)` or
  `✗ fix · stopped · …` — which become one row where the stage started (or where it ended, when the
  start scrolled out — this amends cohorte-readable FR-2 for matched stages; the end line's cost stays in the tooltip
  and in Runs): state icon, name, model, then the duration (done, live), `stopped`, or `failed · 3m 05s` + its note.
- **FR-10** Lines match stages by name and order (longest common subsequence, the latest stage winning a
  tie), among the stages this drive started (`startedAt` ≥ the drive's, 5s slack). An unmatched line
  renders exactly as in the first wave; so does everything when `stages` is absent or empty.
- **FR-11** `stageRows` reads a `stopped` / `cancelled` stage as stopped — it read as Done.
- **FR-12** `leadDecisions(feature)`: the decisions taken while the ticket was framed — not a checkpoint
  answer (`cp0`–`cp4`) and not one of a later run (a stage named in `stages[]`, other than the lead's).
  Cohorte writes an empty `stage` for the lead (read in the 4.2.0 CLI source, `ui/dist-server/server/flow.js`
  `decide` / `onAnswered`; no captured document holds one).
- **FR-13** The CP1 card shows **What the lead decided · N**: question → answer, source as a tag, its
  quote / rationale as tooltip. The tag (`sourceTag`): `spec §5` from `kind` + `ref`; `you, 17:05` when a person
  took it (`by` `human`, `remote` or `ui` — a relayed answer is still theirs); else who decided. Kind `none` is no source. More than that scrolls inside the block.
- **FR-14** Compact: `3 decisions taken by the lead` and **Read them** (opens the feature) instead of the list.
- **FR-15** Each thing once: decisions listed on the CP1 card leave the **Decisions** block; **Runs** folds to
  its heading (`Runs · 3`, click to open) while the readable output already draws a stage — it keeps the costs
  and the runs that scrolled out.

### CL-8 — open the log and the spec

- **FR-16** `cohorteOpen` (`src/lib/api.ts`) → `cohorte_open({ root, ticket, target })`.
- **FR-17** **Open log** in the Agent output header iff `drive.log` is not empty; **Open the spec** on the CP1 card
  (full and compact) iff `feature.spec` is set.
- **FR-18** A refusal (`INVALID_INPUT`, `EDITOR_NOT_FOUND`, …) or an unreachable core shows as an inline
  alert next to the button; the next click clears it.

## 5. API contract

None new. `contract/cohorte-native-v4.ts` as is.

## 6. Data & state

The open row, the unclamped text and the unfolded Runs are component state. Nothing is persisted.

## 7. Edge cases

- The open wait is answered and leaves the list → its row goes, nothing else opens.
- Two runs of the same name (`fix`, `fix`) with one still in the 20 lines → the latest one.
- A tail older than the document, or a stage not recorded yet → that line stays plain.

## 8. Design brief

C1–C4 (pending validation). Deviations: C4's left column is a short header (`Channel`) the contract does
not carry — the question is shown; C3's explanatory sentence under the rows is a note, not copy; DriveControls is not drawn;
the linked compact card of a lead's question shows no
age (CL-1 FR-6 dates a card by its checkpoint only) where C1 draws `6m`; the compact card keeps the note rule and the `yes` hint the mock leaves out.

## 9. Acceptance criteria

- [x] Two waits never make two full cards in the panel (FR-6, FR-8).
- [x] The compact card keeps the note rule and the `yes` strip (FR-3).
- [x] `CohorteBadge` unchanged.
- [x] Without `stages` / `decisions` / `spec` the markup is the first wave's (`wave1-render.test.ts`, recorded before this work).
- [x] A failed open is shown (FR-18).
- [x] Panel (linked, unlinked, open card, `yes` strip) and CP1 card rendered in both themes, on the demo fixtures.
- [ ] `cohorte_open` from the buttons against a real IDE, and the panel on a real Cohorte project (manual).

## Remediation

(Empty.)
