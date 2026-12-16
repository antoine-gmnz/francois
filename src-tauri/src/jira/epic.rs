//! jira-epic-cohorte FR-1 – FR-5 (EP-2): the Jira epics, and the tickets of one.
//!
//!  * `jira_epics`, [`plan`] then [`run`]: the open epics, one query per connection, answered in
//!    groups — an account that fails is the `error` of its own group (jira-multi-account FR-31).
//!  * `jira_epic`, [`locate`] then [`read`]: one epic with the account its project is mapped with,
//!    and for each of its tickets what blocks it and why it cannot be taken, if so.
//!
//! The two queries are fixed. What enters them is a mapped project key (`is_project_key`) or an
//! issue key ([`check_key`]), quoted. This module **only reads**: it calls the client's `search`
//! and `issue`, and nothing else (`the_module_only_reads`). Nothing is written to disk or logged.

use super::bridge::{cut_bytes, link_in};
use super::client::{Issue, SearchPage};
use super::connection::Connection;
use super::connections::not_found;
use super::link::{norm_key, KEY_PREFIX_MAX};
use super::list::{attached, no_mapping};
use super::roots::{root_of, CohorteRoot};
use super::route::{not_mapped, Route, Routes};
use super::tickets::not_enabled;
use super::{
    is_issue_key, project_of, resolve, JiraSettings, JiraStatus, StatusCategory, TicketRef,
    UserRef, LIST_MAX,
};
use crate::ipc::{AppError, ErrorCode};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Instant;

/// The epic's description, as the detail carries it.
pub const GOAL_MAX_BYTES: usize = 4 * 1024;
/// FR-2: `^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,9}$`.
const NUMBER_MAX_DIGITS: usize = 10;
/// The one entry of a connection's kept epics: its last query.
const KEPT: &str = "epics";

// ---------- contract mirror (contract/jira-epic-cohorte.ts) ----------

