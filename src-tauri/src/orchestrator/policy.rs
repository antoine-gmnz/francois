//! orchestrator FR-7 (policy) and FR-8 (resolution), pure over a snapshot the
//! gate takes from its host. The whole request is checked before anything is
//! parked or created; the first failure refuses it entire with
//! `CLI_CAPABILITY_DENIED`, `detail: { reason, step? }`.
//!
//! Check order follows FR-7's list: `ticket` (jira-epic-cohorte FR-27, `plan_ticket.rs`), `scope`,
//! `escalation`, `model` (each over every step, in plan order), then `limit`, `budget`, `pending`,
//! `paused`.

use super::{GateDeniedReason, OrchestratorConfig, PlanStep, ProjectId};
use crate::cli::gate::SpawnStep;
use crate::ipc::{AppError, ErrorCode};

/// The model every session falls back to when nothing names one
/// (`session::DEFAULT_MODEL`, mirrored: `orchestrator` may not name `session`).
pub(crate) const FALLBACK_MODEL: &str = "sonnet";

/// One scope project as the gate sees it: the registry's view, intersected
/// with the orchestrator's scope (a project that left the registry is absent).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ScopeProjectInfo {
    pub id: ProjectId,
    pub name: String,
    /// The project's default model (`ProjectDefaults.modelId`).
    pub default_model: Option<String>,
    /// The project's default branch (FR-8 `baseRef` fallback).
    pub default_branch: String,
    /// `(id, label)` of the child account's catalog. Empty ⇒ unverifiable:
    /// every model passes the `model` check (a cold or offline catalog must
    /// not refuse every plan).
    pub catalog: Vec<(String, String)>,
}

/// Everything FR-7/FR-8 read, taken once per request.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PolicySnapshot {
    /// The orchestrator's display name (FR-11 `--parent`).
    pub name: String,
    pub config: OrchestratorConfig,
    /// The orchestrator's name, already made branch-safe by the host — the
    /// `<orchestrator name>` segment of the default branch (FR-8).
    pub branch_segment: String,
    pub scope: Vec<ScopeProjectInfo>,
    /// Started, done or queued steps (FR-7 `limit`).
    pub live_steps: u32,
    pub tokens_used: u64,
    pub paused: bool,
    /// Another request of this orchestrator is `awaitingApproval`.
    pub has_pending: bool,
    /// jira-epic-cohorte FR-27 `planned`: the keys the fleet's ticket steps hold, dropped ones
    /// excepted.
    pub planned_tickets: Vec<String>,
    /// The plan is the user's edit (FR-10), not the conductor's own: jira-epic-cohorte FR-37 lets it
    /// add a takeable ticket that was not chosen. Never true on the CLI's path (FR-29).
    pub user_edit: bool,
}

pub(crate) fn denied(reason: GateDeniedReason, step: Option<usize>) -> AppError {
    let reason_json = serde_json::to_value(reason).unwrap_or_default();
    let mut detail = serde_json::json!({ "reason": reason_json });
    if let Some(i) = step {
        detail["step"] = serde_json::json!(i);
    }
    let message = match reason {
        GateDeniedReason::NotOrchestrator => "only an orchestrator session may spawn sessions",
        GateDeniedReason::Nested => "a spawned session cannot spawn sessions",
        GateDeniedReason::Scope => "a step names a project outside the orchestrator's scope",
        GateDeniedReason::Escalation => {
            "a step asks for a looser permission mode than the children's default"
        }
        GateDeniedReason::Model => "a step names a model its account does not offer",
        GateDeniedReason::Limit => "the plan would exceed the orchestrator's session limit",
        GateDeniedReason::Budget => "the orchestrator's token budget is exhausted",
        GateDeniedReason::Pending => "another plan of this orchestrator is awaiting approval",
        GateDeniedReason::Paused => "the orchestrator's fleet is paused",
        GateDeniedReason::Ticket => "a step names a ticket the epic does not let it take",
    };
    AppError::with_detail(ErrorCode::CliCapabilityDenied, message, detail)
}

