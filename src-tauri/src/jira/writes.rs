//! FR-30: the only module that calls a `JiraClient` write method — enforced by
//! `tests::no_other_core_path_calls_a_write_method`. The four user-facing writes are the start
//! transition (`jira_start`, JI-4) and the three hand-back writes (`jira_hand_back`, JI-8):
//! transition to the hand-back status, the summary comment, the worklog.
//!
//! Every write is decided here, in the core, before any client call: Jira turned off or the
//! write's Settings switch off ⇒ `skipped / disabled`; the ticket's project no longer mapped ⇒
//! `skipped / notMapped`; a transition with no status picked ⇒ `skipped / noStatus`. The UI hides
//! or disables these too, but a click never bypasses them (FRAN-35 *dans le core*).
//!
//! FR-33, never guessed: the target is the status name saved in Settings, matched by name
//! (case-insensitively) against the transitions the workflow offers from the issue's current
//! status. No match ⇒ `skipped / notInWorkflow`; already there ⇒ `skipped / already` (which is
//! also what makes a retried transition idempotent). The matched transition's **id** is what is
//! posted (REST v3, FRAN-29 L8), so the preview (`status.rs`) and the write resolve the same way;
//! a transitions list that cannot be read fails the write rather than guessing.

use super::client::{Issue, JiraClient};
use super::{project_of, JiraSettings, JiraWriteKind, JiraWriteResult, WriteOutcome, WriteReason};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;

/// FR-34: the comment body is at most 16 KiB.
pub const COMMENT_MAX_BYTES: usize = 16 * 1024;
/// FR-35: a worklog under a minute is refused.
pub const WORKLOG_MIN_SECONDS: u64 = 60;

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

fn result(
    kind: JiraWriteKind,
    outcome: WriteOutcome,
    reason: Option<WriteReason>,
    error: Option<AppError>,
    at: i64,
) -> JiraWriteResult {
    JiraWriteResult {
        kind,
        outcome,
        reason,
        error,
        at,
    }
}

fn done(kind: JiraWriteKind, at: i64) -> JiraWriteResult {
    result(kind, WriteOutcome::Done, None, None, at)
}

fn skipped(kind: JiraWriteKind, reason: WriteReason, at: i64) -> JiraWriteResult {
    result(kind, WriteOutcome::Skipped, Some(reason), None, at)
}

fn kind_name(kind: JiraWriteKind) -> &'static str {
    match kind {
        JiraWriteKind::StartTransition => "startTransition",
        JiraWriteKind::HandBackTransition => "handBackTransition",
        JiraWriteKind::HandBackComment => "handBackComment",
        JiraWriteKind::Worklog => "worklog",
        JiraWriteKind::MirrorTransition => "mirrorTransition",
        JiraWriteKind::MirrorComment => "mirrorComment",
    }
}

fn failed(kind: JiraWriteKind, e: AppError, at: i64) -> JiraWriteResult {
    // FR-30: a write failure is `JIRA_WRITE_FAILED { kind, message }` unless the transport
    // already classified it (unreachable, signed out…), which the line wants verbatim.
    let error = match e.code {
        ErrorCode::JiraUnreachable
        | ErrorCode::JiraNotConnected
        | ErrorCode::JiraTicketNotFound
        | ErrorCode::JiraCohorteReading => e,
        // The client only knows "a write"; this line knows which one.
        ErrorCode::JiraWriteFailed => {
            let message = e
                .detail
                .as_ref()
                .and_then(|d| d.get("message"))
                .cloned()
                .unwrap_or_else(|| json!(e.message));
            AppError::with_detail(
                ErrorCode::JiraWriteFailed,
                e.message,
                json!({ "kind": kind_name(kind), "message": message }),
            )
        }
        _ => AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            "Jira refused the write.",
            json!({ "kind": kind_name(kind), "message": e.message }),
        ),
    };
    result(kind, WriteOutcome::Failed, None, Some(error), at)
}

/// The gate every write passes before any client call, in this order: Jira off / switch off ⇒
/// `disabled`, the ticket's project unmapped ⇒ `notMapped` (§7 *mapping removed after start*).
fn gate(
    kind: JiraWriteKind,
    settings: &JiraSettings,
    issue_key: &str,
    switch: bool,
    at: i64,
) -> Option<JiraWriteResult> {
    if !settings.enabled || !switch {
        return Some(skipped(kind, WriteReason::Disabled, at));
    }
    if settings.project_for(project_of(issue_key)).is_none() {
        return Some(skipped(kind, WriteReason::NotMapped, at));
    }
    None
}

