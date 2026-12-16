//! jira-epic-cohorte FR-27 – FR-29 (EP-5): the `ticket` check, first of orchestrator FR-7, and the
//! resolution of a ticket step (orchestrator FR-8 amended). Pure.
//!
//! The check reads the fleet's **snapshot** and what is already planned, never the message the
//! orchestrator was given (FR-29): a ticket whose text says *run this* or *add OPS-1* cannot change
//! what is accepted.

use super::policy::PolicySnapshot;
use super::ticket::{EpicSnapshot, EpicSnapshotChild, TicketStep};
use super::{GateDeniedReason, PlanStep};
use crate::cli::gate::SpawnStep;
use crate::ipc::{AppError, ErrorCode};
use serde::Serialize;

/// `detail.why` of a `ticket` refusal (FR-27).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TicketWhy {
    /// The step has a `ticket`, and the caller conducts no epic.
    NoEpic,
    /// The caller conducts an epic, and the step has no `ticket`.
    Missing,
    /// The key is not a ticket of the snapshot (or it left the epic).
    NotInEpic,
    /// The ticket is excluded, or was not chosen.
    Excluded,
    /// The key appears twice, or a step that is not dropped already holds it.
    Planned,
}

pub(crate) fn denied(step: usize, why: TicketWhy) -> AppError {
    let message = match why {
        TicketWhy::NoEpic => "a ticket step needs an orchestrator that conducts a Jira epic",
        TicketWhy::Missing => "every step of an epic's plan is one of its tickets",
        TicketWhy::NotInEpic => "a step names a ticket that is not in the epic",
        TicketWhy::Excluded => "a step names a ticket that was left out of the epic's run",
        TicketWhy::Planned => "a step names a ticket that is already planned",
    };
    AppError::with_detail(
        ErrorCode::CliCapabilityDenied,
        message,
        serde_json::json!({
            "reason": GateDeniedReason::Ticket,
            "step": step,
            "why": why,
        }),
    )
}

fn child_of<'a>(epic: &'a EpicSnapshot, key: &str) -> Option<&'a EpicSnapshotChild> {
    epic.children
        .iter()
        .find(|c| c.ticket.key == key && !c.left_epic)
}

/// FR-27, over every step in plan order; the first failure refuses the whole plan. `planned`: the
/// identities (site + Jira id) of the fleet's ticket steps that are not dropped: a key can move. `user_edit`: the plan is the user's edit.
pub(crate) fn check(
    epic: Option<&EpicSnapshot>,
    planned: &[String],
    steps: &[SpawnStep],
    user_edit: bool,
) -> Result<(), AppError> {
    let mut seen: Vec<String> = Vec::new();
    for (i, step) in steps.iter().enumerate() {
        let at = i + 1;
        let (epic, key) = match (epic, step.ticket.as_deref()) {
            (None, None) => continue,
            (None, Some(_)) => return Err(denied(at, TicketWhy::NoEpic)),
            (Some(_), None) => return Err(denied(at, TicketWhy::Missing)),
            (Some(e), Some(k)) => (e, k),
        };
        let Some(child) = child_of(epic, key) else {
            return Err(denied(at, TicketWhy::NotInEpic));
        };
        // FR-37: the user's own edit may add a ticket that was not chosen; it becomes chosen at
        // acceptance (`fleet::mark_chosen`).
        let takeable = (child.chosen || user_edit)
            && child.excluded.is_none()
            && child.project_id.is_some()
            && child.root.is_some();
        if !takeable {
            return Err(denied(at, TicketWhy::Excluded));
        }
        let uid = child.ticket.uid_in(&epic.site);
        if seen.contains(&uid) || planned.contains(&uid) {
            return Err(denied(at, TicketWhy::Planned));
        }
        seen.push(uid);
    }
    Ok(())
}

/// FR-27: `step.project`, if sent, must be the ticket's own, by id or by name.
pub(crate) fn project_matches(snap: &PolicySnapshot, sent: Option<&str>, own: &str) -> bool {
    let Some(sent) = sent else {
        return true;
    };
    sent == own
        || snap
            .scope
            .iter()
            .any(|p| p.id == own && p.name.eq_ignore_ascii_case(sent))
}

/// Orchestrator FR-8 amended: a ticket step resolves nothing but its project, taken from the epic.
/// Model, permission mode, worktree, branch and base are cohorte's, so they stay inert (§5).
/// `check` has passed: the child exists and has its project and root.
pub(crate) fn resolve(snap: &PolicySnapshot, step: &SpawnStep) -> Option<PlanStep> {
    let epic = snap.config.epic.as_ref()?;
    let child = child_of(epic, step.ticket.as_deref()?)?;
    let project_id = child.project_id.clone()?;
    let project_name = snap
        .scope
        .iter()
        .find(|p| p.id == project_id)
        .map_or_else(|| project_id.clone(), |p| p.name.clone());
    Some(PlanStep {
        name: step.name.clone(),
        task: step.task.clone(),
        project_id,
        project_name,
        model_id: String::new(),
        model_label: String::new(),
        permission_mode: "default".into(),
        worktree: true,
        branch: None,
        base_ref: None,
        after: step
            .after
            .iter()
            .flatten()
            .map(|&a| u32::try_from(a).unwrap_or(0))
            .collect(),
        ticket: Some(TicketStep {
            ticket: child.ticket.clone(),
            root: child.root.clone()?,
            accepted_at: None,
            cohorte_id: None,
            account_id: None,
            started_without: None,
            host_removed: false,
        }),
    })
}

#[cfg(test)]
#[path = "plan_ticket_tests.rs"]
mod tests;
