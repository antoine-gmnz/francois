//! FR-30: the only module that calls a `JiraClient` write method. JI-4 (FRAN-31) adds the start
//! transition `jira_start` runs after the session exists (FR-18 step 3, FR-31); the hand-back
//! writes join it with JI-8 (FRAN-35).
//!
//! FR-33, never guessed: the target is the status name saved in Settings, matched by name
//! (case-insensitively) against the transitions the workflow offers from the issue's current
//! status. No match ⇒ `skipped / notInWorkflow`; already there ⇒ `skipped / already`. When the
//! transport cannot list transitions (`acli`, JI-2 build note 3) the saved name is passed as is —
//! `acli` itself transitions by exact status name, so nothing is mapped to a "closest" status —
//! and Jira's refusal comes back as `failed`.

use super::client::JiraClient;
use super::{JiraSettings, JiraWriteKind, JiraWriteResult, WriteOutcome, WriteReason};
use crate::ipc::{AppError, ErrorCode};

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

fn result(
    outcome: WriteOutcome,
    reason: Option<WriteReason>,
    error: Option<AppError>,
    at: i64,
) -> JiraWriteResult {
    JiraWriteResult {
        kind: JiraWriteKind::StartTransition,
        outcome,
        reason,
        error,
        at,
    }
}

fn skipped(reason: WriteReason, at: i64) -> JiraWriteResult {
    result(WriteOutcome::Skipped, Some(reason), None, at)
}

fn failed(e: AppError, at: i64) -> JiraWriteResult {
    // FR-30: a write failure is `JIRA_WRITE_FAILED { kind, message }` unless the transport
    // already classified it (unreachable, signed out…), which the toast wants verbatim.
    let error = match e.code {
        ErrorCode::JiraUnreachable
        | ErrorCode::JiraNotConnected
        | ErrorCode::JiraCliMissing
        | ErrorCode::JiraTicketNotFound
        | ErrorCode::JiraWriteFailed => e,
        _ => AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            "Jira refused the start transition.",
            serde_json::json!({ "kind": "startTransition", "message": e.message }),
        ),
    };
    result(WriteOutcome::Failed, None, Some(error), at)
}

/// FR-18 step 3 / FR-31. `ticked` is the modal's per-ticket switch. Disabled (Jira turned off,
/// the Settings switch off, or unticked) and no status picked are decided before any call.
pub fn start_transition(
    client: &dyn JiraClient,
    settings: &JiraSettings,
    issue_id: &str,
    ticked: bool,
    now: i64,
) -> JiraWriteResult {
    if !settings.enabled || !settings.writes.start_transition || !ticked {
        return skipped(WriteReason::Disabled, now);
    }
    let Some(target) = settings
        .writes
        .start_status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return skipped(WriteReason::NoStatus, now);
    };
    let current = match client.issue(issue_id) {
        Ok(issue) => issue.status.name,
        Err(e) => return failed(e, now),
    };
    if same(&current, target) {
        return skipped(WriteReason::Already, now);
    }
    let to = match client.transitions(issue_id) {
        Ok(offered) => match offered.iter().find(|t| same(&t.to.name, target)) {
            Some(t) => t.to.name.clone(),
            None => return skipped(WriteReason::NotInWorkflow, now),
        },
        Err(e) if e.code == ErrorCode::RuntimeUnsupported => target.to_string(),
        Err(e) => return failed(e, now),
    };
    match client.transition(issue_id, &to) {
        Ok(()) => result(WriteOutcome::Done, None, None, now),
        Err(e) => failed(e, now),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::fake::FakeClient;
    use crate::jira::client::{Issue, Status, Transition};
    use crate::jira::StatusCategory;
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
                            id: "t".into(),
                            name: (*n).into(),
                            to: status(n),
                        })
                        .collect(),
                )])
            }),
            ..FakeClient::default()
        }
    }

    fn settings(status: Option<&str>) -> JiraSettings {
        let mut s = JiraSettings::default();
        s.writes.start_status = status.map(String::from);
        s
    }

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
            Some("transition 10042 in progress")
        );
    }

    #[test]
    fn a_status_the_workflow_lacks_is_skipped_never_substituted() {
        let f = fake("To Do", Some(&["Done", "In Review"]));
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.reason, Some(WriteReason::NotInWorkflow));
        assert!(!f.calls().iter().any(|c| c.starts_with("transition ")));
    }

    #[test]
    fn already_in_the_target_status_is_skipped() {
        let f = fake("IN PROGRESS", Some(&["Done"]));
        let r = start_transition(&f, &settings(Some("In Progress")), "10042", true, 1);
        assert_eq!(r.reason, Some(WriteReason::Already));
        assert!(!f.calls().iter().any(|c| c.starts_with("transition")));
    }

    #[test]
    fn a_transport_without_a_transitions_list_passes_the_saved_name_as_is() {
        let f = fake("To Do", None);
        let r = start_transition(&f, &settings(Some("En cours")), "10042", true, 1);
        assert_eq!(r.outcome, WriteOutcome::Done);
        assert_eq!(
            f.calls().last().map(String::as_str),
            Some("transition 10042 En cours")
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
        let v = serde_json::to_value(skipped(WriteReason::NoStatus, 3)).unwrap();
        assert_eq!(
            v,
            serde_json::json!({"kind": "startTransition", "outcome": "skipped", "reason": "noStatus", "at": 3})
        );
    }
}