/// FR-7 `escalation`, the half that binds the conductor only: it may not move a
/// child to `auto` when the user picked a mode that asks. The user still may,
/// editing the plan (FR-10).
pub(crate) fn refuse_auto_climb(
    snap: &PolicySnapshot,
    steps: &[SpawnStep],
) -> Result<(), AppError> {
    if matches!(
        snap.config.child_defaults.permission_mode.as_str(),
        "auto" | "bypassPermissions"
    ) {
        return Ok(());
    }
    match steps
        .iter()
        .position(|s| s.permission_mode.as_deref() == Some("auto"))
    {
        Some(i) => Err(denied(GateDeniedReason::Escalation, Some(i + 1))),
        None => Ok(()),
    }
}

/// FR-7 `scope`: by id, or by name case-insensitively; omitted only when the
/// scope holds exactly one project.
fn project_of<'a>(snap: &'a PolicySnapshot, step: &SpawnStep) -> Option<&'a ScopeProjectInfo> {
    match step.project.as_deref() {
        None => match snap.scope.as_slice() {
            [only] => Some(only),
            _ => None,
        },
        Some(p) => snap
            .scope
            .iter()
            .find(|s| s.id == p)
            .or_else(|| snap.scope.iter().find(|s| s.name.eq_ignore_ascii_case(p))),
    }
}

fn model_known(project: &ScopeProjectInfo, model: &str) -> bool {
    project.catalog.is_empty() || project.catalog.iter().any(|(id, _)| id == model)
}

fn label_of(project: &ScopeProjectInfo, model: &str) -> String {
    project
        .catalog
        .iter()
        .find(|(id, _)| id == model)
        .map_or_else(|| model.to_string(), |(_, l)| l.clone())
}

/// FR-8 for one step whose project is already resolved.
fn resolve_step(snap: &PolicySnapshot, project: &ScopeProjectInfo, step: &SpawnStep) -> PlanStep {
    let d = &snap.config.child_defaults;
    let model_id = step
        .model
        .clone()
        .or_else(|| d.model_id.clone())
        .or_else(|| project.default_model.clone())
        .unwrap_or_else(|| FALLBACK_MODEL.to_string());
    let worktree = step.worktree.unwrap_or(d.worktree);
    let (branch, base_ref) = if worktree {
        (
            Some(
                step.branch
                    .clone()
                    .unwrap_or_else(|| format!("orch/{}/{}", snap.branch_segment, step.name)),
            ),
            Some(
                step.base_ref
                    .clone()
                    .or_else(|| d.base_ref.clone())
                    .unwrap_or_else(|| project.default_branch.clone()),
            ),
        )
    } else {
        (None, None)
    };
    PlanStep {
        name: step.name.clone(),
        task: step.task.clone(),
        project_id: project.id.clone(),
        project_name: project.name.clone(),
        model_label: label_of(project, &model_id),
        model_id,
        permission_mode: step
            .permission_mode
            .clone()
            .unwrap_or_else(|| d.permission_mode.clone()),
        worktree,
        branch,
        base_ref,
        after: step
            .after
            .iter()
            .flatten()
            .map(|&a| u32::try_from(a).unwrap_or(0))
            .collect(),
        ticket: None,
    }
}

