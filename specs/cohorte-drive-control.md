---
id: cohorte-drive-control
feature_id: cohorte-drive-control
title: Cohorte — pause, cancel and resume a running autopilot (cohorte ≥ 4.3)
status: draft
branch: feat/cohorte-drive-control
created: 2026-12-07
depends_on: [cohorte-native-v4]
reviewed_base:
reviewed_digest:
---

# Cohorte — pause, cancel and resume a running autopilot (cohorte ≥ 4.3)

## 1. Summary

`cohorte-native-v4` could only watch a running autopilot: 4.2.0 has no way to stop a drive short of
`abandon`. cohorte 4.3 adds `cohorte autopilot <id> --pause | --cancel | --resume --json`
(`cohorte.autopilot-control/1`), relayable from a pipe, and shows a pending pause / cancel on the status
document (`control`). This feature puts **Pause**, **Cancel…** and **Resume** on a running feature in
the feature view and the session panel, only when the installed CLI has them, and changes nothing with
cohorte 4.2.0.

## 2. Goals & non-goals

- **Goals**
  - Pause a running autopilot (it stops at CP2 when the stage in flight ends).
  - Cancel it (the stage in flight stops now and its work is lost, then CP2) — guarded by a two-step click.
  - Withdraw a pause that has not applied yet (Resume).
  - Show that a pause / cancel is pending, from Cohorte's own status document.
  - Zero change with cohorte 4.2.0: no buttons, same documents, same events.
- **Non-goals**
  - Resume as "continue from CP2": once a pause applied, the feature is at CP2 and the existing CP2 card's
    **Continue** (which needs the user's `--note`) is the way on (`cohorte-native-v4` FR-31).
  - A version gate: the capability is read from the documents (FR-1), not from `cohorte version`.
  - New notifications: a pause / cancel that applies lands at CP2, which already notifies (FR-36 there).
  - Controls on a drive Francois sees as driven elsewhere (another terminal / `cohorte ui`): the buttons
    need waiting code `none` (§7).
  - The `francois-plugin-cohorte` extension (FR-40 there) — untouched.

## 3. User stories / flows

1. **Pause.** T-42's autopilot is building. The feature view (or the session panel's Cohorte tab of a
   linked session) shows **Pause** and **Cancel…** under the phase strip. Click **Pause** → one
   `cohorte autopilot T-42 --pause --json --no-interactive --project <root>`; Cohorte answers
   `requested`. The view shows "Pause requested — the autopilot stops at CP2 when this stage ends" and
   **Resume** instead of Pause. When the stage ends the feature reaches CP2: the controls disappear and the
   CP2 card takes over.
2. **Changed my mind.** While the pause is pending, click **Resume** → `--resume`; Cohorte answers
   `withdrawn`; the notice goes, **Pause** comes back.
3. **Cancel.** Click **Cancel…** → the button turns into **Stop the stage now** for 5 s. A second click
   runs `--cancel` (Cohorte waits up to 15 s for the stage to stop) and answers `applied`; the feature is at
   CP2 with "cancelled from a terminal: the stage in flight was stopped — continue to run it again". No
   second click within 5 s → the button reverts, nothing ran.
4. **cohorte 4.2.0.** None of the above shows.

Mouse only: the controls are plain buttons in the card flow (Tab/Enter/Space reach them like any button).

## 4. Functional requirements

- **FR-1 [core] Capability.** A CLI "has drive controls" when the document it printed carries a
  `schema` string `cohorte.<name>/<version>` whose major (`<version>` up to the first `.`) is `1`
  (`documents::has_controls`). Every cohorte 4.3 `--json` output carries one; 4.2.0's carry none. Why not
  the version: the 4.3 checkout reported `4.2.0` until its release, and the version says nothing about a
  future major keeping the verbs. A different major → no controls.
- **FR-2 [core]** `FeatureState.controls: bool` (serde `controls`, always sent) is computed by the parsers
  from the ROOT document: `parse_status`, `parse_ticket_list` (`TicketList.controls`, passed to
  `feature_state_from_feature`, since a nested feature has no `schema`), `parse_action`.
- **FR-3 [core]** `controls` is part of `FeatureState::same_content`. One CLI prints the same `schema` on
  list, status and action documents, so it never flips between polls (no spurious event); it changes only
  when the CLI is swapped (4.2 ↔ 4.3), which must show / hide the buttons — one event.
- **FR-4 [core] Pending control.** `FeatureState.control` is the status document's `control`
  (`{action: pause|cancel, at, by: ui|cli}`): key absent → field omitted (unknown); `null`, or an action
  other than pause/cancel → `null`; otherwise the object. Only `autopilot --status` carries it; list- and
  action-derived states omit it, except that a list document does not erase a known `control` of a feature
  still in `autopilot` on both sides. `control` is part of `same_content` (a pending pause appearing or
  going is a change).
