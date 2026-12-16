//! orchestrator FR-6..FR-11, FR-13: `OrchestratorGate`, the real `SpawnGate`
//! (replaces cli-companion's `DenyAllGate`).
//!
//! It owns the live-only part of spawning: the pending plan of each
//! orchestrator (at most one, FR-7 `pending`; never persisted, FR-23) and the
//! recent decided states a `session wait --request` reads. Everything it needs
//! from the engine — who a caller is, the policy snapshot, recording an
//! accepted plan, telling the UI the fleet moved — goes through `GateHost`,
//! which `session` implements: `orchestrator` never names `session`.
//!
//! Lock discipline: the gate's own mutex may be held across host *reads* and
//! `accept` (the engine never calls back into the gate), but never across
//! `fleet_changed`, which emits.

use super::argv;
use super::policy::{self, check_and_resolve, PolicySnapshot};
use super::{DecideInput, Decision, EditPlanInput, EditPlanStep, GateDeniedReason, SpawnPlan};
/// Re-exported so `session` (which implements `GateHost`) never names `cli`:
/// `cli` already names `session`, and the conventions gate forbids the cycle.
pub(crate) use crate::cli::gate::AcceptedStep;
use crate::cli::gate::{
    CallerSession, GateSlot, SessionSpawnParams, SpawnGate, SpawnRequestId, SpawnRequestState,
    SpawnStep,
};
use crate::ipc::{AppError, ErrorCode};
use std::collections::VecDeque;
use std::sync::{mpsc, Arc, Mutex, MutexGuard};

/// FR-13: the longest deny reason.
pub(crate) const MAX_REASON_CHARS: usize = 500;
/// Decided requests kept for `state` / `session wait --request`.
const DECIDED_CAP: usize = 256;

/// Who a spawning caller is (FR-6).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CallerKind {
    pub parent_id: Option<String>,
    pub orchestrator: bool,
}

/// The gate's view of the engine. Production: `session`; tests: a fake.
pub(crate) trait GateHost: Send + Sync {
    /// `None` ⇔ no such session.
    fn caller(&self, session_id: &str) -> Option<CallerKind>;
    /// FR-7/FR-8 inputs; `has_pending` is the gate's to fill. `None` ⇔ the id
    /// is not an orchestrator.
    fn snapshot(&self, orchestrator_id: &str) -> Option<PolicySnapshot>;
    /// FR-12 handoff: record an accepted plan on the orchestrator's fleet and
    /// report each step's start state.
    fn accept(&self, plan: &SpawnPlan) -> Result<Vec<AcceptedStep>, AppError>;
    /// The fleet of `orchestrator_id` changed; `pending` is its parked plan.
    fn fleet_changed(&self, orchestrator_id: &str, pending: Option<&SpawnPlan>);
}

#[derive(Default)]
struct Inner {
    pending: Vec<SpawnPlan>,
    /// `(owner, state)`, oldest first.
    decided: VecDeque<(String, SpawnRequestState)>,
    subscribers: Vec<mpsc::Sender<SpawnRequestState>>,
}

impl Inner {
    fn notify(&mut self, state: &SpawnRequestState) {
        self.subscribers.retain(|tx| tx.send(state.clone()).is_ok());
    }
    fn record(&mut self, owner: &str, state: SpawnRequestState) {
        self.notify(&state);
        if self.decided.len() >= DECIDED_CAP {
            self.decided.pop_front();
        }
        self.decided.push_back((owner.to_string(), state));
    }
    fn pending_index(&self, request_id: &str) -> Result<usize, AppError> {
        self.pending
            .iter()
            .position(|p| p.request_id == request_id)
            .ok_or_else(not_pending)
    }
}

fn not_pending() -> AppError {
    AppError::new(
        ErrorCode::OrchRequestNotPending,
        "that spawn request is no longer awaiting approval",
    )
}

fn not_yours(id: &str) -> AppError {
    AppError::new(
        ErrorCode::CliCallerInvalid,
        format!("spawn request {id} does not belong to this session"),
    )
}

