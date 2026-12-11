---
id: transcript-handoff
feature_id: transcript-handoff
title: Transcript handoff — a child session's reply lands in its parent's transcript
status: draft
migrations: true
branch: feat/transcript-handoff
created: 2026-12-10
depends_on: [orchestrator, cli-companion, conversation-view, transcript-scale, transcript-perf, durable-sessions, session-engine, multi-provider-codex, multi-provider-grok, agent-tab]
reviewed_base:
reviewed_digest:
design_files:
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=360-36195 — T1 · Transcript / Calm (the « Codex turn » 363:36638: speaker, reply, reactions)"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=361-36718 — T1 · Motion spec (row « Handoff » 363:36701, « Reduced motion » 361:36842)"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=356-35614 — 63 · Orchestrator / Conducting — calm (the host this spec actually lands in)"
---

# Transcript handoff — a child session's reply lands in its parent's transcript

> **Status: draft (2026-12-10)**, from Jira **FRAN-52** (TC-11, epic FRAN-41 *Transcript calme*).
> This is a framing spec: it settles the data source, the reactions and the handoff motion, and
> lists what still needs Antoine's call in §10. It changes **no** frozen spec by itself; the two
> amendments it would need (`orchestrator`, `cli-companion`) are named in §10 and in the stories.

## 1. Summary

T1 shows a Codex turn inside a Claude transcript: *Codex · reviewer · replied to Claude*, the
reviewer's reply as prose, and two reaction chips, **✓ looks right** and **↳ apply nit**. The
Motion spec adds a **Handoff**: the Codex mark slides from the subagents row into the new turn's
header (320ms, shared element). Today nothing produces that turn. A Claude Code session's
subagents are all Claude, and the only way to run a session on another provider *under* another
session is `orchestrator` (children with `SessionMeta.parentId`, each on its project's default
runtime). This spec defines a **handoff turn**: when an orchestrator child's first turn settles
(orchestrator FR-14), the core appends a persisted `handoff` block to the **orchestrator's**
transcript carrying a snapshot of the child's final reply. The Conductor renders it as a T1 turn
with the child's provider mark, the user can react to it, and when it lands live the child's mark
travels from its Fleet row into the turn header.

## 2. Goals & non-goals

- **Goals**
  - A new persisted transcript block, `handoff`, appended by the core to the parent's transcript
    exactly once per started orchestrator step, when that step becomes `done` or `failed`.
  - A turn renderer for it in the T1 style: provider mark · provider name · step name ·
    *replied to <parent>*, the reply prose (clamped), and the reactions.
  - Two reactions with defined, reversible-free semantics: **✓ looks right** (a local,
    persisted acknowledgement, no message) and **↳ apply** (a prefilled follow-up draft in the
    parent's composer, never auto-sent).
  - The **Handoff** motion: a 320ms FLIP shared-element move of the child's mark, live arrivals
    only, with a defined fallback and a reduced-motion variant.
- **Non-goals**
  - **Cross-provider subagents inside a plain session.** The T1 mock shows `orbit-api`, an
    ordinary coding session, with *reviewer on Codex* in its subagents line. That capability does
    not exist: orchestrator FR-6 lets only an orchestrator spawn, and a Claude Code `Task`
    subagent always runs on Claude. Letting any session spawn a child on another runtime is a
    separate feature (§10 Q1). This spec lands the handoff where children of other runtimes
    already exist: the orchestrator's Conductor.
  - **In-process Claude subagents** (`Task`/`Agent` tool). Their result already returns to the
    model as a tool result and renders as the subagent line (TC-6). They get no handoff turn.
  - **Later turns of a child.** Only the first turn's settle produces a handoff, the same event
    that makes the step `done` (FR-14). If the user continues talking to the child, nothing new
    lands in the parent.
  - **Choosing a child's provider per step.** Today a child runs on its project's default account
    (`orchestrator_gate.rs` → `session_seed`). A Codex child exists only if the project's default
    account is a `codex-cli` account. Per-step runtime selection is a prerequisite story (S0),
    not part of this spec's core.
  - Auto-applying anything. No reaction sends a message, edits code or answers a prompt on its
    own.

## 3. User stories / flows

1. **A reply lands.** Antoine runs the orchestrator `release-0.47`. Step 3, `reviewer`, runs in
   project `docs`, whose default account is Codex. Its first turn ends clean. In the Conductor, a
   new turn appears under the orchestrator's last line: the Codex mark, **Codex**, `reviewer`,
   *· replied to Claude*, then Codex's final message (*Worker has its own retry… One nit: name it
   originalParams.*), then the chips **✓ looks right** and **↳ apply**. If he was at the bottom
   of the Conductor, the Codex mark glides from the `reviewer` row in the Fleet pane into the
   turn header (320ms). If he had scrolled up, the turn simply exists and the *↓ 1 new* pill
   counts it (TC-9).
