//! jira-epic-cohorte FR-24, FR-25, FR-32 (EP-5): what starting and refreshing an epic ask of Jira.
//!
//! Pure here: the check of the chosen tickets, the snapshot a fleet keeps (identities only), its
//! refresh, and which live orchestrator already conducts an epic. The reads are in
//! `epic_start_app.rs`; the orchestrator itself is created by `session` (`jira` never names it).

use super::epic::{EpicChild, JiraEpicDetail};
use super::identity::ticket_uid;
use crate::ipc::{AppError, ErrorCode};
use crate::orchestrator::ticket::{EpicSnapshot, EpicSnapshotChild};
use crate::ticket_ref::TicketRef;
use serde_json::json;

/// FR-24: 1 to 32 tickets — the most a plan can hold (cli-companion FR-22).
pub const MAX_TICKETS: usize = 32;

fn invalid(field: &str, message: &str, key: Option<&str>) -> AppError {
    let mut detail = json!({ "field": field });
    if let Some(key) = key {
        detail["key"] = json!(key);
    }
    AppError::with_detail(ErrorCode::InvalidInput, message, detail)
}

fn uid(r: &TicketRef) -> String {
    ticket_uid(r.site.as_deref(), &r.id)
}

/// FR-24: every chosen key is a ticket of the epic as read now, and is not left out.
pub fn check_choice(detail: &JiraEpicDetail, tickets: &[String]) -> Result<(), AppError> {
    if tickets.is_empty() || tickets.len() > MAX_TICKETS {
        return Err(invalid(
            "tickets",
            "choose 1 to 32 tickets of the epic",
            None,
        ));
    }
    for (i, key) in tickets.iter().enumerate() {
        if tickets[..i].contains(key) {
            return Err(invalid("tickets", "a ticket is chosen twice", Some(key)));
        }
        let Some(child) = detail.children.iter().find(|c| &c.ticket.key == key) else {
            return Err(invalid(
                "tickets",
                "this ticket is not in the epic",
                Some(key),
            ));
        };
        if child.excluded.is_some() {
            return Err(invalid(
                "tickets",
                "this ticket cannot be taken through cohorte",
                Some(key),
            ));
        }
    }
    Ok(())
}

fn snapshot_child(c: &EpicChild, chosen: bool) -> EpicSnapshotChild {
    EpicSnapshotChild {
        ticket: c.ticket.clone(),
        project_id: c.project_id.clone(),
        root: c.root.clone(),
        blocked_by: c.blocked_by.clone(),
        excluded: c.excluded,
        chosen,
        left_epic: false,
    }
}

/// FR-25: what the fleet keeps of the epic — refs, projects, links, exclusions, the choice. No
/// description, no criteria, no connection.
pub(crate) fn snapshot(detail: &JiraEpicDetail, tickets: &[String], now: u64) -> EpicSnapshot {
    EpicSnapshot {
        epic: detail.ticket.clone(),
        site: detail.ticket.site.clone().unwrap_or_default(),
        children: detail
            .children
            .iter()
            .map(|c| snapshot_child(c, tickets.contains(&c.ticket.key)))
            .collect(),
        taken_at: now,
    }
}

/// FR-32: the epic as read now replaces the snapshot. A ticket keeps its choice; a takeable one that
/// is new joins it chosen (the click is the choice); a planned one that left the epic keeps its
/// entry, marked. `planned`: the keys the fleet's ticket steps hold.
pub(crate) fn refreshed(
    old: &EpicSnapshot,
    detail: &JiraEpicDetail,
    planned: &[String],
    now: u64,
) -> EpicSnapshot {
    let was = |c: &EpicChild| {
        old.children
            .iter()
            .find(|o| uid(&o.ticket) == uid(&c.ticket))
    };
    let mut children: Vec<EpicSnapshotChild> = detail
        .children
        .iter()
        .map(|c| {
            let chosen = match was(c) {
                Some(o) => o.chosen,
                None => c.excluded.is_none(),
            };
            snapshot_child(c, chosen)
        })
        .collect();
    for o in &old.children {
        let still = detail
            .children
            .iter()
            .any(|c| uid(&c.ticket) == uid(&o.ticket));
        if !still && planned.contains(&o.ticket.uid_in(&old.site)) {
            children.push(EpicSnapshotChild {
                left_epic: true,
                ..o.clone()
            });
        }
    }
    EpicSnapshot {
        epic: detail.ticket.clone(),
        site: detail
            .ticket
            .site
            .clone()
            .unwrap_or_else(|| old.site.clone()),
        children,
        taken_at: now,
    }
}

/// FR-24: the live orchestrator that conducts `epic`, compared on site + Jira id, never the key.
pub fn conducted_by<'a>(
    fleets: impl IntoIterator<Item = (&'a str, &'a TicketRef)>,
    epic: &TicketRef,
) -> Option<String> {
    let want = uid(epic);
    fleets
        .into_iter()
        .find(|(_, e)| uid(e) == want)
        .map(|(id, _)| id.to_string())
}

/// `JIRA_EPIC_CONDUCTED { orchestratorId }`.
pub fn conducted(orchestrator_id: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraEpicConducted,
        "An orchestrator already conducts this epic.",
        json!({ "orchestratorId": orchestrator_id }),
    )
}

/// FR-25: `config.goal`.
pub fn goal(epic: &TicketRef) -> String {
    // The goal rides every turn's command line: a summary of at most 120 characters.
    let summary = crate::orchestrator::prompt_epic::one_line(&epic.summary, 120);
    format!("Conduct the epic {} · {summary}", epic.key)
}

#[cfg(test)]
#[path = "epic_start_tests.rs"]
mod tests;
