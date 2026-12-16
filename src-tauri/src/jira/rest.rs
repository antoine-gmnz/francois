//! FR-3: `RestClient` — Jira Cloud REST v3 over `ureq`, the only `JiraClient` (decision 1,
//! `specs/research/jira-transport.md` §Recommendation and §3), and the only file that knows the
//! transport.
//!
//! * `https://<site>/rest/api/3/…`, `Authorization: Basic base64(email:token)` (FR-3b). https
//!   only, redirects off (a redirect would carry the header to another host), 15 s timeout,
//!   bodies capped at 4 MiB.
//! * Every request goes through the [`Http`] seam: production is [`UreqHttp`]; tests replay the
//!   JI-0 fixtures through a fake and never reach a live site.
//! * HTTP status, not body text, classifies a failure ([`classify`]). Jira's own
//!   `errorMessages` are sanitised and capped before they cross IPC; a URL, a header or `ureq`'s
//!   error text never does — the token cannot leak through an error.
//! * The envelopes (`issues`/`isLast`, `values`, ADF) were written from the public docs and not
//!   re-captured (research §1), so `json.rs` reads them tolerantly.

use super::client::{ChangelogEntry, Comment, Issue, JiraClient, SearchPage, Transition, Whoami};
use super::credentials::{CredentialSlot, Credentials};
use super::{json, JiraProjectRef, UserRef};
use crate::ipc::{AppError, ErrorCode};
use base64::Engine as _;
use serde_json::{json as j, Value};
use std::sync::Arc;
use std::time::Duration;

pub const TIMEOUT: Duration = Duration::from_secs(15);
pub const BODY_CAP: usize = 4 * 1024 * 1024;
/// Jira's error text, as it may cross IPC.
pub const MESSAGE_MAX: usize = 500;
/// What a list row needs (FR-16). Sprint / points ids vary per site: detail only.
const SEARCH_FIELDS: &[&str] = &[
    "summary",
    "issuetype",
    "status",
    "priority",
    "project",
    "created",
];
/// `POST /search/jql` serves at most 100 rows a page with these fields; FR-16 asks for ≤ 50.
const SEARCH_PAGE_MAX: u32 = 100;
/// Projects and changelog page; ten pages is far past what a picker or a mirror needs.
const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 10;

// ---------- the HTTP seam ----------

/// One request. Not `Debug`: `authorization` carries the token.
#[derive(Clone)]
pub struct HttpRequest {
    pub method: &'static str,
    pub url: String,
    pub authorization: String,
    pub body: Option<Value>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct HttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
    /// The body was longer than [`BODY_CAP`].
    pub capped: bool,
    /// `Retry-After`, in seconds, when Jira sent one (429).
    pub retry_after: Option<u64>,
}

/// No connection, TLS failure, DNS, timeout: no HTTP status. Carries only a fixed phrase naming
/// the kind of failure (never ureq's text, which can hold a URL or a header).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TransportFailure(pub &'static str);

/// The phrase a transport failure shows under the site field.
pub fn transport_kind(kind: ureq::ErrorKind) -> &'static str {
    use ureq::ErrorKind as K;
    match kind {
        K::Dns => "the name did not resolve (DNS)",
        K::ConnectionFailed => "the connection failed",
        K::TooManyRedirects => "it redirected",
        K::BadStatus | K::BadHeader => "its answer was not valid HTTP",
        K::Io => "the connection broke or timed out (TLS, network or timeout)",
        K::InvalidUrl | K::UnknownScheme | K::InsecureRequestHttpsOnly => {
            "the address is not a valid https URL"
        }
        K::InvalidProxyUrl | K::ProxyConnect | K::ProxyUnauthorized => "the proxy refused it",
        _ => "the request failed before any answer",
    }
}

pub trait Http: Send + Sync {
    fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure>;
}

/// The connections share one HTTP layer; each still has its own client (jira-multi-account FR-5).
impl<T: Http + ?Sized> Http for Arc<T> {
    fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
        (**self).send(req)
    }
}