2. **Looks right.** He clicks **✓ looks right** (or focuses the turn and presses `y`). The two
   chips are replaced by one faint line, *✓ Marked right · 10:47*. Nothing is sent. Reopening the
   app shows the same line.
3. **Apply.** He clicks **↳ apply** instead (or `a`). The Conductor composer gets a draft —
   `Apply reviewer's suggestion:` followed by the reply quoted with `> ` — and focus. He edits it
   and presses `⏎`. The message goes to the orchestrator like any other; the orchestrator, which
   cannot edit (orchestrator FR-3), proposes a follow-up plan that he approves as usual. The
   chips then read *↳ Sent to the orchestrator · 10:48*. If he empties the composer instead,
   nothing is recorded and the chips stay.
4. **A child fails.** Step 4's first turn ends in `error`. A handoff turn lands with the child's
   mark, *· failed*, the error message in danger tone, no reactions, and **Open →**, which opens
   the child (`openChild`).
5. **Reload.** He quits and reopens. The handoff turns are where they were, with their reactions;
   no mark moves.

## 4. Functional requirements

**Data source — the trigger is the child's settle, the carrier is a new block**

- **FR-1 Trigger.** The core appends a handoff block at the exact moment the orchestrator queue
  moves a started step to `done` or `failed` (orchestrator FR-14, `queue.rs`), including the
  restart path where an active step becomes `failed` (FR-24) and the removal path (FR-25: child
  removed before its first turn ended). A step that never started (`queued` → `dropped`) produces
  nothing.
- **FR-2 Exactly once.** At most one handoff block exists per `stepKey` in a parent's
  transcript. The core records the `stepKey`s it has emitted on the orchestrator's durable record
  (alongside `FleetStep`), so a restart, a replayed settle or a second `fleet.update` never
  appends twice.
- **FR-3 Snapshot, not reference.** The block carries a **copy** of the reply, taken at settle
  time: the text of the child's **last `assistant` block of its first turn** whose `outcome` is
  `complete` (or absent). Tool output, thinking and notices are not included. If the turn ended
  with no assistant prose, `text` is `''` and the turn renders *(no reply text)* plus **Open →**.
  The block stays readable after the child is removed or its transcript is cleared.
- **FR-4 Size cap.** `text` is capped at **16 KiB** (UTF-8, cut on a char boundary); `truncated:
  true` when cut. The renderer clamps to 6 lines with *Show more* regardless; *Open →* always
  reaches the full child transcript.
- **FR-5 Speaker.** The block carries the child's `agentRuntime`, its account kind's provider
  (the TC-7 `providerOf` input), its model label at settle time, the step name, and the parent's
  runtime. The header reads `<Provider> · <step name> · replied to <ParentProvider>`; on failure
  `<Provider> · <step name> · failed`.
- **FR-6 Position.** The block is appended at the **tail of the parent's transcript when it
  lands**, like any block — it is never inserted back in time. If the orchestrator is mid-turn
  (typically blocked in `francois session wait`), the block lands after the blocks already
  appended; the orchestrator's later blocks open a new assistant turn after it (FR-12).
