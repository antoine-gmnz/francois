//! FR-14..FR-16, FR-20, FR-21: the cooperative guardrails the cli-companion
//! socket server applies (decision 2026-12-08 · security — keyed on the
//! caller's `FRANCOIS_SESSION_ID`, explicitly NOT a security boundary).
//!
//! The socket server, `CliRequest.caller` and the Node client are not built
//! in this branch; every function here is the core half it will call. The
//! decisions are pure over `Engine` + the record; the `AppHandle` wrappers
//! only gather the inputs.

use super::*;

/// FR-20: `CliRequest.caller` resolved against LIVE sessions only — a value
/// that does not resolve counts as no caller. Called by the cli-companion
/// socket server (not yet built) on every request.
pub fn resolve_caller(engine: &Engine, caller: Option<&str>) -> Option<String> {
    caller
        .map(str::trim)
        .filter(|c| !c.is_empty() && engine.child_view(c).is_some())
        .map(String::from)
}

/// The pure FR-14/FR-15 decision for a `session.create` whose resolved parent
/// is `parent`. `parent_config` is the parent's own orchestrator config (if
/// it is one), `grandparent_config` its parent's (if THAT is one).
pub(crate) fn spawn_guardrail(
    parent_config: Option<&OrchestratorConfig>,
    grandparent_config: Option<&OrchestratorConfig>,
    gate: Option<&scheduler::Gate>,
    project_id: Option<&str>,
) -> Result<(), AppError> {
    // FR-15: a grandchild spawn under an orchestrator that keeps nesting off.
    if grandparent_config.is_some_and(|g| !g.allow_nested) {
        return Err(AppError::new(
            ErrorCode::OrchestratorNestingOff,
            "this orchestrator does not allow nested sessions",
        ));
    }
    let Some(config) = parent_config else {
        return Ok(());
    };
    // FR-14: with ask-before-spawn on, `plan propose` is the only way.
    if config.ask_before_spawn {
        return Err(AppError::new(
            ErrorCode::OrchestratorPlanRequired,
            "this orchestrator spawns through `francois plan propose` only",
        ));
    }
    if let Some(refusal) = gate.and_then(scheduler::gate_refusal) {
        return Err(refusal);
    }
    match project_id {
        Some(p) if !config.scope.iter().any(|s| s == p) => Err(AppError::with_detail(
            ErrorCode::OrchestratorOutOfScope,
            format!("project '{p}' is not in this orchestrator's scope"),
            serde_json::json!({ "project": p }),
        )),
        None => Err(AppError::with_detail(
            ErrorCode::OrchestratorOutOfScope,
            "a child of an orchestrator must name a project in its scope",
            serde_json::json!({ "project": "" }),
        )),
        Some(_) => Ok(()),
    }
}

/// FR-14/FR-15 — cli-companion's `session.create` with a resolved parent.
/// `project_id` is the project the create resolved to. Called by the
/// cli-companion socket server (not yet built) BEFORE it creates anything;
/// on success it applies the child defaults as in FR-11
/// (`scheduler::resolve_spawn`) and, once the child exists, calls
/// `record_direct_spawn`.
pub fn check_spawn_guardrails(
    app: &AppHandle,
    parent: &str,
    project_id: Option<&str>,
) -> Result<(), AppError> {
    let engine = app.state::<Engine>();
    let parent_config = engine.orchestrator_config(parent);
    let grandparent_config = engine
        .parent_of(parent)
        .and_then(|g| engine.orchestrator_config(&g));
    let gate = parent_config.as_ref().map(|config| {
        let children = engine.children_of(parent);
        app.state::<Orchestrators>().with_entry(parent, |e| {
            scheduler::Gate::of(&e.record, config, &children)
        })
    });
    spawn_guardrail(
        parent_config.as_ref(),
        grandparent_config.as_ref(),
        gate.as_ref(),
        project_id,
    )
}

/// FR-14: a direct (askBeforeSpawn off) child was created under
/// `orchestrator` — it counts against `maxSessions`. Called by the
/// cli-companion socket server (not yet built).
pub fn record_direct_spawn(app: &AppHandle, orchestrator: &str) {
    let Some(registry) = app.try_state::<Orchestrators>() else {
        return;
    };
    if !registry.contains(orchestrator) {
        return;
    }
    registry.with_entry(orchestrator, |e| e.record.spawned_total += 1);
    commit(app, orchestrator);
}

