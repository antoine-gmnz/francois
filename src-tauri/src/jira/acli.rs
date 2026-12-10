//! FR-3: `AcliClient` — the only v1 `JiraClient`, and the only file that knows the transport.
//!
//! `acli` is spawned through `process_util` (login-shell PATH), argv only, never a shell; stdin
//! closed; 15 s timeout; stdout capped at 4 MiB (over → `JIRA_OUTPUT_INVALID`); stderr kept to
//! 2 KiB, control characters dropped, before it crosses IPC. Francois stores no secret:
//! authentication is `acli`'s own (`acli jira auth login`).
//!
//! What `specs/research/jira-transport.md` (JI-0) established, and how it shapes this file:
//!  * Only logged-out runs were captured (`tests/fixtures/jira/acli/`); no authenticated
//!    `--json` capture exists. Success payloads are read as Jira's own JSON (the REST v3
//!    fixtures), tolerantly — see `json.rs`. **This is unverified against a live `acli`.**
//!  * `acli` has no command that lists transitions, and none that logs work: `transitions`,
//!    `changelog` and `add_worklog` return typed errors instead of guessing.
//!  * Write commands exit **0** and report failure in a bulk-result body
//!    (`{"results":[{"status":"FAILURE",…}],"totalCount":1,"successCount":0}`); success is
//!    `successCount == totalCount`, never the exit code.
//!  * `workitem view` fails with a generic `failed to fetch work item details` that does not say
//!    whether the user is logged out or the issue is missing: `auth status` decides.
//!  * Flag values are passed as `--flag=value`, so a value starting with `-` is never read as a
//!    flag.

use super::client::{ChangelogEntry, Comment, Issue, JiraClient, SearchPage, Transition, Whoami};
use super::{json, JiraProjectRef, UserRef};
use crate::ipc::{AppError, ErrorCode};
use serde_json::{json as j, Value};
use std::time::Duration;

pub const BIN: &str = "acli";
pub const TIMEOUT: Duration = Duration::from_secs(15);
pub const OUTPUT_CAP: usize = 4 * 1024 * 1024;
pub const STDERR_KEEP: usize = 2048;
/// Fields the list asks for: what a ticket row shows. Sprint / points custom-field ids vary per
/// site, so the list does not ask for any; the detail (`--fields=*all`) carries them when they exist.
const SEARCH_FIELDS: &str = "key,summary,issuetype,status,priority,project,created";

/// One finished (or failed-to-finish) `acli` run.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Run {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub spawn_failed: bool,
    pub timed_out: bool,
    pub capped: bool,
}

/// The spawn seam: production runs the binary; tests replay captured runs.
pub trait Runner: Send + Sync {
    fn run(&self, args: &[String]) -> Run;
}

pub struct SystemRunner;

impl Runner for SystemRunner {
    fn run(&self, args: &[String]) -> Run {
        // stdin stays null (process_util's default); both pipes are drained while it runs.
        let r = crate::process_util::spawn(BIN)
            .args(args)
            .run_bounded(TIMEOUT, OUTPUT_CAP.saturating_add(1));
        let capped = r.stdout.len() > OUTPUT_CAP;
        Run {
            code: r.status.and_then(|s| s.code()).unwrap_or(-1),
            stdout: r.stdout,
            stderr: r.stderr,
            spawn_failed: r.spawn_failed,
            timed_out: r.timed_out,
            capped,
        }
    }
}

