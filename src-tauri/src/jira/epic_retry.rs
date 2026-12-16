//! jira-epic-cohorte FR-43a: what the driver does for a *Retry* the queue reserved
//! (`orchestrator::retry::reserve_retry`). One `cohorte autopilot <id> --detach`, nothing else: no
//! fetch, no `take`, no new host. cohorte goes on from where it stopped and the projection brings
//! the step back to `active` (FR-9).

use super::epic_drive::EpicIo;
use crate::ipc::AppError;
use crate::orchestrator::{projection, queue, FleetStepState};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// How long a Retry that was sent keeps the step from being retried again. cohorte's documents say
/// the feature runs within a poll or two; until then the step still reads `failed`, and a second
/// click would send a second `autopilot` (FR-43a: none for a ticket the user is already retrying).
pub(crate) const RETRY_GRACE_MS: u64 = 120_000;

/// The Retries sent, by orchestrator and step: memory only, like every start (§6).
#[derive(Default)]
pub(crate) struct SentRetries(Mutex<HashMap<String, u64>>);

impl SentRetries {
    fn slot(orchestrator_id: &str, key: &str) -> String {
        format!("{orchestrator_id}\u{0}{key}")
    }
    pub(crate) fn mark(&self, orchestrator_id: &str, key: &str, now: u64) {
        let mut map = self.0.lock().unwrap_or_else(|p| p.into_inner());
        map.retain(|_, at| now.saturating_sub(*at) < RETRY_GRACE_MS);
        map.insert(Self::slot(orchestrator_id, key), now);
    }
    pub(crate) fn recent(&self, orchestrator_id: &str, key: &str, now: u64) -> bool {
        let map = self.0.lock().unwrap_or_else(|p| p.into_inner());
        map.get(&Self::slot(orchestrator_id, key))
            .is_some_and(|at| now.saturating_sub(*at) < RETRY_GRACE_MS)
    }
}

static SENT: LazyLock<SentRetries> = LazyLock::new(SentRetries::default);

/// Whether a Retry of this step was sent less than [`RETRY_GRACE_MS`] ago.
pub(crate) fn recently_sent(orchestrator_id: &str, key: &str, now: u64) -> bool {
    SENT.recent(orchestrator_id, key, now)
}

/// The reserved step's root and cohorte id; `None` when it is no longer reserved (the fleet went
/// away, or something released it).
fn reserved(io: &dyn EpicIo, orchestrator_id: &str, key: &str) -> Option<(String, String)> {
    let mut out = None;
    io.with_fleet(orchestrator_id, &mut |f| {
        out = f
            .steps
            .iter()
            .find(|s| s.key == key && s.starting && s.state == FleetStepState::Failed)
            .filter(|_| queue::ticket_start_allowed(f).is_ok())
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
    if sent.is_ok() {
        SENT.mark(orchestrator_id, key, io.now());
    }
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

#[cfg(test)]
mod sent_tests {
    use super::*;

    #[test]
    fn a_retry_sent_blocks_another_for_its_grace_only() {
        let sent = SentRetries::default();
        assert!(!sent.recent("o", "r:1", 1_000));
        sent.mark("o", "r:1", 1_000);
        assert!(sent.recent("o", "r:1", 1_000 + RETRY_GRACE_MS - 1));
        assert!(!sent.recent("o", "r:1", 1_000 + RETRY_GRACE_MS));
        assert!(
            !sent.recent("o", "r:2", 1_000),
            "another step is not concerned"
        );
        assert!(!sent.recent("p", "r:1", 1_000), "nor another orchestrator");
    }
}