/// FR-16 — `permission.decide` / `question.answer` over the socket: an
/// orchestrator may not decide its own child's ask. `caller` is the already
/// resolved caller (`resolve_caller`). The UI path (`permissions_decide`) is
/// unaffected and never calls this. Called by the cli-companion socket server
/// (not yet built).
pub fn check_decide_guardrail(
    engine: &Engine,
    caller: Option<&str>,
    target: &str,
) -> Result<(), AppError> {
    let Some(caller) = caller else {
        return Ok(());
    };
    if engine.orchestrator_config(caller).is_some()
        && engine.parent_of(target).as_deref() == Some(caller)
    {
        return Err(AppError::with_detail(
            ErrorCode::OrchestratorCannotDecide,
            "an orchestrator cannot decide its own child's request — it goes to the user",
            serde_json::json!({ "session": target }),
        ));
    }
    Ok(())
}

/// FR-21 — `orchestrator.status {session?}`. Without `session` it uses the
/// caller, which must be an orchestrator. `session` is an already-resolved
/// session id (cli-companion's SessionRef resolution is the server's job).
/// Called by the cli-companion socket server (not yet built).
pub fn orchestrator_status(
    app: &AppHandle,
    session: Option<&str>,
    caller: Option<&str>,
) -> Result<OrchestratorState, AppError> {
    let engine = app.state::<Engine>();
    let target = match session {
        Some(s) => s.to_string(),
        None => caller
            .filter(|c| engine.orchestrator_config(c).is_some())
            .ok_or_else(not_an_orchestrator)?
            .to_string(),
    };
    require_orchestrator(&engine, &target)?;
    current_state(app, &target).ok_or_else(not_an_orchestrator)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::config::tests::sample_config;
    use crate::session::testutil::{engine_with_sessions, orchestration_session};

    fn open_gate() -> scheduler::Gate {
        scheduler::Gate {
            paused: false,
            tokens_used: 0,
            token_budget: None,
            live: 0,
            max_parallel: 4,
            spawned_total: 0,
            max_sessions: 8,
        }
    }

    #[test]
    fn caller_resolves_against_live_sessions_only() {
        let engine = engine_with_sessions(vec![orchestration_session("o", "idle", None, None)]);
        assert_eq!(resolve_caller(&engine, Some("o")).as_deref(), Some("o"));
        assert_eq!(resolve_caller(&engine, Some("forged")), None);
        assert_eq!(resolve_caller(&engine, Some("")), None);
        assert_eq!(resolve_caller(&engine, None), None);
    }

    #[test]
    fn ask_before_spawn_requires_a_plan() {
        let config = sample_config();
        let e = spawn_guardrail(Some(&config), None, Some(&open_gate()), Some("p1")).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorPlanRequired);
    }

    #[test]
    fn without_ask_before_spawn_limits_and_scope_apply() {
        let mut config = sample_config();
        config.ask_before_spawn = false;
        assert!(spawn_guardrail(Some(&config), None, Some(&open_gate()), Some("p1")).is_ok());
        let e = spawn_guardrail(Some(&config), None, Some(&open_gate()), Some("zz")).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorOutOfScope);
        let full = scheduler::Gate {
            live: 4,
            ..open_gate()
        };
        let e = spawn_guardrail(Some(&config), None, Some(&full), Some("p1")).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorLimit);
        let spent = scheduler::Gate {
            tokens_used: 10_000,
            token_budget: Some(10_000),
            ..open_gate()
        };
        let e = spawn_guardrail(Some(&config), None, Some(&spent), Some("p1")).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorBudgetReached);
    }

    #[test]
    fn nesting_is_refused_when_the_grandparent_keeps_it_off() {
        let off = sample_config();
        let e = spawn_guardrail(None, Some(&off), None, Some("p1")).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorNestingOff);
        let mut on = sample_config();
        on.allow_nested = true;
        assert!(spawn_guardrail(None, Some(&on), None, Some("p1")).is_ok());
        assert!(
            spawn_guardrail(None, None, None, None).is_ok(),
            "plain parent"
        );
    }

    #[test]
    fn an_orchestrator_cannot_decide_its_own_childs_ask() {
        let engine = engine_with_sessions(vec![
            orchestration_session("o", "idle", None, Some(sample_config())),
            orchestration_session("c", "awaiting_approval", Some("o"), None),
            orchestration_session("x", "awaiting_approval", None, None),
            orchestration_session("plain", "idle", None, None),
            orchestration_session("pc", "awaiting_approval", Some("plain"), None),
        ]);
        let e = check_decide_guardrail(&engine, Some("o"), "c").unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorCannotDecide);
        assert_eq!(e.detail, Some(serde_json::json!({ "session": "c" })));
        assert!(check_decide_guardrail(&engine, Some("o"), "x").is_ok());
        assert!(check_decide_guardrail(&engine, Some("plain"), "pc").is_ok());
        assert!(
            check_decide_guardrail(&engine, None, "c").is_ok(),
            "UI path"
        );
    }
}
