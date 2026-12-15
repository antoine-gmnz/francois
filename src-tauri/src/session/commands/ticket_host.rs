//! jira-cohorte-bridge FR-9b (JI-9, FRAN-36): `jira_cohorte_host` — the host session of a ticket
//! cohorte drives. cohorte runs the lead and the autopilot in its own processes; the host gives
//! the ticket a roster row, a header and a Ticket tab like any ticket. Validated by
//! `jira::bridge::validate_host`; this file only creates the session — on the session side, like
//! `jira_start`, so `jira` never names `session`.
//!
//! What it never does: send a first turn, write to Jira, create a worktree (cohorte owns the
//! feature's worktree and branch), or drive cohorte.

use super::orchestrator::CreatePreset;
use super::ticket::ticket_session_ids;
use crate::ipc::{ok, AppError, ErrorCode, IpcResult};
use crate::jira::bridge::{CohorteHostInput, HostPlan};
use crate::session::Engine;
use serde_json::Value;
use tauri::{AppHandle, State};

fn ipc_result<T: serde::Serialize>(r: IpcResult<T>) -> Result<T, AppError> {
    match r {
        IpcResult::Ok { data, .. } => Ok(data),
        IpcResult::Err { error, .. } => Err(error),
    }
}

/// The session in the mapped project's root, with its defaults (projects FR-24) and `ticket`.
/// `parent_id`: the orchestrator of an epic's ticket step (jira-epic-cohorte FR-21); `None` from
/// *Through cohorte* (bridge FR-9b), unchanged.
fn create(
    app: &AppHandle,
    engine: &Engine,
    plan: &HostPlan,
    parent_id: Option<String>,
) -> Result<Value, AppError> {
    let (_, root) = crate::project::name_and_root(app, &plan.project_id)?;
    let seed = crate::project::session_seed(app, &plan.project_id).unwrap_or_default();
    let preset = CreatePreset {
        id: None,
        kind: None,
        parent_id,
        ticket: Some(plan.ticket.clone()),
    };
    ipc_result(super::create_session_impl(
        app.clone(),
        engine,
        root,
        Some(plan.session_name.clone()),
        seed.model_id,
        seed.effort,
        seed.permission_mode,
        seed.runtime,
        seed.allow_git,
        Some(plan.project_id.clone()),
        seed.account_id,
        None, // no worktree: cohorte owns the feature's
        None,
        None,
        None,
        seed.response_mode,
        None,
        None,
        None,
        None,
        Some(preset),
    ))
}

/// francois:jira:cohorteHost — `CohorteHostInput` → `SessionMeta`.
#[tauri::command(async)]
pub fn jira_cohorte_host(
    app: AppHandle,
    engine: State<'_, Engine>,
    ticket: Option<Value>,
    root: Option<Value>,
    cohorte_id: Option<Value>,
    session_name: Option<Value>,
) -> IpcResult<Value> {
    let run = || -> Result<Value, AppError> {
        let input: CohorteHostInput = serde_json::from_value(serde_json::json!({
            "ticket": ticket,
            "root": root,
            "cohorteId": cohorte_id,
            "sessionName": session_name,
        }))
        .map_err(|e| AppError::new(ErrorCode::InvalidInput, e.to_string()))?;
        let plan = crate::jira::validate_host_in_app(&app, input)?;
        hosted(&app, &engine, &plan, None)
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

/// The host, then the ticket's work record (jira-tickets FR-20).
fn hosted(
    app: &AppHandle,
    engine: &Engine,
    plan: &HostPlan,
    parent_id: Option<String>,
) -> Result<Value, AppError> {
    let session = create(app, engine, plan, parent_id)?;
    let _ = crate::jira::work_ensure(
        app,
        &plan.ticket.identity(),
        &plan.ticket.key,
        &ticket_session_ids(engine, &plan.ticket.identity()),
    );
    Ok(session)
}

/// jira-epic-cohorte FR-21: a live session already working this ticket, oldest first.
pub(crate) fn epic_live_host(
    engine: &Engine,
    ticket: &crate::ticket_ref::TicketRef,
) -> Option<String> {
    ticket_session_ids(engine, &ticket.identity())
        .into_iter()
        .next()
}

/// jira-epic-cohorte FR-21: the host of an epic's ticket step — bridge FR-9b's checks and session,
/// with `parentId` = the orchestrator. No first turn, no Jira write.
pub(crate) fn epic_host(
    app: &AppHandle,
    request: &crate::orchestrator::ticket::HostRequest,
) -> Result<String, AppError> {
    use tauri::Manager;
    let engine = app.state::<Engine>();
    let plan = crate::jira::validate_host_in_app(
        app,
        CohorteHostInput {
            ticket: request.ticket.clone(),
            root: request.root.clone(),
            cohorte_id: request.cohorte_id.clone(),
            session_name: request.session_name.clone(),
        },
    )?;
    let session = hosted(app, &engine, &plan, Some(request.orchestrator_id.clone()))?;
    session["id"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| AppError::new(ErrorCode::Internal, "the created session carries no id"))
}
