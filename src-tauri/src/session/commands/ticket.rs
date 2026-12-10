//! jira-tickets JI-4 (FRAN-31): the ticket as the session's identity.
//!
//! * `jira_start` (FR-18) — validated and ordered by `jira::start`; this file supplies the three
//!   steps: create the worktree session through the engine's own create path (projects FR-24
//!   defaults from the mapped project, `ticket` stamped via `CreatePreset`), send the brief as its
//!   first user turn, run the start write.
//! * `jira_ticket_sessions` — the sessions working one ticket (several are possible, FR-21),
//!   matched on `ticket.id` (Jira's stable issue id, so a moved ticket keeps its sessions),
//!   oldest first.
//!
//! Both live on the session side, like `orchestrator_create`, so `jira` never names `session`.
//! The wire is flat and every part arrives as raw JSON: a malformed part resolves to
//! `INVALID_INPUT { field }` instead of Tauri rejecting the invoke.

use super::orchestrator::CreatePreset;
use crate::ipc::{ok, AppError, ErrorCode, IpcResult};
use crate::jira::start::{self, JiraStartInput, StartPlan};
use crate::jira::TicketRef;
use crate::session::worktree::{git, WorktreeCreateInput};
use crate::session::{do_send, uuid, Engine, SendSource, SessionMeta};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::{AppHandle, State};

fn part<T: DeserializeOwned>(raw: Option<Value>, field: &str) -> Result<T, AppError> {
    let raw = raw.filter(|v| !v.is_null());
    let raw = raw.unwrap_or(Value::Null);
    serde_json::from_value(raw).map_err(|e| {
        AppError::with_detail(
            ErrorCode::InvalidInput,
            e.to_string(),
            serde_json::json!({ "field": field }),
        )
    })
}

pub(crate) fn parse_start(
    ticket: Option<Value>,
    brief: Option<Value>,
    branch: Option<Value>,
    session_name: Option<Value>,
    model_id: Option<Value>,
    start_transition: Option<Value>,
) -> Result<JiraStartInput, AppError> {
    Ok(JiraStartInput {
        ticket: part::<TicketRef>(ticket, "ticket")?,
        brief: part(brief, "brief")?,
        branch: part(branch, "branch")?,
        session_name: part(session_name, "sessionName")?,
        model_id: part(model_id, "modelId")?,
        start_transition: part(start_transition, "startTransition")?,
    })
}

fn ipc_result<T: serde::Serialize>(r: IpcResult<T>) -> Result<T, AppError> {
    match r {
        IpcResult::Ok { data, .. } => Ok(data),
        IpcResult::Err { error, .. } => Err(error),
    }
}

/// FR-18 step 1: the mapping's project, its root, a worktree on `plan.branch` forked from the
/// mapping's base branch (else the repo default), the chosen model, every other field from the
/// project defaults — and `ticket`. A branch that already exists is reused and one checked out
/// elsewhere is `WORKTREE_BRANCH_IN_USE`, exactly as for any new session (session-worktree FR-5).
fn create(app: &AppHandle, engine: &Engine, plan: &StartPlan) -> Result<Value, AppError> {
    let (_, root) = crate::project::name_and_root(app, &plan.project_id)?;
    let seed = crate::project::session_seed(app, &plan.project_id);
    let base_ref = plan.base_branch.clone().unwrap_or_else(|| {
        let host = crate::diff::GitHost::of(&root);
        let remote = git::remote_name(&host, &root);
        git::default_branch(&host, &root, remote.as_deref())
    });
    let worktree = WorktreeCreateInput {
        branch: plan.branch.clone(),
        base_ref,
        adopt: false,
    };
    let preset = CreatePreset {
        id: None,
        kind: None,
        parent_id: None,
        ticket: Some(plan.ticket.clone()),
    };
    let seed = seed.unwrap_or_default();
    ipc_result(super::create_session_impl(
        app.clone(),
        engine,
        root,
        Some(plan.session_name.clone()),
        plan.model_id.clone().or(seed.model_id),
        seed.effort,
        seed.permission_mode,
        seed.runtime,
        seed.allow_git,
        Some(plan.project_id.clone()),
        seed.account_id,
        Some(worktree),
        None, // systemPrompt: a profile default is not applied (build note JI-4/4)
        None,
        None,
        seed.response_mode,
        None,
        None,
        None,
        None, // env: session-env stays the caller's, and jira_start has none
        Some(preset),
    ))
}