- **FR-7 Model context.** The handoff block is **display-only**: it is not sent to the parent's
  model. The parent model learns about the reply only through the CLI (FR-8). This keeps another
  provider's output out of the orchestrator's prompt by default (§7.7).
- **FR-8 The parent can read the reply (amends cli-companion — recommended, §10 Q3).**
  `SessionStatusResult` gains `reply?: { text: string; truncated: boolean }`, present iff the
  session is an orchestrator child whose first turn has settled, with the same snapshot and cap
  as FR-3/FR-4. `francois session wait` and `francois session status` print it (`--json` carries
  it). This is what makes *replied to Claude* true rather than decorative.

**Reactions**

- **FR-9 Two reactions, one-shot.** A `done` handoff with non-empty text shows **✓ looks right**
  and **↳ apply**. A block holds at most one reaction; once set it is final (no undo in v1, §10
  Q5). `failed` and empty-text blocks show no reactions.
- **FR-10 ✓ looks right.** Calls `conversation_react { reaction: 'ack' }`. The core persists the
  reaction on the block and emits `handoff.reacted`. No message is sent, no session state changes,
  no notification fires. The chips collapse to *✓ Marked right · <hh:mm>*.
- **FR-11 ↳ apply.** Purely frontend until the user sends:
  1. the parent's composer draft is **replaced** (if it was empty) or **appended to** (after a
     blank line) with `Apply <step name>'s suggestion:\n\n` + the reply quoted line by line with
     `> ` (the full 16 KiB snapshot, not the clamped view), and the composer takes focus;
  2. nothing is sent and nothing is recorded at this point;
  3. when the next `session_send` from that composer resolves `ok` **and** the sent text still
     contains the quoted reply's first line, the frontend calls `conversation_react { reaction:
     'followUp' }`; the chips collapse to *↳ Sent to the orchestrator · <hh:mm>* (or *↳ Queued*
     if `SessionSendOutput.queued`).
  A `SESSION_NOT_RUNNING` or other send error leaves the draft and the chips untouched.
- **FR-12 Turn grouping.** `groupTurns` treats a `handoff` block as a **standalone turn** with
  role `handoff`: it closes any open turn and is never extended. An `assistant`/`tool` block
  after it opens a new assistant turn with the normal speaker header (TC-3).

**Motion**

- **FR-13 Live only.** The handoff motion plays only for a handoff block received through
  `handoff.landed` while the Conductor is mounted **and following the tail** (TC-9). Blocks read
  by `getTranscript` (session switch, scrollback paging, reload) never animate — the same rule as
  TC-1's `.arrive`.
- **FR-14 Shared element.** Source: the child's `ProviderMark` in its Fleet row (UN-4); if that
  row is not rendered or not in the viewport, the child's mark in the Conductor's spawn line; if
  neither is visible, **no move** (FR-16). Target: the 16px mark in the new turn's header. FLIP:
  measure source and target rects, render the target mark at the source position with
  `transform: translate(dx, dy)`, animate to identity over `--dur-slow` (320ms) with
  `--ease-calm`, then drop the transform. Only `transform` and `opacity` animate; one Web
  Animations API call per handoff, no per-frame JS. The source mark stays in place (it is a
  *copy* that travels, so the Fleet row never flickers).
- **FR-15 Composition with other motion.** The turn's other content uses TC-1 `.arrive` (200ms,
  40ms stagger), starting together with the move. The target mark does **not** also play TC-8's
  *Turn lands* pop: the move replaces it. Two handoffs landing within 320ms each move
  independently (distinct sources).
- **FR-16 Fallback.** No visible source, a target outside the viewport, or the move would cross
  panes in split/grid (unbound-panes): the turn plays plain `.arrive` and the mark appears with
  it.
- **FR-17 Reduced motion.** Under `prefers-reduced-motion: reduce` there is **no translation**:
  the target mark and the turn fade in with opacity only over 100ms (the Motion spec's
  *Reduced motion* row and TC-1's global rule). The source mark does nothing.

## 5. API contract

New file `contract/transcript-handoff.ts`; the block joins the `ConversationBlock` union in
`contract/conversation-view.ts` and the two events join `SessionEvent` in `contract/common.ts`
(edits in place, never redefined).

```ts
// contract/transcript-handoff.ts
import type { AgentRuntime, AppError, BlockId, SessionId } from './common';

