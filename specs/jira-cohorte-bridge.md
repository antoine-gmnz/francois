---
id: jira-cohorte-bridge
feature_id: jira-cohorte-bridge
title: Jira × cohorte — Jira is the business side, cohorte the developer side, Francois the seam
status: frozen
migrations: true
branch: feat/jira-cohorte-bridge
created: 2026-12-10
depends_on: [jira-tickets, cohorte-native-v4, cohorte-watch-stream, notifications, sessions-sidebar]
reviewed_base:
reviewed_digest:
design_files:
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=349-35240 — Note · Jira × cohorte"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=346-33878 (light L67 349-35243) — 67 · Pick up — through cohorte"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=348-34332 (light L68 349-35410) — 68 · Ticket driven by cohorte"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=349-34495 (light L69 349-35624) — 69 · CP4 — accepted in Jira"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=349-34913 (light L70 349-35867) — 70 · Settings / Jira — with cohorte"
---

# Jira × cohorte — Jira is the business side, cohorte the developer side, Francois the seam

> **Status: frozen (2026-12-10)**, from Jira FRAN-28 (JI-1) for epic FRAN-26. Builds on
> `jira-tickets` (frozen the same day) and `cohorte-native-v4` (**in-review**). It also names
> `cohorte-watch-stream`, which is still a **draft**: this spec works with polling alone and
> only gets faster when the stream lands — nothing here depends on it. The link decision (key
> prefix in the cohorte title) is the epic's, checked against cohorte 4.2's code. Every FR names
> its JI-n ticket (§11).
>
> **Amended 2026-12-13 (FRAN-93, `jira-multi-account`, *MA*)**: several Jira accounts at once, built by MJ-9
> (FRAN-102). FR-3, FR-4 → MA FR-49 (a root is tested only against its own project's mappings, which gives the
> site; one key from two sites in one root links and writes nothing) · FR-16 → MA FR-50 (memory per site + key)
> · FR-20 → MA FR-51 (mirror and CP4 read and write with the ticket's connection, each with its own backoff) ·
> FR-22 → MA FR-52 (the switch stays global; the FR-12 / FR-21 stage table becomes one per connection). The
> prefix stays the whole link: there is still no side table. Consequences: MA §12.

## 1. Summary

When **Jira is connected and the project has cohorte ≥ 4.2**, a ticket can be worked *through
cohorte* instead of in a plain session. The split copies cohorte's company flow: **Jira is the
business side** (the ticket, CP0, CP4), **cohorte the developer side** (CP1 plan, autopilot, CP3
ship), and **Francois is the seam**. Francois files the cohorte ticket with the Jira key at the
head of its title, so cohorte's own id starts with that key — **the prefix is the whole link**.
While cohorte drives a ticket, Francois is its **only Jira writer**: it mirrors each cohorte
stage change to a Jira status (a table the user can edit), and switches off `jira-tickets`' own
Start / Hand back writes for it. At CP4, a requester moving the ticket in Jira becomes a
**proposal**; recording it stays a typed `yes`. When either side is missing, nothing changes:
the bridge is never imposed.

## 2. Goals & non-goals

- **Goals**
  - The **prefix join** Jira ↔ cohorte, both ways, with no side table (FR-1–FR-5).
  - **How to work it: A session | Through cohorte** in the picker (Figma 67): file the cohorte
    ticket from the Jira one, confirm the backlog move (`yes`), `take` it.
  - The **stage → status mirror** (FR-12–FR-18), one writer.
  - The **Ticket tab as checkpoints** (Figma 68) and **CP4 answered from Jira** (Figma 69).
  - **Settings › Jira › With cohorte** (Figma 70): the table and the four bridge switches.
- **Non-goals**
  - cohorte writing to Jira, or reading it. cohorte stays Jira-agnostic.
  - Pause / Cancel of a drive (that is `cohorte-drive-control`; mock 68's *Pause and Cancel live
    there (cohorte 4.3)* refers to it).
  - Reading or writing cohorte's state files (decision 2026-12-07: CLI only).
  - A mapping table between Jira keys and cohorte ids, on disk or anywhere.
  - Deciding anything for the user from a Jira status: a status is a signal, never a decision.
  - ~~Epics through the orchestrator.~~ Now `jira-epic-cohorte` (FRAN-103), built on FR-3, FR-8, FR-9 and
    FR-9b.

## 3. User stories / flows

1. **Through cohorte (67).** In the picker, ORB-412 is in `orbit`, which has cohorte 4.2.
   *How to work it* shows **A session** and **Through cohorte** (selected by default, switch FR-23).
   **BECOMES A COHORTE TICKET** previews the field mapping and the id `orb-412-oauth-state-lost-…`.
   **Take ORB-412 with the lead** (`⌘⏎`) files the ticket; the confirmation strip shows
   cohorte's own question (*Straight to the backlog, no CP0?*); you type `yes` ⏎; Francois runs
   `take`. The lead starts framing; Francois opens the host session `oauth-state-retry` (key chip, Ticket tab as checkpoints), whose Cohorte tab carries the lead's questions.
2. **Mirror (68).** CP1 approved → stage `framing`/`building` → Jira *In Progress*. The autopilot
   runs four rounds — Jira is not touched. CP3 ships → stage `pr` → *In Review* + a comment with
   the PR link. A manual move in Jira to *Blocked* is left alone until the next stage change.
3. **CP4 from Jira (69).** Stage `acceptance`; Léa (the reporter) moves ORB-412 to *Done* with a
   comment. NEEDS YOU shows *CP4 · Léa accepted in Jira — confirm*. The card leads with **It is
   what she asked for**; you click **Quote her comment** (optional), then the button; the strip
   runs `cohorte accept orb-412-… ok --note "<what you typed>"`; you type `yes`. cohorte marks it
   done; Francois writes nothing more.

## 4. Functional requirements

### 4.1 The link — JI-9 (FRAN-36)

- **FR-1 When the bridge is on.** For a ticket, the bridge applies iff Jira is `connected`, the
  ticket's Jira project is mapped (jira-tickets FR-8) to a Francois project whose cohorte
  detection is `detected` (cohorte-native-v4 FR-4/FR-5, `>=4.2.0 <5.0.0`), and Settings' bridge
  is enabled (FR-22). Otherwise every surface of this spec is absent and `jira-tickets` behaves
  unchanged.
- **FR-2 Normalised key.** `norm(key)` = the key lowercased with `_` → `-` (`ORB-412` →
  `orb-412`, `A_1-7` → `a-1-7`). Pure, unit-tested.
- **FR-3 Jira → cohorte.** The cohorte ticket for Jira key `K` is a ticket of the root whose `id`
  equals `norm(K)` or starts with `norm(K) + '-'`, **and** whose `title` starts with `K`
  (case-insensitive, exact key including `_`) followed by a space or the end. The title check
  breaks the ambiguity the normalisation creates (`A_1-2` vs `A-1` + "2 …" both give `a-1-2…`).
  Several matches ⇒ the most recently `updated` that is not `rejected`; the others are listed in
  the Ticket tab as *also filed as …*. cohorte's 48-char slug cut must never reach into the key:
  Francois refuses to file a ticket whose `norm(key)` is longer than 40 chars (`INVALID_INPUT`),
  so at least 7 chars of slug always follow the prefix.
- **FR-4 cohorte → Jira.** A cohorte ticket is linked to a Jira key iff its id matches
  `^<norm(P)>-(\d+)(-|$)` for a **mapped** project `P` **and** its title starts with
  `<P>-<n>` (as in FR-3). Unmapped projects are never tested. When two mapped projects match
  the id, the title decides; when the title matches neither, the ticket is unlinked.
- **FR-5 `ref` first (JI-13, FRAN-40, optional).** When a cohorte version exposes a `ref` field on
  a ticket and it holds a Jira key, that field wins over FR-3/FR-4. Absent field ⇒ the prefix
  rule. No behaviour depends on JI-13 landing.
- **FR-6 Where the link lives.** Links are **derived** on every cohorte `snapshot` /
  `ticket.changed` and every `jira_list` / `jira_get`, never stored as a table (decision
  §10.1). The only persisted bridge state is the mirror memory (FR-16), which is disposable.

### 4.2 Through cohorte — JI-9 (FRAN-36)

- **FR-7 Choice.** For a ticket where FR-1 holds, the New task detail pane (jira-tickets FR-24)
  gains **HOW TO WORK IT**: `A session` (*You drive it. Francois moves the ticket to In Progress
  now and hands it back at the end (63 → 65).*) | `Through cohorte` (*The lead frames it with you
  (CP1), the autopilot builds and reviews, you ship (CP3), <reporter> accepts (CP4). cohorte
  <version> · <project>.*). A ticket already linked (FR-3) shows its cohorte state line instead
  (*cohorte · autopilot · review round 1*, *cohorte · CP4 · waiting on Léa M.*) and **Open in the
  cohorte view**; it cannot be filed twice.
- **FR-8 Field mapping.** `jira_cohorteDraft { key, root }` returns the `ticket-create` action:
  - `title` = `"<KEY> <short name>"` — the modal's short session name (jira-tickets FR-24,
    default from the name template; mock 67: `ORB-412 OAuth state retry` → id
    `orb-412-oauth-state-retry`), one line, ≤ 120 chars;
  - `type` = `bug` for Jira *Bug*, else `feature`; the user may switch to `tech` in the preview;
  - `need` = first line `Jira <KEY> · <url>`, a blank line, then the description with the
    criteria section removed (jira-tickets FR-13/FR-14 rules, ≤ 8 KiB);
  - `criteria` = jira-tickets FR-13's list;
  - `requester` = the reporter's display name; `priority` = Highest/High → `high`, Medium →
    `medium`, Low/Lowest → `low`, absent → omitted;
  - **value** and **out of scope** stay empty (the lead asks for them at CP1).
  `requester` and `priority` are sent only if cohorte 4.2's `ticket create` accepts them as
  flags — **pinned by fixture in FRAN-36**; otherwise they are appended to `need` as
  `Requester: … · Priority: …` and the preview says so.
  The preview (**BECOMES A COHORTE TICKET**) shows each row `cohorte field ← Jira source` and the
  expected id (`norm(KEY)-<slug of summary>`, cut at 48 as cohorte does).
