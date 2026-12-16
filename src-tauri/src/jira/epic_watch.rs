//! jira-epic-cohorte FR-46 – FR-48 (EP-9, FRAN-113): a PR merged on GitHub closes its feature,
//! with `cohorte ui` closed and no window open.
//!
//!  * **What is watched**: the ticket steps of a live fleet whose cohorte phase is `pr` and whose
//!    PR cohorte named. No such step, no `gh` call (FR-46).
//!  * **Cadence**: one `gh` call per root at most every [`WATCH_MS`], ×[`HIDDEN_FACTOR`] with every
//!    window hidden, ×2 on each failure up to [`BACKOFF_MAX_MS`]. A root whose last wait is over
//!    is read as soon as one of its steps reaches `pr`.
//!  * **Merged** (FR-47): `cohorte autopilot <id> --detach`, once per answer. cohorte closes
//!    the feature and the projection makes the step `done`; nothing here moves a step's state. A
//!    command that never reached cohorte (not started, no answer in time) is sent again at the
//!    next reading, and so is a refusal (exit 1 or any other failure), with the root's own backoff
//!    (×2 up to 10 min) and the error on the step's `cohorte.hold_error` (no `hold`) until it is
//!    sent or the step leaves `pr`. Final: success, exit 4 (`cohorte ui` drives it and watches PRs
//!    itself) and exit 5 (the project's gate wants a person). Paused fleet or cost limit reached:
//!    it is sent all the same, closing is not a start.
//!  * **Closed without a merge** (FR-48): the step's `pr.state` says `CLOSED`, and nothing else
//!    happens. The projection keeps that reading over the documents' `OPEN` (`projection.rs`).
//!
//! Memory only (§6): the schedule and the merges sent. After a restart a feature still at `pr` is
//! simply read again.

use super::epic_drive::EpicIo;
use crate::cohorte::{PullRequest, PullRequestState};
use crate::ipc::ErrorCode;
use crate::orchestrator::FleetStepState;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

/// FR-46: one reading a minute per root while a window shows.
pub(crate) const WATCH_MS: u64 = 60_000;
/// FR-46: ×4 with every window hidden.
pub(crate) const HIDDEN_FACTOR: u64 = 4;
/// FR-46: failures double the wait, up to 10 min.
pub(crate) const BACKOFF_MAX_MS: u64 = 600_000;

/// The wait before the next reading of a root.
pub(crate) fn interval_ms(hidden: bool, failures: u32) -> u64 {
    let base = if hidden {
        WATCH_MS * HIDDEN_FACTOR
    } else {
        WATCH_MS
    };
    if failures == 0 {
        return base;
    }
    (base << failures.min(8)).clamp(base, BACKOFF_MAX_MS.max(base))
}

/// One root's schedule.
#[derive(Clone, Copy, Debug, Default)]
struct RootWatch {
    due: u64,
    failures: u32,
}

/// One watched step.
struct Watched {
    orchestrator_id: String,
    key: String,
    root: String,
    cohorte_id: String,
    pr: PullRequest,
}

fn root_key(root: &str) -> String {
    let t = root.trim_end_matches(['/', '\\']);
    if t.is_empty() { root } else { t }.to_string()
}

#[derive(Default)]
pub(crate) struct Watch {
    roots: Mutex<HashMap<String, RootWatch>>,
    /// `root\0cohorteId` of every merge whose `autopilot` went out.
    sent: Mutex<HashSet<String>>,
}

impl Watch {
    /// One look: the roots that are due are read, one `gh` call each.
    pub(crate) fn tick(&self, io: &dyn EpicIo, hidden: bool) {
        let mut groups: BTreeMap<String, Vec<Watched>> = BTreeMap::new();
        for w in watched(io) {
            groups.entry(root_key(&w.root)).or_default().push(w);
        }
        let now = io.now();
        let due: Vec<String> = {
            let mut roots = self.roots.lock().unwrap_or_else(|p| p.into_inner());
            // A root with nothing at `pr` keeps its schedule until its wait is over: a step that
            // reaches `pr` just after another left it waits like any reading.
            roots.retain(|k, r| groups.contains_key(k) || r.due > now);
            groups
                .keys()
                .filter(|k| roots.get(*k).is_none_or(|r| r.due <= now))
                .cloned()
                .collect()
        };
        for key in due {
            let items = &groups[&key];
            let mut prs: Vec<PullRequest> = Vec::new();
            for w in items {
                if !prs.iter().any(|p| p.number == w.pr.number) {
                    prs.push(w.pr.clone());
                }
            }
            let read = io.pr_states(&items[0].root, &prs);
            let mut failed = read.is_err();
            if let Ok(states) = &read {
                for w in items {
                    if let Some(state) = states.get(&w.pr.number) {
                        // FR-47: a close cohorte refused backs the root off like a failed read.
                        failed |= !self.seen(io, w, *state);
                    }
                }
            }
            let mut roots = self.roots.lock().unwrap_or_else(|p| p.into_inner());
            let r = roots.entry(key.clone()).or_default();
            r.failures = if failed {
                r.failures.saturating_add(1)
            } else {
                0
            };
            r.due = now.saturating_add(interval_ms(hidden, r.failures));
        }
    }

