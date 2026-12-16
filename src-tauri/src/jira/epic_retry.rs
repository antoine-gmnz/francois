//! jira-epic-cohorte FR-43a: what the driver does for a *Retry* the queue reserved
//! (`orchestrator::retry::reserve_retry`). One `cohorte autopilot <id> --detach`, nothing else: no
//! fetch, no `take`, no new host. cohorte goes on from where it stopped and the projection brings
//! the step back to `active` (FR-9).

use super::epic_drive::EpicIo;
use crate::ipc::AppError;
use crate::orchestrator::{projection, queue, FleetStepState};

/// The reserved step's root and cohorte id; `None` when it is no longer reserved (the fleet went
/// away, or something released it).
fn reserved(io: &dyn EpicIo, orchestrator_id: &str, key: &str) -> Option<(String, String)> {
    let mut out = None;
    io.with_fleet(orchestrator_id, &mut |f| {
        out = f
            .steps
            .iter()
            .find(|s| s.key == key && s.starting && s.state == FleetStepState::Failed)
            .and_then(|s| s.step.ticket.as_ref())
            .and_then(|t| Some((t.root.clone(), t.cohorte_id.clone()?)));
        false
    });
    out
}

pub(crate) fn retry(io: &dyn EpicIo, orchestrator_id: &str, key: &str) {
    let Some((root, id)) = reserved(io, orchestrator_id, key) else {
        // Nothing to send, but a start that is not ours to keep must not hold its slot.
        release(io, orchestrator_id, key, None);
        return;
    };
    let sent = io.autopilot(&root, &id);
    let view = sent.is_ok().then(|| io.view(&root)).flatten();
    release(io, orchestrator_id, key, sent.err());
    if let Some(view) = view {
        let now = io.now();
        io.with_fleet(orchestrator_id, &mut |f| projection::project(f, &view, now));
    }
}

/// The slot is freed. A spawn that failed leaves the step `failed` with cohorte's message.
fn release(io: &dyn EpicIo, orchestrator_id: &str, key: &str, error: Option<AppError>) {
    io.with_fleet(orchestrator_id, &mut |f| {
        queue::release_start(f, key);
        if let (Some(e), Some(s)) = (&error, f.steps.iter_mut().find(|s| s.key == key)) {
            s.error = Some(e.clone());
        }
        true
    });
}
