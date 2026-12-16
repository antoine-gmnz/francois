//! orchestrator FR-16..FR-18, FR-27: the fleet's commands — `orchestrator_fleet`,
//! `_start_now`, `_drop_step`, `_set_paused`, `_stop_all`, `_set_limits`. Each
//! resolves to the `FleetState` (never rejects for a domain failure); the
//! engine-only halves are `*_in_engine`, testable without an `AppHandle`.

use super::orchestrator::config_in_engine;
use super::orchestrator_validate::validate_limits_at;
use crate::ipc::{ok, AppError, IpcResult};
use crate::orchestrator::{field_err, FleetState, OrchestratorLimits};
use crate::session::application;
use crate::session::orchestrator_pump as pump;
use crate::session::runtime_bridge::EngineState;
use crate::session::Engine;
use serde_json::Value;
use tauri::{AppHandle, State};

fn fleet_value(app: &AppHandle, engine: &Engine, id: &str) -> Result<Value, AppError> {
    let pending = crate::session::gate_of(app).and_then(|g| g.pending_of(id));
    let fleet: FleetState = engine
        .fleet_state(id, pending)
        .ok_or_else(|| AppError::new(crate::ipc::ErrorCode::SessionNotFound, "no such session"))?;
    Ok(serde_json::to_value(fleet).unwrap_or(Value::Null))
}

/// `SESSION_NOT_FOUND` / `ORCH_NOT_ORCHESTRATOR` before anything else.
fn check(engine: &Engine, id: &str) -> Result<(), AppError> {
    config_in_engine(engine, id).map(|_| ())
}

/// FR-27: validate (FR-2 ladder, fields named `limits.*`), then store. Lowering
/// a limit stops nothing: the queue only reads limits when it starts a step.
pub(crate) fn set_limits_in_engine(
    engine: &Engine,
    id: &str,
    raw: Option<Value>,
) -> Result<(), AppError> {
    check(engine, id)?;
    let raw = raw.ok_or_else(|| field_err("limits", "missing"))?;
    let limits: OrchestratorLimits =
        serde_json::from_value(raw).map_err(|e| field_err("limits", &e.to_string()))?;
    validate_limits_at(&limits, "limits")?;
    engine.set_limits(id, limits)
}

/// FR-18: pause FIRST (so a braked child settling cannot start a queued step),
/// take back the reservations (a ticket start whose `take` was not sent
/// included, jira-epic-cohorte FR-50), then brake the orchestrator's turn and
/// every busy child's and host's — session-brake's
/// own entry point. Best-effort per session: one that will not stop does not
/// keep the others running. Returns the ids braked.
pub(crate) fn stop_all_in_engine(engine: &Engine, id: &str) -> Result<Vec<String>, AppError> {
    check(engine, id)?;
    engine.set_paused(id, true)?;
    engine.revert_reserved_steps(id)?;
    let mut targets = vec![id.to_string()];
    targets.extend(engine.busy_children(id));
    let state = EngineState(engine);
    targets.retain(|t| application::interrupt(&state, t).is_ok());
    Ok(targets)
}