- **FR-5 [core] Action.** New relayed `CohorteAction` `{verb: 'control', ticket, op: 'pause'|'cancel'|'resume'}`
  → argv `autopilot <ticket> --pause|--cancel|--resume` then `--json --no-interactive --project <root>`
  (`Plan::flow`). No note, no `--detach`. Ticket validated like every other (`check_ticket`); any other
  `op` → `INVALID_INPUT`. Spawn timeout 30 s (cancel waits up to 15 s inside Cohorte).
- **FR-6 [core] Reply.** `cohorte_act` returns `ActData.control = {action, state}` parsed from a
  `cohorte.autopilot-control/1` document with the documented words only (`state`: requested | applied |
  withdrawn); omitted otherwise.
- **FR-7 [core] Folding.** The control document's `feature` names the drive's own process as `driver` but
  carries no `drive`, so alone it reads as "driven elsewhere". For a control, the immediate status re-poll
  runs first and the control's `feature` is folded only if that poll fails.
- **FR-8 [core] Errors.** Exit codes as `cohorte-native-v4` FR-10/13 (0 ok; 1 not in the autopilot; 5
  agent of a run → `COHORTE_PERSON_ONLY`). On a failure, a `cohorte.error/1` document on stdout gives the
  message (`error.message`, preferred over stderr's first line — same text without the `error:` prefix);
  stderr stays in `detail` (`cli::failed_with`). This applies to every relayed verb.
- **FR-9 [front] Where.** The controls render in the feature view (`FeatureView`) and in the session
  panel's Cohorte tab for a linked feature (`CohortePanelSection`), under the waiting card slot — the two
  places a running feature is shown. Not in the unlinked "Waiting on you" list (it lists only waiting
  features) nor in the tickets list.
- **FR-10 [front] When.** Shown iff `controls === true` and `feature.phase === 'autopilot'` and
  `waiting.code === 'none'` (`showsControls`).
- **FR-11 [front] What.** Pending = `pendingControl(state, remembered)`: the document's `control` when the
  key is present (`null` → nothing), else the remembered reply (FR-12).
  - nothing pending → **Pause** (secondary) · **Cancel…** (danger);
  - pause pending → notice "Pause requested — the autopilot stops at CP2 when this stage ends" ·
    **Resume** (secondary) · **Cancel…**;
  - cancel pending → notice "Cancel requested — the stage in flight is being stopped, then CP2", no buttons.
  **Cancel…** is two-step in place: the first click turns it into **Stop the stage now** for
  `CANCEL_ARM_MS` = 5 s; a second click inside that window runs it; otherwise it reverts.
- **FR-12 [front] Fallback memory.** `cohorteStore.pausePending[root+ticket]` (memory only): set when a
  pause reply is `requested` and the returned feature is still in `autopilot`; cleared on `withdrawn` /
  `applied`, when a `feature.changed` / `snapshot` shows the feature out of `autopilot`, and on
  `ticket.removed`. Used only when the state has no `control` key (older 4.3 builds).
- **FR-13 [front]** Each click is one `cohorte_act` (`runControl`), with the session's id in the panel;
  busy per root+ticket (shared with relays); the inline error under the buttons is `actErrorMessage`.
  No PTY, no confirmation strip.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-9.)* One click can send several: *Stop all*
  on an epic's fleet sends one `--pause` per drive Francois owns, one at a time per root, with the
  project's default account. A feature shown as `elsewhere`, not in `autopilot`, or without
  `controls` gets none, and its card says why. There is no *cancel all*, and *Resume* on the fleet
  sends no `--resume`.
- **FR-14** No new notification, no new event type, no new error code.

## 5. API contract

`contract/cohorte-native-v4.ts` (diff):

```ts
export interface CohorteFeatureState {
  // … unchanged …
  controls?: boolean;                         // always sent by the core; absent = false
  control?: CohorteControlPending | null;     // absent = the document did not say; null = nothing pending
}
export interface CohorteControlPending { action: 'pause' | 'cancel'; at: string; by: 'ui' | 'cli' }

export type CohorteAction =
  // … unchanged …
  | { verb: 'control'; ticket: string; op: CohorteControlOp };   // autopilot <t> --pause|--cancel|--resume

export type CohorteControlOp = 'pause' | 'cancel' | 'resume';
export type CohorteControlState = 'requested' | 'applied' | 'withdrawn';
export interface CohorteControlReply { action: CohorteControlOp; state: CohorteControlState }
export interface CohorteActData {
  exitCode: number;
  feature: CohorteFeatureState | null;
  ticket: CohorteTicket | null;
  control?: CohorteControlReply;              // present iff Cohorte answered a control
}
```

Channel `francois:cohorte:act` (`invoke('cohorte_act', …)`) is unchanged otherwise; its errors are the
same list (`COHORTE_CLI_FAILED` now carries the `cohorte.error/1` message when there is one).

## 6. Data & state

- Core: `FeatureState.controls`, `FeatureState.control` (in memory, from the documents — nothing persisted).
- Frontend: `cohorteStore.pausePending` (memory only, FR-12); the armed-cancel flag is component state.

## 7. Edge cases & errors

