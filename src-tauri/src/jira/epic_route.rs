//! jira-epic-cohorte FR-17 / §7, jira-multi-account FR-24 / FR-49: whether the driver may adopt or
//! file a ticket **now**, with the account and the cohorte root the ticket resolves to today.
//!
//! A step records the root it was planned in, but the Jira project can be remapped, its account
//! disconnected or removed, or a second site mapped into the root since. None of that may make the
//! driver adopt another site's ticket or file into the wrong repository: the step is held
//! `notFiled` with the reason, and the user drops it and plans it again. Pure; `commands` feeds it.

use super::credentials::SavedConnection;
use super::roots::{ambiguous_key, root_of, CohorteRoot};
use super::route::not_mapped;
use super::{project_of, resolve, JiraSettings};
use crate::cohorte::same_root;
use crate::ipc::{AppError, ErrorCode};
use crate::ticket_ref::TicketRef;

/// What the ticket resolves to now, as `commands` reads it.
pub(super) struct Now<'a> {
    pub settings: &'a JiraSettings,
    pub connections: &'a [SavedConnection],
    pub roots: &'a [CohorteRoot],
    pub bridge_enabled: bool,
    /// An account that cannot answer: its error, named (`Connection::unusable`).
    pub unusable: &'a dyn Fn(&str) -> Option<AppError>,
}

/// The reason `ticket`, recorded in `step_root`, must not be adopted or filed now; `None` when its
/// route, its root and its key are all as they were planned. Never asked of a filed step (§7:
/// "a filed one goes on").
pub(super) fn route_error(now: &Now, ticket: &TicketRef, step_root: &str) -> Option<AppError> {
    if !now.settings.enabled {
        return Some(super::tickets::not_enabled());
    }
    let site = ticket.site.as_deref().unwrap_or_default();
    let project = project_of(&ticket.key);
    // The one account the resolver names, never another (FR-24).
    let Some((_, account)) = resolve(now.settings, now.connections, Some(site), project) else {
        return Some(not_mapped(Some(site), project));
    };
    if let Some(e) = (now.unusable)(&account.id) {
        return Some(e);
    }
    let Some(root) = root_of(now.roots, site, &ticket.key).filter(|_| now.bridge_enabled) else {
        return Some(AppError::new(
            ErrorCode::CohorteNotDetected,
            "cohorte 4.2 or later is not detected for this ticket's project.",
        ));
    };
    if let Some(sites) = root.ambiguous(project) {
        return Some(ambiguous_key(project, &sites));
    }
    if !same_root(&root.view.root, step_root) {
        return Some(AppError::with_detail(
            ErrorCode::InvalidInput,
            format!(
                "{project} now maps to another repository than the one this step was planned in: drop the step and plan it again.",
            ),
            serde_json::json!({ "field": "root" }),
        ));
    }
    None
}

#[cfg(test)]
#[path = "epic_route_tests.rs"]
mod tests;
