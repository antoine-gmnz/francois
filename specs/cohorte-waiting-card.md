---
id: cohorte-waiting-card
feature_id: cohorte-waiting-card
title: Cohorte lisible — the waiting card (CL-1 FRAN-76, CL-2 FRAN-77)
status: frozen
branch: feat/fran-75-waiting-card
created: 2026-12-11
depends_on: [cohorte-native-v4, cohorte-drive-control, jira-cohorte-bridge]
design_files:
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-44610   # C1 · the lead asks
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-45062   # C2 · CP2 question
  - https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=427-45526   # C4 · CP1 plan
---

# Cohorte lisible — the waiting card

> **Amended 2026-12-14 by [`cohorte-1x`](cohorte-1x.md)**: Francois follows `@plica/cohorte` 1.x. Where this
> spec names cohorte 4.x, CP4, `accept`, the `acceptance` stage or a `/cohorte-*` command that was renamed,
> `cohorte-1x` wins.

Epic FRAN-75. Frontend only: no contract change, no core change. Mock-ups are **pending validation**.

## 1. Summary

The cohorte waiting card (`WaitingCard`, cohorte-native-v4 FR-31) reads as a log line: an
uppercase `WAITING ON YOU · CP1` label, then Cohorte's reason verbatim, then a textarea and a row
of buttons. CL-1 gives it a title, a context and one strong action; CL-2 shows a CP2 question's
options as choices instead of raw text.

## 2. Goals & non-goals

- **Goals**: a plain-language heading with a state icon and the phase; the reason split into a
  16px title + grey context; the answer zone owning its actions; the reply buttons in the violet
  `attention` kind; an age (`waiting 6m`); the `yes` hint next to the `…` button it explains;
  CP2 options as radio / checkbox rows whose pick leads the note.
- **Non-goals**: FeatureView / its "what the lead decided" table (CL-3/CL-4), TicketsView (CL-5),
  the compact card (CL-6 — reuses the exports of FR-12), contract / core (CL-7/CL-8). No rule of
  FR-31/FR-32 changes.

## 3. Flows

- *Lead asks* (C1): `? The lead asks · framing` … the question as title, the rest as context, the
  reply box with `Required — the lead reads it as-is` on the left and **Reply** (violet) on the right.
- *CP1* (C4): `◇ Checkpoint 1 · the plan · freezing … waiting 12m`, title `The plan is ready`.
- *CP2 question* (C2): `? Checkpoint 2 · a question`, `[Auth]` tag + the question as title, one row
  per option; picking `OIDC` and typing `go` sends `continue --note "OIDC — go"`.
- Keyboard: unchanged — Enter on the focused card runs the primary action, Escape blurs it; option
  rows are buttons (Tab / Space / Enter).

## 4. Functional requirements

### CL-1 (FRAN-76)

- **FR-1** `cardHeading(kind)` → `{ label, icon }`: lead `The lead asks`; cp0 `Checkpoint 0 · the
  ticket`; cp1 `Checkpoint 1 · the plan`; cp2 `Checkpoint 2 · a question`; cp3 `Checkpoint 3 · the
  review`; cp4 `Checkpoint 4 · acceptance`; merge `Ready to merge`; elsewhere `Driven elsewhere`;
  failed `Failed`; other / none `Waiting on you`. Icon (`StateIcon` kind): `question` for lead / cp2,
  `approval` for cp0 / cp1 / cp3 / cp4 / merge / other, `failed` for failed, `idle` for
  elsewhere / none. The label is followed by the feature's `phase` in grey (`phaseNote`), except
  when the phase only repeats the checkpoint (`checkpoint`, `cp0`–`cp4`). The run record's
  "The lead asks" sub-label goes (the heading says it); "The agent asks" stays.
