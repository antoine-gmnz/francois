# Jira fixtures (FRAN-27 / JI-0)

Inputs for the `cargo test` suites of JI-2 (`src-tauri/src/jira/`). Research and
recommendation: `specs/research/jira-transport.md`.

**Read the provenance before freezing a serde struct on any of these.**

## `rest/` — Jira Cloud REST v3 (the recommended transport)

| File | Endpoint | Provenance |
|---|---|---|
| `search_jql.json` | `POST /rest/api/3/search/jql` (body: `requests/search_jql.json`, then `project = FRAN AND parent = FRAN-26 …`, 5 results) | **Real values, rebuilt envelope.** Issues, ids, summaries, statuses, types and timestamps were read live on 2026-12-10 through the Atlassian MCP, which re-wraps the response, so the REST envelope (`issues` / `nextPageToken` / `isLast`, `self` links) follows Atlassian's public docs. `nextPageToken` is a placeholder. |
| `search_jql_empty.json` | same, no match | Envelope from the docs. |
| `issue_FRAN-27.json` | `GET /rest/api/3/issue/FRAN-27?fields=summary,issuetype,parent,project,status,priority,labels,assignee,reporter,created,updated,comment,worklog,description` | **Real values, rebuilt envelope.** The MCP returns the description as Markdown. It is re-encoded here as ADF (`type: doc`), which is what REST v3 returns, following the live Markdown node for node. |
| `transitions_FRAN-27.json` | `GET /rest/api/3/issue/FRAN-27/transitions` | **Real** ids, names and target statuses (transitions `11/21/31/2` → statuses `10007/10008/10009/10010`, read live). The `isGlobal` / `isInitial` / `isConditional` / `isLooped` flags and the status-category ids and colours for `indeterminate` / `done` follow the docs (Jira-standard values). |
| `comments_FRAN-27.json` | `GET /rest/api/3/issue/FRAN-27/comment` | **Real** (FRAN-27 had no comments). |
| `comments_one.json`, `comment_create_response.json` | `GET …/comment`, `POST …/comment` (201) | **Reconstructed from the docs.** No comment was written during the spike (see the research doc). |
| `myself.json` | `GET /rest/api/3/myself` (auth probe) | Reconstructed from the docs, anonymised. |
| `error_issue_not_found.json` | 404 from `GET /issue/{key}` | Reconstructed from the docs. |
| `requests/*.json` | request bodies for search, transition (`POST …/transitions`, 204), comment (`POST …/comment`, 201) and worklog (`POST …/worklog`, 201) | Written for the epic's four writes. |

Anonymisation: every account id is `557058:00000000-0000-0000-0000-00000000000N`, names are
`Reporter One` / `Commenter Two`, the email is `reporter@example.com`, and avatars point at
`avatar.example.invalid`. Site, project, issue and status ids are real and harmless.

Locale note, verified live: `issuetype.name` arrives **localised in the caller's language**
(`"Tâche"` here, `"Task"` from the project-statuses endpoint). Status names are the workflow's
own (`À faire`, `En cours`). Match on `statusCategory.key` (`new|indeterminate|done`) and on
type/status **ids**, never on display names.

## `acli/` — real `acli` 1.3.42-stable captures (Windows, **not authenticated**)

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
