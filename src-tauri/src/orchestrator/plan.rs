//! FR-5..FR-9, FR-12: plan validation, the argv preview, and the proposal /
//! decision / withdrawal lifecycle. The record operations are pure over an
//! `OrchestratorRecord`; the `AppHandle` wrappers lock → mutate → unlock →
//! commit, and run the scheduler after an approval.

use super::*;
use crate::project::ProjectSnapshot;

fn invalid(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

/// A step-level failure: FR-5's `detail: {step: <1-based index>}`, plus any
/// code-specific keys.
fn step_error(code: ErrorCode, message: impl Into<String>, step: u32, extra: Value) -> AppError {
    let mut detail = serde_json::json!({ "step": step });
    if let (Some(d), Value::Object(more)) = (detail.as_object_mut(), extra) {
        d.extend(more);
    }
    AppError::with_detail(code, message, detail)
}

/// contract `PLAN_STEP_NAME_PATTERN` — `^[a-z0-9][a-z0-9._-]{0,63}$`.
pub(crate) fn valid_step_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let lower_alnum = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    name.len() <= 64
        && lower_alnum(first)
        && chars.all(|c| lower_alnum(c) || matches!(c, '.' | '_' | '-'))
}

/// `git check-ref-format --branch`'s rules, checked without spawning git
/// (validation must not touch a process). The spawn path re-checks with git
/// itself (`resolve_worktree`).
pub(crate) fn valid_ref_name(name: &str) -> bool {
    if name.is_empty()
        || name == "@"
        || name.starts_with('-')
        || name.starts_with('/')
        || name.ends_with('/')
        || name.ends_with('.')
        || name.ends_with(".lock")
        || name.contains("..")
        || name.contains("//")
        || name.contains("@{")
    {
        return false;
    }
    if name
        .chars()
        .any(|c| c.is_ascii_control() || " ~^:?*[\\\u{7f}".contains(c))
    {
        return false;
    }
    name.split('/')
        .all(|part| !part.starts_with('.') && !part.ends_with(".lock"))
}

/// FR-5: `project` resolves by id, else by exact name; an in-scope match wins
/// over an out-of-scope one of the same name.
pub(crate) fn resolve_project<'a>(
    projects: &'a [ProjectSnapshot],
    scope: &[String],
    token: &str,
    step: u32,
) -> Result<&'a ProjectSnapshot, AppError> {
    let in_scope = |p: &&ProjectSnapshot| scope.contains(&p.id);
    let found = projects
        .iter()
        .find(|p| p.id == token)
        .or_else(|| projects.iter().filter(|p| p.name == token).find(in_scope))
        .or_else(|| projects.iter().find(|p| p.name == token));
    match found {
        None => Err(step_error(
            ErrorCode::ProjectNotFound,
            crate::project::NOT_FOUND_MSG,
            step,
            serde_json::json!({ "project": token }),
        )),
        Some(p) if !scope.contains(&p.id) => Err(step_error(
            ErrorCode::OrchestratorOutOfScope,
            format!("project '{token}' is not in this orchestrator's scope"),
            step,
            serde_json::json!({ "project": token }),
        )),
        Some(p) => Ok(p),
    }
}

/// What a plan is validated against.
pub(crate) struct PlanContext<'a> {
    pub config: &'a OrchestratorConfig,
    pub orchestrator_name: &'a str,
    pub projects: &'a [ProjectSnapshot],
    pub spawned_total: u32,
    pub known_model: &'a dyn Fn(&str) -> bool,
}

fn limit_error(limit: &str, value: u32) -> AppError {
    AppError::with_detail(
        ErrorCode::OrchestratorLimit,
        format!("the plan exceeds {limit} ({value})"),
        serde_json::json!({ "limit": limit, "value": value }),
    )
}

