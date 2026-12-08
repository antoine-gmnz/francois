//! FR-1: orchestrator creation validation, and the limit ranges shared with
//! `orchestrator_updateLimits` (FR-17). Pure — every registry/catalog read is
//! injected so the first-failure-wins order is testable.

use super::*;

/// contract `ORCHESTRATOR_MAX_PARALLEL`.
pub(crate) const MAX_PARALLEL: (u32, u32) = (1, 16);
/// contract `ORCHESTRATOR_MAX_SESSIONS`.
pub(crate) const MAX_SESSIONS: (u32, u32) = (1, 64);
/// contract `ORCHESTRATOR_MIN_TOKEN_BUDGET`.
pub(crate) const MIN_TOKEN_BUDGET: u64 = 10_000;
/// contract `ORCHESTRATOR_TEXT_MAX` — goal and brief, chars after trim.
pub(crate) const TEXT_MAX: usize = 8000;

fn invalid(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

/// 1..=TEXT_MAX chars after trimming.
pub(crate) fn valid_text(text: &str) -> bool {
    let t = text.trim();
    !t.is_empty() && t.chars().count() <= TEXT_MAX
}

/// §5 ranges: maxParallel 1..16, maxSessions 1..64 and ≥ maxParallel,
/// tokenBudget null or ≥ 10 000.
pub(crate) fn validate_limits(limits: &OrchestratorLimits) -> Result<(), AppError> {
    let (lo, hi) = MAX_PARALLEL;
    if !(lo..=hi).contains(&limits.max_parallel) {
        return Err(invalid(format!("maxParallel must be {lo}–{hi}")));
    }
    let (lo, hi) = MAX_SESSIONS;
    if !(lo..=hi).contains(&limits.max_sessions) {
        return Err(invalid(format!("maxSessions must be {lo}–{hi}")));
    }
    if limits.max_sessions < limits.max_parallel {
        return Err(invalid("maxSessions must be at least maxParallel"));
    }
    if limits.token_budget.is_some_and(|b| b < MIN_TOKEN_BUDGET) {
        return Err(invalid(format!(
            "tokenBudget must be at least {MIN_TOKEN_BUDGET}"
        )));
    }
    Ok(())
}

/// What FR-1 needs from outside the config itself.
pub(crate) struct CreateChecks<'a> {
    /// The resolved account's runtime is claude-code.
    pub is_claude_code: bool,
    /// The input also carried `parentSessionId`.
    pub has_parent: bool,
    pub project_exists: &'a dyn Fn(&str) -> bool,
    pub known_model: &'a dyn Fn(&str) -> bool,
}

