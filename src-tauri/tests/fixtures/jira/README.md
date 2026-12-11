# Jira fixtures (FRAN-27 / JI-0)

Inputs for the `cargo test` suites of JI-2 (`src-tauri/src/jira/`). Research and
recommendation: `specs/research/jira-transport.md`.

**Read the provenance before freezing a serde struct on any of these.** "Envelope" means the
REST v3 wrapping (`self` links, pagination keys, flags, ADF encoding). It was written from
knowledge of Atlassian's public REST v3 docs, which could **not** be re-read during the
spike. Re-capture with one authenticated `curl -u email:token` per call before freezing.

## `rest/` — Jira Cloud REST v3 (the recommended transport)

| File | Endpoint | Provenance |
|---|---|---|
| `search_jql.json` | `POST /rest/api/3/search/jql` with `jql = project = FRAN AND parent = FRAN-26 AND statusCategory != Done ORDER BY key ASC`, 5 results | **Values live** (ids, keys, summaries, statuses, types, timestamps, read 2026-12-10 through the Atlassian MCP, which re-wraps the response). **Envelope** (`issues` / `nextPageToken` / `isLast`, `self`) not verified. `nextPageToken` is a placeholder. |
| `search_jql_empty.json` | same, no match | Envelope only. The epic's default JQL really did return 0 issues on this site. |
| `issue_FRAN-27.json` | `GET /rest/api/3/issue/FRAN-27?fields=summary,issuetype,parent,project,status,priority,labels,assignee,reporter,created,updated,comment,worklog,description` | **Values live.** Also carries `statuscategorychangedate` and `customfield_10019` (rank), which a default read returns. The description came back from the MCP as Markdown and is **hand-encoded as ADF** (`type: doc`) node for node. The `[ ] ` criteria are encoded as literal text, which is inferred, not observed. |
| `transitions_FRAN-27.json` | `GET /rest/api/3/issue/FRAN-27/transitions` | **Live**: transition ids/names (`11/21/31/2`), target status ids/names (`10007/10008/10009/10010`), target categories (`new/indeterminate/done`), `hasScreen: false`, `isAvailable: true`. **Filled in**: `isGlobal` / `isInitial` / `isConditional` / `isLooped`, status-category ids (2/3/4), `colorName`, the category display names of `indeterminate`/`done`, and `self` / `iconUrl`. |
| `comments_FRAN-27.json` | `GET /rest/api/3/issue/FRAN-27/comment` | **Live** (comment list read through the MCP: `startAt 0, maxResults 100, total 0, isLast true`, no comments). |
| `comments_one.json`, `comment_create_response.json` | `GET …/comment`, `POST …/comment` (201) | **Reconstructed.** No comment was written during the spike. |
| `myself.json` | `GET /rest/api/3/myself` (auth probe) | Reconstructed, anonymised. |
| `error_issue_not_found.json` | 404 from `GET /issue/{key}` | Reconstructed. |
| *(none)* changelog | `GET /rest/api/3/issue/{id}/changelog` | **Not captured.** `rest_tests.rs` uses a hand-written body (FRAN-29 L8). |
| `requests/*.json` | request bodies: search, transition (`POST …/transitions`, 204), comment (`POST …/comment`, 201), worklog (`POST …/worklog`, 201) | Written for the epic's four writes. Status codes unverified. |

Anonymisation: every account id is `557058:00000000-0000-0000-0000-00000000000N`, names are
`Reporter One` / `Commenter Two`, the email is `reporter@example.com`, and avatars point at
`avatar.example.invalid`. Site, project, issue and status ids are real and harmless.

Display names are not stable, as observed live: the same issue type is `"Tâche"` on the issue
and `"Task"` from the project-statuses endpoint. Status names are the workflow's own
(`À faire`, `En cours`). Match on `statusCategory.key` (`new|indeterminate|done`) and on
type/status **ids**, never on display names.

## `acli/` — real `acli` 1.3.42-stable captures (Windows, **not authenticated**)

Kept as the research's evidence only: `AcliClient` was removed when REST became the transport
(FRAN-29 L8), so no test reads these any more.

Captured verbatim from `acli.exe` downloaded on 2026-12-10. With no Jira session on the
machine, only the logged-out behaviour could be recorded.

| File | Command | Exit | Stream |
|---|---|---|---|
| `version.stdout.txt` | `acli --version` | 0 | stdout |
| `auth_status_logged_out.stderr.txt` | `acli jira auth status` | **1** | stderr |
| `view_logged_out.stderr.txt` | `acli jira workitem view FRAN-27 --json` | **1** | stderr (generic `failed to fetch work item details`: auth failure not distinguishable) |
| `search_logged_out.stderr.txt` | `acli jira workitem search --jql "key = FRAN-27" --json` | **1** | stderr |
| `comment_list_logged_out.stderr.txt` | `acli jira workitem comment list --key FRAN-27 --json` | **1** | stderr |
| `transition_logged_out.stdout.json` | `acli jira workitem transition --key FRAN-27 --status "En cours" --json` | **0** (failure reported in the body) | stdout |
| `comment_create_logged_out.stdout.json` | `acli jira workitem comment create --key FRAN-27 --body x --json` | **0** (failure reported in the body) | stdout |

There is **no** authenticated `acli --json` capture. Do not write an `acli`-shaped success
fixture from memory.