- **cohorte 4.2.0**: `controls` false → no buttons; documents, events and actions unchanged.
- **Another major** (`…/2`): `controls` false — the verbs are not assumed.
- **Not in the autopilot any more** (exit 1, `cohorte.error/1`): the inline error is Cohorte's message,
  e.g. "export-csv is not running the autopilot (it is at CP2) — nothing to pause"; the next poll brings
  the view in line.
- **Resume after the pause applied**: the feature is at CP2, so the controls are gone; Resume is never
  offered as a CP2 continue.
- **Drive driven by another terminal / `cohorte ui`**: waiting `elsewhere` → no controls (pause / cancel
  are not person-only in Cohorte, but Francois keeps them to drives it sees as its own). Take over first.
- **Cancel timeout**: 30 s budget; past it → `COHORTE_CLI_TIMEOUT`'s existing message; the poll shows the
  truth.
- **Pending pause from another window / terminal**: shown through `control` (cohorte with the
  pending-control change). On an older 4.3 build without the key, only the window that sent it knows.

## 8. Design brief

No new frame. The controls sit in the card flow under the waiting-card slot: a row of `sm` buttons
(`Button` secondary / danger; lucide `Pause`, `Play`, `Square` at 12px), an optional one-line notice above
in `--type-small` / `--text-muted`, errors as `.cohorte-card__error`. In the session panel the block takes
the same `--space-14` side margins as the card. The armed cancel keeps the danger tone and reads
"Stop the stage now" in a heavier weight. Styles: `cohorte.css` (`.cohorte-drive-controls*`), no inline
style.

## 9. Acceptance criteria

- [x] With cohorte 4.2.0 nothing shows and nothing changes (FR-1, FR-2, FR-10) — `a_4_2_cli_has_no_drive_controls`,
      `drive-control.test.ts` "is hidden with cohorte 4.2.0"; live tests against 4.2.0 unchanged.
- [x] 4.3 documents carry the capability, and polling the same CLI emits nothing new for it (FR-1…3) —
      `controls_follow_a_versioned_schema_of_major_1`, `a_4_3_cli_has_drive_controls_on_every_document`,
      `a_4_3_cli_polled_again_and_again_emits_nothing_new_for_controls`, `a_cli_upgraded_in_place_changes_controls_once`.
- [x] The pending control is read from the status document, null / absent / unknown kept apart (FR-4) —
      `a_pending_pause_is_read_from_the_status_document`, `control_null_absent_and_unknown_stay_distinct`,
      `a_pending_control_appearing_or_going_is_a_change`, `a_list_document_does_not_forget_a_known_control_of_a_running_feature`.
- [x] Pause / cancel / resume map to one argv each, no note, no detach, 30 s (FR-5, FR-7) —
      `a_drive_control_maps_to_autopilot_with_its_flag_and_no_detach`, `a_drive_control_refuses_other_ops_bad_ids_and_a_note`,
      `a_drive_control_waits_longer_than_a_flow_verb_and_polls_before_folding`.
- [x] The three replies parse; only control documents carry one (FR-6) — `the_three_control_replies_parse_to_action_and_state`,
      `only_a_control_document_carries_a_control_reply`, `act_data_carries_the_control_reply_only_when_there_is_one`.
- [x] A `cohorte.error/1` on stdout gives the inline message (FR-8) — `an_error_document_on_stdout_yields_its_message`,
      `exit_1_prefers_the_error_documents_message_over_stderr`.
- [x] Buttons per state, two-step cancel, pending/resume, document first then memory (FR-10…12) —
      `drive-control.test.ts`, `cohorteStore.test.ts` "pending pause", `actions.test.ts` "runControl".
- [x] Live, against the real cohorte 4.3 CLI: reach `autopilot`, pause (`requested`, status `control` =
      pause), resume (`withdrawn`, status `control` = null), cancel (`applied` → CP2), and a CP2 security
      question shows `answerAt: terminal` — `live_tests.rs` `cohorte_4_3_drive_controls_and_answer_at`
      (ignored; run with `FRANCOIS_COHORTE_LIVE_PROGRAM`).
- [ ] Manual pass in the app window: the buttons in the feature view and the session panel, the armed
      cancel reverting after 5 s.

## Upstream

- **Pending control on the status document** — asked while drafting this spec (a pending pause was only
  visible in the control command's own reply), **delivered upstream**: `autopilot --status` carries a
  top-level `control: {action, at, by}` (`null` when none), and `watch` puts `control` on the feature.
  The reply memory (FR-12) stays only for 4.3 builds that predate it.

## Security

- Pause / cancel / resume are **not person-only** in Cohorte (it relays them from a pipe), so they are
  relayed verbs, not confirmation-PTY decisions: no `yes` is involved, and `cohorte-native-v4` FR-16 is
  untouched.
- A cancel **loses the stage in flight** (its work and cost) — hence the in-place two-step click with a
  5 s window; nothing runs on the first click.
- Every control is one argv-only spawn with a validated ticket id and a fixed flag; no user text reaches
  the argv.

## Remediation

(Empty until a review returns findings.)
