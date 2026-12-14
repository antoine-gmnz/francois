---
id: jira-multi-account
feature_id: jira-multi-account
title: Several Jira accounts at once — projects mapped per account, one JQL per mapped project
status: frozen
migrations: true
branch: feat/jira-multi-account
created: 2026-12-13
depends_on: [jira-tickets, jira-cohorte-bridge, cohorte-native-v4, projects, durable-sessions, sessions-sidebar]
reviewed_base:
reviewed_digest:
design_files:
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=338-32331 (light L66 343-33728) — 66 · Settings / Jira, updated by FRAN-94"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=338-32123 (light L63 343-33101) — 63 · Pick up a ticket, updated by FRAN-94"
  - "https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV/?node-id=349-34913 (light L70 349-35867) — 70 · Settings / Jira — with cohorte, updated by FRAN-94"
---

# Several Jira accounts at once

> **Status: frozen (2026-12-13)**, from Jira FRAN-93 (MJ-0) for epic FRAN-92. Every FR names the one
> MJ-n ticket that builds it (§11). It amends `jira-tickets` and `jira-cohorte-bridge` (§12); where
> this spec and one of those two disagree, **this one wins**. §7.1 says how it joins
> `jira-epic-cohorte` (FRAN-103), written in parallel.
>
> Below, *JT FR-n* is `jira-tickets` FR-n, *JB FR-n* is `jira-cohorte-bridge` FR-n and *JE FR-n* is
> `jira-epic-cohorte` FR-n.

## 1. Summary

Francois knows one Jira connection and one JQL query. This feature lets the user connect **several Jira
accounts at the same time**, on different sites or on the same one. Jira projects of different accounts
map to Francois projects, and each mapped project has **its own query**. A ticket's identity becomes its
**site + Jira id**. Each read and each write goes through the account its project is mapped with, never
through another one. With one account, nothing the user sees changes.

## 2. Goals & non-goals

- **Goals**
  - A registry of connections, each with its own token file, client, probe, gates and list cache.
  - Ticket identity = site + Jira id, in sessions, work records, events and the roster.
  - Mappings per connection, each with an optional JQL; criteria source, statuses and the cohorte stage
    table per connection.
  - A ticket list in groups, where one failing account never hides the others.
  - One resolver: ticket → mapping → connection. No fallback to another account, ever.
  - A migration that loses nothing, can be interrupted, and stays safe after a return to the old version.
- **Non-goals**
  - OAuth 3LO, scoped tokens, an OS keychain, Jira Server / Data Center.
  - Several saved queries for one Jira project, saved views, a JQL browser.
  - Copying, moving or syncing tickets between two Jiras.
  - A Jira connection tied to a Claude account or to a session profile.
  - Telling two accounts apart by colour: an account is told by its **name** (colour is state only).

## 3. User stories / flows

1. **Upgrade.** You had one site connected and three mapped projects. After the update everything is there:
   the connection, the mappings, the query, the ticked criteria, the sessions on their tickets.
2. **Add an account.** Settings › Jira › **Add a Jira account**: site, email, token, **Connect**. The second
   account appears under the first, whose state did not move.
3. **Map.** **Map a Jira project** asks for the account, then one of *its* projects, then the Francois project.
   You open the row's query and write one; the row shows how many tickets it returns.
4. **Pick up.** *New task › From a ticket* shows one section per mapped project, with the account's name. One
   account's token expired: its section says so with **Reconnect**, and the others work.
5. **Hand back.** The dialog says *Posted as Antoine G. · client-b*. The comment and the transition go to
   client-b only, with the status picked for client-b.
6. **Disconnect.** client-b's token is forgotten. Its mappings, queries and options stay, greyed. Connecting
   it again brings everything back.
7. **Remove.** *Remove client-b? 2 mappings are deleted. Sessions stay.* Its sessions keep their ticket, ticked
   criteria and links, and write nothing to Jira.

Every flow works from the keyboard as the pages do today. In the ticket list `↑/↓` run through the sections
as one list, and `/`, `⏎`, `⌘⏎` are unchanged (JT §3).

## 4. Functional requirements

### 4.1 Connections — MJ-2 (FRAN-95)

- **FR-1 Registry.** A connection is `{ id, label, site, email, tokenSavedAt? }`. `id` is a uuid-v4 minted by
  the core and never reused. The registry is `<app config dir>/jira/connections.json`,
  `{ "version": 1, "connections": [ … ] }`, in the order they were added, written atomically, at most **10**
  entries (an eleventh → `INVALID_INPUT { field: 'connections' }`). A missing file is an empty registry. A
  file that exists and cannot be read as a registry makes every Jira command return `INTERNAL`; it is
  **never** overwritten, migrated over, or used to sweep anything.
- **FR-2 One token file per connection.** `<app config dir>/jira/<id>.token`, written with
  `fs_util::write_user_only_file`. Adding, replacing or forgetting one connection's token touches no other
  file. As today, an entry whose token file is missing or empty has no `tokenSavedAt`, whatever the registry
  says.
- **FR-3 Connect.** `jira_connect { connectionId?, label?, site, email, token }` validates and probes as JT
  FR-3b does, with the candidate credentials, before saving anything. Then:
  - without `connectionId`: if a connection has the same **(site, email)** (site normalised, email compared
    without case), its token is replaced; otherwise a connection is added. There is never a duplicate;
  - with `connectionId` (*Replace token*, *Reconnect*): `site` and `email` must be that connection's, else
    `INVALID_INPUT { field: 'site' | 'email' }`. **A connection never changes site or email**: its mappings
    and tickets belong to that site. Another site or email is another connection;
  - `connectionId` unknown → `JIRA_CONNECTION_NOT_FOUND`.

  For a new connection the registry entry is written first, then the token, so a crash can leave an entry
  without a token but never a token no entry names. If the token cannot be written, the entry is taken back
  and the answer is `INTERNAL`.
- **FR-4 Label.** 1 to 60 characters, one line, unique ignoring case. Default: the site without
  `.atlassian.net` (`acme`); if taken, `acme · <email>` cut to 60; then `-2`, `-3`… `jira_renameConnection`
  changes it, and nothing else. The label is only shown: nothing is keyed or matched by it.
- **FR-5 One runtime per connection.** Each connection owns its credential slot, its `RestClient`, its probe
  cache and its gates. A `RestClient` reads one slot and builds its URL from that slot's site, so a request
  signed for A cannot reach B's host. JT FR-5's *one request per verb kind at a time* now holds **per
  connection** (the list has its own rule, FR-32).
- **FR-6 State.** `jira_status` returns every connection, in registry order, **at once**: a connection not
  probed yet is `checking`, its probe starts in its own thread, and the result comes as a `connection` event.
  `JiraConnection` is JT FR-4's plus `id` and `label`. `jira_test { connectionId }` re-probes one. An auth
  failure (`401`) re-probes and signs out **the connection it came from**, no other. A settings save re-probes
  only when `enabled` goes from false to true (it used to at each save: a save no longer touches credentials).
  The frontend keeps the reading with the highest `checkedAt` (0 while `checking`), so an answer that comes
  late never replaces an event.
- **FR-7 Disconnect.** `jira_disconnect { connectionId }` deletes the token file (and an old `<site>.token` FR-10 could not delete, so that it
  never comes back), empties the slot and clears that connection's caches. The entry, its label, its mappings, their queries and its options **stay**. The
  state is `signed-out` without `tokenSavedAt`. A request already sent finishes; none starts.
- **FR-8 Remove.** `jira_removeConnection { connectionId }` forgets the connection. In this order, stopping
  with `INTERNAL` at the first failure: its mappings and options (from MJ-4, FR-22) and stage table (from MJ-9,
  FR-52), the token file, the registry entry,
  then `connection.json` if it names the same (site, email) (FR-10), with a leftover `<site>.token`. Then the slot is emptied, the caches
  dropped, and `connection.removed` emitted. An interrupted Remove leaves a connection without mappings, which
  can be removed again. No session, no `TicketWork`, no mirror memory and nothing in Jira is touched. Adding
  the same account again gives a **new id**: the mappings are to be made again, and the old sessions then find
  their tickets back, because their identity is the site (FR-13).
