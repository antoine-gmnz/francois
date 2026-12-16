//! jira-epic-cohorte FR-46 – FR-48 (EP-9, FRAN-113): a PR merged on GitHub closes its feature,
//! with `cohorte ui` closed and no window open.
//!
//!  * **What is watched**: the ticket steps of a live fleet whose cohorte phase is `pr` and whose
//!    PR cohorte named. No such step, no `gh` call (FR-46).
//!  * **Cadence**: one `gh` call per root at most every [`WATCH_MS`], ×[`HIDDEN_FACTOR`] with every
//!    window hidden, ×2 on each failure up to [`BACKOFF_MAX_MS`]. A root whose last wait is over
//!    is read as soon as one of its steps reaches `pr`.
//!  * **Merged** (FR-47): `cohorte autopilot <id> --detach`, **once** per process. cohorte closes
//!    the feature and the projection makes the step `done`; nothing here moves a step's state. A
//!    command that never reached cohorte (not started, no answer in time) is sent again at the
//!    next reading; one cohorte answered is not: exit 4 (`cohorte ui` drives it, and watches PRs
//!    itself) needs nothing, and another refusal would only be refused again. Paused fleet or cost limit reached: it is sent all the
//!    same, closing is not a start.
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
            {
                let mut roots = self.roots.lock().unwrap_or_else(|p| p.into_inner());
                let r = roots.entry(key.clone()).or_default();
                r.failures = if read.is_ok() {
                    0
                } else {
                    r.failures.saturating_add(1)
                };
                r.due = now.saturating_add(interval_ms(hidden, r.failures));
            }
            let Ok(states) = read else { continue };
            for w in items {
                if let Some(state) = states.get(&w.pr.number) {
                    self.seen(io, w, *state);
                }
            }
        }
    }

    fn seen(&self, io: &dyn EpicIo, w: &Watched, state: PullRequestState) {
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
            return; // FR-48: Francois decides nothing.
        }
        let once = format!("{}\u{0}{}", root_key(&w.root), w.cohorte_id);
        if !self
            .sent
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(once.clone())
        {
            return;
        }
        match io.autopilot(&w.root, &w.cohorte_id) {
            Ok(()) => {}
            Err(e) if answered(&e) => {}
            Err(_) => {
                self.sent
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&once);
            }
        }
    }
}

/// cohorte ran and said no: exit 4 (`CohorteDrivenElsewhere`), 5 (`CohortePersonOnly`), or any
/// other exit (`cli::failed_with` puts it in `detail.exitCode`).
fn answered(e: &crate::ipc::AppError) -> bool {
    matches!(
        e.code,
        ErrorCode::CohorteDrivenElsewhere | ErrorCode::CohortePersonOnly
    ) || e
        .detail
        .as_ref()
        .is_some_and(|d| d.get("exitCode").is_some())
}

/// Every ticket step of a live fleet at phase `pr` with a PR cohorte named. A `done` one too: the
/// documents can say MERGED (§4.3 row 2) while nothing has closed the feature yet.
fn watched(io: &dyn EpicIo) -> Vec<Watched> {
    let mut out = Vec::new();
    for orchestrator_id in io.orchestrators() {
        io.with_fleet(&orchestrator_id, &mut |f| {
            for s in &f.steps {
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
            false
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
