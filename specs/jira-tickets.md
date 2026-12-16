---
id: jira-tickets
feature_id: jira-tickets
title: Jira tickets — work a ticket, not a session
status: frozen
migrations: true
branch: feat/jira-tickets
created: 2026-12-10
depends_on: [session-engine, sessions-sidebar, session-settings-sheet, session-worktree, github-page, projects, durable-sessions, orchestrator, attach-to-worktree, gitlab-integration]
reviewed_base:
reviewed_digest:
design_files:
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=338-32120 — Note · Jira tickets"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=338-32123 (light L63 343-33101) — 63 · Pick up a ticket"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=338-32256 (light L64 343-33251) — 64 · Session working a ticket"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=342-32800 (light L65 343-33464) — 65 · Hand back"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=338-32331 (light L66 343-33728) — 66 · Settings / Jira"
---

# Jira tickets — work a ticket, not a session

> **Status: frozen (2026-12-10)**, from Jira FRAN-28 (JI-1) for epic FRAN-26. Every FR names the
> JI-n ticket that builds it (§11). The transport (decision 1 of the epic) is settled by the
> parallel spike JI-0 (FRAN-27): this spec is written against the `JiraClient` trait, and every
> transport detail (endpoints, auth, JSON shapes, how a comment body is encoded) is **per
> `specs/research/jira-transport.md`**. **Decision 1 is REST v3 + an API token** (amended by
> FRAN-29 L8, 2026-12-10 — §10.0): `RestClient` is the only implementation; the first build
> shipped `acli`, which cannot list transitions or log work, and is removed. Decisions 2–4 of the
> epic are settled in §10.
>
> **Amended 2026-12-13 (FRAN-93, `jira-multi-account`, *MA*)**: several Jira accounts at once. The text below
> describes one account. Where the two differ, MA wins, from the MJ-n ticket that builds each part on:
> FR-3b, FR-4, FR-5 → MA FR-1 to FR-10 (a registry; a token, probe and gates per connection) · FR-7, FR-8 → MA
> FR-20, FR-22, FR-27, FR-28 (a mapping names its connection; file shape) · FR-9 → MA FR-21 (a query per
> mapping, this one as the default) · FR-11, FR-12 → MA FR-22, FR-23 (statuses and criteria source per
> connection) · FR-16 → MA FR-29 to FR-34 (one query per mapping, answers in groups) · FR-17 → MA FR-15, FR-46
> (site + key) · FR-20 → MA FR-16, FR-18 (a record per site + id). What follows from these for the pages, the
> roster and the writes: MA §12. `TicketRef` gains `site` (MA FR-14).

## 1. Summary

The **Jira ticket becomes the unit of work** in Francois. Instead of starting a session "in the
void", you pick a ticket in the New task modal. The ticket then names the session, its branch and
its worktree, and its text becomes the session's first message (the **brief**). The roster and
the session header lead with the ticket key. A **Ticket** tab in the session panel tracks the
acceptance criteria, the linked branch / PR / sessions and the ticket's Jira comments.
**Hand back** opens the PR, moves the ticket to review and posts a comment, each previewed and
each optional. Francois writes to Jira in **exactly four** ways, each one switchable off, and
always as the user. This is **not a Jira mirror**: one JQL query, at most 50 rows, fetched when
the picker opens and never stored.

## 2. Goals & non-goals

- **Goals**
  - Domain `jira`, core module `src-tauri/src/jira/`, contract `contract/jira-tickets.ts`, a
    `JiraClient` trait with `RestClient` (REST v3 + API token) as its only implementation (§10.0).
  - Settings › App › **Jira** (Figma 66): connection, Jira project ↔ Francois project mapping,
    the one JQL, the branch / session name templates, the criteria source and the four writes.
  - New task modal: a **From a ticket** segment (Figma 63) with the ticket list, the editable
    brief, project, branch, model, and the start write.
  - `SessionMeta.ticket` — the ticket is the session's identity (Figma 64): roster, header,
    nesting of several sessions on one ticket, a **Pick up a ticket** footer action.
  - The session panel's **Ticket** tab (Figma 64): criteria hand-checked with session
    proposals, links, read-only Jira comments.
  - **Hand back** (Figma 65): PR (through the existing Create PR), transition, comment, worklog.
- **Non-goals**
  - Creating, closing, deleting or reassigning a Jira ticket; editing its description; editing or
    deleting a Jira comment.
  - Showing anything but the tickets one could pick up: no board, no backlog, no JQL browser,
    no second query, no saved views.
  - Jira's colours, lozenges and icons: type and status render as neutral text.
  - ~~An epic picked up as an orchestrator: later.~~ Now a feature of its own, through cohorte only:
    `jira-epic-cohorte` (FRAN-103). An epic worked as plain sessions stays out.
  - OAuth 3LO, scoped API tokens (they need the `api.atlassian.com/ex/jira/{cloudId}` gateway,
    research §Recommendation) and an OS-keychain store: later. v1 takes an **unscoped** API
    token and keeps it in a user-only file.
  - `acli`, or any second transport behind the trait.
  - Anything cohorte: that is `jira-cohorte-bridge`, which builds on this spec.

## 3. User stories / flows

1. **Connect (66).** Settings › App › Jira asks for the site (`acme`), the account email and an
   API token created at `id.atlassian.com/manage-profile/security/api-tokens`. **Connect** checks
   them against Jira and then shows *Connected as Antoine G. · acme.atlassian.net*; **Test**
   re-probes. You map `ORB → orbit`, `DOC → docs`,
   `INF → infra` (base branch `main` each), keep the default JQL and templates, and leave *Log
   work time* off.
2. **Pick up (63).** `n` opens **New task** on *From a ticket*. Six tickets load (only the mapped
   projects). You type `retry` in the filter, pick **ORB-412** (*Bug · To Do*). The right side
   shows the brief (description, 3 acceptance criteria, 2 comments), project `orbit`, branch
   `fix/ORB-412-oauth-state-lost-when-the-callback-is`, model, and *Move ORB-412 to In Progress*
   (on). You edit one line of the brief and press **Start work on ORB-412** (`⌘⏎`).
3. **Work (64).** The session `oauth-state-lost-…` starts in its own worktree, its first message
   is the brief, and ORB-412 moves to *In Progress*. The roster row reads `ORB-412 OAuth state
   lost o…`. In the Ticket tab you open a criterion's proposal (*the session says: auth/callback.ts
   +34 −19, test passes*) and tick it. **Add a session to ORB-412** starts a second session on the
   same ticket; it nests under the first in the roster.
4. **Hand back (65).** **Hand back ORB-412…** opens a modal with four lines: *Open a pull
   request* (on), *Move ORB-412 to In Review* (on), *Comment on ORB-412* (on, drafted by the
   session, edited by you), *Log 1 h 05* (off). **Hand back ORB-412** runs them in order; each line
   shows its own result.
5. **No ticket.** *Blank task* is one click away and works exactly as today's new session; the
   roster says *No ticket* on such rows.

Keyboard: `n` opens New task on the last-used segment; in the ticket list `↑/↓` move, `/` focuses
the filter, `⏎` selects, `⌘⏎` starts; `Esc` closes.

## 4. Functional requirements

### 4.1 Connection & client — JI-2 (FRAN-29)

- **FR-1 Module.** Domain `jira`; `src-tauri/src/jira/` holds `mod.rs` (model, settings,
  persistence), `client.rs` (the `JiraClient` trait), `rest.rs` (`RestClient`),
  `credentials.rs` (the saved site, email and token), `criteria.rs`
  (FR-13), `brief.rs` (FR-14), `writes.rs` (FR-30–FR-36), `work.rs` (FR-20–FR-24) and
  `commands.rs`. Each child carries its own tests.
- **FR-2 `JiraClient` trait.** Synchronous (no `tokio`, decision 2026-08-24), object-safe, with
  exactly: `whoami`, `projects`, `search(jql, max)`, `issue(idOrKey)`, `comments(id, max)`,
  `transitions(id)`, `transition(id, transitionId)`, `add_comment(id, body)`,
  `add_worklog(id, seconds, started)`, `changelog(id, since)`. Every core path talks to the trait;
  tests use an in-memory fake. Nothing outside `rest.rs` knows the transport.
- **FR-3 `RestClient` (decision 1, amended).** Jira Cloud REST **v3** over `ureq`, behind an
  `Http` seam (tests replay fixtures through a fake HTTP layer and never reach a live site).
  `https://<site>/rest/api/3/…`, `Authorization: Basic base64(email:token)`, `Accept:
  application/json`; https only, **no redirects** (a redirect would carry the header elsewhere),
  timeout 15 s, response bodies capped at 4 MiB (over → `JIRA_OUTPUT_INVALID`). Endpoints, per
  research §3: `GET /myself` (probe), `POST /search/jql` (one page, `maxResults ≤ 50`; it carries
  `isLast`, no total), `GET /issue/{id}?fields=*all`, `GET /issue/{id}/comment?orderBy=-created`,
  `GET` / `POST /issue/{id}/transitions` (`{"transition":{"id"}}`, 204), `POST
  /issue/{id}/comment` (body as ADF), `POST /issue/{id}/worklog` (`timeSpentSeconds`, `started`
  as `yyyy-MM-dd'T'HH:mm:ss.SSSZ`, `comment` as ADF), `GET /project/search`, `GET
  /issue/{id}/changelog`. Status mapping: no token → `JIRA_NOT_CONNECTED`; `401` →
  `JIRA_NOT_CONNECTED` (*reconnect* — tokens expire); `404` (and `403`) on an issue →
  `JIRA_TICKET_NOT_FOUND`; `400` on a search → `JIRA_JQL_INVALID { message }`; any refusal of a
  write → `JIRA_WRITE_FAILED { kind, message }`; `429` / `5xx` / transport failure →
  `JIRA_UNREACHABLE`. Jira's error text is sanitised and capped at 500 chars before it crosses
  IPC; no URL, header or `ureq` error text ever does. Unknown JSON fields are ignored; a missing
  required field is `JIRA_OUTPUT_INVALID`.
- **FR-3b Credentials.** `jira_connect { site, email, token }` normalises the site (`acme` →
  `acme.atlassian.net`; `https://` and a trailing `/` stripped; `http://`, a port, a path or a
  non-hostname → `INVALID_INPUT { field: 'site' }`), checks `email` and `token` shape (`INVALID_INPUT
  { field }`), then probes `GET /myself` **with the candidate credentials before saving anything**:
  a refusal or an unreachable site returns the error and leaves the saved connection as it was.
  On success the token is written to `<app config dir>/jira/<site>.token` with
  `fs_util::write_user_only_file` (`0600` on unix, a user-only ACL on Windows), and `{ site,
  email, tokenSavedAt }` to `<app config dir>/jira/connection.json`; a previous site's token file
  is deleted. The token is **write-only across IPC**: it is never returned, emitted, logged or
  put in an error, and it never reaches a session or a model. `jira_disconnect` deletes the token
  file (site and email are kept, to prefill a reconnect). Both clear the list cache and replace
  the cached probe.
- **FR-4 Connection state.** `jira_status` returns `JiraConnection { transport: 'rest' }`:
  `signed-out` (no token saved, or Jira refused it — then `tokenSavedAt` is present and `error`
  says why) · `connected` (site + user) · `error` (last probe failed otherwise, with the error).
  The probe is cached for the process and re-run by `jira_test`, by `jira_connect` /
  `jira_disconnect`, by saving settings, and after any call that returns an auth failure.
- **FR-5 Bounds.** At most one Jira request per verb kind at a time; list and detail calls for a
  stale request are dropped, never queued. Ticket text (summary, description, comments) never
  reaches a log line or diagnostics bundle — only keys and ids do.

### 4.2 Settings › Jira — JI-3 (FRAN-30)

- **FR-6 Page.** Settings gains an **App › Jira** page (`SettingsPage` `'jira'`), beside
  Accounts. It shows, in order: the connection card (FR-4, FR-6b), *Projects ↔
  repositories*, *What "Pick up a ticket" lists*, *Branch and session names*, *Acceptance
  criteria*, *What Francois may write to Jira*. Edits save when a field is left (`jira_saveSettings`).
  The nav count is the number of mappings.