fn run(f: impl FnOnce() -> Result<Value, AppError>) -> IpcResult<Value> {
    match f() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

/// `francois:orchestrator:fleet` → `FleetState`.
#[tauri::command(async)]
pub fn orchestrator_fleet(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
) -> IpcResult<Value> {
    run(|| {
        check(&engine, &orchestrator_id)?;
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

/// FR-16: starts the step now, so the first turn is already going when this
/// resolves; the queue is kicked for the slot a failed start frees.
#[tauri::command(async)]
pub fn orchestrator_start_now(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
    step_key: String,
    acknowledge_unmerged: Option<bool>,
) -> IpcResult<Value> {
    run(|| {
        check(&engine, &orchestrator_id)?;
        // jira-epic-cohorte FR-17, FR-19: a ticket held by a failed filing or fetch is tried at
        // once. An unfiled one is still refused here (`notFiled`): the driver files it meanwhile.
        crate::jira::epic_drive_app::retry_now(&app, &orchestrator_id, &step_key);
        let step = engine
            .reserve_start_now(
                &orchestrator_id,
                &step_key,
                acknowledge_unmerged.unwrap_or(false),
            )
            .inspect_err(|e| {
                let unfiled = e.detail.as_ref().is_some_and(|d| d["hold"] == "notFiled");
                if e.code == crate::ipc::ErrorCode::OrchStepHeld && unfiled {
                    crate::jira::epic_drive_app::kick(&app, &orchestrator_id);
                }
            })?;
        pump::start_reserved(&app, &orchestrator_id, &[step]);
        pump::kick(&app, &orchestrator_id);
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

/// jira-epic-cohorte FR-43a: relaunches the drive of a failed ticket step. A start for the slots
/// and the cost, not for the pause; the driver sends `autopilot` and the projection does the rest.
#[tauri::command(async)]
pub fn orchestrator_retry_step(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
    step_key: String,
) -> IpcResult<Value> {
    run(|| {
        check(&engine, &orchestrator_id)?;
        // A Retry already sent: the step reads `failed` until cohorte's next document (FR-43a).
        if crate::jira::epic_retry::recently_sent(&orchestrator_id, &step_key, crate::ids::now_ms())
        {
            return Err(AppError::new(
                crate::ipc::ErrorCode::OrchStepNotFailed,
                "a Retry of this ticket was just sent",
            ));
        }
        let step = engine.reserve_retry(&orchestrator_id, &step_key)?;
        crate::jira::epic_drive_app::retry_reserved(&app, &orchestrator_id, &step.key);
        pump::changed(&app, &orchestrator_id);
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

#[tauri::command(async)]
pub fn orchestrator_drop_step(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
    step_key: String,
) -> IpcResult<Value> {
    run(|| {
        check(&engine, &orchestrator_id)?;
        engine.drop_fleet_step(&orchestrator_id, &step_key)?;
        pump::changed(&app, &orchestrator_id);
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

#[tauri::command(async)]
pub fn orchestrator_set_paused(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
    paused: bool,
) -> IpcResult<Value> {
    run(|| {
        check(&engine, &orchestrator_id)?;
        engine.set_paused(&orchestrator_id, paused)?;
        pump::changed(&app, &orchestrator_id);
        if !paused {
            pump::kick(&app, &orchestrator_id); // FR-15: the fleet resumed
        }
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

#[tauri::command(async)]
pub fn orchestrator_stop_all(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
) -> IpcResult<Value> {
    run(|| {
        // Paused is visible before the brakes land, which can take a moment.
        stop_all_in_engine(&engine, &orchestrator_id)?;
        pump::changed(&app, &orchestrator_id);
        // jira-epic-cohorte FR-50, last: `autopilot --pause` to every drive Francois owns, on the
        // driver's worker. Each answer reaches the card through `fleet.update`.
        crate::jira::epic_drive_app::stop_all(&app, &orchestrator_id);
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

/// The flat wire's `limits` arrives raw, so a bad shape is `INVALID_INPUT
/// { field }` rather than Tauri rejecting the invoke.
#[tauri::command(async)]
pub fn orchestrator_set_limits(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
    limits: Option<Value>,
) -> IpcResult<Value> {
    run(|| {
        set_limits_in_engine(&engine, &orchestrator_id, limits)?;
        pump::changed(&app, &orchestrator_id);
        pump::kick(&app, &orchestrator_id); // FR-15: a raised limit may free a slot
        fleet_value(&app, &engine, &orchestrator_id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::ErrorCode;
    use crate::orchestrator::testutil::{config, step};
    use crate::orchestrator::{FleetStepState, OrchestratorMarker};
    use crate::session::testutil::{test_engine_with, test_session};
    use serde_json::json;

    fn engine() -> Engine {
        let mut o = test_session().into_orchestrator(
            OrchestratorMarker {
                scope: config().scope,
                epic: None,
            },
            config(),
        );
        o.id = "o".into();
        o.status = "running".into();
        o.fleet.as_mut().unwrap().steps = vec![
            step(1, FleetStepState::Active, Some("busy")),
            step(2, FleetStepState::Queued, None),
            step(3, FleetStepState::Active, None), // reserved, child not created yet
        ];
        let e = test_engine_with(o);
        for (id, st) in [("busy", "running"), ("calm", "idle")] {
            let mut c = test_session();
            c.id = id.into();
            c.status = st.into();
            c.parent_id = Some("o".into());
            e.sessions_guard().insert(id.into(), c);
        }
        e
    }

    fn limits(max_parallel: u32) -> Value {
        json!({ "maxParallel": max_parallel, "maxSessions": 8, "tokenBudget": 3_000_000 })
    }

    #[test]
    fn set_limits_validates_like_create_and_names_the_field() {
        let e = engine();
        let bad = set_limits_in_engine(&e, "o", Some(limits(9))).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidInput);
        assert_eq!(bad.detail.unwrap()["field"], "limits.maxParallel");
        let shape = set_limits_in_engine(&e, "o", Some(json!({"maxParallel": 2}))).unwrap_err();
        assert_eq!(shape.detail.unwrap()["field"], "limits");
        let missing = set_limits_in_engine(&e, "o", None).unwrap_err();
        assert_eq!(missing.detail.unwrap()["field"], "limits");
        // Nothing was stored by the refusals.
        let kept = e.with_session("o", |s| {
            s.orchestrator_config().unwrap().limits.max_parallel
        });
        assert_eq!(kept, Some(4));
    }

    #[test]
    fn set_limits_stores_a_lower_limit_without_touching_any_step() {
        let e = engine();
        set_limits_in_engine(&e, "o", Some(limits(1))).unwrap();
        let (mp, states) = e
            .with_session("o", |s| {
                let f = s.fleet.as_ref().unwrap();
                (
                    f.config.limits.max_parallel,
                    f.steps.iter().map(|x| x.state).collect::<Vec<_>>(),
                )
            })
            .unwrap();
        assert_eq!(mp, 1);
        assert_eq!(
            states,
            [
                FleetStepState::Active,
                FleetStepState::Queued,
                FleetStepState::Active
            ]
        );
    }

    #[test]
    fn fleet_commands_refuse_plain_and_unknown_sessions() {
        let e = test_engine_with(test_session());
        let plain = set_limits_in_engine(&e, "s1", Some(limits(2))).unwrap_err();
        assert_eq!(plain.code, ErrorCode::OrchNotOrchestrator);
        assert_eq!(
            stop_all_in_engine(&e, "s1").unwrap_err().code,
            ErrorCode::OrchNotOrchestrator
        );
        assert_eq!(
            stop_all_in_engine(&e, "nope").unwrap_err().code,
            ErrorCode::SessionNotFound
        );
    }

    #[test]
    fn stop_all_pauses_and_brakes_the_orchestrator_and_every_busy_child() {
        let e = engine();
        let mut braked = stop_all_in_engine(&e, "o").unwrap();
        braked.sort();
        assert_eq!(braked, ["busy", "o"], "the idle child is left alone");
        assert!(e
            .with_session("o", |s| s.fleet.as_ref().unwrap().paused)
            .unwrap());
        // Stop all never starts or drops anything itself.
        let queued = e.with_session("o", |s| s.fleet.as_ref().unwrap().steps[1].state);
        assert_eq!(queued, Some(FleetStepState::Queued));
        // A reservation with no child yet goes back to the queue, so the pump
        // that reserved it creates nothing after Stop all.
        let reserved = e.with_session("o", |s| s.fleet.as_ref().unwrap().steps[2].state);
        assert_eq!(reserved, Some(FleetStepState::Queued));
        let kept = e.with_session("o", |s| s.fleet.as_ref().unwrap().steps[0].state);
        assert_eq!(
            kept,
            Some(FleetStepState::Active),
            "a running child's step stays"
        );
    }
}