/// francois:jira:start — `JiraStartInput` → `JiraStartData`.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)] // reason: the contract's flat wire, one arg per field
pub fn jira_start(
    app: AppHandle,
    engine: State<'_, Engine>,
    ticket: Option<Value>,
    brief: Option<Value>,
    branch: Option<Value>,
    session_name: Option<Value>,
    model_id: Option<Value>,
    start_transition: Option<Value>,
) -> IpcResult<Value> {
    let run = || -> Result<Value, AppError> {
        let input = parse_start(
            ticket,
            brief,
            branch,
            session_name,
            model_id,
            start_transition,
        )?;
        let settings = crate::jira::current_settings(&app)?;
        let plan = start::validate(input, &settings)?;
        let data = start::run(
            &plan,
            |p| {
                let session = create(&app, &engine, p)?;
                // FR-20: the work record is created with the session (before the brief, so a
                // brief that fails to send still leaves the ticket's record).
                let _ = crate::jira::work_ensure(
                    &app,
                    &p.ticket.id,
                    &p.ticket.key,
                    &ticket_session_ids(&engine, &p.ticket.id),
                );
                Ok(session)
            },
            // `Brief`: raw (never intercepted) and capability-free, so every runtime gets it.
            |id, brief| {
                ipc_result(do_send(
                    &app,
                    id,
                    brief.to_string(),
                    uuid(),
                    SendSource::Brief,
                ))
                .map(|_| ())
            },
            || crate::jira::start_write(&app, &settings, &plan.ticket.id, plan.start_transition),
        )?;
        Ok(serde_json::to_value(data).unwrap_or(Value::Null))
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

/// The ids of the sessions working `ticket_id`, oldest first (ties broken by id).
pub(crate) fn ticket_session_ids(engine: &Engine, ticket_id: &str) -> Vec<String> {
    let map = engine.sessions_guard();
    let mut on: Vec<(u64, String)> = map
        .values()
        .filter(|s| s.ticket.as_ref().is_some_and(|t| t.id == ticket_id))
        .map(|s| (s.started_at, s.id.clone()))
        .collect();
    on.sort();
    on.into_iter().map(|(_, id)| id).collect()
}

/// francois:jira:ticketSessions — `JiraTicketInput { ticketId }` → `SessionMeta[]`.
#[tauri::command(async)]
pub fn jira_ticket_sessions(
    app: AppHandle,
    engine: State<'_, Engine>,
    ticket_id: String,
) -> IpcResult<Vec<SessionMeta>> {
    let metas = ticket_session_ids(&engine, ticket_id.trim())
        .into_iter()
        .filter_map(|id| engine.with_session(&id, |s| s.meta(&app)))
        .collect::<Vec<_>>();
    ok(metas)
}

/// francois:jira:work — `JiraTicketInput { ticketId }` → `TicketWork`. Its sessions are the live
/// engine's (oldest first); a ticket whose sessions predate the record gets one now. No session
/// and no record ⇒ `JIRA_TICKET_NOT_FOUND`.
#[tauri::command(async)]
pub fn jira_work(
    app: AppHandle,
    engine: State<'_, Engine>,
    ticket_id: String,
) -> IpcResult<crate::jira::work::TicketWork> {
    let ticket_id = ticket_id.trim();
    let ids = ticket_session_ids(&engine, ticket_id);
    let key = ids
        .first()
        .and_then(|id| engine.with_session(id, |s| s.ticket.as_ref().map(|t| t.key.clone())))
        .flatten();
    match key {
        Some(key) => crate::jira::work_ensure(&app, ticket_id, &key, &ids).into(),
        None => AppError::new(
            ErrorCode::JiraTicketNotFound,
            "No session works this ticket.",
        )
        .into(),
    }
}

/// francois:jira:requestReport — `RequestReportInput { sessionId, handBack }` (FR-27). Sends the
/// session the core-authored report turn and parks the request; the reply is read when that
/// turn settles (`ticket_report`). Refused while the session is busy — never queued for later
/// (decision 2026-10-08 *nothing auto-sent*). `handBack: true` (FR-37's draft) is JI-8's.
#[tauri::command(async)]
pub fn jira_request_report(
    app: AppHandle,
    engine: State<'_, Engine>,
    session_id: String,
    hand_back: Option<bool>,
) -> IpcResult<()> {
    let invalid = |msg: &str, field: &str| {
        AppError::with_detail(
            ErrorCode::InvalidInput,
            msg,
            serde_json::json!({ "field": field }),
        )
    };
    let run = || -> Result<(), AppError> {
        if hand_back == Some(true) {
            return Err(invalid(
                "The hand-back draft is not available yet.",
                "handBack",
            ));
        }
        let (ticket, busy) = engine
            .with_session(&session_id, |s| {
                (s.ticket.clone(), crate::session::status::is_busy(&s.status))
            })
            .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound, "No such session."))?;
        let ticket = ticket.ok_or_else(|| invalid("This session works no ticket.", "sessionId"))?;
        if busy {
            return Err(AppError::new(
                ErrorCode::SessionBusy,
                "The session is busy — ask again when its turn ends.",
            ));
        }
        let (prompt, _) = crate::jira::report_prompt(&app, &ticket.id).ok_or_else(|| {
            invalid(
                "No acceptance criteria are known for this ticket yet.",
                "sessionId",
            )
        })?;
        let block_id = uuid();
        crate::session::ticket_report::park(
            &session_id,
            crate::session::ticket_report::PendingReport {
                ticket_id: ticket.id.clone(),
                block_id: block_id.clone(),
            },
        );
        // Raw and capability-free, like the brief: every runtime can answer it.
        let sent = ipc_result(do_send(
            &app,
            &session_id,
            prompt,
            block_id,
            SendSource::Brief,
        ));
        if sent.is_err() {
            crate::session::ticket_report::drop_request(&session_id);
        }
        sent.map(|_| ())
    };
    match run() {
        Ok(()) => ok(()),
        Err(e) => e.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::{test_engine_with, test_session};
    use serde_json::json;

    fn ticket(id: &str) -> TicketRef {
        TicketRef {
            id: id.into(),
            key: "ORB-412".into(),
            url: "https://acme.atlassian.net/browse/ORB-412".into(),
            summary: "OAuth state lost".into(),
            kind: "Bug".into(),
        }
    }

    #[test]
    fn the_flat_wire_parses_and_a_bad_part_names_its_field() {
        let t = Some(serde_json::to_value(ticket("10042")).unwrap());
        let i = parse_start(
            t.clone(),
            Some(json!("brief")),
            Some(json!("fix/x")),
            Some(json!("x")),
            None,
            Some(json!(true)),
        )
        .unwrap();
        assert_eq!(i.ticket, ticket("10042"));
        assert_eq!(i.model_id, None);
        let field = |e: AppError| e.detail.unwrap()["field"].as_str().unwrap().to_string();
        let bad_ticket = parse_start(
            Some(json!({"key": "ORB-412"})),
            Some(json!("b")),
            Some(json!("fix/x")),
            Some(json!("x")),
            None,
            Some(json!(true)),
        )
        .unwrap_err();
        assert_eq!(field(bad_ticket), "ticket");
        let no_switch = parse_start(
            t,
            Some(json!("b")),
            Some(json!("fix/x")),
            Some(json!("x")),
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(field(no_switch), "startTransition");
    }

    #[test]
    fn ticket_sessions_are_matched_on_the_issue_id_oldest_first() {
        let mut a = test_session();
        a.id = "a".into();
        a.started_at = 20;
        a.ticket = Some(ticket("10042"));
        let engine = test_engine_with(a);
        let mut b = test_session();
        b.id = "b".into();
        b.started_at = 10;
        // Same issue, started after the ticket moved: the key differs, the id does not.
        b.ticket = Some(TicketRef {
            key: "NEW-9".into(),
            ..ticket("10042")
        });
        let mut other = test_session();
        other.id = "c".into();
        other.ticket = Some(ticket("99"));
        let mut plain = test_session();
        plain.id = "d".into();
        {
            let mut map = engine.sessions_guard();
            for s in [b, other, plain] {
                map.insert(s.id.clone(), s);
            }
        }
        assert_eq!(ticket_session_ids(&engine, "10042"), vec!["b", "a"]);
        assert_eq!(ticket_session_ids(&engine, "99"), vec!["c"]);
        assert!(ticket_session_ids(&engine, "1").is_empty());
    }
}