- **FR-6b Connection card.** Connected: *Connected as <name>*, site · email · *token saved <date>*
  · checked ago, with **Test**, **Replace token**, **Disconnect** and **Turn off** (FR-11b).
  Otherwise a form: *Site* (prefilled with the saved one), *Email* (prefilled), *API token*
  (a password field, always empty — the core never sends it back; cleared after every submit),
  where to create an (unscoped) token, and **Connect**; Jira's refusal shows under the form.
  **Disconnect** is offered whenever a token is saved (`tokenSavedAt`), connected or not. A saved token
  Jira now refuses reads *Jira refused the saved token — it may have expired. Paste a new one.*
- **FR-7 Persistence.** `JiraSettings` is one JSON file in the app data dir (`jira.json`,
  decision 2026-08-17), written atomically. A missing file is the defaults (§5). It stores no
  credential: the site, email and token are FR-3b's, in the app config dir.
- **FR-8 Mapping.** A mapping is `{ jiraProjectKey, projectId, baseBranch? }`. One Jira project
  maps to at most one Francois project; one Francois project may receive several Jira projects.
  **Map a Jira project** lists `jira_projects` (keys the user can see) minus the mapped ones.
  `baseBranch` empty ⇒ the repository's default branch. A mapping whose `projectId` no longer
  resolves is dropped on load and its row disappears (projects FR-9 sweep, decision 2026-08-17
  *Deleting a row sweeps…*). Keys are validated `^[A-Z][A-Z0-9_]{0,49}$`.
- **FR-9 JQL.** One string, default
  `assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done`. The field
  shows the result count of a dry run (`jira_list` with the draft, count only; *50+* past one
  page, REST carries no total). An invalid JQL
  saves nothing and shows Jira's message under the field (`JIRA_JQL_INVALID`).
- **FR-10 Templates.** Branch template default `{type}/{key}-{slug}`; session name template
  default `{slug}`. Placeholders: `{key}` (the issue key, verbatim, e.g. `ORB-412`, `A_1-7`),
  `{type}` (`fix` for issue type *Bug*, `feat` for every other type), `{slug}` (FR-15: in the
  session name template, the slug of the summary; in the branch template, the slug of the
  **resolved session name**, so a short name edited in the modal flows into the branch),
  `{summary}` (session name only, the summary verbatim). Unknown placeholders are refused on save.
  Each field previews its result for the first ticket of the last list, else for `ORB-412`.
- **FR-11 Writes.** Four switches (FR-30): *Start work moves the ticket to <status>* (on),
  *Hand back moves the ticket to <status>* (on), *Hand back posts a summary comment* (on), *Log
  work time* (off). The two target statuses are **picked from the workflows** (§10.10): a
  dropdown of the union of the mapped projects' status names (`jira_projectStatuses`), each
  marked *not in <KEY>* for a project whose workflow lacks it. **Preselection, never a runtime
  guess**: on the first save with mappings, start = the only status of category *inProgress*
  in that union if there is exactly one, hand back = a status named *In Review* / *En revue*
  (case-insensitive) if present; otherwise the field stays **empty** and its write reads *pick a
  status* and is disabled until one is chosen. The user sees and saves what was preselected;
  writes use only the saved name (FR-33). The page states: *Every write is shown before it
  happens and posted as you. Francois never closes, deletes or reassigns tickets, and never
  edits a description.*
- **FR-11b Turn off / Disconnect.** **Turn off** sets `JiraSettings.enabled = false`: every
  Jira surface (segment, roster footer action, Ticket tab writes, bridge) disappears and no Jira
  request is made; mappings, options and the saved token are kept, and the card shows **Turn
  on**. **Disconnect** is FR-3b's `jira_disconnect`: it forgets the token, the state becomes
  `signed-out` and the card shows the connect form; mappings and options are kept.
- **FR-12 Criteria source (epic decision 4, §10.3).** `criteriaSource` is either
  `{ kind: 'section', heading }` (default, heading `Acceptance criteria`) or
  `{ kind: 'field', fieldId }` (a Jira custom field id, `customfield_\d+`). The page offers both;
  the field picker lists the issue's custom fields returned by the client.

### 4.3 Listing and reading tickets — JI-2 (FRAN-29)

- **FR-13 Criteria extraction.** Pure function `extract_criteria(issue, source) -> Vec<String>`.
  *section*: in the description, the first heading (or a line that is entirely bold) whose text
  equals `heading` case-insensitively, ignoring a trailing `:`; then every list item (ordered or
  not, one level) until the next heading; empty items dropped; each item ≤ 500 chars. *field*:
  a string field is split into lines, a list field is taken as-is; same trimming. Nothing found ⇒
  `[]` (never a guess from free text).
- **FR-14 Brief.** `jira_get` returns `brief`: a draft composed by the core, in this order — the
  line `Jira <KEY> · <url>`, the summary, the description with the criteria section removed, a
  numbered *Acceptance criteria* list (FR-13), then *Comments* (the last 10, oldest first,
  `<author> · <date>: <body>`). Total ≤ 32 KiB: comments are dropped oldest-first, then the
  description is cut with `…` (the criteria are never cut). Attachments are never included; the
  modal says so.
- **FR-15 Slug.** `{slug}` = the summary lowercased, every run of characters outside `[a-z0-9]`
  replaced by `-`, trimmed of `-`, cut to ≤ 40 chars at the last `-` before the limit (or hard
  at 40 when there is none). Empty ⇒ the key lowercased. The resolved branch must pass
  `git check-ref-format --branch` (session-worktree FR-3); a template that cannot produce a valid
  branch for a ticket makes that ticket's branch field invalid in the modal, not the save.
- **FR-16 List.** `jira_list` runs the settings JQL wrapped as
  `(<jql>) AND project in (<mapped keys>)` — any `ORDER BY` in the user JQL is moved after the
  wrapper; without one, `ORDER BY updated DESC` — with `maxResults 50`. **Unmapped projects
  never appear** (the clause guarantees it; the core also drops any row whose project is not
  mapped). No mapping ⇒ `JIRA_NO_MAPPING`, and no call is made. **The list follows the project
  switcher** (amended 2026-12-12): with a project active, New task sends its `projectId` and only
  the Jira projects mapped to it are queried — in the core, so the 50-row cap applies to that
  project alone; none mapped ⇒ `JIRA_NO_MAPPING`, shown as *No Jira project is mapped to
  <project>*. *All projects* lists every mapped project. The Settings dry run ignores the scope,
  and the roster footer's count (§10.4) is kept per scope. The result is returned and held
  in memory by the modal only; neither core nor frontend writes it to disk.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-2; 2026-12-14, FRAN-106.)* Two **fixed**
  queries join the mappings' own, for the *Epics* tab only: the open epics, once per connection over the
  projects mapped with it, and the tickets of one epic, read with the epic's account. ≤ 50 rows each,
  fetched on demand, never on disk. The second has no project clause: a
  ticket of an unmapped project is shown there, greyed, with its reason, and can never be picked up.
  The list of this FR is unchanged, except that every search now also asks Jira for `issuelinks`.
- **FR-17 Detail.** `jira_get { key }` returns `JiraTicketDetail` (FR-13, FR-14 applied, plus
  the issue's current status name and category). It is fetched when a ticket is selected in the
  modal and when the Ticket tab opens or refreshes; never cached on disk.

### 4.4 The ticket is the session's identity — JI-4 (FRAN-31)

- **FR-18 `jira_start`.** The modal passes the `TicketRef` it already holds from `jira_get`, so
  creating the session needs **no Jira call** (and works while Jira is unreachable). Validates
  every field before doing anything (decision 2026-08-24 *multi-field patch*): the ref's key is
  well-formed and its project prefix is mapped (`JIRA_PROJECT_NOT_MAPPED`), `brief` is
  1 B–64 KiB, the branch passes FR-15, the session name is 1–60 chars. Then, in order:
  1. creates the session through session-engine's own create path with `projectId` = the
     mapping's project, `cwd` = its root, `worktree: { branch, baseRef: mapping.baseBranch ??
     repo default }`, the chosen model, and every other field from the project defaults
     (projects FR-24), plus `ticket` (FR-19);
  2. sends `brief` as the first user turn;
  3. runs the start write (FR-31) if it is enabled in settings **and** not unticked in the modal.
  A failure in (1) returns the error and nothing reaches Jira. A failure in (3) never undoes
  (1)–(2): it comes back as a failed `JiraWriteResult` in `JiraStartData.writes`.
- **FR-19 `SessionMeta.ticket`.** `TicketRef { id, key, url, summary, type }` — kept tiny,
  because `SessionMeta` rides every `session.meta` event (decision 2026-08-25); criteria and
  comments are fetched by key. Set at creation only, persisted with the session
  (durable-sessions), never edited afterwards (a session rename changes `name`, never `ticket`).
  `id` is Jira's stable issue id: every write targets it, so a ticket moved to another project
  (new key) keeps being written to correctly (§7 *moved*).
- **FR-20 Ticket work record.** The core keeps one `TicketWork` per issue id in
  `<appDataDir>/jira-work.json`: the session ids working it, the criteria checks (FR-26),
  `activeMs` (FR-35) and the last write results. It is created by FR-18, updated by session
  events, and dropped when its last session is removed (and, with `jira-cohorte-bridge`, when no
cohorte link to it remains). Nothing in it is Jira text except the
  criteria strings needed to keep checks aligned (FR-26).
- **FR-21 Second session on a ticket.** *Add a session to ORB-412* (Ticket tab) opens New task on
  *From a ticket* with that ticket selected. Its branch defaults to the first session's branch
  with `-2` (`-3`, …) appended, based on that branch; the existing session-worktree FR-5 offer
  (*open the existing worktree*) stays available to share the first session's tree. The start
  write is shown unticked when the ticket is already in the target status (FR-33).

### 4.5 New task: From a ticket — JI-5 (FRAN-32)

- **FR-22 Segment.** The New task header segment becomes **From a ticket · Blank task ·
  Orchestrator** (§10.1). *Blank task* is today's *Session* body, unchanged. The modal opens on
  the last-used segment; on first use, *From a ticket* when Jira is `connected` and at least one
  mapping exists, else *Blank task*. Not connected / no mapping: the segment shows the state and
  **Set up Jira** (opens Settings › Jira); nothing else.
- **FR-23 List pane.** On opening the segment the modal calls `jira_list` once (and again on
  **Refresh**, never on a timer). Each row is a `Jira / Ticket row`: key, type, status (text),
  summary, `Sprint · points · project` when present. A ticket already worked by a live session
  shows that session's status line (from the sessions store, matched on `ticket.id`) — e.g.
  `worker-max-attempts · running 12m`. The filter box filters the loaded rows client-side by key
  and summary words; it never queries Jira. Under the list the JQL is shown, read-only, in mono.
  States: loading (skeleton rows after 300 ms, decision 2026-08-26), empty (*No tickets match
  your query* + the JQL + **Edit in Settings**), error (§7 *Jira unreachable*).
- **FR-24 Detail pane.** Selecting a row calls `jira_get`. It shows key · type · priority ·
  *reported by* · age, **Open in Jira**, the summary, **BRIEF — THE SESSION'S FIRST MESSAGE**
  (read-only, **Edit** turns it into a textarea; the edit is what `jira_start` sends), *Built from
  the description, its acceptance criteria and N comments. Attachments stay in Jira.*, then
  **Project** (the mapped project, read-only, decision 2026-08-24 *value fixed at creation*),
  **Branch, in a dedicated worktree** (editable, FR-15 validation inline), **Model** (the
  project default, editable), the line *<JIRA KEY prefix> is mapped to <project> in Settings ›
  Jira. The session is named <name> and carries <KEY> everywhere it appears.* where `<name>` is
  an **inline-editable short name** (default: the session name template, FR-10; 1–60 chars;
  editing it re-renders `{slug}` in the branch unless the branch was edited by hand), and **WHEN WORK
  STARTS — WRITES TO JIRA** with the one start write (FR-31) as a switch: *Move ORB-412 to In
  Progress* + `To Do → In Progress`. A write disabled in Settings is not shown. Footer: *Nothing
  is written to Jira until you start.* · Cancel · **Start work on <KEY> ⌘⏎**.

### 4.6 Roster & header — JI-6 (FRAN-33)

- **FR-25 Roster row.** A session with `ticket` renders its row as `Ticket key` + summary
  (ellipsed) + elapsed; the second line is `<session name> · <activity>`. A session without one
  reads `<name>` and the second line starts with *No ticket*. Sessions sharing a `ticket.id`
  form a group: the **oldest** live one is the lead row, the others nest under it with the same
  1px rail as an orchestrator's children — **only when they share its state band** (decision
  2026-08-20); in another band a session renders as its own row with its key. A NEEDS YOU row
  keeps its inline Allow / Deny. A settled ticket row's second line is derived, first match wins:
  hand back done ⇒ `Handed back · <status after the transition> · PR #n`; every criterion ticked
  ⇒ `<session> · n / m criteria · ready to hand back`; else `<session> · <activity>` as today.
  The roster footer gains **Pick up a ticket** (opens New task on
  *From a ticket*) with, at its right, the row count of the **last list fetched in this app run**
  (memory only, absent until the picker has been opened once — §10.4).
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-8.)* A host that belongs to an epic is both
  a session on a ticket and a child of an orchestrator: **the orchestrator's tree wins**, and it does
  not join its ticket's group.
