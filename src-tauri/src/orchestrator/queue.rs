//! orchestrator FR-14..FR-18: the queue, pure over a `PersistedFleet`.
//!
//! Every function here is a synchronous state transition; none creates a
//! session. The engine runs them under its session lock — `reserve` and
//! `reserve_now` mark the steps `active` *before* the lock is released, which
//! is what stops two triggers starting the same step or exceeding
//! `maxParallel` — and does the creation afterwards.

use super::persist::PersistedFleet;
use super::{FleetStep, FleetStepState};
use crate::ipc::{AppError, ErrorCode};

/// What a child's first turn came to (FR-14).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Outcome {
    Done,
    /// The message the step's error carries.
    Failed(String),
}

fn active_count(fleet: &PersistedFleet) -> usize {
    fleet
        .steps
        .iter()
        .filter(|s| s.state == FleetStepState::Active)
        .count()
}

fn slots_free(fleet: &PersistedFleet) -> usize {
    let max = usize::try_from(fleet.config.limits.max_parallel).unwrap_or(usize::MAX);
    max.saturating_sub(active_count(fleet))
}

/// FR-17: the budget is reached once the figure equals it (the FR-7 `budget`
/// check reads the same comparison).
fn budget_reached(fleet: &PersistedFleet, tokens_used: u64) -> bool {
    tokens_used >= fleet.config.limits.token_budget
}

fn is_done(fleet: &PersistedFleet, key: &str) -> bool {
    fleet
        .steps
        .iter()
        .any(|s| s.key == key && s.state == FleetStepState::Done)
}

/// FR-15: mark every queued step that may start `active` (plan order), and
/// return them. Nothing starts while paused or once the budget is reached; a
/// dependency that is failed, dropped or unknown is simply not done.
pub(crate) fn reserve(fleet: &mut PersistedFleet, tokens_used: u64) -> Vec<FleetStep> {
    if fleet.paused || budget_reached(fleet, tokens_used) {
        return Vec::new();
    }
    let mut free = slots_free(fleet);
    let mut started = Vec::new();
    for i in 0..fleet.steps.len() {
        if free == 0 {
            break;
        }
        let step = &fleet.steps[i];
        if step.state != FleetStepState::Queued
            || !step.after_keys.iter().all(|k| is_done(fleet, k))
        {
            continue;
        }
        fleet.steps[i].state = FleetStepState::Active;
        started.push(fleet.steps[i].clone());
        free -= 1;
    }
    started
}

fn not_queued(key: &str) -> AppError {
    AppError::new(
        ErrorCode::OrchStepNotQueued,
        format!("step {key} is not queued"),
    )
}

fn limit_reached(limit: &str, message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::OrchLimitReached,
        message,
        serde_json::json!({ "limit": limit }),
    )
}

fn queued_index(fleet: &PersistedFleet, key: &str) -> Result<usize, AppError> {
    fleet
        .steps
        .iter()
        .position(|s| s.key == key && s.state == FleetStepState::Queued)
        .ok_or_else(|| not_queued(key))
}

/// FR-16: start one queued step now. `after` and `paused` are ignored; the
/// parallel limit is checked first, then the budget.
pub(crate) fn reserve_now(
    fleet: &mut PersistedFleet,
    key: &str,
    tokens_used: u64,
) -> Result<FleetStep, AppError> {
    let i = queued_index(fleet, key)?;
    if slots_free(fleet) == 0 {
        return Err(limit_reached(
            "parallel",
            "the fleet is already running its maximum number of sessions",
        ));
    }
    if budget_reached(fleet, tokens_used) {
        return Err(limit_reached(
            "budget",
            "the fleet's token budget is used up",
        ));
    }
    fleet.steps[i].state = FleetStepState::Active;
    Ok(fleet.steps[i].clone())
}

/// FR-16: drop a queued step — or clear a failed one off the fleet (§7.4,
/// §10.11). A failed step's child session, if it has one, is left alone.
pub(crate) fn drop_step(fleet: &mut PersistedFleet, key: &str) -> Result<(), AppError> {
    let i = fleet
        .steps
        .iter()
        .position(|s| {
            s.key == key && matches!(s.state, FleetStepState::Queued | FleetStepState::Failed)
        })
        .ok_or_else(|| not_queued(key))?;
    fleet.steps[i].state = FleetStepState::Dropped;
    Ok(())
}

/// FR-18: *Stop all* takes back every reservation whose child does not exist
/// yet (`active`, no `sessionId`), so the pump that made it creates nothing
/// afterwards. Steps with a child are the brakes' business.
pub(crate) fn revert_reserved(fleet: &mut PersistedFleet) -> usize {
    let mut n = 0;
    for s in &mut fleet.steps {
        if s.state == FleetStepState::Active && s.session_id.is_none() {
            s.state = FleetStepState::Queued;
            n += 1;
        }
    }
    n
}

fn active_by_key<'a>(fleet: &'a mut PersistedFleet, key: &str) -> Option<&'a mut FleetStep> {
    fleet
        .steps
        .iter_mut()
        .find(|s| s.key == key && s.state == FleetStepState::Active)
}

/// The child exists: record it on its (active) step.
pub(crate) fn attach_session(fleet: &mut PersistedFleet, key: &str, session_id: &str) -> bool {
    active_by_key(fleet, key).is_some_and(|s| {
        s.session_id = Some(session_id.to_string());
        true
    })
}

/// FR-14a: the step ended, at `now`. The callers only reach an `active` step,
/// which is what keeps the date from ever moving.
fn set_done(step: &mut FleetStep, now: u64) {
    step.state = FleetStepState::Done;
    step.ended_at = Some(now);
}

/// The one way a step becomes `failed`: with its error and its date.
pub(super) fn set_failed(step: &mut FleetStep, error: AppError, now: u64) {
    step.state = FleetStepState::Failed;
    step.error = Some(error);
    step.ended_at = Some(now);
}

/// FR-12: creating or starting the child failed — that step only.
pub(crate) fn fail(fleet: &mut PersistedFleet, key: &str, error: AppError, now: u64) -> bool {
    active_by_key(fleet, key).is_some_and(|s| {
        set_failed(s, error, now);
        true
    })
}

fn active_of_child<'a>(fleet: &'a mut PersistedFleet, child: &str) -> Option<&'a mut FleetStep> {
    fleet
        .steps
        .iter_mut()
        .find(|s| s.state == FleetStepState::Active && s.session_id.as_deref() == Some(child))
}

/// FR-14: the child's turn settled. Only an `active` step moves, so every later
/// turn on the same child is inert. Returns whether the fleet changed.
pub(crate) fn settle(fleet: &mut PersistedFleet, child: &str, outcome: Outcome, now: u64) -> bool {
    let Some(step) = active_of_child(fleet, child) else {
        return false;
    };
    match outcome {
        Outcome::Done => set_done(step, now),
        Outcome::Failed(why) => set_failed(
            step,
            AppError::new(
                ErrorCode::Internal,
                format!("The session's first turn ended in an error: {why}"),
            ),
            now,
        ),
    }
    true
}

/// FR-14/FR-25: the child was removed before its first turn ended.
pub(crate) fn child_removed(fleet: &mut PersistedFleet, child: &str, now: u64) -> bool {
    active_of_child(fleet, child).is_some_and(|s| {
        set_failed(
            s,
            AppError::new(
                ErrorCode::Internal,
                "The session was removed before its first turn ended.",
            ),
            now,
        );
        true
    })
}

#[cfg(test)]
#[path = "queue_tests.rs"]
mod tests;