pub struct UreqHttp {
    agent: ureq::Agent,
}

impl Default for UreqHttp {
    fn default() -> Self {
        UreqHttp {
            agent: crate::http_agent::builder()
                .timeout(TIMEOUT)
                .redirects(0)
                .https_only(true)
                .user_agent(concat!("francois/", env!("CARGO_PKG_VERSION")))
                .build(),
        }
    }
}

impl Http for UreqHttp {
    fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
        use std::io::Read as _;
        let r = self
            .agent
            .request(req.method, &req.url)
            .set("Authorization", &req.authorization)
            .set("Accept", "application/json");
        let sent = match &req.body {
            Some(b) => r.send_json(b),
            None => r.call(),
        };
        // ureq 2: a non-2xx status is `Err(Status)` and still carries the response.
        let resp = match sent {
            Ok(resp) | Err(ureq::Error::Status(_, resp)) => resp,
            Err(ureq::Error::Transport(t)) => {
                return Err(TransportFailure(transport_kind(t.kind())))
            }
        };
        let status = resp.status();
        let retry_after = resp
            .header("Retry-After")
            .and_then(|v| v.trim().parse::<u64>().ok());
        let mut body = Vec::new();
        resp.into_reader()
            .take(BODY_CAP as u64 + 1)
            .read_to_end(&mut body)
            .map_err(|_| TransportFailure("the answer was cut off while reading it"))?;
        let capped = body.len() > BODY_CAP;
        body.truncate(BODY_CAP);
        Ok(HttpResponse {
            status,
            body,
            capped,
            retry_after,
        })
    }
}

// ---------- pure helpers ----------

pub fn basic_auth(creds: &Credentials) -> String {
    let raw = format!("{}:{}", creds.email, creds.token);
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(raw)
    )
}

pub fn api_url(site: &str, path: &str) -> String {
    format!("https://{site}/rest/api/3{path}")
}

/// What a failing call was for: the same status means different things per verb.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Whoami,
    Projects,
    Search,
    /// Reads keyed by one issue: `issue`, `comments`, `transitions`, `changelog`.
    IssueRead,
    Write,
}

/// Control characters dropped, whitespace collapsed, cut to [`MESSAGE_MAX`].
pub fn sanitize(text: &str) -> String {
    let mut out = String::new();
    for word in text.split_whitespace() {
        let word: String = word.chars().filter(|c| !c.is_control()).collect();
        if word.is_empty() {
            continue;
        }
        if out.len() + word.len() + 1 > MESSAGE_MAX {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&word);
    }
    out
}

/// Jira's `{"errorMessages":[…],"errors":{field:msg}}`, joined and sanitised; `""` otherwise.
pub fn jira_message(body: &[u8]) -> String {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return String::new();
    };
    let mut parts: Vec<String> = v
        .get("errorMessages")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if let Some(errors) = v.get("errors").and_then(Value::as_object) {
        for (field, msg) in errors {
            if let Some(m) = msg.as_str() {
                parts.push(format!("{field}: {m}"));
            }
        }
    }
    sanitize(&parts.join("; "))
}

fn not_connected_no_token() -> AppError {
    AppError::new(
        ErrorCode::JiraNotConnected,
        "Jira is not connected. Add your site, email and API token in Settings › Jira.",
    )
}

fn unreachable(site: &str, why: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraUnreachable,
        format!("Couldn't reach {site}: {why}."),
        j!({ "transport": why }),
    )
}