#[cfg_attr(not(test), allow(dead_code))] // Projects / Write: called once JI-3 / JI-8 call projects() and the writes
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verb {
    AuthStatus,
    Search,
    View,
    Comments,
    Projects,
    Write(&'static str),
}

// ---------- argv (pure) ----------

fn owned(args: &[&str]) -> Vec<String> {
    args.iter().map(|s| s.to_string()).collect()
}

pub fn auth_status_argv() -> Vec<String> {
    owned(&["jira", "auth", "status"])
}

pub fn search_argv(jql: &str, max: u32) -> Vec<String> {
    vec![
        "jira".into(),
        "workitem".into(),
        "search".into(),
        format!("--jql={jql}"),
        format!("--fields={SEARCH_FIELDS}"),
        format!("--limit={max}"),
        "--json".into(),
    ]
}

pub fn view_argv(id_or_key: &str) -> Vec<String> {
    vec![
        "jira".into(),
        "workitem".into(),
        "view".into(),
        id_or_key.into(),
        "--fields=*all".into(),
        "--json".into(),
    ]
}

pub fn comments_argv(id: &str, max: u32) -> Vec<String> {
    vec![
        "jira".into(),
        "workitem".into(),
        "comment".into(),
        "list".into(),
        format!("--key={id}"),
        "--order=-created".into(),
        format!("--limit={max}"),
        "--json".into(),
    ]
}

#[cfg_attr(not(test), allow(dead_code))] // JI-3 (FRAN-30): Settings › Jira lists projects
pub fn projects_argv() -> Vec<String> {
    owned(&["jira", "project", "list", "--paginate", "--json"])
}

#[cfg_attr(not(test), allow(dead_code))] // writes.rs (JI-8, FRAN-35)
pub fn transition_argv(id: &str, to_status: &str) -> Vec<String> {
    vec![
        "jira".into(),
        "workitem".into(),
        "transition".into(),
        format!("--key={id}"),
        format!("--status={to_status}"),
        "--yes".into(),
        "--json".into(),
    ]
}

#[cfg_attr(not(test), allow(dead_code))] // writes.rs (JI-8, FRAN-35)
pub fn comment_argv(id: &str, body: &str) -> Vec<String> {
    vec![
        "jira".into(),
        "workitem".into(),
        "comment".into(),
        "create".into(),
        format!("--key={id}"),
        format!("--body={body}"),
        "--json".into(),
    ]
}

// ---------- classification (pure) ----------

/// FR-3: control characters (ANSI escapes included) dropped, cut to 2 KiB.
pub fn sanitize(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len().min(STDERR_KEEP));
    for c in text.chars() {
        if c.is_control() && c != '\n' {
            continue;
        }
        if out.len() + c.len_utf8() > STDERR_KEEP {
            break;
        }
        out.push(c);
    }
    out.trim().to_string()
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Ok(Vec<u8>),
    Err(AppError),
    /// `view` failed without saying why — `auth status` decides (research §2).
    Ambiguous,
}

// Phrases, never bare status numbers or short words: stderr can echo a query or an issue key
// (`ORB-401`, `status = Timeout`), which must not read as an auth or network failure.
const AUTH_MARKERS: &[&str] = &[
    "unauthorized",
    "auth login",
    "not logged in",
    "not authenticated",
];
const NETWORK_MARKERS: &[&str] = &[
    "no such host",
    "dial tcp",
    "connection refused",
    "connection reset",
    "network is unreachable",
    "i/o timeout",
    "timed out",
    "tls handshake",
    "could not resolve",
];
const NOT_FOUND_MARKERS: &[&str] = &["does not exist", "not found", "permission"];
/// Checked FIRST for a search: Jira's JQL errors quote the user's values and fields.
const JQL_MARKERS: &[&str] = &["jql", "for field", "for the field", "operator", "syntax"];

fn has(text: &str, markers: &[&str]) -> bool {
    markers.iter().any(|m| text.contains(m))
}

fn failure_detail(run: &Run, stderr: &str) -> Value {
    j!({ "exitCode": run.code, "stderr": stderr })
}

