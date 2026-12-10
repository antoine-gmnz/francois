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
use crate::jira::bridge::{validate_host, CohorteHostInput, HostPlan};
use crate::session::Engine;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

fn ipc_result<T: serde::Serialize>(r: IpcResult<T>) -> Result<T, AppError> {
    match r {
        IpcResult::Ok { data, .. } => Ok(data),
        IpcResult::Err { error, .. } => Err(error),
    }
}

/// The session in the mapped project's root, with its defaults (projects FR-24) and `ticket`.
fn create(app: &AppHandle, engine: &Engine, plan: &HostPlan) -> Result<Value, AppError> {
    let (_, root) = crate::project::name_and_root(app, &plan.project_id)?;
    let seed = crate::project::session_seed(app, &plan.project_id).unwrap_or_default();
    let preset = CreatePreset {
        id: None,
        kind: None,
        parent_id: None,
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
        let settings = crate::jira::current_settings(&app)?;
        let project_root = settings
            .project_for(crate::jira::project_of(input.ticket.key.trim()))
            .and_then(|m| crate::project::name_and_root(&app, &m.project_id).ok())
            .map(|(_, r)| r);
        let view = match (
            project_root,
            app.try_state::<crate::cohorte::CohorteState>(),
        ) {
            (Some(r), Some(state)) => crate::cohorte::view_for_dir(&state, &r),
            _ => None,
        };
        let plan = validate_host(input, &settings, view.as_ref())?;
        let session = create(&app, &engine, &plan)?;
        // FR-20 (jira-tickets): the ticket's work record, created with its host.
        let _ = crate::jira::work_ensure(
            &app,
            &plan.ticket.id,
            &plan.ticket.key,
            &ticket_session_ids(&engine, &plan.ticket.id),
        );
        Ok(session)
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}