/// FR-3: a non-2xx answer → the contract's error codes.
pub fn classify(op: Op, site: &str, resp: &HttpResponse) -> AppError {
    let status = resp.status;
    let message = jira_message(&resp.body);
    let with_message = |base: String| {
        if message.is_empty() {
            base
        } else {
            format!("{base} {message}")
        }
    };
    match (status, op) {
        (401, _) => AppError::with_detail(
            ErrorCode::JiraNotConnected,
            "Jira refused the saved API token — it may have expired. Reconnect in Settings › Jira.",
            j!({ "status": 401 }),
        ),
        (403, Op::Whoami) => AppError::with_detail(
            ErrorCode::JiraNotConnected,
            "Jira refused this sign-in (403). Sign in to the site once in a browser, then Test.",
            j!({ "status": 403 }),
        ),
        (429, _) => AppError::with_detail(
            ErrorCode::JiraUnreachable,
            match resp.retry_after {
                Some(s) => format!("Jira is rate-limiting requests — try again in {s} s."),
                None => "Jira is rate-limiting requests — try again shortly.".to_string(),
            },
            j!({ "status": 429, "retryAfter": resp.retry_after }),
        ),
        (500..=599, _) => AppError::with_detail(
            ErrorCode::JiraUnreachable,
            format!("{site} answered HTTP {status}."),
            j!({ "status": status }),
        ),
        (403 | 404, Op::IssueRead) | (404, Op::Write) => AppError::with_detail(
            ErrorCode::JiraTicketNotFound,
            "This ticket does not exist, or you cannot see it.",
            j!({ "status": status }),
        ),
        (400, Op::Search) => AppError::with_detail(
            ErrorCode::JiraJqlInvalid,
            if message.is_empty() {
                "Jira refused this JQL.".to_string()
            } else {
                message.clone()
            },
            j!({ "message": message }),
        ),
        (_, Op::Write) => AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            with_message("Jira refused the write.".to_string()),
            // `writes.rs` names the kind (`startTransition`, …); the client only knows "write".
            j!({ "kind": "write", "message": message, "status": status }),
        ),
        _ => AppError::with_detail(
            ErrorCode::JiraUnreachable,
            with_message(format!("{site} answered HTTP {status}.")),
            j!({ "status": status }),
        ),
    }
}

/// An issue id or key as a path segment: `10087`, `FRAN-27`. Anything else cannot name an issue,
/// and must not reach a URL.
fn path_segment(s: &str) -> Result<&str, AppError> {
    let ok = !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok {
        Ok(s)
    } else {
        Err(AppError::new(
            ErrorCode::JiraTicketNotFound,
            "This ticket does not exist, or you cannot see it.",
        ))
    }
}

/// Plain text → an ADF document: blank-line-separated paragraphs, single newlines as hard
/// breaks. Markdown stays literal text — Jira shows exactly what the user approved.
pub fn text_to_adf(text: &str) -> Value {
    let text = text.replace("\r\n", "\n");
    let mut content = Vec::new();
    for para in text.split("\n\n") {
        let lines: Vec<&str> = para.trim_matches('\n').split('\n').collect();
        if lines.iter().all(|l| l.trim().is_empty()) {
            continue;
        }
        let mut inline = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            if i > 0 {
                inline.push(j!({ "type": "hardBreak" }));
            }
            if !line.is_empty() {
                inline.push(j!({ "type": "text", "text": line }));
            }
        }
        content.push(j!({ "type": "paragraph", "content": inline }));
    }
    j!({ "type": "doc", "version": 1, "content": content })
}

/// Worklog `started`: `yyyy-MM-dd'T'HH:mm:ss.SSSZ`, in UTC (`+0000`).
pub fn worklog_started(ms: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms)
        .unwrap_or_default()
        .format("%Y-%m-%dT%H:%M:%S%.3f%z")
        .to_string()
}

/// The fixed worklog comment (research `requests/worklog_create.json`).
pub const WORKLOG_COMMENT: &str = "Session Francois";

// ---------- the client ----------

pub struct RestClient {
    http: Box<dyn Http>,
    creds: Arc<CredentialSlot>,
}

impl RestClient {
    pub fn new(http: Box<dyn Http>, creds: Arc<CredentialSlot>) -> Self {
        RestClient { http, creds }
    }

