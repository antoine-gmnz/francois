//! Fixtures the connection tests share: a directory of their own (never the user's files) and an
//! HTTP layer that answers by host and token — no test reaches a live site.

use super::credentials::{Credentials, SavedConnection};
use super::rest::{basic_auth, Http, HttpRequest, HttpResponse, TransportFailure};
use super::{project_of, JiraConnectInput, JiraProjectMapping};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// A fresh directory, removed on drop.
pub struct Tmp(PathBuf);

impl Tmp {
    pub fn new() -> Tmp {
        let p = std::env::temp_dir().join(format!("jira-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn creds(site: &str, email: &str, token: &str) -> Credentials {
    Credentials {
        site: site.into(),
        email: email.into(),
        token: token.into(),
    }
}

pub fn input(site: &str, email: &str, token: &str) -> JiraConnectInput {
    JiraConnectInput {
        connection_id: None,
        label: None,
        site: site.into(),
        email: email.into(),
        token: token.into(),
    }
}

/// A few Jira sites: each accepts the accounts it was given and answers `401` to any other.
#[derive(Default)]
pub struct Sites {
    /// `Authorization` header → the host that accepts it.
    accepted: Mutex<HashMap<String, String>>,
    down: Mutex<Vec<String>>,
    /// Every request: host, `Authorization`.
    pub seen: Mutex<Vec<(String, String)>>,
    /// Every search: host, JQL.
    pub searches: Mutex<Vec<(String, String)>>,
    /// (host, Jira project key) → what its search answers: these issues, or this status.
    projects: Mutex<HashMap<(String, String), Result<Vec<String>, u16>>>,
    /// Runs inside every search, before it answers: host, JQL.
    pub during: Mutex<Option<Arc<During>>>,
}

type During = dyn Fn(&str, &str) + Send + Sync;

impl Sites {
    pub fn accept(&self, c: &Credentials) {
        self.accepted
            .lock()
            .unwrap()
            .insert(basic_auth(c), c.site.clone());
    }
    pub fn revoke(&self, c: &Credentials) {
        self.accepted.lock().unwrap().remove(&basic_auth(c));
    }
    pub fn take_down(&self, site: &str) {
        self.down.lock().unwrap().push(site.into());
    }
    /// The search of `project` on `site` finds these, in this order — as they are, so a test can
    /// slip in an issue of another project.
    pub fn issues(&self, site: &str, project: &str, keys: &[&str]) {
        let keys = keys.iter().map(|k| k.to_string()).collect();
        let at = (site.to_string(), project.to_string());
        self.projects.lock().unwrap().insert(at, Ok(keys));
    }
    pub fn refuse(&self, site: &str, project: &str, status: u16) {
        let at = (site.to_string(), project.to_string());
        self.projects.lock().unwrap().insert(at, Err(status));
    }
    fn search(&self, host: &str, jql: &str) -> Result<String, u16> {
        self.searches
            .lock()
            .unwrap()
            .push((host.into(), jql.into()));
        let during = self.during.lock().unwrap().clone();
        if let Some(f) = during {
            f(host, jql);
        }
        let projects = self.projects.lock().unwrap();
        let of = |((h, key), _): &(&(String, String), &Result<Vec<String>, u16>)| {
            h == host && jql.contains(&format!("project = \"{key}\""))
        };
        let keys = match projects.iter().find(of) {
            Some((_, answer)) => answer.clone()?,
            None => Vec::new(),
        };
        let issues: Vec<Value> = keys
            .iter()
            .map(|key| {
                json!({ "id": key.rsplit('-').next(), "key": key, "fields": {
                    "summary": format!("{key} on {host}"),
                    "issuetype": { "name": "Task" },
                    "status": { "name": "To Do", "statusCategory": { "key": "new" } },
                    "project": { "key": project_of(key) },
                } })
            })
            .collect();
        Ok(json!({ "issues": issues, "isLast": true }).to_string())
    }
    pub fn requests(&self) -> usize {
        self.seen.lock().unwrap().len()
    }
}

impl Http for Sites {
    fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
        let rest = req.url.strip_prefix("https://").expect("https only");
        let (host, path) = rest.split_once('/').unwrap();
        self.seen
            .lock()
            .unwrap()
            .push((host.to_string(), req.authorization.clone()));
        if self.down.lock().unwrap().iter().any(|d| d == host) {
            return Err(TransportFailure);
        }
        let ok = self
            .accepted
            .lock()
            .unwrap()
            .get(&req.authorization)
            .is_some_and(|h| h == host);
        let body = match path {
            _ if !ok => Err(401),
            "rest/api/3/myself" => Ok(r#"{"accountId":"a1","displayName":"Antoine G."}"#.into()),
            "rest/api/3/search/jql" => {
                let jql = req.body.as_ref().and_then(|b| b["jql"].as_str());
                self.search(host, jql.unwrap_or_default())
            }
            _ if path.starts_with("rest/api/3/project/search") => {
                Ok(r#"{"values":[],"isLast":true}"#.into())
            }
            _ => Ok("{}".into()),
        };
        Ok(HttpResponse {
            status: body.as_ref().map_or_else(|s| *s, |_| 200),
            body: body.unwrap_or_default().into(),
            ..Default::default()
        })
    }
}

pub fn saved(id: &str, site: &str) -> SavedConnection {
    SavedConnection {
        id: id.into(),
        label: id.into(),
        site: site.into(),
        email: format!("{id}@example.com"),
        token_saved_at: None,
    }
}

/// `key` mapped to `project` with the connection `id`.
pub fn mapped(id: &str, key: &str, project: &str) -> JiraProjectMapping {
    JiraProjectMapping {
        connection_id: Some(id.into()),
        jira_project_key: key.into(),
        project_id: project.into(),
        ..JiraProjectMapping::default()
    }
}
