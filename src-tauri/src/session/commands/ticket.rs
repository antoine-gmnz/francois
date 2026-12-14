//! jira-tickets JI-4 (FRAN-31): the ticket as the session's identity.
//!
//! * `jira_start` (FR-18) — validated and ordered by `jira::start`; this file supplies the three
//!   steps: create the worktree session through the engine's own create path (projects FR-24
//!   defaults from the mapped project, `ticket` stamped via `CreatePreset`), send the brief as its
//!   first user turn, run the start write.
//! * `jira_ticket_sessions` — the sessions working one ticket (several are possible, FR-21),
//!   matched on the site + Jira's stable issue id (jira-multi-account FR-13), so a moved ticket
//!   keeps its sessions; oldest first.
//!
//! * `jira_hand_back` (JI-8, FR-36) — the session's own `TicketRef`, then `jira::writes`.
//!
//! All live on the session side, like `orchestrator_create`, so `jira` never names `session`.
//! The wire is flat and every part arrives as raw JSON: a malformed part resolves to
//! `INVALID_INPUT { field }` instead of Tauri rejecting the invoke.

use super::orchestrator::CreatePreset;
use crate::ipc::{ok, AppError, ErrorCode, IpcResult};
use crate::jira::start::{self, JiraStartInput, StartPlan};
use crate::jira::work_migration::SessionTicket;
use crate::jira::writes::HandBackLines;
use crate::jira::{TicketIdentity, TicketRef};
use crate::session::worktree::{git, WorktreeCreateInput};
use crate::session::{do_send, uuid, Engine, SendSource, SessionMeta};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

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
        let settings = crate::jira::settings_for_ticket(
            &app,
            input.ticket.site.as_deref(),
            input.ticket.key.trim(),
        )?;
        let plan = start::validate(input, &settings)?;
        let data = start::run(
            &plan,
            |p| {
                let session = create(&app, &engine, p)?;
                // FR-20: the work record is created with the session (before the brief, so a
                // brief that fails to send still leaves the ticket's record).
                let _ = crate::jira::work_ensure(
                    &app,
                    &p.ticket.identity(),
                    &p.ticket.key,
                    &ticket_session_ids(&engine, &p.ticket.identity()),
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
            || crate::jira::start_write(&app, &plan.ticket, plan.start_transition),
        )?;
        Ok(serde_json::to_value(data).unwrap_or(Value::Null))
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

/// The ids of the sessions working `ticket`, oldest first (ties broken by id).
pub(crate) fn ticket_session_ids(engine: &Engine, ticket: &TicketIdentity) -> Vec<String> {
    let uid = ticket.uid();
    let on = session_tickets(engine).into_iter();
    on.filter(|s| s.ticket.uid() == uid)
        .map(|s| s.session_id)
        .collect()
}

/// Every session that works a ticket, oldest first (ties broken by id).
fn session_tickets(engine: &Engine) -> Vec<SessionTicket> {
    let map = engine.sessions_guard();
    let mut on: Vec<_> = map
        .values()
        .filter_map(|s| Some((s, s.ticket.as_ref()?)))
        .collect();
    on.sort_by(|(a, _), (b, _)| (a.started_at, &a.id).cmp(&(b.started_at, &b.id)));
    on.into_iter()
        .map(|(s, t)| SessionTicket {
            session_id: s.id.clone(),
            ticket: t.identity(),
            key: t.key.clone(),
        })
        .collect()
}

/// jira-multi-account FR-18, at startup, once the sessions are loaded: their tickets say which
/// site an older work record is on.
pub fn migrate_ticket_work(app: &AppHandle) {
    crate::jira::migrate_work(app, &session_tickets(&app.state::<Engine>()));
}

/// francois:jira:ticketSessions — `JiraTicketInput { site?, ticketId }` → `SessionMeta[]`.
#[tauri::command(async)]
pub fn jira_ticket_sessions(
    app: AppHandle,
    engine: State<'_, Engine>,
    site: Option<String>,
    ticket_id: String,
) -> IpcResult<Vec<SessionMeta>> {
    if let Err(e) = crate::jira::check_connections(&app) {
        return e.into();
    }
    let metas = ticket_session_ids(&engine, &TicketIdentity { site, ticket_id })
        .into_iter()
        .filter_map(|id| engine.with_session(&id, |s| s.meta(&app)))
        .collect::<Vec<_>>();
    ok(metas)
}

/// francois:jira:work — `JiraTicketInput { site?, ticketId }` → `TicketWork`. Its sessions are the live
/// engine's (oldest first); a ticket whose sessions predate the record gets one now. No session
/// and no record ⇒ `JIRA_TICKET_NOT_FOUND`.
#[tauri::command(async)]
pub fn jira_work(
    app: AppHandle,
    engine: State<'_, Engine>,
    site: Option<String>,
    ticket_id: String,
) -> IpcResult<crate::jira::work::TicketWork> {
    if let Err(e) = crate::jira::check_connections(&app) {
        return e.into();
    }
    let ticket = TicketIdentity { site, ticket_id };
    let ids = ticket_session_ids(&engine, &ticket);
    let key = ids
        .first()
        .and_then(|id| engine.with_session(id, |s| s.ticket.as_ref().map(|t| t.key.clone())))
        .flatten();
    match key {
        Some(key) => crate::jira::work_ensure(&app, &ticket, &key, &ids).into(),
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
/// (decision 2026-10-08 *nothing auto-sent*). `handBack: true` (FR-37, opening Hand back) asks
/// for the hand-back draft too — even before any criteria are known.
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
        crate::jira::check_connections(&app)?;
        let hand_back = hand_back == Some(true);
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
        let (prompt, _) = crate::jira::report_prompt(&app, &ticket.identity(), hand_back)
            .ok_or_else(|| {
                invalid(
                    if hand_back {
                        "This ticket has no work record yet."
                    } else {
                        "No acceptance criteria are known for this ticket yet."
                    },
                    "sessionId",
                )
            })?;
        let block_id = uuid();
        crate::session::ticket_report::park(
            &session_id,
            crate::session::ticket_report::PendingReport {
                ticket: ticket.identity(),
                block_id: block_id.clone(),
                hand_back,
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

#[derive(serde::Deserialize)]
struct CommentLine {
    body: String,
}

#[derive(serde::Deserialize)]
struct WorklogLine {
    seconds: u64,
}

/// contract `JiraHandBackInput` minus the ids — each line present only if ticked (FR-36).
/// `transition` is `true` or absent; `false` is read as absent.
pub(crate) fn parse_hand_back(
    transition: Option<Value>,
    comment: Option<Value>,
    worklog: Option<Value>,
) -> Result<HandBackLines, AppError> {
    Ok(HandBackLines {
        transition: part::<Option<bool>>(transition, "transition")?.unwrap_or(false),
        comment: part::<Option<CommentLine>>(comment, "comment")?.map(|c| c.body),
        worklog_seconds: part::<Option<WorklogLine>>(worklog, "worklog")?.map(|w| w.seconds),
    })
}

/// The `TicketRef` the hand back writes to: the session's own, and only if it is `ticket`.
/// The session can never name a different ticket than the one it was started on (FR-19).
pub(crate) fn hand_back_ticket(
    engine: &Engine,
    session_id: &str,
    ticket: &TicketIdentity,
) -> Result<TicketRef, AppError> {
    let own = engine
        .with_session(session_id, |s| s.ticket.clone())
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound, "No such session."))?;
    match own {
        Some(t) if t.identity().uid() == ticket.uid() => Ok(t),
        _ => Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            "This session does not work on that ticket.",
            serde_json::json!({ "field": "ticketId" }),
        )),
    }
}

/// francois:jira:handBack — `JiraHandBackInput` → `JiraHandBackData`. A user click in the Hand
/// back modal is the only caller: nothing a session sends reaches this verb (FRAN-35). Per-line
/// failures are results, never an error; Retry is the same call with that one line.
#[tauri::command(async)]
pub fn jira_hand_back(
    app: AppHandle,
    engine: State<'_, Engine>,
    site: Option<String>,
    ticket_id: String,
    session_id: String,
    transition: Option<Value>,
    comment: Option<Value>,
    worklog: Option<Value>,
) -> IpcResult<Value> {
    let run = || -> Result<Value, AppError> {
        let lines = parse_hand_back(transition, comment, worklog)?;
        let ticket = hand_back_ticket(
            &engine,
            session_id.trim(),
            &TicketIdentity { site, ticket_id },
        )?;
        let writes = crate::jira::hand_back_writes(&app, &ticket, &lines)?;
        Ok(serde_json::json!({ "writes": writes }))
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::{test_engine_with, test_session};
    use serde_json::json;

    const SITE: &str = "acme.atlassian.net";
    const OTHER: &str = "client-b.atlassian.net";

    fn on(site: &str, id: &str) -> TicketIdentity {
        TicketIdentity::new(Some(site), id)
    }

    #[test]
    fn the_hand_back_wire_keeps_only_present_lines() {
        let l = parse_hand_back(
            Some(json!(true)),
            Some(json!({"body": "Fixed."})),
            Some(json!({"seconds": 3900})),
        )
        .unwrap();
        assert!(l.transition);
        assert_eq!(l.comment.as_deref(), Some("Fixed."));
        assert_eq!(l.worklog_seconds, Some(3900));
        assert_eq!(
            parse_hand_back(None, None, None).unwrap(),
            HandBackLines::default()
        );
        let e = parse_hand_back(None, Some(json!({"text": "x"})), None).unwrap_err();
        assert_eq!(e.detail.unwrap()["field"], "comment");
    }

    #[test]
    fn hand_back_writes_only_to_the_sessions_own_ticket() {
        let mut a = test_session();
        a.id = "a".into();
        a.ticket = Some(ticket("10042"));
        let engine = test_engine_with(a);
        let mut plain = test_session();
        plain.id = "p".into();
        engine.sessions_guard().insert("p".into(), plain);
        assert_eq!(
            hand_back_ticket(&engine, "a", &on(SITE, "10042"))
                .unwrap()
                .key,
            "ORB-412"
        );
        let other = hand_back_ticket(&engine, "a", &on(SITE, "99")).unwrap_err();
        assert_eq!(other.code, ErrorCode::InvalidInput);
        assert_eq!(
            hand_back_ticket(&engine, "p", &on(SITE, "10042"))
                .unwrap_err()
                .code,
            ErrorCode::InvalidInput
        );
        assert_eq!(
            hand_back_ticket(&engine, "zz", &on(SITE, "10042"))
                .unwrap_err()
                .code,
            ErrorCode::SessionNotFound
        );
    }

    /// jira-multi-account FR-15: same id, same key, another client's Jira.
    #[test]
    fn hand_back_refuses_the_same_id_of_another_site() {
        let mut a = test_session();
        a.id = "a".into();
        a.ticket = Some(ticket("10042"));
        let engine = test_engine_with(a);
        for other in [on(OTHER, "10042"), TicketIdentity::new(None, "10042")] {
            let e = hand_back_ticket(&engine, "a", &other).unwrap_err();
            assert_eq!(e.code, ErrorCode::InvalidInput);
            assert_eq!(e.detail.unwrap()["field"], "ticketId");
        }
    }

    fn ticket(id: &str) -> TicketRef {
        TicketRef {
            id: id.into(),
            key: "ORB-412".into(),
            url: "https://acme.atlassian.net/browse/ORB-412".into(),
            summary: "OAuth state lost".into(),
            kind: "Bug".into(),
            site: Some(SITE.into()),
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

    /// jira-multi-account FR-17 + FR-18: a work file of the version before, read back through the
    /// identity the loaded session now has.
    #[test]
    fn an_older_work_file_is_found_by_its_sessions_ticket() {
        use crate::jira::work::{WorkStore, WORK_FILE};
        let mut s = test_session();
        s.id = "s1".into();
        let mut old = ticket("10042");
        old.site = None;
        s.ticket = Some(old.fill_site());
        let engine = test_engine_with(s);
        let dir = std::env::temp_dir().join(format!("jira-work-{}", uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = json!({ "10042": {
            "ticketId": "10042", "key": "ORB-412", "sessionIds": ["s1"],
            "criteria": [{ "text": "a", "checked": true }],
            "activeMs": 0, "pr": null, "lastWrites": []
        } });
        std::fs::write(dir.join(WORK_FILE), file.to_string()).unwrap();
        let store = WorkStore::default();
        store
            .migrate(&dir, &session_tickets(&engine), None)
            .unwrap();
        let own = hand_back_ticket(&engine, "s1", &on(SITE, "10042")).unwrap();
        let work = store.get(&dir, &own.identity());
        let _ = std::fs::remove_dir_all(&dir);
        assert!(work.unwrap().criteria[0].checked);
    }

    #[test]
    fn ticket_sessions_are_matched_on_the_site_and_issue_id_oldest_first() {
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
        // The same id and key on two other sites — one of them unknown.
        let mut homonym = test_session();
        homonym.id = "e".into();
        homonym.ticket = Some(TicketRef {
            site: Some(OTHER.into()),
            ..ticket("10042")
        });
        let mut siteless = test_session();
        siteless.id = "f".into();
        siteless.ticket = Some(TicketRef {
            site: None,
            ..ticket("10042")
        });
        {
            let mut map = engine.sessions_guard();
            for s in [b, other, plain, homonym, siteless] {
                map.insert(s.id.clone(), s);
            }
        }
        let ids = |t: &TicketIdentity| ticket_session_ids(&engine, t);
        assert_eq!(ids(&on(SITE, "10042")), vec!["b", "a"]);
        assert_eq!(ids(&on(SITE, "99")), vec!["c"]);
        assert!(ids(&on(SITE, "1")).is_empty());
        assert_eq!(ids(&on(OTHER, "10042")), vec!["e"]);
        assert_eq!(ids(&TicketIdentity::new(None, "10042")), vec!["f"]);
    }
}