/// FR-5 (and FR-9's re-validation of the user's edits): validate in order,
/// first failure wins, and build the `draft` steps — indices 1…n in the order
/// given, each with its core-built `argvPreview` (FR-6).
pub(crate) fn validate_steps(
    steps: &[PlanStepInput],
    ctx: &PlanContext<'_>,
) -> Result<Vec<PlanStep>, AppError> {
    let max_sessions = ctx.config.limits.max_sessions;
    if steps.is_empty() {
        return Err(invalid("a plan needs at least one step"));
    }
    if steps.len() > max_sessions as usize {
        return Err(limit_error("maxSessions", max_sessions));
    }
    let mut out: Vec<PlanStep> = Vec::with_capacity(steps.len());
    for (i, input) in steps.iter().enumerate() {
        let index = i as u32 + 1;
        if !valid_step_name(&input.name) {
            return Err(step_error(
                ErrorCode::InvalidInput,
                "a step name must match ^[a-z0-9][a-z0-9._-]{0,63}$",
                index,
                Value::Null,
            ));
        }
        if out.iter().any(|s| s.name == input.name) {
            return Err(step_error(
                ErrorCode::InvalidInput,
                format!("step name '{}' is used twice", input.name),
                index,
                Value::Null,
            ));
        }
        let project = resolve_project(ctx.projects, &ctx.config.scope, &input.project, index)?;
        if !config::valid_text(&input.brief) {
            return Err(step_error(
                ErrorCode::InvalidInput,
                format!("a brief must be 1–{} characters", config::TEXT_MAX),
                index,
                Value::Null,
            ));
        }
        let mut depends_on = input.depends_on.clone().unwrap_or_default();
        if depends_on.iter().any(|d| *d == 0 || *d >= index) {
            return Err(step_error(
                ErrorCode::InvalidInput,
                "dependsOn may only name earlier steps",
                index,
                Value::Null,
            ));
        }
        depends_on.sort_unstable();
        depends_on.dedup();
        let model = input.model.clone().filter(|m| !m.trim().is_empty());
        if let Some(m) = model.as_deref() {
            if !(ctx.known_model)(m) {
                return Err(step_error(
                    ErrorCode::InvalidInput,
                    "the step's model is not in the catalog",
                    index,
                    Value::Null,
                ));
            }
        }
        let branch = input.branch.clone().filter(|b| !b.trim().is_empty());
        if let Some(b) = branch.as_deref() {
            if !valid_ref_name(b) {
                return Err(step_error(
                    ErrorCode::InvalidInput,
                    format!("'{b}' is not a valid branch name"),
                    index,
                    Value::Null,
                ));
            }
        }
        let mut step = PlanStep {
            index,
            name: input.name.clone(),
            project_id: project.id.clone(),
            brief: input.brief.clone(),
            branch,
            model,
            depends_on,
            state: PlanStepState::Draft,
            session_id: None,
            error: None,
            argv_preview: String::new(),
        };
        step.argv_preview = argv_preview(&scheduler::resolve_spawn(
            &step,
            project,
            ctx.config,
            ctx.orchestrator_name,
        ));
        out.push(step);
    }
    if out.len() as u32 + ctx.spawned_total > max_sessions {
        return Err(limit_error("maxSessions", max_sessions));
    }
    Ok(out)
}

/// POSIX single-quote, so the preview is a line a shell would run verbatim.
fn quote(s: &str) -> String {
    let plain = !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-/:@=+".contains(c));
    if plain {
        s.to_string()
    } else {
        format!("'{}'", s.replace('\'', "'\\''"))
    }
}

/// FR-6: the `francois new …` line that spawns this step, built from the
/// RESOLVED inputs (FR-11). cli-companion's `francois new` flag spelling is
/// not in this branch; this follows its spec's long-flag form.
pub(crate) fn argv_preview(s: &scheduler::SpawnInputs) -> String {
    let mut argv: Vec<String> = vec![
        "francois".into(),
        "new".into(),
        "--project".into(),
        quote(&s.project_name),
        "--name".into(),
        quote(&s.name),
    ];
    let mut flag = |k: &str, v: &Option<String>| {
        if let Some(v) = v {
            argv.push(k.into());
            argv.push(quote(v));
        }
    };
    flag("--model", &s.model);
    flag("--effort", &s.effort);
    flag("--permission-mode", &s.permission_mode);
    if let Some(wt) = &s.worktree {
        argv.push("--worktree".into());
        argv.push(quote(&wt.branch));
        if let Some(base) = &wt.base_ref {
            argv.push("--base".into());
            argv.push(quote(base));
        }
    }
    if s.allow_git {
        argv.push("--allow-git".into());
    }
    argv.push("--prompt".into());
    argv.push(quote(&s.prompt));
    argv.join(" ")
}

