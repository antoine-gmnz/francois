//! FR-18 `jira_start` (JI-4, FRAN-31): the ticket becomes the session's identity.
//!
//! Two halves, both pure enough to test without an `AppHandle`:
//!  * [`validate`] refuses every bad field before anything happens (decision 2026-08-24
//!    *multi-field patch*) — no Jira call is ever needed: the modal passes the `TicketRef` it
//!    already holds from `jira_get`, so a start works while Jira is unreachable;
//!  * [`run`] is the order — create the session, send the brief as its first turn, then the start
//!    write — over three injected steps. A create failure returns before anything reaches Jira; a
//!    failed write never undoes the session (it is a `JiraWriteResult`, not an error).
//!
//! The steps are supplied by `session::commands::ticket`, so this module never names `session`.

use super::{is_issue_key, project_of, ConnectionSettings, JiraWriteResult, TicketRef};
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// FR-18: the brief is 1 B..64 KiB, as edited.
pub const BRIEF_MAX_BYTES: usize = 64 * 1024;
/// FR-18 / FR-24: the modal's short session name is 1..60 chars.
pub const SESSION_NAME_MAX_CHARS: usize = 60;

/// contract `JiraStartInput`.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraStartInput {
    pub ticket: TicketRef,
    pub brief: String,
    pub branch: String,
    pub session_name: String,
    #[serde(default)]
    pub model_id: Option<String>,
    pub start_transition: bool,
}

/// contract `JiraStartData`. `session` is the created `SessionMeta`, carried as the JSON the
/// session engine produced so this module needs no `session` type.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct JiraStartData {
    pub session: Value,
    pub writes: Vec<JiraWriteResult>,
}

/// What the session side needs to create the session — everything validated.
#[derive(Clone, Debug, PartialEq)]
pub struct StartPlan {
    pub ticket: TicketRef,
    pub brief: String,
    pub branch: String,
    pub session_name: String,
    pub model_id: Option<String>,
    /// The mapping's Francois project (FR-8).
    pub project_id: String,
    /// The mapping's base branch; `None` ⇒ the repository's default branch.
    pub base_branch: Option<String>,
    pub start_transition: bool,
}

fn field(name: &str, message: &str) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": name }))
}

/// FR-18's checks, in field order. The branch rule is `git check-ref-format --branch` plus no
/// leading `-` (FR-15, session-worktree FR-3), checked without spawning git.
pub fn validate(
    input: JiraStartInput,
    settings: &ConnectionSettings,
) -> Result<StartPlan, AppError> {
    if !settings.enabled {
        return Err(super::tickets::not_enabled());
    }
    let t = &input.ticket;
    if t.id.is_empty() || !t.id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(field(
            "ticket.id",
            "The ticket id must be Jira's numeric issue id.",
        ));
    }
    if !is_issue_key(&t.key) {
        return Err(field("ticket.key", "Not a Jira issue key."));
    }
    if t.site.as_deref().is_none_or(|s| s.trim().is_empty()) {
        return Err(field(
            "ticket.site",
            "The Jira site of this ticket is unknown.",
        ));
    }
    for (name, value) in [
        ("ticket.url", &t.url),
        ("ticket.summary", &t.summary),
        ("ticket.type", &t.kind),
    ] {
        if value.trim().is_empty() {
            return Err(field(name, "This ticket field is empty."));
        }
    }
    let mapping = settings.project_for(project_of(&t.key)).ok_or_else(|| {
        AppError::with_detail(
            ErrorCode::JiraProjectNotMapped,
            "This Jira project is not mapped in Settings › Jira.",
            json!({ "projectKey": project_of(&t.key) }),
        )
    })?;
    if input.brief.trim().is_empty() {
        return Err(field("brief", "The brief is empty."));
    }
    if input.brief.len() > BRIEF_MAX_BYTES {
        return Err(field("brief", "The brief is over 64 KiB."));
    }
    let branch = input.branch.trim().to_string();
    if !crate::orchestrator::branch::valid_branch(&branch) {
        return Err(field("branch", "Not a valid git branch name."));
    }
    let session_name = input.session_name.trim().to_string();
    let chars = session_name.chars().count();
    if chars == 0 || chars > SESSION_NAME_MAX_CHARS {
        return Err(field(
            "sessionName",
            "The session name must be 1–60 characters.",
        ));
    }
    let model_id = input.model_id.filter(|m| !m.trim().is_empty());
    Ok(StartPlan {
        project_id: mapping.project_id.clone(),
        base_branch: mapping.base_branch.clone(),
        ticket: input.ticket,
        brief: input.brief,
        branch,
        session_name,
        model_id,
        start_transition: input.start_transition,
    })
}

