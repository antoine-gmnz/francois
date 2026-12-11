# Jira transport for the core: `acli` or REST + API token? (2026-12-10)

Spike for **FRAN-27 / JI-0** (epic FRAN-26, feature `jira-tickets`). Question: how does the Rust
core read Jira (JQL search, one ticket with description, comments, reporter and status, the
available transitions) and make the epic's four writes (start transition, hand-back
transition, hand-back comment, worklog)? Fixtures for JI-2 are in
`src-tauri/tests/fixtures/jira/` (provenance per file in its `README.md`).

> **BLOCKED (partially): `acli` was not authenticated on this machine.** The spike could not
> run an interactive login. `acli` 1.3.42 was downloaded and every logged-out path was
> recorded (exit codes, streams, error text), but **no authenticated `acli --json` output
> exists**. The Jira data shapes were captured live on `thebidouilleagency.atlassian.net`
> through the Atlassian MCP connector instead, which is read-only for this purpose. The
> recommendation below does not depend on the missing captures: it rests on capabilities
> `acli` documents and lacks.

## Recommendation: decision 1 (proposed answer for FRAN-26)

**REST v3 + API token through `ureq`, behind the `JiraClient` trait.** Do not use `acli`.

The reasons below are listed most decisive first:

1. **`acli` 1.3.42 has no command or flag that lists a work item's transitions.**
   `acli jira workitem transition` only takes `--status <name>` (the help is quoted in §2).
   Whether `view --fields "*all" --json` happens to carry them was not testable while logged
   out. The epic's rule 66 is that *a status
   the workflow lacks is ignored, never guessed*, and Settings › Jira must offer the
   workflow's real statuses. With `acli` that needs a second channel anyway. REST has it in
   one call: `GET /rest/api/3/issue/{key}/transitions`.
2. **`acli` has no worklog command** (`acli jira workitem --help` has no `worklog`). One of
   the four writes would be impossible.
3. **`acli` reports some failures with exit 0.** `transition --json` and
   `comment create --json` exit **0** with `"status": "FAILURE"` in the body
   (`acli/transition_logged_out.stdout.json`). `view --json` fails with a generic
   `failed to fetch work item details` on stderr that does not separate "logged out" from
   "network" or "no such issue". A client would have to parse every body and still guess.
   REST gives HTTP status codes (`401`, `403`, `404`, `400` with `errorMessages`).
4. **Atlassian is retiring `acli`.** As read on 2026-12-10 by a fetch sub-agent (the page
   was not quoted directly), `developer.atlassian.com/cloud/acli/guides/install-windows/`
   says the Teamwork Graph CLI is now recommended, `acli` is "supported for now" but will be
   deprecated, and each version is supported for six months. That makes it a moving dependency for a feature meant to last.
5. **The `gh`/`glab` analogy breaks on PATH and WSL.** Jira is a remote API, not a
   repository tool. The core does not need to run it where the code lives, so there is no
   login-shell PATH lookup (`process_util::resolve_program`), no `wsl.exe -d … -- acli`
   routing (`github/gh.rs::program_argv`), and no "installed on Windows but not in the
   distro" failure mode. A native HTTP client works the same whatever the project's host.
6. **`ureq` is already a dependency** (`src-tauri/Cargo.toml:47`,
   `ureq = { version = "2", features = ["json"] }`). It needs no new crate and no binary
   download for users.

**What `acli` would have bought**: Francois would store no secret. REST needs one, and there
is a precedent for holding it:

- **Token storage (proposed):** copy `multi-provider-endpoint` FR-2.
  - The token lives in a user-only file: `0600` on unix, a user-only ACL on Windows.
  - Its path is `<app config dir>/jira/<site>.token`.
  - The token is **write-only across the IPC boundary**. The frontend sends it once and
    never reads it back.
  - The non-secret part (`site`, `email`) lives in the Jira settings.
  - No `keyring` crate is in `Cargo.toml` today. Adding one (macOS Keychain, Windows
    Credential Manager, Secret Service) is a possible follow-up, but it is not needed for
    v1 and Secret Service is often missing on bare Linux.