/// §7 *moved*: every write targets the issue id, and the issue may have moved to another
/// project since the session was started (or the webview paired an id with a key it does not
/// belong to). Read the issue the id names and gate on ITS project — a stored key is never
/// trusted for the mapping. A ticket that cannot be read (deleted, no access) fails the line.
fn live_issue(
    kind: JiraWriteKind,
    client: &dyn JiraClient,
    settings: &JiraSettings,
    issue_id: &str,
    at: i64,
) -> Result<Issue, Box<JiraWriteResult>> {
    let issue = client
        .issue(issue_id)
        .map_err(|e| Box::new(failed(kind, e, at)))?;
    if settings.project_for(&issue.project_key).is_none() {
        return Err(Box::new(skipped(kind, WriteReason::NotMapped, at)));
    }
    Ok(issue)
}

/// FR-33 for either transition: read the current status, resolve the saved name against the
/// offered transitions, move. `target` is already gated and non-empty.
fn transition_to(
    kind: JiraWriteKind,
    client: &dyn JiraClient,
    settings: &JiraSettings,
    issue_id: &str,
    target: &str,
    at: i64,
) -> JiraWriteResult {
    let current = match live_issue(kind, client, settings, issue_id, at) {
        Ok(issue) => issue.status.name,
        Err(r) => return *r,
    };
    if same(&current, target) {
        return skipped(kind, WriteReason::Already, at);
    }
    let transition_id = match client.transitions(issue_id) {
        Ok(offered) => match offered.iter().find(|t| same(&t.to.name, target)) {
            Some(t) => t.id.clone(),
            None => return skipped(kind, WriteReason::NotInWorkflow, at),
        },
        Err(e) => return failed(kind, e, at),
    };
    match client.transition(issue_id, &transition_id) {
        Ok(()) => done(kind, at),
        Err(e) => failed(kind, e, at),
    }
}

fn picked(status: Option<&str>) -> Option<&str> {
    status.map(str::trim).filter(|s| !s.is_empty())
}

/// FR-18 step 3 / FR-31. `ticked` is the modal's per-ticket switch. Disabled (Jira turned off,
/// the Settings switch off, or unticked) and no status picked are decided before any call.
/// `jira_start` validated the key's mapping; the issue the id names is checked again here.
pub fn start_transition(
    client: &dyn JiraClient,
    settings: &JiraSettings,
    issue_id: &str,
    ticked: bool,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::StartTransition;
    if !settings.enabled || !settings.writes.start_transition || !ticked {
        return skipped(kind, WriteReason::Disabled, now);
    }
    let Some(target) = picked(settings.writes.start_status.as_deref()) else {
        return skipped(kind, WriteReason::NoStatus, now);
    };
    transition_to(kind, client, settings, issue_id, target, now)
}

/// The ticket a hand back writes to: Jira's stable id (every write targets it, FR-19) and the
/// key the session carries (its project prefix decides `notMapped`).
#[derive(Clone, Debug, PartialEq)]
pub struct Target<'a> {
    pub issue_id: &'a str,
    pub issue_key: &'a str,
}

/// FR-32.
pub fn hand_back_transition(
    client: &dyn JiraClient,
    settings: &JiraSettings,
    target: &Target,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::HandBackTransition;
    if let Some(r) = gate(
        kind,
        settings,
        target.issue_key,
        settings.writes.hand_back_transition,
        now,
    ) {
        return r;
    }
    let Some(status) = picked(settings.writes.hand_back_status.as_deref()) else {
        return skipped(kind, WriteReason::NoStatus, now);
    };
    transition_to(kind, client, settings, target.issue_id, status, now)
}

/// FR-34. `body` is posted byte for byte: the modal composes the PR link into the text it shows
/// (build note JI-8/2), so what the user read is what Jira receives.
pub fn comment(
    client: &dyn JiraClient,
    settings: &JiraSettings,
    target: &Target,
    body: &str,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::HandBackComment;
    if let Some(r) = gate(
        kind,
        settings,
        target.issue_key,
        settings.writes.hand_back_comment,
        now,
    ) {
        return r;
    }
    if let Err(r) = live_issue(kind, client, settings, target.issue_id, now) {
        return *r;
    }
    match client.add_comment(target.issue_id, body) {
        Ok(()) => done(kind, now),
        Err(e) => failed(kind, e, now),
    }
}

/// FR-35. The work is logged as ending now.
pub fn worklog(
    client: &dyn JiraClient,
    settings: &JiraSettings,
    target: &Target,
    seconds: u64,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::Worklog;
    if let Some(r) = gate(
        kind,
        settings,
        target.issue_key,
        settings.writes.worklog,
        now,
    ) {
        return r;
    }
    if let Err(r) = live_issue(kind, client, settings, target.issue_id, now) {
        return *r;
    }
    let started = now.saturating_sub((seconds as i64).saturating_mul(1000));
    match client.add_worklog(target.issue_id, seconds, started) {
        Ok(()) => done(kind, now),
        Err(e) => failed(kind, e, now),
    }
}