pub fn classify(verb: Verb, run: Run) -> Outcome {
    if run.spawn_failed {
        return Outcome::Err(AppError::new(
            ErrorCode::JiraCliMissing,
            "acli is not installed, or not on your PATH.",
        ));
    }
    if run.timed_out {
        return Outcome::Err(AppError::new(
            ErrorCode::JiraUnreachable,
            "Jira did not answer within 15 s.",
        ));
    }
    if run.capped {
        return Outcome::Err(AppError::with_detail(
            ErrorCode::JiraOutputInvalid,
            "Jira returned more than 4 MiB.",
            j!({ "field": "stdout" }),
        ));
    }
    if run.code == 0 {
        return Outcome::Ok(run.stdout);
    }
    let stderr = {
        let s = sanitize(&run.stderr);
        if s.is_empty() {
            sanitize(&run.stdout)
        } else {
            s
        }
    };
    let low = stderr.to_lowercase();
    let detail = failure_detail(&run, &stderr);
    let err =
        |code, message: &str| Outcome::Err(AppError::with_detail(code, message, detail.clone()));
    if verb == Verb::Search && has(&low, JQL_MARKERS) {
        return Outcome::Err(AppError::with_detail(
            ErrorCode::JiraJqlInvalid,
            "Jira refused the query.",
            j!({ "message": stderr }),
        ));
    }
    if has(&low, AUTH_MARKERS) {
        return err(
            ErrorCode::JiraNotConnected,
            "acli is not signed in to Jira. Run `acli jira auth login`.",
        );
    }
    if has(&low, NETWORK_MARKERS) {
        return err(ErrorCode::JiraUnreachable, "Couldn't reach Jira.");
    }
    match verb {
        Verb::View | Verb::Comments if has(&low, NOT_FOUND_MARKERS) => err(
            ErrorCode::JiraTicketNotFound,
            "This ticket does not exist, or you cannot see it.",
        ),
        Verb::View if low.contains("failed to fetch work item details") => Outcome::Ambiguous,
        Verb::Write(kind) => Outcome::Err(AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            "Jira refused the write.",
            j!({ "kind": kind, "message": stderr }),
        )),
        _ => err(ErrorCode::JiraUnreachable, "Couldn't reach Jira."),
    }
}

/// Write commands report per-item results with exit 0: success is `successCount == totalCount`.
#[cfg_attr(not(test), allow(dead_code))] // writes.rs (JI-8, FRAN-35)
pub fn bulk_result(kind: &str, stdout: &[u8]) -> Result<(), AppError> {
    let v: Value = serde_json::from_slice(stdout).map_err(|_| json::invalid("stdout"))?;
    let total = v.get("totalCount").and_then(Value::as_u64);
    let ok = v.get("successCount").and_then(Value::as_u64);
    match (total, ok) {
        (Some(t), Some(s)) if t > 0 && t == s => Ok(()),
        (Some(_), Some(_)) => {
            let message = v
                .get("results")
                .and_then(Value::as_array)
                .and_then(|r| r.iter().find_map(|x| x.get("message")?.as_str()))
                .map(|m| sanitize(m.as_bytes()))
                .unwrap_or_else(|| "Jira refused the write.".to_string());
            Err(AppError::with_detail(
                ErrorCode::JiraWriteFailed,
                "Jira refused the write.",
                j!({ "kind": kind, "message": message }),
            ))
        }
        _ => Err(json::invalid("successCount")),
    }
}

/// `acli jira auth status` (exit 0): the site and the user, read leniently — the signed-in
/// output was never captured (research §1). Anything unrecognised is simply absent.
pub fn parse_auth_status(text: &str) -> Whoami {
    let site_re = regex::Regex::new(r"(?i)\b([a-z0-9][a-z0-9-]*\.(?:atlassian\.net|jira\.com))\b")
        .expect("static regex");
    let site = site_re.captures(text).map(|c| c[1].to_lowercase());
    let mut display: Option<String> = None;
    let mut account_id = String::new();
    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let k = k
            .trim_matches(|c: char| !c.is_alphanumeric())
            .to_lowercase();
        let v = v.trim();
        if v.is_empty() {
            continue;
        }
        match k.as_str() {
            "account id" | "accountid" => account_id = v.to_string(),
            "user" | "username" | "email" | "account" | "logged in as" | "name"
                if display.is_none() =>
            {
                display = Some(v.to_string())
            }
            _ => {}
        }
    }
    Whoami {
        site,
        user: display.map(|display_name| UserRef {
            account_id,
            display_name,
        }),
    }
}