/** TC-7's provider vocabulary; mirrored from providerOf() — move to common.ts when TC-7 lands. */
export type HandoffProvider = 'claude' | 'openai' | 'codex' | 'grok' | 'gemini' | 'generic';

export type HandoffReactionKind = 'ack' | 'followUp';

export interface HandoffReaction {
  kind: HandoffReactionKind;
  at: number; // epoch ms
}

export interface HandoffConversationBlock {
  kind: 'handoff';
  blockId: BlockId;
  isStreaming: false;
  at: number; // epoch ms the core appended it (= the child's settle)
  childSessionId: SessionId; // may dangle after the child is removed (FR-3)
  stepKey: string; // orchestrator FleetStep.key — the FR-2 dedupe key
  stepName: string;
  runtime: AgentRuntime;
  provider: HandoffProvider;
  modelLabel?: string; // absent when the child's runtime reported none
  parentRuntime: AgentRuntime;
  parentProvider: HandoffProvider;
  outcome: 'done' | 'failed';
  text: string; // FR-3 snapshot, '' when no prose
  truncated: boolean; // FR-4
  error?: AppError; // failed only
  reaction?: HandoffReaction; // FR-9..FR-11
}

// ---- francois:conversation:react ----
export interface ConversationReactInput {
  sessionId: SessionId; // the parent
  blockId: BlockId;
  reaction: HandoffReactionKind;
}
// invoke('conversation_react', ConversationReactInput): Promise<Result<HandoffReaction>>

export type HandoffErrorCode =
  | 'HANDOFF_NOT_FOUND' // no handoff block with this id in this session
  | 'HANDOFF_ALREADY_REACTED' // FR-9 one-shot; detail: { reaction: HandoffReaction }
  | 'HANDOFF_NOT_REACTABLE'; // failed or empty-text block
```

Edits in place:

```ts
// contract/conversation-view.ts
export type ConversationBlockKind = … | 'handoff';
export type ConversationBlock = … | HandoffConversationBlock; // transcript-handoff

// contract/common.ts — SessionEvent gains
  | { type: 'handoff.landed'; sessionId: SessionId; block: HandoffConversationBlock } // FR-1, parent's id
  | { type: 'handoff.reacted'; sessionId: SessionId; blockId: BlockId; reaction: HandoffReaction }

// contract/cli-companion.ts — SessionStatusResult gains (FR-8, pending §10 Q3)
  reply?: { text: string; truncated: boolean };

// contract/error-code.ts — HandoffErrorCode joins ErrorCode
```

| Channel | Tauri binding | Payload → data | Errors |
|---|---|---|---|
| `francois:conversation:react` | `conversation_react` | `ConversationReactInput` → `HandoffReaction` | `SESSION_NOT_FOUND`, `HANDOFF_NOT_FOUND`, `HANDOFF_ALREADY_REACTED`, `HANDOFF_NOT_REACTABLE` |
| `francois:session:event` | `francois://session/event` | `handoff.landed`, `handoff.reacted` | — |
| `francois:conversation:getTranscript` | unchanged | pages now include `handoff` blocks, reaction folded in | — |

**Core**: `src-tauri/src/session/handoff.rs` — snapshot extraction (FR-3/4), the append + dedupe
(FR-1/2) called from the orchestrator pump where a step settles, and `react`. The block is a new
`PersistedBlock` variant; `blocks.rs` builds it; `persistence` round-trips it.

## 6. Data & state

- **Core.** The handoff block lives in the **parent's** persisted transcript (durable-sessions)
  and in its live tail (transcript-scale). The reaction is a field of the block, rewritten in
  place like a resolved permission block (transcript-scale FR-7 folds it, so a page shows the
  block once, in its latest state). The emitted-`stepKey` set persists on the orchestrator's
  durable record next to `FleetStep[]`. The FR-8 `reply` snapshot is the same data, held on the
  child's record so `session status` can answer after a restart.