- **Auth scheme** (verified against Atlassian's "Manage API tokens" and "Basic auth for
  REST APIs" pages on 2026-12-10): HTTP Basic with `base64(email:api_token)`. The user
  creates the token at `id.atlassian.com/manage-profile/security/api-tokens`.
  - **Unscoped** tokens call the site directly: `https://<site>.atlassian.net/rest/api/3/…`.
  - **Scoped** tokens must go through the gateway,
    `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/…`, with the same Basic
    header. Settings should therefore store the `cloudId` as well (it is public, from
    `GET https://<site>.atlassian.net/_edge/tenant_info`) and pick the base URL from the
    token kind, or try the site URL first and fall back to the gateway on `401`.
  - **Tokens expire**: after 1 to 365 days, one year by default. A `401` on a token that
    used to work must surface as "reconnect Jira", not as a generic error. Settings should
    show when the token was saved.
  - OAuth 3LO would need a registered Atlassian app plus a redirect handler, which is out
    of scope for v1.
- **Keep the seam.** `JiraClient` stays a trait. If the Teamwork Graph CLI matures and gains
  transitions and worklog, it can be a second implementation.

## 1. What was verified, documented, and left untested

| Item | Status |
|---|---|
| `acli` download, version, help tree, logged-out exit codes and streams | **verified** (Windows, `acli 1.3.42-stable`) |
| `acli` authenticated `--json` output shapes | **not captured** (no session, no interactive login allowed) |
| Jira data on the site: issue, JQL result, transitions, statuses, field list, comments | **verified live** (Atlassian MCP, read-only) |
| REST v3 envelopes (`self`, `nextPageToken`/`isLast`, ADF, transition flags, status codes in §3) | **from knowledge of the public docs, not re-verified**: the v3 reference pages returned no readable content to the fetcher. Values are live; envelopes must be re-captured (see §5). |
| API-token auth, expiry, scoped vs unscoped | **verified** against Atlassian's support and developer pages |
| Writes (comment, transition) on FRAN-27 | **not performed.** Through MCP they would prove nothing about either candidate transport, and `acli` was not logged in. FRAN-27 is unchanged (`À faire`, no comment). |
| Offline behaviour | **untested** for `acli` (whether a logged-out `acli` touches the network was not checked). REST offline is a `ureq` transport error (`ureq::Error::Transport`), which is distinct from any HTTP status. |
| WSL | **untested.** This machine has only the `docker-desktop` / `rancher-desktop` distros and no bash. Moot under the recommendation, because REST runs natively in the core. |

## 2. `acli` facts

Binary: `https://acli.atlassian.com/windows/latest/acli_windows_amd64/acli.exe`. The
download was **not Authenticode-signed** (`Get-AuthenticodeSignature` → `NotSigned`). Version
`acli version 1.3.42-stable`. Config lives in `%USERPROFILE%\.config\acli\*.yaml`
(`jira_config.yaml`, `global_auth_config.yaml`, …); the files were not read.

### Commands for the epic's operations

| Need | `acli` command | `--json` |
|---|---|---|
| JQL search | `acli jira workitem search --jql "<jql>" --fields "<f,…>" --limit 50 --json` (`--paginate` fetches every page) | yes |
| One ticket | `acli jira workitem view <KEY> --fields "*all" --json` (default fields: `key,issuetype,summary,status,assignee,description`) | yes |
| Comments | `acli jira workitem comment list --key <KEY> --json [--limit N] [--order +created] [--paginate]` | yes |
| **List transitions** | **none** | — |
| Transition | `acli jira workitem transition --key <KEY> --status "<status name>" --yes --json` (by status *name*, never by transition id) | yes |
| Comment | `acli jira workitem comment create --key <KEY> --body "<text or ADF>" --json` (or `--body-file`) | yes |
| **Worklog** | **none** | — |

### Auth

- `acli jira auth login --site <site> --email <email> --token`: the token is read from
  **stdin**, so this form is non-interactive. `--web` is the OAuth browser flow.
- `acli jira auth status`: logged out, it exits **1** with stderr
  `✗ Error: unauthorized: use 'acli jira auth login' to authenticate`. So
  connected/disconnected *is* detectable without a prompt. The logged-in output was not
  observed.
- `acli jira auth logout`, `acli jira auth switch`.

### Exit codes observed (logged out)

| Command | Exit | Output |
|---|---|---|
| `acli --version` | 0 | stdout |
| `jira auth status` | 1 | stderr, `unauthorized: use 'acli jira auth login'…` |
| `jira workitem view FRAN-27 --json` | 1 | stderr, `failed to fetch work item details` (cause not given) |
| `jira workitem search --jql … --json` | 1 | stderr, `unauthorized: use 'acli [product] auth login'…` |
| `jira workitem comment list --key … --json` | 1 | stderr, `unauthorized…` |
| `jira workitem transition --key … --status … --json` | **0** | stdout JSON `{"results":[{"status":"FAILURE","message":…,"id":"FRAN-27"}],"totalCount":1,"successCount":0}` |
| `jira workitem comment create --key … --body … --json` | **0** | same bulk-result shape |

The bulk-result shape is the same for the write commands because they all accept `--jql` /
`--filter` for multi-issue edits. A caller must check `successCount == totalCount`.

## 3. REST v3: exact calls for JI-2

Base `https://<site>.atlassian.net`, header `Authorization: Basic base64(email:token)`,
`Accept: application/json`.

| Op | Request | Success | Fixture |
|---|---|---|---|
| Auth probe | `GET /rest/api/3/myself` | 200 | `rest/myself.json` |
| JQL search | `POST /rest/api/3/search/jql`, body `{jql, maxResults: 50, fields: […]}`; page with `nextPageToken` until `isLast` (the old `/search` with `startAt`/`total` is deprecated) | 200 | `rest/search_jql.json`, `rest/search_jql_empty.json`, `rest/requests/search_jql.json` |
| One ticket | `GET /rest/api/3/issue/{key}?fields=summary,issuetype,parent,project,status,priority,labels,assignee,reporter,created,updated,comment,worklog,description` (the embedded `comment` is capped, so read all comments with the next call) | 200 / 404 | `rest/issue_FRAN-27.json`, `rest/error_issue_not_found.json` |
| Comments (all) | `GET /rest/api/3/issue/{key}/comment?orderBy=created&maxResults=100` | 200 | `rest/comments_FRAN-27.json`, `rest/comments_one.json` |
| Transitions | `GET /rest/api/3/issue/{key}/transitions` | 200 | `rest/transitions_FRAN-27.json` |
| Transition | `POST /rest/api/3/issue/{key}/transitions`, body `{"transition":{"id":"21"}}` | **204** | `rest/requests/transition.json` |
| Comment | `POST /rest/api/3/issue/{key}/comment`, body `{"body": <ADF doc>}` | 201 | `rest/requests/comment_create.json`, `rest/comment_create_response.json` |
| Worklog | `POST /rest/api/3/issue/{key}/worklog`, body `{timeSpentSeconds, started, comment: <ADF>}` | 201 | `rest/requests/worklog_create.json` |

Errors: `401` (bad or expired token), `403` (no permission), `404` (missing or invisible
issue), `400` (`{"errorMessages":[…],"errors":{field:msg}}`, e.g. a transition that is not
available). Rate limiting is `429` with `Retry-After`. Offline is a transport error with no
status.

### Limits and quirks found on the live site

- **FRAN's workflow**: statuses `À faire` (10007, `new`), `En cours` (10008,
  `indeterminate`), `Standby` (10010, `indeterminate`), `Terminé` (10009, `done`), shared by
  every issue type (Subtask, Epic, Story, Bug, Task). Transition ids are `11 → À faire`,
  `21 → En cours`, `31 → Terminé`, `2 → Standby`. All four are offered from `À faire`,
  including `À faire` itself, which is the team-managed "any status → any status" pattern.
  There is **no review status**, which confirms the epic's example: hand-back has nothing to
  map to on FRAN and must be skipped, not guessed.
