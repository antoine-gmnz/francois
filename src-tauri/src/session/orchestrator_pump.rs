//! orchestrator FR-12..FR-18, FR-25: the engine side of the fleet queue.
//!
//! Two halves. The `Engine` methods are plain state transitions over the
//! orchestrator's `PersistedFleet`, each under ONE `sessions_guard()`
//! (`orchestrator::queue` supplies the decisions); they never create a session.
//! The functions below them are the I/O: `pump` reserves startable steps under
//! the lock — marking them `active`, which is what stops two triggers
//! double-starting a step or exceeding `maxParallel` — then, with the lock
//! released, creates each child through the ordinary create path and sends its
//! task. Nothing here merges anything (acceptance: no code path merges).

use super::orchestrator_gate::{gate_of, ORCHESTRATOR_EVENT_CHANNEL};
use super::worktree::WorktreeCreateInput;
use super::{now_ms, persist, status, uuid, Engine};
use crate::ipc::{AppError, ErrorCode, IpcResult};
use crate::orchestrator::persist::PersistedFleet;
use crate::orchestrator::queue::{self, Outcome};
use crate::orchestrator::{FleetStep, OrchestratorEvent, OrchestratorLimits, SpawnPlan};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

/// FR-14: what a child's status says about its first turn; `None` while the
/// turn is still in flight (a parked approval or question included).
fn outcome_of(status: &str, error_message: Option<&str>) -> Option<Outcome> {
    if status::is_busy(status) {
        None
    } else if status == status::ERROR {
        Some(Outcome::Failed(
            error_message.unwrap_or("session error").to_string(),
        ))
    } else {
        Some(Outcome::Done)
    }
}

/// Emit-on-change for the memory-only meters (FR-17): `true` when `now` differs
/// from what was last shown for `id`, and records it.
pub(crate) fn tokens_changed(
    seen: &mut HashMap<String, (u64, bool)>,
    id: &str,
    now: (u64, bool),
) -> bool {
    seen.insert(id.to_string(), now) != Some(now)
}

fn seen() -> std::sync::MutexGuard<'static, HashMap<String, (u64, bool)>> {
    static SEEN: OnceLock<Mutex<HashMap<String, (u64, bool)>>> = OnceLock::new();
    SEEN.get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|p| p.into_inner())
}