- **Frontend.** No new store. The transcript slice of the sessions store gains the block like any
  other; `handoff.reacted` patches it. The FR-11 pending draft is local composer state
  (`pendingHandoffFollowUp: { blockId, firstLine } | null`) cleared on send, on clear, or on
  session switch. The FR-13 "should animate" decision is derived: block arrived via event ∧
  pane following tail ∧ not reduced-motion.

## 7. Edge cases & errors

1. **Child removed before settle** → FR-25 fails the step; handoff `failed` with
   `error.message` *The session was removed before its first turn ended.*, `text: ''`.
2. **Child removed after the handoff** → block unchanged; **Open →** is disabled with tooltip
   *This session was removed* (dangling `childSessionId`).
3. **Orchestrator removed** → no parent transcript to append to; nothing is emitted and the
   dedupe set goes with the record.
4. **Restart with an active step** → FR-24 marks it `failed`; a `failed` handoff lands at load,
   **without** motion (it is read by `getTranscript`, not received live).
5. **Second reaction / race between two panes** → the core accepts the first;
   the second call gets `HANDOFF_ALREADY_REACTED` with the winning reaction, and the frontend
   adopts it silently.
6. **Apply while the orchestrator is busy** → `session_send` queues (transcript-perf);
   `followUp` is recorded with chips *↳ Queued*. The queue strip shows the message as usual.
7. **Prompt injection across providers.** A child's reply is untrusted output from another
   model. FR-7 keeps it out of the parent's context; FR-8 exposes it only on an explicit CLI read
   (as tool output, the same trust level as any `Bash` result); FR-11 puts it in front of the
   user **before** anything is sent. No path forwards it automatically.
8. **Codex/Grok children with no model label** → `modelLabel` absent; the header omits it.
9. **A child on the same provider as the parent** (Claude child of a Claude orchestrator) → the
   handoff still lands (it is a handoff between sessions, not only between providers); the move
   still plays. See §10 Q6.
10. **Old build reads a transcript with handoff blocks** → `parse_persisted_block` returns
    `None` for an unknown `kind`, so the blocks are silently skipped (see Rollback).

## 8. Design brief

Authoritative frames: T1 `363:36638` (the Codex turn) and the Motion spec's *Handoff* and
*Reduced motion* rows. **The mock's host is wrong for v1** (a plain session, §2): the turn has to
be redrawn inside the Conductor of Figma 63, dark + light (story S6). Until then:

- **Header** (one line, 18px): `ProviderMark` 16px · provider name medium 13px `--text-primary` ·
  step name Geist Mono 12px `--text-faint` · *· replied to Claude* 12px `--text-faint`. Failed:
  *· failed* in `--state-danger`.
- **Body**: prose 15/24 `--text-secondary`, max width 640px, clamp 6 lines + *Show more*
  (12px `--text-faint`). No card, no rule — the header is the only separator (T1 rule: type
  carries hierarchy).
- **Reactions**: 24px chips, 10px inline padding, 6px gap, text 12px. Fill/radius/hover tokens
  are **to confirm from `363:36650`** (proposal: `--bg-card` fill, `--text-muted` text, radius 6,
  hover `--bg-raised`). Settled state: one 12px `--text-faint` line, no chip.
