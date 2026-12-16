---
id: cohorte-watch-stream
feature_id: cohorte-watch-stream
title: Cohorte — use `cohorte watch --json` when the CLI has it, poll otherwise
status: draft
branch: feat/cohorte-watch-poller
created: 2026-12-07
depends_on: [cohorte-native-v4]
reviewed_base:
reviewed_digest:
---

# Cohorte — use `cohorte watch --json` when the CLI has it, poll otherwise

> **Amended 2026-12-14 by [`cohorte-1x`](cohorte-1x.md)**: Francois follows `@plica/cohorte` 1.x. Where this
> spec names cohorte 4.x, CP4, `accept`, the `acceptance` stage or a `/cohorte-*` command that was renamed,
> `cohorte-1x` wins.

> **Draft for Antoine.** An implementation exists on `feat/cohorte-watch-poller`
> (`src-tauri/src/cohorte/watch.rs` + a few lines in `poller.rs`), with tests, so the
> proposal can be judged on code. Nothing is merged; the upstream verb does not exist yet.

## 1. Summary

`cohorte-native-v4` polls the CLI: `ticket list` every 15 s and `autopilot <id> --status`
every 3 s **per active feature** — one `node` process every 3 s per feature, all day. Its §11
asks Cohorte for an event stream. Cohorte's own plan (brief "Stabiliser Cohorte", lot 6)
schedules `cohorte watch [--project] --json`. This spec makes Francois use that stream as a
**trigger** when the installed CLI has it, and keep today's polling unchanged when it does not.

## 2. Goals & non-goals

Goals: fewer spawns when Cohorte can push; same or better latency; zero change with cohorte
4.2.0; no dependency on the exact shape of a change line.

Non-goals: reading state from the stream (documents still come from `ticket list` /
`--status`, so FR-3…FR-10 are unchanged); pause / resume / cancel buttons (a separate spec once
Cohorte ships `autopilot --pause|--resume|--cancel`); any confirmation channel (see §6).

## 3. Requirements

- **FR-W1 [core]** For a detected root, the poller spawns `cohorte watch --json --project
  <root>` through the same target and environment rules as every other verb (FR-2, FR-9, §7
  WSL): argv only, `COHORTE_RUN_ID` removed, the polling account's `CLAUDE_CONFIG_DIR`,
  stdin null, stderr discarded. One stream per root, killed when the poller stops (guard on
  every exit path) or when the polling account changes (then restarted, no penalty).
- **FR-W2 [core]** Each stdout line is read bounded (≤ 256 KiB; longer lines are dropped
  without buffering them whole) and classified: a JSON object whose `schema` is a string
  starting with `cohorte` is a **change**; a schema declaring a major version other than 1
  (`…/2`, `…@2.x`, `…v2`) is **incompatible** (stop, fall back); anything else is ignored. A
  change may name a ticket (`ticket`, `ticketId`, `ticket.id`, `feature.ticketId`), validated
  like any ticket id; v1 of this spec does not use it beyond logging (§7).
