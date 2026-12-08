//! FR-10, FR-11, FR-13: which queued steps may spawn now, and spawning one.
//!
//! The decision is pure (`mark_blocked`, `ready_steps`, `gate_refusal`,
//! `resolve_spawn`); `run` / `start_step` own the locks and the spawn, which
//! reuses the ordinary `session_create` + `session_send` paths — there is no
//! second write path for a child session.

use super::*;
use crate::project::ProjectSnapshot;

/// The limits a spawn is checked against (FR-10 items 1–3, FR-13).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Gate {
    pub paused: bool,
    pub tokens_used: u64,
    pub token_budget: Option<u64>,
    pub live: u32,
    pub max_parallel: u32,
    pub spawned_total: u32,
    pub max_sessions: u32,
}

impl Gate {
    pub(crate) fn of(
        record: &OrchestratorRecord,
        config: &OrchestratorConfig,
        children: &HashMap<String, ChildView>,
    ) -> Gate {
        Gate {
            paused: record.paused,
            tokens_used: record.tokens_used,
            token_budget: config.limits.token_budget,
            live: children.values().filter(|c| c.is_live()).count() as u32,
            max_parallel: config.limits.max_parallel,
            spawned_total: record.spawned_total,
            max_sessions: config.limits.max_sessions,
        }
    }
}

/// The refusal a spawn meets under `gate`, ignoring pause (FR-13 ignores it;
/// FR-10 checks it separately). Order: budget, maxParallel, maxSessions.
pub(crate) fn gate_refusal(gate: &Gate) -> Option<AppError> {
    if let Some(budget) = gate.token_budget.filter(|b| gate.tokens_used >= *b) {
        return Some(AppError::with_detail(
            ErrorCode::OrchestratorBudgetReached,
            "the orchestrator's token budget is reached",
            serde_json::json!({ "tokensUsed": gate.tokens_used, "tokenBudget": budget }),
        ));
    }
    if gate.live >= gate.max_parallel {
        return Some(AppError::with_detail(
            ErrorCode::OrchestratorLimit,
            format!("{} sessions are already running", gate.live),
            serde_json::json!({ "limit": "maxParallel", "value": gate.max_parallel }),
        ));
    }
    if gate.spawned_total >= gate.max_sessions {
        return Some(AppError::with_detail(
            ErrorCode::OrchestratorLimit,
            format!("{} sessions were already spawned", gate.spawned_total),
            serde_json::json!({ "limit": "maxSessions", "value": gate.max_sessions }),
        ));
    }
    None
}

/// FR-10 / §7: a queued step whose dependency failed, was blocked or dropped,
/// or whose dependency's session errored or was removed, becomes `blocked`.
/// Dependencies are earlier steps, so one in-order pass is transitive.
/// Returns whether anything changed.
pub(crate) fn mark_blocked(
    plan: &mut OrchestratorPlan,
    children: &HashMap<String, ChildView>,
) -> bool {
    let mut changed = false;
    for i in 0..plan.steps.len() {
        if plan.steps[i].state != PlanStepState::Queued {
            continue;
        }
        let dead = plan.steps[i].depends_on.iter().any(|d| {
            let Some(dep) = plan.steps.get(*d as usize - 1) else {
                return true;
            };
            match dep.state {
                PlanStepState::Failed | PlanStepState::Blocked | PlanStepState::Dropped => true,
                PlanStepState::Spawned => dep
                    .session_id
                    .as_ref()
                    .and_then(|id| children.get(id))
                    .is_none_or(|c| c.status == crate::session::status::ERROR),
                _ => false,
            }
        });
        if dead {
            plan.steps[i].state = PlanStepState::Blocked;
            changed = true;
        }
    }
    changed
}

/// FR-10: the queued steps to spawn now, in index order, within the gate.
pub(crate) fn ready_steps(
    plan: &OrchestratorPlan,
    children: &HashMap<String, ChildView>,
    gate: &Gate,
) -> Vec<u32> {
    if plan.state != PlanState::Approved || gate.paused {
        return Vec::new();
    }
    let mut picked = Vec::new();
    for step in &plan.steps {
        let next = Gate {
            live: gate.live + picked.len() as u32,
            spawned_total: gate.spawned_total + picked.len() as u32,
            ..*gate
        };
        if gate_refusal(&next).is_some() {
            break;
        }
        if step.state != PlanStepState::Queued {
            continue;
        }
        let deps_settled = step.depends_on.iter().all(|d| {
            plan.steps.get(*d as usize - 1).is_some_and(|dep| {
                dep.state == PlanStepState::Spawned
                    && dep
                        .session_id
                        .as_ref()
                        .and_then(|id| children.get(id))
                        .is_some_and(ChildView::is_settled)
            })
        });
        if deps_settled {
            picked.push(step.index);
        }
    }
    picked
}

