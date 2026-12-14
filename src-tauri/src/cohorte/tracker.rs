//! cohorte-run FR-5: which Jira project Cohorte sends this project's tickets to.
//!
//! Cohorte does not check that a key it is given belongs there: a wrong one would be updated later, in
//! another project. From 1.2.0 `ticket list --json` says it (`jira`). Before, one file is read, and
//! only when a Jira ticket is about to be filed: `.claude/profile.json`, which `cohorte sync` writes
//! and the project commits. It is never written.

use serde_json::Value;
use std::path::Path;

/// `tickets.jira` of the profile.
#[derive(Clone, Debug, PartialEq)]
pub struct JiraTracker {
    pub project: String,
    /// The host (`acme.atlassian.net`). `None`: Cohorte uses the one its MCP server is signed in to.
    pub site: Option<String>,
}

fn host(site: &str) -> Option<String> {
    let site = site.trim().to_ascii_lowercase();
    let bare = site.split("://").last()?.split('/').next()?;
    match bare {
        "" => None,
        h if h.contains('.') => Some(h.to_string()),
        name => Some(format!("{name}.atlassian.net")),
    }
}

fn parse(profile: &Value) -> Option<JiraTracker> {
    let tickets = profile.get("tickets")?;
    if tickets.get("provider")?.as_str()? != "jira" {
        return None;
    }
    named_in(tickets)
}

/// The `jira: {project, site}` of `holder`: the profile's `tickets`, or the list document.
pub fn named_in(holder: &Value) -> Option<JiraTracker> {
    let jira = holder.get("jira")?;
    Some(JiraTracker {
        project: jira.get("project")?.as_str()?.trim().to_string(),
        site: jira.get("site").and_then(Value::as_str).and_then(host),
    })
}

pub fn jira_tracker(root: &str) -> Option<JiraTracker> {
    let raw = std::fs::read(Path::new(root).join(".claude").join("profile.json")).ok()?;
    parse(&serde_json::from_slice(&raw).ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_profile_names_the_project_and_maybe_the_site() {
        let t = |jira: Value| parse(&json!({"tickets": {"provider": "jira", "jira": jira}}));
        let site = |s: &str| t(json!({"project": "ORB", "site": s})).unwrap().site;
        for s in [
            "acme",
            "acme.atlassian.net",
            "https://ACME.atlassian.net/jira",
        ] {
            assert_eq!(site(s).as_deref(), Some("acme.atlassian.net"), "{s}");
        }
        assert_eq!(site(" "), None);
        assert_eq!(t(json!({"project": "ORB"})).unwrap().project, "ORB");
        assert_eq!(t(json!({})), None);
        let md = json!({"tickets": {"provider": "markdown", "jira": {"project": "ORB"}}});
        assert_eq!(parse(&md), None);
        assert_eq!(jira_tracker("/nowhere"), None);
    }

    #[test]
    fn the_list_names_them_itself_from_1_2_0() {
        let list = |raw| super::super::documents::parse_ticket_list(raw).unwrap();
        let l = list(include_str!("fixtures/v1.2.0/ticket-list-jira.json"));
        assert_eq!(l.provider.as_deref(), Some("jira"));
        let t = l.jira.expect("named");
        assert_eq!(t.project, "ORB");
        assert_eq!(t.site.as_deref(), Some("acme.atlassian.net"));
        assert_eq!(
            list(include_str!("fixtures/v1.0.1/ticket-list.json")).jira,
            None
        );
        assert_eq!(
            named_in(&json!({"jira": {"project": null, "site": null}})),
            None
        );
    }
}
