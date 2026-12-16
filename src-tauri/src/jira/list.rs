//! `jira_list` (jira-multi-account FR-29 – FR-34): one query per mapped Jira project, each with
//! its own JQL and the client of its own connection, answered in **groups** — so one account that
//! fails never hides the tickets of another.
//!
//! [`plan`] decides what is asked (nothing but the mappings in scope, in the order of the
//! settings) and [`run`] asks it. Only `plan` refuses the whole call; everything that goes wrong
//! with one query is the `error` of its group.
//!
//! A project nobody mapped never comes out: each query is wrapped in its own `project = "KEY"`
//! (`jql.rs`) **and** every row of another project is dropped here. Nothing is written to disk:
//! the answers are held in memory for [`LIST_TTL`], per mapping, and a dry run's never are.

use super::client::SearchPage;
use super::connection::Connection;
use super::connections::not_found;
use super::list_gate::AT_ONCE;
use super::tickets::{not_enabled, summary_of};
use super::{
    is_project_key, jql, JiraProjectMapping, JiraSettings, JiraTicketGroup, JiraTicketSummary,
    LIST_MAX,
};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

pub const LIST_TTL: Duration = Duration::from_secs(30);

/// contract `JiraListInput`.
#[derive(Clone, Debug, Default)]
pub struct ListInput {
    /// One Francois project's mappings. Ignored with `jql`.
    pub project_id: Option<String>,
    /// One connection's; with `jira_project_key`, that one mapping.
    pub connection_id: Option<String>,
    pub jira_project_key: Option<String>,
    pub refresh: bool,
    /// A dry run (FR-34): this query instead of the saved one, counts only, never cached.
    pub jql: Option<String>,
    pub count_only: bool,
}

/// One query to send.
pub struct Ask {
    conn: Arc<Connection>,
    key: String,
    /// Absent only for the dry run of a project not mapped yet.
    project_id: Option<String>,
    /// Wrapped; an error is a JQL that cannot be.
    query: Result<String, AppError>,
}

fn invalid(field: &str, message: &str) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": field }))
}

/// No mapping is in the scope that was asked.
pub(super) fn no_mapping() -> AppError {
    AppError::new(
        ErrorCode::JiraNoMapping,
        "Map a Jira project to a Francois project in Settings › Jira first.",
    )
}

/// The mappings Jira can be asked about, each with its connection, in the order of the settings.
/// An unattached one is left out: nobody can say whose it is.
pub(super) fn attached<'a>(
    settings: &'a JiraSettings,
    connections: &'a [Arc<Connection>],
) -> Vec<(&'a JiraProjectMapping, &'a Arc<Connection>)> {
    let mut out: Vec<(&JiraProjectMapping, &Arc<Connection>)> = Vec::new();
    let mut seen: Vec<(String, &str)> = Vec::new();
    for m in &settings.mappings {
        let key = m.jira_project_key.as_str();
        let of = |c: &&Arc<Connection>| Some(c.id()) == m.connection_id;
        let Some(conn) = connections.iter().find(of) else {
            continue;
        };
        // Only in a file edited by hand: a key that would reach the JQL, or a Jira project mapped
        // twice, of which `resolve` takes the first too.
        let project = (conn.site(), key);
        if is_project_key(key) && !seen.contains(&project) {
            seen.push(project);
            out.push((m, conn));
        }
    }
    out
}

/// FR-30 / FR-34: what `input` asks, in the order of the settings.
pub fn plan(
    settings: &JiraSettings,
    connections: &[Arc<Connection>],
    input: &ListInput,
) -> Result<Vec<Ask>, AppError> {
    if !settings.enabled {
        return Err(not_enabled());
    }
    let find = |id: &str| connections.iter().find(|c| c.id() == id);
    let of = match &input.connection_id {
        Some(id) => Some(find(id).ok_or_else(|| not_found(id))?),
        None if input.jira_project_key.is_some() => {
            return Err(invalid(
                "connectionId",
                "A Jira project is read with one account: say which.",
            ))
        }
        None => None,
    };

    let mut asks: Vec<Ask> = Vec::new();
    for (m, conn) in attached(settings, connections) {
        let key = m.jira_project_key.as_str();
        if in_scope(m, input) {
            let query = input.jql.as_deref().unwrap_or(settings.query_of(m));
            asks.push(Ask {
                conn: conn.clone(),
                key: key.to_string(),
                project_id: Some(m.project_id.clone()),
                query: jql::wrap(query, key),
            });
        }
    }
    // The dry run of one project whose row in Settings is not saved yet.
    if let (true, Some(query), Some(key), Some(conn)) =
        (asks.is_empty(), &input.jql, &input.jira_project_key, of)
    {
        if !is_project_key(key) {
            return Err(invalid("jiraProjectKey", "Not a Jira project key."));
        }
        asks.push(Ask {
            conn: conn.clone(),
            key: key.clone(),
            project_id: None,
            query: jql::wrap(query, key),
        });
    }
    if asks.is_empty() {
        return Err(no_mapping());
    }
    Ok(asks)
}

