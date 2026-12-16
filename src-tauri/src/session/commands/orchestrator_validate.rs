//! orchestrator FR-2: `orchestrator_create`'s validation ladder — pure, so
//! (it lives under `session/` because it borrows session's validators)
//! "every invalid field is `INVALID_INPUT { field }` and nothing is created" is
//! testable without an `AppHandle`. It runs BEFORE anything is written.

use crate::ipc::{AppError, ErrorCode};
use crate::orchestrator::{field_err, OrchestratorCreateInput, OrchestratorLimits};
use serde_json::{json, Value};

pub(crate) const MAX_GOAL_BYTES: usize = 32 * 1024;
pub(crate) const MAX_SCOPE: usize = 16;
/// jira-epic-cohorte FR-24.
const MAX_COST_BUDGET_USD: f64 = 10_000.0;
pub(crate) const WSL_MSG: &str = "an orchestrator cannot run under WSL yet";

pub(crate) fn validate_limits(l: &OrchestratorLimits) -> Result<(), AppError> {
    validate_limits_at(l, "config.limits")
}

/// The same ladder, naming its fields under `prefix` (`orchestrator_setLimits`
/// takes the limits at the top level, FR-27).
pub(crate) fn validate_limits_at(l: &OrchestratorLimits, prefix: &str) -> Result<(), AppError> {
    let f = |name: &str| format!("{prefix}.{name}");
    if !(1..=8).contains(&l.max_parallel) {
        return Err(field_err(&f("maxParallel"), "maxParallel must be 1–8"));
    }
    if !(1..=32).contains(&l.max_sessions) {
        return Err(field_err(&f("maxSessions"), "maxSessions must be 1–32"));
    }
    if l.max_sessions < l.max_parallel {
        return Err(field_err(
            &f("maxSessions"),
            "maxSessions must be at least maxParallel",
        ));
    }
    if !(100_000..=50_000_000).contains(&l.token_budget) {
        return Err(field_err(
            &f("tokenBudget"),
            "tokenBudget must be 100000–50000000",
        ));
    }
    if l.cost_budget_usd
        .is_some_and(|c| !(c > 0.0 && c <= MAX_COST_BUDGET_USD))
    {
        return Err(field_err(
            &f("costBudgetUsd"),
            "costBudgetUsd must be over 0 and at most 10000",
        ));
    }
    Ok(())
}

/// Validates every field of the create input. `project_known` is the live
/// project registry, `live_names` the names of the live sessions. Returns the
/// cleaned session name. The WSL refusal comes first, on every OS.
pub(crate) fn validate_create(
    input: &OrchestratorCreateInput,
    project_known: &dyn Fn(&str) -> bool,
    live_names: &[&str],
) -> Result<String, AppError> {
    validate(input, project_known, live_names, false)
}

/// [`validate_create`] for `jira_epic_start` (jira-epic-cohorte FR-24): the same checks on what it
/// passes, with the epic's snapshot allowed.
pub(crate) fn validate_epic_create(
    input: &OrchestratorCreateInput,
    project_known: &dyn Fn(&str) -> bool,
    live_names: &[&str],
) -> Result<String, AppError> {
    validate(input, project_known, live_names, true)
}