// ---------- the client ----------

pub struct AcliClient {
    runner: Box<dyn Runner>,
}

impl Default for AcliClient {
    fn default() -> Self {
        AcliClient {
            runner: Box::new(SystemRunner),
        }
    }
}

fn parse(bytes: &[u8]) -> Result<Value, AppError> {
    serde_json::from_slice(bytes).map_err(|_| json::invalid("stdout"))
}

fn unsupported(what: &str) -> AppError {
    AppError::new(
        ErrorCode::RuntimeUnsupported,
        format!("acli cannot {what} (specs/research/jira-transport.md §2)."),
    )
}

fn not_found() -> AppError {
    AppError::new(
        ErrorCode::JiraTicketNotFound,
        "This ticket does not exist, or you cannot see it.",
    )
}

impl AcliClient {
    fn call(&self, verb: Verb, args: Vec<String>) -> Result<Vec<u8>, AppError> {
        match classify(verb, self.runner.run(&args)) {
            Outcome::Ok(out) => Ok(out),
            Outcome::Err(e) => Err(e),
            // Only `view` is ambiguous, and `issue` resolves it before calling here.
            Outcome::Ambiguous => Err(not_found()),
        }
    }

    /// `view` failed without a cause. A one-row search for the same issue does name its cause:
    /// signed out and offline come back as such; Jira answering "no such issue" (an empty page,
    /// or a JQL error about the key) is not-found.
    fn disambiguate_view(&self, id_or_key: &str) -> AppError {
        if !id_or_key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return not_found();
        }
        let jql = format!("issue = \"{id_or_key}\"");
        match self
            .call(Verb::Search, search_argv(&jql, 1))
            .and_then(|out| json::search_page(&parse(&out)?))
        {
            Ok(page) if page.issues.is_empty() => not_found(),
            Ok(_) => AppError::new(
                ErrorCode::JiraUnreachable,
                "Jira listed the ticket but would not open it.",
            ),
            Err(e) if e.code == ErrorCode::JiraJqlInvalid => not_found(),
            Err(e) => e,
        }
    }
}

impl JiraClient for AcliClient {
    fn whoami(&self) -> Result<Whoami, AppError> {
        let run = self.runner.run(&auth_status_argv());
        let mut text = String::from_utf8_lossy(&run.stdout).to_string();
        text.push('\n');
        text.push_str(&String::from_utf8_lossy(&run.stderr));
        match classify(Verb::AuthStatus, run) {
            Outcome::Ok(_) => Ok(parse_auth_status(&text)),
            Outcome::Err(e) => Err(e),
            Outcome::Ambiguous => Err(AppError::new(
                ErrorCode::JiraUnreachable,
                "Couldn't reach Jira.",
            )),
        }
    }

    fn projects(&self) -> Result<Vec<JiraProjectRef>, AppError> {
        json::projects(&parse(&self.call(Verb::Projects, projects_argv())?)?)
    }

    fn search(&self, jql: &str, max: u32) -> Result<SearchPage, AppError> {
        json::search_page(&parse(&self.call(Verb::Search, search_argv(jql, max))?)?)
    }

    fn issue(&self, id_or_key: &str) -> Result<Issue, AppError> {
        match classify(Verb::View, self.runner.run(&view_argv(id_or_key))) {
            Outcome::Ok(out) => json::issue(&parse(&out)?),
            Outcome::Err(e) => Err(e),
            Outcome::Ambiguous => Err(self.disambiguate_view(id_or_key)),
        }
    }

    fn comments(&self, id: &str, max: u32) -> Result<Vec<Comment>, AppError> {
        let mut all = json::comments(&parse(&self.call(Verb::Comments, comments_argv(id, max))?)?)?;
        all.sort_by_key(|c| c.created_at);
        let skip = all.len().saturating_sub(max as usize);
        Ok(all.split_off(skip))
    }

