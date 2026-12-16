//! orchestrator FR-14..FR-18: the queue, pure over a `PersistedFleet`.
//!
//! Every function here is a synchronous state transition; none creates a
//! session. The engine runs them under its session lock — `reserve` and
//! `reserve_now` mark the steps `active` *before* the lock is released, which
//! is what stops two triggers starting the same step or exceeding
//! `maxParallel` — and does the creation afterwards.
//!
//! A **ticket step** (jira-epic-cohorte) shares the slots and the dependencies,
//! nothing else. cohorte's documents move it (`projection.rs`), so every
//! function here that follows a child session skips it, and a reservation marks
//! it `starting` while it stays `queued`: no session is created for it.

use super::persist::PersistedFleet;
use super::ticket::TicketHold;
use super::{FleetStep, FleetStepState};
use crate::ipc::{AppError, ErrorCode};

/// What a child's first turn came to (FR-14).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Outcome {
    Done,
    /// The message the step's error carries.
    Failed(String),
}

/// An active session step holds a slot. A ticket step holds one while cohorte
/// works on it — not once its PR is open — and while its start is in progress
/// (jira-epic-cohorte FR-10).
fn holds_slot(step: &FleetStep) -> bool {
    if !step.is_ticket() {
        return step.state == FleetStepState::Active;
    }
    match step.state {
        FleetStepState::Queued => step.starting,
        FleetStepState::Active => step.cohorte.as_ref().is_none_or(|c| c.holds_slot),
        // FR-43a: a failed step holds a slot while its Retry is sent.
        FleetStepState::Failed => step.starting,
        _ => false,
    }
}

/// The slots in use, which is what `FleetMeters.active` shows.
pub(crate) fn slots_used(fleet: &PersistedFleet) -> usize {
    fleet.steps.iter().filter(|s| holds_slot(s)).count()
}

pub(crate) fn slots_free(fleet: &PersistedFleet) -> usize {
    let max = usize::try_from(fleet.config.limits.max_parallel).unwrap_or(usize::MAX);
    max.saturating_sub(slots_used(fleet))
}

/// FR-17: the budget is reached once the figure equals it (the FR-7 `budget`
/// check reads the same comparison).
fn budget_reached(fleet: &PersistedFleet, tokens_used: u64) -> bool {
    tokens_used >= fleet.config.limits.token_budget
}

/// jira-epic-cohorte FR-12, in dollars. A dropped step no longer counts.
pub(crate) fn cost_usd(fleet: &PersistedFleet) -> f64 {
    fleet
        .steps
        .iter()
        .filter(|s| s.is_ticket() && s.state != FleetStepState::Dropped)
        .filter_map(|s| s.cohorte.as_ref())
        .map(|c| c.cost_usd)
        .sum()
}

/// jira-epic-cohorte FR-13: no limit, never reached.
pub(crate) fn cost_reached(fleet: &PersistedFleet) -> bool {
    let limit = fleet.config.limits.cost_budget_usd;
    limit.is_some_and(|max| cost_usd(fleet) >= max)
}

/// jira-epic-cohorte FR-13: the guard every start of a ticket step goes through —
/// the queue, *Start now*, the driver just before `take`, and *Retry* (FR-43a).
/// Closing a merged feature is not a start and never comes here (FR-47).
pub(crate) fn ticket_start_allowed(fleet: &PersistedFleet) -> Result<(), AppError> {
    if cost_reached(fleet) {
        return Err(limit_reached("cost", "the epic's cost limit is reached"));
    }
    Ok(())
}

fn is_done(fleet: &PersistedFleet, key: &str) -> bool {
    fleet
        .steps
        .iter()
        .any(|s| s.key == key && s.state == FleetStepState::Done)
}

/// FR-15: mark every queued session step that may start `active` (plan order),
/// and return them. Nothing starts while paused or once the budget is reached; a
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
            || step.is_ticket()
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

