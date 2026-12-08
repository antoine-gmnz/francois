//! The `session::OrchestrationHooks` implementation — how the session engine
//! reaches this domain without naming it (see `session::orchestration`).

use super::*;
use crate::session::{AgentRuntime, OrchestrationHooks};

/// Registered once from the crate root's `.setup()`.
pub struct OrchestratorHooks;

/// The model ids the account's catalog advertises; `None` when it cannot be
/// read or is empty — validation then accepts any id, exactly as
/// `session_create` itself does for a cold catalog.
pub(crate) fn known_models_for_account(app: &AppHandle, account_id: &str) -> Option<Vec<String>> {
    crate::session::models::catalog_for_account(app, Some(account_id), false)
        .ok()
        .map(|c| c.models.into_iter().map(|m| m.id).collect::<Vec<_>>())
        .filter(|ids| !ids.is_empty())
}

/// `known_models_for_account` for an existing session's account.
pub(crate) fn known_models(app: &AppHandle, session_id: &str) -> Option<Vec<String>> {
    let account = app.state::<Engine>().account_of(session_id)?;
    known_models_for_account(app, &account)
}

/// FR-19, pure: retire a removed orchestrator's entry — a pending plan is
/// withdrawn, unspawned steps are dropped, and the blocked `plan.propose`
/// (if any) is answered `withdrawn`. Returns the answer it sent.
pub(crate) fn retire(mut entry: Entry, now: u64) -> Option<PlanProposeResult> {
    let plan = entry.record.plan.as_mut()?;
    if plan.state == PlanState::Proposed {
        plan.state = PlanState::Withdrawn;
        plan.decided_at = Some(now);
    }
    plan::drop_unspawned(plan);
    let pending = entry.pending.take()?;
    let result = PlanProposeResult {
        decision: PlanDecision::Withdrawn,
        plan: plan.clone(),
    };
    let _ = pending.reply.send(result.clone());
    Some(result)
}

/// FR-19: the orchestrator itself was removed. Its children stay (they are
/// ordinary sessions, cli-companion FR-23); its record and sidecar go.
fn orchestrator_removed(app: &AppHandle, registry: &Orchestrators, session_id: &str) {
    if let Some(entry) = registry.remove(session_id) {
        retire(entry, crate::session::now_ms());
    }
    persistence::delete(app, session_id);
}

/// The off-thread half of `session_event`.
fn on_session_event(app: &AppHandle, session_id: &str, removed: bool) {
    let (Some(engine), Some(registry)) =
        (app.try_state::<Engine>(), app.try_state::<Orchestrators>())
    else {
        return;
    };
    if !removed {
        // FR-10: a child's status change re-runs its orchestrator.
        if let Some(parent) = engine
            .parent_of(session_id)
            .filter(|p| registry.contains(p))
        {
            scheduler::run(app, &parent);
        }
        return;
    }
    if registry.contains(session_id) {
        orchestrator_removed(app, &registry, session_id);
        return;
    }
    // §7: a removed child keeps its step `spawned`; its dependents become
    // `blocked` on the next pass.
    for owner in registry.owners_of_step_session(session_id) {
        scheduler::run(app, &owner);
    }
}

impl OrchestrationHooks for OrchestratorHooks {
    fn validate_create(
        &self,
        app: &AppHandle,
        config: &OrchestratorConfig,
        account_id: &str,
        has_parent: bool,
    ) -> Result<(), AppError> {
        let (runtime, _) =
            AgentRuntime::from_account_kind(crate::account::kind_of(app, account_id));
        let projects = crate::project::known_ids(app);
        let known = known_models_for_account(app, account_id);
        config::validate_config(
            config,
            &config::CreateChecks {
                is_claude_code: runtime == AgentRuntime::ClaudeCode,
                has_parent,
                project_exists: &|id| projects.contains(id),
                known_model: &|m| known.as_ref().is_none_or(|ids| ids.iter().any(|i| i == m)),
            },
        )
    }