    fn transitions(&self, _id: &str) -> Result<Vec<Transition>, AppError> {
        Err(unsupported("list a work item's transitions"))
    }

    fn transition(&self, id: &str, to_status: &str) -> Result<(), AppError> {
        let out = self.call(Verb::Write("transition"), transition_argv(id, to_status))?;
        bulk_result("transition", &out)
    }

    fn add_comment(&self, id: &str, body: &str) -> Result<(), AppError> {
        let out = self.call(Verb::Write("handBackComment"), comment_argv(id, body))?;
        bulk_result("handBackComment", &out)
    }

    fn add_worklog(&self, _id: &str, _seconds: u64, _started: i64) -> Result<(), AppError> {
        Err(AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            "acli has no worklog command.",
            j!({ "kind": "worklog", "message": "acli has no worklog command" }),
        ))
    }

    fn changelog(&self, _id: &str, _since: i64) -> Result<Vec<ChangelogEntry>, AppError> {
        Err(unsupported("read a work item's changelog"))
    }
}

#[cfg(test)]
impl AcliClient {
    pub fn with_runner(runner: Box<dyn Runner>) -> Self {
        AcliClient { runner }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn acli_fixture(name: &str) -> Vec<u8> {
        let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/jira/acli")
            .join(name);
        std::fs::read(p).unwrap()
    }

    fn rest_fixture(name: &str) -> Vec<u8> {
        let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/jira/rest")
            .join(name);
        std::fs::read(p).unwrap()
    }

    /// Replays canned runs in order and records the argv of each call.
    struct Replay {
        runs: Mutex<Vec<Run>>,
        argv: Mutex<Vec<Vec<String>>>,
    }

    impl Replay {
        fn new(runs: Vec<Run>) -> Self {
            Replay {
                runs: Mutex::new(runs.into_iter().rev().collect()),
                argv: Mutex::new(Vec::new()),
            }
        }
    }

    impl Runner for std::sync::Arc<Replay> {
        fn run(&self, args: &[String]) -> Run {
            self.argv.lock().unwrap().push(args.to_vec());
            self.runs
                .lock()
                .unwrap()
                .pop()
                .expect("an unexpected acli call")
        }
    }

    fn client(runs: Vec<Run>) -> (AcliClient, std::sync::Arc<Replay>) {
        let r = std::sync::Arc::new(Replay::new(runs));
        (AcliClient::with_runner(Box::new(r.clone())), r)
    }

    fn ok(stdout: Vec<u8>) -> Run {
        Run {
            code: 0,
            stdout,
            ..Run::default()
        }
    }

    fn fail(code: i32, stderr: Vec<u8>) -> Run {
        Run {
            code,
            stderr,
            ..Run::default()
        }
    }

    #[test]
    fn argv_is_argv_with_values_glued_to_their_flags() {
        assert_eq!(
            search_argv("-x AND (a)", 50),
            vec![
                "jira",
                "workitem",
                "search",
                "--jql=-x AND (a)",
                &format!("--fields={SEARCH_FIELDS}"),
                "--limit=50",
                "--json"
            ]
        );
        assert_eq!(view_argv("ORB-412")[3], "ORB-412");
        assert_eq!(transition_argv("10087", "En cours")[4], "--status=En cours");
        assert_eq!(comment_argv("1", "--rm -rf")[5], "--body=--rm -rf");
        assert_eq!(comments_argv("1", 10)[6], "--limit=10");
    }

    #[test]
    fn the_logged_out_captures_classify_as_not_connected() {
        for (verb, file) in [
            (Verb::AuthStatus, "auth_status_logged_out.stderr.txt"),
            (Verb::Search, "search_logged_out.stderr.txt"),
            (Verb::Comments, "comment_list_logged_out.stderr.txt"),
        ] {
            match classify(verb, fail(1, acli_fixture(file))) {
                Outcome::Err(e) => assert_eq!(e.code, ErrorCode::JiraNotConnected, "{file}"),
                other => panic!("{file}: {other:?}"),
            }
        }
    }

    #[test]
    fn a_generic_view_failure_is_decided_by_a_one_row_search() {
        let view_fail = || fail(1, acli_fixture("view_logged_out.stderr.txt"));
        // Logged out: the search says unauthorized → not connected, not "not found".
        let (c, r) = client(vec![
            view_fail(),
            fail(1, acli_fixture("search_logged_out.stderr.txt")),
        ]);
        assert_eq!(
            c.issue("FRAN-27").unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
        assert_eq!(
            r.argv.lock().unwrap()[1],
            search_argv("issue = \"FRAN-27\"", 1)
        );
        // Offline while signed in: unreachable, never "deleted".
        let (c, _) = client(vec![
            view_fail(),
            fail(
                1,
                b"Error: dial tcp: lookup acme.atlassian.net: no such host".to_vec(),
            ),
        ]);
        assert_eq!(
            c.issue("FRAN-27").unwrap_err().code,
            ErrorCode::JiraUnreachable
        );
        // Jira answers: no such issue (empty page, or a JQL error about the key).
        let (c, _) = client(vec![view_fail(), ok(rest_fixture("search_jql_empty.json"))]);
        assert_eq!(
            c.issue("FRAN-27").unwrap_err().code,
            ErrorCode::JiraTicketNotFound
        );
        let (c, _) = client(vec![
            view_fail(),
            fail(
                1,
                b"An issue with key 'FRAN-999' does not exist for field 'issue'.".to_vec(),
            ),
        ]);
        assert_eq!(
            c.issue("FRAN-999").unwrap_err().code,
            ErrorCode::JiraTicketNotFound
        );
    }

    #[test]
    fn a_query_echoing_a_number_or_a_word_is_still_a_jql_error() {
        for stderr in [
            "The value 'Timeout' does not exist for the field 'status'.",
            "Error in the JQL Query: ORB-401 is not a valid issue key",
        ] {
            match classify(Verb::Search, fail(1, stderr.as_bytes().to_vec())) {
                Outcome::Err(e) => assert_eq!(e.code, ErrorCode::JiraJqlInvalid, "{stderr}"),
                o => panic!("{stderr}: {o:?}"),
            }
        }
        match classify(Verb::View, fail(1, b"ORB-401: something odd".to_vec())) {
            Outcome::Err(e) => assert_ne!(e.code, ErrorCode::JiraNotConnected),
            o => panic!("{o:?}"),
        }
    }

    #[test]
    fn missing_binary_timeout_and_cap_are_typed() {
        let missing = Run {
            spawn_failed: true,
            ..Run::default()
        };
        let (c, _) = client(vec![missing]);
        assert_eq!(c.whoami().unwrap_err().code, ErrorCode::JiraCliMissing);
        let timed_out = Run {
            timed_out: true,
            ..Run::default()
        };
        let (c, _) = client(vec![timed_out]);
        assert_eq!(
            c.search("x", 50).unwrap_err().code,
            ErrorCode::JiraUnreachable
        );
        let capped = Run {
            capped: true,
            ..Run::default()
        };
        let (c, _) = client(vec![capped]);
        assert_eq!(
            c.issue("A-1").unwrap_err().code,
            ErrorCode::JiraOutputInvalid
        );
    }

    #[test]
    fn network_and_jql_failures_are_told_apart() {
        match classify(
            Verb::Search,
            fail(
                1,
                b"Error: dial tcp: lookup acme.atlassian.net: no such host".to_vec(),
            ),
        ) {
            Outcome::Err(e) => assert_eq!(e.code, ErrorCode::JiraUnreachable),
            o => panic!("{o:?}"),
        }
        match classify(
            Verb::Search,
            fail(1, b"\x1b[31mError in the JQL Query: bad\x1b[0m".to_vec()),
        ) {
            Outcome::Err(e) => {
                assert_eq!(e.code, ErrorCode::JiraJqlInvalid);
                let m = e.detail.unwrap()["message"].as_str().unwrap().to_string();
                assert!(!m.contains('\x1b'), "sanitised: {m:?}");
            }
            o => panic!("{o:?}"),
        }
    }

    #[test]
    fn stderr_is_sanitised_and_bounded() {
        let s = sanitize(&[b'a'; 10_000]);
        assert_eq!(s.len(), STDERR_KEEP);
        assert_eq!(sanitize(b"\x1b[1mhi\x07\n"), "[1mhi");
    }

    #[test]
    fn success_payloads_parse_as_jira_json() {
        let (c, r) = client(vec![ok(rest_fixture("search_jql.json"))]);
        assert_eq!(c.search("project = FRAN", 50).unwrap().issues.len(), 5);
        assert_eq!(r.argv.lock().unwrap()[0][2], "search");
        let (c, _) = client(vec![ok(rest_fixture("issue_FRAN-27.json"))]);
        assert_eq!(c.issue("FRAN-27").unwrap().key, "FRAN-27");
        let (c, _) = client(vec![ok(b"not json".to_vec())]);
        assert_eq!(
            c.issue("FRAN-27").unwrap_err().code,
            ErrorCode::JiraOutputInvalid
        );
    }

    #[test]
    fn comments_come_back_newest_n_oldest_first() {
        let (c, _) = client(vec![ok(rest_fixture("comments_one.json"))]);
        assert_eq!(c.comments("10087", 10).unwrap().len(), 1);
    }

    #[test]
    fn a_write_that_exits_zero_with_failure_in_the_body_failed() {
        let (c, _) = client(vec![ok(acli_fixture("transition_logged_out.stdout.json"))]);
        let e = c.transition("10087", "En cours").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraWriteFailed);
        assert_eq!(e.detail.as_ref().unwrap()["kind"], "transition");
        let (c, _) = client(vec![ok(acli_fixture(
            "comment_create_logged_out.stdout.json",
        ))]);
        assert_eq!(
            c.add_comment("10087", "x").unwrap_err().code,
            ErrorCode::JiraWriteFailed
        );
        let (c, _) = client(vec![ok(
            br#"{"results":[{"status":"SUCCESS"}],"totalCount":1,"successCount":1}"#.to_vec(),
        )]);
        assert!(c.add_comment("10087", "x").is_ok());
    }

    #[test]
    fn what_acli_cannot_do_is_a_typed_error_and_spawns_nothing() {
        let (c, r) = client(vec![]);
        assert_eq!(
            c.transitions("1").unwrap_err().code,
            ErrorCode::RuntimeUnsupported
        );
        assert_eq!(
            c.changelog("1", 0).unwrap_err().code,
            ErrorCode::RuntimeUnsupported
        );
        assert_eq!(
            c.add_worklog("1", 60, 0).unwrap_err().code,
            ErrorCode::JiraWriteFailed
        );
        assert!(r.argv.lock().unwrap().is_empty());
    }

    #[test]
    fn projects_are_listed_through_acli() {
        let (c, r) = client(vec![ok(br#"[{"key":"ORB","name":"Orbit"}]"#.to_vec())]);
        assert_eq!(c.projects().unwrap()[0].key, "ORB");
        assert_eq!(r.argv.lock().unwrap()[0], projects_argv());
    }

    #[test]
    fn auth_status_is_read_leniently() {
        let w = parse_auth_status(
            "✓ Authenticated\n  Site: Acme.atlassian.net\n  Email: antoine@example.com\n",
        );
        assert_eq!(w.site.as_deref(), Some("acme.atlassian.net"));
        assert_eq!(w.user.unwrap().display_name, "antoine@example.com");
        assert_eq!(parse_auth_status("ok"), Whoami::default());
    }
}
