//! FR-17: budget accounting. `tokensUsed` sums input + output tokens of every
//! completed turn of the orchestrator and of every session whose
//! `parentSessionId` is the orchestrator. The per-turn figure comes from the
//! claude-code `result` line's `usage` (`RuntimeEvent::TurnTokens`); a turn
//! reporting none counts nothing and marks the total partial.

use super::*;

/// `tokenBudget` non-null and reached.
pub(crate) fn budget_reached(limits: &OrchestratorLimits, tokens_used: u64) -> bool {
    limits.token_budget.is_some_and(|b| tokens_used >= b)
}

/// Charge one turn to the record. Returns whether it changed.
pub(crate) fn charge(record: &mut OrchestratorRecord, tokens: Option<u64>) -> bool {
    match tokens {
        Some(0) => false,
        Some(t) => {
            record.tokens_used = record.tokens_used.saturating_add(t);
            true
        }
        None if record.tokens_partial => false,
        None => {
            record.tokens_partial = true;
            true
        }
    }
}

/// Which orchestrator a turn of `session_id` is charged to: itself when it
/// is one, else its parent when that is one.
pub(crate) fn charged_orchestrator(engine: &Engine, session_id: &str) -> Option<String> {
    if engine.orchestrator_config(session_id).is_some() {
        return Some(session_id.to_string());
    }
    engine
        .parent_of(session_id)
        .filter(|p| engine.orchestrator_config(p).is_some())
}

/// The `OrchestrationHooks::turn_tokens` body.
pub(crate) fn on_turn_tokens(app: &AppHandle, session_id: &str, tokens: Option<u64>) {
    let (Some(engine), Some(registry)) =
        (app.try_state::<Engine>(), app.try_state::<Orchestrators>())
    else {
        return;
    };
    let Some(orchestrator) = charged_orchestrator(&engine, session_id) else {
        return;
    };
    if registry.with_entry(&orchestrator, |e| charge(&mut e.record, tokens)) {
        // budgetReached is derived, so the commit's state diff emits it.
        commit(app, &orchestrator);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::{engine_with_sessions, orchestration_session};

    #[test]
    fn turns_add_up_and_a_turn_without_usage_marks_the_total_partial() {
        let mut r = OrchestratorRecord::default();
        assert!(charge(&mut r, Some(105)));
        assert!(charge(&mut r, Some(10)));
        assert_eq!((r.tokens_used, r.tokens_partial), (115, false));
        assert!(charge(&mut r, None));
        assert!(r.tokens_partial);
        assert!(!charge(&mut r, None), "already partial");
        assert!(!charge(&mut r, Some(0)));
        assert_eq!(r.tokens_used, 115);
    }

    #[test]
    fn the_budget_is_reached_at_or_over_it_and_never_without_one() {
        let limits = |b| OrchestratorLimits {
            max_parallel: 1,
            max_sessions: 1,
            token_budget: b,
        };
        assert!(!budget_reached(&limits(None), u64::MAX));
        assert!(!budget_reached(&limits(Some(10_000)), 9_999));
        assert!(budget_reached(&limits(Some(10_000)), 10_000));
    }

    #[test]
    fn turns_are_charged_to_the_orchestrator_or_its_childrens_parent() {
        let config = crate::orchestrator::config::tests::sample_config();
        let engine = engine_with_sessions(vec![
            orchestration_session("s1", "idle", None, Some(config)),
            orchestration_session("c1", "idle", Some("s1"), None),
            orchestration_session("g1", "idle", Some("c1"), None),
        ]);
        assert_eq!(charged_orchestrator(&engine, "s1").as_deref(), Some("s1"));
        assert_eq!(charged_orchestrator(&engine, "c1").as_deref(), Some("s1"));
        assert_eq!(charged_orchestrator(&engine, "g1"), None);
        assert_eq!(charged_orchestrator(&engine, "zz"), None);
    }
}