/// A worktree request resolved for a child (FR-11).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct WorktreeSpec {
    pub branch: String,
    /// `None` ⇒ the repo's default base, resolved by git at spawn time.
    pub base_ref: Option<String>,
}

/// Every `session_create` input of one step, resolved: the step's value, else
/// `childDefaults`, else the project's default (FR-11).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SpawnInputs {
    pub project_id: String,
    pub project_name: String,
    pub cwd: String,
    pub name: String,
    pub prompt: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub runtime: Option<String>,
    pub allow_git: bool,
    pub account_id: Option<String>,
    pub response_mode: Option<String>,
    pub worktree: Option<WorktreeSpec>,
}

/// FR-11's default branch: `orch/<orchestrator name>/<step name>`, the
/// orchestrator name slugged the way worktree paths are.
pub(crate) fn default_branch_for(orchestrator_name: &str, step_name: &str) -> String {
    format!(
        "orch/{}/{}",
        crate::session::worktree::worktree_slug(orchestrator_name),
        step_name
    )
}

pub(crate) fn resolve_spawn(
    step: &PlanStep,
    project: &ProjectSnapshot,
    config: &OrchestratorConfig,
    orchestrator_name: &str,
) -> SpawnInputs {
    let d = &config.child_defaults;
    SpawnInputs {
        project_id: project.id.clone(),
        project_name: project.name.clone(),
        cwd: project.root.clone(),
        name: step.name.clone(),
        prompt: step.brief.clone(),
        model: step
            .model
            .clone()
            .or_else(|| d.model.clone())
            .or_else(|| project.model_id.clone()),
        effort: d.effort.clone().or_else(|| project.effort.clone()),
        permission_mode: d
            .permission_mode
            .clone()
            .or_else(|| project.permission_mode.clone()),
        runtime: project.runtime.clone(),
        // childDefaults.allowGit is always present, so it always wins.
        allow_git: d.allow_git,
        account_id: project.account_id.clone(),
        response_mode: project.response_mode.clone(),
        worktree: d.worktree.then(|| WorktreeSpec {
            branch: step
                .branch
                .clone()
                .unwrap_or_else(|| default_branch_for(orchestrator_name, &step.name)),
            base_ref: d.base_ref.clone(),
        }),
    }
}

// ---------- spawning ----------

/// The repo's default base for a worktree child — the same fallback the New
/// task dialog uses (`probe.defaultBranch || 'main'`).
fn default_base(cwd: &str) -> String {
    let host = crate::diff::GitHost::of(cwd);
    let root = crate::diff::repo_root(&host, cwd);
    let remote = crate::session::worktree::git::remote_name(&host, &root);
    let branch = crate::session::worktree::git::default_branch(&host, &root, remote.as_deref());
    if branch.trim().is_empty() {
        "main".into()
    } else {
        branch
    }
}

/// FR-11: create the child through `session_create` (parent = the
/// orchestrator), then send the brief through `session_send`. A send failure
/// leaves the child spawned (it exists); only a create failure fails the step.
fn spawn_child(
    app: &AppHandle,
    orchestrator: &str,
    inputs: SpawnInputs,
) -> Result<String, AppError> {
    let worktree = inputs.worktree.map(|wt| {
        let base_ref = wt.base_ref.unwrap_or_else(|| default_base(&inputs.cwd));
        serde_json::from_value::<crate::session::WorktreeCreateInput>(serde_json::json!({
            "branch": wt.branch, "baseRef": base_ref
        }))
        .expect("WorktreeCreateInput shape")
    });
    let created = crate::session::session_create(
        app.clone(),
        app.state::<Engine>(),
        inputs.cwd,
        Some(inputs.name),
        inputs.model,
        inputs.effort,
        inputs.permission_mode,
        inputs.runtime,
        Some(inputs.allow_git),
        Some(inputs.project_id),
        inputs.account_id,
        worktree,
        None,
        None,
        None,
        inputs.response_mode,
        None,
        None,
        None,
        None,
        Some(orchestrator.to_string()),
        None,
    );
    let id = match created {
        crate::ipc::IpcResult::Ok { data, .. } => data
            .get("id")
            .and_then(Value::as_str)
            .map(String::from)
            .ok_or_else(|| {
                AppError::new(ErrorCode::SpawnFailed, "session_create returned no id")
            })?,
        crate::ipc::IpcResult::Err { error, .. } => return Err(error),
    };
    let _ = crate::session::session_send(app.clone(), id.clone(), inputs.prompt, None);
    Ok(id)
}