/// FR-18 steps 1–3, in order. `create` returns the new `SessionMeta` (its `id` is read back);
/// `send` delivers the brief as that session's first user turn; `write` is the start write.
///
/// A send failure returns its error and skips the write (build note JI-4/3): the session exists
/// and is in the roster, but nothing has started, so Jira is not told work began.
pub fn run(
    plan: &StartPlan,
    create: impl FnOnce(&StartPlan) -> Result<Value, AppError>,
    send: impl FnOnce(&str, &str) -> Result<(), AppError>,
    write: impl FnOnce() -> JiraWriteResult,
) -> Result<JiraStartData, AppError> {
    let session = create(plan)?;
    let id = session
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::new(ErrorCode::Internal, "the created session carries no id"))?
        .to_string();
    send(&id, &plan.brief)?;
    Ok(JiraStartData {
        session,
        writes: vec![write()],
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::{JiraProjectMapping, JiraWriteKind, WriteOutcome};
    use std::cell::RefCell;

    fn ticket() -> TicketRef {
        TicketRef {
            id: "10042".into(),
            key: "ORB-412".into(),
            url: "https://acme.atlassian.net/browse/ORB-412".into(),
            summary: "OAuth state lost when the callback is retried".into(),
            kind: "Bug".into(),
            site: Some("acme.atlassian.net".into()),
        }
    }

    fn input() -> JiraStartInput {
        JiraStartInput {
            ticket: ticket(),
            brief: "Jira ORB-412 · https://acme.atlassian.net/browse/ORB-412\n\nFix it.".into(),
            branch: "fix/ORB-412-oauth-state-lost-when-the-callback-is".into(),
            session_name: "oauth-state-retry".into(),
            model_id: None,
            start_transition: true,
        }
    }

    fn settings() -> ConnectionSettings {
        ConnectionSettings {
            mappings: vec![
                JiraProjectMapping {
                    jira_project_key: "ORB".into(),
                    project_id: "p-orbit".into(),
                    base_branch: Some("develop".into()),
                    ..JiraProjectMapping::default()
                },
                JiraProjectMapping {
                    jira_project_key: "A_1".into(),
                    project_id: "p-a1".into(),
                    ..JiraProjectMapping::default()
                },
            ],
            ..ConnectionSettings::default()
        }
    }

    fn field_of(e: AppError) -> String {
        assert_eq!(e.code, ErrorCode::InvalidInput, "{}", e.message);
        e.detail.unwrap()["field"].as_str().unwrap().to_string()
    }

    #[test]
    fn a_valid_input_resolves_the_mapping_project_and_base_branch() {
        let plan = validate(input(), &settings()).unwrap();
        assert_eq!(plan.project_id, "p-orbit");
        assert_eq!(plan.base_branch.as_deref(), Some("develop"));
        assert_eq!(plan.ticket, ticket());
        assert_eq!(plan.session_name, "oauth-state-retry");
        let mut a1 = input();
        a1.ticket.key = "A_1-7".into();
        a1.branch = "feat/A_1-7-oauth".into();
        let plan = validate(a1, &settings()).unwrap();
        assert_eq!((plan.project_id.as_str(), plan.base_branch), ("p-a1", None));
    }

    #[test]
    fn the_input_deserialises_from_the_contract_shape() {
        let v = serde_json::json!({
            "ticket": serde_json::to_value(ticket()).unwrap(),
            "brief": "b", "branch": "fix/x", "sessionName": "x", "startTransition": false
        });
        let i: JiraStartInput = serde_json::from_value(v).unwrap();
        assert_eq!(i.model_id, None);
        assert!(!i.start_transition);
    }

    #[test]
    fn each_bad_field_is_invalid_input_naming_it() {
        let cases: Vec<(&str, Box<dyn Fn(&mut JiraStartInput)>)> = vec![
            ("ticket.id", Box::new(|i| i.ticket.id = "ORB-412".into())),
            ("ticket.key", Box::new(|i| i.ticket.key = "orb-412".into())),
            ("ticket.site", Box::new(|i| i.ticket.site = None)),
            ("ticket.site", Box::new(|i| i.ticket.site = Some("".into()))),
            (
                "ticket.summary",
                Box::new(|i| i.ticket.summary = " ".into()),
            ),
            ("brief", Box::new(|i| i.brief = "  \n".into())),
            (
                "brief",
                Box::new(|i| i.brief = "x".repeat(BRIEF_MAX_BYTES + 1)),
            ),
            ("branch", Box::new(|i| i.branch = "fix/ORB 412".into())),
            ("branch", Box::new(|i| i.branch = "-x".into())),
            ("branch", Box::new(|i| i.branch = "fix/a..b".into())),
            ("sessionName", Box::new(|i| i.session_name = " ".into())),
            ("sessionName", Box::new(|i| i.session_name = "é".repeat(61))),
        ];
        for (expected, edit) in cases {
            let mut i = input();
            edit(&mut i);
            assert_eq!(field_of(validate(i, &settings()).unwrap_err()), expected);
        }
        // The bounds themselves pass: a 64 KiB brief, a 60-char name.
        let mut i = input();
        i.brief = "x".repeat(BRIEF_MAX_BYTES);
        i.session_name = "é".repeat(60);
        assert!(validate(i, &settings()).is_ok());
    }

    #[test]
    fn an_unmapped_project_or_jira_turned_off_is_refused() {
        let mut i = input();
        i.ticket.key = "INF-3".into();
        let e = validate(i, &settings()).unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraProjectNotMapped);
        assert_eq!(e.detail.unwrap()["projectKey"], "INF");
        let off = ConnectionSettings {
            enabled: false,
            ..settings()
        };
        assert_eq!(
            validate(input(), &off).unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
    }

    fn write_result() -> JiraWriteResult {
        JiraWriteResult {
            kind: JiraWriteKind::StartTransition,
            outcome: WriteOutcome::Done,
            reason: None,
            error: None,
            at: 1,
        }
    }

    #[test]
    fn run_creates_then_sends_the_brief_then_writes() {
        let plan = validate(input(), &settings()).unwrap();
        let log = RefCell::new(Vec::<String>::new());
        let data = run(
            &plan,
            |p| {
                log.borrow_mut().push(format!("create {}", p.branch));
                Ok(serde_json::json!({"id": "s1", "ticket": serde_json::to_value(&p.ticket).unwrap()}))
            },
            |id, brief| {
                log.borrow_mut().push(format!("send {id} {}", brief.lines().next().unwrap()));
                Ok(())
            },
            || {
                log.borrow_mut().push("write".into());
                write_result()
            },
        )
        .unwrap();
        assert_eq!(
            log.into_inner(),
            vec![
                "create fix/ORB-412-oauth-state-lost-when-the-callback-is".to_string(),
                "send s1 Jira ORB-412 · https://acme.atlassian.net/browse/ORB-412".to_string(),
                "write".to_string(),
            ]
        );
        assert_eq!(data.session["id"], "s1");
        assert_eq!(data.writes, vec![write_result()]);
    }

    #[test]
    fn a_create_failure_sends_nothing_and_writes_nothing_to_jira() {
        let plan = validate(input(), &settings()).unwrap();
        let touched = RefCell::new(false);
        let e = run(
            &plan,
            |_| Err(AppError::new(ErrorCode::WorktreeBranchInUse, "/elsewhere")),
            |_, _| {
                *touched.borrow_mut() = true;
                Ok(())
            },
            || {
                *touched.borrow_mut() = true;
                write_result()
            },
        )
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::WorktreeBranchInUse);
        assert!(!touched.into_inner());
    }

    #[test]
    fn a_send_failure_returns_its_error_and_skips_the_write() {
        let plan = validate(input(), &settings()).unwrap();
        let wrote = RefCell::new(false);
        let e = run(
            &plan,
            |_| Ok(serde_json::json!({"id": "s1"})),
            |_, _| Err(AppError::new(ErrorCode::SessionNotRunning, "ended")),
            || {
                *wrote.borrow_mut() = true;
                write_result()
            },
        )
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::SessionNotRunning);
        assert!(!wrote.into_inner());
    }

    #[test]
    fn the_start_data_serialises_in_the_contract_shape() {
        let data = JiraStartData {
            session: serde_json::json!({"id": "s1"}),
            writes: vec![write_result()],
        };
        assert_eq!(
            serde_json::to_value(data).unwrap(),
            serde_json::json!({
                "session": {"id": "s1"},
                "writes": [{"kind": "startTransition", "outcome": "done", "at": 1}]
            })
        );
    }
}