- **Display names are not stable**: the same issue type is `Tâche` on the issue and `Task`
  from the project-statuses endpoint. The likely cause is localisation, but that was not
  proven. Status names are the workflow's own
  French names. JI-2 must key on ids and on `statusCategory.key`
  (`new|indeterminate|done`). The epic's mapping "Bug → `bug`" should match on the issue
  type's id per project (or `untranslatedName` where present), not on `name`.
- **Description is ADF** (a JSON tree), not Markdown. The brief builder needs an ADF → text
  or Markdown flattener (paragraph, heading, bulletList/orderedList, listItem, codeBlock,
  text with `strong`/`code`/`link` marks, taskList/taskItem; everything else as plain text).
  The same applies to comment bodies.
- The epic's default JQL
  (`assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done`) runs
  without error on this site but returns **0 issues**: the FRAN-26 children are unassigned
  and in no sprint. The empty state of the picker will be the common first experience, so
  it should point at Settings › Jira to change the JQL. Validate a user's JQL with a
  1-result search on save.

## 4. Decision 4: where acceptance criteria come from

On this site they live **in the description, under a heading**. There is no custom field:
the full field list of FRAN's Task type is `assignee, attachment, customfield_10000`
(development), `customfield_10001` (Team), `customfield_10015` (start date),
`customfield_10019` (rank), `customfield_10021` (Flagged), plus `description, duedate,
issuelinks, issuerestriction, issuetype, labels, parent, priority, project, reporter,
summary`.

The criteria in FRAN tickets are an `## Critères d'acceptation` heading followed by a bullet
list whose items start with `[ ] `. The connector returns that text escaped (`\[ \]`), which
suggests **literal text rather than an ADF `taskList`**. This is inferred: the HTML/ADF view
could not be obtained (the connector answered in Markdown both times), so check it in the
first REST capture.

Proposal for JI-2/JI-3:
- Default to the **description section**: the first `heading` node whose text matches a
  configurable, case- and accent-insensitive list (default
  `["Acceptance criteria", "Critères d'acceptation", "AC"]`), up to the next heading of the
  same or a higher level.
- Inside it, accept `taskItem` nodes, `listItem` nodes, and a leading `[ ]` / `[x]` in the
  item text, so both real ADF checklists and the FRAN convention parse.
- Make an optional **custom field id** (e.g. `customfield_1xxxx`) configurable per Jira
  project for sites that use one. It is read raw (text or ADF) and wins over the section
  when set.
- When neither yields anything, show no criteria. Never invent them from the description.

## 5. What the user still has to do

- Update FRAN-26's open decision 1 with §Recommendation, and decision 4 with §4. This spike
  does not edit the epic.
- Optional: run `acli jira auth login --web` once and re-capture `view` / `search --json`,
  if an `acli` implementation of `JiraClient` is ever wanted. It is not needed for the
  REST path.
- Before JI-2 freezes its serde structs, re-capture `rest/*.json` with one authenticated
  `curl -u email:token` per call. The values are live, but the envelopes were written from
  knowledge of the public docs and were not re-verified in this spike.
