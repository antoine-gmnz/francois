---
id: cohorte-readable
feature_id: cohorte-readable
title: Cohorte lisible — readable agent output (CL-3) and a three-compartment feature view (CL-4)
status: in-review
branch: feat/fran-75-feature-view
created: 2026-12-11
depends_on: [cohorte-native-v4, cohorte-drive-control, cohorte-abandon, jira-cohorte-bridge]
reviewed_base:
reviewed_digest:
design_files:
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-44610   # C1 (pending validation)
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-45062   # C2 (pending validation)
---

# Cohorte lisible — CL-3 + CL-4

> **Amended 2026-12-14 by [`cohorte-1x`](cohorte-1x.md)**: Francois follows `@plica/cohorte` 1.x. Where this
> spec names cohorte 4.x, CP4, `accept`, the `acceptance` stage or a `/cohorte-*` command that was renamed,
> `cohorte-1x` wins.

Jira epic FRAN-75 « Cohorte lisible ». This spec covers **CL-3 (FRAN-78)** and **CL-4 (FRAN-79)** only.
CL-1/CL-2 (waiting cards, `WaitingCard.tsx`), CL-5 (`TicketsView.tsx`), CL-6 (session panel) and
CL-7/CL-8 (contract / core) are other tickets.

## 1. Summary

The feature view (`cohorte:<root>/<ticket>` tab) shows the drive's last 20 log lines as a raw `<pre>`,
and its facts as a `dl` in a side column. CL-3 reads those lines by prefix into typed rows with a
`Readable | Raw` switch. CL-4 lays the view out in compartments: the waiting card and the agent output
on the left; the ticket card and the Run box on a 300px right column.

## 2. Goals & non-goals

- **Goals**: lines a person can read at a glance with no line lost; the ticket's need and criteria
  visible beside the run; a ticket that has not been taken yet opens on its card, not on an empty pane.