/// Owned by `orchestrator`, which keeps it in a fleet's snapshot: `jira` names `orchestrator`,
/// never the reverse.
pub use crate::orchestrator::ticket::EpicExclusion;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraEpicSummary {
    #[serde(rename = "ref")]
    pub ticket: TicketRef,
    pub status: JiraStatus,
    pub project_id: String,
    /// EP-5: the live orchestrator that already conducts it (site + Jira id).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conducted_by: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraEpicGroup {
    pub connection_id: String,
    pub site: String,
    pub epics: Vec<JiraEpicSummary>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct JiraEpicsData {
    pub groups: Vec<JiraEpicGroup>,
}

/// A ticket cohorte already has and has not delivered.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Filed {
    pub cohorte_id: String,
    /// Its feature's phase, or the ticket's status when it has no feature.
    pub stage: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EpicChild {
    #[serde(rename = "ref")]
    pub ticket: TicketRef,
    pub status: JiraStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    pub blocked_by: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excluded: Option<EpicExclusion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filed: Option<Filed>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraEpicDetail {
    #[serde(rename = "ref")]
    pub ticket: TicketRef,
    pub connection_id: String,
    pub status: JiraStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reporter: Option<UserRef>,
    pub goal: String,
    pub children: Vec<EpicChild>,
    pub truncated: bool,
    /// EP-5: the live orchestrator that already conducts it (site + Jira id).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conducted_by: Option<String>,
}

/// contract `JiraEpicsInput`.
#[derive(Clone, Debug, Default)]
pub struct EpicsInput {
    pub project_id: Option<String>,
    pub connection_id: Option<String>,
    pub refresh: bool,
}

fn invalid(field: &str, message: &str) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": field }))
}

/// The site is the one of the connection that read it, never the url's (jira-multi-account FR-14).
fn ticket_ref(issue: &Issue, site: &str) -> TicketRef {
    TicketRef {
        id: issue.id.clone(),
        key: issue.key.clone(),
        url: issue.url.clone(),
        summary: issue.summary.clone(),
        kind: issue.type_name.clone(),
        site: Some(site.to_string()),
    }
}

fn status_of(issue: &Issue) -> JiraStatus {
    JiraStatus {
        name: issue.status.name.clone(),
        category: issue.status.category,
    }
}

// ---------- jira_epics ----------

/// One connection's query.
pub struct Ask {
    conn: Arc<Connection>,
    /// The Jira project keys mapped with it in scope, and the Francois project of each.
    mapped: Vec<(String, String)>,
}

/// FR-1a: the connections to ask, in the order the settings first name them. Only this refuses
/// the whole call; what goes wrong with one query is in its group.
pub fn plan(
    settings: &JiraSettings,
    connections: &[Arc<Connection>],
    input: &EpicsInput,
) -> Result<Vec<Ask>, AppError> {
    if !settings.enabled {
        return Err(not_enabled());
    }
    if let Some(id) = &input.connection_id {
        if !connections.iter().any(|c| c.id() == *id) {
            return Err(not_found(id));
        }
    }
    let is = |wanted: &Option<String>, value: &str| wanted.as_deref().is_none_or(|w| w == value);
    let mut asks: Vec<Ask> = Vec::new();
    for (m, conn) in attached(settings, connections) {
        if !is(&input.project_id, &m.project_id) || !is(&input.connection_id, &conn.id()) {
            continue;
        }
        let mapped = (m.jira_project_key.clone(), m.project_id.clone());
        match asks.iter_mut().find(|a| Arc::ptr_eq(&a.conn, conn)) {
            Some(ask) => ask.mapped.push(mapped),
            None => asks.push(Ask {
                conn: conn.clone(),
                mapped: vec![mapped],
            }),
        }
    }
    if asks.is_empty() {
        return Err(no_mapping());
    }
    Ok(asks)
}

/// Asks every connection at the same time, and answers in the order of `asks`.
pub fn run(asks: &[Ask], refresh: bool) -> Vec<JiraEpicGroup> {
    std::thread::scope(|scope| {
        let sent: Vec<_> = asks
            .iter()
            .map(|ask| scope.spawn(move || ask.send(refresh)))
            .collect();
        asks.iter()
            .zip(sent)
            .map(|(ask, answer)| {
                let lost = || AppError::new(ErrorCode::Internal, "This query did not end.");
                ask.group(answer.join().unwrap_or_else(|_| Err(lost())))
            })
            .collect()
    })
}

impl Ask {
    /// Every key passed `is_project_key`: letters, digits and `_`. Quoted all the same, since one
    /// may spell a JQL keyword. The type name *Epic* depends on the site's language; the level
    /// does not.
    fn query(&self) -> String {
        let keys: Vec<String> = self
            .mapped
            .iter()
            .map(|(k, _)| format!("\"{k}\""))
            .collect();
        format!(
            "hierarchyLevel = 1 AND statusCategory != Done AND project in ({}) ORDER BY updated DESC",
            keys.join(", ")
        )
    }

    fn send(&self, refresh: bool) -> Result<SearchPage, AppError> {
        let service = &self.conn.service;
        let query = self.query();
        if refresh {
            service.epics.forget(KEPT);
        } else if let Some(kept) = service.epics.get(KEPT, &query, Instant::now()) {
            return Ok(kept);
        }
        service.epics_gate.run(|| {
            if let Some(e) = self.conn.unusable() {
                return Err(e);
            }
            let asked = service.epics.asked();
            let page = service.client.search(&query, LIST_MAX)?;
            let now = Instant::now();
            service.epics.put(KEPT, query.clone(), asked, now, &page);
            Ok(page)
        })
    }

    fn group(&self, answer: Result<SearchPage, AppError>) -> JiraEpicGroup {
        let site = self.conn.site();
        let (epics, truncated, error) = match answer {
            Ok(page) => {
                let summary = |i: &Issue| {
                    let (_, project_id) = self.mapped.iter().find(|(k, _)| *k == i.project_key)?;
                    Some(JiraEpicSummary {
                        ticket: ticket_ref(i, &site),
                        status: status_of(i),
                        project_id: project_id.clone(),
                        conducted_by: None,
                    })
                };
                let epics = page.issues.iter().filter_map(summary).collect();
                (epics, page.truncated(), None)
            }
            Err(e) => (Vec::new(), false, Some(e)),
        };
        JiraEpicGroup {
            connection_id: self.conn.id(),
            site,
            epics,
            truncated,
            error,
        }
    }
}

// ---------- jira_epic ----------

/// FR-2, before the key enters a JQL string or a URL.
fn check_key(key: &str) -> Result<(), AppError> {
    let short = key
        .rsplit_once('-')
        .is_some_and(|(_, number)| number.len() <= NUMBER_MAX_DIGITS);
    if short && is_issue_key(key) {
        Ok(())
    } else {
        Err(invalid("key", "Not a Jira issue key."))
    }
}

/// An epic to read, and the account that reads it.
pub struct Located {
    pub key: String,
    pub site: String,
    pub route: Route,
}

/// FR-1b: the account of the epic `key`. Without a `site`, every mapping must be on one; nothing
/// else is guessed, and nothing is asked of Jira.
pub fn locate(routes: &Routes, site: Option<&str>, key: &str) -> Result<Located, AppError> {
    check_key(key)?;
    if !routes.settings().enabled {
        return Err(not_enabled());
    }
    let site = match site {
        Some(site) => site.to_string(),
        None => only_site(routes)?,
    };
    let route = routes
        .of_ticket(Some(&site), key)
        .ok_or_else(|| not_mapped(Some(&site), project_of(key)))?;
    Ok(Located {
        key: key.to_string(),
        site,
        route,
    })
}

/// The site of every mapping.
fn only_site(routes: &Routes) -> Result<String, AppError> {
    let mappings = &routes.settings().mappings;
    let mut sites: Vec<&str> = routes
        .connections()
        .iter()
        .filter(|c| {
            mappings
                .iter()
                .any(|m| m.connection_id.as_ref() == Some(&c.id))
        })
        .map(|c| c.site.as_str())
        .collect();
    sites.sort_unstable();
    sites.dedup();
    match sites.as_slice() {
        [] => Err(no_mapping()),
        [site] => Ok((*site).to_string()),
        _ => Err(invalid(
            "site",
            "Jira projects of several sites are mapped: say which one this epic is on.",
        )),
    }
}

/// Reads the epic, then its tickets, with `at`'s account. `roots`: the detected cohorte roots the
/// projects are mapped into — none while the bridge is off (jira-cohorte-bridge FR-1).
pub fn read(
    routes: &Routes,
    at: &Located,
    roots: &[CohorteRoot],
) -> Result<JiraEpicDetail, AppError> {
    let client = &at.route.client;
    let epic = client.issue(&at.key)?;
    // Moved to another project: its tickets are found under the key it has now.
    check_key(&epic.key).map_err(|_| super::json::invalid("key"))?;
    if !is_epic_level(&epic) {
        return Err(invalid("key", &format!("{} is not an epic.", at.key)));
    }
    let query = format!("parent = \"{}\" ORDER BY rank", epic.key);
    let page = client.search(&query, LIST_MAX)?;
    let goal = super::adf::to_text(&epic.description);
    Ok(JiraEpicDetail {
        ticket: ticket_ref(&epic, &at.site),
        connection_id: at.route.connection.id.clone(),
        status: status_of(&epic),
        priority: epic.priority.clone(),
        reporter: epic.reporter.clone(),
        goal: cut_bytes(goal.trim(), GOAL_MAX_BYTES),
        children: page
            .issues
            .iter()
            .map(|i| child(routes, roots, &at.site, i))
            .collect(),
        truncated: page.truncated(),
        conducted_by: None,
    })
}

/// Jira's hierarchy level 1, the one FR-1's list asks for. A story (0) would answer its sub-tasks
/// to `parent = …`; the type's name is never tested, since it depends on the site's language.
fn is_epic_level(issue: &Issue) -> bool {
    let level = issue.fields.get("issuetype").map(|t| &t["hierarchyLevel"]);
    level.and_then(Value::as_i64) == Some(1)
}

fn child(routes: &Routes, roots: &[CohorteRoot], site: &str, issue: &Issue) -> EpicChild {
    let project = issue.project_key.as_str();
    // Any account of the epic's site, since the ticket is read and written with its own.
    let mapping =
        resolve(routes.settings(), routes.connections(), Some(site), project).map(|(m, _)| m);
    let root = mapping.and_then(|_| root_of(roots, site, &issue.key));
    let ambiguous = root.is_some_and(|r| r.ambiguous(project).is_some());
    let linked = root.filter(|r| r.links(site, project));
    let in_cohorte = linked.and_then(|r| filed(&issue.key, r));
    let delivered = in_cohorte
        .as_ref()
        .is_some_and(|f| matches!(f.stage.as_str(), "acceptance" | "done"));

    // FR-4: the first that applies.
    let excluded = if issue.status.category == StatusCategory::Done || delivered {
        Some(EpicExclusion::Done)
    } else if mapping.is_none() {
        Some(EpicExclusion::ProjectNotMapped)
    } else if ambiguous {
        Some(EpicExclusion::Ambiguous)
    } else {
        match linked {
            None => Some(EpicExclusion::NoCohorte),
            Some(r) if !r.view.snapshotted => Some(EpicExclusion::CohorteReading),
            Some(_) if norm_key(&issue.key).len() > KEY_PREFIX_MAX => {
                Some(EpicExclusion::KeyTooLong)
            }
            Some(_) => None,
        }
    };
    EpicChild {
        ticket: ticket_ref(issue, site),
        status: status_of(issue),
        project_id: mapping.map(|m| m.project_id.clone()),
        root: root
            .filter(|_| ambiguous || linked.is_some())
            .map(|r| r.view.root.clone()),
        blocked_by: blocked_by(issue),
        excluded,
        filed: in_cohorte.filter(|_| !delivered),
    }
}

/// The cohorte ticket that carries `key`, delivered or not. One cohorte only holds as `rejected`
/// is none: a new one will be filed.
fn filed(key: &str, root: &CohorteRoot) -> Option<Filed> {
    let link = link_in(key, &root.view)?;
    (link.found.status != "rejected").then(|| Filed {
        cohorte_id: link.found.id,
        stage: link.phase.unwrap_or(link.found.status),
    })
}

/// FR-3: the tickets that block this one, in Jira's order — the inward side of the link type named
/// `Blocks`. A link that cannot be read is no link.
fn blocked_by(issue: &Issue) -> Vec<String> {
    let links = issue.fields.get("issuelinks").and_then(Value::as_array);
    let mut keys: Vec<String> = Vec::new();
    for link in links.into_iter().flatten() {
        let name = link["type"]["name"].as_str().unwrap_or_default();
        let Some(key) = link["inwardIssue"]["key"].as_str() else {
            continue;
        };
        let new = !keys.iter().any(|k| k == key);
        if name.eq_ignore_ascii_case("blocks") && is_issue_key(key) && new {
            keys.push(key.to_string());
        }
    }
    keys
}

#[cfg(test)]
#[path = "epic_reads_tests.rs"]
mod tests;
