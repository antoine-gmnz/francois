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
//!
//! **Whose account** (jira-multi-account FR-46): no write is handed a client. Each asks
//! [`Routes`] for the account of its ticket and uses that one's client and statuses.

use super::client::Issue;
use super::route::{Route, Routes};
use super::{project_of, JiraWriteKind, JiraWriteResult, TicketRef, WriteOutcome, WriteReason};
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
    // jira-multi-account FR-9: whichever it becomes, the error still says whose it is.
    let connection = e
        .detail
        .as_ref()
        .and_then(|d| d.get("connectionId"))
        .cloned();
    let detail = |message: serde_json::Value| {
        let mut d = json!({ "kind": kind_name(kind), "message": message });
        if let Some(id) = connection {
            d["connectionId"] = id;
        }
        d
    };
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
            AppError::with_detail(ErrorCode::JiraWriteFailed, e.message, detail(message))
        }
        _ => AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            "Jira refused the write.",
            detail(json!(e.message)),
        ),
    };
    result(kind, WriteOutcome::Failed, None, Some(error), at)
}

/// The gate every write passes before any client call, in this order: Jira off / switch off ⇒
/// `disabled`, no account for the ticket ⇒ `notMapped` (§7 *mapping removed after start*,
/// jira-multi-account FR-46: its account is gone, or its site is unknown).
fn gate(
    kind: JiraWriteKind,
    routes: &Routes,
    target: &Target,
    switch: bool,
    at: i64,
) -> Result<Route, Box<JiraWriteResult>> {
    if !routes.settings().enabled || !switch {
        return Err(Box::new(skipped(kind, WriteReason::Disabled, at)));
    }
    routes
        .of_ticket(target.site, target.issue_key)
        .ok_or_else(|| Box::new(skipped(kind, WriteReason::NotMapped, at)))
}

/// §7 *moved*: every write targets the issue id, and the issue may have moved to another
/// project since the session was started (or the webview paired an id with a key it does not
/// belong to). Read the issue the id names and gate on ITS project — a stored key is never
/// trusted for the mapping. That project may be mapped with another account of the site: it is
/// then that one's write (jira-multi-account FR-47). A ticket that cannot be read (deleted, no
/// access) fails the line.
fn live_issue(
    kind: JiraWriteKind,
    routes: &Routes,
    route: Route,
    target: &Target,
    at: i64,
) -> Result<(Issue, Route), Box<JiraWriteResult>> {
    let issue = route
        .client
        .issue(target.issue_id)
        .map_err(|e| Box::new(failed(kind, e, at)))?;
    if issue.project_key == project_of(target.issue_key) {
        return Ok((issue, route));
    }
    match routes.find(target.site, &issue.project_key) {
        Some(moved) => Ok((issue, moved)),
        None => Err(Box::new(skipped(kind, WriteReason::NotMapped, at))),
    }
}

/// FR-33 for either transition: the status saved for the ticket's account (`status`), read the
/// current one, resolve the saved name against the offered transitions, move.
fn transition_to(
    kind: JiraWriteKind,
    routes: &Routes,
    target: &Target,
    switch: bool,
    status: fn(&Route) -> Option<&str>,
    at: i64,
) -> Result<JiraWriteResult, Box<JiraWriteResult>> {
    let no_status = || Box::new(skipped(kind, WriteReason::NoStatus, at));
    let route = gate(kind, routes, target, switch, at)?;
    picked(status(&route)).ok_or_else(no_status)?;
    let (issue, route) = live_issue(kind, routes, route, target, at)?;
    // Asked again: a moved ticket has the status of the account it is mapped with now.
    let to = picked(status(&route)).ok_or_else(no_status)?;
    if same(&issue.status.name, to) {
        return Ok(skipped(kind, WriteReason::Already, at));
    }
    let transition_id = match route.client.transitions(target.issue_id) {
        Ok(offered) => match offered.iter().find(|t| same(&t.to.name, to)) {
            Some(t) => t.id.clone(),
            None => return Ok(skipped(kind, WriteReason::NotInWorkflow, at)),
        },
        Err(e) => return Ok(failed(kind, e, at)),
    };
    Ok(
        match route.client.transition(target.issue_id, &transition_id) {
            Ok(()) => done(kind, at),
            Err(e) => failed(kind, e, at),
        },
    )
}