- **FR-2** `splitReason(text)` → `{ title, context }`, pure:
  - trimmed empty / null → `{ title: '', context: null }`;
  - a line break always ends a sentence, and the context keeps its line breaks;
  - a leading `<step> asks:` prefix (Cohorte's `fix asks: …`) and leading dashes in the context are dropped;
  - the title is the **first question** (the first sentence ending in `?`) if there is one, else the
    **first sentence**; sentences end at `.`, `?` or `!` followed by whitespace or the end;
  - the context is everything else, in order, trimmed — `null` when nothing is left (one sentence = no context).
- **FR-3** The reason is `waiting.reason`, else `checkpoint.reason` (unchanged). A `failed`
  card is not split: its message stays plain context, with no title. The generic
  `The lead waits for your reply.` is still hidden once the run's own questions show.
- **FR-4** The answer zone holds the reply box and a footer: the rule on the left
  (`noteRule(kind)`), the buttons on the right. Rules: lead `Required — the lead reads it as-is`;
  cp1 `Required for Approve and for Correct — Cohorte keeps them as your validation`; cp2
  `Required — the chosen option is sent first, your words after it` when pickable choices show,
  else `Required — Cohorte records your words`. Kinds without a note keep a plain button row.
  `orderActions` lays the buttons out with the answer rightmost: `…` confirms, then relays, then
  the primary.
- **FR-5** `buttonKind(cardKind, action)`: a `primary`-tier action on a kind that waits on the
  person (lead, cp0–cp4, merge, other) renders as `attention`; `failed`'s Retry stays `primary`;
  `secondary` / `danger` are unchanged.
- **FR-6** `waitingAge(state, now)` → `waiting 6m` from `checkpoint.openedAt` (`s` < 60s, `m` < 1h,
  `h` < 1d, then `d`); `null` when there is no checkpoint or the date does not parse. Ticks every 30s.
- **FR-7** The `yes` hint (`confirm by typing yes`) sits immediately before the first `…`
  (confirm-mode) button and only when one exists; the old line under the buttons goes.
- **FR-8** Unchanged: note required for Reply / Approve / Correct / Continue / Reframe…, the in-card
  `yes` strip for `…` actions, Enter = primary action when the card has the focus.

### CL-2 (FRAN-77)

- **FR-9** `readQuestions(raw: unknown[] | undefined)` → one item per entry, pure:
  `{ kind: 'choice', question: CohorteQuestion }` when the entry is an object with a non-empty
  string `question` and a non-empty `options` array whose every item has a non-empty string `label`
  (`header` string-or-null, `multiSelect` true only when `=== true`, `description` string-or-null);
  otherwise `{ kind: 'text', text: questionText(entry) }` (today's rendering).
- **FR-10** A choice renders its `header` as a `Tag`, its `question` as the title, and one row per
  option: a radio (single) or a `☐`/`☑` box (multiSelect), label + description. A selected row has
  `--bg-selected` and a violet (`--state-attention`) outline. When the reason's title repeats a
  choice's question, the reason title is not shown twice; a run-record question
  (`RunQuestions`) already shown as choices is dropped (`askedBesideChoices`), so one question
  never has two pickers.
- **FR-11** `pickOption(picks, qIndex, label, multi)` toggles a pick; `composeNote(picks, questions,
  words)` → `"<option> — <words>"` (multi-select labels joined by `, `, several questions joined by
  `; `); no pick → the words alone. Only labels that are still options of that question are
  sent, and picks are held per question set (`choicesSignature` / `picksFor`), so a new
  question never inherits the last one's pick. Only **Continue** sends the composed note; Correct / Reframe…
  send the words. `canRun` still reads the typed words, so a pick with an empty note leaves
  Continue disabled.
- **FR-12** Exports for CL-6: `splitReason`, `cardHeading`, `phaseNote`, `waitingAge`, `readQuestions`,
  `composeNote` (`waiting-card.ts` / `question-choices.ts`), and the components `WaitingCardHead`
  (icon · label · phase · age · title · context) and `QuestionChoices`.
- **FR-13** The terminal-only variant (`answeredAtTerminal`) keeps its command + Copy block; its
  choices render read-only (Continue is not offered there, so a pick could not be sent).

## 5. API contract

None. `CohorteWaiting.questions` stays `unknown[]`; the shape read in FR-9 comes from the
**synthetic** fixture `src-tauri/src/cohorte/fixtures/v4.2.0/status-question.synthetic.json` and is
not confirmed on a real cohorte 4.3 CP2.

## 6. Data & state

Option picks are component state (per card, lost on unmount); the words stay in the cohorte store
draft as before.

## 7. Edge cases

- Reason empty → no title, no context. Reason with no sentence end → title = the whole reason.
- A question with an empty `options` array, a string, a number, `null` → text line.
- `openedAt` missing / unparsable → no age.

## 8. Design brief

C1 / C2 / C4 (dark) and their light twins. Tokens only, so both themes follow: label in
`--state-attention-text`, phase and context in `--text-muted`, title `--text-primary` 16px, answer
zone a `--bg-input` box with a `--line-subtle` rule.

## 9. Acceptance criteria

- [x] FR-2 tested: question, single sentence, empty text, the `answered only at the terminal` reason.
- [x] FR-1 / FR-4 / FR-5 / FR-6 / FR-7 tested as pure functions.
- [x] FR-9 tested on the synthetic fixture and on invalid shapes; FR-11: pick + empty note ⇒ Continue disabled.
- [x] Existing waiting-card / confirm tests unchanged in behaviour.
- [ ] Rendered in dark and light (manual — not unit-testable).
- [ ] The CP2 question shape confirmed on a real cohorte 4.3 CP2.

## Remediation

(Empty.)