- **FR-25b Header.** The session header shows the `Ticket key` chip before the session name; the
  second line keeps `branch / worktree`. Clicking the chip opens the Ticket tab. For a ticket
  session the status pill's clock reads the ticket's `activeMs` (`Done · 1 h 05 active`).
- **FR-25c Brief block.** In the transcript, the **first user message** of a session with `ticket`
  renders as a **BRIEF · <KEY>** block (label + time, body collapsed to 3 lines with an expander)
  instead of a plain user bubble. Recognition is positional (first user block of a ticket
  session), never by parsing its text.
- **FR-25d Settings sheet.** In session-settings-sheet edit mode, the ticket is a spawn fact: the
  `FIXED AT SPAWN` block gains a `Ticket <KEY> · <summary>` line, and **New session from these ↗**
  carries the ticket over (it reopens New task on *From a ticket* with that ticket selected, the
  FR-21 path).

### 4.7 Ticket tab — JI-7 (FRAN-34)

- **FR-26 Criteria checks (epic decision 3, §10.2).** The tab lists the criteria (FR-13) with a
  checkbox each. **Only the user ticks or unticks** (`jira_setCriterion`). Checks are stored in
  `TicketWork` against the criterion's text: when Jira's criteria change, a check survives only
  on an item whose text is unchanged. The header shows `n / m`.
- **FR-27 Proposals.** A session may *propose* a criterion as met, with evidence. **Ask for
  evidence** (Ticket tab) and the hand-back draft (FR-37) send the session a core-authored turn
  asking it to end its reply with one fenced block ```` ```francois-criteria ```` holding JSON
  `[{ "index": n, "met": true|false, "evidence": "<files, tests, commands>" }]`. The core parses
  the **last** such block of that turn's final assistant message (pure parser, bounded: ≤ 32
  items, evidence ≤ 500 chars each, malformed ⇒ ignored with a one-line notice) and emits
  `report`. A proposal renders under its criterion as *proposed by <session> · <evidence>* with
  **Tick**; it never ticks anything itself. The prompt text lives in the core only (decision
  2026-08-23 *instruction text never crosses IPC*).
- **FR-28 Links.** **LINKED**: the branch (each session's), *Pull request* (FR-38's lookup:
  `#n` + state, or *none yet*), each session on the ticket with its state (*this one*,
  *running*, *done*), and **Add a session to <KEY>** (FR-21).
- **FR-29 Comments.** **FROM JIRA · N COMMENTS** *read-only*: author · age · body, newest last,
  fetched with `jira_get` when the tab opens and on its refresh control; not stored. The footer
  is **Hand back <KEY>…** (always enabled) with *Suggested once every criterion is ticked.*; it
  turns primary when `n == m`.
- **FR-29b Placement.** `ticket` joins `SESSION_PANEL_TABS` **first**, rendered only for a
  session with `ticket`; for such a session it is the default tab the first time its panel opens.

### 4.8 Writes and hand back — JI-8 (FRAN-35)

- **FR-30 Exactly four writes.** The user-facing writes are these four kinds only —
  `startTransition`, `handBackTransition`, `handBackComment`, `worklog` — each disabled by its
  Settings switch and, per ticket, by its line in the modal; each is shown before it happens and
  runs only after an explicit click. No code path outside `writes.rs` calls a write method of
  `JiraClient` (enforced by a test that greps the core for `transition(`, `add_comment(`,
  `add_worklog(` callers). Every write runs as the user whose API token is saved (FR-3b). (The only other
  caller kind `writes.rs` will ever accept is `jira-cohorte-bridge`'s stage mirror, which
  *replaces* these four for a cohorte-driven ticket and is configured in Settings, not clicked.)
- **FR-31 Start transition.** Target = Settings' start status name (FR-11).
- **FR-32 Hand-back transition.** Target = Settings' hand-back status name.
- **FR-33 Status resolution — never guessed.** For a transition the core reads
  `transitions(id)` and picks the transition whose **target status name** equals the target
  case-insensitively. None ⇒ the write is **skipped** with `JiraWriteResult { outcome: 'skipped',
  reason: 'notInWorkflow' }` and the line reads *<project> has no "<name>" — skipped*. Already in
  that status ⇒ skipped, `reason: 'already'`. A status is never mapped to a "closest" one. The
  modal lines show `from → to` from the issue's current status; a not-in-workflow target is shown
  disabled with the reason before the click.
- **FR-34 Comment.** Body = the user's edited text, ≤ 16 KiB, posted as the user. When a PR URL is
  known (FR-38), the core appends `Pull request: <url>` unless the body already contains it.
- **FR-35 Worklog.** `activeMs` accumulates, per ticket, the wall time of every turn of every
  session on it (turn start → settle, from session-engine events; a braked or errored turn counts
  until it settles). The hand-back line defaults to it rounded to the nearest minute, is editable
  (`1h 05m` syntax), and refuses < 1 min. Off by default.
