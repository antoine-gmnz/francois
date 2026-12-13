//! Fixtures the connection tests share: a directory of their own (never the user's files) and an
//! HTTP layer that answers by host and token — no test reaches a live site.

use super::credentials::{Credentials, SavedConnection};
use super::rest::{basic_auth, Http, HttpRequest, HttpResponse, TransportFailure};
use super::{JiraConnectInput, JiraProjectMapping};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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
}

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
            _ if !ok => "",
            "rest/api/3/myself" => r#"{"accountId":"a1","displayName":"Antoine G."}"#,
            "rest/api/3/search/jql" => r#"{"issues":[],"isLast":true}"#,
            _ if path.starts_with("rest/api/3/project/search") => r#"{"values":[],"isLast":true}"#,
            _ => "{}",
        };
        Ok(HttpResponse {
            status: if ok { 200 } else { 401 },
            body: body.into(),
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