/// A write that only needs the ticket to be where its account writes.
fn post(
    kind: JiraWriteKind,
    routes: &Routes,
    target: &Target,
    switch: bool,
    send: impl FnOnce(&Route) -> Result<(), AppError>,
    at: i64,
) -> Result<JiraWriteResult, Box<JiraWriteResult>> {
    let route = gate(kind, routes, target, switch, at)?;
    let (_, route) = live_issue(kind, routes, route, target, at)?;
    Ok(match send(&route) {
        Ok(()) => done(kind, at),
        Err(e) => failed(kind, e, at),
    })
}

fn settled(r: Result<JiraWriteResult, Box<JiraWriteResult>>) -> JiraWriteResult {
    r.unwrap_or_else(|r| *r)
}

fn picked(status: Option<&str>) -> Option<&str> {
    status.map(str::trim).filter(|s| !s.is_empty())
}

/// FR-18 step 3 / FR-31. `ticked` is the modal's per-ticket switch. Disabled (Jira turned off,
/// the Settings switch off, or unticked), not mapped and no status picked are decided before any
/// call. The issue the id names is checked again here.
pub fn start_transition(
    routes: &Routes,
    target: &Target,
    ticked: bool,
    now: i64,
) -> JiraWriteResult {
    settled(transition_to(
        JiraWriteKind::StartTransition,
        routes,
        target,
        routes.settings().writes.start_transition && ticked,
        |r| r.settings.start_status.as_deref(),
        now,
    ))
}

/// The ticket a write goes to: Jira's stable id (every write targets it, FR-19), the key the
/// session carries and its site, which together say whose account writes.
#[derive(Clone, Debug, PartialEq)]
pub struct Target<'a> {
    pub site: Option<&'a str>,
    pub issue_id: &'a str,
    pub issue_key: &'a str,
}

impl<'a> Target<'a> {
    pub fn of(ticket: &'a TicketRef) -> Self {
        Target {
            site: ticket.site.as_deref(),
            issue_id: &ticket.id,
            issue_key: &ticket.key,
        }
    }
}

/// FR-32.
pub fn hand_back_transition(routes: &Routes, target: &Target, now: i64) -> JiraWriteResult {
    settled(transition_to(
        JiraWriteKind::HandBackTransition,
        routes,
        target,
        routes.settings().writes.hand_back_transition,
        |r| r.settings.hand_back_status.as_deref(),
        now,
    ))
}

/// FR-34. `body` is posted byte for byte: the modal composes the PR link into the text it shows
/// (build note JI-8/2), so what the user read is what Jira receives.
pub fn comment(routes: &Routes, target: &Target, body: &str, now: i64) -> JiraWriteResult {
    settled(post(
        JiraWriteKind::HandBackComment,
        routes,
        target,
        routes.settings().writes.hand_back_comment,
        |r| r.client.add_comment(target.issue_id, body),
        now,
    ))
}

/// FR-35. The work is logged as ending now.
pub fn worklog(routes: &Routes, target: &Target, seconds: u64, now: i64) -> JiraWriteResult {
    let started = now.saturating_sub((seconds as i64).saturating_mul(1000));
    settled(post(
        JiraWriteKind::Worklog,
        routes,
        target,
        routes.settings().writes.worklog,
        |r| r.client.add_worklog(target.issue_id, seconds, started),
        now,
    ))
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
///
/// `routes` is asked before **each** line (jira-multi-account FR-46): an account removed between
/// two lines stops the next one.
pub fn hand_back(
    routes: &dyn Fn() -> Result<Routes, AppError>,
    target: &Target,
    lines: &HandBackLines,
    now: i64,
) -> Vec<JiraWriteResult> {
    let mut out = Vec::new();
    let mut line = |kind, write: &dyn Fn(&Routes) -> JiraWriteResult| {
        out.push(match routes() {
            Ok(r) => write(&r),
            Err(e) => failed(kind, e, now),
        });
    };
    if lines.transition {
        line(JiraWriteKind::HandBackTransition, &|r| {
            hand_back_transition(r, target, now)
        });
    }
    if let Some(body) = &lines.comment {
        line(JiraWriteKind::HandBackComment, &|r| {
            comment(r, target, body, now)
        });
    }
    if let Some(seconds) = lines.worklog_seconds {
        line(JiraWriteKind::Worklog, &|r| {
            worklog(r, target, seconds, now)
        });
    }
    out
}

// jira-cohorte-bridge JI-10 (FRAN-37): the mirror's writes live in `writes/mirror.rs`.
mod mirror;
pub use mirror::{mirror_comment, mirror_transition, MIRROR_COMMENT_LOOKBACK};

#[cfg(test)]
mod tests;