/// `EditPlanInput`'s step as the `SpawnStep` the shape and policy checks read. A ticket step
/// carries its key and none of the five fields cohorte owns (jira-epic-cohorte FR-28): the edit
/// re-runs the `ticket` check on the whole plan (orchestrator FR-10 amended).
fn as_spawn_step(s: &EditPlanStep) -> SpawnStep {
    if let Some(t) = &s.ticket {
        return SpawnStep {
            name: s.name.clone(),
            task: s.task.clone(),
            project: Some(s.project_id.clone()),
            model: None,
            permission_mode: None,
            worktree: None,
            branch: None,
            base_ref: None,
            after: Some(s.after.iter().map(|&a| i64::from(a)).collect()),
            ticket: Some(t.ticket.key.clone()),
        };
    }
    SpawnStep {
        name: s.name.clone(),
        task: s.task.clone(),
        project: Some(s.project_id.clone()),
        model: Some(s.model_id.clone()),
        permission_mode: Some(s.permission_mode.clone()),
        worktree: Some(s.worktree),
        branch: s.branch.clone(),
        base_ref: s.base_ref.clone(),
        after: Some(s.after.iter().map(|&a| i64::from(a)).collect()),
        ticket: None,
    }
}

pub(crate) struct OrchestratorGate {
    host: Arc<dyn GateHost>,
    inner: Mutex<Inner>,
}

