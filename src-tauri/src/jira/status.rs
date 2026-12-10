//! FR-33, read side: the `from → to` preview of a configured transition from the issue's CURRENT
//! status. The target is matched by **name**, case-insensitively, against the transitions the
//! workflow offers; nothing is ever mapped to a "closest" status.
//!
//! When the transport cannot list transitions (`acli` has no such command — research §2), the
//! preview is `available: false` **without** a reason: claiming `notInWorkflow` would itself be a
//! guess.

use super::client::Transition;
use super::{PreviewReason, TransitionPreview};

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

pub fn preview(
    current: &str,
    target: Option<&str>,
    offered: Option<&[Transition]>,
) -> TransitionPreview {
    let target = target.map(str::trim).filter(|t| !t.is_empty());
    let mut p = TransitionPreview {
        from: current.to_string(),
        to: target.unwrap_or("").to_string(),
        available: false,
        reason: None,
    };
    let Some(target) = target else {
        return p; // no status picked in Settings (FR-11): the write stays disabled
    };
    if same(current, target) {
        p.reason = Some(PreviewReason::Already);
        return p;
    }
    let Some(offered) = offered else {
        return p;
    };
    match offered.iter().find(|t| same(&t.to.name, target)) {
        Some(t) => {
            p.to = t.to.name.clone();
            p.available = true;
        }
        None => p.reason = Some(PreviewReason::NotInWorkflow),
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::Status;
    use crate::jira::StatusCategory;

    fn t(to: &str) -> Transition {
        Transition {
            id: "1".into(),
            name: to.into(),
            to: Status {
                name: to.into(),
                category: StatusCategory::InProgress,
            },
        }
    }

    #[test]
    fn matches_the_target_name_case_insensitively() {
        let offered = [t("À faire"), t("En cours"), t("Terminé")];
        let p = preview("À faire", Some("en COURS"), Some(&offered));
        assert!(p.available);
        assert_eq!(p.to, "En cours");
        assert_eq!(p.reason, None);
    }

    #[test]
    fn a_status_the_workflow_lacks_is_not_in_workflow_never_substituted() {
        let offered = [t("À faire"), t("En cours"), t("Terminé")];
        let p = preview("En cours", Some("In Review"), Some(&offered));
        assert!(!p.available);
        assert_eq!(p.to, "In Review");
        assert_eq!(p.reason, Some(PreviewReason::NotInWorkflow));
    }

    #[test]
    fn already_there_is_already() {
        let p = preview("En cours", Some("en cours"), Some(&[]));
        assert_eq!(p.reason, Some(PreviewReason::Already));
        assert!(!p.available);
    }

    #[test]
    fn no_picked_status_or_no_transition_list_is_unavailable_without_a_reason() {
        let p = preview("To Do", None, Some(&[t("In Progress")]));
        assert_eq!((p.available, p.reason, p.to.as_str()), (false, None, ""));
        let p = preview("To Do", Some("In Progress"), None);
        assert_eq!((p.available, p.reason), (false, None));
    }
}