// ---------- record operations (pure) ----------

/// FR-6/FR-12: open a new `proposed` plan. A pending one refuses it; an
/// approved one is superseded (its unspawned steps become `dropped` — they
/// leave the Fleet with it).
pub(crate) fn open_proposal(
    record: &mut OrchestratorRecord,
    plan_id: String,
    steps: Vec<PlanStep>,
    now: u64,
) -> Result<(), AppError> {
    if let Some(plan) = record.plan.as_mut() {
        match plan.state {
            PlanState::Proposed => return Err(invalid("a plan is already pending")),
            PlanState::Approved => drop_unspawned(plan),
            PlanState::Denied | PlanState::Withdrawn => {}
        }
    }
    record.plan = Some(OrchestratorPlan {
        id: plan_id,
        state: PlanState::Proposed,
        steps,
        proposed_at: now,
        decided_at: None,
    });
    Ok(())
}

/// FR-12 / FR-19: every step not yet spawned becomes `dropped`.
pub(crate) fn drop_unspawned(plan: &mut OrchestratorPlan) {
    for step in &mut plan.steps {
        if matches!(
            step.state,
            PlanStepState::Draft | PlanStepState::Queued | PlanStepState::Blocked
        ) {
            step.state = PlanStepState::Dropped;
        }
    }
}

/// FR-9: the plan addressed by `plan_id` must be the current one and
/// `proposed`.
fn pending_plan<'a>(
    record: &'a mut OrchestratorRecord,
    plan_id: &str,
) -> Result<&'a mut OrchestratorPlan, AppError> {
    let plan = record
        .plan
        .as_mut()
        .filter(|p| p.id == plan_id)
        .ok_or_else(|| invalid("no such plan"))?;
    if plan.state != PlanState::Proposed {
        return Err(AppError::with_detail(
            ErrorCode::PlanNotPending,
            "the plan is not pending",
            serde_json::json!({ "state": plan.state }),
        ));
    }
    Ok(plan)
}

/// FR-9: `approve` (with the user's edited, already re-validated steps, if
/// any) or `deny`. Approved steps become `queued`.
pub(crate) fn decide(
    record: &mut OrchestratorRecord,
    plan_id: &str,
    approve: bool,
    edited: Option<Vec<PlanStep>>,
    now: u64,
) -> Result<PlanProposeResult, AppError> {
    let plan = pending_plan(record, plan_id)?;
    if let Some(steps) = edited.filter(|_| approve) {
        plan.steps = steps;
    }
    plan.decided_at = Some(now);
    let decision = if approve {
        plan.state = PlanState::Approved;
        for step in &mut plan.steps {
            step.state = PlanStepState::Queued;
        }
        PlanDecision::Approved
    } else {
        plan.state = PlanState::Denied;
        PlanDecision::Denied
    };
    Ok(PlanProposeResult {
        decision,
        plan: plan.clone(),
    })
}

/// FR-8 / §6: the proposing client went away (or the app relaunched) — the
/// pending plan becomes `withdrawn`. `None` when `plan_id` is not pending.
pub(crate) fn withdraw(
    record: &mut OrchestratorRecord,
    plan_id: &str,
    now: u64,
) -> Option<PlanProposeResult> {
    let plan = pending_plan(record, plan_id).ok()?;
    plan.state = PlanState::Withdrawn;
    plan.decided_at = Some(now);
    Some(PlanProposeResult {
        decision: PlanDecision::Withdrawn,
        plan: plan.clone(),
    })
}

// ---------- AppHandle wrappers ----------