    fn created(&self, app: &AppHandle, session_id: &str) {
        let Some(registry) = app.try_state::<Orchestrators>() else {
            return;
        };
        registry.with_entry(session_id, |e| e.record = OrchestratorRecord::default());
        commit(app, session_id);
    }

    fn session_event(&self, app: &AppHandle, ev: &SessionEvent) {
        // `emit` may be reached with a session lock held somewhere up the
        // stack, so nothing here touches `Engine.sessions`: with no
        // orchestrator at all this is one uncontended lock and a return, and
        // otherwise the lookup + scheduling run on their own thread.
        let Some(registry) = app.try_state::<Orchestrators>() else {
            return;
        };
        if registry.is_empty() {
            return;
        }
        let (session_id, removed) = match ev {
            SessionEvent::Status { session_id, .. } => (session_id.clone(), false),
            SessionEvent::Removed { session_id } => (session_id.clone(), true),
            _ => return,
        };
        let app = app.clone();
        std::thread::spawn(move || on_session_event(&app, &session_id, removed));
    }

    fn turn_tokens(&self, app: &AppHandle, session_id: &str, tokens: Option<u64>) {
        budget::on_turn_tokens(app, session_id, tokens);
    }

    fn system_prompt(&self, app: &AppHandle, session_id: &str) -> Option<String> {
        let config = app.try_state::<Engine>()?.orchestrator_config(session_id)?;
        Some(prompt::system_prompt(
            &config,
            &crate::project::project_snapshots(app),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(index: u32, state: PlanStepState) -> PlanStep {
        PlanStep {
            index,
            name: format!("s{index}"),
            project_id: "p1".into(),
            brief: "b".into(),
            branch: None,
            model: None,
            depends_on: vec![],
            state,
            session_id: (state == PlanStepState::Spawned).then(|| "c1".to_string()),
            error: None,
            argv_preview: String::new(),
        }
    }

    fn entry(state: PlanState, steps: Vec<PlanStep>) -> (Entry, mpsc::Receiver<PlanProposeResult>) {
        let (tx, rx) = mpsc::channel();
        let mut e = Entry::default();
        e.record.plan = Some(OrchestratorPlan {
            id: "plan".into(),
            state,
            steps,
            proposed_at: 1,
            decided_at: None,
        });
        e.pending = Some(PendingProposal {
            plan_id: "plan".into(),
            reply: tx,
        });
        (e, rx)
    }

    #[test]
    fn removing_an_orchestrator_withdraws_its_pending_plan_and_answers_the_caller() {
        let (e, rx) = entry(PlanState::Proposed, vec![step(1, PlanStepState::Draft)]);
        let result = retire(e, 50).unwrap();
        assert_eq!(result.decision, PlanDecision::Withdrawn);
        assert_eq!(result.plan.state, PlanState::Withdrawn);
        assert_eq!(result.plan.steps[0].state, PlanStepState::Dropped);
        assert_eq!(rx.recv().unwrap(), result);
    }

    #[test]
    fn removing_an_orchestrator_drops_unspawned_steps_and_leaves_spawned_ones() {
        let (mut e, _rx) = entry(
            PlanState::Approved,
            vec![
                step(1, PlanStepState::Spawned),
                step(2, PlanStepState::Queued),
            ],
        );
        e.pending = None;
        assert!(retire(e, 50).is_none(), "nothing was waiting");
        let (e, _rx) = entry(
            PlanState::Approved,
            vec![
                step(1, PlanStepState::Spawned),
                step(2, PlanStepState::Queued),
            ],
        );
        let result = retire(e, 50).unwrap();
        assert_eq!(result.plan.state, PlanState::Approved);
        assert_eq!(result.plan.steps[0].state, PlanStepState::Spawned);
        assert_eq!(result.plan.steps[1].state, PlanStepState::Dropped);
    }
}