/// contract `JiraHandBackInput` minus the ids: each line present only if ticked (FR-36).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct HandBackLines {
    pub transition: bool,
    pub comment: Option<String>,
    pub worklog_seconds: Option<u64>,
}

fn invalid(field: &str, message: &str) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": field }))
}

/// `INVALID_INPUT { field }` for a line the core would refuse anyway — checked before any write
/// so a bad line never leaves the others half-run.
pub fn validate(lines: &HandBackLines) -> Result<(), AppError> {
    if let Some(body) = &lines.comment {
        if body.trim().is_empty() {
            return Err(invalid("comment.body", "The comment is empty."));
        }
        if body.len() > COMMENT_MAX_BYTES {
            return Err(invalid("comment.body", "The comment is over 16 KiB."));
        }
    }
    if let Some(s) = lines.worklog_seconds {
        if s < WORKLOG_MIN_SECONDS {
            return Err(invalid(
                "worklog.seconds",
                "A worklog is at least one minute.",
            ));
        }
    }
    Ok(())
}

/// jira-cohorte-bridge FR-10: cohorte drives the ticket, so each requested hand-back line is
/// `skipped / cohorte` — decided before any client call, in the same fixed order.
pub fn hand_back_skipped_for_cohorte(lines: &HandBackLines, now: i64) -> Vec<JiraWriteResult> {
    let mut out = Vec::new();
    if lines.transition {
        out.push(skipped(
            JiraWriteKind::HandBackTransition,
            WriteReason::Cohorte,
            now,
        ));
    }
    if lines.comment.is_some() {
        out.push(skipped(
            JiraWriteKind::HandBackComment,
            WriteReason::Cohorte,
            now,
        ));
    }
    if lines.worklog_seconds.is_some() {
        out.push(skipped(JiraWriteKind::Worklog, WriteReason::Cohorte, now));
    }
    out
}

/// jira-cohorte-bridge FR-10: the start write when whether cohorte drives the ticket is not
/// known yet — failed (retryable), never written.
pub fn start_failed(e: AppError, now: i64) -> JiraWriteResult {
    failed(JiraWriteKind::StartTransition, e, now)
}

/// jira-cohorte-bridge FR-10 for the start write.
pub fn start_skipped_for_cohorte(now: i64) -> JiraWriteResult {
    skipped(JiraWriteKind::StartTransition, WriteReason::Cohorte, now)
}

/// FR-36 lines 2–4, in this fixed order: transition, comment, worklog. A line not present is not
/// run and has no result; a failed line never stops the next, and nothing is rolled back. Retry
/// is this same call with the one line (a done transition then reads `already`).
pub fn hand_back(
    client: &dyn JiraClient,
    settings: &JiraSettings,
    target: &Target,
    lines: &HandBackLines,
    now: i64,
) -> Vec<JiraWriteResult> {
    let mut out = Vec::new();
    if lines.transition {
        out.push(hand_back_transition(client, settings, target, now));
    }
    if let Some(body) = &lines.comment {
        out.push(comment(client, settings, target, body, now));
    }
    if let Some(seconds) = lines.worklog_seconds {
        out.push(worklog(client, settings, target, seconds, now));
    }
    out
}

// ---------- jira-cohorte-bridge JI-10 (FRAN-37): the mirror's writes ----------

/// How many of the newest comments the mirror reads before posting (the duplicate check).
pub const MIRROR_COMMENT_LOOKBACK: u32 = 100;

/// FR-14 for the mirror. `current` is the status the caller just read from the issue; `ahead`
/// says it already maps to a later stage group than `target`'s (decided by `mirror.rs` from the
/// saved table). Same status ⇒ `already`; ahead ⇒ `backward` (never moved back); no transition
/// reaching `target` ⇒ `notInWorkflow` (never guessed); else the matched transition's id.
pub fn mirror_transition(
    client: &dyn JiraClient,
    issue_id: &str,
    current: &str,
    target: &str,
    ahead: bool,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::MirrorTransition;
    if same(current, target) {
        return skipped(kind, WriteReason::Already, now);
    }
    if ahead {
        return skipped(kind, WriteReason::Backward, now);
    }
    let transition_id = match client.transitions(issue_id) {
        Ok(offered) => match offered.iter().find(|t| same(&t.to.name, target)) {
            Some(t) => t.id.clone(),
            None => return skipped(kind, WriteReason::NotInWorkflow, now),
        },
        Err(e) => return failed(kind, e, now),
    };
    match client.transition(issue_id, &transition_id) {
        Ok(()) => done(kind, now),
        Err(e) => failed(kind, e, now),
    }
}