- **FR-W3 [core]** A change kicks the poller (the same kick as `cohorte_refresh`: every
  document due now; several lines inside one 500 ms cycle coalesce into one poll). While the
  stream is live, the safety cadences become `max(base, 30 s)` for `--status` and
  `max(base, 60 s)` for `ticket list` (base = today's value, ×4 when hidden) — never faster
  than today.
- **FR-W4 [core]** A stream that ends — or declares another major — **before one change
  line** means this CLI has no usable `watch` (cohorte 4.2.0 prints its usage and exits 2).
  The probe key (`detect::probe_key`: the native CLI, or one per WSL distro) is remembered as
  unsupported and not asked again until `cohorte_refresh`, which clears it with the CLI probes.
  A failed spawn counts the same.
- **FR-W5 [core]** A stream that ends **after** being live is restarted after 5 s, doubling up
  to 60 s; normal polling cadence applies while it is down; a change line resets the backoff.
- **FR-W6** Nothing changes in the contract, the frontend, or the events Francois emits.

## 4. Contract

None. The stream is internal to the core; the frontend sees the same `francois://cohorte/event`
traffic, just sooner.

## 5. What Cohorte must provide — checked against Cohorte's plan

| Francois needs (`cohorte-native-v4` §11, and this spec) | Cohorte brief, lot 6 | Match |
|---|---|---|
| An event stream: `cohorte watch --json` (or `autopilot --follow --json`) | `cohorte watch [--project] --json`, NDJSON, feature / stage / checkpoint changes and pending requests | ✓ (the `watch` form) |
| Each line versioned | "chaque ligne avec son `schema`" | ✓ — please fix the spelling of the major (this reader accepts `/1`, `@1`, `v1`) |
| Writes nothing | "sans rien écrire" | ✓ — note that today *every* verb, read-only ones included, calls `registry.add`, which writes the cohorte-ui registry under `CLAUDE_CONFIG_DIR`; `watch` should not |
| A first line soon after start | not stated | **ask**: emit a `hello` (or a snapshot) line at once, so a host can tell "supported and quiet" from "hung" — this reader treats a silent stream as not live and keeps polling |
| Pause / resume / cancel of a drive | `autopilot <id> --pause | --resume | --cancel`, documented exit codes | ✓ (Francois buttons: later spec) |
| A sanctioned confirmation channel for a host UI | **not done**, proposal only (`docs/design/host-confirmation.md`) — security boundary "the agent does not click for the human" | ✗ by decision — Francois keeps the in-card PTY (FR-14…16), which already respects that boundary |
| *(new, from the 2026-12-07 validation run)* a structured marker when a question can only be answered at a terminal | not in lot 6 | ✓ **delivered in 4.3.0**: `rest.answerAt: "terminal"` and `feature.checkpoint.answerAt: "terminal"` — Francois reads it first, prose kept as the 4.2.0 fallback (`feat/cohorte-answer-at`) |
| *(new)* reframe at CP2 | relayable only `cp2 continue|correct` | none needed — Francois moves reframe to the confirmation PTY (`fix/cohorte-cp2-reframe-person-only`) |

## 6. Security

The stream grants nothing: it cannot answer, approve or move anything, and its content never
reaches the UI (only "poll now"). The child is spawned like every other `cohorte` call (FR-2);
lines are bounded; ticket ids are validated before use; an unknown major stops the reader.

## 7. Decisions on the open points (2026-12-07)

Decided: root-wide kick until Cohorte freezes its line shape; 30 s / 60 s safety cadences; `doctor` stays on its 10-minute poll. The original questions:

- Use the ticket id to poll only that feature (instead of a root-wide kick) once Cohorte's line
  shape is frozen.
- 30 s / 60 s safety cadences: a guess; they only matter if a change line is ever lost.
- Should a live stream also replace the 10-minute `doctor` poll? (No `doctor` events are planned.)

## 8. Acceptance criteria

- [x] With cohorte 4.2.0 (no `watch`): one `watch` spawn per CLI per run, exit 2 → unsupported,
      polling exactly as before — `watch.rs` `a_cli_without_watch_is_unsupported`; manual run
      of `cohorte watch --json --project …` on 4.2.0 → usage, exit 2.
- [x] A stream that prints change lines kicks the poller once per line batch and then drops →
      restart with backoff — `a_stream_that_spoke_then_exited_is_a_drop_and_each_line_kicks`,
      `the_supervisor_starts_once_gives_up_on_unsupported_and_backs_off_on_drops`.
- [x] Noise, overlong lines and other majors are handled — `the_reader_*`, `other_majors_*`.
- [x] The child gets the account dir and the scrubbed env — `the_child_gets_the_scrubbed_env_and_the_account_dir`.
- [ ] Against a Cohorte build that ships `watch`: CP2 reaches the roster in < 1 s with
      `--status` spawns every 30 s instead of 3 s (needs Cohorte lot 6).

## 9. Proposed decision line (not added to `_decisions.md`)

- 2026-12-07 · api · `cohorte watch` is a trigger, never a source of state: Francois re-reads
  the CLI's documents on a change line and falls back to polling whenever the stream is absent,
  silent or of another major — because the documents are what the parsers are tested on, and a
  host must keep working with every 4.x CLI · cohorte-watch-stream