/// FR-7 then FR-8. `steps` has already passed cli-companion FR-22's shape
/// checks. Returns the resolved plan, or the first refusal.
pub(crate) fn check_and_resolve(
    snap: &PolicySnapshot,
    steps: &[SpawnStep],
) -> Result<Vec<PlanStep>, AppError> {
    super::plan_ticket::check(
        snap.config.epic.as_ref(),
        &snap.planned_tickets,
        steps,
        snap.user_edit,
    )?;
    // A ticket step's project is its ticket's (`None` here); a sent one must be that one.
    let mut projects: Vec<Option<&ScopeProjectInfo>> = Vec::with_capacity(steps.len());
    for (i, step) in steps.iter().enumerate() {
        if let Some(resolved) = super::plan_ticket::resolve(snap, step) {
            if !super::plan_ticket::project_matches(
                snap,
                step.project.as_deref(),
                &resolved.project_id,
            ) {
                return Err(denied(GateDeniedReason::Scope, Some(i + 1)));
            }
            projects.push(None);
            continue;
        }
        let p = project_of(snap, step).ok_or(denied(GateDeniedReason::Scope, Some(i + 1)))?;
        projects.push(Some(p));
    }
    // A step may not climb above what the user chose at creation: bypass is only an
    // escalation when the children's default is something else.
    let bypass_granted = snap.config.child_defaults.permission_mode == "bypassPermissions";
    if let Some(i) = steps
        .iter()
        .position(|s| !bypass_granted && s.permission_mode.as_deref() == Some("bypassPermissions"))
    {
        return Err(denied(GateDeniedReason::Escalation, Some(i + 1)));
    }
    for (i, (step, project)) in steps.iter().zip(&projects).enumerate() {
        let Some(project) = project else {
            continue; // `model` skips ticket steps
        };
        if let Some(m) = step.model.as_deref() {
            if !model_known(project, m) {
                return Err(denied(GateDeniedReason::Model, Some(i + 1)));
            }
        }
    }
    let limits = &snap.config.limits;
    if u64::from(snap.live_steps) + steps.len() as u64 > u64::from(limits.max_sessions) {
        return Err(denied(GateDeniedReason::Limit, None));
    }
    if snap.tokens_used >= limits.token_budget {
        return Err(denied(GateDeniedReason::Budget, None));
    }
    if snap.has_pending {
        return Err(denied(GateDeniedReason::Pending, None));
    }
    if snap.paused {
        return Err(denied(GateDeniedReason::Paused, None));
    }
    Ok(steps
        .iter()
        .zip(projects)
        .filter_map(|(s, p)| match p {
            Some(p) => Some(resolve_step(snap, p, s)),
            None => super::plan_ticket::resolve(snap, s),
        })
        .collect())
}

#[cfg(test)]
pub(crate) mod testutil {
    use super::*;
    use crate::orchestrator::testutil::config;

    pub fn project(id: &str, name: &str) -> ScopeProjectInfo {
        ScopeProjectInfo {
            id: id.into(),
            name: name.into(),
            default_model: None,
            default_branch: "main".into(),
            catalog: vec![
                ("sonnet".into(), "Sonnet".into()),
                ("opus".into(), "Opus".into()),
            ],
        }
    }

    pub fn snapshot() -> PolicySnapshot {
        PolicySnapshot {
            name: "release 0.47".into(),
            config: config(),
            branch_segment: "release".into(),
            scope: vec![project("p1", "orbit"), project("p2", "docs")],
            live_steps: 0,
            tokens_used: 0,
            paused: false,
            has_pending: false,
            planned_tickets: vec![],
            user_edit: false,
        }
    }