impl OrchestratorGate {
    pub(crate) fn new(host: Arc<dyn GateHost>) -> Self {
        Self {
            host,
            inner: Mutex::new(Inner::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// FR-7 + FR-8 + FR-11 under the lock: the snapshot, the pending check and
    /// the plan it yields, plus the orchestrator's `askBeforeSpawning`.
    fn plan_for(
        &self,
        inner: &Inner,
        orchestrator_id: &str,
        steps: &[SpawnStep],
        ignore_request: Option<&str>,
    ) -> Result<(Vec<super::PlanStep>, String, bool), AppError> {
        let mut snap = self
            .host
            .snapshot(orchestrator_id)
            .ok_or(policy::denied(GateDeniedReason::NotOrchestrator, None))?;
        snap.has_pending = inner.pending.iter().any(|p| {
            p.orchestrator_id == orchestrator_id && Some(p.request_id.as_str()) != ignore_request
        });
        snap.user_edit = ignore_request.is_some();
        let resolved = check_and_resolve(&snap, steps)?;
        // A request with nothing to ignore is the conductor's own; the other
        // caller is the user's edit (FR-10).
        if ignore_request.is_none() {
            policy::refuse_auto_climb(&snap, steps)?;
        }
        // After resolution, so it covers the default `orch/<slug>/<step>` too.
        super::branch::check_branches(&resolved)?;
        let argv = argv::render(&snap.name, &resolved);
        Ok((resolved, argv, snap.config.ask_before_spawning))
    }

    /// The parked plan of an orchestrator (FR-23: memory only).
    pub(crate) fn pending_of(&self, orchestrator_id: &str) -> Option<SpawnPlan> {
        self.lock()
            .pending
            .iter()
            .find(|p| p.orchestrator_id == orchestrator_id)
            .cloned()
    }

    /// FR-10: replace a pending plan's steps wholesale. Shape (cli-companion
    /// FR-22) and policy (FR-7) run on every step before anything is written;
    /// any failure leaves the pending plan untouched.
    pub(crate) fn edit_plan(&self, input: EditPlanInput) -> Result<SpawnPlan, AppError> {
        let mut inner = self.lock();
        let idx = inner.pending_index(&input.request_id)?;
        let steps: Vec<SpawnStep> = input.steps.iter().map(as_spawn_step).collect();
        crate::cli::spawn::validate(&SessionSpawnParams {
            steps: steps.clone(),
        })?;
        let orchestrator_id = inner.pending[idx].orchestrator_id.clone();
        let (resolved, argv, _) =
            self.plan_for(&inner, &orchestrator_id, &steps, Some(&input.request_id))?;
        let plan = &mut inner.pending[idx];
        plan.steps = resolved;
        plan.argv = argv;
        let plan = plan.clone();
        drop(inner);
        self.host.fleet_changed(&orchestrator_id, Some(&plan));
        Ok(plan)
    }

    /// FR-9 approve (→ FR-12 via `GateHost::accept`) or FR-13 deny.
    pub(crate) fn decide(&self, input: DecideInput) -> Result<SpawnRequestState, AppError> {
        if let Some(reason) = &input.reason {
            if input.decision == Decision::Approve {
                return Err(super::field_err("reason", "a reason is for deny only"));
            }
            if reason.chars().count() > MAX_REASON_CHARS {
                return Err(super::field_err(
                    "reason",
                    "a deny reason is at most 500 characters",
                ));
            }
        }
        let mut inner = self.lock();
        let idx = inner.pending_index(&input.request_id)?;
        let state = match input.decision {
            Decision::Deny => SpawnRequestState::Denied {
                request_id: input.request_id.clone(),
                reason: input.reason.filter(|r| !r.trim().is_empty()),
            },
            Decision::Approve => SpawnRequestState::Accepted {
                request_id: input.request_id.clone(),
                // On failure the plan stays pending, so the user can retry.
                steps: self.host.accept(&inner.pending[idx])?,
            },
        };
        let plan = inner.pending.remove(idx);
        inner.record(&plan.orchestrator_id, state.clone());
        drop(inner);
        self.host.fleet_changed(&plan.orchestrator_id, None);
        Ok(state)
    }

    /// §7.10 / FR-25: an orchestrator going away denies its pending plan, so
    /// its waiting CLI call returns.
    pub(crate) fn deny_pending_of(&self, orchestrator_id: &str, reason: &str) {
        let mut inner = self.lock();
        let Some(idx) = inner
            .pending
            .iter()
            .position(|p| p.orchestrator_id == orchestrator_id)
        else {
            return;
        };
        let plan = inner.pending.remove(idx);
        inner.record(
            orchestrator_id,
            SpawnRequestState::Denied {
                request_id: plan.request_id,
                reason: Some(reason.to_string()),
            },
        );
    }
}

/// The CLI server's slot holding `gate` (see `AcceptedStep` for why `session`
/// gets it from here).
pub(crate) fn cli_slot(gate: Arc<OrchestratorGate>) -> GateSlot {
    GateSlot(gate)
}

impl SpawnGate for OrchestratorGate {
    fn submit(
        &self,
        caller: &CallerSession,
        req: SessionSpawnParams,
    ) -> Result<SpawnRequestState, AppError> {
        let id = &caller.session_id;
        // FR-6: one level deep. A child is refused as `nested` even if it were
        // somehow also an orchestrator.
        let kind = self.host.caller(id);
        match &kind {
            Some(k) if k.parent_id.is_some() => {
                return Err(policy::denied(GateDeniedReason::Nested, None))
            }
            Some(k) if k.orchestrator => {}
            _ => return Err(policy::denied(GateDeniedReason::NotOrchestrator, None)),
        }
        let mut inner = self.lock();
        let (steps, argv, ask) = self.plan_for(&inner, id, &req.steps, None)?;
        let request_id = crate::ids::uuid();
        let plan = SpawnPlan {
            request_id: request_id.clone(),
            orchestrator_id: id.clone(),
            created_at: crate::ids::now_ms(),
            steps,
            argv,
        };
        let (state, pending) = if ask {
            let state = SpawnRequestState::AwaitingApproval { request_id };
            inner.notify(&state);
            inner.pending.push(plan.clone());
            (state, Some(plan))
        } else {
            let state = SpawnRequestState::Accepted {
                request_id,
                steps: self.host.accept(&plan)?,
            };
            inner.record(id, state.clone());
            (state, None)
        };
        drop(inner);
        self.host.fleet_changed(id, pending.as_ref());
        Ok(state)
    }

    fn state(
        &self,
        caller: &CallerSession,
        id: &SpawnRequestId,
    ) -> Result<SpawnRequestState, AppError> {
        let inner = self.lock();
        if let Some(p) = inner.pending.iter().find(|p| &p.request_id == id) {
            return if p.orchestrator_id == caller.session_id {
                Ok(SpawnRequestState::AwaitingApproval {
                    request_id: id.clone(),
                })
            } else {
                Err(not_yours(id))
            };
        }
        match inner
            .decided
            .iter()
            .rev()
            .find(|(_, s)| s.request_id() == id)
        {
            Some((owner, s)) if owner == &caller.session_id => Ok(s.clone()),
            _ => Err(not_yours(id)),
        }
    }

    fn subscribe(&self) -> mpsc::Receiver<SpawnRequestState> {
        let (tx, rx) = mpsc::channel();
        self.lock().subscribers.push(tx);
        rx
    }
}

#[cfg(test)]
#[path = "gate_tests.rs"]
mod tests;