impl Engine {
    /// Run `f` on an orchestrator's fleet under the session lock.
    fn fleet_op<T>(
        &self,
        orchestrator_id: &str,
        f: impl FnOnce(&mut PersistedFleet) -> T,
    ) -> Result<T, AppError> {
        let mut map = self.sessions_guard();
        let session = map
            .get_mut(orchestrator_id)
            .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound, "no such session"))?;
        let fleet = session.fleet.as_mut().ok_or_else(|| {
            AppError::new(
                ErrorCode::OrchNotOrchestrator,
                "that session is not an orchestrator",
            )
        })?;
        Ok(f(fleet))
    }

    /// `f` on every fleet under one lock: the orchestrators whose fleet it says changed.
    pub(crate) fn update_fleets(&self, f: &dyn Fn(&mut PersistedFleet) -> bool) -> Vec<String> {
        self.sessions_guard()
            .values_mut()
            .filter_map(|s| {
                let fleet = s.fleet.as_mut()?;
                f(fleet).then(|| s.id.clone())
            })
            .collect()
    }

    /// FR-15: decide and RESERVE (mark `active`) under one lock. The token
    /// figure is read first: `orchestrator_tokens` takes the same lock.
    pub(crate) fn reserve_starts(&self, orchestrator_id: &str) -> Result<Vec<FleetStep>, AppError> {
        let used = self.orchestrator_tokens(orchestrator_id).0;
        self.fleet_op(orchestrator_id, |f| queue::reserve(f, used))
    }

    /// FR-16.
    pub(crate) fn reserve_start_now(
        &self,
        orchestrator_id: &str,
        step_key: &str,
        acknowledge_unmerged: bool,
    ) -> Result<FleetStep, AppError> {
        let used = self.orchestrator_tokens(orchestrator_id).0;
        self.fleet_op(orchestrator_id, |f| {
            queue::reserve_now(f, step_key, used, acknowledge_unmerged)
        })?
    }

    /// jira-epic-cohorte FR-43a.
    pub(crate) fn reserve_retry(
        &self,
        orchestrator_id: &str,
        step_key: &str,
    ) -> Result<FleetStep, AppError> {
        self.fleet_op(orchestrator_id, |f| {
            crate::orchestrator::retry::reserve_retry(f, step_key)
        })?
    }

    pub(crate) fn drop_fleet_step(
        &self,
        orchestrator_id: &str,
        step_key: &str,
    ) -> Result<(), AppError> {
        self.fleet_op(orchestrator_id, |f| queue::drop_step(f, step_key))?
    }

    pub(crate) fn set_paused(&self, orchestrator_id: &str, paused: bool) -> Result<(), AppError> {
        self.fleet_op(orchestrator_id, |f| f.paused = paused)
    }

    /// FR-27: the caller validated; lowering a limit stops nothing.
    pub(crate) fn set_limits(
        &self,
        orchestrator_id: &str,
        limits: OrchestratorLimits,
    ) -> Result<(), AppError> {
        self.fleet_op(orchestrator_id, |f| f.config.limits = limits)
    }

    /// Still reserved? (The orchestrator may have been removed meanwhile.)
    fn step_is_active(&self, orchestrator_id: &str, step_key: &str) -> bool {
        self.fleet_op(orchestrator_id, |f| {
            f.steps.iter().any(|s| {
                s.key == step_key && s.state == crate::orchestrator::FleetStepState::Active
            })
        })
        .unwrap_or(false)
    }

    fn attach_child(&self, orchestrator_id: &str, step_key: &str, child: &str) -> bool {
        self.fleet_op(orchestrator_id, |f| {
            queue::attach_session(f, step_key, child)
        })
        .unwrap_or(false)
    }

    fn fail_step(&self, orchestrator_id: &str, step_key: &str, error: AppError) -> bool {
        self.fleet_op(orchestrator_id, |f| {
            queue::fail(f, step_key, error, now_ms())
        })
        .unwrap_or(false)
    }

    /// FR-14: a child's turn may have settled. Returns the orchestrator whose
    /// step moved, if any; only an `active` step moves.
    pub(crate) fn settle_child(&self, child_id: &str) -> Option<String> {
        let (parent, outcome) = self.with_session(child_id, |s| {
            (
                s.parent_id.clone(),
                outcome_of(&s.status, s.error_message.as_deref()),
            )
        })?;
        let (parent, outcome) = (parent?, outcome?);
        let changed = self
            .fleet_op(&parent, |f| queue::settle(f, child_id, outcome, now_ms()))
            .ok()?;
        changed.then_some(parent)
    }

    /// FR-14/FR-25: removing a child fails its step if it was still active.
    pub(crate) fn child_removed(&self, orchestrator_id: &str, child_id: &str) -> bool {
        self.fleet_op(orchestrator_id, |f| {
            queue::child_removed(f, child_id, now_ms())
        })
        .unwrap_or(false)
    }

    /// FR-18: take back the reservations that have no child yet.
    pub(crate) fn revert_reserved_steps(&self, orchestrator_id: &str) -> Result<usize, AppError> {
        self.fleet_op(orchestrator_id, queue::revert_reserved)
    }

    /// FR-18: the children of `orchestrator_id` with a turn in flight — found
    /// by `parentId`, not by step, so a user-continued child is braked too.
    /// jira-epic-cohorte FR-50: plus the hosts of its ticket steps, since an
    /// adopted host keeps no `parentId` (FR-21).
    pub(crate) fn busy_children(&self, orchestrator_id: &str) -> Vec<String> {
        let map = self.sessions_guard();
        let hosts: Vec<&str> = map
            .get(orchestrator_id)
            .and_then(|o| o.fleet.as_ref())
            .map(|f| {
                f.steps
                    .iter()
                    .filter(|s| s.is_ticket())
                    .filter_map(|s| s.session_id.as_deref())
                    .collect()
            })
            .unwrap_or_default();
        map.values()
            .filter(|s| {
                let mine = s.parent_id.as_deref() == Some(orchestrator_id)
                    || hosts.contains(&s.id.as_str());
                mine && s.id != orchestrator_id && status::is_busy(&s.status)
            })
            .map(|s| s.id.clone())
            .collect()
    }
}