- **FR-9 Errors name the account.** Every error that comes from one connection carries
  `detail.connectionId`, and its message names the label (*acme: Jira refused the saved token — it may have
  expired*). JT FR-3b's secrecy rule is unchanged: no token in an answer, an event, an error or a log line.
  No label or email is logged either.
- **FR-10 Import of `connection.json`.** At startup, before the session records load. Its trigger is a fact on
  disk, not a *done* flag, so it can be run again at any point:
  1. nothing to do if `connection.json` is missing or unusable, or if the registry exists and the old
     `<site>.token` does not;
  2. find the registry entry with the file's (site, email), or add one with FR-4's default label, **first** in
     the list, and write the registry;
  3. if `<site>.token` is there: write its content to `<id>.token`, read it back and compare, set `tokenSavedAt`
     to the file's own, and only then delete `<site>.token`. When the entry already has a token saved later than
     that, the old file is stale: it is deleted and nothing is copied.

  `connection.json` is **kept** as it is. It says which site the old single-account data belongs to (FR-18,
  FR-28, FR-50), and gives an older version its prefilled form. This build never writes it and only FR-8
  deletes it. A version that is gone back to and reconnected writes a new `<site>.token`: the next start of this
  build imports it by the same three steps.

  *The **old connection*** below means the registry entry whose (site, email) is `connection.json`'s; there may
  be none.
- **FR-11 The current Settings page keeps working** until MJ-6, since every merge ships a release. It shows the
  **first** connection. Connecting another site or email there must behave as it does today (it replaces):
  the page calls `jira_connect` without an id, then `jira_removeConnection` on the first. From MJ-4 on, it first
  saves the mappings and options again under the new connection's id, as today they survive a change of
  account. No screen offers a second account before MJ-6. Until MJ-4, every other path uses the first connection.

### 4.2 Ticket identity — MJ-3 (FRAN-96)

- **FR-12 Site, one canonical form.** A site is always the output of `credentials::normalize_site`: a lowercase
  host, no scheme, no slash (`acme.atlassian.net`). It is the only form that is stored, compared or sent.
- **FR-13 Identity.** A ticket is **site + Jira's issue id**. The connection is not part of it: the identity
  survives Remove then reconnect, and two accounts of one site see one ticket, with one `TicketWork`. Two forms,
  nowhere else redefined:
  - on the wire, `TicketIdentity { site?, ticketId }`;
  - as a map key, `ticketUid`: `"<site>/<id>"`, or the bare `"<id>"` when the site is unknown. A site holds no
    `/` and an id is digits, so the two never collide. Core: `jira::ticket_uid`. Frontend: `ticketUid` in
    `src/lib/ticket-uid.ts`, tested on the same vectors.
- **FR-14 `TicketRef.site`.** Optional, and absent only on a ref from before this feature whose `url` cannot be
  read. On every new ref the core fills it from **the connection that read the ticket**, never from the URL.
  A ref without a site makes no Jira request and no write (`notMapped`); its session, checks and links work.
- **FR-15 Every ticket-keyed verb takes the identity.** `jira_get`, `jira_work`, `jira_ticketSessions`,
  `jira_setCriterion`, `jira_handBack`, and the events that carry a `ticketId` (§5). `jira_start` and
  `jira_cohorteHost` refuse a ref without `site` (`INVALID_INPUT { field: 'ticket.site' }`). `jira_handBack`
  still accepts only the session's own ticket, compared on site + id. Until MJ-4, a site that is not the first
  connection's is *not mapped*.
- **FR-16 Work records.** `TicketWork` gains `site`, and `jira-work.json` is keyed by `ticketUid`. Two tickets
  with the same id or the same key on two sites share nothing: not a criterion, a session, or a write result.
- **FR-17 Sessions.** On load, a `ticket` without `site` takes the host of its `url`, when it is `https` and
  `normalize_site` accepts it. Otherwise `site` stays absent: the ticket is **never dropped** for it. It is written with
  the next save of the record. The function is `TicketRef::fill_site`, pure, and is the one any other holder
  of old refs uses (§7.1).
- **FR-18 Migration of `jira-work.json`.** After the sessions are loaded, a pure function over the map, given
  `session id → (site, ticket id, key)`. A key with a `/` is already migrated. For a bare `"<id>"`:
  1. its site is the one its listed sessions' tickets with that id have. If they disagree (the old version mixed
     two sites under one id), it is the site of the session whose key is the record's, the oldest first; that
     record keeps only its own site's sessions, and `jira_work` makes the other record again;
  2. no listed session says: the old connection's site (FR-10);
  3. neither: the entry **stays as it is**, under its bare key, and is tried again at the next start.

  If the target key exists already (an older version ran in between), the two are merged: a criterion ticked in
  either stays ticked (same text), session ids are joined, and for each write kind the latest result wins. FRAN-96
  asked for the old connection's site only. The sessions come first because a user who changed site in the past
  has records of both, and the session knows.
- **FR-19 Frontend.** The store's `work`, `mirror` and `cp4`, *already worked* in the picker (JT FR-23), the
  second-session branch (JT FR-21), the roster's ticket groups (JT FR-25), the Ticket tab's linked sessions, the
  CP4 notice and the parked requests (`requestTicketTask`, `requestHandBack`) all match on `ticketUid`. Nothing
  in `src/` compares `ticket.id` or `ticket.key` alone any more.

### 4.3 Mappings and options — MJ-4 (FRAN-97)

- **FR-20 Mapping.** `{ connectionId, jiraProjectKey, projectId, baseBranch?, jql? }`. The rules of JT FR-8 hold,
  with these in addition, checked in the core on every save, where a refusal names the row
  (`detail.connectionId`, `detail.jiraProjectKey`) and saves nothing:
  - an unknown `connectionId` → `JIRA_CONNECTION_NOT_FOUND`;
  - **one Jira project (site + key) maps to one Francois project**, even when two accounts of the site see it:
    a second mapping of it → `INVALID_INPUT { field: 'mappings', why: 'alreadyMapped' }`. To use the other
    account, change the mapping's `connectionId`;
  - a Francois project may take several Jira projects, from several accounts;
  - **the same key on two sites**: allowed for two different Francois projects, refused for one
    (`why: 'sameKeyTwoSites'`). Inside one repository `WEB-12` would name two tickets, two branches and two
    cohorte tickets.

  `connectionId` is absent only on a mapping from before this feature that FR-28 could not attach. Such a row is
  shown with *Choose an account*, is never queried, never resolved, and a save may keep it as it is.
- **FR-21 Query.** A mapping's `jql` is trimmed, and blank means absent. Absent ⇒ the default query,
  `JiraSettings.jql`. `currentUser()` is the account of the mapping's connection. The core checks each query
  locally (length, quotes, parentheses, JT FR-16) and answers `JIRA_JQL_INVALID { message, connectionId?,
  jiraProjectKey? }`, without the last two when it is the default query. Jira's own verdict comes from the dry run
  the page makes before it saves (FR-37). The core does not call Jira on a save: options must be savable while
  an account is disconnected.
- **FR-22 Options per connection.** `JiraConnectionOptions { connectionId, criteriaSource, startStatus,
  handBackStatus }`. A connection without a row has the defaults (JT §5). Global, as today: the default query, both
  templates, the four write switches, `enabled`. `jira_removeConnection` deletes the connection's mappings and
  options; disconnecting keeps them. On load, a row naming a connection the registry does not have is dropped,
  only when the registry was read (FR-1).
- **FR-23 Projects and statuses.** `jira_projects` and `jira_projectStatuses` take a `connectionId`, and read with
  that connection. The second covers the keys mapped to it. JT FR-11's preselection runs per connection, over that
  connection's own statuses.
- **FR-24 Resolver.** One pure core function, `resolve(settings, connections, site, project_key)` → the mapping
  and its connection: the mapping with that key whose connection has that site, or nothing. FR-20 makes it unique.
  Nothing is found when the mapping or the connection is gone, when the site is absent, or when the mapping has no
  connection. **There is no second try**: no other account of the same site, no first connection. A frontend
  mirror (`src/lib/jira-resolve.ts`) names the account a surface will use; it decides nothing.
