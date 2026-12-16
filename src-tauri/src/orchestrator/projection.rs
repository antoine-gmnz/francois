//! jira-epic-cohorte FR-7 – FR-9, §4.3: a ticket step's state is a **projection** of its cohorte
//! feature — recomputed from the documents of its root each time they arrive, never moved by a turn
//! of its host session. Pure over a `PersistedFleet`; `jira::epic_fleet` feeds it.
//!
//! What it writes: the step's `state`, `endedAt` and `error`, and in `FleetStep.cohorte` what the
//! documents say plus the holds they prove (`cp0`, `cohorteMissing`). The rest of that record is the
//! driver's (`fetchFailed`, `takeFailed`, `behind`, `pause`) and is kept — `pause` until the phase
//! moves, and a PR state the watch read on GitHub over the documents' `OPEN` (FR-48).

use super::persist::PersistedFleet;
use super::queue::{set_done, set_failed};
use super::ticket::{StepCohorte, TicketHold};
use super::{FleetStep, FleetStepState};
use crate::cohorte::{same_root, Feature, PullRequest, PullRequestState, RootView};
use crate::ipc::{AppError, ErrorCode};

/// What the documents make of a step (§4.3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Verdict {
    Done,
    Active {
        holds_slot: bool,
    },
    Failed,
    Queued,
    /// Rows 7 and 11: nothing Francois can read a state from.
    Keep,
}

/// Row 6: did the feature stop *after* the step was accepted? A date that cannot be read counts as
/// after: the step then shows `failed`, which a person can act on, where `queued` would start again
/// by itself a ticket somebody abandoned.
fn stopped_since(feature: &Feature, accepted_at: Option<u64>) -> bool {
    let at = chrono::DateTime::parse_from_rfc3339(&feature.updated_at)
        .ok()
        .and_then(|d| u64::try_from(d.timestamp_millis()).ok());
    match (at, accepted_at) {
        (Some(at), Some(accepted)) => at > accepted,
        _ => true,
    }
}

fn stopped(feature: &Feature) -> bool {
    matches!(feature.phase.as_str(), "failed" | "abandoned")
}

fn merged(feature: &Feature) -> bool {
    feature
        .pull_request
        .as_ref()
        .is_some_and(|p| p.state == PullRequestState::Merged)
}

/// §4.3 from row 2 down, first match wins. `status` is the ticket's; `None`: gone from the list.
fn verdict(feature: Option<&Feature>, status: Option<&str>) -> Verdict {
    if let Some(f) = feature {
        if merged(f) {
            return Verdict::Done; // row 2, whatever the phase
        }
        return match f.phase.as_str() {
            "closing" | "acceptance" | "done" => Verdict::Done, // row 3
            "provisioning" | "framing" | "cp1" | "freezing" | "autopilot" | "cp2" | "cp3"
            | "shipping" => Verdict::Active { holds_slot: true }, // row 4
            "pr" | "merging" => Verdict::Active { holds_slot: false }, // row 5
            "failed" | "abandoned" => Verdict::Failed,          // row 6
            _ => Verdict::Keep,                                 // row 7
        };
    }
    match status {
        Some("discussion" | "validate" | "backlog") => Verdict::Queued, // row 8
        Some("rejected") => Verdict::Failed,                            // row 9
        Some("acceptance" | "done") => Verdict::Done,                   // row 10
        _ => Verdict::Keep,                                             // row 11
    }
}

fn failure(feature: Option<&Feature>) -> AppError {
    let message = match feature {
        Some(f) if f.phase == "abandoned" => "The ticket was abandoned in cohorte.".to_string(),
        Some(f) => f
            .error
            .clone()
            .filter(|e| !e.trim().is_empty())
            .unwrap_or_else(|| "cohorte stopped on an error.".into()),
        None => "The ticket was rejected in cohorte.".to_string(),
    };
    AppError::new(ErrorCode::CohorteCliFailed, message)
}