- **FR-36 Hand back.** `jira_handBack { ticketId, sessionId, lines }` where each line is present
  only if ticked. The modal (65) shows: the summary line (`k / m criteria met · s sessions · c
  commits · f files +a −d`), then the four lines in this fixed order and runs them in this order:
  1. **PR** — not a core write: the frontend reuses `src/features/diff/create-pr.ts` (Create PR /
     Create MR for GitLab, gitlab-integration) **as is**, sending its prompt as a turn to the
     session, and waits for that turn to settle, then re-runs FR-38. The PR line succeeds when a
     PR for the branch now exists, else it fails *No pull request found for <branch>*.
     Skipped when a PR already exists (*PR #128 already open*).
  2. **transition** (FR-32), 3. **comment** (FR-34, with the link if (1) found one),
  4. **worklog** (FR-35).
  Lines run even if an earlier one failed (the comment just carries no link); nothing is rolled
  back. Each line shows its own outcome (`done` / `skipped` + reason / `failed` + error + **Retry**,
  which re-runs that line alone). The modal closes on **Done** after all lines are settled.
- **FR-37 Draft comment.** Opening Hand back sends the FR-27 turn extended to also ask for a
  hand-back summary in a ```` ```francois-handback ```` block (plain text ≤ 16 KiB). The
  comment field shows *Drafting…* until it arrives, then the draft, fully editable (*Written by
  the session from its own transcript — edit freely.*). A busy session: the request is refused
  in place (*<session> is busy — wait or write the comment yourself*), the field is editable and
  empty, never auto-sent later (decision 2026-10-08 *nothing auto-sent*). **Turn collision**:
  while the draft turn runs, **Hand back <KEY>** is disabled with *Drafting… · Write it
  yourself*; *Write it yourself* drops the pending draft (its result is ignored when it lands)
  and enables the button. The PR line (FR-36.1) sends its Create PR turn only when the session is
  idle (`create-pr.ts`'s own busy check); still busy ⇒ the PR line fails *<session> is busy —
  Retry*, and the other lines run.
- **FR-38 PR lookup.** `jira_work` resolves the PR for the ticket's branches through the repo's
  host CLI (`gh pr list --head <branch> --state all --json` / `glab mr list --source-branch`) via
  the github-page / gitlab-integration client code, newest first. No host CLI or no remote ⇒
  `pr: null`, never an error.

### 4.9 Confidentiality

- **FR-39** Ticket text is sent to a model **only** in the brief of a session started on that
  ticket (FR-18) and in the FR-27/FR-37 turns sent to that same session. The ticket list and
  ticket details are never written to disk by Francois; the brief lives only in the session's
  persisted transcript (durable-sessions). `jira-work.json` holds ids, keys, session ids, check
  state and criteria strings only.
  *(Amended 2026-12-13, FRAN-104, `jira-epic-cohorte`, EP-5.)* One more case: conducting an epic
  sends the text of its **chosen** tickets to the orchestrator, in its first message only. The modal
  says so before the start. The text lives in that session's transcript, like a brief; the persisted
  epic snapshot holds refs and links only.

## 5. API contract

New domain **`jira`** (added to CONVENTIONS' domain list). Commands resolve to `Result<T>` and
never reject. Event: `francois://jira/event`.

```ts
// contract/jira-tickets.ts
import type { AppError, JiraIssueId, JiraKey, ProjectId, SessionId, SessionMeta, TicketRef } from './common';

// JiraIssueId, JiraKey and TicketRef live in common.ts (below), next to the SessionMeta that
// carries TicketRef; this file imports them and never redefines them.
export type { JiraIssueId, JiraKey, TicketRef };

export type JiraConnectionState = 'signed-out' | 'connected' | 'error';
export interface JiraConnection {
  state: JiraConnectionState;
  transport: 'rest';
  site?: string;                                  // 'acme.atlassian.net' — the saved site, connected or not
  email?: string;                                 // the saved account email (not a secret)
  tokenSavedAt?: number;                          // present ⇔ a token is saved; the token itself never crosses IPC
  user?: { accountId: string; displayName: string };
  checkedAt: number;
  error?: AppError;                               // state === 'error', or why a saved token was refused
}

/** `jira_connect` — the only payload that ever carries the API token, frontend → core, once. */
export interface JiraConnectInput { site: string; email: string; token: string }

export interface JiraProjectMapping {
  jiraProjectKey: string;                         // ^[A-Z][A-Z0-9_]{0,49}$
  projectId: ProjectId;
  baseBranch?: string;                            // omitted ⇒ the repo's default branch
}

export type CriteriaSource =
  | { kind: 'section'; heading: string }          // default { heading: 'Acceptance criteria' }
  | { kind: 'field'; fieldId: string };           // 'customfield_10042'

export interface JiraWriteSettings {
  startTransition: boolean;                       // default true
  startStatus: string | null;                     // picked from the workflows (FR-11); null ⇒ write disabled
  handBackTransition: boolean;                    // default true
  handBackStatus: string | null;                  // idem
  handBackComment: boolean;                       // default true
  worklog: boolean;                               // default false
}

export interface JiraSettings {
  enabled: boolean;                               // default true; false = Disconnect (FR-11b)
  mappings: JiraProjectMapping[];
  jql: string;
  branchTemplate: string;                         // default '{type}/{key}-{slug}'
  sessionNameTemplate: string;                    // default '{slug}'
  criteriaSource: CriteriaSource;
  writes: JiraWriteSettings;
}

export interface JiraProjectRef { key: string; name: string }
/** Status names per mapped Jira project key, read from each project's workflow (FR-11). */
export interface JiraStatusesData { byProject: Record<string, JiraStatus[]> }

export interface JiraStatus { name: string; category: 'todo' | 'inProgress' | 'done' }

export interface JiraTicketSummary {
  id: JiraIssueId;
  key: JiraKey;
  url: string;
  summary: string;
  type: string;
  status: JiraStatus;
  priority?: string;
  sprint?: string;
  points?: number;
  projectId: ProjectId;                           // the mapped Francois project
}

export interface JiraComment { id: string; author: string; createdAt: number; body: string }

export interface JiraTicketDetail extends JiraTicketSummary {
  reporter?: { accountId: string; displayName: string };
  createdAt: number;
  description: string;                            // plain text / markdown per the transport
  criteria: string[];                             // FR-13
  criteriaSource: CriteriaSource;
  comments: JiraComment[];                        // last 10, oldest first
  brief: string;                                  // FR-14 draft
  /** Resolved names for the two transitions from the CURRENT status (FR-33). */
  transitions: { start: TransitionPreview; handBack: TransitionPreview };
  /** Present when the requested key now resolves to another key (moved, §7). */
  movedTo?: JiraKey;
}

export interface TransitionPreview {
  from: string;
  to: string;
  available: boolean;                             // false ⇒ notInWorkflow
  reason?: 'notInWorkflow' | 'already';
}

export type JiraWriteKind = 'startTransition' | 'handBackTransition' | 'handBackComment' | 'worklog';
export interface JiraWriteResult {
  kind: JiraWriteKind;
  outcome: 'done' | 'skipped' | 'failed';
  reason?: 'notInWorkflow' | 'already' | 'disabled' | 'notMapped' | 'noStatus'; // noStatus: none picked (FR-11)
  error?: AppError;                               // outcome === 'failed'
  at: number;
}

export interface CriterionState {
  text: string;
  checked: boolean;
  proposal?: { sessionId: SessionId; met: boolean; evidence: string; at: number };
}

export interface TicketWork {
  ticketId: JiraIssueId;
  key: JiraKey;
  sessionIds: SessionId[];                        // oldest first
  criteria: CriterionState[];
  activeMs: number;                               // FR-35
  pr: { url: string; number: number; state: 'open' | 'closed' | 'merged' | 'draft' } | null;
  lastWrites: JiraWriteResult[];
}

// ---- requests ----
export interface JiraListInput { jql?: string; countOnly?: boolean; projectId?: ProjectId } // jql = Settings dry run; projectId = FR-16 scope
export interface JiraListData { tickets: JiraTicketSummary[]; total: number; truncated: boolean }
export interface JiraKeyInput { key: JiraKey }
export interface JiraTicketInput { ticketId: JiraIssueId }

export interface JiraStartInput {
  ticket: TicketRef;                              // from the modal's jira_get — no Jira call at create (FR-18)
  brief: string;                                  // 1 B..64 KiB, as edited
  branch: string;
  sessionName: string;                            // 1..60 chars, the modal's short name
  modelId?: string;                               // omitted ⇒ project default
  startTransition: boolean;                       // the modal's per-ticket switch
}
export interface JiraStartData { session: SessionMeta; writes: JiraWriteResult[] }

export interface SetCriterionInput { ticketId: JiraIssueId; index: number; checked: boolean }
export interface RequestReportInput { sessionId: SessionId; handBack: boolean }

export interface JiraHandBackInput {
  ticketId: JiraIssueId;
  sessionId: SessionId;
  transition?: true;
  comment?: { body: string };
  worklog?: { seconds: number };                  // >= 60
}
export interface JiraHandBackData { writes: JiraWriteResult[] }

// ---- events ----
export type JiraEvent =
  | { type: 'connection'; connection: JiraConnection }
  | { type: 'work.update'; work: TicketWork }
  | { type: 'report'; sessionId: SessionId; ticketId: JiraIssueId;
      proposals: { index: number; met: boolean; evidence: string }[];
      handBackDraft?: string }
  | { type: 'report.failed'; sessionId: SessionId; ticketId: JiraIssueId; reason: 'busy' | 'noBlock' | 'malformed' };

export type JiraErrorCode =
  | 'JIRA_NOT_CONNECTED'      // no API token saved, or Jira refused it (401)
  | 'JIRA_UNREACHABLE'        // network / site down / timeout / 429 / 5xx
  | 'JIRA_JQL_INVALID'        // detail: { message }
  | 'JIRA_NO_MAPPING'         // list with zero mappings
  | 'JIRA_PROJECT_NOT_MAPPED' // detail: { projectKey }
  | 'JIRA_TICKET_NOT_FOUND'   // deleted, or no permission
  | 'JIRA_WRITE_FAILED'       // detail: { kind, message }
  | 'JIRA_OUTPUT_INVALID';
```

| Channel | Tauri command | Payload → data | Errors |
|---|---|---|---|
| `francois:jira:status` | `jira_status` | `void` → `JiraConnection` | — |
| `francois:jira:test` | `jira_test` | `void` → `JiraConnection` (re-probe) | — |
| `francois:jira:settings` | `jira_settings` | `void` → `JiraSettings` | `INTERNAL` |
| `francois:jira:saveSettings` | `jira_save_settings` | `JiraSettings` → `JiraSettings` | `INVALID_INPUT { field }`, `JIRA_JQL_INVALID`, `PROJECT_NOT_FOUND` |
| `francois:jira:connect` | `jira_connect` | `JiraConnectInput` → `JiraConnection` | `INVALID_INPUT { field }`, `JIRA_NOT_CONNECTED` (Jira refused the token), `JIRA_UNREACHABLE`, `INTERNAL` (token file not written); nothing is saved on any error (FR-3b) |
| `francois:jira:disconnect` | `jira_disconnect` | `void` → `JiraConnection` (`signed-out`) | `INTERNAL` |
| `francois:jira:projects` | `jira_projects` | `void` → `JiraProjectRef[]` | `JIRA_NOT_CONNECTED`, `JIRA_UNREACHABLE` |
| `francois:jira:projectStatuses` | `jira_project_statuses` | `void` → `JiraStatusesData` | `JIRA_NO_MAPPING`, `JIRA_NOT_CONNECTED`, `JIRA_UNREACHABLE` |
| `francois:jira:list` | `jira_list` | `JiraListInput` → `JiraListData` | `JIRA_NO_MAPPING`, `JIRA_JQL_INVALID`, `JIRA_NOT_CONNECTED`, `JIRA_UNREACHABLE`, `JIRA_OUTPUT_INVALID` |
| `francois:jira:get` | `jira_get` | `JiraKeyInput` → `JiraTicketDetail` | `JIRA_TICKET_NOT_FOUND`, `JIRA_PROJECT_NOT_MAPPED`, `JIRA_UNREACHABLE`, `JIRA_NOT_CONNECTED`, `JIRA_OUTPUT_INVALID` |
| `francois:jira:start` | `jira_start` | `JiraStartInput` → `JiraStartData` | `INVALID_INPUT { field }`, `JIRA_PROJECT_NOT_MAPPED`, every `session_create` / worktree error; Jira failures come back as `writes` results only |
| `francois:jira:ticketSessions` | `jira_ticket_sessions` | `JiraTicketInput` → `SessionMeta[]` | — (JI-4 build note 5) |
| `francois:jira:work` | `jira_work` | `JiraTicketInput` → `TicketWork` | `JIRA_TICKET_NOT_FOUND` (no record) |
| `francois:jira:setCriterion` | `jira_set_criterion` | `SetCriterionInput` → `TicketWork` | `INVALID_INPUT`, `JIRA_TICKET_NOT_FOUND` |
| `francois:jira:requestReport` | `jira_request_report` | `RequestReportInput` → `void` | `SESSION_NOT_FOUND`, `SESSION_BUSY`, `INVALID_INPUT` (no ticket) |
| `francois:jira:handBack` | `jira_hand_back` | `JiraHandBackInput` → `JiraHandBackData` | `INVALID_INPUT { field }`, `JIRA_TICKET_NOT_FOUND`; per-line failures are results, not errors |
| `francois:jira:event` | `francois://jira/event` | `JiraEvent` | — |

**Edits in place, never redefined.** `contract/common.ts` defines, next to `OrchestratorMarker`:

```ts
export type JiraIssueId = string; // Jira's numeric issue id, as a string
export type JiraKey = string;     // e.g. 'ORB-412', 'A_1-7'
/** jira-tickets FR-19: the session's ticket. Tiny on purpose (decision 2026-08-25). */
export interface TicketRef {
  id: JiraIssueId;
  key: JiraKey;     // the key at creation; a later move does not rewrite it (§7 *moved*)
  url: string;
  summary: string;
  type: string;     // Jira's issue type name, rendered as neutral text
}
```

and `SessionMeta` gains `ticket?: TicketRef`. `JiraErrorCode` joins `ErrorCode` in `contract/error-code.ts`. `SESSION_PANEL_TABS` gains
`'ticket'` (FR-29b). `SettingsPage` gains `'jira'`. The JQL wrapper, slug, criteria extraction,
template rendering and status resolution are pure functions with unit tests in the core.

## 6. Data & state

- **Core, persisted**: `jira.json` (`JiraSettings`), `jira-work.json` (`TicketWork` by issue
  id), `SessionMeta.ticket` on the session record. **Memory only**: the connection probe; the
  in-flight report requests.
- **Frontend**: `src/lib/jiraStore.ts` (zustand): connection, settings, `TicketWork` by issue
  id (hydrated by `jira_work` on session switch, updated by `work.update`), the last list's
  count for the roster footer (memory only). The modal holds the list and the selected detail in
  component state; nothing is persisted. Every Jira event goes through the one router (decision
  2026-08-17 *one trigger source*); no component opens its own listener.
- **Derived**: roster grouping by `ticket.id` (selector over the sessions store), `n / m`
  criteria, the "already worked" status line in the picker.

## 7. Edge cases & errors

| Case | Behaviour |
|---|---|
| **Project not mapped** | Its tickets never appear in the list (FR-16). `jira_get`/`jira_start` on such a key → `JIRA_PROJECT_NOT_MAPPED`. A mapping removed after start: the session keeps `ticket`; the Ticket tab reads it but its write lines are disabled with *ORB is no longer mapped — Settings › Jira* (`reason: 'notMapped'`). |
| **Status absent from the workflow** | The write is skipped, never guessed (FR-33): `outcome: 'skipped', reason: 'notInWorkflow'`, line *FRAN has no "In Review" — skipped*. Shown disabled in the modal before the click. |
| **Jira unreachable** | List: the pane shows *Couldn't reach acme.atlassian.net* + the error + **Retry**; *Blank task* still works. Detail: the right pane shows the same with Retry. Start: the session is still created; the start write returns `failed` (`JIRA_UNREACHABLE`) shown as a toast with **Retry** and in `lastWrites`. Hand back: per-line failure + Retry. Ticket tab: comments show the error; checks and links (local) still render. |
| **Ticket deleted** | `jira_get` → `JIRA_TICKET_NOT_FOUND`. The session keeps `ticket`; the Ticket tab shows *ORB-412 no longer exists in Jira (or you lost access)*, keeps local checks and links, and disables every write. |
| **Ticket moved to another project** | Jira resolves the old key to the new one; `jira_get` returns `movedTo`. Writes keep targeting `ticket.id`. The tab shows *Moved to NEW-9*. If the new project is unmapped, writes are disabled (`notMapped`) as above; `TicketRef.key` is not rewritten. |
| **Project key with digits or `_`** (`A1`, `A_1`) | Keys validate against `^[A-Z][A-Z0-9_]{0,49}$`; `{key}` is used verbatim in branches (`_` and digits are valid in refs); `{slug}` never contains `_`. Roster/header render the key verbatim. |
| No token / token refused or expired | `signed-out` (with `tokenSavedAt` and the error when Jira refused a saved token, `401`): Settings shows the connect form; the segment shows the state + **Set up Jira**. |
| Rate limited | `429` → `JIRA_UNREACHABLE` *Jira is rate-limiting requests — try again in n s* (`Retry-After`); nothing is retried automatically. |
| JQL invalid | `JIRA_JQL_INVALID` with Jira's message under the Settings field; the picker shows it with **Edit in Settings**. |
| More than 50 results | First 50, `truncated: true`, footer *Showing the first 50 — narrow the query in Settings* (*Showing 50 of 132* only when Jira reports a total, which `POST /search/jql` does not); the Settings dry run reads *50+ results*. |
| No criteria found | `criteria: []`; the tab says *No acceptance criteria found in <section "…" / field …>*; Hand back's summary omits `k / m`. |
| Branch already checked out | session-worktree FR-5 applies (open the existing worktree, or edit the branch). Branch in use at create → `WORKTREE_BRANCH_IN_USE`, nothing written to Jira. |
| Same ticket started twice in a race | Both sessions are created; the second start write is `skipped: already`. |
| Session busy when Hand back opens | FR-37: no draft request; the field is empty and editable. |
| Report block malformed or missing | `report.failed`; a one-line notice in the tab; no proposal changes. |
| Brief over 64 KiB after editing | **Start** disabled, *Brief is too long (n KiB / 64)*. |
| A WSL project | Worktree and session creation follow wsl-filesystem; Jira requests are made by the core itself, on the host. |

## 8. Design brief

Figma 63–66 with their light twins (`L63`–`L66`) and the note `338:32120` are authoritative.

> full brief: specs/design/jira-tickets.md

Colour is state only: the key chip, type and status are neutral; cyan/violet/green/red appear
only for a session's own state. **Corrections to the mocks** are listed in the design brief
§Corrections and in §10.

## 9. Acceptance criteria

- [ ] With no token / a refused token / a good token, Settings › Jira shows the connect form / *Jira refused the saved token* / *Connected as …*; `jira.json` holds no credential and the token is only in the user-only `jira/<site>.token` (FR-3b, FR-4, FR-7) — JI-2/JI-3, FRAN-29 L8
- [ ] `RestClient` sends each research §3 request (method, path, Basic header, body pinned by `rest/requests/*.json`) through a fake HTTP layer, and maps 401/404/400/429/transport to FR-3's codes; the start and hand-back transitions POST the transition **id** the workflow offers, and the worklog is written. (FR-3, FR-31–FR-35) — FRAN-29 L8
- [ ] `jira_list` sends `(<jql>) AND project in (<mapped>) ORDER BY …` with max 50; a row of an unmapped project is dropped; no file is written. (FR-16, FR-39) — JI-2
- [ ] `extract_criteria` returns the list under the configured heading, `[]` without one, and the custom field's lines when configured. (FR-13) — JI-2
- [ ] The brief contains key line, summary, description, numbered criteria and ≤ 10 comments, ≤ 32 KiB, criteria never cut. (FR-14) — JI-2
- [ ] Branch/slug: `{type}/{key}-{slug}` renders `fix/ORB-412-oauth-state-lost-when-the-callback-is` for a Bug and `feat/A_1-7-…` for a Story in `A_1`. (FR-10, FR-15) — JI-3/JI-4
- [ ] `jira_start` creates the worktree session with `ticket`, sends the edited brief as the first turn, then the start write; a create failure writes nothing to Jira. (FR-18, FR-19) — JI-4
- [ ] The New task modal lists tickets, filters client-side, shows the brief and the start write, and starts with `⌘⏎`. (FR-22–FR-24) — JI-5
- [ ] Roster: a ticket session leads with its key; a second session on the same ticket nests under the first only in the same band; *No ticket* rows; footer count only after the picker was opened. (FR-25, FR-25b) — JI-6
- [ ] Ticket tab: only a user click ticks; a session proposal shows evidence and **Tick**; comments are read-only and refetched on open. (FR-26–FR-29b) — JI-7
- [ ] No core path besides `writes.rs` calls a JiraClient write method (test). (FR-30) — JI-8
- [ ] A target status the workflow lacks is skipped with `notInWorkflow`, never substituted; already-there is `already`. (FR-33) — JI-8
- [ ] Hand back runs PR → transition → comment → worklog; a failed line does not stop the next; Retry re-runs one line; the PR line reuses `create-pr.ts`. (FR-34–FR-38) — JI-8
- [ ] Every §7 case named by the ticket (unmapped project, status not in workflow, Jira unreachable, ticket deleted or moved, key with digits or `_`) has a core test against the fake client. — JI-2/JI-8

## 10. Decisions (settled 2026-12-10, at the freeze)

0. **Transport: REST v3 + API token (epic decision 1, FRAN-29 L8 amendment).** The research's
   recommendation, taken after the first build proved its point: `acli` has no transition list
   and no worklog, so FR-31/FR-32 were always skipped and FR-35 always failed. `RestClient`
   (FR-3) replaces `AcliClient`, which is removed rather than kept as a fallback (keeping it
   meant a second connection model, `cli-missing`, `JIRA_CLI_MISSING` and a transport switch for
   a client that cannot do two of the four writes). The token is stored per FR-3b — the research
   proposal (`multi-provider-endpoint` FR-2's user-only file), since no keychain crate is a
   dependency.

1. **Tickets live in Sessions (epic decision 2).** Roster + New task, no app-bar view. The New
   task segment becomes `From a ticket · Blank task · Orchestrator`: the mocks show two
   segments because they predate the orchestrator's merge; *Blank task* is today's *Session*.
2. **Criteria are hand-checked in v1 (epic decision 3).** A session may propose a criterion with
   its evidence (FR-27); nothing ticks without the user. The mock's *Ticked from what the sessions
   changed and ran* becomes *Proposed by the session — tick what you agree with*.
3. **Criteria source is configurable (epic decision 4).** A description section (default heading
   *Acceptance criteria*) or a custom field id (FR-12/FR-13). Whether the spike shows a reason to
   change the default is recorded in `specs/research/jira-transport.md`.
4. **Roster footer count**: the count of the last list fetched **in this app run**, memory only;
   absent before the picker is opened. A footer fetch of its own would be a second query.
5. **Exactly four writes.** The mock 63 lines *Assign it to me* (a reassignment, a non-goal) and
   *Comment the branch name on the ticket* (a fifth write) are dropped.
6. **One query.** The mock 63 tabs *Assigned to me / Open sprint / Recently viewed* are dropped:
   one JQL, client-side filter only.
7. **`{type}`** maps *Bug* → `fix`, every other type → `feat` (the repo's own `feat/` / `fix/`
   convention); mock 63's `feat/` on a Bug is corrected. **`{key}` keeps Jira's case**
   (`feat/ORB-412-…`, mock 64). A cohorte-driven ticket's branch is cohorte's own (lowercase,
   `jira-cohorte-bridge`).
8. **Connection wording**: mock 66's *API token in the OS keychain* is not what v1 does (no
   keychain crate, decision 2026-08-12); the card says the token is saved for this user only on
   this machine (FR-3b, FR-6b).
9. **Writes target the issue id**, not the key, so a moved ticket is still written correctly.
10. **Status names come from the workflows, not from English defaults.** The epic notes FRAN has
    neither *In Review* nor *Acceptance*, and this site's statuses are French (*À faire*): an
    English default would be skipped out of the box. Settings offers the workflows' own names,
    preselects only where unambiguous (FR-11) and otherwise leaves the write disabled until the
    user picks — the runtime never guesses (FR-33).
11. **A short session name, editable in the modal** (mocks: `oauth-state-retry`), defaulting to
    the template; the branch's `{slug}` follows it. The bridge files the cohorte title as
    `"<KEY> <short name>"`, which fixes cohorte's immutable id.
12. **Disconnect forgets the token; Turn off keeps it** (FR-11b) — two separate controls, since
    Francois now holds the credential.

## 11. Traceability — FR → frame → ticket → test

| FR | Frame | Ticket | Test |
|---|---|---|---|
| FR-1–FR-5 (incl. FR-3b) | 66 (connection card) | JI-2 FRAN-29 (+ L8 REST) | core: fake `JiraClient`; `RestClient` over a fake HTTP layer and the REST fixtures; credentials store; bounds |
| FR-6–FR-12 (incl. FR-11b) | 66 | JI-3 FRAN-30 | core: settings round-trip, validation, template render, status preselection (unique-category / named / empty); front: settings-nav `'jira'`, Disconnect hides surfaces |
| FR-13–FR-17 | 63 (detail pane) | JI-2 FRAN-29 | core: `extract_criteria`, brief, slug, JQL wrapper (pure) |
| FR-18–FR-21 | 63 → 64 | JI-4 FRAN-31 | core: `jira_start` order + no-write-on-failure; `TicketRef` serde round-trip; branch suffix |
| FR-22–FR-24 | 63 | JI-5 FRAN-32 | front: segment default, client filter, "already worked" selector |
| FR-25–FR-25d | 64, 65 (roster, header, brief block), settings sheet | JI-6 FRAN-33 | front: ticket grouping selector within a band; second-line derivation; footer count; first-user-block = brief; FIXED AT SPAWN line |
| FR-26–FR-29b | 64 (Ticket tab) | JI-7 FRAN-34 | core: check survival on criteria change; report-block parser; front: tab order |
| FR-30–FR-38 | 65, 66 | JI-8 FRAN-35 | core: write-path grep test, status resolution, line order/independence, `activeMs`; front: PR line via `create-pr.ts` |
| FR-39 | 66 (footer line) | JI-2 / JI-8 | core: no list/detail file written; no ticket text in logs |

## Rollback

`migrations: true` because persisted shapes change; there is no database.

- **Added**: `SessionMeta.ticket` (optional) on session records; `jira.json` and
  `jira-work.json` in the app data dir.
- **Revert**: revert the merge commit. The field is optional and serde ignores unknown fields, so
  an older build loads the records; ticket sessions open as ordinary sessions.
- **Lost**: the ticket identity of sessions (dropped the first time an older build rewrites the
  record) and the local criteria checks. Nothing in Jira is touched by a revert.
- **Down step on a dev profile**: quit, delete `jira.json` and `jira-work.json`.

## Remediation

**Ship review of L0–L8, 2026-12-11** (adversarial review of `origin/main...jira/fran-29b-rest-transport`).
The six invariants (writes gated in the core and only on a click, no guessed status, token never
in the webview/logs/a model, unmapped projects never shown, ticket-less sessions unchanged, ticket
text only in its own session) hold, with one gap, fixed:

1. **BLOCKING, fixed in L7** — the write gate checked the mapping on the key stored at start, which
   a move never rewrites, so a ticket moved to an unmapped project still got every hand-back write
   (§7 *moved*). `writes.rs` now reads the issue the id names and gates on its live project
   (`notMapped`); the same read stops `jira_start` trusting a webview id/key pair, and a deleted
   ticket posts nothing on any line (§7 *deleted*). The Hand back dialog disables its lines from
   `movedTo`. Tests: `a_ticket_moved_to_an_unmapped_project_gets_no_hand_back_write`,
   `a_start_on_an_issue_of_an_unmapped_project_is_not_mapped`, `hand-back.test.ts` §7 moved.
2. **Fixed in L6** — the evidence reader took the last assistant block anywhere after the report
   prompt, so a prompt queued during the report turn had its reply read as the report. It now
   stops at the next user block (`a_queued_turn_after_the_report_is_never_read_as_its_reply`).

**Open, non-blocking — follow-ups:**
- **FR-35 `activeMs` and FR-38 `TicketWork.pr` are not accumulated / persisted by the core yet**
  (JI-7/JI-8 stacking note 1194): the worklog field starts empty, the header's *· 1h 05 active*
  and the roster's `PR #n` never show. The acceptance rows for FR-35/FR-38 (§9, §11) are deferred
  to a follow-up ticket.
- The report send checks *busy* and then sends under a separate lock, so a turn starting in
  between queues the report prompt (decision 2026-10-08 says never queued). Make `do_send` refuse
  with `SESSION_BUSY` for a `Brief` source under the same lock.
- A comment/worklog whose response is lost (15 s timeout) reads `JIRA_UNREACHABLE` and Retry may
  post it twice; word the line *may have been posted — check Jira* or check before retrying.
- The token file `<config>/jira/<site>.token` is user-only but readable by any session running as
  that user (keychain follow-up; consider a default permission-guardrails deny on that path).
- `jira_status`/`jira_test` do not check `settings.enabled` in the core (FR-11b is UI-enforced);
  `francois sessions` (CLI) lists each session's `ticket.summary`/`url`; `jira-work.json` keeps
  Jira's error text in `lastWrites[].error`; a superseded `jira_get` is shown as an error by the
  Hand back dialog and a stuck loader by the Ticket tab; three commands take typed args that
  reject instead of resolving to `Result` on a malformed payload.

## Build notes — JI-2 (FRAN-29), 2026-12-10

Decisions taken while building §4.1/§4.3. Notes 3, 4, 9 and 10 **change or narrow FR behaviour**
(an FR-2 signature, the transition previews under `acli`, an additive `refresh?` on
`JiraListInput`, a stale-request error); the rest are implementation choices.

1. **Transport stays `acli`.** JI-0 recommends REST + API token (research §Recommendation) but
   is marked *BLOCKED (partially)*, and this spec lists REST as a non-goal with "no secret" in
   FR-3/FR-7/§10.8/§10.12. Changing transport needs a re-freeze; the trait keeps the seam.
2. **No authenticated `acli --json` capture exists.** `AcliClient` reads success payloads as
   Jira's own JSON (the REST v3 fixtures), tolerantly (`{issues}` or a bare array, etc.). This
   is unverified against a live `acli` — re-capture before relying on it.
3. **What `acli` cannot do is a typed error, never a guess:** `transitions` and `changelog` →
   `RUNTIME_UNSUPPORTED`; `add_worklog` → `JIRA_WRITE_FAILED { kind: 'worklog' }`. `jira_get`
   then previews both transitions as `available: false` **without** a reason (claiming
   `notInWorkflow` would itself be a guess). In practice FR-31/FR-32 cannot run on `acli`.
4. **FR-2 `transition(id, …)` takes the target status *name*:** `acli` transitions by name,
   never by transition id, and FR-33 resolves by name.
5. **Write success is `successCount == totalCount`**, never the exit code (`acli` exits 0 on a
   failed write). A generic `view` failure is decided by a one-row `issue = "<KEY>"` search,
   whose failures name their cause (signed out, offline, or Jira saying no such issue).
6. **Files**: FR-1's list plus `json.rs`, `adf.rs`, `slug.rs`, `jql.rs`, `status.rs`,
   `connection.rs`, `tickets.rs` (one concern each). Fixtures stay where JI-0 put them,
   `src-tauri/tests/fixtures/jira/`, not `src/jira/fixtures/`.
7. **Commands are the spec's** (`jira_status`, `jira_test`, `jira_list`, `jira_get`), not the
   ticket's working names (`jira_detect`, `jira_tickets`, `jira_ticket`); the error code is
   `JIRA_PROJECT_NOT_MAPPED`, not `JIRA_PROJECT_UNMAPPED`.
8. **`TicketRef` / `JiraIssueId` / `JiraKey` live in `contract/ticket-ref.ts`**, re-exported by
   `common.ts`, because `common.ts` would otherwise cross the 1000-line cap (the `error-code.ts`
   precedent). `SessionMeta.ticket` is in the contract; its Rust field lands with JI-4.
9. **List cache** (the ticket's "short memory cache"): memory only, 30 s, keyed by the wrapped
   query + mappings, settings query only (a dry run always asks Jira). FR-23's **Refresh** must
   bypass it, so `JiraListInput` gains an additive `refresh?: boolean` (contract); JI-3's save
   must call `ListCache::clear` too.
10. **FR-5 stale requests**: a request overtaken while waiting for its verb's gate resolves
    `INTERNAL` with `detail: { superseded: true }` — the frontend ignores it.
11. **Unbalanced parentheses / an unterminated quote** in the JQL are refused locally as
    `JIRA_JQL_INVALID`; mapped keys are quoted in the wrapper.
12. **Disabled (`enabled: false`)**: `jira_list` / `jira_get` return `JIRA_NOT_CONNECTED` with no
    spawn; `jira_status` still probes (FR-11b's wording for the card is JI-3's).
13. **`{slug}` fallback**: the key lowercased with `_` → `-`, so §7's "`{slug}` never contains `_`"
    holds for `A_1-7`.
14. **Sprint / points** are best effort and detail-only: a custom field holding Jira Software
    sprint objects, and `customfield_10016` (Jira Cloud's *Story point estimate*) when numeric.
    The list asks for no custom field (their ids vary per site), so list rows carry neither.
16. **Probes are serialised** (FR-5): one `auth status` at a time; a re-probe after an auth
    failure is skipped while one runs, and never happens when Jira is turned off.
15. **Criteria default heading stays `Acceptance criteria`** (the spec's one configurable
    string), so FRAN tickets need `Critères d'acceptation` set in Settings; a leading `[ ]` /
    `[x]` (also escaped) is read as a checkbox, per research §4.


## Build notes — JI-3 (FRAN-30), 2026-12-10

1. **Status pickers under `acli` (FR-11).** `acli` has no workflow/status endpoint (research §1),
   so `jira_projectStatuses` offers the statuses **seen** on each mapped project's 100 most
   recently updated issues (`project in (…) ORDER BY updated DESC`), per project, deduplicated,
   ordered by category. Real names from that project, never an English default; a status no issue
   has reached yet is missing until one does. The saved name is always offered even when absent
   from the sample. Swapping the transport for a workflow read changes only this command.
   Because the names are a sample, the picker labels a name *not seen in <KEY>* (not *not in*),
   and the preselection is a claim about the sample — still only shown, then saved, never used
   at runtime without the user seeing it.
2. **Preselection runs in the frontend** (`features/jira/jira-settings.ts` `preselectStatuses`,
   unit-tested), not the core: it needs the statuses read, and the core's save never calls Jira.
   It fires once — the save that adds the first mapping (both statuses still empty) arms it, the
   next statuses read applies it — and only if nothing was picked meanwhile.
3. **Command names are the spec's** (`jira_settings`, `jira_save_settings`, `jira_projects`,
   `jira_project_statuses`), not the ticket's working names (`jira_settings_get` /
   `jira_settings_set`). `jira_save_settings` takes `{ settings }`.
4. **Save validation (core, `jira/settings.rs`)**: FR-8 keys, one Francois project per Jira key
   (`INVALID_INPUT { field: 'mappings' }`), unknown project → `PROJECT_NOT_FOUND`; base branch
   blank → absent, whitespace refused; FR-9 the JQL must survive the wrapper locally
   (`JIRA_JQL_INVALID`), and the page dry-runs it against Jira first when connected, saving
   nothing on Jira's refusal; FR-10 unknown placeholders / unmatched braces / empty templates
   refused (`{summary}` session name only); FR-12 heading non-empty, field id `customfield_\d+`.
   A save clears the list cache and re-probes the connection unless Jira was just turned off.
5. **Orphan sweep (FR-8)** happens on every read (`jira_settings` and every command that loads
   the settings), against the live project registry; the file is rewritten on the next save.
6. **Settings routing**: App › Jira is owned by the `accountsOpen` flag, like Accounts
   (`settings-nav.ts` `isAppPage`). The nav count is the number of mappings.
7. **One subscriber** to `francois://jira/event`: `initJiraFeed()` (`src/lib/jiraStore.ts`), called
   from App's mount next to `initCohorteFeed`. It also reads the settings (no `acli` spawn); the
   connection probe runs when the Settings page opens.
8. **Unmap** is a direct `×` per row (the mock's `⋯` menu would hold only that one action).
   Without a connection the *Map a Jira project* row takes a typed key instead of a list.
9a. **Saves are serialised** (`serialSaves`, unit-tested): each edit is a function applied to
    the latest stored settings, one save at a time, so a blur that fires two saves (leave a field
    by clicking a switch) never writes one over the other, and the JQL save after its dry run
    cannot clobber an edit made meanwhile.
9b. **FR-5 / FR-11b on the new reads**: `jira_projects` and `jira_projectStatuses` run through
    `Service` with a gate each; turned off ⇒ `JIRA_NOT_CONNECTED { disabled }` with no spawn. The
    page reads the probe (`jira_status`) only when Jira is on. A save's re-probe is
    `reprobe_if_idle`, so a burst of saves shares one `auth status`.
9. **A transition write with no picked status** shows its switch off and disabled with *Pick a
   status — this write stays off until one is chosen*; the stored boolean is kept.
10. **Disconnect copy** (FR-11b): *Jira is turned off in Francois* + `acli jira auth logout`;
    sign-in hint `acli jira auth login --web` for `cli-missing` / `signed-out`. Errors show the
    `AppError.message` only, never its `detail`.
11. **Not done in JI-3, deliberately:** template rendering lives in the frontend only
    (`jira-settings.ts`, mirrors `slug.rs`) — §5/§11 place it in the core, but no core path needs
    a rendered name yet (the modal passes `branch`/`sessionName` to `jira_start`); JI-4 adds a core
    renderer if it must re-derive one. The FR-10 preview always uses `ORB-412 · OAuth state retry`
    (the store keeps no last list until JI-5). The FR-12 field picker is a typed
    `customfield_…` id, not a list from the client (the trait has no fields verb).
12. **Departures from frame 66**: the mapping table edits in place (a project select and a
    base-branch input where the frame draws text); unmap is `×` (note 8). Visual conformance was
    checked against the 66 / L66 screenshots only — the page was not rendered in a running app.
13. **Orphan sweep at startup** is safe: `project::load_projects` runs synchronously in
    `.setup()`, before any IPC, so `initJiraFeed`'s read sees the loaded registry.


## Build notes — JI-4 (FRAN-31), 2026-12-10

1. **`jira_start`, not a widened `session_create`.** The ticket asks for `session_create` to take
   `ticket` + `brief`; the frozen contract already chose `jira_start` (FR-18, §5), so
   `session_create`'s wire is byte-identical and a session without a ticket is created exactly as
   before. `ticket` reaches the session through the core-only `CreatePreset` (like the
   orchestrator's `parentId`), stamped in `create_session_impl` and nowhere else.
2. **Where it lives.** `jira_start` and `jira_ticket_sessions` are in
   `session/commands/ticket.rs` (the `orchestrator_create` precedent); the validation and the
   create → brief → write order are pure in `jira/start.rs` over three injected steps, and the
   start write is in `jira/writes.rs` (FR-30). `jira` never names `session`, so no new
   `jira <-> session` module cycle.
3. **A brief that fails to send** returns that error and **skips the start write**: the session
   exists (it is in the roster), but nothing started, so Jira is not told work began. A create
   failure returns before any Jira call (tested). "Sent" means accepted by `do_send`: a failure
   *after* it (the runtime's preflight, the child's spawn) surfaces as a session error on the
   turn, after the start write ran; a preflight failure also leaves the brief out of the
   transcript (`turn.rs` buffers the user block only once preflight passes) — the same as for any
   first message today.
4. **Project defaults applied** (FR-18 step 1): model (unless the modal chose one), effort,
   permission mode, runtime, `allowGit`, account and response mode, from `project::session_seed`.
   **A default profile is not applied** — resolving its system prompt and argv is the modal's job
   today (projects FR-19); JI-5 can pass a profile once `JiraStartInput` carries one.
5. **`jira_ticket_sessions { ticketId }` → `SessionMeta[]`** (additive verb, like `refresh?`):
   the ticket names it `jira_ticket_sessions(key)`, but sessions are matched on `ticket.id`
   (Jira's stable id, §7 *moved*), oldest first, derived from the live engine — nothing persisted.
6. **`jira-work.json` / `TicketWork` (FR-20) is not created yet.** Nothing in JI-4 reads it, and
   its contents (criteria checks, `activeMs`, `lastWrites`) are JI-7/JI-8's; the session list it
   would hold is derived (note 5). `jira_work` lands with the record. The confidentiality test
   (`the_module_neither_logs_nor_writes_files`) will need `work.rs` exempted like `settings.rs`.
7. **The brief is sent with a new `SendSource::Brief`**: raw like `Skill` (an edited brief that
   starts with `/model` is a message, not a command) but asking no runtime capability, so Claude
   Code, Codex, Grok and endpoint sessions all receive it through the same `do_send` →
   `begin_turn` path as a typed first message (user block buffered, persisted, `message.user`).
8. **Start write (FR-31/FR-33) under `acli`**: the current status is read (`issue`), *already*
   there ⇒ `skipped/already`; the offered transitions are matched by name ⇒ `notInWorkflow` when
   absent. `acli` cannot list transitions (JI-2 note 3), so the **saved name is passed as is** —
   `acli` transitions by exact status name, nothing is mapped to a "closest" one — and Jira's
   refusal comes back `failed`. Disabled / unticked / Jira off ⇒ `skipped/disabled`, no status ⇒
   `skipped/noStatus`, both with no `acli` call. JI-8 owns the rest of `writes.rs`.
9. **Templates stay in the frontend** (JI-3 note 11): the modal sends the rendered `branch` and
   `sessionName`, which the core re-validates (branch: `git check-ref-format --branch` rules + no
   leading `-`; name 1–60 chars). FR-21's `-2`/`-3` default is `nextTicketBranch` in
   `features/jira/jira-settings.ts` (unit-tested) for JI-5's modal to use. A branch that exists is
   reused, one checked out elsewhere is `WORKTREE_BRANCH_IN_USE` — unchanged session-worktree FR-5.
10. **Argv unchanged without a ticket**: `spawn.rs`, `child_env.rs` and every adapter's args are
    untouched; their existing argv tests still pass. A ticket only adds the `ticket` key to the
    session record and to `session.meta`.
11. **Open: Grok passes the prompt as argv** (`-p <PROMPT>`). Windows caps a whole command line
    at 32,767 characters (≈ 8K if `grok` resolves to a `.cmd` shim run through `cmd.exe`), so a
    long brief — even one at FR-14's 32 KiB default cap — can fail the Grok turn's spawn. It shows
    as a session error on the first turn after `jira_start` returned (note 3), not as a refused
    start. Pre-existing for any long Grok message; the fix (prompt via file/stdin) is an adapter
    change outside this ticket. Claude Code, Codex and endpoint sessions are not affected.
12. **The start write runs outside the FR-5 per-verb gates** and synchronously inside
    `jira_start`: up to two `acli` calls (`view`, then `transition`; 15 s timeout each) after the
    session is already live and its brief sent. JI-5's modal should treat `jira_start` as
    possibly slow and show the session as soon as its `session.meta` arrives.
13. **Unverified against a live `acli`**: the start write targets the numeric issue id
    (decision 9) as `--key=<id>` and `view <id>`; the research doc only shows keys. `jira_get`
    already passes the id to `comment list --key` (JI-2), so this is the same assumption —
    re-capture before relying on it; a refusal comes back as a `failed` write, never as a lost
    session.



## Build notes — JI-5 (FRAN-32), 2026-12-10

Frontend only: no Rust, no contract change beyond the invoke wrapper `jiraGet` the contract
already named (`jira_get`, FR-17).

1. **The frozen spec beats the ticket text**, as in JI-2..JI-4: three segments
   `From a ticket · Blank task · Orchestrator` (§10.1), **no** *Assigned to me / Open sprint /
   Recently viewed* scopes (§10.6, one JQL, client filter), **one** start-write switch (§10.5).
   The ticket's "mapping ticket → `SessionCreateInput`" is ticket → `JiraStartInput`
   (`startInput`, JI-4 note 1): `session_create`'s wire is unchanged.
2. **The write seam.** The start write is data — `startWritePlan(settings, detail)` decides shown /
   disabled / default — and the only way it leaves the modal is `JiraStartInput.startTransition`,
   which is `true` only when the row is shown, enabled **and** ticked (tested). The core's
   `jira_start` → `writes.rs` (JI-4, owned by JI-8) is the single seam; the modal never calls a
   write verb. Nothing in `writes.rs` was touched.
3. **Under `acli` the preview is `available: false` with no reason** (JI-2 note 3) while the core
   still transitions by the saved name (JI-4 note 8), so only `reason: 'notInWorkflow'` disables
   the switch (*FRAN has no "In Review" — skipped*); `already` shows it **off** (FR-21). Settings'
   write off or no status picked ⇒ the row is not drawn.
4. **Segment state** (`jiraSegmentState`): Jira off / unhydrated ⇒ the segment is not rendered
   (FR-11b); `cli-missing` / `signed-out` / `error` / no mapping ⇒ the state line + **Set up Jira**.
   The modal calls `hydrateJira()` on open — nothing else probes the connection at app start.
   The default is fixed once the probe answers, so the body never flips under the user. The
   last-used segment is window chrome (`localStorage` `francois.newTask.segment`); a settings
   carry-over (*New session from these*) always opens on *Blank task*.
5. **Set up Jira / Edit in Settings** close the modal and park a request
   (`features/jira/settings-request.ts`, the cohorte precedent): `setAccountsOpen(true)` alone
   lands on Accounts.
6. **Filter** (`filterTickets`): every whitespace token must prefix-match the key or a summary
   word (words split on non-letters, so `config.retry.maxAttempts` holds `retry`). Type and status
   are not searchable.
7. **"Already worked" line** (`workedLine`): live (non-terminal) sessions matched on `ticket.id`; a
   session waiting on you wins over a running one; `running` counts from `startedAt`, the others
   from `lastActivityAt`. The line carries the session's state colour — the only colour in a row.
8. **Keyboard**: the cursor is not the selection. `↑/↓` move the cursor and `⏎` selects (fires
   `jira_get`) **only from the filter or the list** (`listKey` scope); anywhere else — the brief,
   the switch, the model menu, a segment tab — those keys stay the control's own. `/` focuses the
   filter from anywhere but a text field, `⌘⏎` starts, `Esc` closes. Re-selecting the loaded
   ticket keeps its edited draft; selecting another resets the model override. A `jira_get` answer for a key no
   longer selected, and any `superseded` error (JI-2 note 10), are dropped.
9. **Start** (`jira_start` can take ~30 s after the session is live, JI-4 note 12): the modal
   hands the session over (`onCreated` + close) as soon as its `session.meta` lands in the store
   (`upsertSession` appends an unknown id) — matched on `ticket.id`, not in the roster before the
   click — and the call runs on. A failed
   start write then arrives as an error toast (*Session started, but ORB-412 was not moved in
   Jira — …*). **Retry** for that write is JI-8's (no retry verb in the contract yet).
10. **Model**: the picker loads the project's default account's catalog and starts on the project
    default; `modelId` is sent only when changed (the core applies the default otherwise).
    The profile, effort, permissions etc. are the project defaults the core applies (JI-4 note 4).
11. **Brief** is measured in UTF-8 bytes against 64 KiB (§7 *Brief over 64 KiB*); the short name
    1–60 chars; the branch through session-worktree's `isValidBranchName`. Editing the short name
    re-renders `{slug}` in the branch until the branch is edited by hand.
12. **List rows carry no sprint or points** today (JI-2 note 14): line 3 renders what is present
    (`orbit` alone). `jiraStore.lastListCount` keeps the last list's row count for JI-6's footer
    (§10.4), memory only.
13. **Components**: `TicketKey` and `TicketRow` in `src/features/jira/` (design brief). The modal
    is 1040 wide on *From a ticket* (frame 63), 640 otherwise.
14. **Cross-feature imports** (warn-level ratchet): `jira → sessions` for `ModelPicker`,
    `isStartChord` and `isValidBranchName`, `sessions → jira` for the body. Moving `ModelPicker`
    to `src/ui/` would clear the first; not done here.
15. **Opening on a ticket** (FR-21 / FR-25 footer / FR-25d): `requestTicketTask(key?)`
    (`features/jira/ticket-task-request.ts`) parks the request and opens New task; the dialog
    takes it once on mount, opens on *From a ticket* and fetches that key's detail. JI-6 / JI-7
    call it — they need not touch `NewTaskDialog.tsx`.
16. **FR-21 branch**: a ticket already worked (any session with that `ticket.id` and a worktree)
    defaults to the oldest session's branch + `-2` (`-3`, …, `nextTicketBranch`, skipping every
    branch a session holds); that branch does not follow the short name.
17. **List errors** name their cause (`listErrorLine`): only an unreachable Jira reads *Couldn't
    reach <site>*; a refused JQL / no mapping / not connected say so, with **Edit in Settings**.
    A probe that fails outright becomes the `error` state, never an endless *Checking…*.
18. **Not verified in a running app**: the layout was checked against the 63 screenshot only;
    L63 and the two component frames were not fetched — light relies on tokens alone. The list
    pane shrinks to 260 px so the 720 px minimum window still fits (the panel clamps to the
    viewport).

## Build notes — JI-6 (FRAN-33), 2026-12-10

Frontend only: no Rust, no contract change.

1. **"Unchanged when Jira is not connected" — the gate** (`rosterTicketMode`,
   `features/jira/ticket-roster.ts`, unit-tested): the *No ticket* mention, the **Pick up a
   ticket** footer and its palette command show only when Jira is on (FR-11b) **and** has at
   least one mapping **and** no probe that ran says anything but `connected`. An unprobed
   connection counts as connected (nothing probes at start, JI-3 note 7; a mapping exists only
   because the user connected once). Settings default to `enabled: true` with no mapping, so a
   fresh install's roster is pixel-identical to before. A session that **carries** `ticket`
   still shows its key, header chip and brief whatever the gate says — the ticket is that
   session's identity (FR-19), not a Jira surface.
2. **Placement** (`features/sessions/ticket-placement.ts`, unit-tested) runs on the output of
   the orchestrator placement and reads band/tier from node membership. The lead is the oldest
   live session (`startedAt`, the core's own *oldest first* key in `ticket_session_ids`), else
   the oldest; others nest under it (oldest first) only inside its painted list. A row already
   nested under an orchestrator stays there. The lead is judged against the unfiltered list.
   A ticket whose session waits on you is in NEEDS YOU as that session's own keyed row (its
   Allow / Deny intact) — the group is never moved as a whole (decision 2026-08-20).
3. **Row shapes**: a keyed row (lead, or a sibling in another band) reads `Ticket key` +
   summary, second line `<session> · <activity>`; a **nested** sibling reads as a plain row
   (name + activity, no chip), as frame 64 draws `regression-test`. The approval card keeps its
   lines and adds the session name under a keyed head; it does **not** take a *No ticket* line
   (its own lines already say what it asks). Orchestrator rows never say *No ticket* (an
   orchestrator is not a task on a ticket).
4. **Settled second line** (`ticketSecondLine`): reads `TicketWork` from `jiraStore.work`
   (hydrated/updated from JI-7 on). *Handed back* needs JI-8's `lastWrites` and takes the status
   name from Settings' hand-back status (the write targets exactly that name, FR-33); absent
   data falls through to today's line. The header pill appends `· 1 h 05 active` only once
   `activeMs > 0` (JI-8's FR-35); until then it is today's pill.
5. **Footer**: a row above the existing strip (Agents · MCP · Skills · Flows · Profiles stays),
   *+ Pick up a ticket* with `n for you` from `lastListCount` (absent until the picker ran,
   §10.4). It and the palette command call `requestTicketTask()` (JI-5 note 15).
6. **`'ticket'` joins `SESSION_PANEL_TABS` first** here (FR-29b) so the header chip can open
   it; the section registers with JI-7. Until then the panel falls back to its first section.
7. **FR-25c / FR-25d** (in §11's JI-6 row, not in the ticket's list) are done: the brief block is
   positional (`briefBlockId`: the first user block of a ticket session, **only while the
   transcript's start is held** — with older pages still on disk no block is called the brief);
   the turn head reads `Brief · <KEY>`, body clamped to 3 lines with an expander. The settings
   sheet's FIXED AT SPAWN leads with `ticket  ORB-412 · <summary>`, and *New session from these*
   on a ticket session closes the sheet and calls `requestTicketTask(key)` (FR-21 path).
8. **Not verified in a running app**: checked against the 64 / L64 screenshots only; nothing
   was rendered, so FRAN-33's *conforme aux frames 64 / L64* is unverified.

## Build notes — JI-7 (FRAN-34), 2026-12-10

1. **`jira/work.rs` is the record** (FR-20): `jira-work.json`, one `TicketWork` per issue id,
   loaded lazily, written atomically after a mutation that changed something; exempted with
   `settings.rs` in the confidentiality test. Created by `jira_start` right after the session
   (before the brief, so a brief that fails still leaves it), and lazily by `jira_work` for a
   ticket session that predates JI-7. Dropped with its last session (`session_remove`).
   `sessionIds` is re-derived from the live engine on every `jira_work` (JI-4 note 5).
   An unreadable file loads as empty rather than refusing every Jira surface.
2. **Criteria reach the record only through `jira_get`** (FR-18 makes no Jira call): every
   successful `jira_get` re-aligns the record by text (`align_criteria`: a check — and a
   proposal — survives only on an item whose text is unchanged; identical texts keep independent
   checks) and emits `work.update`. So the tab can show known criteria while Jira is unreachable.
3. **FR-39 / persistence**: checks persist; **proposals are memory only** (the file must hold
   ids, keys, session ids, check state and criteria strings only — evidence is none of those).
   A restart keeps every tick and drops pending proposals.
4. **Only a click ticks** (FR-26): `jira_set_criterion` is the only path that sets `checked`;
   `apply_proposals` never touches it (tested, core and front). The tab's three states —
   `confirmed` (ticked), `proposed` (unticked + a `met` proposal, shows **Tick**), `unchecked` —
   and the `n / m` counter count ticks only.
5. **Ask for evidence** (FR-27, `handBack: false` only — `true` is JI-8's FR-37 and is refused
   `INVALID_INPUT { field: 'handBack' }` for now): refused `SESSION_BUSY` while a turn runs (never
   queued), `INVALID_INPUT` without known criteria. The core sends `report::prompt` (raw, like
   the brief) and parks the request keyed by session + the prompt's block id
   (`session/ticket_report.rs`). Every turn end already passes through
   `orchestrator_pump::on_child_progress`; that is the one seam the hook sits on. A request is
   settled by the first progress call after its own user block is buffered and the session is
   no longer busy; it reads the last assistant block **after** that user block, so an earlier
   reply is never taken for it. `jira::report_arrived` parses (last ```` ```francois-criteria ````
   block, ≤ 32 items, evidence cut to 500 chars, out-of-range indices dropped, a later item for an
   index wins) and emits `report` + `work.update`, or `report.failed { noBlock | malformed }`.
   Known gap: a report turn whose preflight fails never buffers its user block, so its request
   stays parked (memory only) until the next request on that session or its removal.
6. **The prompt is visible** in the transcript as a user message (it is a real turn).
7. **Pull request line** reads `TicketWork.pr` (FR-38, JI-8) when set, else the PR open on this
   session's own branch through the Changes card's `useSessionPull` (`gh`, polled while the tab
   is open; no `gh` ⇒ *none yet*).
8. **Jira unreachable / ticket deleted / unmapped**: the header shows one *Not refreshed — …*
   line (`refreshErrorLine`), comments say *Comments not refreshed*, and the criteria, checks
   and links (all local) stay. A `superseded` read is dropped.
9a. **Ask for evidence** is disabled only while the session's turn runs; a re-ask re-parks (so
    a request lost to a failed preflight never leaves the button dead).
9b. **Work records are hydrated once per ticket per app run** from the roster
    (`hydrateTicketWork` / `ticketIdsToHydrate`, §6) so the settled rows' *n / m · ready to hand
    back* line and the tab badge hold before any Ticket tab is opened; later changes arrive as
    `work.update`.
9. **Hand back seam** (`features/jira/hand-back-request.ts`): `requestHandBack({ ticketId, key,
   sessionId })` → the listener JI-8's modal registers with `onHandBackRequest`. With no listener
   (this branch) the button toasts *Hand back is not available in this build yet.* The button is
   always enabled and turns primary when `n == m` (never with no criteria). With Jira turned off
   (FR-11b) the footer is not drawn; the local criteria and links still are.
10. **FR-29b default tab**: the first time a ticket session's panel renders in this app run
    (memory-only set; the panel only renders while open, so this never opens a closed panel), the
    panel switches to Ticket through the ordinary tab setter — which also persists `ticket` as
    the global last tab; a session without a ticket then falls back to the first section.
11. **Merge point with JI-8**: JI-8 adds `lastWrites`/`activeMs`/`pr` updates and FR-37's
    `handBack: true` to the same `work.rs` / `jira_request_report` — expect a conflict there.
12. **Not verified in a running app**: layout checked against the 64 and L64 screenshots only
    (L64 adds no colour beyond tokens); nothing was rendered.

## Build notes — JI-8 (FRAN-35), 2026-12-10

1. **Core (`jira/writes.rs`)**: `hand_back_transition`, `comment`, `worklog`, plus `hand_back`
   running them in the fixed order transition → comment → worklog with no early return (a failed
   line never stops the next, nothing rolled back). Each write is gated **in the core** before any
   client call: Jira off or its Settings switch off ⇒ `skipped/disabled`; the key's project no
   longer mapped ⇒ `skipped/notMapped`; no hand-back status ⇒ `skipped/noStatus`. Start and
   hand-back transitions share one FR-33 resolver, so a retried transition that already landed
   reads `skipped/already` (idempotent). FR-30's grep test scans every production slice of
   `src-tauri/src` for `.transition(` / `.add_comment(` / `.add_worklog(` outside `writes.rs`.
2. **The PR link is composed by the modal, not the core** (FR-34 departure). The contract carries
   no PR URL, and FRAN-35 requires *the comment shown is exactly the one posted*: the modal
   appends `Pull request: <url>` (`composeComment`, unless the body already holds it) before
   sending, shows it under the field (`+ Pull request: …`) and, after the run, the exact posted
   body; the core posts the body byte for byte (tested against the fake's captured body).
3. **`jira_hand_back`** lives in `session/commands/ticket.rs` beside `jira_start` (`jira` never
   names `session`): it writes only to the session's own `ticket` — a `ticketId` that is not that
   session's is `INVALID_INPUT { field: 'ticketId' }`, an unknown session `SESSION_NOT_FOUND`;
   an empty / over-16 KiB comment or a worklog under 60 s is `INVALID_INPUT { field }` before any
   write. **Retry** is the same verb with one line (no new contract). A session cannot reach this
   verb: it is only invoked from the modal's click.
4. **PR line (FR-36.1)**: `create-pr.ts` reused; it gains an optional `{ titlePrefix }` so the title
   starts with `<KEY>: ` (Figma 65) — without it the prompt is byte-identical (tested), so the
   Changes panel and the palette are unchanged. `requestCreatePr` resolves on accept, so the modal
   waits on the sessions store (`waitSettled`: busy → idle, or a 3 s grace if it never turns busy),
   then FR-38 is `github_list_pulls { state: 'all' }` filtered on `head === branch` client-side
   (the core has no `--head` filter). A busy session fails the line *<session> is busy — Retry*
   without sending.
5. **Not built here — `TicketWork` / `jira-work.json` / `jira_work` / `activeMs` (FR-20, FR-35) and
   `lastWrites`**: JI-7 (parallel) owns the record, and two `work.rs` would collide. Consequences:
   the worklog line has no default (*Log time on <KEY>*, typed as `1h 05m`), the summary line
   shows only `s sessions · f files +a −d` (criteria `k / m` and commits have no source on this
   branch), and hand-back results are not persisted, so JI-6's *Handed back · <status> · PR #n*
   line has nothing to read yet. Whoever lands `TicketWork` should record `JiraHandBackData.writes`
   into `lastWrites` in `jira_hand_back`.
6. **Draft comment (FR-37)**: on open, an idle session is asked through `jira_request_report
   { handBack: true }` (wrapper `jiraRequestReport`; **the verb is JI-7's and does not exist on
   this branch**, so it currently fails and the field reads *No draft from the session — write
   the comment yourself*). `report.handBackDraft` / `report.failed` land in
   `jiraStore.handBackDrafts` (the one event router); a draft older than the opening is ignored;
   *Write it yourself* drops the pending one. Busy ⇒ refused in place, never auto-sent.
7. **Entry point**: `requestHandBack(sessionId)` (`features/jira/hand-back-request.ts`) is the one
   way in; `HandBackHost` is mounted once in `App`. JI-7's Ticket tab footer calls it. Interim:
   a `<KEY> · Hand back <KEY>…` row under the session panel's tab strip for a ticket session while
   Jira is on (remove it once the Ticket tab lands).
8. **Start-write Retry (JI-5 note 9)** is not wired: the start toast still has no Retry. The core
   seam exists (`writes::start_transition`) but no verb re-runs it alone; add one (or a
   `startTransition` line on `jira_hand_back`) with the contract owner.
9. **Unverified against a live `acli`**: `add_worklog` is always `JIRA_WRITE_FAILED` under `acli`
   (JI-2 note 3), so the worklog line fails until the transport changes; the comment goes through
   `--body=<text>` as argv — a 16 KiB multi-line body is untested on Windows when `acli` resolves
   to a `.cmd` shim (≈ 8K command-line cap).
10. **Cross-feature import** (warn-level ratchet): `jira → diff` for `requestCreatePr`, as FR-36
    requires reuse "as is". Layout checked against the 65 screenshot only (L65 not fetched; light
    relies on tokens); not rendered in a running app.
11. **Modal state rules**: the switches take their defaults once the ticket and PR reads settle
    (**Hand back** stays disabled until then), and a switch the user moved is never re-ticked by a
    later read (`mergeTicks`). The modal stays dismissible while the PR line waits on the session
    (which may park on an approval — the line then reads *<session> is waiting on you*); a modal
    dismissed mid-run sends no Jira line. A closed, unmerged PR does not count as existing. Only a
    comment Jira accepted is shown as posted; before the click, a PR line that will run shows
    *+ Pull request: <url> — appended once the PR exists* under the field.

## Build notes — stacking JI-7 and JI-8 (FRAN-34 + FRAN-35), 2026-12-10

JI-7 and JI-8 were built side by side off JI-5; the stack puts JI-8 on top of JI-7 and wires the
seams each left for the other.

1. **One entry point** (supersedes JI-7 note 9 and JI-8 note 7): `requestHandBack({ ticketId,
   key, sessionId })` (`features/jira/hand-back-request.ts`) opens the Hand back modal on that
   session — it sets the store `HandBackHost` reads. The listener seam (`onHandBackRequest`), the
   *not available in this build* toast and JI-8's interim `<KEY> · Hand back <KEY>…` row under the
   session panel's tab strip are gone: the Ticket tab's footer is the way in.
2. **`lastWrites`** (closes JI-8 note 5's hand-over): `jira_hand_back` records its results into
   the ticket's `TicketWork.lastWrites` (`WorkStore::record_writes`) and emits `work.update`, so
   JI-6's *Handed back · <status>* roster line has its source. The latest result **per write
   kind** is kept: a one-line Retry replaces that line's result and leaves the others. A ticket
   with no record writes nothing there. `activeMs` and `pr` stay at their defaults — still open.
3. **FR-37 draft** (supersedes JI-7 note 5's refusal of `handBack: true` and JI-8 note 6's
   *the verb does not exist*): `jira_request_report { handBack: true }` sends
   `report::prompt_with_hand_back` — the criteria turn plus a ```` ```francois-handback ````
   block, or the draft request alone when no criteria are known yet — and parks the request with
   `hand_back`. On settle, `report::settle` reads the draft (last block, trimmed, ≤ 16 KiB on a
   char boundary) into `report.handBackDraft`; a missing or bad criteria block then costs only the
   proposals, and `report.failed` fires only when neither arrived. Busy is still refused in place,
   never queued. A ticket with no work record refuses with `INVALID_INPUT` (the modal reads that
   as *no draft*). Known rough edge: `report` / `report.failed` carry no `handBack` flag, so a
   hand-back draft turn also updates the Ticket tab's *Ask for evidence* notice.

## Build notes — FRAN-29 L8 (REST transport), 2026-12-11

Decision 1 recorded as **REST v3 + API token** (§10.0, FR-3, FR-3b). This supersedes JI-2 notes
1–5, the `acli` parts of JI-3 note 1 and JI-4 note 8, and JI-8 note 9: wherever an earlier note
says *under `acli`*, read the REST behaviour below.

1. **`AcliClient` is removed**, not kept as a fallback: a client that cannot list transitions or
   log work would have cost a second connection model, `cli-missing`, `JIRA_CLI_MISSING` and a
   transport switch. `ConnectionState` loses `cli-missing`, `Transport` is `'rest'`, and
   `JIRA_CLI_MISSING` leaves `ErrorCode` (core + `contract/error-code.ts`). The logged-out `acli`
   captures stay under `tests/fixtures/jira/acli/` as the research's evidence.
2. **FR-2 `transition(id, transitionId)`** as the spec always said: `writes.rs` resolves the
   saved status name against `transitions(id)` (same case-insensitive match as the preview in
   `status.rs`) and posts the matched transition's **id**. A transitions list that cannot be read
   now fails the write (`failed`), where `acli` passed the name through. `RestClient` refuses a
   non-numeric transition id before any request.
3. **Write errors**: `RestClient` only knows "a write"; `writes.rs` rewrites
   `JIRA_WRITE_FAILED.detail.kind` to the line's kind (`startTransition`, …) and keeps Jira's
   message.
4. **Comment and worklog bodies**: text → ADF as paragraphs (blank lines) with hard breaks
   (single newlines); Markdown stays literal, so Jira shows exactly what the user approved. The
   worklog carries the fixed comment *Session Francois* (research `requests/worklog_create.json`),
   and `started` is sent in UTC (`…000+0000`).
5. **Search** has no `total` on `POST /search/jql`: `JiraListData.total` is the rows returned and
   `truncated` comes from `isLast: false`, so the footer reads *Showing 50* without *of 132* —
   a count needs `POST /search/approximate-count`, a follow-up.
6. **Status pickers (FR-11)** still sample statuses from recent issues (JI-3 note 1): the trait
   gained no workflow read. `GET /project/{key}/statuses` would replace the sample — follow-up.
7. **`changelog`** (for `jira-cohorte-bridge`) is `GET /issue/{id}/changelog`, paged ≤ 10 × 100,
   filtered to `created ≥ since`; its test fixture is hand-written (none was captured).
8. **Credentials load** in `.setup()` (`jira::load_credentials`, two small file reads, no request).
   `jira_connect` probes with the candidate credentials **outside** the FR-5 gates and saves only
   on success; connect/disconnect replace the cached probe and clear the list cache.
9. **Unverified envelopes** (research §1/§5): the REST fixtures' values are live but their
   envelopes were not re-captured; `json.rs` stays tolerant. Re-capture with one authenticated
   `curl -u email:token` per call before tightening anything.
10. **Scoped API tokens** (gateway `api.atlassian.com/ex/jira/{cloudId}`) are not supported in
    v1: such a token gets `401` on the site URL and reads as *refused*. Open question for a
    follow-up (store the `cloudId`, retry through the gateway on `401`).
11. **Settings › Jira card** (frontend): *Disconnect* (forget the token) and *Turn off*
    (`enabled: false`, FR-11b) are separate controls; the API-token page URL is shown as text
    (no external-link helper exists in the app).

