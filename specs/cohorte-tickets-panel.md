---
id: cohorte-tickets-panel
feature_id: cohorte-tickets-panel
title: Cohorte Tickets — summary panel on the right, CP0 inside it (FRAN-80 · CL-5)
status: in-review
branch: feat/fran-75-tickets
created: 2026-12-11
depends_on: [cohorte-native-v4, cohorte-abandon]
design_files: ["https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=421-45514"]
---

# Cohorte Tickets — summary panel on the right, CP0 inside it

## 1. Summary

Part of epic FRAN-75 « Cohorte lisible ». The Tickets list (`cohorte:<root>`, cohorte-native-v4 FR-33)
becomes a list + a 400px summary panel: selecting a row shows the ticket without leaving the list.
Rows read on two levels and a "Waiting on you" group opens the list. The CP0 decision of a
`validate` ticket moves off the row into a card in the panel. **Amends cohorte-native-v4 FR-33**
(row-level Backlog… / Reject… buttons and the strip under the row are gone).

## 2. Goals & non-goals

- **Goals**: read a ticket (Need, criteria, facts) from the list; see at a glance what waits on you;
  CP0 decided from a card with one strong action.
- **Non-goals**: no contract or core change (everything is derived from `CohorteTicket` +
  `CohorteFeatureState`); the waiting card (CL-1/CL-2) and the feature view (CL-3/CL-4) are untouched.

## 3. User stories / flows

1. Open Tickets → the first visible row is selected and shown in the panel.
2. Click a row, or ↑/↓ → the panel follows. Enter → opens that ticket's feature (if it has one).
3. A `validate` ticket → panel card « Validate this ticket » → *Move to backlog…* / *Reject…* →
   the confirm strip opens **inside the card**; the user types `yes` + Enter.
4. `n` → New ticket form, as before.

## 4. Functional requirements

- **FR-1** Layout: list on the left (flex), summary panel on the right, fixed 400px, 1px `line/subtle` rule.
- **FR-2** Row: title on line 1; line 2 is `<id> · <what is happening>`. The second part is
  `state/attention-text` (violet) when the ticket waits on you, `state/running` (cyan) when it is
  driven, faint otherwise. Right side: the type tag, and the priority tag **only when `high`**.
  A violet dot marks a waiting row.
- **FR-3** "What is happening" (pure, `tickets.ts`):
  - waiting on you (`isWaitingOnYou`): `the lead asks` · `checkpoint N` (CP2 question:
    `checkpoint 2 · question`, or `… · answer at a terminal` when `answeredAtTerminal`) ·
    `ready to merge` · `failed` · else Cohorte's `waiting.word` or `waiting on you`;
  - running (drive running, or phase `autopilot`/`building`): `stageLabel(feature)`;
  - feature otherwise: its phase (`pr` reads `pr open`);
  - no feature: `new — not taken yet` (validate), `not taken yet` (backlog), else the status.
- **FR-4** `groupTickets` stays pure. It emits a `waiting` group labelled **Waiting on you** first
  (open, rows sorted priority then id), then the Cohorte statuses in `TICKET_ORDER`. A waiting
  ticket is listed only there; status groups left empty are dropped. Groups are keyed by
  `TicketGroupKey = 'waiting' | CohorteTicketStatus`.
- **FR-5** Selection: walks the rows of open groups in display order (`visibleTicketIds`);
  ↑/↓ clamp at both ends (`moveSelection`). The default and the fallback when the selected
  ticket disappears or its group collapses is the first visible row (`resolveSelection`).
- **FR-6** Keys: `n` opens New ticket (window, capture phase — unchanged). ↑/↓ move the selection
  and Enter opens the selected ticket's feature (nothing without one); these are handled **on the
  Tickets view's own element**, which takes focus when it opens and on a row click — never
  window-wide, so the roster, another pane or a modal keep their arrows and Enter. Keys typed into
  a typing target (`isTypingTarget`) are ignored; Enter on a focused button/link belongs to it (so
  Enter in the `yes` field confirms, and Enter on *Take* takes).
- **FR-7** Panel: id, tags (type · priority · size), title, *Take* (backlog only) / *Abandon…* or *Take over…* (cohorte-abandon's
  offer, its confirm strip under the buttons; not in the mock) / *Open ⏎* (with a feature), the CP0 card for `validate`, **Need**, **Acceptance criteria · n** (numbered), and
  Requester / Parent / Updated (Parent omitted when null; Need/criteria omitted when empty).
- **FR-8** CP0 card: « Validate this ticket », one line of context, *Move to backlog…*
  (attention — the only filled button of the card), *Reject…* (ghost), hint `confirm by typing yes`. Both start
  the existing person-only confirmation (`startConfirm` → `cp0`); the `ConfirmStrip` mounts in the
  card only when the open confirmation is a `cp0` for that ticket. No confirm button.
- **FR-9** Changing the selection while a confirm strip (CP0 or Abandon…) is open unmounts the strip, which cancels the
  confirmation (ConfirmStrip's existing rule: nothing runs unseen). Nothing was applied.

## 5. API contract

None — no new channel or type. Uses `francois:cohorte:*` exactly as cohorte-native-v4.

## 6. Data & state

Frontend only: the chosen ticket id and the per-group collapse map live in `TicketsView` state.

## 7. Edge cases & errors

- Empty list → empty pane; panel shows "Select a ticket to read it here."
- A poll moves the selected ticket to another group → it stays selected (keyed by id).
- `startConfirm` error (busy / core unreachable) → shown in the CP0 card.

## 8. Design brief

Figma C3 `421:45514` (pending validation). Classes in `src/features/cohorte/tickets-panel.css`.

## 9. Acceptance criteria

- [x] `groupTickets` pure, tested for the Waiting-on-you group (FR-4).
- [x] Row line + tone tested (FR-2, FR-3); selection helpers tested (FR-5).
- [x] ↑/↓ moves the selection, Enter opens the feature, `n` still creates a ticket (FR-6).
- [x] The CP0 confirm strip opens in the panel, not under the row (FR-8).

## Remediation