- **FR-25 Guard for paths not converted yet.** MJ-5, MJ-8 and MJ-9 convert their paths after MJ-4, in any order.
  Until then each such path gets the settings **of the first connection only** (its mappings, options and
  client), through one helper. Each of the three removes its own calls to it. So no merge order can send a ticket of B to A.
- **FR-26 Turn off** stays global (JT FR-11b): no Jira request for any connection, no probe included. All is kept.
- **FR-27 `jira.json` on disk.** The new data sits under new keys, `associations` (the mappings) and `connections`
  (FR-22's rows). The old keys are **still written, as a projection of the old connection alone** (FR-10):
  `mappings` (its mappings, without `connectionId` and `jql`), `criteriaSource`, `writes.startStatus`,
  `writes.handBackStatus`; and, from MJ-9, `cohorte.stages` and `cohorte.tableSaved`. With no old connection,
  `mappings` is `[]`. This build never reads them when `associations` is there. Reason: an older version runs its
  cohorte mirror **without a click**. If it found the mappings of two sites, it would write to its one site
  tickets that belong to the other. The `cohorte` key is kept by every save, as today.
- **FR-28 Migration of `jira.json`.** At startup, after FR-10. Trigger: `associations` is absent, which is also
  what an older version leaves behind, since its save drops the keys it does not know. Each old mapping goes to
  the old connection; if there is none, to the only connection of the registry, as the app does today; otherwise
  it has no `connectionId` (FR-20). It gets no `jql` of its own. `criteriaSource` and the two statuses are copied
  to that connection's row. The default query, templates and switches do not move. The file is written at once, in
  one atomic write, so a later Remove cannot change what the old rows are attached to. Interrupted before the
  write, it simply runs again. If the registry is empty it waits, and the rows are read as unattached. A row left
  without `connectionId` is tried again, by the same rule, at each start and when the registry gets its first
  connection.

### 4.4 List — MJ-5 (FRAN-98)

- **FR-29 One query per mapping.** `(<its query>) AND project = "<KEY>" <its ORDER BY, else ORDER BY updated
  DESC>`, ≤ 50 rows, with the client of its connection. Rows of another project are dropped, as today.
- **FR-30 Groups.** `jira_list` answers with one `JiraTicketGroup` per mapping in scope, in the order of the
  settings: its tickets in Jira's order, `total`, `truncated`, or an `error` with no tickets. `projectId` limits
  the scope to one Francois project's mappings, and no request is made for the others. `connectionId` limits it
  to one connection, and with `jiraProjectKey` to one mapping. A mapping without a connection (FR-20) is never in scope. No mapping in scope ⇒ `JIRA_NO_MAPPING`. Jira
  turned off ⇒ `JIRA_NOT_CONNECTED { disabled: true }`. Everything else is **in its group**.
- **FR-31 Isolation.** A connection without a usable token gives its groups `JIRA_NOT_CONNECTED` with no request.
  When a query fails with `401`, `429` or no answer, the groups of the **same connection** still waiting get the
  same error with no request, so an account that is down costs one timeout (15 s), not one per project. A JQL
  error stays in its own group.
- **FR-32 Bounds.** At most two list queries at a time per connection, and no cap across connections, so a slow
  site never holds another's place. Per mapping, a newer request replaces one still waiting (JT FR-5). The order
  of the groups never depends on which query ended first.
- **FR-33 Cache.** 30 s, memory only, one entry per mapping, keyed by connection, project, Francois project and
  exact query. `refresh: true` drops the entries in scope. Connect, Disconnect and Remove drop the connection's; a
  settings save drops them all. An error is never cached.
- **FR-34 Dry run.** With `jql`, the answer is counts only (`countOnly` is implied), nothing is cached and `projectId` is
  ignored. With `connectionId` +
  `jiraProjectKey`: that one project, which need not be mapped yet. With `jql` alone (the default query): every
  mapping that has no query of its own. `countOnly` alone gives the groups of the scope without their tickets.
- **FR-35 Until MJ-7**, the current picker shows the groups' tickets one after the other, and an error only when
  every group failed.

### 4.5 Settings › Jira — MJ-6 (FRAN-99)

- **FR-36 Accounts.** One card per connection: label, *Connected as …*, site, email, state, *checked … ago*, and
  **Test · Replace token · Rename · Disconnect · Remove…**. **Add a Jira account** opens the form (site, email,
  token, optional name). Every field follows JT FR-6b, and the token field is cleared after each submit, refused
  or not. **Remove…** asks first, in place: *Remove <label>? N mappings are deleted. Sessions stay.* A
  disconnected account shows **Reconnect**, with site and email read-only. A card in error says its own error and
  changes nothing on the others.
- **FR-37 Mappings.** *Map a Jira project* asks for the account (skipped when there is one), then a project of that
  account that is not mapped on its **site**, then the Francois project. Each row shows its account when there are
  several, and opens on its query: the field, the live count (dry run), Jira's message under it, **Use default
  query**. Leaving the field runs the dry run, then saves. `JIRA_JQL_INVALID` saves nothing and marks **that
  row**. Any other failure saves and says *Saved, not checked: <label> could not be reached*. The default
  query runs on several accounts, and one may refuse what another accepts (`sprint` on a site without Jira
  Software): it is saved, and each row whose project refuses it is marked, *acme refuses the default query. Give
  this project its own*. Only when **every** one of them refuses it is nothing saved, as today with one account. The row's account
  menu offers the other connections **of the same site** only.
- **FR-38 Options.** The criteria source and the two statuses sit under their account. Templates, the default query
  and the write switches stay once on the page.
- **FR-39 One account** ⇒ the page reads as it does today, plus *Add a Jira account* and *Remove*: no account
  column, menu or heading. The nav count stays the number of mappings.
- **FR-40 The second account appears last.** *Add a Jira account* is offered only once MJ-5, MJ-7, MJ-8 and MJ-9
  are on `main`. MJ-6 may merge earlier, with it hidden by one constant. Whichever of the five merges with the
  other four already on `main` turns the constant on, and checks that FR-25's helper has no caller left and
  deletes it: each of them carries that acceptance line (§9).

### 4.6 New task — MJ-7 (FRAN-100)

- **FR-41 Sections.** One per group: `<KEY> · <Jira project name if known>`, and the account's label when there are
  several accounts. The modal calls `jira_list` **once per connection in scope, in parallel**, and shows each
  answer as it comes: a slow account never delays the others. The order is the settings' order, never the order of
  arrival. With a single group there is no section heading. The filter, the cursor and the selection run across
  sections, on `ticketUid`: two tickets `WEB-12` of two sites are two rows.
- **FR-42 A section's error** shows in the section with **Retry** (that mapping alone, `refresh`), or **Reconnect**
  (Settings › Jira) when the token is missing or refused, or **Edit in Settings** for a JQL error. An empty section
  says *No tickets match this query*.
- **FR-43 Segment state** (JT FR-22), over the connections that have a mapping in scope: `ready` if one is connected;
  else `probing` if one is `checking`; else `error`; else `signed-out`. With one account this is today's rule.
- **FR-44 Detail.** Brief, branch, statuses and the start line come from the selected ticket's own connection. With
  several accounts the pane names it. The query shown under the list is the selected row's.
- **FR-45 Roster count** (JT §10.4): the sum of the sections that arrived, per project scope. Sections in error add
  nothing.

### 4.7 Session, Ticket tab, Hand back — MJ-8 (FRAN-101)

- **FR-46 Reads and writes go through the resolver.** `jira_get`, `jira_start` and each line of `jira_handBack`
  resolve (site, project of the key) with FR-24, then use that connection's client, criteria source and statuses.
  Nothing resolved ⇒ `jira_get` answers `JIRA_PROJECT_NOT_MAPPED`, and a write is `skipped / notMapped` **with no
  request**. `jira_start` validates before it creates the session, so it refuses (JT FR-18). Each hand-back line
  resolves again, so a connection removed between two lines stops the next one.
- **FR-47 Moved ticket** (JT §7). `writes.rs` still reads the issue by id before it writes. If its live project is
  another one, that project is resolved **on the same site**, once. Found ⇒ that mapping's connection writes.
  Not found ⇒ `notMapped`.
- **FR-48 Name the account.** With several connections, the Ticket tab shows the label and the Hand back dialog
  *Posted as <user> · <label>*. A disconnected or refused account is named, with a link to Settings › Jira, and
  the dialog's Jira lines are disabled for that reason. No mapping: *No Jira account covers <KEY prefix> on <site>*.
  In every case the ticked criteria, linked sessions, branch and PR stay, and the PR line works.

### 4.8 cohorte bridge — MJ-9 (FRAN-102)

- **FR-49 The root says the site.** A cohorte root is tested only against the mappings whose Francois project
  resolves to **that root** (JB FR-3, FR-4). The mapping then gives the site, so the link is
  `{ site, key, root, cohorteId }`. Two roots may each have a `WEB-12`, of two sites. Two Francois projects can
  share one cohorte root (a project on a subfolder of the other), which FR-20 cannot see. So the core checks again
  here: **if one key comes from two sites in one root, that key is ambiguous**. Then:
  - it links nothing: no mirror, no CP4 watch, no *Through cohorte*;
  - if a cohorte ticket of the root carries a key of that project, Francois's own writes for it are
    `skipped / ambiguous`, since nobody can say which ticket cohorte drives;
  - `jira_cohorteDraft` and `jira_cohorteHost` answer `JIRA_COHORTE_AMBIGUOUS { jiraProjectKey, sites }`;
  - Settings says it on both rows.

  The frontend's link (`cohorte-jira-link.ts`, `linkage.ts`) applies the same rule, and links a session only
  when its ticket's site is the mapping's.
- **FR-50 Mirror memory.** `jira-bridge.json` is keyed `"<site>/<KEY>"`. On load, a bare key takes the old
  connection's site (FR-10), and replaces an entry already there, because an older version wrote it last. With no
  old connection it is kept and ignored. The memo itself is unchanged, so **a status already mirrored is not
  written again**. An ignored or lost entry is a first sight, which never writes (JB FR-16).
- **FR-51 Mirror and CP4 per connection.** Each linked ticket is read and written with its mapping's connection and
  that connection's stage table. When a connection does not answer or refuses the token, the rest of its tickets
  are skipped for that pass, and it is next tried after 60 s; its changes stay queued, the others' go through. CP4
  does the same, with its own backoff per connection. An account that is down thus delays the others by one timeout
  a minute at most. The CP4 watch, `mirror` and `cp4.proposal` carry the site.
- **FR-52 Stage table per connection.** `JiraCohorteSettings.tables` holds one table per connection, with its own
  `tableSaved` (JB FR-12, FR-21: preselection over **that** connection's statuses, saved only by the user). A
  missing table mirrors nothing. The bridge switch and the three other switches stay global (JB FR-22, FR-23).
  `jira_saveCohorteSettings` refuses a table of an unknown connection, and two tables for one. Remove deletes the
  connection's table. Migration, at startup with FR-28's rule and timing: when `tables` is absent, the old `stages`
  and `tableSaved` become the table of the connection FR-28 would choose.
- **FR-53 Settings.** With one account the section is today's. With several, a table per connection that has a
  mapping in a cohorte project, under its label.

## 5. API contract

Domain `jira`, same event channel `francois://jira/event`. **The existing contract files are edited in place**
(decision 2026-08-04: one domain, never a second file for the same types). There is no
`contract/jira-multi-account.ts`. Each block below says which ticket makes the edit; a later ticket must not be
anticipated, because each merge ships.

### 5.1 `contract/ticket-ref.ts` — MJ-3

```ts
export type JiraIssueId = string; // Jira's numeric issue id, as a string — unique within ONE site
export type JiraKey = string;     // e.g. 'ORB-412', 'A_1-7' — unique within ONE site
/** A normalised Jira host: lowercase, no scheme, no slash. 'acme.atlassian.net' */
export type JiraSite = string;

export interface TicketRef {
  id: JiraIssueId;
  key: JiraKey;
  url: string;
  summary: string;
  type: string;
  site?: JiraSite; // absent only on a ref from before jira-multi-account whose url has no readable host
}

/** The identity on the wire: site + Jira id, never the connection (jira-multi-account FR-13). */
export interface TicketIdentity {
  site?: JiraSite; // as TicketRef.site
  ticketId: JiraIssueId;
}
```

`JiraSite` and `TicketIdentity` are re-exported by `common.ts` like `TicketRef`.

### 5.2 `contract/jira-tickets.ts`

```ts
// ---------- MJ-2 ----------
export type JiraConnectionId = string; // uuid-v4
export type JiraConnectionState = 'checking' | 'signed-out' | 'connected' | 'error';
export interface JiraConnection {
  id: JiraConnectionId;
  label: string;                                  // 1..60, unique ignoring case
  state: JiraConnectionState;
  transport: 'rest';
  site: JiraSite;                                 // always present now
  email: string;                                  // always present now
  tokenSavedAt?: number;                          // present ⇔ a token is saved
  user?: { accountId: string; displayName: string };
  checkedAt: number;                              // 0 while 'checking'
  error?: AppError;                               // detail.connectionId = id
}
export interface JiraConnectInput {
  connectionId?: JiraConnectionId;                // present = replace this connection's token
  label?: string;                                 // a new connection only; default FR-4
  site: string;
  email: string;
  token: string;                                  // write-only: never echoed, logged, or returned
}
export interface JiraConnectionInput { connectionId: JiraConnectionId }
export interface JiraRenameConnectionInput { connectionId: JiraConnectionId; label: string }

// ---------- MJ-4 ----------
export interface JiraProjectMapping {
  connectionId?: JiraConnectionId;                // absent = unattached, from before the upgrade (FR-20)
  jiraProjectKey: string;                         // ^[A-Z][A-Z0-9_]{0,49}$
  projectId: ProjectId;
  baseBranch?: string;
  jql?: string;                                   // absent = JiraSettings.jql
}
export interface JiraConnectionOptions {
  connectionId: JiraConnectionId;
  criteriaSource: CriteriaSource;
  startStatus: string | null;                     // null ⇒ the write is disabled
  handBackStatus: string | null;                  // idem
}
export interface JiraWriteSettings {              // startStatus / handBackStatus moved to JiraConnectionOptions
  startTransition: boolean;
  handBackTransition: boolean;
  handBackComment: boolean;
  worklog: boolean;
}
export interface JiraSettings {                   // criteriaSource moved to JiraConnectionOptions
  enabled: boolean;
  mappings: JiraProjectMapping[];
  jql: string;                                    // the default query
  branchTemplate: string;
  sessionNameTemplate: string;
  writes: JiraWriteSettings;
  connections: JiraConnectionOptions[];           // at most one per connection; none = defaults
}
// JiraStatusesData, JiraProjectRef, CriteriaSource: unchanged

// ---------- MJ-3 (site), MJ-4 (connectionId) ----------
export interface JiraTicketSummary {
  /* … every field of today … */
  site: JiraSite;                                 // MJ-3
  connectionId: JiraConnectionId;                 // MJ-4: the account that read it
}
export interface TicketWork {
  /* … every field of today … */
  site?: JiraSite;                                // MJ-3
}

// ---------- MJ-5 ----------
export interface JiraListInput {
  projectId?: ProjectId;                          // FR-30 scope; ignored with jql
  connectionId?: JiraConnectionId;                // narrows to one connection
  jiraProjectKey?: string;                        // needs connectionId: one mapping
  refresh?: boolean;
  jql?: string;                                   // dry run, FR-34
  countOnly?: boolean;
}
export interface JiraTicketGroup {
  connectionId: JiraConnectionId;
  site: JiraSite;
  jiraProjectKey: string;
  projectId?: ProjectId;                          // absent only in a dry run of a project not mapped yet
  tickets: JiraTicketSummary[];                   // ≤ 50, in the query's order; [] with error or countOnly
  total: number;
  truncated: boolean;
  error?: AppError;                               // this query failed; the other groups are whole
}
export interface JiraListData { groups: JiraTicketGroup[] }

// ---------- MJ-3: inputs ----------
export interface JiraKeyInput { site: JiraSite; key: JiraKey }
export type JiraTicketInput = TicketIdentity;
export interface SetCriterionInput extends TicketIdentity { index: number; checked: boolean }
export interface JiraHandBackInput extends TicketIdentity {
  sessionId: SessionId;
  transition?: true;
  comment?: { body: string };
  worklog?: { seconds: number };
}
// JiraStartInput: unchanged. Its ticket.site is required at run time (FR-15).

// ---------- MJ-9 ----------
// JiraWriteResult.reason gains 'ambiguous' (FR-49).

// ---------- events ----------
export type JiraEvent =
  | { type: 'connection'; connection: JiraConnection }                           // MJ-2: one connection, by id
  | { type: 'connection.removed'; connectionId: JiraConnectionId }               // MJ-2
  | { type: 'work.update'; work: TicketWork }
  | { type: 'report'; sessionId: SessionId; site?: JiraSite; ticketId: JiraIssueId; // MJ-3: site
      proposals: { index: number; met: boolean; evidence: string }[];
      handBackDraft?: string }
  | { type: 'report.failed'; sessionId: SessionId; site?: JiraSite; ticketId: JiraIssueId; // MJ-3: site
      reason: 'busy' | 'noBlock' | 'malformed' }
  | { type: 'mirror'; site?: JiraSite; ticketId: JiraIssueId; group: StageGroup; writes: JiraWriteResult[] } // MJ-3: site
  | { type: 'cp4.proposal'; proposal: Cp4Proposal | null; site?: JiraSite; ticketId: JiraIssueId; // MJ-3: site
      key?: JiraKey; otherMove?: Cp4OtherMove };

// JiraErrorCode gains, and contract/error-code.ts with it (MJ-2):
//   | 'JIRA_CONNECTION_NOT_FOUND'  // detail: { connectionId, jiraProjectKey? }
```

### 5.3 `contract/jira-cohorte-bridge.ts`

```ts
// ---------- MJ-3 ----------
// JiraCohorteLink, Cp4Proposal and Cp4State gain `site: JiraSite`.

// ---------- MJ-9 ----------
export interface JiraCohorteTable {
  connectionId: JiraConnectionId;
  stages: StageMapping[];         // exactly one per group
  tableSaved: boolean;            // the core only ever turns it on
}
export interface JiraCohorteSettings {
  enabled: boolean;               // the bridge switch, global
  tables: JiraCohorteTable[];     // at most one per connection; none = nothing mirrored
  todoCountsAsValidated: boolean;
  offerCohorteFirst: boolean;
  cp4FromJira: boolean;
}
export interface CohorteDraftInput { site: JiraSite; key: JiraKey; root: string; name?: string }
// CohorteHostInput: unchanged. Its ticket.site is required (FR-15).

// JiraCohorteErrorCode gains, and contract/error-code.ts with it:
//   | 'JIRA_COHORTE_AMBIGUOUS'   // detail: { jiraProjectKey, sites: JiraSite[] }
```

### 5.4 Commands

Parameters are flat, as today, except `jira_connect { input }` and the two saves `{ settings }`. Every command
can also answer `INTERNAL` when the registry cannot be read (FR-1).

| Channel | Tauri command | Payload → data | Errors | MJ |
|---|---|---|---|---|
| `francois:jira:status` | `jira_status` | `void` → `JiraConnection[]` | — | 2 |
| `francois:jira:test` | `jira_test` | `JiraConnectionInput` → `JiraConnection` | `JIRA_CONNECTION_NOT_FOUND` | 2 |
| `francois:jira:connect` | `jira_connect` | `JiraConnectInput` → `JiraConnection` | `INVALID_INPUT { field: 'site' \| 'email' \| 'token' \| 'label' \| 'connections' }`, `JIRA_CONNECTION_NOT_FOUND`, `JIRA_NOT_CONNECTED`, `JIRA_UNREACHABLE`, `INTERNAL`; nothing is saved on any error | 2 |
| `francois:jira:disconnect` | `jira_disconnect` | `JiraConnectionInput` → `JiraConnection` | `JIRA_CONNECTION_NOT_FOUND`, `INTERNAL` | 2 |
| `francois:jira:removeConnection` | `jira_remove_connection` | `JiraConnectionInput` → `void` | `JIRA_CONNECTION_NOT_FOUND`, `INTERNAL` | 2 |
| `francois:jira:renameConnection` | `jira_rename_connection` | `JiraRenameConnectionInput` → `JiraConnection` | `JIRA_CONNECTION_NOT_FOUND`, `INVALID_INPUT { field: 'label' }`, `INTERNAL` | 2 |
| `francois:jira:get` | `jira_get` | `JiraKeyInput` → `JiraTicketDetail` | as today; `JIRA_PROJECT_NOT_MAPPED { projectKey, site }` | 3, 8 |
| `francois:jira:ticketSessions` | `jira_ticket_sessions` | `JiraTicketInput` → `SessionMeta[]` | — | 3 |
| `francois:jira:work` | `jira_work` | `JiraTicketInput` → `TicketWork` | `JIRA_TICKET_NOT_FOUND` | 3 |
| `francois:jira:setCriterion` | `jira_set_criterion` | `SetCriterionInput` → `TicketWork` | as today | 3 |
| `francois:jira:handBack` | `jira_hand_back` | `JiraHandBackInput` → `JiraHandBackData` | as today | 3, 8 |
| `francois:jira:start` | `jira_start` | `JiraStartInput` → `JiraStartData` | as today, `INVALID_INPUT { field: 'ticket.site' }` | 3, 8 |
| `francois:jira:settings` | `jira_settings` | `void` → `JiraSettings` | `INTERNAL` | 4 |
| `francois:jira:saveSettings` | `jira_save_settings` | `JiraSettings` → `JiraSettings` | `INVALID_INPUT { field, why?, connectionId?, jiraProjectKey? }`, `JIRA_JQL_INVALID { message, connectionId?, jiraProjectKey? }`, `PROJECT_NOT_FOUND`, `JIRA_CONNECTION_NOT_FOUND` | 4 |
| `francois:jira:projects` | `jira_projects` | `JiraConnectionInput` → `JiraProjectRef[]` | `JIRA_CONNECTION_NOT_FOUND`, `JIRA_NOT_CONNECTED`, `JIRA_UNREACHABLE` | 4 |
| `francois:jira:projectStatuses` | `jira_project_statuses` | `JiraConnectionInput` → `JiraStatusesData` | the same, `JIRA_NO_MAPPING` | 4 |
| `francois:jira:list` | `jira_list` | `JiraListInput` → `JiraListData` | `JIRA_NO_MAPPING`, `JIRA_NOT_CONNECTED { disabled }`, `JIRA_CONNECTION_NOT_FOUND`, `INVALID_INPUT { field: 'connectionId' }`; the rest is in its group | 5 |
| `francois:jira:cohorteSettings` | `jira_cohorte_settings` | `void` → `JiraCohorteSettings` | `INTERNAL` | 9 |
| `francois:jira:saveCohorteSettings` | `jira_save_cohorte_settings` | `JiraCohorteSettings` → `JiraCohorteSettings` | `INVALID_INPUT { field: 'tables' }`, `JIRA_CONNECTION_NOT_FOUND`, `INTERNAL` | 9 |
| `francois:jira:cohorteDraft` | `jira_cohorte_draft` | `CohorteDraftInput` → `CohorteDraftData` | as today, `JIRA_COHORTE_AMBIGUOUS` | 9 |
| `francois:jira:cohorteHost` | `jira_cohorte_host` | `CohorteHostInput` → `SessionMeta` | as today, `JIRA_COHORTE_AMBIGUOUS`, `INVALID_INPUT { field: 'ticket.site' }` | 3, 9 |
| `francois:jira:cp4Proposals` | `jira_cp4_proposals` | `void` → `Cp4State[]` | — | 3 |

`jira_request_report` keeps its payload (a session id names its ticket). No command returns a token.

## 6. Data & state

| File | Where | Holds | Key |
|---|---|---|---|
| `jira/connections.json` | app config dir | the registry (FR-1) | connection id |
| `jira/<id>.token` | app config dir | one token, user-only | connection id |
| `jira/connection.json` | app config dir | the old connection; read only, kept (FR-10) | — |
| `jira.json` | app data dir | `associations`, `connections`, globals, `cohorte` (+ `tables`), and the old projection (FR-27) | connection id |
| `jira-work.json` | app data dir | `TicketWork` | `<site>/<id>` |
| `jira-bridge.json` | app data dir | mirror memory | `<site>/<KEY>` |
| session record | app data dir | `ticket.site` | — |

- **Startup order**: projects → FR-10 (registry) → FR-28 and FR-52 (`jira.json`) → sessions, FR-17 → FR-18
  (`jira-work.json`) → mirror and CP4 threads, FR-50 on first use. No step calls Jira. A step that fails leaves its
  file as it was, the app starts, and the step runs again next time.
- **Core, memory**: per connection, the slot, client, probe, gates and list cache; the CP4 watch by
  `<site>/<KEY>`.
- **Frontend**: `jiraStore.connections`, by id and in registry order, replaces `connection`; `work`, `mirror`, `cp4`
  by `ticketUid`. One event router, as today. *Several accounts* means more than one entry in `connections`.
- **Derived**: the account a surface names (FR-24's mirror), the segment state (FR-43), the roster count (FR-45).

## 7. Edge cases & errors

| Case | Behaviour |
|---|---|
| **Account disconnected** | `signed-out`. Mappings, queries and options stay. Its sections say *<label> is disconnected* + **Reconnect**; its tickets' writes are `failed / JIRA_NOT_CONNECTED` with the label. Its mirror changes stay queued. Other accounts: no effect. |
| **Token expired or revoked** | The first `401` signs out that connection only, `tokenSavedAt` kept, *Jira refused the saved token*. Same surfaces as above. **Replace token** resumes everything, the queued mirror changes included. |
| **Site unreachable, 429, 5xx** | `JIRA_UNREACHABLE` in that account's groups after one timeout (FR-31). A session can still start from a ticket already read; its start write is `failed` with Retry. The mirror retries after 60 s. Other accounts: complete. |
| **Same site, two accounts** | Two connections, two tokens. One ticket, one `TicketWork`, one roster group. A Jira project is mapped once, with one of the two; `currentUser()`, the author of the writes and the permissions are that one's. If it goes away the other does **not** take over: the user changes the row's account. |
| **Same key on two sites** | Two Francois projects: allowed; lists, checks, sessions, writes and mirror are separate. One Francois project: refused at save. |
| **… and the two projects share a cohorte root** | Ambiguous (FR-49): no link, no mirror, no CP4; Francois's writes are `skipped / ambiguous` if cohorte carries a key of that project. The same after a manual edit of `jira.json`. |
| **Connection removed with sessions running** | The sessions go on and keep their ticket, checks and links. A turn is not stopped. No request: writes `notMapped`, reads `JIRA_PROJECT_NOT_MAPPED`. A write already sent may still land. Their open Hand back dialog disables its Jira lines on `connection.removed`. |
| **Removed, then added again** | New id, mappings to be made again. The old sessions and their checks are found by site + id. |
| Connect with a known (site, email) | The token of that connection is replaced, no duplicate, its label kept. |
| Two windows; a save names a removed connection | `JIRA_CONNECTION_NOT_FOUND`, nothing saved; the page reads the settings again. |
| Ticket without a readable site | Local only: no request, writes `notMapped`, the tab says *The Jira site of this ticket is unknown*. |
| Ticket moved to a project mapped with the other account of the site | That mapping's account writes (FR-47). Not mapped: `notMapped`. |
| The Atlassian site was renamed | The old host stops answering: `JIRA_UNREACHABLE`. The new host is another connection; sessions started before stay on the old one (§13). |
| `connections.json` unreadable | Every Jira command is `INTERNAL`. Nothing is overwritten or swept. The rest of the app works. |
| Migration interrupted | The next start does it again: no step removes its source before its result is written (FR-10, FR-28, FR-18). |
| `<site>.token` missing at import | The connection is imported `signed-out`, with its site, email and mappings. |
| Mappings saved, never connected | Unattached rows. Adding the first connection attaches them, as connecting does today (FR-28). |
| Two dozen mappings on one account | Two queries at a time; sections fill in one answer per account. |

### 7.1 With the Jira epic through cohorte (FRAN-103)

`specs/jira-epic-cohorte.md` is frozen on `feat/FRAN-104-spec-jira-epic-cohorte`, not merged. Nothing here
changes one of its FRs. The preferred order is its own: EP-3 after MJ-3, EP-2 after MJ-5. The rules:

- **Refs saved before MJ-3.** If EP-3 is released first, MJ-3 also fills `site` in `marker.epic`, `config.epic` (its
  epic and its children) and `step.ticket.ref`, with the same `TicketRef::fill_site` (FR-17), on load. The host of
  `url` comes first, `EpicSnapshot.site` is used when the url cannot be read, and an unreadable ref is kept. If
  MJ-3 is first, EP-3 writes `site` from day one and nothing is migrated.
- **`TicketRef.site` and `EpicSnapshot.site` hold the same canonical string** (FR-12). EP-2 takes both from the
  connection that read the epic.
- **Epic queries run once per connection** that has a mapping in scope, over the keys mapped to it. `jira_epics`
  returns **one group per connection**: `JiraEpicGroup` gains `connectionId` next to `site`. Two accounts of one
  site thus give two groups, which never hold the same epic, since a Jira project is mapped once. FR-31's isolation
  applies, and `error` is then used.
- **The tickets of an epic** are read with the connection that listed the epic. `projectNotMapped` is decided by
  FR-24 on the epic's site. A child mapped with the other account of the site is takeable; its own reads and writes
  go through its own mapping.
- **`JiraEpicInput.site` / `JiraEpicStartInput.site`**: required in practice once two sites have mappings. Absent
  with several sites ⇒ `INVALID_INPUT { field: 'site' }`. The connection is then FR-24's for (site, project of the
  epic).
- **`conductedBy` and `JIRA_EPIC_CONDUCTED`** compare `ticketUid`, never the key.
- **The prefix link across two sites**, which its §7.1 leaves to FRAN-92, is settled by FR-49: the cohorte root
  says the site. An ambiguous key gets no link, so EP-4 must hold such a step `notFiled` with
  `JIRA_COHORTE_AMBIGUOUS`, and file nothing.
- `SpawnStep.ticket` stays a bare key: an epic is on one site. `TicketStep.accountId` there is the **Claude**
  account and has nothing to do with `connectionId`.
- The amendment notes of the two branches touch different lines of `jira-tickets.md` and
  `jira-cohorte-bridge.md`. Both hold together: FRAN-104 adds two fixed epic queries, this spec changes how the
  ticket query runs.

## 8. Design brief

Frames 66, 63 and 70 with their light twins, updated by FRAN-94 (MJ-1), are authoritative once it lands.

> full brief: specs/design/jira-multi-account.md (written by FRAN-94)

What the frames must cover, from this spec: the account cards and the Remove confirmation (FR-36), a mapping row
closed and open on its query with its count and its error (FR-37), an unattached row *Choose an account* (FR-20),
options per account (FR-38), the sections with a loading, an empty and an error state (FR-41, FR-42), *Posted as …*
(FR-48), one stage table per account (FR-53), the ambiguity line (FR-49). An account is told by its label, in
neutral text, never by a hue. With one account no label appears anywhere.

## 9. Acceptance criteria

- [ ] Adding B leaves A's token file and state as they were; two accounts of one site coexist; a known (site, email) replaces its token. (FR-1–FR-4) — MJ-2
- [ ] With a fake HTTP layer, no request signed for A reaches B's host; a `401` on A signs out A only. (FR-5, FR-6) — MJ-2
- [ ] The import gives the same result when stopped after each of its writes and run again; a missing token gives a disconnected account; a token rewritten by an older version is imported again. (FR-10) — MJ-2
- [ ] The token appears in no answer, event, error or log. (FR-9) — MJ-2
- [ ] Two tickets with the same id and key on two sites keep separate criteria, sessions and writes; two accounts of one site share one. (FR-13–FR-16) — MJ-3
- [ ] Today's session record and `jira-work.json` load with their ticket and ticked criteria; an unresolved entry is still in the file after a save. (FR-17, FR-18) — MJ-3
- [ ] The roster does not nest two tickets with the same id of two sites. (FR-19) — MJ-3
- [ ] Today's `jira.json` migrates without losing `cohorte`; the old keys on disk hold the old connection's mappings only; a file rewritten by an older version migrates again. (FR-27, FR-28) — MJ-4
- [ ] Site + key is unique; the same key on two sites is refused for one Francois project and accepted for two; an unknown connection is refused; each refusal names its row. (FR-20, FR-21) — MJ-4
- [ ] Remove deletes that connection's mappings and options and no other's; Disconnect deletes none. (FR-22) — MJ-4
- [ ] Two mappings of two accounts each go out with their query and client; a `401`, a `429` and a timeout stay in their own groups; a dead account costs one timeout. (FR-29–FR-32) — MJ-5
- [ ] With a project active, the others' mappings cause no call. (FR-30) — MJ-5
- [ ] The token field is empty after each submit; a wrong query marks its own row and saves nothing; with one account the page is today's. (FR-36–FR-39) — MJ-6
- [ ] Filter, cursor and selection cross the sections, with two `WEB-12`; a section in error leaves the others usable. (FR-41, FR-42) — MJ-7
- [ ] With two connections each write goes out with the client and the status of the ticket's own; a connection removed during a session gives `notMapped` and no request, and the session is intact. (FR-46, FR-47) — MJ-8
- [ ] Two roots linked to `WEB-12` on two sites each update their own ticket; an ambiguous key writes nothing, with the mirror and with Hand back. (FR-49) — MJ-9
- [ ] Migrating `jira-bridge.json` writes nothing in Jira; an unreachable site does not stop the other's mirror. (FR-50, FR-51) — MJ-9
- [ ] If the other four of MJ-5 to MJ-9 are on `main`, *Add a Jira account* is on and FR-25's helper is gone; if not, both are left as they are. (FR-25, FR-40) — MJ-5, MJ-6, MJ-7, MJ-8, MJ-9, each
- [ ] A default query one account refuses is saved and marks that account's rows; refused by all, it is not saved. (FR-37) — MJ-6
- [ ] Two real accounts at the same time: a ticket of each is picked up, worked and handed back; disconnecting one leaves the other working. — after MJ-6 to MJ-9 · runtime
- [ ] A profile of the version before, updated, has its connection, mappings, query, ticked criteria and sessions with nothing to redo. — after MJ-9 · runtime

## 10. Decisions (frozen 2026-12-13)

From the epic, confirmed against the code:

1. **A connection is `{ id, label, site, email }`**, uuid-v4, (site, email) unique, one token file per id. It never
   changes site or email (FR-3).
2. **A ticket is site + Jira id**, not the connection (FR-13).
3. **One Jira project (site + key) → one Francois project**; a Francois project takes several, from several accounts.
4. **A query per mapping, the global one as the default**; `currentUser()` is the mapping's account.
5. **Per connection**: criteria source, start and hand-back statuses, cohorte stage table. **Global**: default query,
   templates, write switches, bridge switches, *Turn off*.

Settled here:

6. **The same key on two sites** is allowed for two Francois projects and refused for one. Since two Francois
   projects can share a cohorte root, the core checks again per root, and an ambiguous key does nothing (FR-49).
7. **Disconnect** forgets the token and keeps the rest. **Remove** deletes the connection, its mappings, options and
   table; sessions, checks and the mirror memory stay.
8. **The old keys of `jira.json` stay, as a projection of the old connection** (FR-27). Otherwise an older version's
   mirror could write to the wrong Jira with nobody clicking.
9. **`connection.json` is kept after the import**, as the only record of which site the old data belongs to.
10. **In `jira-work.json` a session's own URL comes before the old connection's site** (FR-18): a refinement of
    FRAN-96's text, for users who changed site before.
11. **The list is fetched once per account** by the modal (FR-41), so that a slow site delays only its own sections.
    The core has no list event and no shared deadline.
12. **A save never calls Jira** (FR-21): the dry run does, before it. A disconnected account's query can be edited.
13. **No fallback between accounts**, even on one site: a comment would be signed by someone the user did not choose.
14. **The second account is offered last** (FR-40), and paths not converted see the first connection only (FR-25),
    because every merge on `main` is a release. MJ-6's button can thus wait for the other tickets.
15. **At most 10 connections** (FR-1), so that the threads and probes they own stay bounded.
16. **`connectionId` can be absent on an old mapping** (FR-20, FR-28), rather than attaching it by a guess.

## 11. Traceability — FR → ticket → test

| FR | Frame | Ticket | Test |
|---|---|---|---|
| FR-1, FR-2 | 66 | MJ-2 FRAN-95 | core `registry_round_trips_and_is_never_overwritten_when_unreadable`, `one_token_file_per_connection` |
| FR-3, FR-4 | 66 | MJ-2 FRAN-95 | core `adding_b_leaves_a_untouched`, `a_known_site_and_email_replaces_its_token`, `a_connection_never_changes_site`, `labels_are_unique` |
| FR-5, FR-6 | 66 | MJ-2 FRAN-95 | core (fake HTTP) `a_request_signed_for_a_never_reaches_b`, `a_401_signs_out_its_connection_only`; front `a_late_status_never_replaces_an_event` |
| FR-7, FR-8 | 66 | MJ-2 FRAN-95 | core `disconnect_keeps_the_entry`, `remove_resumes_when_interrupted` |
| FR-9 | — | MJ-2 FRAN-95 | core `no_token_in_answers_events_or_errors`, `errors_name_the_connection` |
| FR-10 | — | MJ-2 FRAN-95 | core `the_import_survives_a_stop_after_each_write`, `a_missing_old_token_imports_signed_out`, `a_token_written_by_an_older_version_is_imported_again` |
| FR-11 | 66 (today's) | MJ-2 FRAN-95 | front `connecting_another_site_replaces_the_first` |
| FR-12, FR-13 | — | MJ-3 FRAN-96 | core and front `ticket_uid` on shared vectors |
| FR-14, FR-15 | — | MJ-3 FRAN-96 | core `a_new_ref_takes_the_connections_site`, `a_ref_without_site_makes_no_request`, `hand_back_refuses_the_same_id_of_another_site` |
| FR-16 | 64 | MJ-3 FRAN-96 | core `two_sites_same_id_keep_separate_records` |
| FR-17 | — | MJ-3 FRAN-96 | core (`ticket_tests.rs`) `an_old_ticket_takes_its_urls_host`, `an_unreadable_url_keeps_the_ticket` |
| FR-18 | — | MJ-3 FRAN-96 | core `work_migration_prefers_the_sessions_site`, `an_unresolved_entry_is_kept`, `a_merge_keeps_every_tick` |
| FR-19 | 64 | MJ-3 FRAN-96 | front `ticket-placement`, `ticket-picker`, `jiraStore`: homonyms of two sites |
| FR-20 | 66 | MJ-4 FRAN-97 | core `site_and_key_are_unique`, `the_same_key_on_two_sites`, `an_unknown_connection_is_refused` |
| FR-21 | 66 | MJ-4 FRAN-97 | core `a_mapping_uses_its_query_else_the_default`, `an_invalid_query_names_its_row` |
| FR-22, FR-23 | 66 | MJ-4 FRAN-97 | core `removing_a_connection_keeps_the_others_mappings`, `projects_are_read_with_their_connection` |
| FR-24 | — | MJ-4 FRAN-97 | core `resolve_never_falls_back`; front, the same vectors |
| FR-25, FR-26 | — | MJ-4 FRAN-97 | core `unconverted_paths_see_the_first_connection`, `off_makes_no_request` |
| FR-27, FR-28 | — | MJ-4 FRAN-97 | core `old_keys_project_the_old_connection_only`, `migrates_todays_file_and_keeps_cohorte`, `migrates_again_after_an_older_save` |
| FR-29, FR-30 | 63 | MJ-5 FRAN-98 | core `each_mapping_goes_out_with_its_query_and_client`, `a_project_scope_calls_nothing_else`, `order_by_is_kept_per_group` |
| FR-31, FR-32 | 63 | MJ-5 FRAN-98 | core `an_error_stays_in_its_group`, `a_dead_account_costs_one_timeout`, `two_at_a_time_per_connection` |
| FR-33, FR-34 | 66 | MJ-5 FRAN-98 | core `cache_is_per_mapping`, `a_dry_run_is_never_cached` |
| FR-35 | 63 (today's) | MJ-5 FRAN-98 | front `groups_flatten_for_the_current_picker` |
| FR-36–FR-39 | 66 | MJ-6 FRAN-99 | front `jira-settings`, `jiraStore`: add, replace, remove, token field cleared, offered projects, row error, one account |
| FR-40 | 66 | MJ-6 FRAN-99 | front `add_account_is_hidden_until_ready` |
| FR-41–FR-45 | 63 | MJ-7 FRAN-100 | front `ticket-picker`: sections, order, filter and keys across them, errors, segment state, count |
| FR-46, FR-47 | 64, 65 | MJ-8 FRAN-101 | core `each_write_uses_its_tickets_connection`, `the_hand_back_status_is_the_connections`, `a_connection_removed_mid_session_writes_nothing`, `a_moved_ticket_resolves_once` |
| FR-48 | 64, 65 | MJ-8 FRAN-101 | front `hand-back`, `ticket-tab`: account label, error states |
| FR-49 | 67, 68 | MJ-9 FRAN-102 | core `two_roots_two_sites_one_key`, `an_ambiguous_key_links_and_writes_nothing`; front, the same vectors |
| FR-50, FR-51 | 68, 69 | MJ-9 FRAN-102 | core `memory_migration_writes_nothing`, `an_unreachable_site_does_not_stop_the_other`, `cp4_is_kept_per_site` |
| FR-52, FR-53 | 70 | MJ-9 FRAN-102 | core `tables_are_per_connection_and_migrate`; front `the_table_shown_and_saved_is_the_accounts` |

Order: MJ-2 → MJ-3 → MJ-4 → (MJ-5 ∥ MJ-6 ∥ MJ-8 ∥ MJ-9), and MJ-7 after MJ-5, as in the epic. The button
*Add a Jira account* goes on with the last of MJ-5 to MJ-9, whichever it is (FR-40).

Some tickets also owe a part named in another ticket's section:

| Ticket | Also owes |
|---|---|
| MJ-3 | the `site` fields of `jira-cohorte-bridge.ts` (§5.3); the epic refs of §7.1, if EP-3 is on `main` |
| MJ-4 | in `jira_removeConnection`, the mappings and options (FR-8); on today's page, saving them again under the new connection (FR-11) |
| MJ-5, MJ-8, MJ-9 | removing their own calls to FR-25's helper |
| MJ-9 | in `jira_removeConnection`, the stage table (FR-8); the `cohorte` part of the old keys (FR-27) |

## 12. Amended specs

Both carry a note under their status block; their text is otherwise unchanged.

| Spec | FR | Now |
|---|---|---|
| `jira-tickets` | FR-3b, FR-4, FR-5 | FR-1 to FR-10: registry, a token, a probe and gates per connection |
| | FR-7, FR-8 | FR-20, FR-22, FR-27, FR-28: mappings name a connection; new keys on disk |
| | FR-9 | FR-21: the query of a mapping, else the default |
| | FR-11, FR-12 | FR-22, FR-23: statuses and criteria source per connection; switches stay global |
| | FR-16 | FR-29 to FR-34: one query per mapping, answers in groups |
| | FR-17 | FR-15, FR-46: site + key, read with the ticket's connection |
| | FR-20 | FR-16, FR-18: a record per site + id |
| | as a consequence | FR-6, 6b (FR-36 to FR-39), FR-18, 19 (FR-14, 15, 46), FR-21 to FR-25 (FR-19, FR-41 to FR-45), FR-32 to FR-36 (FR-46 to FR-48), §2 *no second query* |
| `jira-cohorte-bridge` | FR-3, FR-4 | FR-49: tested against the mappings of the root, which says the site |
| | FR-16 | FR-50: memory per site + key |
| | FR-20 | FR-51: the watch runs per connection |
| | FR-22 | FR-52: the switch stays global, the table does not |
| | as a consequence | FR-1, 8, 9b, 10 (FR-49), FR-12 to FR-15, 21 (FR-51 to FR-53) |

## 13. Open points

None blocks a ticket.

1. **An Atlassian site that changes its name** leaves its sessions on the old host (§7). Moving a connection to a new
   site, with its tickets, would be a feature of its own.
2. **The token files stay readable by any process of the user** (JT *Remediation*, open). Several accounts make the
   keychain follow-up more useful, but do not change it.
3. **FRAN-94 draws in parallel**: a frame that contradicts an FR here is settled in MJ-6, MJ-7 or MJ-9 by amending
   this spec.
4. **FR-17 takes for granted that a ticket's URL and its connection have the same host.** That is what Jira Cloud
   returned in the captured fixtures. If a site answers under another host, its old sessions read as *notMapped*
   (never as another site's); new ones are right, since their site comes from the connection.
5. **`_decisions.md` holds a live line this spec changes**: *one query, ≤ 50 rows* (2026-12-10, scope). It is not
   touched here, because FRAN-104 appends at the same place. To append once that branch is merged: `- 2026-12-13 ·
   scope · One tracker query per mapped project, ≤ 50 rows each, still on open and never on disk — because each
   account and project has its own idea of "my tickets" · amends 2026-12-10 scope · jira-multi-account`.
6. **A Jira project key mapped to another site while cohorte has tickets of it in progress** links them to the new site's tickets
   of the same number (FR-49: the mapping gives the site). The first sight writes nothing; a later stage change would. Finish the
   cohorte tickets of a key before mapping that key elsewhere, until a link remembers its site.
7. **`jira-work.json` keeps the message of a failed write**, which names the account (FR-9), so possibly its email when two
   accounts share a site. Never a token. JT FR-39 does not list it.

## Rollback

`migrations: true`: files on disk change shape. There is no database, and nothing in Jira is touched by a revert.

- **Added**: `jira/connections.json`, `jira/<id>.token`; `associations`, `connections` and `cohorte.tables` in
  `jira.json`; `site` on `ticket` and in `jira-work.json`; site-prefixed keys in `jira-work.json` and
  `jira-bridge.json`. **Removed**: `jira/<site>.token`.
- **What an older version sees**: Jira **signed out**, the form prefilled with the old connection, its mappings,
  default query, statuses and criteria source. It asks for the token again, and until then makes no request. It shows
  nothing of the other accounts. Sessions keep their ticket. Ticked criteria read as not ticked (other keys in the
  file); the mirror starts from a first sight, which writes nothing. On an install that began with this version the
  older one finds no mapping.
- **Before going back with several accounts**: finish or remove the sessions on tickets of the other sites, or do not
  use **Hand back** on them. An older version knows no site. If the same project key is mapped on its own site, its
  Hand back, when clicked, could reach a ticket with the same number there.
- **Coming back to this version**: a token typed in the older one is imported (FR-10). Ticks made in either version are
  merged (FR-18). The other accounts are still there. If the older version **saved** its Jira settings, the other
  accounts' mappings, all per-mapping queries and their options and tables are lost, because its save drops the keys it
  does not know; the old connection's are migrated again (FR-28).
- **Down step on a dev profile**: quit, delete `jira/connections.json` and the `<id>.token` files, remove
  `associations`, `connections` and `cohorte.tables` from `jira.json`.

## Remediation

**2026-12-14, integration (FRAN-92).** MJ-2 to MJ-9 are together, so the second account is on (FR-40). `SECOND_ACCOUNT_READY`,
FR-11's replace-the-first-account path, FR-25's helper and FR-35's flattening are gone, with their four tests of §11. Found in
the review of the whole, fixed with a test each:

- FR-51: a ticket Jira answers `500` for held back every later one of its account, in the mirror and in CP4. Only no answer, `401`
  and `429` rest an account; any other failure waits alone.
- FR-51, §7: a CP4 watch stopped for one account stayed stopped after the row moved to the other one of the site, and waited up to
  10 min after a new token.
- FR-22, FR-52: a save from a copy read before the migration deleted the stage table, or the options, it did not name. Both are kept.
- FR-27: the old keys kept the projects of the previous old connection when an older version had gone to another account.
- FR-37: a query typed just before its row changed account was lost without a word; a count replaced by a refused query never ended.
- FR-47: the start line of a moved ticket used the options of the account that read it, not of the one that writes.
- FR-43: a requested ticket was refused when the active project's account was down, though its own was connected.
- FR-45: the roster count kept the tickets of a removed account.