/// Spawn step `index` of plan `plan_id` and record the outcome on the step.
/// Must be called with the scheduling lock held.
fn spawn_and_record(app: &AppHandle, orchestrator: &str, plan_id: &str, index: u32) {
    let registry = app.state::<Orchestrators>();
    let engine = app.state::<Engine>();
    let Some(config) = engine.orchestrator_config(orchestrator) else {
        return;
    };
    let name = engine.name_of(orchestrator).unwrap_or_default();
    let Some(step) = registry.with_entry(orchestrator, |e| {
        e.record
            .plan
            .as_ref()
            .filter(|p| p.id == plan_id)
            .and_then(|p| p.steps.get(index as usize - 1).cloned())
    }) else {
        return;
    };
    let outcome = crate::project::project_snapshots(app)
        .into_iter()
        .find(|p| p.id == step.project_id)
        .ok_or_else(|| AppError::new(ErrorCode::ProjectNotFound, crate::project::NOT_FOUND_MSG))
        .and_then(|project| {
            spawn_child(
                app,
                orchestrator,
                resolve_spawn(&step, &project, &config, &name),
            )
        });
    registry.with_entry(orchestrator, |e| {
        if outcome.is_ok() {
            e.record.spawned_total += 1;
        }
        let Some(step) = e
            .record
            .plan
            .as_mut()
            .filter(|p| p.id == plan_id)
            .and_then(|p| p.steps.get_mut(index as usize - 1))
        else {
            return;
        };
        match &outcome {
            Ok(id) => {
                step.state = PlanStepState::Spawned;
                step.session_id = Some(id.clone());
                step.error = None;
            }
            Err(error) => {
                step.state = PlanStepState::Failed;
                step.error = Some(error.message.clone());
            }
        }
    });
}

/// One scheduling pass under the scheduling lock (FR-10).
fn run_locked(app: &AppHandle, orchestrator: &str) {
    let engine = app.state::<Engine>();
    let registry = app.state::<Orchestrators>();
    let Some(config) = engine.orchestrator_config(orchestrator) else {
        return;
    };
    let children = engine.children_of(orchestrator);
    let (plan_id, picks) = registry.with_entry(orchestrator, |e| {
        let gate = Gate::of(&e.record, &config, &children);
        match e.record.plan.as_mut() {
            Some(plan) if plan.state == PlanState::Approved => {
                mark_blocked(plan, &children);
                (plan.id.clone(), ready_steps(plan, &children, &gate))
            }
            _ => (String::new(), Vec::new()),
        }
    });
    for index in picks {
        spawn_and_record(app, orchestrator, &plan_id, index);
    }
    commit(app, orchestrator);
}

/// FR-10: re-run the scheduler — after an approval, a child's status change,
/// a start-now, an unpause or a limits change. Synchronous: callers are
/// command threads or the event hook's own thread, never a stream thread.
pub(crate) fn run(app: &AppHandle, orchestrator: &str) {
    let Some(registry) = app.try_state::<Orchestrators>() else {
        return;
    };
    let _scheduling = registry.scheduling();
    run_locked(app, orchestrator);
}