// ---- events ----

/// The ONE place a `FleetState` leaves the core (FR-7 of §5: emitted on every
/// change); also records the token figure it showed, for `on_child_progress`.
pub(crate) fn emit_fleet(app: &AppHandle, orchestrator_id: &str, pending: Option<SpawnPlan>) {
    let engine = app.state::<Engine>();
    if let Some(fleet) = engine.fleet_state(orchestrator_id, pending) {
        seen().insert(
            orchestrator_id.to_string(),
            (fleet.meters.tokens_used, fleet.meters.tokens_partial),
        );
        let _ = app.emit(
            ORCHESTRATOR_EVENT_CHANNEL,
            OrchestratorEvent::FleetUpdate { fleet },
        );
    }
}

/// `emit_fleet` for a caller that does not hold the parked plan.
pub(crate) fn emit_now(app: &AppHandle, orchestrator_id: &str) {
    let pending = gate_of(app).and_then(|g| g.pending_of(orchestrator_id));
    emit_fleet(app, orchestrator_id, pending);
}

/// A fleet mutation: persist it, then tell the UI.
pub(crate) fn changed(app: &AppHandle, orchestrator_id: &str) {
    persist(app, &app.state::<Engine>());
    emit_now(app, orchestrator_id);
}

// ---- triggers ----

/// Run the pump on its own thread: creating a child runs `claude --version` and
/// possibly `git worktree add`, and the triggers sit on reader threads and the
/// CLI server's.
pub(crate) fn kick(app: &AppHandle, orchestrator_id: &str) {
    // jira-epic-cohorte FR-16: the same triggers file and start the ticket steps.
    crate::jira::epic_drive_app::kick(app, orchestrator_id);
    let (app, id) = (app.clone(), orchestrator_id.to_string());
    std::thread::spawn(move || pump(&app, &id));
}

/// A child's turn progressed (settled, or its counters moved).
pub(crate) fn on_child_progress(app: &AppHandle, child_id: &str) {
    // jira-tickets FR-27: every turn end passes here — a parked report request reads its reply.
    super::ticket_report::on_progress(app, child_id);
    let engine = app.state::<Engine>();
    let Some(Some(parent)) = engine.with_session(child_id, |s| s.parent_id.clone()) else {
        return;
    };
    if let Some(orchestrator_id) = engine.settle_child(child_id) {
        changed(app, &orchestrator_id);
        kick(app, &orchestrator_id); // a slot freed, a dependency may be done
        return;
    }
    let tokens = engine.orchestrator_tokens(&parent); // before `seen()`: one lock at a time
    if tokens_changed(&mut seen(), &parent, tokens) {
        emit_now(app, &parent);
    }
}

/// `session_remove` of a child.
pub(crate) fn on_child_removed(app: &AppHandle, orchestrator_id: &str, child_id: &str) {
    if app
        .state::<Engine>()
        .child_removed(orchestrator_id, child_id)
    {
        changed(app, orchestrator_id);
        kick(app, orchestrator_id);
    }
}

/// `session_remove` of any session: if it hosted a ticket step, that step goes on without it and
/// gets no other on its own (jira-epic-cohorte FR-21).
pub(crate) fn on_host_removed(app: &AppHandle, session_id: &str) {
    let engine = app.state::<Engine>();
    let changed = engine.update_fleets(&|f| queue::host_removed(f, session_id));
    if changed.is_empty() {
        return;
    }
    persist(app, &engine);
    for id in &changed {
        emit_now(app, id);
    }
}

/// `session_remove` of an orchestrator: its record (and so its queued steps)
/// goes with it; its children keep a dangling `parentId` (FR-25).
pub(crate) fn on_orchestrator_removed(orchestrator_id: &str) {
    seen().remove(orchestrator_id);
}

// ---- the pump ----