    /// `false` when the close went out and cohorte refused it in a way that is worth sending again.
    fn seen(&self, io: &dyn EpicIo, w: &Watched, state: PullRequestState) -> bool {
        io.with_fleet(&w.orchestrator_id, &mut |f| {
            let Some(pr) = f
                .steps
                .iter_mut()
                .find(|s| s.key == w.key)
                .and_then(|s| s.cohorte.as_mut())
                .and_then(|c| c.pr.as_mut())
                .filter(|p| p.number == w.pr.number && p.state != state)
            else {
                return false;
            };
            pr.state = state;
            true
        });
        if state != PullRequestState::Merged {
            return true; // FR-48: Francois decides nothing.
        }
        let once = format!("{}\u{0}{}", root_key(&w.root), w.cohorte_id);
        if !self
            .sent
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(once.clone())
        {
            return true;
        }
        let error = match io.autopilot(&w.root, &w.cohorte_id) {
            Ok(()) => None,
            Err(e) if answered(&e) => None,
            Err(e) => {
                self.sent
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&once);
                Some(e)
            }
        };
        let retry = error.is_some();
        record(io, w, error);
        !retry
    }
}

/// FR-47: cohorte answered and the answer is final: exit 4 (`CohorteDrivenElsewhere`, `cohorte ui`
/// drives it) and exit 5 (`CohortePersonOnly`, the project's gate wants a person). Exit 1 and any
/// other failure are sent again at a later reading.
fn answered(e: &crate::ipc::AppError) -> bool {
    matches!(
        e.code,
        ErrorCode::CohorteDrivenElsewhere | ErrorCode::CohortePersonOnly
    )
}

/// The refusal of the close on the step, for its card; `None` clears it. Never sets `hold`: holds
/// are for queued steps.
fn record(io: &dyn EpicIo, w: &Watched, error: Option<crate::ipc::AppError>) {
    io.with_fleet(&w.orchestrator_id, &mut |f| {
        let Some(c) = f
            .steps
            .iter_mut()
            .find(|s| s.key == w.key)
            .and_then(|s| s.cohorte.as_mut())
            .filter(|c| {
                c.hold.is_none()
                    && c.hold_error.as_ref().map(|e| (&e.code, &e.message))
                        != error.as_ref().map(|e| (&e.code, &e.message))
            })
        else {
            return false;
        };
        c.hold_error = error.clone();
        true
    });
}

/// Every ticket step of a live fleet at phase `pr` with a PR cohorte named. A `done` one too: the
/// documents can say MERGED (§4.3 row 2) while nothing has closed the feature yet.
fn watched(io: &dyn EpicIo) -> Vec<Watched> {
    let mut out = Vec::new();
    for orchestrator_id in io.orchestrators() {
        io.with_fleet(&orchestrator_id, &mut |f| {
            let mut changed = false;
            for s in &mut f.steps {
                // FR-47: the refusal of a close is for as long as the step is at `pr`.
                if let Some(c) = s.cohorte.as_mut().filter(|c| {
                    c.hold.is_none() && c.hold_error.is_some() && c.phase.as_deref() != Some("pr")
                }) {
                    c.hold_error = None;
                    changed = true;
                }
                let (Some(t), Some(c)) = (s.step.ticket.as_ref(), s.cohorte.as_ref()) else {
                    continue;
                };
                let (Some(id), Some(pr)) = (t.cohorte_id.as_ref(), c.pr.as_ref()) else {
                    continue;
                };
                if s.state == FleetStepState::Dropped || c.phase.as_deref() != Some("pr") {
                    continue;
                }
                out.push(Watched {
                    orchestrator_id: orchestrator_id.clone(),
                    key: s.key.clone(),
                    root: t.root.clone(),
                    cohorte_id: id.clone(),
                    pr: pr.clone(),
                });
            }
            changed
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_minute_four_when_hidden_doubling_on_failure_up_to_ten() {
        let m = WATCH_MS;
        assert_eq!(interval_ms(false, 0), m);
        assert_eq!(interval_ms(true, 0), 4 * m);
        let shown: Vec<_> = (1..=6).map(|n| interval_ms(false, n)).collect();
        assert_eq!(shown, [2 * m, 4 * m, 8 * m, 10 * m, 10 * m, 10 * m]);
        assert_eq!(interval_ms(true, 1), 8 * m);
        assert_eq!(interval_ms(true, 2), 10 * m);
        assert_eq!(interval_ms(false, 400), 10 * m, "no overflow");
    }
}