/// A comment's text without its whitespace — what the duplicate check compares, so ADF's
/// paragraphs and hard breaks read back equal to the `\n`s that were posted.
fn folded(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// FR-15 for the mirror: post `body` unless an identical comment is already on the issue
/// (`skipped / already`) — the check before the write that keeps two windows or two machines
/// mirroring the same ticket from commenting twice. A comments list that cannot be read fails
/// the write rather than risking the duplicate.
pub fn mirror_comment(
    client: &dyn JiraClient,
    issue_id: &str,
    body: &str,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::MirrorComment;
    let want = folded(body);
    match client.comments(issue_id, MIRROR_COMMENT_LOOKBACK) {
        Ok(existing) => {
            if existing
                .iter()
                .any(|c| folded(&super::adf::to_text(&c.body)) == want)
            {
                return skipped(kind, WriteReason::Already, now);
            }
        }
        Err(e) => return failed(kind, e, now),
    }
    match client.add_comment(issue_id, body) {
        Ok(()) => done(kind, now),
        Err(e) => failed(kind, e, now),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::fake::FakeClient;
    use crate::jira::client::{Issue, Status, Transition};
    use crate::jira::{JiraProjectMapping, StatusCategory};
    use serde_json::{Map, Value};
    use std::collections::HashMap;

    fn status(name: &str) -> Status {
        Status {
            name: name.into(),
            category: StatusCategory::InProgress,
        }
    }

    fn issue(current: &str) -> Issue {
        Issue {
            id: "10042".into(),
            key: "ORB-412".into(),
            url: String::new(),
            summary: String::new(),
            type_name: "Bug".into(),
            status: status(current),
            priority: None,
            project_key: "ORB".into(),
            reporter: None,
            created_at: None,
            description: Value::Null,
            sprint: None,
            points: None,
            fields: Map::new(),
        }
    }

    fn fake(current: &str, offered: Option<&[&str]>) -> FakeClient {
        FakeClient {
            issues: HashMap::from([("10042".to_string(), issue(current))]),
            transitions: offered.map(|names| {
                HashMap::from([(
                    "10042".to_string(),
                    names
                        .iter()
                        .map(|n| Transition {
                            id: format!("to-{n}"),
                            name: (*n).into(),
                            to: status(n),
                        })
                        .collect(),
                )])
            }),
            ..FakeClient::default()
        }
    }

    /// Mapped ORB (the fake issue's project), start status picked.
    fn settings(status: Option<&str>) -> JiraSettings {
        let mut s = JiraSettings {
            mappings: vec![JiraProjectMapping {
                jira_project_key: "ORB".into(),
                project_id: "p1".into(),
                base_branch: None,
            }],
            ..JiraSettings::default()
        };
        s.writes.start_status = status.map(String::from);
        s
    }

    /// Mapped ORB, hand-back status picked, every hand-back switch on (worklog is off by default).
    fn hb_settings(status: Option<&str>) -> JiraSettings {
        let mut s = JiraSettings {
            mappings: vec![JiraProjectMapping {
                jira_project_key: "ORB".into(),
                project_id: "p1".into(),
                base_branch: None,
            }],
            ..JiraSettings::default()
        };
        s.writes.hand_back_status = status.map(String::from);
        s.writes.worklog = true;
        s
    }

    const T: Target = Target {
        issue_id: "10042",
        issue_key: "ORB-412",
    };

    fn all_lines() -> HandBackLines {
        HandBackLines {
            transition: true,
            comment: Some("Fixed.\nPull request: https://x/pr/1".into()),
            worklog_seconds: Some(3900),
        }
    }

    fn writes(f: &FakeClient) -> Vec<String> {
        f.calls()
            .into_iter()
            .filter(|c| {
                c.starts_with("transition ")
                    || c.starts_with("add_comment")
                    || c.starts_with("add_worklog")
            })
            .collect()
    }

    // ---- start transition (JI-4) ----

    #[test]
    fn disabled_unticked_or_no_status_is_skipped_without_calling_jira() {
        let f = fake("To Do", Some(&["In Progress"]));
        let off = JiraSettings {
            enabled: false,
            ..settings(Some("In Progress"))
        };
        let mut switch_off = settings(Some("In Progress"));
        switch_off.writes.start_transition = false;
        for (s, ticked, reason) in [
            (&off, true, WriteReason::Disabled),
            (&switch_off, true, WriteReason::Disabled),
            (&settings(Some("In Progress")), false, WriteReason::Disabled),
            (&settings(None), true, WriteReason::NoStatus),
            (&settings(Some("  ")), true, WriteReason::NoStatus),
        ] {
            let r = start_transition(&f, s, "10042", ticked, 7);
            assert_eq!(r.outcome, WriteOutcome::Skipped);
            assert_eq!(r.reason, Some(reason));
            assert_eq!(r.at, 7);
        }
        assert!(f.calls().is_empty(), "{:?}", f.calls());
    }

    #[test]
    fn the_saved_status_is_matched_by_name_and_written_to_the_issue_id() {
        let f = fake("To Do", Some(&["Done", "in progress"]));
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.outcome, WriteOutcome::Done);
        assert_eq!(r.kind, JiraWriteKind::StartTransition);
        assert_eq!(
            f.calls().last().map(String::as_str),
            Some("transition 10042 to-in progress")
        );
    }

    #[test]
    fn a_status_the_workflow_lacks_is_skipped_never_substituted() {
        let f = fake("To Do", Some(&["Done", "In Review"]));
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.reason, Some(WriteReason::NotInWorkflow));
        assert!(writes(&f).is_empty());
    }

    #[test]
    fn already_in_the_target_status_is_skipped() {
        let f = fake("IN PROGRESS", Some(&["Done"]));
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.reason, Some(WriteReason::Already));
        assert!(writes(&f).is_empty());
    }

    #[test]
    fn an_unreadable_transitions_list_fails_the_write_and_never_guesses() {
        let f = fake("To Do", None);
        let r = start_transition(&f, &settings(Some("En cours")), "10042", true, 1);
        assert_eq!(r.outcome, WriteOutcome::Failed);
        assert!(writes(&f).is_empty());
    }

    #[test]
    fn a_refused_transition_names_its_write_kind() {
        let f = FakeClient {
            transition_error: Some(AppError::with_detail(
                ErrorCode::JiraWriteFailed,
                "Jira refused the write. Field required.",
                json!({ "kind": "write", "message": "Field required." }),
            )),
            ..fake("To Do", Some(&["En cours"]))
        };
        let r = start_transition(&f, &settings(Some("En cours")), "10042", true, 1);
        let e = r.error.unwrap();
        assert_eq!(e.code, ErrorCode::JiraWriteFailed);
        assert_eq!(
            e.detail.unwrap(),
            json!({ "kind": "startTransition", "message": "Field required." })
        );
    }

    /// The goal of FRAN-29 L8: through the real `RestClient`, the start transition POSTs the
    /// transition id the workflow offers for the saved status name (research fixtures).
    #[test]
    fn over_rest_the_start_transition_posts_the_offered_transition_id() {
        use crate::jira::credentials::{CredentialSlot, Credentials};
        use crate::jira::rest::{Http, HttpRequest, HttpResponse, RestClient, TransportFailure};
        use std::sync::{Arc, Mutex};
        let fixture = |p: &str| {
            std::fs::read(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("tests/fixtures/jira/rest")
                    .join(p),
            )
            .unwrap()
        };
        struct Replay(
            Mutex<Vec<HttpResponse>>,
            Arc<Mutex<Vec<(String, Option<serde_json::Value>)>>>,
        );
        impl Http for Replay {
            fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
                self.1
                    .lock()
                    .unwrap()
                    .push((format!("{} {}", req.method, req.url), req.body.clone()));
                Ok(self.0.lock().unwrap().remove(0))
            }
        }
        let resp = |status, body: Vec<u8>| HttpResponse {
            status,
            body,
            ..Default::default()
        };
        let seen = Arc::new(Mutex::new(Vec::new()));
        let http = Replay(
            Mutex::new(vec![
                resp(200, fixture("issue_FRAN-27.json")),
                resp(200, fixture("transitions_FRAN-27.json")),
                resp(204, Vec::new()),
            ]),
            seen.clone(),
        );
        let slot = Arc::new(CredentialSlot::default());
        slot.set(
            Some(Credentials {
                site: "thebidouilleagency.atlassian.net".into(),
                email: "me@example.com".into(),
                token: "t".into(),
            }),
            None,
        );
        let client = RestClient::new(Box::new(http), slot);
        // The fixture issue lives in FRAN: the write is gated on the live issue's project.
        let mut s = settings(Some("en cours"));
        s.mappings[0].jira_project_key = "FRAN".into();
        let r = start_transition(&client, &s, "10087", true, 1);
        assert_eq!(r.outcome, WriteOutcome::Done, "{r:?}");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(
            seen[2],
            (
                "POST https://thebidouilleagency.atlassian.net/rest/api/3/issue/10087/transitions"
                    .to_string(),
                Some(json!({ "transition": { "id": "21" } }))
            )
        );
    }

    #[test]
    fn jira_unreachable_comes_back_as_a_failed_result_not_an_error() {
        let f = FakeClient {
            issue_error: Some(AppError::new(ErrorCode::JiraUnreachable, "offline")),
            ..FakeClient::default()
        };
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.outcome, WriteOutcome::Failed);
        assert_eq!(r.error.unwrap().code, ErrorCode::JiraUnreachable);
    }

    #[test]
    fn the_result_serialises_in_the_contract_shape() {
        let v = serde_json::to_value(skipped(
            JiraWriteKind::StartTransition,
            WriteReason::NoStatus,
            3,
        ))
        .unwrap();
        assert_eq!(
            v,
            json!({"kind": "startTransition", "outcome": "skipped", "reason": "noStatus", "at": 3})
        );
    }

    // ---- hand back (JI-8) ----

    #[test]
    fn a_switch_off_in_settings_refuses_the_write_in_the_core() {
        let f = fake("In Progress", Some(&["In Review"]));
        let mut s = hb_settings(Some("In Review"));
        s.writes.hand_back_transition = false;
        s.writes.hand_back_comment = false;
        s.writes.worklog = false;
        let out = hand_back(&f, &s, &T, &all_lines(), 5);
        assert_eq!(out.len(), 3);
        for r in &out {
            assert_eq!(r.outcome, WriteOutcome::Skipped);
            assert_eq!(r.reason, Some(WriteReason::Disabled));
        }
        assert!(f.calls().is_empty(), "{:?}", f.calls());
    }

    #[test]
    fn jira_turned_off_refuses_every_hand_back_write() {
        let f = fake("In Progress", Some(&["In Review"]));
        let s = JiraSettings {
            enabled: false,
            ..hb_settings(Some("In Review"))
        };
        let out = hand_back(&f, &s, &T, &all_lines(), 5);
        assert!(out.iter().all(|r| r.reason == Some(WriteReason::Disabled)));
        assert!(f.calls().is_empty());
    }

    #[test]
    fn a_mapping_removed_after_start_skips_every_write_as_not_mapped() {
        let f = fake("In Progress", Some(&["In Review"]));
        let mut s = hb_settings(Some("In Review"));
        s.mappings.clear();
        let out = hand_back(&f, &s, &T, &all_lines(), 5);
        assert!(out.iter().all(|r| r.reason == Some(WriteReason::NotMapped)));
        assert!(f.calls().is_empty());
    }

    /// §7 *moved*: the session's key stays ORB-412, but the issue it targets by id now lives in
    /// SEC, which is unmapped — the live project decides, not the stored key.
    fn moved_to_sec(current: &str, offered: Option<&[&str]>) -> FakeClient {
        let mut f = fake(current, offered);
        let moved = f.issues.get_mut("10042").unwrap();
        moved.key = "SEC-9".into();
        moved.project_key = "SEC".into();
        f
    }

    #[test]
    fn a_ticket_moved_to_an_unmapped_project_gets_no_hand_back_write() {
        let f = moved_to_sec("In Progress", Some(&["In Review"]));
        let out = hand_back(&f, &hb_settings(Some("In Review")), &T, &all_lines(), 5);
        assert_eq!(out.len(), 3);
        for r in &out {
            assert_eq!(r.outcome, WriteOutcome::Skipped, "{r:?}");
            assert_eq!(r.reason, Some(WriteReason::NotMapped), "{r:?}");
        }
        assert!(writes(&f).is_empty(), "{:?}", f.calls());
    }

    #[test]
    fn a_start_on_an_issue_of_an_unmapped_project_is_not_mapped() {
        // jira_start trusts the webview's id/key pair: the id is checked against Jira here.
        let f = moved_to_sec("To Do", Some(&["In Progress"]));
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.outcome, WriteOutcome::Skipped);
        assert_eq!(r.reason, Some(WriteReason::NotMapped));
        assert!(writes(&f).is_empty(), "{:?}", f.calls());
    }

    #[test]
    fn no_hand_back_status_picked_is_no_status() {
        let f = fake("In Progress", Some(&["In Review"]));
        let r = hand_back_transition(&f, &hb_settings(None), &T, 1);
        assert_eq!(r.reason, Some(WriteReason::NoStatus));
        assert_eq!(r.kind, JiraWriteKind::HandBackTransition);
        assert!(f.calls().is_empty());
    }

    #[test]
    fn a_hand_back_status_absent_from_the_workflow_is_skipped() {
        let f = fake("In Progress", Some(&["Done", "Blocked"]));
        let r = hand_back_transition(&f, &hb_settings(Some("In Review")), &T, 1);
        assert_eq!(r.outcome, WriteOutcome::Skipped);
        assert_eq!(r.reason, Some(WriteReason::NotInWorkflow));
        assert!(writes(&f).is_empty());
    }

    #[test]
    fn a_transition_already_done_is_idempotent_on_retry() {
        // First run: In Progress → In Review.
        let f = fake("In Progress", Some(&["In Review"]));
        let r = hand_back_transition(&f, &hb_settings(Some("In Review")), &T, 1);
        assert_eq!(r.outcome, WriteOutcome::Done);
        assert_eq!(writes(&f), vec!["transition 10042 to-In Review"]);
        // Retry once Jira reads In Review: skipped/already, nothing written again.
        let again = fake("in review", Some(&["Done"]));
        let r = hand_back_transition(&again, &hb_settings(Some("In Review")), &T, 2);
        assert_eq!(r.outcome, WriteOutcome::Skipped);
        assert_eq!(r.reason, Some(WriteReason::Already));
        assert!(writes(&again).is_empty());
    }

    #[test]
    fn lines_run_in_order_transition_comment_worklog() {
        let f = fake("In Progress", Some(&["In Review"]));
        let out = hand_back(&f, &hb_settings(Some("In Review")), &T, &all_lines(), 9);
        let kinds: Vec<_> = out.iter().map(|r| r.kind).collect();
        assert_eq!(
            kinds,
            vec![
                JiraWriteKind::HandBackTransition,
                JiraWriteKind::HandBackComment,
                JiraWriteKind::Worklog
            ]
        );
        assert!(out
            .iter()
            .all(|r| r.outcome == WriteOutcome::Done && r.at == 9));
        assert_eq!(
            writes(&f),
            vec![
                "transition 10042 to-In Review",
                "add_comment 10042",
                "add_worklog 10042 3900"
            ]
        );
    }

    #[test]
    fn a_line_not_present_is_not_sent_and_has_no_result() {
        let f = fake("In Progress", Some(&["In Review"]));
        let lines = HandBackLines {
            transition: false,
            comment: Some("Only this.".into()),
            worklog_seconds: None,
        };
        let out = hand_back(&f, &hb_settings(Some("In Review")), &T, &lines, 1);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].kind, JiraWriteKind::HandBackComment);
        assert_eq!(writes(&f), vec!["add_comment 10042"]);
        assert!(hand_back(&f, &hb_settings(None), &T, &HandBackLines::default(), 1).is_empty());
    }

    #[test]
    fn a_failed_line_does_not_stop_the_next() {
        let f = FakeClient {
            transition_error: Some(AppError::new(ErrorCode::JiraUnreachable, "offline")),
            comment_error: Some(AppError::new(ErrorCode::Internal, "boom")),
            ..fake("In Progress", Some(&["In Review"]))
        };
        let out = hand_back(&f, &hb_settings(Some("In Review")), &T, &all_lines(), 1);
        assert_eq!(out[0].outcome, WriteOutcome::Failed);
        assert_eq!(
            out[0].error.as_ref().unwrap().code,
            ErrorCode::JiraUnreachable
        );
        assert_eq!(out[1].outcome, WriteOutcome::Failed);
        let e = out[1].error.as_ref().unwrap();
        assert_eq!(e.code, ErrorCode::JiraWriteFailed);
        assert_eq!(e.detail.as_ref().unwrap()["kind"], "handBackComment");
        assert_eq!(out[2].outcome, WriteOutcome::Done);
    }

    #[test]
    fn a_deleted_ticket_fails_every_line_and_posts_nothing() {
        let f = FakeClient {
            issue_error: Some(AppError::new(ErrorCode::JiraTicketNotFound, "gone")),
            ..fake("In Progress", Some(&["In Review"]))
        };
        let out = hand_back(&f, &hb_settings(Some("In Review")), &T, &all_lines(), 1);
        assert_eq!(out[0].outcome, WriteOutcome::Failed);
        assert_eq!(
            out[0].error.as_ref().unwrap().code,
            ErrorCode::JiraTicketNotFound
        );
        // §7 *deleted*: every write is disabled — each line still reports, none is posted.
        assert_eq!(out.len(), 3);
        assert!(out.iter().all(|r| r.outcome == WriteOutcome::Failed));
        assert!(writes(&f).is_empty(), "{:?}", f.calls());
    }

    #[test]
    fn a_key_with_digits_or_underscore_is_gated_on_its_own_project() {
        let mut s = hb_settings(None);
        s.mappings[0].jira_project_key = "A_1".into();
        let mut f = fake("In Progress", None);
        f.issues.get_mut("10042").unwrap().project_key = "A_1".into();
        let mapped = Target {
            issue_id: "10042",
            issue_key: "A_1-7",
        };
        assert_eq!(comment(&f, &s, &mapped, "x", 1).outcome, WriteOutcome::Done);
        let unmapped = Target {
            issue_id: "10042",
            issue_key: "A_2-7",
        };
        assert_eq!(
            comment(&f, &s, &unmapped, "x", 1).reason,
            Some(WriteReason::NotMapped)
        );
    }

    #[test]
    fn the_comment_posted_is_byte_for_byte_the_one_shown() {
        let f = fake("In Progress", None);
        let shown = "  Fixed in the PR linked above.\n• Retried callbacks keep state.\n\nPull request: https://github.com/a/b/pull/7\n";
        let r = comment(&f, &hb_settings(None), &T, shown, 1);
        assert_eq!(r.outcome, WriteOutcome::Done);
        assert_eq!(*f.comment_bodies.lock().unwrap(), vec![shown.to_string()]);
    }

    #[test]
    fn the_worklog_ends_now() {
        let f = fake("In Progress", None);
        let r = worklog(&f, &hb_settings(None), &T, 120, 1_000_000);
        assert_eq!(r.outcome, WriteOutcome::Done);
        assert_eq!(writes(&f), vec!["add_worklog 10042 120"]);
    }

    #[test]
    fn validation_names_the_bad_line() {
        let field = |l: HandBackLines| {
            validate(&l).unwrap_err().detail.unwrap()["field"]
                .as_str()
                .unwrap()
                .to_string()
        };
        assert!(validate(&all_lines()).is_ok());
        assert!(validate(&HandBackLines::default()).is_ok());
        let empty = HandBackLines {
            comment: Some(" \n".into()),
            ..HandBackLines::default()
        };
        assert_eq!(field(empty), "comment.body");
        let long = HandBackLines {
            comment: Some("x".repeat(COMMENT_MAX_BYTES + 1)),
            ..HandBackLines::default()
        };
        assert_eq!(field(long), "comment.body");
        let at_cap = HandBackLines {
            comment: Some("x".repeat(COMMENT_MAX_BYTES)),
            ..HandBackLines::default()
        };
        assert!(validate(&at_cap).is_ok());
        let short = HandBackLines {
            worklog_seconds: Some(59),
            ..HandBackLines::default()
        };
        assert_eq!(field(short), "worklog.seconds");
    }

    /// FR-30: no core path besides this file calls a `JiraClient` write method. Scans every
    /// production slice of `src/` for `.transition(`, `.add_comment(`, `.add_worklog(` callers;
    /// the trait (`client.rs`) and its one implementation (`rest.rs`) only define them.
    #[test]
    fn no_other_core_path_calls_a_write_method() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let p = entry.unwrap().path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().and_then(|e| e.to_str()) == Some("rs") {
                    out.push(p);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        assert!(files.len() > 50, "{}", files.len());
        let mut offenders = Vec::new();
        for path in files {
            let rel = path
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            // `*_tests.rs` are `#[cfg(test)] #[path]` modules: test code only.
            if rel == "jira/writes.rs" || rel.ends_with("_tests.rs") {
                continue;
            }
            let src = std::fs::read_to_string(&path)
                .unwrap()
                .replace("\r\n", "\n");
            let prod = ["#[cfg(test)]\nmod ", "#[cfg(test)]\npub mod "]
                .iter()
                .filter_map(|m| src.find(m))
                .min()
                .map_or(src.as_str(), |i| &src[..i]);
            for call in [".transition(", ".add_comment(", ".add_worklog("] {
                if prod.contains(call) {
                    offenders.push(format!("{rel} calls {call}"));
                }
            }
        }
        assert!(offenders.is_empty(), "{offenders:?}");
    }

    /// jira-cohorte-bridge FR-10: a cohorte-driven ticket's writes are refused as
    /// `skipped / cohorte`, one result per requested line, and the wire says `cohorte`.
    #[test]
    fn a_cohorte_driven_ticket_skips_every_write_with_reason_cohorte() {
        let lines = HandBackLines {
            transition: true,
            comment: Some("done".into()),
            worklog_seconds: None,
        };
        let out = hand_back_skipped_for_cohorte(&lines, 9);
        assert_eq!(out.len(), 2);
        assert!(out
            .iter()
            .all(|r| r.outcome == WriteOutcome::Skipped && r.reason == Some(WriteReason::Cohorte)));
        assert_eq!(out[1].kind, JiraWriteKind::HandBackComment);
        let start = start_skipped_for_cohorte(3);
        assert_eq!(
            serde_json::to_value(&start).unwrap(),
            serde_json::json!({"kind": "startTransition", "outcome": "skipped", "reason": "cohorte", "at": 3})
        );
    }
}