/// What `propose_plan` hands the socket server.
pub enum PlanProposal {
    /// FR-7: `askBeforeSpawn` is off — approved at once; return immediately.
    Decided(PlanProposeResult),
    /// FR-8: block on `receiver` (no timeout) until the user decides. If the
    /// client disconnects first, call `withdraw_plan(app, orchestrator,
    /// plan_id)`.
    Pending {
        orchestrator: String,
        plan_id: String,
        receiver: mpsc::Receiver<PlanProposeResult>,
    },
}

fn plan_context_inputs(
    app: &AppHandle,
    session_id: &str,
) -> Result<(OrchestratorConfig, String, Vec<ProjectSnapshot>), AppError> {
    let engine = app.state::<Engine>();
    let config = engine
        .orchestrator_config(session_id)
        .ok_or_else(not_an_orchestrator)?;
    let name = engine.name_of(session_id).unwrap_or_default();
    Ok((config, name, crate::project::project_snapshots(app)))
}

/// FR-5..FR-8 — `plan.propose`. Called by the cli-companion socket server
/// (not yet built) with the request's resolved `caller` (FR-20,
/// `resolve_caller`). The caller must be an orchestrator.
pub fn propose_plan(
    app: &AppHandle,
    caller: &str,
    steps: Vec<PlanStepInput>,
) -> Result<PlanProposal, AppError> {
    let registry = app.state::<Orchestrators>();
    let (config, name, projects) = plan_context_inputs(app, caller)?;
    let spawned_total = registry.with_entry(caller, |e| e.record.spawned_total);
    let known = hooks::known_models(app, caller);
    let validated = validate_steps(
        &steps,
        &PlanContext {
            config: &config,
            orchestrator_name: &name,
            projects: &projects,
            spawned_total,
            known_model: &|m| known.as_ref().is_none_or(|ids| ids.iter().any(|i| i == m)),
        },
    )?;
    let plan_id = crate::session::uuid();
    let now = crate::session::now_ms();
    let outcome = registry.with_entry(caller, |e| -> Result<PlanProposal, AppError> {
        open_proposal(&mut e.record, plan_id.clone(), validated, now)?;
        if !config.ask_before_spawn {
            return Ok(PlanProposal::Decided(decide(
                &mut e.record,
                &plan_id,
                true,
                None,
                now,
            )?));
        }
        let (tx, rx) = mpsc::channel();
        e.pending = Some(PendingProposal {
            plan_id: plan_id.clone(),
            reply: tx,
        });
        Ok(PlanProposal::Pending {
            orchestrator: caller.to_string(),
            plan_id: plan_id.clone(),
            receiver: rx,
        })
    })?;
    commit(app, caller);
    if matches!(outcome, PlanProposal::Decided(_)) {
        scheduler::run(app, caller);
    }
    Ok(outcome)
}

/// FR-8: the `plan.propose` client disconnected — withdraw the plan it was
/// waiting on. Called by the cli-companion socket server (not yet built).
/// A no-op when that plan is no longer pending.
pub fn withdraw_plan(app: &AppHandle, orchestrator: &str, plan_id: &str) {
    let Some(registry) = app.try_state::<Orchestrators>() else {
        return;
    };
    let now = crate::session::now_ms();
    let (result, reply) = registry.with_entry(orchestrator, |e| {
        let result = withdraw(&mut e.record, plan_id, now);
        let reply = e.pending.take_if(|p| p.plan_id == plan_id).map(|p| p.reply);
        (result, reply)
    });
    if let (Some(result), Some(reply)) = (result, reply) {
        let _ = reply.send(result);
    }
    commit(app, orchestrator);
}