- **Open →** right-aligned on the header line, 12px `--text-faint`, like TC-6's *View →*.
- **Keyboard**: the turn is focusable in transcript order; `y` = looks right, `a` = apply, `o` =
  open; chips are real buttons with `aria-label`s (*Mark reviewer's reply as right*, …).
- **Motion**: §4 FR-13–FR-17. Note the Motion spec header says *movement ≤ 4px*; the Handoff row
  is the one declared exception, and it moves a 16px mark only.

## 9. Acceptance criteria

- [ ] A started step settling `done` appends exactly one `handoff` block to its orchestrator's
  transcript, with the child's last first-turn assistant text; a restart or repeated settle never
  appends a second. (FR-1, FR-2, FR-3)
- [ ] A reply over 16 KiB is cut on a char boundary with `truncated: true`. (FR-4)
- [ ] A failed or removed-before-settle child produces a `failed` block with its error and no
  reactions. (FR-1, FR-9, §7.1)
- [ ] The handoff block never reaches the parent model's input. (FR-7)
- [ ] (If Q3 accepted) `francois session wait` on a settled child prints its reply. (FR-8)
- [ ] ✓ looks right persists across reload and sends nothing; a second reaction returns
  `HANDOFF_ALREADY_REACTED`. (FR-9, FR-10)
- [ ] ↳ apply prefills the composer and focuses it; nothing is sent or recorded until the user
  sends; a failed send records nothing. (FR-11)
- [ ] Orchestrator blocks after a handoff render under a fresh speaker header. (FR-12)
- [ ] A live handoff moves the mark from the Fleet row to the turn header in 320ms; a reloaded or
  paged-in one never moves; with no visible source it just arrives. (FR-13–FR-16) · runtime
- [ ] With reduced motion on, nothing translates; the turn fades in over 100ms. (FR-17) · runtime
- [ ] Unit tests: snapshot extraction, cap, dedupe, `groupTurns` handoff role, react one-shot,
  serde round-trip of the block and both events.

## 10. Decisions & open questions

**Decisions this spec proposes (to validate)**

1. **Data source: the child-end event is the trigger, a new block is the carrier.** An event alone
   (frontend deriving a turn from `session.status`/`fleet.update`) has no position in the parent
   transcript, does not survive reload or paging (transcript-scale), and would force loading
   every child's transcript to show the text. A persisted block gives a stable position, a
   snapshot that outlives the child, and folds reactions the same way permission blocks fold.
2. **Host: the orchestrator's Conductor**, not a plain session. It is the only place children of
   other runtimes exist today.
3. **Display-only by default (FR-7)**, with an explicit CLI read (FR-8) as the way the parent model
   learns the reply.
4. **✓ looks right is local and persisted; ↳ apply is a draft the user sends.** Neither reaction
   sends anything by itself.
5. **Motion: FLIP via the Web Animations API**, not the View Transitions API — its support in
   WKWebView (macOS) and WebKitGTK (Linux) is not guaranteed at our minimum OS versions, and FLIP
   on one element is a few lines.

**Open questions**

- **Q1 — Cross-provider subagents in a plain session?** The T1 mock implies a coding session that
  dispatches a Codex reviewer and then applies its nit itself. That needs (a) a non-orchestrator
  session allowed to spawn one child (orchestrator FR-6 `notOrchestrator`), or (b) a "consult"
  tool that runs another provider synchronously and returns a tool result. *Recommendation:*
  ship the Conductor host first; frame (b) as its own feature, because it is the only version
  where **apply nit** lands on a session that can edit.
- **Q2 — Who receives ↳ apply?** The parent (proposed) is the orchestrator, which cannot edit
  (orchestrator FR-3): applying means it re-plans a fix step that you approve. The alternative is
  to send the draft to the **child**, which owns the worktree and could apply it directly (a
  later turn of a child does not change its step, FR-14). *Recommendation:* parent in v1, as the
  ticket suggests; revisit with Q1.
- **Q3 — Amend cli-companion with `reply` (FR-8)?** Without it, *replied to Claude* is only true
  for the user. *Recommendation:* yes, as its own story (S2), since it amends a frozen contract.
- **Q4 — Chip label.** The core cannot tell a nit from a verdict, so a fixed **↳ apply nit**
  would lie on most replies. *Recommendation:* **↳ apply** (or *↳ follow up*); design to choose.
- **Q5 — Undo a reaction?** *Recommendation:* no in v1; reconsider if users mis-click.
- **Q6 — Same-provider children.** Land a handoff for a Claude child of a Claude orchestrator
  too? *Recommendation:* yes (consistency, and the Conductor needs the reply either way), but the
  header could drop *replied to* when both providers match. Design to decide.
- **Q7 — Per-step provider (S0).** Is choosing a child's runtime per step (instead of the
  project default) in scope for epic FRAN-41, or a separate orchestrator amendment?