fn validate(
    input: &OrchestratorCreateInput,
    project_known: &dyn Fn(&str) -> bool,
    live_names: &[&str],
    epic_allowed: bool,
) -> Result<String, AppError> {
    if input.session.runtime.as_deref() == Some("wsl") {
        return Err(field_err("session.runtime", WSL_MSG));
    }
    if let Some(r) = input.session.runtime.as_deref() {
        if !super::super::valid_runtime(r) {
            return Err(field_err("session.runtime", "unknown runtime"));
        }
    }
    if let Some(e) = input.session.effort.as_deref().map(str::trim) {
        if !e.is_empty() && !super::super::valid_effort(e) {
            return Err(field_err("session.effort", "unknown effort level"));
        }
    }
    let name = super::super::validate_session_name(&input.name)
        .map_err(|e| field_err("name", &e.message))?;
    if live_names.iter().any(|n| *n == name) {
        return Err(field_err("name", "a live session already has that name"));
    }
    let c = &input.config;
    if c.epic.is_some() && !epic_allowed {
        // FR-2, amended by FRAN-104: an epic's orchestrator is `jira_epic_start`'s to create.
        return Err(field_err("config.epic", "an epic is started from Jira"));
    }
    if c.goal.trim().is_empty() || c.goal.len() > MAX_GOAL_BYTES {
        return Err(field_err("config.goal", "goal must be 1 byte–32 KiB"));
    }
    if c.scope.is_empty() || c.scope.len() > MAX_SCOPE {
        return Err(field_err("config.scope", "scope must hold 1–16 projects"));
    }
    for (i, id) in c.scope.iter().enumerate() {
        if c.scope[..i].contains(id) {
            return Err(field_err("config.scope", "scope lists a project twice"));
        }
    }
    if let Some(id) = c.scope.iter().find(|id| !project_known(id)) {
        // Same code `validate_link` raises for an unknown project, plus the field.
        return Err(AppError::with_detail(
            ErrorCode::ProjectNotFound,
            "no such project",
            json!({ "field": "config.scope", "projectId": Value::String(id.clone()) }),
        ));
    }
    validate_limits(&c.limits)?;
    let mode = c.child_defaults.permission_mode.as_str();
    // `bypassPermissions` is allowed: the user picks it in the New task modal and is
    // accountable for it (spec amendment 2026-12-10).
    if !super::super::valid_permission_mode(mode) {
        return Err(field_err(
            "config.childDefaults.permissionMode",
            "unknown permission mode",
        ));
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::testutil::config;
    use crate::orchestrator::OrchestratorSessionPick;

    fn input() -> OrchestratorCreateInput {
        OrchestratorCreateInput {
            name: "conductor".into(),
            session: OrchestratorSessionPick::default(),
            config: config(),
        }
    }

    fn check(i: &OrchestratorCreateInput) -> Result<String, AppError> {
        validate_create(i, &|id| id == "p1" || id == "p2", &["taken"])
    }

    fn field(i: &OrchestratorCreateInput) -> String {
        let e = check(i).unwrap_err();
        e.detail.unwrap()["field"].as_str().unwrap().to_string()
    }

    #[test]
    fn a_valid_input_returns_the_cleaned_name() {
        let mut i = input();
        i.name = "  conductor \n".into();
        assert_eq!(check(&i).unwrap(), "conductor");
    }

    #[test]
    fn limits_can_be_validated_under_another_prefix() {
        let mut l = config().limits;
        l.max_parallel = 9;
        let e = validate_limits_at(&l, "limits").unwrap_err();
        assert_eq!(e.detail.unwrap()["field"], "limits.maxParallel");
        l.max_parallel = 4;
        l.max_sessions = 3;
        let e = validate_limits_at(&l, "limits").unwrap_err();
        assert_eq!(e.detail.unwrap()["field"], "limits.maxSessions");
        l.max_sessions = 4;
        l.token_budget = 99_999;
        let e = validate_limits_at(&l, "limits").unwrap_err();
        assert_eq!(e.detail.unwrap()["field"], "limits.tokenBudget");
        l.token_budget = 100_000;
        assert!(validate_limits_at(&l, "limits").is_ok());
    }

    #[test]
    fn goal_is_one_byte_to_32_kib() {
        let mut i = input();
        i.config.goal = "x".into();
        assert!(check(&i).is_ok());
        i.config.goal = "x".repeat(MAX_GOAL_BYTES);
        assert!(check(&i).is_ok());
        i.config.goal.push('x');
        assert_eq!(field(&i), "config.goal");
        i.config.goal = String::new();
        assert_eq!(field(&i), "config.goal");
        // The cap is BYTES: 11 000 three-byte chars are 33 000 bytes.
        i.config.goal = "€".repeat(11_000);
        assert_eq!(field(&i), "config.goal");
    }

    #[test]
    fn name_is_non_empty_and_unique_among_live_sessions() {
        let mut i = input();
        i.name = "   ".into();
        assert_eq!(field(&i), "name");
        i.name = "taken".into();
        assert_eq!(field(&i), "name");
    }

    #[test]
    fn scope_is_one_to_sixteen_distinct_known_projects() {
        let mut i = input();
        i.config.scope = vec![];
        assert_eq!(field(&i), "config.scope");
        i.config.scope = (0..17).map(|n| format!("p{n}")).collect();
        assert_eq!(field(&i), "config.scope");
        i.config.scope = vec!["p1".into(), "p1".into()];
        assert_eq!(field(&i), "config.scope");
        i.config.scope = vec!["p1".into(), "ghost".into()];
        let e = check(&i).unwrap_err();
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
        assert_eq!(e.detail.unwrap()["field"], "config.scope");
    }

    #[test]
    fn limits_are_range_checked_and_max_sessions_covers_max_parallel() {
        let cases: [(u32, u32, u64, &str); 8] = [
            (0, 8, 3_000_000, "config.limits.maxParallel"),
            (9, 32, 3_000_000, "config.limits.maxParallel"),
            (4, 0, 3_000_000, "config.limits.maxSessions"),
            (4, 33, 3_000_000, "config.limits.maxSessions"),
            (5, 4, 3_000_000, "config.limits.maxSessions"),
            (4, 8, 99_999, "config.limits.tokenBudget"),
            (4, 8, 50_000_001, "config.limits.tokenBudget"),
            (4, 8, 0, "config.limits.tokenBudget"),
        ];
        for (p, s, t, want) in cases {
            let mut i = input();
            i.config.limits = OrchestratorLimits {
                max_parallel: p,
                max_sessions: s,
                token_budget: t,
                cost_budget_usd: None,
            };
            assert_eq!(field(&i), want, "{p}/{s}/{t}");
        }
        for (p, s, t) in [(1, 1, 100_000), (8, 32, 50_000_000), (8, 8, 1_000_000)] {
            let mut i = input();
            i.config.limits = OrchestratorLimits {
                max_parallel: p,
                max_sessions: s,
                token_budget: t,
                cost_budget_usd: None,
            };
            assert!(check(&i).is_ok(), "{p}/{s}/{t}");
        }
    }

    #[test]
    fn a_cost_limit_is_over_zero_and_at_most_ten_thousand_dollars() {
        for (cost, ok) in [
            (0.01, true),
            (10_000.0, true),
            (0.0, false),
            (-1.0, false),
            (10_000.5, false),
            (f64::NAN, false),
        ] {
            let mut i = input();
            i.config.limits.cost_budget_usd = Some(cost);
            assert_eq!(check(&i).is_ok(), ok, "{cost}");
            if !ok {
                assert_eq!(field(&i), "config.limits.costBudgetUsd");
            }
        }
    }

    #[test]
    fn an_epic_is_not_created_through_here() {
        let mut i = input();
        i.config = crate::orchestrator::ticket::testutil::epic_config();
        assert_eq!(field(&i), "config.epic");
    }

    #[test]
    fn children_may_default_to_any_known_mode_including_bypass() {
        let mut i = input();
        i.config.child_defaults.permission_mode = "nonsense".into();
        assert_eq!(field(&i), "config.childDefaults.permissionMode");
        for m in [
            "default",
            "acceptEdits",
            "auto",
            "plan",
            "bypassPermissions",
        ] {
            i.config.child_defaults.permission_mode = m.into();
            assert!(check(&i).is_ok(), "{m}");
        }
    }

    #[test]
    fn wsl_is_refused_with_the_exact_message_before_anything_else() {
        let mut i = input();
        i.session.runtime = Some("wsl".into());
        i.config.goal = String::new(); // a second fault: WSL still wins
        let e = check(&i).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
        assert_eq!(e.message, "an orchestrator cannot run under WSL yet");
        assert_eq!(e.detail.unwrap()["field"], "session.runtime");
    }

    #[test]
    fn unknown_runtime_or_effort_names_its_field() {
        let mut i = input();
        i.session.runtime = Some("mars".into());
        assert_eq!(field(&i), "session.runtime");
        i.session.runtime = Some("native".into());
        i.session.effort = Some("ludicrous".into());
        assert_eq!(field(&i), "session.effort");
    }
}