/// FR-13 — `orchestrator_startStep`: spawn a `queued` or `blocked` step now,
/// ignoring dependencies and pause but not maxParallel / maxSessions / the
/// budget. A spawn failure is recorded on the step (FR-11), not returned.
pub(crate) fn start_step(app: &AppHandle, orchestrator: &str, index: u32) -> Result<(), AppError> {
    let engine = app.state::<Engine>();
    let config = require_orchestrator(&engine, orchestrator)?;
    let registry = app.state::<Orchestrators>();
    let _scheduling = registry.scheduling();
    let children = engine.children_of(orchestrator);
    let plan_id = registry.with_entry(orchestrator, |e| -> Result<String, AppError> {
        let gate = Gate::of(&e.record, &config, &children);
        let plan = e
            .record
            .plan
            .as_ref()
            .filter(|p| p.state == PlanState::Approved)
            .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "no approved plan"))?;
        let step = plan
            .steps
            .iter()
            .find(|s| s.index == index)
            .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "no such step"))?;
        if !matches!(step.state, PlanStepState::Queued | PlanStepState::Blocked) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "only a queued or blocked step can be started",
            ));
        }
        if let Some(refusal) = gate_refusal(&gate) {
            return Err(refusal);
        }
        Ok(plan.id.clone())
    })?;
    spawn_and_record(app, orchestrator, &plan_id, index);
    run_locked(app, orchestrator);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::config::tests::sample_config;

    fn step(index: u32, deps: &[u32], state: PlanStepState, session: Option<&str>) -> PlanStep {
        PlanStep {
            index,
            name: format!("s{index}"),
            project_id: "p1".into(),
            brief: "b".into(),
            branch: None,
            model: None,
            depends_on: deps.to_vec(),
            state,
            session_id: session.map(String::from),
            error: None,
            argv_preview: String::new(),
        }
    }

    fn plan(steps: Vec<PlanStep>) -> OrchestratorPlan {
        OrchestratorPlan {
            id: "plan".into(),
            state: PlanState::Approved,
            steps,
            proposed_at: 1,
            decided_at: Some(2),
        }
    }

    fn view(status: &str, queue_empty: bool) -> ChildView {
        ChildView {
            status: status.into(),
            queue_empty,
        }
    }

    fn gate(live: u32, max_parallel: u32) -> Gate {
        Gate {
            paused: false,
            tokens_used: 0,
            token_budget: None,
            live,
            max_parallel,
            spawned_total: 0,
            max_sessions: 8,
        }
    }

    use PlanStepState::*;

    #[test]
    fn dependency_free_steps_spawn_up_to_max_parallel() {
        let p = plan(vec![
            step(1, &[], Queued, None),
            step(2, &[], Queued, None),
            step(3, &[], Queued, None),
        ]);
        assert_eq!(ready_steps(&p, &HashMap::new(), &gate(0, 2)), vec![1, 2]);
        assert_eq!(ready_steps(&p, &HashMap::new(), &gate(1, 2)), vec![1]);
        assert!(ready_steps(&p, &HashMap::new(), &gate(2, 2)).is_empty());
    }

    #[test]
    fn a_dependent_step_waits_until_its_dependencies_are_settled() {
        let p = plan(vec![
            step(1, &[], Spawned, Some("c1")),
            step(2, &[], Spawned, Some("c2")),
            step(3, &[1, 2], Queued, None),
        ]);
        let mut kids = HashMap::from([
            ("c1".to_string(), view("idle", true)),
            ("c2".to_string(), view("running", true)),
        ]);
        assert!(ready_steps(&p, &kids, &gate(1, 4)).is_empty());
        kids.insert("c2".into(), view("idle", false));
        assert!(
            ready_steps(&p, &kids, &gate(0, 4)).is_empty(),
            "queue not empty"
        );
        kids.insert("c2".into(), view("done", true));
        assert_eq!(ready_steps(&p, &kids, &gate(0, 4)), vec![3]);
    }

    #[test]
    fn pause_budget_and_max_sessions_stop_scheduling() {
        let p = plan(vec![step(1, &[], Queued, None)]);
        let none = HashMap::new();
        let paused = Gate {
            paused: true,
            ..gate(0, 4)
        };
        assert!(ready_steps(&p, &none, &paused).is_empty());
        let spent = Gate {
            tokens_used: 10_000,
            token_budget: Some(10_000),
            ..gate(0, 4)
        };
        assert!(ready_steps(&p, &none, &spent).is_empty());
        let full = Gate {
            spawned_total: 8,
            ..gate(0, 4)
        };
        assert!(ready_steps(&p, &none, &full).is_empty());
        let mut proposed = p.clone();
        proposed.state = PlanState::Proposed;
        assert!(ready_steps(&proposed, &none, &gate(0, 4)).is_empty());
    }

    #[test]
    fn an_errored_removed_or_failed_dependency_blocks_its_dependents_transitively() {
        let mut p = plan(vec![
            step(1, &[], Spawned, Some("c1")),
            step(2, &[1], Queued, None),
            step(3, &[2], Queued, None),
            step(4, &[], Failed, None),
            step(5, &[4], Queued, None),
            step(6, &[], Spawned, Some("gone")),
            step(7, &[6], Queued, None),
        ]);
        let kids = HashMap::from([("c1".to_string(), view("error", true))]);
        assert!(mark_blocked(&mut p, &kids));
        let states: Vec<_> = p.steps.iter().map(|s| s.state).collect();
        assert_eq!(
            states,
            vec![Spawned, Blocked, Blocked, Failed, Blocked, Spawned, Blocked]
        );
        assert!(!mark_blocked(&mut p, &kids));
    }

    #[test]
    fn a_running_dependency_does_not_block() {
        let mut p = plan(vec![
            step(1, &[], Spawned, Some("c1")),
            step(2, &[1], Queued, None),
        ]);
        let kids = HashMap::from([("c1".to_string(), view("running", true))]);
        assert!(!mark_blocked(&mut p, &kids));
    }

    #[test]
    fn gate_refusals_carry_their_codes_and_details() {
        let budget = gate_refusal(&Gate {
            tokens_used: 12_000,
            token_budget: Some(10_000),
            ..gate(0, 4)
        })
        .unwrap();
        assert_eq!(budget.code, ErrorCode::OrchestratorBudgetReached);
        assert_eq!(
            budget.detail,
            Some(serde_json::json!({ "tokensUsed": 12_000, "tokenBudget": 10_000 }))
        );
        let parallel = gate_refusal(&gate(4, 4)).unwrap();
        assert_eq!(
            parallel.detail,
            Some(serde_json::json!({ "limit": "maxParallel", "value": 4 }))
        );
        let total = gate_refusal(&Gate {
            spawned_total: 8,
            ..gate(0, 4)
        })
        .unwrap();
        assert_eq!(
            total.detail,
            Some(serde_json::json!({ "limit": "maxSessions", "value": 8 }))
        );
        assert!(gate_refusal(&Gate {
            paused: true,
            ..gate(0, 4)
        })
        .is_none());
    }

    #[test]
    fn spawn_inputs_resolve_step_then_child_defaults_then_project() {
        let mut config = sample_config();
        config.child_defaults.effort = Some("high".into());
        config.child_defaults.allow_git = true;
        let project = ProjectSnapshot {
            id: "p1".into(),
            name: "web".into(),
            root: "/repo/web".into(),
            model_id: Some("sonnet".into()),
            effort: Some("low".into()),
            permission_mode: Some("acceptEdits".into()),
            allow_git: Some(false),
            ..Default::default()
        };
        let mut s = step(1, &[], Queued, None);
        s.name = "api".into();
        let r = resolve_spawn(&s, &project, &config, "Release 0.47");
        assert_eq!(r.cwd, "/repo/web");
        assert_eq!(r.model.as_deref(), Some("sonnet"), "project default");
        assert_eq!(r.effort.as_deref(), Some("high"), "child default");
        assert_eq!(r.permission_mode.as_deref(), Some("acceptEdits"));
        assert!(r.allow_git);
        assert_eq!(r.prompt, "b");
        assert_eq!(
            r.worktree,
            Some(WorktreeSpec {
                branch: "orch/release-0.47/api".into(),
                base_ref: None
            })
        );
        config.child_defaults.model = Some("opus".into());
        assert_eq!(
            resolve_spawn(&s, &project, &config, "o").model.as_deref(),
            Some("opus")
        );
        s.model = Some("haiku".into());
        s.branch = Some("feat/x".into());
        config.child_defaults.base_ref = Some("origin/dev".into());
        let r = resolve_spawn(&s, &project, &config, "o");
        assert_eq!(r.model.as_deref(), Some("haiku"), "step value wins");
        assert_eq!(
            r.worktree,
            Some(WorktreeSpec {
                branch: "feat/x".into(),
                base_ref: Some("origin/dev".into())
            })
        );
        config.child_defaults.worktree = false;
        assert_eq!(resolve_spawn(&s, &project, &config, "o").worktree, None);
    }
}