- **Q8 — Noise with 8 children.** Eight handoff turns in a row may break the calm. Option: group
  consecutive handoffs under one *3 replies* line that opens on click. *Recommendation:* ship
  ungrouped, measure, then decide.

## 11. Proposed stories (not created in Jira)

Dependencies: TC-1 (FRAN-42, motion tokens + `.arrive`), TC-3 (FRAN-44, speaker header), TC-6
(FRAN-47, subagents line), TC-7 (FRAN-48, `ProviderMark` + `providerOf`), TC-8 (FRAN-49, *Turn
lands*), TC-9 (FRAN-50, follow tail), TC-10 (FRAN-51, light twin), UN-4 (FRAN-56, marks in the
Fleet).

- **S0 — (optional, Q7) Per-step runtime for orchestrator children.** `SpawnStep.account?`
  resolved by the gate, shown on the plan card.
  - A plan step can name an account of another runtime in scope; the child runs on it.
  - The plan card and argv show it; an unknown account is refused with `INVALID_INPUT { step, field: 'account' }`.
- **S1 — Core: the `handoff` block.** Contract file, `PersistedBlock` variant, append on settle,
  dedupe, snapshot + cap, `handoff.landed`.
  - One block per started step, on `done` and `failed`, including restart and removal paths.
  - Restart and repeated settles never duplicate a block (test).
  - The reply over 16 KiB is truncated on a char boundary (test).
  - The block is never part of the parent model's input (test on the turn builder).
  - Serde round-trip of the block and the event; an old build skips it (test on unknown kind).
- **S2 — Core + CLI: `reply` on session status/wait (cli-companion amendment, Q3).**
  - `francois session wait <child>` prints the reply once the first turn settled; `--json` carries it.
  - Absent for non-children and before the settle.
- **S3 — Frontend: the handoff turn.** Store wiring, `groupTurns` role `handoff`, the renderer.
  - The turn shows mark, provider, step name, *replied to*, clamped prose, *Show more*, *Open →*.
  - A failed handoff shows the error in danger tone and no reactions.
  - Orchestrator blocks after it start a new speaker header (vitest on `groupTurns`).
  - Dark and light themes render per the S6 frames.
- **S4 — Reactions.** `conversation_react`, `handoff.reacted`, chips, the composer draft.
  - ✓ looks right persists across reload and sends nothing.
  - ↳ apply prefills and focuses the composer; only a successful send records `followUp`.
  - A second reaction from another pane is reconciled without an error toast.
  - `y` / `a` / `o` work on a focused handoff turn; chips have accessible names.
- **S5 — Handoff motion.** FLIP mark move, fallback, reduced motion.
  - Live handoff at the tail: the mark travels from the Fleet row to the header in 320ms with `--ease-calm`.
  - Reload, session switch and scrollback: no movement.
  - Source off-screen or in another pane: plain `.arrive`.
  - Reduced motion: no translation, 100ms opacity.
  - No per-frame JS; transform/opacity only (verified in the perf panel).
- **S6 — Design: the handoff turn in the Conductor.** Redraw T1's Codex turn in Figma 63 and L63,
  settle Q4 and Q6, give the chip tokens, and draw the failed and reacted states.
  - Frames exist for live, reacted (both kinds), failed and no-text states, dark and light.
  - The chip tokens are named variables, no raw hex.

## Rollback

`migrations: true`: transcripts gain a new persisted block kind and the orchestrator record a
dedupe set. No schema step exists.

- **Revert**: revert the merge commit. An older build's `parse_persisted_block` returns `None`
  for `kind: 'handoff'`, so those blocks are skipped on load and dropped the next time the
  transcript is rewritten. The unknown dedupe field on the orchestrator record is ignored.
- **What is lost**: handoff turns and their reactions. Children's own transcripts are untouched.
- **Down step on a dev profile**: none needed beyond the revert.

## Remediation

(Empty until a review returns findings.)