/// What stops a queued ticket step from starting, its dependencies aside: its
/// ticket must be in `backlog` with no feature (jira-epic-cohorte §4.3 row 8).
fn held(step: &FleetStep) -> Option<TicketHold> {
    let filed = step
        .step
        .ticket
        .as_ref()
        .and_then(|t| t.cohorte_id.as_ref());
    if filed.is_none() {
        return Some(TicketHold::NotFiled);
    }
    let Some(c) = &step.cohorte else {
        return Some(TicketHold::CohorteUnavailable);
    };
    let ready = c.status.as_deref() == Some("backlog") && c.phase.is_none();
    c.hold
        .or((!ready).then_some(TicketHold::CohorteUnavailable))
}

/// A queued ticket step nothing holds back but its slot and its dependencies (§4.3 row 8).
pub(crate) fn startable(step: &FleetStep) -> bool {
    step.is_ticket() && step.state == FleetStepState::Queued && held(step).is_none()
}

/// jira-epic-cohorte FR-10, FR-11, FR-13: reserve every ticket step that may
/// start, in plan order, and return them. Each is marked `starting` and stays
/// `queued` until cohorte has its feature. The token budget does not hold them.
pub(crate) fn reserve_tickets(fleet: &mut PersistedFleet) -> Vec<FleetStep> {
    if fleet.paused || ticket_start_allowed(fleet).is_err() {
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
            || !step.is_ticket()
            || step.starting
            || held(step).is_some()
            || !step.after_keys.iter().all(|k| is_done(fleet, k))
        {
            continue;
        }
        fleet.steps[i].starting = true;
        started.push(fleet.steps[i].clone());
        free -= 1;
    }
    started
}

/// The start of a ticket step is over, or was given up: it no longer holds a
/// slot by itself.
pub(crate) fn release_start(fleet: &mut PersistedFleet, key: &str) {
    if let Some(s) = fleet.steps.iter_mut().find(|s| s.key == key) {
        s.starting = false;
    }
}

fn step_held(hold: &str, message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::OrchStepHeld,
        message,
        serde_json::json!({ "hold": hold }),
    )
}

fn hold_error(hold: TicketHold) -> AppError {
    let (word, message) = match hold {
        TicketHold::NotFiled => ("notFiled", "the ticket is not filed in cohorte yet"),
        TicketHold::Cp0 => ("cp0", "the ticket is waiting for your yes (CP0)"),
        TicketHold::FetchFailed => ("fetchFailed", "the last git fetch failed"),
        TicketHold::TakeFailed => ("takeFailed", "cohorte refused to take the ticket"),
        TicketHold::CohorteUnavailable => (
            "cohorteUnavailable",
            "cohorte does not say the ticket can start",
        ),
        TicketHold::CohorteMissing => ("cohorteMissing", "cohorte no longer has the ticket"),
    };
    step_held(word, message)
}

/// FR-16 on a ticket step: the parallel limit, then the cost, then what holds
/// it. A failed fetch or take is what *Start now* retries (jira-epic-cohorte
/// FR-19). An unmerged dependency refuses it unless the user acknowledged it
/// (FR-43), and what was not merged is then recorded on the step.
fn reserve_ticket_now(
    fleet: &mut PersistedFleet,
    i: usize,
    acknowledge: bool,
) -> Result<FleetStep, AppError> {
    if slots_free(fleet) == 0 {
        return Err(no_slot());
    }
    ticket_start_allowed(fleet)?;
    let step = &fleet.steps[i];
    match held(step) {
        None | Some(TicketHold::FetchFailed | TicketHold::TakeFailed) => {}
        Some(hold) => return Err(hold_error(hold)),
    }
    let unmerged: Vec<String> = step
        .after_keys
        .iter()
        .filter(|k| !is_done(fleet, k))
        .cloned()
        .collect();
    if !unmerged.is_empty() {
        if !acknowledge {
            return Err(step_held(
                "unmergedDependency",
                "a ticket it depends on is not merged",
            ));
        }
        if let Some(t) = fleet.steps[i].step.ticket.as_mut() {
            let all = t.started_without.get_or_insert_with(Vec::new);
            for k in unmerged {
                if !all.contains(&k) {
                    all.push(k);
                }
            }
        }
    }
    fleet.steps[i].starting = true;
    Ok(fleet.steps[i].clone())
}