- **Non-goals**: no contract change (the tail stays `CohorteDrive.tail: string[]`); no redesign of the
  waiting card; no "Open log" action (the mock shows one; `cohorte_open` of cohorte-lisible-core
  can open it, and the button is CL-8's front story);
  the session panel's compact use is CL-6.

## 3. Flows

1. Open a feature: the phase bar, one line `<Phase> · step N of 10 · <what is happening>` with the
   branch at the right; hovering a segment names its phase.
2. Left: the waiting card (or the "Now" block when nothing waits), then **Agent output · last 20 lines**
   with `Readable | Raw`. The choice holds across features and restarts.
3. Right: the ticket card, then the Run box, then Pause / Cancel when the drive takes them.
4. Narrower than 1080px: the right column drops under the left one.

## 4. Functional requirements

### CL-3 — readable agent output

- **FR-1** `parseDriveTail(tail)` (pure, `src/features/cohorte/drive-lines.ts`) drops blank lines and types
  every other one, classifying on the trimmed text, in this order:
  1. `# cohorte <verb> <args> — <iso>` → `header { verb, args, at }`; `--project <v>`, `--project=<v>`
     and `--no-interactive` are dropped from `args`; `at` is null when the ` — <iso>` suffix is missing.
  2. `error: …` → `error { text }`.
  3. `▶ <step> · <model>` → `step { name, model | null }`.
  4. `<who>: <text>` with `who` matching `^[a-z][\w-]*$` → `speaker { who, text, decision }`, where
     `decision` is FR-1.5 applied to `text` (the decider's lines are both).
  5. `<question> → <answer> (<source>)` → `decision { question, answer, source | null }`; the source is
     the last trailing parenthesis, and `(Recommended)` is part of the answer, never a source.
  6. Anything else → `plain { text }`, shown as-is.
  Every row keeps its exact `raw` line.
- **FR-2** No line lost: `parseDriveTail(t).map(l => l.raw)` equals `t` without its blank lines.
- **FR-3** Rendering: header = terminal icon, verb bold, args grey, local time right (`clock()`); step =
  name + model tag; speaker = name in a 64px column coloured by a stable `hue/*` per name, then the text
  (or the decision); decision = question grey, answer bold, source as a tag; error = red on `tint/danger`.
  If the header has scrolled out of the 20 lines, the list simply starts with the next line.
- **FR-4** `Readable | Raw` in the block header; Raw renders the exact tail in the existing
  `.cohorte-tail` `<pre>`. The choice is app-wide, persisted in `localStorage`
  (`francois.cohorte.tailMode`), default Readable.
- **FR-5** `DriveOutput` takes `compact` for the session panel (CL-6): the last three readable lines,
  no switch.

### CL-4 — three compartments

- **FR-6** Two columns: left = waiting card (unchanged component) or the "Now" block, then the agent
  output; right (300px) = ticket card, then Run box, then drive controls, then
  the Abandon… / Take over… offer (cohorte-abandon FR-3). The plan, runs, decisions and
  the run transcript stay below the agent output in the left column (not in the mock; not removed).
- **FR-7** Ticket card: tags type / priority / size (size `?` hidden); **Need** (`ticket.need`, clamped to
  3 lines); **Acceptance criteria · N** (`ticket.criteria`, numbered, first 3, then
  `Show the whole ticket · N more` which expands the rest); footer Requester (hidden when empty) and
  Updated. A ticket without need or criteria shows no empty section, only its tags and footer.
- **FR-8** Run box: Branch, Worktree, PR (link via `githubOpenUrl`, `—` when none), Rounds, Cost. The
  `Details` `dl` is removed; pid / start time stay as the agent output's foot.
- **FR-9** Phase bar: 10 segments (`PHASES`), each titled with its phase name; an open checkpoint sits at its own phase (cp0 framing, cp1 freezing, cp2/cp3 checkpoint, cp4 closing); a failed / abandoned feature marks where it stopped; under it one line
  `<Phase> · step N of 10 · <what>` and the branch on the right. `failed` / `abandoned` / an unknown phase
  show no `step N of 10`.
- **FR-10** Pause / Cancel only when `showsControls` (unchanged `DriveControls`).
- **FR-11** A ticket with no feature yet opens on its header (title, id) and its ticket card instead of
  an empty pane; a missing ticket keeps "Ticket no longer exists."
- **FR-12** Under 1080px viewport width the right column stacks under the left.

## 5. API contract

None. Uses `contract/cohorte-native-v4.ts` as is (`CohorteDrive.tail`, `CohorteTicket`, `CohorteFeature`).

## 6. Data & state

Frontend only. `useTailModeStore` (zustand, in `drive-lines.ts`) holds the Readable | Raw choice and
writes `localStorage['francois.cohorte.tailMode']`. The "show the whole ticket" expansion is local state.

## 7. Edge cases

- Header missing from the 20 lines → list starts directly (FR-3).
- Unknown line shapes (URLs, Windows paths, `Note: …`, `#…`) → plain.
- `localStorage` unavailable → Readable, choice held in memory.
- Unknown future phase → bar all todo, line without step count.

## 8. Design brief

Figma C1 `421:44610`, C2 `421:45062` (pending validation). Deviations: the step row's state icon and
duration (C2) are not in the tail text and are not drawn; "Open log" is not built.

## 9. Acceptance criteria

- [x] Parser is pure and tested on the v4.2.0 / v4.3.0 fixture tails and on unknown lines (FR-1).
- [x] Raw = exact tail; Readable = same lines minus blanks (FR-2, FR-4).
- [x] Compact form available for the session panel (FR-5).
- [ ] No empty ticket section (FR-7); untaken ticket shows its card (FR-11) — logic tested, not yet seen rendered.
- [ ] Right column under the left below 1080px (FR-12) — CSS only, not visually verified.
- [ ] Phase line + hover names (FR-9) — logic tested, not visually verified; controls only when `showsControls` (FR-10, unchanged `DriveControls`).

## Remediation