    pub fn spawn_step(name: &str, project: Option<&str>) -> SpawnStep {
        SpawnStep {
            name: name.into(),
            task: format!("task {name}"),
            project: project.map(String::from),
            model: None,
            permission_mode: None,
            worktree: None,
            branch: None,
            base_ref: None,
            after: None,
            ticket: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testutil::*;
    use super::*;
    use serde_json::json;

    fn reason_of(e: AppError) -> serde_json::Value {
        assert_eq!(e.code, ErrorCode::CliCapabilityDenied);
        e.detail.unwrap()
    }

    #[test]
    fn scope_resolves_by_id_or_case_insensitive_name() {
        let steps = [spawn_step("a", Some("p2")), spawn_step("b", Some("ORBIT"))];
        let plan = check_and_resolve(&snapshot(), &steps).unwrap();
        assert_eq!(plan[0].project_id, "p2");
        assert_eq!(plan[0].project_name, "docs");
        assert_eq!(plan[1].project_id, "p1");
    }

    #[test]
    fn scope_refuses_an_outside_project_naming_its_step() {
        let steps = [
            spawn_step("a", Some("p1")),
            spawn_step("b", Some("orbit-web")),
        ];
        let d = reason_of(check_and_resolve(&snapshot(), &steps).unwrap_err());
        assert_eq!(d, json!({ "reason": "scope", "step": 2 }));
    }

    #[test]
    fn an_omitted_project_needs_a_single_project_scope() {
        let d = reason_of(check_and_resolve(&snapshot(), &[spawn_step("a", None)]).unwrap_err());
        assert_eq!(d, json!({ "reason": "scope", "step": 1 }));
        let mut one = snapshot();
        one.scope.truncate(1);
        let plan = check_and_resolve(&one, &[spawn_step("a", None)]).unwrap();
        assert_eq!(plan[0].project_id, "p1");
        let mut none = snapshot();
        none.scope.clear();
        let d = reason_of(check_and_resolve(&none, &[spawn_step("a", None)]).unwrap_err());
        assert_eq!(d["reason"], "scope");
    }

    #[test]
    fn escalation_refuses_bypass_permissions() {
        let mut s = spawn_step("b", Some("p1"));
        s.permission_mode = Some("bypassPermissions".into());
        let d = reason_of(
            check_and_resolve(&snapshot(), &[spawn_step("a", Some("p1")), s]).unwrap_err(),
        );
        assert_eq!(d, json!({ "reason": "escalation", "step": 2 }));
    }

    #[test]
    fn bypass_is_not_an_escalation_when_the_user_granted_it() {
        let mut snap = snapshot();
        snap.config.child_defaults.permission_mode = "bypassPermissions".into();
        let mut s = spawn_step("a", Some("p1"));
        s.permission_mode = Some("bypassPermissions".into());
        assert!(check_and_resolve(&snap, &[s]).is_ok());
    }

    #[test]
    fn the_conductor_cannot_climb_to_auto_unless_the_default_allows_it() {
        let mut s = spawn_step("a", Some("p1"));
        s.permission_mode = Some("auto".into());
        let steps = [spawn_step("z", Some("p1")), s];
        let mut snap = snapshot();
        for (mode, ok) in [
            ("default", false),
            ("plan", false),
            ("acceptEdits", false),
            ("auto", true),
            ("bypassPermissions", true),
        ] {
            snap.config.child_defaults.permission_mode = mode.into();
            let r = refuse_auto_climb(&snap, &steps);
            assert_eq!(r.is_ok(), ok, "{mode}");
            if let Err(e) = r {
                assert_eq!(reason_of(e), json!({ "reason": "escalation", "step": 2 }));
            }
        }
    }

    #[test]
    fn model_must_be_in_the_catalog_unless_the_catalog_is_empty() {
        let mut s = spawn_step("a", Some("p1"));
        s.model = Some("gpt-9".into());
        let d = reason_of(check_and_resolve(&snapshot(), std::slice::from_ref(&s)).unwrap_err());
        assert_eq!(d, json!({ "reason": "model", "step": 1 }));
        let mut cold = snapshot();
        cold.scope[0].catalog.clear();
        let plan = check_and_resolve(&cold, &[s]).unwrap();
        assert_eq!(plan[0].model_id, "gpt-9");
        assert_eq!(plan[0].model_label, "gpt-9");
    }

    #[test]
    fn limit_counts_live_steps_plus_the_new_ones() {
        let mut snap = snapshot();
        snap.live_steps = 7; // max_sessions 8
        let steps = [spawn_step("a", Some("p1")), spawn_step("b", Some("p1"))];
        let d = reason_of(check_and_resolve(&snap, &steps).unwrap_err());
        assert_eq!(d, json!({ "reason": "limit" }));
        assert!(check_and_resolve(&snap, &steps[..1]).is_ok());
    }

    #[test]
    fn budget_pending_and_paused_refuse_the_request() {
        let steps = [spawn_step("a", Some("p1"))];
        let mut s = snapshot();
        s.tokens_used = s.config.limits.token_budget;
        assert_eq!(
            reason_of(check_and_resolve(&s, &steps).unwrap_err())["reason"],
            "budget"
        );
        let mut s = snapshot();
        s.has_pending = true;
        assert_eq!(
            reason_of(check_and_resolve(&s, &steps).unwrap_err())["reason"],
            "pending"
        );
        let mut s = snapshot();
        s.paused = true;
        assert_eq!(
            reason_of(check_and_resolve(&s, &steps).unwrap_err())["reason"],
            "paused"
        );
    }

    #[test]
    fn checks_run_in_fr7_order() {
        // Out of scope AND paused: scope is reported first.
        let mut s = snapshot();
        s.paused = true;
        s.has_pending = true;
        let d = reason_of(check_and_resolve(&s, &[spawn_step("a", Some("nope"))]).unwrap_err());
        assert_eq!(d["reason"], "scope");
        // Pending before paused.
        let d = reason_of(check_and_resolve(&s, &[spawn_step("a", Some("p1"))]).unwrap_err());
        assert_eq!(d["reason"], "pending");
    }

    #[test]
    fn resolution_falls_back_step_then_defaults_then_project() {
        let mut snap = snapshot();
        snap.scope[0].default_model = Some("opus".into());
        snap.scope[0].default_branch = "trunk".into();
        let plan = check_and_resolve(&snap, &[spawn_step("api", Some("p1"))]).unwrap();
        let p = &plan[0];
        assert_eq!(p.model_id, "opus", "project default model");
        assert_eq!(p.model_label, "Opus");
        assert_eq!(p.permission_mode, "acceptEdits");
        assert!(p.worktree);
        assert_eq!(p.branch.as_deref(), Some("orch/release/api"));
        assert_eq!(p.base_ref.as_deref(), Some("trunk"));
        assert!(p.after.is_empty());

        snap.config.child_defaults.model_id = Some("sonnet".into());
        snap.config.child_defaults.base_ref = Some("dev".into());
        let plan = check_and_resolve(&snap, &[spawn_step("api", Some("p1"))]).unwrap();
        assert_eq!(plan[0].model_id, "sonnet", "childDefaults beat the project");
        assert_eq!(plan[0].base_ref.as_deref(), Some("dev"));

        let mut s = spawn_step("api", Some("p1"));
        s.model = Some("opus".into());
        s.permission_mode = Some("plan".into());
        s.branch = Some("feat/x".into());
        s.base_ref = Some("rel".into());
        s.after = Some(vec![]);
        let plan = check_and_resolve(&snap, &[s]).unwrap();
        assert_eq!(plan[0].model_id, "opus", "the step beats everything");
        assert_eq!(plan[0].permission_mode, "plan");
        assert_eq!(plan[0].branch.as_deref(), Some("feat/x"));
        assert_eq!(plan[0].base_ref.as_deref(), Some("rel"));
    }

    #[test]
    fn no_model_anywhere_falls_back_to_the_session_default() {
        let plan = check_and_resolve(&snapshot(), &[spawn_step("a", Some("p1"))]).unwrap();
        assert_eq!(plan[0].model_id, FALLBACK_MODEL);
        assert_eq!(plan[0].model_label, "Sonnet");
    }

    #[test]
    fn without_a_worktree_there_is_no_branch_or_base_ref() {
        let mut s = spawn_step("a", Some("p1"));
        s.worktree = Some(false);
        s.branch = Some("ignored".into());
        s.after = None;
        let plan = check_and_resolve(
            &snapshot(),
            &[s, {
                let mut b = spawn_step("b", Some("p1"));
                b.after = Some(vec![1]);
                b
            }],
        )
        .unwrap();
        assert!(!plan[0].worktree);
        assert_eq!(plan[0].branch, None);
        assert_eq!(plan[0].base_ref, None);
        assert_eq!(plan[1].after, vec![1]);
    }
}