    /// `jira_connect`'s probe: the candidate credentials, before anything is saved (FR-3b).
    pub fn probe_with(http: &dyn Http, creds: Credentials) -> Result<Whoami, AppError> {
        let slot = CredentialSlot::default();
        slot.set(Some(creds));
        RestClientRef { http, creds: &slot }.whoami()
    }

    fn as_ref(&self) -> RestClientRef<'_> {
        RestClientRef {
            http: self.http.as_ref(),
            creds: &self.creds,
        }
    }
}

/// The client's logic over borrowed parts, so a probe can run on candidate credentials without
/// touching the shared slot.
struct RestClientRef<'a> {
    http: &'a dyn Http,
    creds: &'a CredentialSlot,
}

impl RestClientRef<'_> {
    /// One request; `Ok` is a 2xx response within the cap.
    fn send(
        &self,
        op: Op,
        method: &'static str,
        path: &str,
        body: Option<Value>,
    ) -> Result<HttpResponse, AppError> {
        let creds = self.creds.get().ok_or_else(not_connected_no_token)?;
        let req = HttpRequest {
            method,
            url: api_url(&creds.site, path),
            authorization: basic_auth(&creds),
            body,
        };
        let resp = self
            .http
            .send(&req)
            .map_err(|TransportFailure(why)| unreachable(&creds.site, why))?;
        if !(200..300).contains(&resp.status) {
            return Err(classify(op, &creds.site, &resp));
        }
        if resp.capped {
            return Err(AppError::with_detail(
                ErrorCode::JiraOutputInvalid,
                "Jira's answer was larger than Francois reads (4 MiB).",
                j!({ "field": "body" }),
            ));
        }
        Ok(resp)
    }

    fn get(&self, op: Op, path: &str) -> Result<Value, AppError> {
        parse(&self.send(op, "GET", path, None)?.body)
    }

    fn whoami(&self) -> Result<Whoami, AppError> {
        let v = self.get(Op::Whoami, "/myself")?;
        let account_id = v
            .get("accountId")
            .and_then(Value::as_str)
            .ok_or_else(|| json::invalid("accountId"))?;
        let display_name = v
            .get("displayName")
            .and_then(Value::as_str)
            .unwrap_or(account_id);
        Ok(Whoami {
            site: self.creds.get().map(|c| c.site),
            user: Some(UserRef {
                account_id: account_id.to_string(),
                display_name: display_name.to_string(),
            }),
        })
    }
}

fn parse(bytes: &[u8]) -> Result<Value, AppError> {
    serde_json::from_slice(bytes).map_err(|_| json::invalid("body"))
}

fn is_last(v: &Value, got: usize) -> bool {
    v.get("isLast")
        .and_then(Value::as_bool)
        .unwrap_or(got < PAGE_SIZE)
}

impl JiraClient for RestClient {
    fn whoami(&self) -> Result<Whoami, AppError> {
        self.as_ref().whoami()
    }

    fn projects(&self) -> Result<Vec<JiraProjectRef>, AppError> {
        let c = self.as_ref();
        let mut all = Vec::new();
        for page in 0..MAX_PAGES {
            let v = c.get(
                Op::Projects,
                &format!(
                    "/project/search?orderBy=key&maxResults={PAGE_SIZE}&startAt={}",
                    page * PAGE_SIZE
                ),
            )?;
            let got = json::projects(&v)?;
            let n = got.len();
            all.extend(got);
            if n == 0 || is_last(&v, n) {
                break;
            }
        }
        Ok(all)
    }

    fn search(&self, jql: &str, max: u32) -> Result<SearchPage, AppError> {
        let body = j!({
            "jql": jql,
            "maxResults": max.clamp(1, SEARCH_PAGE_MAX),
            "fields": SEARCH_FIELDS,
        });
        let resp = self
            .as_ref()
            .send(Op::Search, "POST", "/search/jql", Some(body))?;
        json::search_page(&parse(&resp.body)?)
    }