fn project_step(
    step: &mut FleetStep,
    cohorte_id: &str,
    accepted_at: Option<u64>,
    view: &RootView,
    now: u64,
) {
    let ticket = view.tickets.iter().find(|t| t.id == cohorte_id);
    let status = ticket.map(|t| t.status.as_str());
    // Row 8: a feature that had stopped before the plan is no feature of this step.
    let seen = view.features.get(cohorte_id);
    let merged_or_live = |f: &&Feature| merged(f) || !stopped(f) || stopped_since(f, accepted_at);
    let feature = seen.filter(merged_or_live);
    let verdict = verdict(feature, status);

    let mut doc = step.cohorte.take().unwrap_or_default();
    if ticket.is_some() || seen.is_some() {
        let phase = feature.map(|f| f.phase.clone());
        if phase != doc.phase {
            doc.pause = None; // FR-50: the drive is no longer where *Stop all* found it
        }
        doc.status = status.map(str::to_string);
        doc.phase = phase;
        doc.pr = github_kept(doc.pr.take(), feature.and_then(|f| f.pull_request.clone()));
    }
    // FR-12: spent before the plan counts, and it is not unspent when the feature goes away.
    doc.cost_usd = seen.map_or(doc.cost_usd, |f| f.cost_usd);

    if step.state != FleetStepState::Done {
        move_to(step, verdict, feature, now);
    }
    doc.holds_slot = step.state == FleetStepState::Active
        && match verdict {
            Verdict::Active { holds_slot } => holds_slot,
            _ => doc.holds_slot,
        };
    set_hold(&mut doc, step.state, ticket.is_none() && seen.is_none());
    if doc.hold == Some(TicketHold::CohorteMissing) && doc.hold_error.is_none() {
        let account = step.step.ticket.as_ref().and_then(|t| t.account_id.clone());
        doc.hold_error = account.map(|a| missing_from(&a));
    }
    // A failed step is `starting` only while its Retry is sent (FR-43a): the driver releases it.
    if !matches!(step.state, FleetStepState::Queued | FleetStepState::Failed) {
        step.starting = false;
    }
    step.cohorte = Some(doc);
}

/// FR-48: with `cohorte ui` closed, cohorte's documents keep a PR `OPEN` that GitHub closed. What
/// the PR watch (`jira::epic_watch`) read for the **same** PR stays until it reads `OPEN` again.
/// It never makes a step done: only the documents do (rows 2 and 3).
fn github_kept(known: Option<PullRequest>, said: Option<PullRequest>) -> Option<PullRequest> {
    match (known, said) {
        (Some(k), Some(mut s))
            if s.number == k.number
                && s.state == PullRequestState::Open
                && k.state != PullRequestState::Open =>
        {
            s.state = k.state;
            Some(s)
        }
        (_, said) => said,
    }
}

/// FR-8 is the caller's (a `done` step never comes here). FR-9: leaving `failed` clears what ended it.
fn move_to(step: &mut FleetStep, verdict: Verdict, feature: Option<&Feature>, now: u64) {
    let to = match verdict {
        Verdict::Keep => return,
        Verdict::Done => {
            step.error = None;
            return set_done(step, now);
        }
        Verdict::Failed => {
            let ended = step
                .ended_at
                .filter(|_| step.state == FleetStepState::Failed);
            return set_failed(step, failure(feature), ended.unwrap_or(now));
        }
        Verdict::Active { .. } => FleetStepState::Active,
        Verdict::Queued => FleetStepState::Queued,
    };
    step.state = to;
    step.error = None;
    step.ended_at = None;
}

/// FR-22: cohorte keeps its tickets per Claude config dir. When the project's default account
/// changes, the one the ticket was filed with is the one that still sees it.
fn missing_from(account_id: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::CohorteCliFailed,
        format!("cohorte does not list this ticket for the project's account: it was filed with {account_id}."),
        serde_json::json!({ "accountId": account_id }),
    )
}

fn set_hold(doc: &mut StepCohorte, state: FleetStepState, missing: bool) {
    let live = matches!(state, FleetStepState::Queued | FleetStepState::Active);
    let queued = state == FleetStepState::Queued;
    let hold = match doc.hold {
        _ if live && missing => Some(TicketHold::CohorteMissing),
        _ if queued && matches!(doc.status.as_deref(), Some("discussion" | "validate")) => {
            Some(TicketHold::Cp0)
        }
        Some(h @ (TicketHold::FetchFailed | TicketHold::TakeFailed)) if queued => Some(h),
        _ => None,
    };
    if hold != doc.hold {
        doc.hold_error = None;
    }
    doc.hold = hold;
}

/// FR-7: recompute every ticket step of `view`'s root. A root whose list has not been read says
/// nothing (FR-14), a step that is not filed is simply queued (row 8), and a dropped one never comes
/// back (FR-9). Returns whether the fleet changed.
pub(crate) fn project(fleet: &mut PersistedFleet, view: &RootView, now: u64) -> bool {
    if !view.snapshotted {
        return false;
    }
    let mut changed = false;
    for step in &mut fleet.steps {
        let Some(t) = &step.step.ticket else { continue };
        if step.state == FleetStepState::Dropped || !same_root(&t.root, &view.root) {
            continue;
        }
        let (Some(id), accepted_at) = (t.cohorte_id.clone(), t.accepted_at) else {
            continue;
        };
        let before = step.clone();
        project_step(step, &id, accepted_at, view, now);
        changed |= *step != before;
    }
    changed
}

#[cfg(test)]
#[path = "projection_tests.rs"]
mod tests;