fn not_queued(key: &str) -> AppError {
    AppError::new(
        ErrorCode::OrchStepNotQueued,
        format!("step {key} is not queued"),
    )
}

pub(crate) fn limit_reached(limit: &str, message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::OrchLimitReached,
        message,
        serde_json::json!({ "limit": limit }),
    )
}

pub(crate) fn no_slot() -> AppError {
    limit_reached(
        "parallel",
        "the fleet is already running its maximum number of sessions",
    )
}

fn queued_index(fleet: &PersistedFleet, key: &str) -> Result<usize, AppError> {
    fleet
        .steps
        .iter()
        .position(|s| s.key == key && s.state == FleetStepState::Queued && !s.starting)
        .ok_or_else(|| not_queued(key))
}

/// FR-16: start one queued step now. `after` and `paused` are ignored; the
/// parallel limit is checked first, then the budget. `acknowledge_unmerged`
/// is a ticket step's second click (jira-epic-cohorte FR-43).
pub(crate) fn reserve_now(
    fleet: &mut PersistedFleet,
    key: &str,
    tokens_used: u64,
    acknowledge_unmerged: bool,
) -> Result<FleetStep, AppError> {
    let i = queued_index(fleet, key)?;
    if fleet.steps[i].is_ticket() {
        return reserve_ticket_now(fleet, i, acknowledge_unmerged);
    }
    if slots_free(fleet) == 0 {
        return Err(no_slot());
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
    // A start in flight (its fetch) finds the step gone and sends no `take` (FR-19).
    fleet.steps[i].starting = false;
    Ok(())
}

/// FR-18: *Stop all* takes back every reservation whose child does not exist
/// yet (`active`, no `sessionId`), so the pump that made it creates nothing
/// afterwards. Steps with a child are the brakes' business. An active ticket
/// step without a host is no reservation: cohorte is working on it. A ticket
/// step still `starting` is one (jira-epic-cohorte FR-50): its `take` was not
/// sent, and the driver looks at `starting` again just before sending it.
pub(crate) fn revert_reserved(fleet: &mut PersistedFleet) -> usize {
    let mut n = 0;
    for s in &mut fleet.steps {
        if s.state == FleetStepState::Active && s.session_id.is_none() && !s.is_ticket() {
            s.state = FleetStepState::Queued;
            n += 1;
        } else if s.is_ticket()
            && s.starting
            && matches!(s.state, FleetStepState::Queued | FleetStepState::Failed)
        {
            // Queued: a start before `take`. Failed: a Retry before `autopilot` (FR-43a).
            s.starting = false;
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

/// FR-14a: the step ended, at `now`. The callers never reach a `done` step,
/// which is what keeps the date from ever moving.
pub(super) fn set_done(step: &mut FleetStep, now: u64) {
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

/// The session step whose child this is. The host of a ticket step moves
/// nothing (jira-epic-cohorte FR-7): neither its turns nor its removal.
fn active_of_child<'a>(fleet: &'a mut PersistedFleet, child: &str) -> Option<&'a mut FleetStep> {
    fleet.steps.iter_mut().find(|s| {
        s.state == FleetStepState::Active
            && !s.is_ticket()
            && s.session_id.as_deref() == Some(child)
    })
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

/// jira-epic-cohorte FR-21: the host of a ticket step was removed. The step is not failed, and the
/// host is not created again on its own. Found by session id, not by `parentId`: an adopted host
/// has none. Returns whether the fleet changed.
pub(crate) fn host_removed(fleet: &mut PersistedFleet, session: &str) -> bool {
    let mut changed = false;
    for s in &mut fleet.steps {
        if s.session_id.as_deref() != Some(session) {
            continue;
        }
        let Some(t) = s.step.ticket.as_mut() else {
            continue;
        };
        s.session_id = None;
        t.host_removed = true;
        changed = true;
    }
    changed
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

#[cfg(test)]
#[path = "queue_ticket_tests.rs"]
mod ticket_tests;