/// FR-9 — `orchestrator_decidePlan`'s body.
pub(crate) fn decide_plan(
    app: &AppHandle,
    session_id: &str,
    plan_id: &str,
    decision: &str,
    edits: Option<Vec<PlanStepInput>>,
) -> Result<OrchestratorState, AppError> {
    let engine = app.state::<Engine>();
    require_orchestrator(&engine, session_id)?;
    let approve = match decision {
        "approve" => true,
        "deny" => false,
        _ => return Err(invalid("decision must be 'approve' or 'deny'")),
    };
    let registry = app.state::<Orchestrators>();
    // PLAN_NOT_PENDING comes before any edit is looked at.
    let spawned_total = registry.with_entry(session_id, |e| {
        let spawned_total = e.record.spawned_total;
        pending_plan(&mut e.record, plan_id).map(|_| spawned_total)
    })?;
    // decision 2026-08-24 · api: every edit is validated before anything is
    // written — one bad step rejects the whole approval.
    let edited = match edits.filter(|_| approve) {
        Some(steps) => {
            let (config, name, projects) = plan_context_inputs(app, session_id)?;
            let known = hooks::known_models(app, session_id);
            Some(validate_steps(
                &steps,
                &PlanContext {
                    config: &config,
                    orchestrator_name: &name,
                    projects: &projects,
                    spawned_total,
                    known_model: &|m| known.as_ref().is_none_or(|ids| ids.iter().any(|i| i == m)),
                },
            )?)
        }
        None => None,
    };
    let now = crate::session::now_ms();
    let (result, reply) = registry.with_entry(session_id, |e| {
        let result = decide(&mut e.record, plan_id, approve, edited, now);
        let reply = result
            .is_ok()
            .then(|| e.pending.take_if(|p| p.plan_id == plan_id))
            .flatten()
            .map(|p| p.reply);
        (result, reply)
    });
    let result = result?;
    if let Some(reply) = reply {
        let _ = reply.send(result);
    }
    commit(app, session_id);
    if approve {
        scheduler::run(app, session_id);
    }
    current_state(app, session_id).ok_or_else(not_an_orchestrator)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::config::tests::sample_config;
    use serde_json::json;

    pub(crate) fn projects() -> Vec<ProjectSnapshot> {
        vec![
            ProjectSnapshot {
                id: "p1".into(),
                name: "web".into(),
                root: "/repo/web".into(),
                model_id: Some("sonnet".into()),
                ..Default::default()
            },
            ProjectSnapshot {
                id: "p2".into(),
                name: "api".into(),
                root: "/repo/api".into(),
                ..Default::default()
            },
            ProjectSnapshot {
                id: "p3".into(),
                name: "docs".into(),
                root: "/repo/docs".into(),
                ..Default::default()
            },
        ]
    }

    fn input(name: &str, project: &str, deps: &[u32]) -> PlanStepInput {
        PlanStepInput {
            name: name.into(),
            project: project.into(),
            brief: format!("do {name}"),
            branch: None,
            model: None,
            depends_on: (!deps.is_empty()).then(|| deps.to_vec()),
        }
    }

    fn validate(steps: &[PlanStepInput], spawned_total: u32) -> Result<Vec<PlanStep>, AppError> {
        let config = sample_config();
        let projects = projects();
        validate_steps(
            steps,
            &PlanContext {
                config: &config,
                orchestrator_name: "Release 0.47",
                projects: &projects,
                spawned_total,
                known_model: &|m| m == "opus" || m == "sonnet",
            },
        )
    }

    fn step_of(e: &AppError) -> Option<u64> {
        e.detail.as_ref()?.get("step")?.as_u64()
    }

    #[test]
    fn step_names_follow_the_pattern() {
        assert!(valid_step_name("api"));
        assert!(valid_step_name("0.fix_db-2"));
        assert!(valid_step_name(&"a".repeat(64)));
        assert!(!valid_step_name(&"a".repeat(65)));
        assert!(!valid_step_name(""));
        assert!(!valid_step_name("-api"));
        assert!(!valid_step_name("Api"));
        assert!(!valid_step_name("a b"));
    }

    #[test]
    fn ref_names_follow_git_rules() {
        assert!(valid_ref_name("feat/x"));
        assert!(valid_ref_name("orch/release-0.47/api"));
        for bad in [
            "",
            "@",
            "-x",
            "/x",
            "x/",
            "x.",
            "x.lock",
            "a..b",
            "a//b",
            "a@{b",
            "a b",
            "a~b",
            "a^b",
            "a:b",
            "a?b",
            "a*b",
            "a[b",
            "a\\b",
            "x/.hidden",
        ] {
            assert!(!valid_ref_name(bad), "{bad:?} must be refused");
        }
    }

    #[test]
    fn a_valid_plan_becomes_numbered_drafts_with_resolved_projects() {
        let steps = validate(&[input("api", "api", &[]), input("web", "p1", &[1])], 0).unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].index, 1);
        assert_eq!(steps[0].project_id, "p2");
        assert_eq!(steps[1].depends_on, vec![1]);
        assert!(steps.iter().all(|s| s.state == PlanStepState::Draft));
        assert!(steps[1]
            .argv_preview
            .starts_with("francois new --project web --name web"));
    }

    #[test]
    fn plan_size_is_bounded_by_max_sessions() {
        assert_eq!(validate(&[], 0).unwrap_err().code, ErrorCode::InvalidInput);
        let many: Vec<_> = (0..9).map(|i| input(&format!("s{i}"), "p1", &[])).collect();
        let e = validate(&many, 0).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorLimit);
        assert_eq!(
            e.detail,
            Some(json!({ "limit": "maxSessions", "value": 8 }))
        );
    }

    #[test]
    fn the_remaining_budget_counts_children_already_spawned() {
        let three: Vec<_> = (0..3).map(|i| input(&format!("s{i}"), "p1", &[])).collect();
        assert!(validate(&three, 5).is_ok());
        let e = validate(&three, 6).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorLimit);
        assert_eq!(step_of(&e), None);
    }

    #[test]
    fn the_first_failing_step_is_reported_by_its_index() {
        let e = validate(&[input("a", "p1", &[]), input("Bad", "p1", &[])], 0).unwrap_err();
        assert_eq!((e.code, step_of(&e)), (ErrorCode::InvalidInput, Some(2)));
        let e = validate(&[input("a", "p1", &[]), input("a", "p2", &[])], 0).unwrap_err();
        assert_eq!(step_of(&e), Some(2));
        let mut blank = input("b", "p1", &[]);
        blank.brief = "  ".into();
        assert_eq!(step_of(&validate(&[blank], 0).unwrap_err()), Some(1));
    }

    #[test]
    fn projects_resolve_by_id_or_name_and_must_be_in_scope() {
        let e = validate(&[input("a", "docs", &[])], 0).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchestratorOutOfScope);
        assert_eq!(e.detail, Some(json!({ "step": 1, "project": "docs" })));
        let e = validate(&[input("a", "nowhere", &[])], 0).unwrap_err();
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
        assert_eq!(
            validate(&[input("a", "web", &[])], 0).unwrap()[0].project_id,
            "p1"
        );
    }

    #[test]
    fn depends_on_may_only_name_earlier_steps() {
        let e = validate(&[input("a", "p1", &[1])], 0).unwrap_err();
        assert_eq!(step_of(&e), Some(1));
        let e = validate(&[input("a", "p1", &[]), input("b", "p1", &[0])], 0).unwrap_err();
        assert_eq!(step_of(&e), Some(2));
        let e = validate(&[input("a", "p1", &[]), input("b", "p1", &[3])], 0).unwrap_err();
        assert_eq!(step_of(&e), Some(2));
        let ok = validate(
            &[
                input("a", "p1", &[]),
                input("b", "p1", &[]),
                input("c", "p1", &[2, 1, 2]),
            ],
            0,
        )
        .unwrap();
        assert_eq!(ok[2].depends_on, vec![1, 2]);
    }

    #[test]
    fn model_and_branch_are_checked() {
        let mut m = input("a", "p1", &[]);
        m.model = Some("gpt-9".into());
        assert_eq!(step_of(&validate(&[m], 0).unwrap_err()), Some(1));
        let mut b = input("a", "p1", &[]);
        b.branch = Some("bad..ref".into());
        assert_eq!(step_of(&validate(&[b], 0).unwrap_err()), Some(1));
        let mut ok = input("a", "p1", &[]);
        ok.branch = Some("feat/a".into());
        ok.model = Some("opus".into());
        let steps = validate(&[ok], 0).unwrap();
        assert!(steps[0].argv_preview.contains("--worktree feat/a"));
        assert!(steps[0].argv_preview.contains("--model opus"));
    }

    #[test]
    fn the_preview_quotes_the_brief_verbatim() {
        let mut s = input("a", "p1", &[]);
        s.brief = "fix it's bug".into();
        let steps = validate(&[s], 0).unwrap();
        assert!(steps[0]
            .argv_preview
            .ends_with("--prompt 'fix it'\\''s bug'"));
        // FR-11: the default worktree branch is orch/<orchestrator>/<step>.
        assert!(steps[0]
            .argv_preview
            .contains("--worktree orch/release-0.47/a"));
    }

    fn proposed(record: &mut OrchestratorRecord) -> String {
        let steps = validate(&[input("a", "p1", &[]), input("b", "p1", &[1])], 0).unwrap();
        open_proposal(record, "plan-1".into(), steps, 10).unwrap();
        "plan-1".into()
    }

    #[test]
    fn one_pending_plan_at_a_time() {
        let mut record = OrchestratorRecord::default();
        proposed(&mut record);
        let e = open_proposal(&mut record, "plan-2".into(), vec![], 11).unwrap_err();
        assert_eq!(e.message, "a plan is already pending");
    }

    #[test]
    fn approval_queues_the_steps_and_edits_replace_the_proposal() {
        let mut record = OrchestratorRecord::default();
        let id = proposed(&mut record);
        let edited = validate(&[input("only", "p2", &[])], 0).unwrap();
        let result = decide(&mut record, &id, true, Some(edited), 20).unwrap();
        assert_eq!(result.decision, PlanDecision::Approved);
        assert_eq!(result.plan.steps.len(), 1);
        assert_eq!(result.plan.steps[0].name, "only");
        assert_eq!(result.plan.steps[0].state, PlanStepState::Queued);
        assert_eq!(result.plan.decided_at, Some(20));
        let again = decide(&mut record, &id, true, None, 21).unwrap_err();
        assert_eq!(again.code, ErrorCode::PlanNotPending);
        assert_eq!(again.detail, Some(json!({ "state": "approved" })));
    }

    #[test]
    fn denial_keeps_the_drafts_and_ignores_edits() {
        let mut record = OrchestratorRecord::default();
        let id = proposed(&mut record);
        let result = decide(&mut record, &id, false, Some(vec![]), 20).unwrap();
        assert_eq!(result.decision, PlanDecision::Denied);
        assert_eq!(result.plan.steps.len(), 2);
        assert!(result
            .plan
            .steps
            .iter()
            .all(|s| s.state == PlanStepState::Draft));
        assert_eq!(
            decide(&mut record, "other", true, None, 21)
                .unwrap_err()
                .code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn withdrawal_only_applies_to_the_pending_plan() {
        let mut record = OrchestratorRecord::default();
        let id = proposed(&mut record);
        assert!(withdraw(&mut record, "other", 30).is_none());
        let result = withdraw(&mut record, &id, 30).unwrap();
        assert_eq!(result.decision, PlanDecision::Withdrawn);
        assert_eq!(record.plan.as_ref().unwrap().state, PlanState::Withdrawn);
        assert!(withdraw(&mut record, &id, 31).is_none());
    }

    #[test]
    fn a_new_proposal_after_approval_drops_the_unspawned_steps() {
        let mut record = OrchestratorRecord::default();
        let id = proposed(&mut record);
        decide(&mut record, &id, true, None, 20).unwrap();
        let plan = record.plan.as_mut().unwrap();
        plan.steps[0].state = PlanStepState::Spawned;
        plan.steps[0].session_id = Some("c1".into());
        let mut old = plan.clone();
        drop_unspawned(&mut old);
        assert_eq!(old.steps[0].state, PlanStepState::Spawned);
        assert_eq!(old.steps[1].state, PlanStepState::Dropped);
        let steps = validate(&[input("c", "p1", &[])], 1).unwrap();
        open_proposal(&mut record, "plan-2".into(), steps, 40).unwrap();
        let plan = record.plan.as_ref().unwrap();
        assert_eq!(plan.id, "plan-2");
        assert_eq!(plan.state, PlanState::Proposed);
    }
}