    fn issue(&self, id_or_key: &str) -> Result<Issue, AppError> {
        let k = path_segment(id_or_key)?;
        json::issue(
            &self
                .as_ref()
                .get(Op::IssueRead, &format!("/issue/{k}?fields=*all"))?,
        )
    }

    fn comments(&self, id: &str, max: u32) -> Result<Vec<Comment>, AppError> {
        let k = path_segment(id)?;
        let v = self.as_ref().get(
            Op::IssueRead,
            &format!(
                "/issue/{k}/comment?orderBy=-created&maxResults={}",
                max.max(1)
            ),
        )?;
        let mut all = json::comments(&v)?;
        all.sort_by_key(|c| c.created_at);
        let skip = all.len().saturating_sub(max as usize);
        Ok(all.split_off(skip))
    }

    fn transitions(&self, id: &str) -> Result<Vec<Transition>, AppError> {
        let k = path_segment(id)?;
        json::transitions(
            &self
                .as_ref()
                .get(Op::IssueRead, &format!("/issue/{k}/transitions"))?,
        )
    }

    fn transition(&self, id: &str, transition_id: &str) -> Result<(), AppError> {
        let k = path_segment(id)?;
        if transition_id.is_empty() || !transition_id.bytes().all(|b| b.is_ascii_digit()) {
            return Err(AppError::with_detail(
                ErrorCode::JiraWriteFailed,
                "Jira offered no usable transition.",
                j!({ "kind": "write", "message": "" }),
            ));
        }
        self.as_ref().send(
            Op::Write,
            "POST",
            &format!("/issue/{k}/transitions"),
            Some(j!({ "transition": { "id": transition_id } })),
        )?;
        Ok(())
    }

    fn add_comment(&self, id: &str, body: &str) -> Result<(), AppError> {
        let k = path_segment(id)?;
        self.as_ref().send(
            Op::Write,
            "POST",
            &format!("/issue/{k}/comment"),
            Some(j!({ "body": text_to_adf(body) })),
        )?;
        Ok(())
    }

    fn add_worklog(&self, id: &str, seconds: u64, started: i64) -> Result<(), AppError> {
        let k = path_segment(id)?;
        self.as_ref().send(
            Op::Write,
            "POST",
            &format!("/issue/{k}/worklog"),
            Some(j!({
                "timeSpentSeconds": seconds,
                "started": worklog_started(started),
                "comment": text_to_adf(WORKLOG_COMMENT),
            })),
        )?;
        Ok(())
    }

    fn changelog(&self, id: &str, since: i64) -> Result<Vec<ChangelogEntry>, AppError> {
        let k = path_segment(id)?;
        let c = self.as_ref();
        let mut out = Vec::new();
        for page in 0..MAX_PAGES {
            let v = c.get(
                Op::IssueRead,
                &format!(
                    "/issue/{k}/changelog?maxResults={PAGE_SIZE}&startAt={}",
                    page * PAGE_SIZE
                ),
            )?;
            let values = v
                .get("values")
                .and_then(Value::as_array)
                .ok_or_else(|| json::invalid("values"))?;
            for h in values {
                let Some(at) = h
                    .get("created")
                    .and_then(Value::as_str)
                    .and_then(json::parse_time)
                else {
                    continue;
                };
                if at < since {
                    continue;
                }
                let author = json::user(h.get("author")).filter(|u| !u.account_id.is_empty());
                for item in h
                    .get("items")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    let s = |key: &str| item.get(key).and_then(Value::as_str).map(str::to_string);
                    if let Some(field) = s("field") {
                        out.push(ChangelogEntry {
                            at,
                            field,
                            from: s("fromString"),
                            to: s("toString"),
                            author: author.clone(),
                        });
                    }
                }
            }
            if values.is_empty() || is_last(&v, values.len()) {
                break;
            }
        }
        out.sort_by_key(|e| e.at);
        Ok(out)
    }
}

#[cfg(test)]
#[path = "rest_tests.rs"]
mod tests;