fn pump(app: &AppHandle, orchestrator_id: &str) {
    let engine = app.state::<Engine>();
    // A failed start frees its slot, so go round until nothing is startable.
    while let Ok(reserved) = engine.reserve_starts(orchestrator_id) {
        if reserved.is_empty() {
            return;
        }
        start_reserved(app, orchestrator_id, &reserved);
    }
}

/// Publish the reservation, then start each step. No session lock is held.
pub(crate) fn start_reserved(app: &AppHandle, orchestrator_id: &str, steps: &[FleetStep]) {
    changed(app, orchestrator_id);
    let engine = app.state::<Engine>();
    let allow_git = engine
        .with_session(orchestrator_id, |s| {
            s.orchestrator_config().map(|c| c.child_defaults.allow_git)
        })
        .flatten()
        .unwrap_or(false);
    for step in steps {
        // jira-epic-cohorte FR-19: cohorte drives a ticket step, and no session is created to work
        // on it. The driver takes the reservation: fetch, take, host.
        if step.is_ticket() {
            crate::jira::epic_drive_app::start_reserved(app, orchestrator_id, &step.key);
            continue;
        }
        // Removed (or failed) while waiting its turn: create nothing.
        if !engine.step_is_active(orchestrator_id, &step.key) {
            continue;
        }
        if let Err(e) = start_step(app, orchestrator_id, step, allow_git) {
            engine.fail_step(orchestrator_id, &step.key, e);
        }
        changed(app, orchestrator_id);
    }
}

fn ipc_result<T: Serialize>(r: IpcResult<T>) -> Result<T, AppError> {
    match r {
        IpcResult::Ok { data, .. } => Ok(data),
        IpcResult::Err { error, .. } => Err(error),
    }
}

/// FR-12: create the child through the session engine's own create path, then
/// send the task as its first turn.
fn start_step(
    app: &AppHandle,
    orchestrator_id: &str,
    step: &FleetStep,
    allow_git: bool,
) -> Result<(), AppError> {
    let engine = app.state::<Engine>();
    let ps = &step.step;
    let (_, root) = crate::project::name_and_root(app, &ps.project_id)?;
    let seed = crate::project::session_seed(app, &ps.project_id);
    let worktree = ps.worktree.then(|| WorktreeCreateInput {
        branch: ps.branch.clone().unwrap_or_default(),
        base_ref: ps.base_ref.clone().unwrap_or_default(),
        adopt: false,
    });
    let preset = super::commands::CreatePreset {
        id: None,
        kind: None,
        parent_id: Some(orchestrator_id.to_string()),
        ticket: None,
    };
    let created = ipc_result(super::create_session_impl(
        app.clone(),
        &engine,
        root,
        Some(ps.name.clone()),
        Some(ps.model_id.clone()),
        None,
        Some(ps.permission_mode.clone()),
        seed.as_ref().and_then(|s| s.runtime.clone()),
        Some(allow_git),
        Some(ps.project_id.clone()),
        seed.and_then(|s| s.account_id), // the project's default account
        worktree,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        Some(preset),
    ))?;
    let child_id = created["id"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| AppError::new(ErrorCode::Internal, "the created session carries no id"))?;
    // Recorded BEFORE the task is sent: a first turn that fails at once must
    // find its step to settle.
    if !engine.attach_child(orchestrator_id, &step.key, &child_id) {
        // The step went away: the child is an ordinary session now — unless the
        // orchestrator itself is gone. Then it is a step that never started
        // (FR-25): no task was sent, so nothing is lost with its fresh worktree.
        if engine.with_session(orchestrator_id, |_| ()).is_none() {
            ipc_result(super::session_remove(
                app.clone(),
                app.state::<Engine>(),
                child_id,
                Some(true),
            ))?;
        }
        return Ok(());
    }
    changed(app, orchestrator_id);
    // `Typed`, like a user's own first message: `Skill` would also demand the
    // `skills` capability, which a Codex or Grok child may not have.
    ipc_result(super::do_send(
        app,
        &child_id,
        ps.task.clone(),
        uuid(),
        super::SendSource::Typed,
    ))
    .map(|_| ())
}