/// FR-1, first failure wins, in the spec's order.
pub(crate) fn validate_config(
    config: &OrchestratorConfig,
    checks: &CreateChecks<'_>,
) -> Result<(), AppError> {
    if !checks.is_claude_code {
        return Err(invalid("orchestrator requires claude-code"));
    }
    if !valid_text(&config.goal) {
        return Err(invalid(format!("the goal must be 1–{TEXT_MAX} characters")));
    }
    if config.scope.is_empty() {
        return Err(invalid("the scope must name at least one project"));
    }
    for (i, id) in config.scope.iter().enumerate() {
        if config.scope[..i].contains(id) {
            return Err(invalid("the scope names a project twice"));
        }
        if !(checks.project_exists)(id) {
            return Err(AppError::with_detail(
                ErrorCode::ProjectNotFound,
                crate::project::NOT_FOUND_MSG,
                serde_json::json!({ "project": id }),
            ));
        }
    }
    validate_limits(&config.limits)?;
    let defaults = &config.child_defaults;
    if let Some(model) = defaults.model.as_deref() {
        if !(checks.known_model)(model) {
            return Err(invalid("childDefaults.model is not in the catalog"));
        }
    }
    if let Some(mode) = defaults.permission_mode.as_deref() {
        if !crate::session::valid_permission_mode(mode) {
            return Err(invalid("unknown permission mode"));
        }
    }
    if let Some(effort) = defaults.effort.as_deref() {
        if !crate::session::valid_effort(effort) {
            return Err(invalid("unknown effort level"));
        }
    }
    if checks.has_parent {
        return Err(invalid("an orchestrator has no parent"));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    pub(crate) fn sample_config() -> OrchestratorConfig {
        serde_json::from_value(json!({
            "goal": "ship release 0.47", "scope": ["p1", "p2"],
            "limits": { "maxParallel": 4, "maxSessions": 8, "tokenBudget": null },
            "childDefaults": { "worktree": true, "allowGit": false },
            "askBeforeSpawn": true, "allowNested": false
        }))
        .unwrap()
    }

    fn run(config: &OrchestratorConfig, claude: bool, parent: bool) -> Result<(), AppError> {
        validate_config(
            config,
            &CreateChecks {
                is_claude_code: claude,
                has_parent: parent,
                project_exists: &|id| id.starts_with('p'),
                known_model: &|m| m == "opus" || m == "sonnet",
            },
        )
    }

    fn message(r: Result<(), AppError>) -> (ErrorCode, String) {
        let e = r.unwrap_err();
        (e.code, e.message)
    }

    #[test]
    fn a_valid_config_passes() {
        assert!(run(&sample_config(), true, false).is_ok());
    }

    #[test]
    fn runtime_is_checked_first() {
        let mut c = sample_config();
        c.goal = String::new();
        assert_eq!(
            message(run(&c, false, true)),
            (
                ErrorCode::InvalidInput,
                "orchestrator requires claude-code".into()
            )
        );
    }

    #[test]
    fn goal_must_be_non_blank_and_bounded() {
        let mut c = sample_config();
        c.goal = "   ".into();
        assert_eq!(
            run(&c, true, false).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        c.goal = "x".repeat(TEXT_MAX);
        assert!(run(&c, true, false).is_ok());
        c.goal = "é".repeat(TEXT_MAX + 1);
        assert!(run(&c, true, false).is_err());
    }

    #[test]
    fn scope_must_be_non_empty_unique_and_known() {
        let mut c = sample_config();
        c.scope.clear();
        assert_eq!(
            run(&c, true, false).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        c.scope = vec!["p1".into(), "p1".into()];
        assert_eq!(
            run(&c, true, false).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        c.scope = vec!["p1".into(), "zz".into()];
        let e = run(&c, true, false).unwrap_err();
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
        assert_eq!(e.detail, Some(json!({ "project": "zz" })));
    }

    #[test]
    fn limits_are_range_checked() {
        let ok = |p, s, b| {
            validate_limits(&OrchestratorLimits {
                max_parallel: p,
                max_sessions: s,
                token_budget: b,
            })
            .is_ok()
        };
        assert!(ok(1, 1, None));
        assert!(ok(16, 64, Some(10_000)));
        assert!(!ok(0, 8, None));
        assert!(!ok(17, 64, None));
        assert!(!ok(4, 0, None));
        assert!(!ok(4, 65, None));
        assert!(!ok(4, 3, None), "maxSessions ≥ maxParallel");
        assert!(!ok(4, 8, Some(9_999)));
        let mut c = sample_config();
        c.limits.max_parallel = 0;
        assert_eq!(
            run(&c, true, false).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn child_default_model_must_be_in_the_catalog() {
        let mut c = sample_config();
        c.child_defaults.model = Some("opus".into());
        assert!(run(&c, true, false).is_ok());
        c.child_defaults.model = Some("gpt-9".into());
        assert_eq!(
            message(run(&c, true, false)).1,
            "childDefaults.model is not in the catalog"
        );
    }

    #[test]
    fn an_orchestrator_has_no_parent_and_it_is_checked_last() {
        assert_eq!(
            message(run(&sample_config(), true, true)).1,
            "an orchestrator has no parent"
        );
        let mut c = sample_config();
        c.scope.clear();
        assert_ne!(
            message(run(&c, true, true)).1,
            "an orchestrator has no parent"
        );
    }
}