- **FR-9 Filing.** On **Take <KEY> with the lead** (`⌘⏎`), the frontend runs, in order, stopping at
  the first failure:
  1. `cohorte_act { action: ticket-create … }` (relayed, `--status validate`, cohorte-native-v4
     FR-11). The created id comes from the returned `CohorteActData.ticket` document — never from
     PTY output. It must satisfy FR-3; otherwise `JIRA_COHORTE_ID_MISMATCH` (the ticket stays in
     cohorte's `validate`, shown with **Open in cohorte**).
  2. With *A Jira ticket in To Do counts as validated* on (FR-23): `cohorte_confirm_start
     { decision: { kind: 'cp0', ticket: id, to: 'backlog' } }` — the existing person decision —
     shown as the modal's confirmation strip (*cohorte: "<its prompt>"* · input *type yes ⏎*). The
     user types; only their keystrokes reach the PTY (cohorte-native-v4 FR-15/FR-16). Exit ≠ 0 or
     Cancel ⇒ stop: the ticket stays in `validate` (CP0 in cohorte), the modal says so.
     Off ⇒ skip 2 and 3: the ticket waits in `validate` for CP0 in cohorte.
  3. `cohorte_act { action: { verb: 'take', ticket: id } }`.
  4. `jira_cohorteHost { ticket, root, cohorteId, sessionName }` (FR-9b).
  Then the modal closes on the host session. **No Jira write** happens at filing: the mirror
  (FR-12) moves the Jira status when cohorte's stage changes.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-4.)* For an epic the **core** runs the same
  steps, in another order and with no window open: 1 for every ticket when the plan is approved, 2
  still typed by the user in the interface, then 3 and 4 when the ticket's turn comes, after a `git
  fetch origin`. A ticket already filed is adopted instead of refused. The path of a single ticket,
  from the modal, is unchanged.
- **FR-9b Host session ("the lead opens here", 67/68).** cohorte runs the lead and the autopilot
  in its own processes; Francois gives the ticket a **host session** so it has a roster row, a
  header and a Ticket tab like any ticket. `jira_cohorteHost` creates, without a first turn and
  without any Jira write, an ordinary session with `ticket` (jira-tickets FR-19), the short name,
  `projectId` = the mapped project and `cwd` = its root (no worktree: cohorte owns the feature's
  worktree and branch); it creates the `TicketWork` record (jira-tickets FR-20). The host's
  cohorte linkage is the Jira link (FR-3), not cohorte-native-v4 FR-21's cwd/branch match, so its
  session panel's **Cohorte** tab shows the linked feature (lead questions, CP1, CP2, CP3 cards)
  — that is where the lead "opens". A ticket filed by hand in `cohorte ui` gets a host only when
  the user clicks **Add a session to <KEY>** on it. A host is a normal session: the user may talk
  to it (it runs in the main checkout, which the banner says).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-4.)* A host created for an epic also
  carries `parentId`, the orchestrator's id. It is created when the ticket is taken, not when it is
  filed.
- **FR-9c Host in the roster and header (68).** A host session's roster band follows its
  **cohorte feature**, not its own idle status: a waiting feature (cohorte-native-v4
  `CohorteWaiting.code` ∉ {`none`, `error`}) ⇒ NEEDS YOU with the ask (cohorte-native-v4 FR-35);
  a running drive ⇒ RUNNING; otherwise its own status. Its second line reads `cohorte · <stage> ·
  <drive state>` (*cohorte · review round 1 · autopilot*). Its header's second line reads
  `⑂ <feature.branch> / cohorte · <stage>`, and the SESSION tab carries a pinned line *cohorte
  drives <KEY> in its own worktree — Open in the cohorte view*. When the host itself runs a turn,
  its own state wins for the band.
- **FR-10 Start/Hand back off.** While a ticket is linked and its cohorte status is neither
  `done` nor `rejected` (and its feature not `abandoned`), `jira-tickets`' four writes are
  refused for it (`JiraWriteResult { outcome: 'skipped', reason: 'cohorte' }`), their lines are
  hidden in New task and Hand back, and *Hand back* is replaced by **Open in the cohorte view**.
  A plain session the user starts on that ticket still works, without writes.

### 4.3 One writer: the mirror — JI-10 (FRAN-37)

- **FR-11 Input.** The core subscribes in-process to cohorte-native-v4's diffed documents
  (`snapshot`, `ticket.changed`, `feature.changed`) — whatever drives them, the poller or
  `cohorte-watch-stream`. It never spawns cohorte for the bridge. Consequence, stated in
  Settings: **mirroring happens while Francois runs with that project open** (cohorte-native-v4
  FR-7).
- **FR-12 Stage.** A linked ticket's *stage* = its `CohorteTicket.status`, except that a feature
  in phase `abandoned` reads as `rejected`. Stage groups and defaults (editable, FR-21):

  | group | cohorte stages | Jira status (default) | also posts (default) |
  |---|---|---|---|
  | `intake` | `discussion` · `validate` | not mirrored | — |
  | `backlog` | `backlog` | `To Do` | — |
  | `working` | `framing` · `building` · `checkpoint` | `In Progress` | the CP1 plan, as a comment (**off**) |
  | `review` | `pr` | `In Review` | the PR link |
  | `acceptance` | `acceptance` | `Acceptance` | the acceptance note |
  | `done` | `done` | `Done` | — |
  | `rejected` | `rejected` · (phase `abandoned`) | `Won't Do` | the reason |

  The defaults are the epic's, as **names to look for**, never written blind: on first use the
  table preselects, per group, a workflow status whose name equals the English or the epic's
  French default case-insensitively (*To Do / À faire*, *In Progress / En cours*, *In Review / En
  revue*, *Acceptance / Recette*, *Done / Terminé*, *Won't Do / Abandonné*), else the only
  status of the matching category (todo / inProgress / done) when there is exactly one, else
  *not mirrored*. The user sees and saves the result (FR-21); the runtime uses only saved names
  (jira-tickets §10.10).
- **FR-13 Trigger.** A write is considered **only on a change of stage group** for a linked
  ticket. Autopilot rounds, CP2 questions and other changes inside one group never touch Jira.
- **FR-14 Write rule.** On a group change to a mirrored status `S`: read the issue's current
  status and transitions (jira-tickets FR-33); if current == `S` ⇒ skip (`already`); if no
  transition reaches `S` ⇒ skip (`notInWorkflow`) — **never guessed**; else transition. Then the
  group's *also posts* comment, if enabled and its source exists (FR-15). Results
  (`kind: 'mirrorTransition' | 'mirrorComment'`) go to the ticket's `TicketWork.lastWrites` —
  creating the record on first need for a ticket that has no host session — and a `mirror` event.
- **FR-15 Post sources.** PR link: `CohorteTicket.pr` / `CohorteFeature.pr`. Acceptance note and
  rejection reason: from the cohorte document that carries them (`feature.decisions` /
  `feature.error`, read tolerantly as cohorte-native-v4 does) — **pinned in FRAN-37**; absent ⇒
  nothing posted, never a made-up text. CP1 plan: `feature.plan` summary (≤ 4 KiB). Each comment
  is prefixed `cohorte · <stage>` and posted as the user.
- **FR-16 Mirror memory.** Per linked ticket, `{ lastGroup, lastMirroredStatus }` in
  `<appDataDir>/jira-bridge.json` — disposable: deleting it only means the next group change is
  treated as the first. On the first sight of a link (no memory) the core records the current
  group **without writing**. On load, a stored `lastGroup` that differs from the current one
  counts as one change (a stage passed while Francois was closed is caught up once, to the
  current group only — intermediate groups are not replayed).
- **FR-17 Don't fight.** If Jira's current status differs from `lastMirroredStatus` (someone
  moved it by hand), the mirror leaves it until the next group change; then FR-14 applies as
  usual.
- **FR-18 Writes are jira-tickets writes.** The mirror goes through `jira-tickets`' `writes.rs`
  with the write kinds `mirrorTransition` / `mirrorComment` — the FR-30 grep test still passes (only `writes.rs` calls the client). It is not a fifth kind of
  user-facing write: it is the replacement of Start/Hand back for a cohorte-driven ticket (FR-10),
  and each group can be switched to *not mirrored*.

### 4.4 Ticket tab as checkpoints, and CP4 from Jira — JI-11 (FRAN-38)

- **FR-19 Checkpoints tab (68).** For a linked ticket the Ticket tab header reads
  `<KEY> ⟵ <cohorte id>`. **CHECKPOINTS** (right column *Jira status*): CP0 Ticket (*Validated in
  Jira — no CP0 here* when FR-23 skipped it), CP1 Plan, Autopilot (*build ✓ · review round n ·
  then fix, verify*), CP3 Ship, CP4 Acceptance — each with its state glyph from the cohorte
  feature and the Jira status FR-12 maps it to. Then the line *cohorte drives this ticket;
  Francois mirrors it. … Francois's own Start and Hand back writes are off for <KEY>.*
  **CRITERIA · FROZEN SPEC**: the frozen spec's criteria (from `feature.plan`), each tagged with
  its origin (`<KEY>` when the text equals a Jira criterion, else `CP1`), read-only, with *Checked
  by review, proven at CP3 in the Definition of Done.* Footer: **Open in the cohorte view**.
- **FR-20 CP4 watch.** For each linked ticket in stage `acceptance`, and only then, the core
  polls Jira (`issue` + `changelog(since: acceptance entered)`) every **60 s** while the app
  runs and the project is open, ×4 when the window is hidden; it stops when the stage leaves
  `acceptance` (decision 2026-09-24: poll only what is visible-relevant and in progress).
  - A status change into category **done** whose changelog author is the **reporter** ⇒ a
    proposal `ok`.
  - A change back to category **todo / inProgress** by the reporter ⇒ a proposal `not-quite`.
  - The reporter's latest comment since acceptance began is attached to the proposal.
  - A change by anyone else ⇒ no proposal; the tab notes *moved to Done by X — not the requester*.
  - Proposals are memory-only and re-derived on the next poll after a restart.
- **FR-20b Attention.** A proposal puts the linked row in NEEDS YOU (*CP4 · Léa accepted in Jira —
  confirm* / *CP4 · Léa reopened it in Jira*) and notifies through the one trigger source
  (decision 2026-08-17) as cohorte-native-v4 FR-36 does for checkpoints.
- **FR-20c CP4 card (69).** The cohorte CP4 waiting card (cohorte-native-v4 FR-31) gains a header
  *CP4 · ACCEPTANCE — FROM JIRA*, *<reporter> moved <KEY> to <status> in Jira*, the reporter's
  comment (quoted, read-only), and the line *cohorte asks the requester whether this is what she
  asked for. She answered in Jira; Francois only proposes the answer — recording it is yours.* The
  proposed verdict's button comes first (**It is what she asked for** / **Not quite…**). A **note**
  field is **empty**; **Quote <reporter>'s comment** inserts `"<comment>" — <reporter> in Jira
  (<KEY>)` into it, editable (§10.3). The verdict button runs `cohorte_confirm_start { decision:
  { kind: 'accept', ticket, verdict, note? } }`; the strip shows the command and *Record CP4 as
  <verdict>? Type yes*. A Jira status never runs anything by itself.

### 4.5 Settings › Jira › With cohorte — JI-12 (FRAN-39)

- **FR-21 Table.** Shown on the Jira page (jira-tickets FR-6) when at least one mapped project
  has cohorte `detected`. Intro text per Figma 70. One row per FR-12 group: the cohorte stages
  (mono), a **status dropdown** (`not mirrored` + the union of status names of the mapped
  projects' workflows, from jira-tickets' `jira_project_statuses`), and *also posts* with its switch where the
  group has one. A name missing from one project's workflow is marked *not in <KEY>* in the
  dropdown and skipped there at runtime (FR-14). Footer: *Many stages, one status: Francois
  writes Jira only when the mapped status actually changes — the autopilot's rounds never touch
  it. A status your workflow does not have is skipped, never guessed.*
- **FR-22 Bridge switch.** The section header carries one switch (default on) disabling the whole
  bridge (FR-1); off ⇒ cohorte projects behave like any other in the picker.
- **FR-23 Switches.** *A Jira ticket in To Do counts as validated* (on — FR-9 step 2) · *Offer
  "Through cohorte" first in Pick up a ticket* (on — FR-7 default) · *Turn Done / Reopened in
  Jira into a CP4 proposal* (on — FR-20) · *Post the CP1 plan on the ticket* (off — FR-12).
  The four writes section gets the line *Off for tickets cohorte drives — see With cohorte.*

## 5. API contract

Same domain **`jira`**; file `contract/jira-cohorte-bridge.ts`; events on `francois://jira/event`
(the union in `jira-tickets.ts` is extended in place, never a second listener).

```ts
// contract/jira-cohorte-bridge.ts
import type { JiraIssueId, JiraKey, SessionMeta, TicketRef } from './common';
import type { JiraWriteResult } from './jira-tickets';
import type { CohorteAction, CohorteTicketStatus } from './cohorte-native-v4';

export type StageGroup = 'intake' | 'backlog' | 'working' | 'review' | 'acceptance' | 'done' | 'rejected';

export interface StageMapping {
  group: StageGroup;
  status: string | null;          // null = not mirrored; default per FR-12
  post?: boolean;                 // groups with an "also posts": working(false) review acceptance rejected(true)
}

export interface JiraCohorteSettings {
  enabled: boolean;               // FR-22, default true
  stages: StageMapping[];         // exactly one per group
  todoCountsAsValidated: boolean; // default true
  offerCohorteFirst: boolean;     // default true
  cp4FromJira: boolean;           // default true
}

export interface JiraCohorteLink {
  ticketId: JiraIssueId;
  key: JiraKey;
  root: string;                   // cohorte root
  cohorteId: string;
  via: 'prefix' | 'ref';          // FR-3/FR-4 or FR-5
  status: CohorteTicketStatus;
  group: StageGroup;
  others: string[];               // also filed as … (FR-3)
}

export interface Cp4Proposal {
  ticketId: JiraIssueId;
  key: JiraKey;
  cohorteId: string;
  root: string;
  verdict: 'ok' | 'not-quite';
  movedTo: string;                // Jira status name
  by: { accountId: string; displayName: string };
  at: number;
  comment?: { body: string; at: number };
}

// ---- requests ----
export interface CohorteDraftInput { key: JiraKey; root: string }
export interface CohorteDraftData {
  action: Extract<CohorteAction, { verb: 'ticket-create' }>;
  expectedId: string;             // norm(key)-slug, cut at 48 (FR-8)
  folded: ('requester' | 'priority')[]; // sent inside need because 4.2 lacks the flag
}
export interface LinksInput { root?: string }            // omit = every root
export interface CohorteHostInput {
  ticket: TicketRef;              // from the modal's jira_get
  root: string;
  cohorteId: string;              // must satisfy FR-3 for ticket.key
  sessionName: string;            // the short name, 1..60
}
// Status names for the table come from jira-tickets' francois:jira:projectStatuses.

export type JiraCohorteErrorCode =
  | 'JIRA_COHORTE_ID_MISMATCH'     // created id does not carry the key prefix (FR-9.1)
  | 'JIRA_COHORTE_ALREADY_FILED';  // a linked cohorte ticket exists (FR-7)
```

**Edits in place, never redefined.**

- `contract/jira-tickets.ts`: `JiraEvent` gains
  `| { type: 'link.update'; links: JiraCohorteLink[] }`
  `| { type: 'mirror'; ticketId: JiraIssueId; group: StageGroup; writes: JiraWriteResult[] }`
  `| { type: 'cp4.proposal'; proposal: Cp4Proposal | null; ticketId: JiraIssueId }`;
  `JiraWriteResult.reason` gains `'cohorte'` (FR-10); `JiraWriteKind` gains
  `'mirrorTransition' | 'mirrorComment'` (FR-14/FR-18) — the only caller kinds besides the four
  user writes that `writes.rs` accepts.
- `contract/cohorte-native-v4.ts`: `CohortePersonDecision` `accept` gains `note?: string` (≤ 8 KiB,
  the user's own text, cohorte-native-v4 FR-12 sanitising; passed as one `--note=<text>` argv
  element). `CohorteAction` `ticket-create` gains `requester?: string` and `priority?: 'high' |
  'medium' | 'low'` **only if** FRAN-36's fixture shows cohorte 4.2 accepts them (FR-8).
- `contract/error-code.ts`: `JiraCohorteErrorCode` joins `ErrorCode`.

| Channel | Tauri command | Payload → data | Errors |
|---|---|---|---|
| `francois:jira:cohorteSettings` | `jira_cohorte_settings` | `void` → `JiraCohorteSettings` | `INTERNAL` |
| `francois:jira:saveCohorteSettings` | `jira_save_cohorte_settings` | `JiraCohorteSettings` → `JiraCohorteSettings` | `INVALID_INPUT { field }` |
| `francois:jira:cohorteDraft` | `jira_cohorte_draft` | `CohorteDraftInput` → `CohorteDraftData` | `JIRA_TICKET_NOT_FOUND`, `JIRA_PROJECT_NOT_MAPPED`, `COHORTE_NOT_DETECTED`, `JIRA_COHORTE_ALREADY_FILED`, `INVALID_INPUT` |
| `francois:jira:cohorteHost` | `jira_cohorte_host` | `CohorteHostInput` → `SessionMeta` | `INVALID_INPUT { field }`, `JIRA_PROJECT_NOT_MAPPED`, `JIRA_COHORTE_ID_MISMATCH`, every `session_create` error |
| `francois:jira:links` | `jira_links` | `LinksInput` → `JiraCohorteLink[]` | — |
| `francois:jira:cp4Proposals` | `jira_cp4_proposals` | `void` → `Cp4Proposal[]` | — |

Filing itself uses the existing `cohorte_act` / `cohorte_confirm_start` / `cohorte_confirm_input`
commands — the bridge adds no second way to drive cohorte. `JiraCohorteSettings` is stored under
a `cohorte` key of `jira.json` (decision 2026-08-17), read and written only by these two verbs.

## 6. Data & state

- **Core, persisted**: `jira.json` › `cohorte` (settings); `jira-bridge.json` (mirror memory,
  FR-16, disposable). **Memory only**: links (derived), CP4 proposals, the CP4 watch timers.
- **Frontend**: `jiraStore` gains `links` and `cp4` maps, fed by `link.update` / `cp4.proposal`
  through the one router; the cohorte store is unchanged and read for stages/checkpoints.
- **Derived**: the picker's *How to work it* availability (FR-1), the roster attention for CP4
  proposals, the Ticket tab's checkpoint list.

## 7. Edge cases & errors

| Case | Behaviour |
|---|---|
| **Project not mapped** | Never tested for links (FR-4); no *Through cohorte*; its cohorte tickets stay plain cohorte tickets. |
| **Status absent from the workflow** | Mirror skips with `notInWorkflow`, never guessed (FR-14); Settings marks the name *not in <KEY>*. |
| **Jira unreachable** | Mirror write `failed` (`JIRA_UNREACHABLE`) recorded; `lastGroup` is **not** advanced, so the next poll after recovery retries the same group change once. CP4 watch backs off ×2 to 10 min. Filing is cohorte-only and unaffected. |
| **Ticket deleted in Jira** | Link still derived from cohorte's side (key in id/title) but every Jira read → `JIRA_TICKET_NOT_FOUND`; mirror and CP4 watch stop for it; the tab says so. cohorte is untouched. |
| **Ticket moved to another project** | The cohorte id keeps the old key's prefix; the link is resolved through jira-tickets' moved-key handling (`movedTo`): writes target the issue id. If the new project is unmapped, the bridge stops for it (*moved to an unmapped project*). |
| **Key with digits or `_`** | `norm` lowercases and turns `_` into `-`; the title check (FR-3/FR-4) disambiguates `A_1-2` from `A-1` + "2…". Unit-tested both ways. |
| cohorte ticket created by hand in `cohorte ui` | Linked iff its title starts with the key (FR-3); mirroring starts on the next group change (FR-16 first sight = no write). |
| Two cohorte tickets for one key | FR-3 picks the most recent non-rejected; *also filed as …*. |
| cohorte id collision suffix (`orb-412-x-2`) | Still matches the prefix; title check confirms. |
| User cancels the `yes` strip | Ticket stays `validate`; no `take`; modal says *Filed in cohorte, waiting for CP0 there.* |
| cohorte driven elsewhere at `take` | `COHORTE_DRIVEN_ELSEWHERE` shown in the modal; the ticket stays in backlog. |
| Requester moves to Done before stage `acceptance` | Not watched (FR-20); the manual move is left alone (FR-17). |
| Francois closed during several stage changes | One catch-up write to the current group on load (FR-16). |
| cohorte < 4.2 / ≥ 5 / missing | FR-1 false: no bridge surfaces. |

## 8. Design brief

Figma 67–70 with their light twins (`L67`–`L70`) and the note `349:35240` are authoritative.

> full brief: specs/design/jira-tickets.md (§Jira × cohorte)

Corrections to the mocks (§10.4): version strings say the detected version (mocks show *4.3*);
the 69 strip's pre-filled `--note "Accepted in Jira by Léa M. (ORB-412 → Done)"` becomes an
empty note with **Quote her comment**.

## 9. Acceptance criteria

- [ ] `norm`, FR-3 and FR-4 link `ORB-412` ↔ `orb-412-oauth…`, `A_1-7` ↔ `a-1-7-…` (title `A_1-7 …`), refuse `a-1-2-…` titled `A-1 2 …` as `A_1-2`, and never test an unmapped project. (FR-2–FR-4) — JI-9
- [ ] *Through cohorte* appears only when Jira is connected, the project mapped, cohorte detected and the bridge on. (FR-1, FR-7, FR-22) — JI-9
- [ ] Filing runs `ticket create` (relayed) → the CP0 strip where only typed keys reach the PTY → `take`; the id comes from the create document; a mismatched id stops with `JIRA_COHORTE_ID_MISMATCH`. (FR-8, FR-9) — JI-9
- [ ] While linked and active, jira-tickets' writes are `skipped: cohorte` and hidden. (FR-10) — JI-9
- [ ] After `take`, a host session with `ticket` exists (no first turn, no Jira write); its roster band follows the cohorte feature (waiting ⇒ NEEDS YOU, driving ⇒ RUNNING) and its Cohorte tab shows the lead's cards. (FR-9b, FR-9c) — JI-9
- [ ] A group change writes once; autopilot rounds write nothing; equal or missing status skips; a manual move is not reverted; first sight records without writing. (FR-12–FR-17) — JI-10
- [ ] The Ticket tab shows the five checkpoints with their mapped Jira status and the frozen-spec criteria tagged by origin. (FR-19) — JI-11
- [ ] A reporter's move to Done during `acceptance` yields an `ok` proposal in NEEDS YOU; anyone else's yields none; the note field starts empty and only **Quote** fills it; recording needs a typed `yes`. (FR-20–FR-20c) — JI-11
- [ ] Settings › With cohorte edits the table and four switches, persisted in `jira.json`. (FR-21–FR-23) — JI-12

## 10. Decisions (settled 2026-12-10, at the freeze)

1. **The key prefix is the whole link** (the epic's decision, checked in cohorte 4.2: id =
   `slug(title, 48)`, immutable, no external-ref field, unknown front-matter keys lost). Plus a
   **title check** to resolve the `_` → `-` ambiguity, and a `ref` field preferred if cohorte
   ever ships one (JI-13).
2. **Filing reuses the existing person decision** `cp0 → backlog` behind the confirmation strip
   rather than a new `CohortePersonDecision`: cohorte 4.2's relayed `ticket create` is
   `--status validate` only, and the backlog move is the person-only step the epic describes.
3. **CP4 notes are never pre-filled.** The mock 69 note (*Accepted in Jira by Léa M.…*) would
   be Francois writing the developer's validation, against decision 2026-12-07. The requester's
   comment enters the note only through **Quote**, attributed and editable.
4. **Version wording**: the bridge needs cohorte ≥ 4.2 (the epic); mocks 67/68 say *4.3*, which
   is only where Pause/Cancel (`cohorte-drive-control`) live. UI strings show the detected version.
5. **Rejected and abandoned share one group** (mock 70's `rejected · abandoned`): `abandoned` is
   a feature phase, not a `CohorteTicketStatus`, so FR-12 reads it from the feature.
6. **A host session carries a cohorte-driven ticket** (FR-9b): the roster, header and Ticket tab of 68 need a session, and cohorte runs its agents outside Francois. The host lives in the main checkout without a first turn; 68's transcript of cohorte's review round is shown in the cohorte view (Agent output), not replayed into the host's transcript — a correction to the mock.
7. **The mirror is not a fifth write kind for the user.** It replaces Start/Hand back for a
   cohorte-driven ticket (FR-10/FR-18), so the four-writes promise of `jira-tickets` stands.

## 11. Traceability — FR → frame → ticket → test

| FR | Frame | Ticket | Test |
|---|---|---|---|
| FR-1–FR-6 | 67, 70 (intro) | JI-9 FRAN-36 | core: `norm`, link both ways, ambiguity, unmapped never tested |
| FR-7–FR-10 (incl. FR-9b/9c) | 67, 68 (roster, header) | JI-9 FRAN-36 | core: draft mapping, priority map, folding, host creation (no turn, no write, TicketWork); front: filing sequence stops on failure; writes `skipped: cohorte`; host band follows the feature |
| FR-11–FR-18 | 68, 70 (table) | JI-10 FRAN-37 | core: group changes vs rounds, skip rules, don't-fight, first-sight, catch-up, grep test includes `mirror` |
| FR-19–FR-20c | 68, 69 | JI-11 FRAN-38 | core: CP4 proposal from changelog author, stop on stage exit; front: empty note + Quote, attention row |
| FR-21–FR-23 | 70 | JI-12 FRAN-39 | core: settings validation (one mapping per group); front: dropdown marks *not in <KEY>* |
| FR-5 | — | JI-13 FRAN-40 (optional, upstream) | core: `ref` wins when present |

## Rollback

`migrations: true` (persisted shapes change; no database).

- **Added**: `jira.json` › `cohorte`; `jira-bridge.json`; optional `note` on the `accept`
  decision payload (not persisted).
- **Revert**: revert the merge commit; older builds ignore the extra key and file.
- **Lost**: bridge settings and mirror memory. cohorte tickets keep their ids and Jira keeps its
  statuses; nothing is written by a revert.
- **Down step on a dev profile**: quit, delete `jira-bridge.json`, remove the `cohorte` key.

## Remediation

(Empty until a review returns findings.)

## Build notes — JI-9 (FRAN-36), 2026-12-11

Read by JI-12 (FRAN-39), JI-10 (FRAN-37) and JI-11 (FRAN-38), stacked on this layer.

1. **Pinned against cohorte 4.2.0** (`src-tauri/src/cohorte/fixtures/v4.2.0/ticket-create-jira*.json`,
   captured in a throwaway repo): `ticket create --title "ORB-412 OAuth state retry" … --status validate`
   gives id `orb-412-oauth-state-retry`, keeps the title verbatim, and a second filing of the same
   title gives `…-2`; `A_1-7 Under score key` → `a-1-7-under-score-key`. 4.2.0 **accepts
   `--requester` and `--priority`**, so `ticket-create` carries both as flags and
   `CohorteDraftData.folded` is always empty on 4.2.0. `need` stays `--need` (one argv element, ≤ 8 KiB);
   `--body-file` is not used — it would put ticket text on disk (jira-tickets FR-39).
2. **Seams.** `jira/link.rs` is pure and takes plain `Candidate { id, title, status, updated, jira_ref }`.
   The "driven by cohorte" query is `jira::bridge::driven_by_cohorte(app, settings, key)` (and
   `link_for` for an inactive link too); it reads the cohorte caches only through
   `cohorte::view_for_dir` (`RootView`: root, CLI version, tickets, ticket id → feature phase) —
   never spawns, never calls Jira. `cohorte` names no `jira`; `session` names no `cohorte`
   (`validate_host_in_app` lives in `jira::bridge`).
3. **FR-5 hook.** `Candidate::jira_ref` / `refOf` (TS) are always `None` / `null`: cohorte 4.2.0 has no
   `ref`. When JI-13 lands, read it in `cohorte::documents::parse_ticket` behind a schema check and
   fill it in `bridge::candidates`; `link.rs` already gives it priority both ways.
4. **Settings (for JI-12).** `JiraCohorteSettings` is read from `jira.json` › `cohorte` with defaults
   (`bridge::load_cohorte_settings`, never fails); stage statuses default to **not mirrored** (FR-12's
   names are only looked for at the first save). Only `jira_cohorte_settings` (read) exists.
   **JI-12 must keep `jira_save_settings` from dropping the `cohorte` key** — `JiraSettings` does
   not model it, and `settings::save_settings` rewrites the whole file.
5. **`jira_links` and the `link.update` event are not built.** The frontend derives links live from
   the cohorte store with `src/lib/cohorte-jira-link.ts`, a mirror of `link.rs` tested on the same
   vectors. JI-10's in-process subscription is the natural place for `link.update`.
6. **`CohorteDraftInput.name?`** (additive): the modal's short name. The modal itself fetches the
   draft once per ticket and overrides `action.title` with `cohorteTitle(key, name)` as edited.
7. **Filing (FR-9)** is `through-cohorte.ts::fileThroughCohorte` over injected steps; the CP0 strip is
   the existing `ConfirmStrip` (rendered above the modal footer) and the run waits on its PTY exit
   by `confirmId` (`awaitConfirmExit`). While a run is in progress the pane is latched in the filing
   layout (`filingView`) and the picker's keys go to the strip. A run whose modal was closed stops
   before `take` / host. With *To Do counts as validated* off, the host is still opened.
8. **Linkage (FR-9b/9c).** `linkedFeature(session, root, ticketLink)` links a Jira-ticket session
   through its key **only when the bridge is on** (`settings.enabled && cohorte.enabled`); the roster's
   RUNNING override (`rosterModel().driving` → `groupSessionsByState(…, forceRunning)`) applies only
   to sessions linked that way, and only over an idle own state.
9. **FR-10.** Start / hand-back writes return `skipped / cohorte` in the core
   (`writes::start_skipped_for_cohorte`, `hand_back_skipped_for_cohorte`) while the link is active;
   the start write row is hidden and the Ticket tab footer reads **Open in the cohorte view**.
10. **Not built in JI-9:** the roster's second line `cohorte · <stage> · <drive>`, the header's
    second line and the SESSION tab's pinned line (FR-9c), and **Add a session to <KEY>** for a
    ticket filed by hand in `cohorte ui` (FR-9b). The rest of FR-9c (band) and FR-9b (host) is built.
11. **Open question — the ticket's "nothing is created without the typed yes".** Per FR-9/§10.2 the
    relayed `ticket create --status validate` runs on ⌘⏎ (no `yes`); only the move to the backlog
    (and so `take`) waits for the typed `yes`. A cancelled strip leaves a `validate` ticket in cohorte
    (the modal says so). Making creation itself wait on `yes` would need cohorte's person-only
    *create to the backlog* through the confirmation PTY — a new `CohortePersonDecision`.

## Build notes — JI-12 (FRAN-39), 2026-12-11

1. **Model + accessors** live in `src-tauri/src/jira/bridge_settings.rs` (re-exported from `bridge`).
   JI-10/JI-11 read a value fresh from disk (`commands::cohorte_settings(app)`) and ask it one
   question each: `bridge_enabled()`, `status_for(group)`, `posts(group)`,
   `todo_counts_as_validated()`, `offer_cohorte_first()`, `cp4_from_jira()`, `posts_cp1_plan()`.
   Every read is `normalised()`: seven rows in FR-12 order, blank ⇒ not mirrored, `post` only on
   working / review / acceptance / rejected.
2. **`jira_save_cohorte_settings { settings }`** validates (exactly one row per group → else
   `INVALID_INPUT { field: 'stages' }`; status trimmed, ≤ 255, no control chars; the same status on
   several groups is fine) and writes **only** `jira.json` › `cohorte` — no Jira call, no event, no
   `jira-bridge.json`. That is how a new table applies from the next stage change without rewriting
   the past (unit-tested). Both `jira.json` writers now go through `settings.rs` under one lock, and
   `jira_save_settings` keeps the `cohorte` key (JI-9 note 4 closed; tested both orders).
3. **`tableSaved`** (additive on `JiraCohorteSettings`): the contract could not tell *never saved*
   from *saved all not mirrored*. Settings preselects the table (FR-12: EN/FR name, case-insensitive,
   the workflow's casing kept; else the only status of the category, for backlog / working / done
   only) and **shows** it as a draft once the mapped workflows' names are known — opening the page
   never saves it (ship review B1: a mount-time save armed the mirror with no user action). The
   user saves it with **Save stage map**, or by editing a row on the draft; either sets
   `tableSaved`, and the core never clears it. Status names are those `jira_project_statuses` has seen (jira-tickets build note
   JI-3/1), so a project with no recent issue offers none until it has some.
4. **Also posts.** Frame 70 draws the column as text; FR-21 asks for a switch where the group has
   one. Built: review / acceptance / rejected carry a switch in the row; working's is the fourth
   switch *Post the CP1 plan on the ticket* (`stages[working].post`, no separate field) and its
   row reads *(on)/(off)*.
5. **Visibility.** The section shows iff a **mapped** project's root is cohorte `detected` (the page
   detects mapped roots itself via `cohorte_detect` + the cohorte store), whatever the bridge switch
   says — the switch lives in the section header (FR-22). Off ⇒ the table and switches fold to one
   line. Without cohorte the page is JI-3's, and the writes section's *Off for tickets cohorte
   drives — see With cohorte.* appears only with the section.
6. **Copy corrections**: the intro names the detected version and the mapped projects; a name absent
   from a project's workflow reads *<name> — not in <KEY>*; the footer adds FR-11's *mirroring happens
   while Francois runs with that project open*. Not checked in a running app — the frame is matched
   with tokens only (both themes).

## Build notes — JI-10 (FRAN-37), 2026-12-11

1. **Where it lives.** `src-tauri/src/jira/mirror.rs` (pure engine + the app glue's listener/thread),
   tests in `mirror_tests.rs`; the per-root pass is `commands::mirror_root`; the two writes are
   `writes::mirror_transition` / `writes::mirror_comment` (the FR-30 grep test still passes).
   `mirror::start` runs once from `.setup()`.
2. **Input (FR-11).** An in-process Tauri listener on `francois://cohorte/event` (`snapshot`,
   `ticket.changed`, `ticket.removed`, `feature.changed`) queues the event's root; a `jira-mirror`
   thread reads the kept documents through `cohorte::view_for_dir` — no spawn, and `cohorte` still
   names no `jira`. `RootView` gained `features` (ticket id → `Feature`) for FR-15's sources.
3. **Trigger, stated exactly.** A pass acts on a linked ticket only when its stage group differs from
   the memory's `lastGroup`, and **transitions only when the group's saved status differs from
   `lastMirroredStatus`** — Settings' footer promise (*writes only when the mapped status actually
   changes*). So two groups mapped to one status never re-assert it over a manual move (FR-17).
4. **Never backward (additive reason).** `JiraWriteResult.reason` gains `'backward'`: when Jira's
   current status is one the saved table maps to a **later** group than the target, the transition is
   skipped. This is what keeps the start-up catch-up (FR-16) forward-only, and also a CP4 *not quite*
   (acceptance → building) from pulling a ticket back to *In Progress*; a status the table does not
   name (*Blocked*) is not ahead of anything, so the next change applies as usual. Group ranks:
   intake < backlog < working < review < acceptance < done = rejected.
5. **FR-15 sources, pinned against cohorte 4.2.0's own code** (`flow.onAcceptanceEnd`,
   `flow.checkpoint`): the acceptance note is the **ticket** document's `acceptance.summary`
   (`Ticket.acceptance`, `#[serde(skip)]` — not on the wire); the rejection reason is the words after
   `": "` in the rationale of the feature's last `chosen: "abandon"` decision (`typed at a terminal:
   <words>`). A CP0 reject records no reason, so nothing is posted. The CP1 plan is `plan.summary`
   (≤ 4 KiB). Bodies: `cohorte · <stage>\n\n<text>` (`Pull request: <url>` for `pr`).
6. **No double comment.** Before posting, `mirror_comment` reads the newest 100 comments and skips
   (`already`) one whose text equals the body, whitespace ignored (ADF paragraphs / hard breaks read
   back equal). A transition re-run reads `already`. Unreadable comments ⇒ `failed`, never a blind post.
7. **Owed comment (decision against FR-13's letter).** cohorte 4.2 writes the CP1 plan *after* `take`
   (`plan: null` in `take.json` / `status-framing.json`) and a PR link can land a poll after `pr`, so a
   comment whose group is entered before its source exists is remembered (`commentOwed` in the memo)
   and posted once the source appears **while the group holds** — still duplicate-checked; rounds
   without a new source stay silent. No transition is ever made inside a group.
8. **Failures (§7).** Only `JIRA_UNREACHABLE` / `JIRA_NOT_CONNECTED` are queued: the memory keeps the
   change and the root is replayed every 60 s (on a deadline, so a busy root's events never starve
   it) until Jira answers; a done transition with a failed comment replays as `already` + the comment.
   Any other failure (ticket deleted, write refused) is recorded `failed` once and the mirror moves on.
   The memo keeps the issue id once read (`issueId`), and the glue falls back to the `TicketWork` for
   the key, so a failure before Jira answered still reaches `lastWrites` and the `mirror` event.
   cohorte is never waited on.
9. **Off means off.** Jira off or the bridge switch off ⇒ no call, no write, memory untouched (turning
   it back on catches up once, forward-only). A group set to *not mirrored* advances the memory with no
   call. An unlinked cohorte ticket (no mapped key, or a title without the key) is never resolved, so
   it costs no Jira call; first sight records without any call.
10. **Results.** `JiraWriteKind` gains `mirrorTransition` / `mirrorComment`; results land in the
   ticket's `TicketWork.lastWrites` (record created without a session on first need,
   `WorkStore::record_mirror_writes`) + `work.update`, and the spec's `{ type: 'mirror', ticketId,
   group, writes }` event (the ticket text says `mirror.update`; the frozen contract name is kept).
   `jiraStore.mirror` keeps the last one per issue id; no UI reads it yet (JI-11's Ticket tab will).
11. **Not built here:** `jira_links` / `link.update` (the frontend still derives links, JI-9 note 5).
    Memory is keyed by Jira key; a key moved to another project (§7) keeps mirroring under the old key
    only while the old project stays mapped. The mirror does not consult FR-1's `connected` state — a
    signed-out Jira simply fails as `JIRA_NOT_CONNECTED` and is replayed. Lost memory is first sight
    (no write), per FR-16, rather than a Jira-read reconstruction. The in-process listener
    (`listen_any` on the cohorte channel) is not exercised by a test (no tauri `test` feature) — not
    checked in a running app.

## Build notes — JI-11 (FRAN-38), 2026-12-11

1. **Where it lives.** `src-tauri/src/jira/cp4.rs` (pure reading + the watch's cadence/memory, the
   `jira-cp4` thread), tests in `cp4_tests.rs`; the app glue is `commands::cp4_tick` /
   `jira_cp4_proposals`. `cp4::start` runs once from `.setup()`, beside `mirror::start`. The switch is
   read through the JI-12 accessor (`cp4_from_jira()`), fresh each tick, with Jira's and the bridge's.
2. **Watched = linked + `acceptance`, nothing else.** Each 5 s tick reads cohorte's kept documents
   (`view_for_dir`, no spawn) and calls Jira only for a linked ticket whose stage group is
   `acceptance` **and** whose reading is due (60 s, ×4 with every window hidden — the cohorte poller's
   `window_hidden`, now shared). Unreachable / signed out ⇒ ×2 up to 10 min; any other read failure
   (ticket deleted) ⇒ the watch stops for it and withdraws what it held.
3. **Since when — pinned in cohorte 4.2.0** (`ui/dist-server/server/flow.js`, `onAcceptanceEnd`):
   `setTicket(…, { status: 'acceptance', acceptance: { …note, at: now() } })`, so acceptance began at
   `ticket.acceptance.at` (core-only `Ticket.acceptance_at`); without a note stamp, the ticket's
   `updated`. Both come from cohorte's documents, so after a restart the same proposal is re-derived.
4. **Reading.** `issue` + `changelog(issueId, since)` + the newest 20 comments. The **latest status
   move since acceptance began** counts, and only while Jira still sits where it put it (its name =
   the issue's current status; the category is the issue's). Author = the issue's **reporter** (by
   account id) ⇒ `done` category → `ok`, `todo`/`inProgress` → `not-quite`; anyone else ⇒ no
   proposal, a `Cp4OtherMove` note (*moved to Done by X — not the requester*). A move **into the
   saved acceptance status** is never a signal — that is the mirror's own transition, authored by
   the user (who may be the reporter). The reporter's latest comment since then rides along as text.
   Client additions: `ChangelogEntry.author` (the history's author), `Comment.author_id`.
5. **Once per change.** The watch keeps the last reading per key and emits `cp4.proposal` only when it
   differs (a new move, or a new reporter comment on the same move — the frontend notifies once per
   move, keyed on `at` + verdict). A first reading that says nothing emits nothing. Leaving
   `acceptance`, the switch going off, or the ticket disappearing emits one withdrawal
   (`proposal: null`). Contract, additive: `Cp4OtherMove`, `Cp4State`, `otherMove?` on the event;
   `jira_cp4_proposals` answers `Cp4State[]` from a snapshot taken after each pass (never waits on
   Jira).
6. **Never a decision.** `cp4.rs` calls no Jira write (FR-30 grep holds) and no cohorte command, and
   writes no file. CP4 is recorded only by `cohorte_confirm_start { kind: 'accept', ticket, verdict,
   note? }` behind the typed `yes`. `accept` gained `note?` — pinned against cohorte 4.2.0's
   `accept <ticket> ok|not-quite [--note TEXT]`: one `--note=<text>` argv element (FR-12 sanitising,
   ≤ 8 KiB), **none when blank**, so the argv without a note is exactly the old one; the strip shows
   `cohorte accept <id> <verdict> --note "<text>"`.
7. **Event key (additive).** `cp4.proposal` also carries `key`, so a withdrawal names the ticket
   without the store guessing it.
8. **Frontend.** `jiraStore.cp4` (initial `jira_cp4_proposals` + the one jira event router);
   `features/jira/cp4.ts` notifies **once per move** (ticket + `at` + verdict) through the existing
   cohorte attention path — a later comment, a withdrawal or a proposal held at startup never
   re-notifies. NEEDS YOU line *CP4 · <first name> accepted in Jira — confirm* / *… reopened it in
   Jira*. CP4 card (`cp4-jira-card.ts`, `Cp4FromJira.tsx`): proposed verdict first, **note starts
   empty**, **Quote** fills or appends (either verdict), `note` sent only when non-blank, strip *Record
   CP4 as accepted / not quite? Type yes*. The card shows wherever a proposal is held (Cohorte panel,
   feature view), not only on a `cp4` waiting entry — no 4.2 fixture shows `waiting` at acceptance.
   Checkpoints tab (`ticket-checkpoints.ts`, `TicketCheckpoints.tsx`): five rows, Jira column per
   frame 68 (CP0 → backlog status, CP1 → working, Autopilot `—`, CP3 → review, CP4 → **done**
   status), criteria from `feature.plan.criteria` tagged `<KEY>`/`CP1` (fallback: the cohorte
   ticket's criteria, labelled so). Roster second line, header second line and the SESSION pinned
   line (JI-9 note 10) are built (`host-line.ts`, `HostPinnedLine.tsx`).
9. **Open.** (a) The ticket says *Not quite* takes the reporter's comment as the note; frozen FR-20c /
   §10.3 say the note starts empty and only **Quote** fills it — the spec is followed. (b) Stage /
   drive wording on the roster and Autopilot row is the builder's reading, not pinned to a fixture.
   (c) Frame 69's header pill *CP4 · waiting on you* is not built. (d) Matched against dark frames 68
   / 69 with tokens only (light follows the tokens); not checked in a running app.
