//! jira-epic-cohorte FR-43a: *Retry* on a failed ticket step, pure over a `PersistedFleet`.
//!
//! It is a start: the parallel limit, then the cost limit, refuse it, and the step holds a slot
//! (`starting`) while the driver sends `autopilot`. The pause does not matter.

use super::persist::PersistedFleet;
use super::queue::{cost_reached, limit_reached, no_slot, slots_free};
use super::{FleetStep, FleetStepState};
use crate::ipc::{AppError, ErrorCode};

fn not_failed(key: &str) -> AppError {
    AppError::new(
        ErrorCode::OrchStepNotFailed,
        format!("nothing to retry on step {key}"),
    )
}

/// A failed, filed ticket step whose feature stopped at phase `failed`: not an abandoned one, not
/// a rejected ticket (no feature), not one already being retried.
fn retryable(step: &FleetStep) -> bool {
    step.is_ticket()
        && step.state == FleetStepState::Failed
        && !step.starting
        && step
            .step
            .ticket
            .as_ref()
            .is_some_and(|t| t.cohorte_id.is_some())
        && step
            .cohorte
            .as_ref()
            .is_some_and(|c| c.phase.as_deref() == Some("failed"))
}

/// Mark the step `starting` and return it, or say why not.
pub(crate) fn reserve_retry(fleet: &mut PersistedFleet, key: &str) -> Result<FleetStep, AppError> {
    let i = fleet
        .steps
        .iter()
        .position(|s| s.key == key && retryable(s))
        .ok_or_else(|| not_failed(key))?;
    if slots_free(fleet) == 0 {
        return Err(no_slot());
    }
    if cost_reached(fleet) {
        return Err(limit_reached("cost", "the epic's cost limit is reached"));
    }
    fleet.steps[i].starting = true;
    Ok(fleet.steps[i].clone())
}

#[cfg(test)]
#[path = "retry_tests.rs"]
mod tests;