fn in_scope(m: &JiraProjectMapping, input: &ListInput) -> bool {
    let is = |wanted: &Option<String>, value: &str| wanted.as_deref().is_none_or(|w| w == value);
    let asked = if input.jql.is_none() {
        is(&input.project_id, &m.project_id)
    } else {
        // A dry run: of one project, whatever its saved query; else of the default query, which
        // the mappings with their own do not use.
        input.jira_project_key.is_some() || m.jql.is_none()
    };
    asked
        && is(
            &input.connection_id,
            m.connection_id.as_deref().unwrap_or_default(),
        )
        && is(&input.jira_project_key, &m.jira_project_key)
}

/// Asks, and answers in the order of `asks` whatever ended first. Each connection has its own
/// threads (FR-32) and each query its own timeout (`rest::TIMEOUT`), so a slow site holds back no
/// other query — only the end of this call, which the caller can make per connection.
pub fn run(asks: &[Ask], input: &ListInput) -> Vec<JiraTicketGroup> {
    let dry = input.jql.is_some();
    if input.refresh && !dry {
        for a in asks {
            a.conn.service.cache.forget(&a.key);
        }
    }
    let answers: Vec<OnceLock<Result<Listed, AppError>>> =
        asks.iter().map(|_| OnceLock::new()).collect();

    // Per connection, what its cache does not have: the index of each ask, and its turn.
    let mut lanes: Vec<(String, Vec<(usize, u64)>)> = Vec::new();
    for (i, ask) in asks.iter().enumerate() {
        if let Some(hit) = ask.cached().filter(|_| !dry) {
            let _ = answers[i].set(Ok(hit));
            continue;
        }
        let place = (i, ask.conn.service.lists.queue(&ask.key));
        let id = ask.conn.id();
        match lanes.iter_mut().find(|(lane, _)| *lane == id) {
            Some((_, places)) => places.push(place),
            None => lanes.push((id, vec![place])),
        }
    }
    let next: Vec<AtomicUsize> = lanes.iter().map(|_| AtomicUsize::new(0)).collect();
    std::thread::scope(|scope| {
        for ((_, places), next) in lanes.iter().zip(&next) {
            for _ in 0..places.len().min(AT_ONCE) {
                scope.spawn(|| {
                    while let Some((i, turn)) = places.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let _ = answers[*i].set(asks[*i].send(*turn, dry));
                    }
                });
            }
        }
    });

    let count_only = dry || input.count_only;
    let unsent = || AppError::new(ErrorCode::Internal, "This query was not sent.");
    asks.iter()
        .zip(answers)
        .map(|(ask, answer)| {
            let answer = answer.into_inner().unwrap_or_else(|| Err(unsent()));
            ask.group(answer, count_only)
        })
        .collect()
}

/// What one query found.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Listed {
    tickets: Vec<JiraTicketSummary>,
    total: u32,
    truncated: bool,
}

impl Ask {
    /// What a kept answer must match: the query, and the Francois project its rows carry.
    fn cache_query(&self) -> Option<String> {
        let query = self.query.as_ref().ok()?;
        Some(format!("{}\n{query}", self.project_id.as_deref()?))
    }

    fn cached(&self) -> Option<Listed> {
        let cache = &self.conn.service.cache;
        cache.get(&self.key, &self.cache_query()?, Instant::now())
    }

    fn send(&self, turn: u64, dry: bool) -> Result<Listed, AppError> {
        let query = match &self.query {
            Ok(q) => q,
            Err(e) => return Err(self.conn.named(e.clone())),
        };
        let service = &self.conn.service;
        let place = service.lists.enter(&self.key, turn)?;
        if let Some(e) = self.conn.unusable() {
            return Err(e);
        }
        let asked = service.cache.asked();
        let page = service
            .client
            .search(query, LIST_MAX)
            .inspect_err(|e| place.failed(e))?;
        let listed = self.read(&page);
        if let Some(q) = self.cache_query().filter(|_| !dry) {
            let now = Instant::now();
            service.cache.put(&self.key, q, asked, now, &listed);
        }
        Ok(listed)
    }

    /// Jira's rows in Jira's order, without any of another project.
    fn read(&self, page: &SearchPage) -> Listed {
        let (site, id) = (self.conn.site(), self.conn.id());
        let project_id = self.project_id.as_deref().unwrap_or_default();
        let fetched = page.issues.len();
        let tickets: Vec<JiraTicketSummary> = page
            .issues
            .iter()
            .filter(|i| i.project_key == self.key)
            .map(|i| summary_of(i, &site, &id, project_id))
            .take(LIST_MAX as usize)
            .collect();
        let dropped = fetched - tickets.len();
        let total = match page.total {
            Some(t) => (t as usize).saturating_sub(dropped).max(tickets.len()) as u32,
            None => tickets.len() as u32,
        };
        Listed {
            tickets,
            total,
            truncated: page.truncated(),
        }
    }

    fn group(&self, answer: Result<Listed, AppError>, count_only: bool) -> JiraTicketGroup {
        let (listed, error) = match answer {
            Ok(l) => (l, None),
            Err(e) => (Listed::default(), Some(e)),
        };
        JiraTicketGroup {
            connection_id: self.conn.id(),
            site: self.conn.site(),
            jira_project_key: self.key.clone(),
            project_id: self.project_id.clone(),
            tickets: if count_only {
                Vec::new()
            } else {
                listed.tickets
            },
            total: listed.total,
            truncated: listed.truncated,
            error,
        }
    }
}

#[cfg(test)]
#[path = "list_tests.rs"]
mod tests;
