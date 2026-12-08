//! The `orchestrator` domain's Tauri commands (contract/orchestrator-session.ts).
//! `francois:orchestrator:<verb>` → `orchestrator_<verb>` in snake_case
//! (CONVENTIONS §Conventions): `orchestrator_get`, `orchestrator_decide_plan`,
//! `orchestrator_start_step`, `orchestrator_set_paused`,
//! `orchestrator_update_limits`, `orchestrator_stop_all`. Every command
//! resolves a `Result`, never rejects: unknown session ⇒ SESSION_NOT_FOUND,
//! not an orchestrator ⇒ INVALID_INPUT 'not an orchestrator'.

use super::*;
use crate::ipc::IpcResult;
use tauri::State;

fn state_after(app: &AppHandle, session_id: &str) -> Result<OrchestratorState, AppError> {
    commit(app, session_id).ok_or_else(not_an_orchestrator)
}

/// `orchestrator_get {sessionId}`.
#[tauri::command(async)]
pub fn orchestrator_get(
    app: AppHandle,
    engine: State<'_, Engine>,
    session_id: String,
) -> IpcResult<OrchestratorState> {
    require_orchestrator(&engine, &session_id)
        .and_then(|_| current_state(&app, &session_id).ok_or_else(not_an_orchestrator))
        .into()
}

/// `orchestrator_decidePlan {sessionId, planId, decision, steps?}` (FR-9).
#[tauri::command(async)]
pub fn orchestrator_decide_plan(
    app: AppHandle,
    session_id: String,
    plan_id: String,
    decision: String,
    steps: Option<Vec<PlanStepInput>>,
) -> IpcResult<OrchestratorState> {
    plan::decide_plan(&app, &session_id, &plan_id, &decision, steps).into()
}

/// `orchestrator_startStep {sessionId, index}` (FR-13).
#[tauri::command(async)]
pub fn orchestrator_start_step(
    app: AppHandle,
    session_id: String,
    index: u32,
) -> IpcResult<OrchestratorState> {
    scheduler::start_step(&app, &session_id, index)
        .and_then(|_| state_after(&app, &session_id))
        .into()
}

/// The `setPaused` body: set the flag; unpausing re-runs the scheduler.
pub(crate) fn set_paused(
    app: &AppHandle,
    session_id: &str,
    paused: bool,
) -> Result<OrchestratorState, AppError> {
    require_orchestrator(&app.state::<Engine>(), session_id)?;
    app.state::<Orchestrators>()
        .with_entry(session_id, |e| e.record.paused = paused);
    commit(app, session_id);
    if !paused {
        scheduler::run(app, session_id);
    }
    state_after(app, session_id)
}

/// `orchestrator_setPaused {sessionId, paused}` (FR-18).
#[tauri::command(async)]
pub fn orchestrator_set_paused(
    app: AppHandle,
    session_id: String,
    paused: bool,
) -> IpcResult<OrchestratorState> {
    set_paused(&app, &session_id, paused).into()
}

/// `orchestrator_updateLimits {sessionId, limits}` (FR-17). Any limit may be
/// raised; lowering one below current usage is accepted and only stops new
/// spawns (decision 2026-08-19 · ui). The limits live on the session's
/// config (FR-2), so a `session.meta` goes out too.
#[tauri::command(async)]
pub fn orchestrator_update_limits(
    app: AppHandle,
    session_id: String,
    limits: OrchestratorLimits,
) -> IpcResult<OrchestratorState> {
    let result = (|| {
        let engine = app.state::<Engine>();
        require_orchestrator(&engine, &session_id)?;
        config::validate_limits(&limits)?;
        engine
            .set_orchestrator_limits(&app, &session_id, limits)
            .ok_or_else(not_an_orchestrator)?;
        crate::session::publish_session_meta(&app, &session_id);
        commit(&app, &session_id);
        scheduler::run(&app, &session_id);
        state_after(&app, &session_id)
    })();
    result.into()
}

/// `orchestrator_stopAll {sessionId}` (FR-18): pause the fleet, then
/// interrupt the orchestrator and every live child through the same path
/// as `session_interrupt`. Returns the ids actually interrupted.
#[tauri::command(async)]
pub fn orchestrator_stop_all(
    app: AppHandle,
    session_id: String,
) -> IpcResult<OrchestratorStopAllResult> {
    let result = (|| {
        let engine = app.state::<Engine>();
        require_orchestrator(&engine, &session_id)?;
        app.state::<Orchestrators>()
            .with_entry(&session_id, |e| e.record.paused = true);
        commit(&app, &session_id);
        let mut targets: Vec<String> = Vec::new();
        if engine.child_view(&session_id).is_some_and(|v| v.is_live()) {
            targets.push(session_id.clone());
        }
        let mut live: Vec<String> = engine
            .children_of(&session_id)
            .into_iter()
            .filter(|(_, v)| v.is_live())
            .map(|(id, _)| id)
            .collect();
        live.sort();
        targets.extend(live);
        let interrupted = targets
            .into_iter()
            .filter(|id| {
                matches!(
                    crate::session::session_interrupt(
                        app.clone(),
                        app.state::<Engine>(),
                        id.clone()
                    ),
                    IpcResult::Ok { .. }
                )
            })
            .collect();
        Ok(OrchestratorStopAllResult { interrupted })
    })();
    result.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::config::tests::sample_config;
    use crate::session::testutil::{engine_with_sessions, orchestration_session};

    #[test]
    fn commands_refuse_unknown_and_non_orchestrator_sessions() {
        let engine = engine_with_sessions(vec![
            orchestration_session("o", "idle", None, Some(sample_config())),
            orchestration_session("plain", "idle", None, None),
        ]);
        assert!(require_orchestrator(&engine, "o").is_ok());
        let e = require_orchestrator(&engine, "plain").unwrap_err();
        assert_eq!(
            (e.code, e.message.as_str()),
            (ErrorCode::InvalidInput, "not an orchestrator")
        );
        assert_eq!(
            require_orchestrator(&engine, "zz").unwrap_err().code,
            ErrorCode::SessionNotFound
        );
    }

    #[test]
    fn stop_all_result_serializes_to_the_contract_shape() {
        let v = serde_json::to_value(OrchestratorStopAllResult {
            interrupted: vec!["o".into(), "c1".into()],
        })
        .unwrap();
        assert_eq!(v, serde_json::json!({ "interrupted": ["o", "c1"] }));
    }
}
