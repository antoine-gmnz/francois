//! jira-multi-account FR-9: the client of one saved connection — `RestClient`, with every error
//! named after its account. It decides nothing: each call goes straight to the inner client, so
//! `writes.rs` is still the only caller of a write (JT FR-30).

use super::client::{ChangelogEntry, Comment, Issue, JiraClient, SearchPage, Transition, Whoami};
use super::rest::RestClient;
use super::JiraProjectRef;
use crate::ipc::AppError;

pub(super) struct NamedClient {
    pub inner: RestClient,
    /// `connection::named`, for this connection as it is called now.
    pub name: Box<dyn Fn(AppError) -> AppError + Send + Sync>,
}

impl NamedClient {
    fn named<T>(&self, r: Result<T, AppError>) -> Result<T, AppError> {
        r.map_err(|e| (self.name)(e))
    }
}

impl JiraClient for NamedClient {
    fn whoami(&self) -> Result<Whoami, AppError> {
        self.named(self.inner.whoami())
    }
    fn projects(&self) -> Result<Vec<JiraProjectRef>, AppError> {
        self.named(self.inner.projects())
    }
    fn search(&self, jql: &str, max: u32) -> Result<SearchPage, AppError> {
        self.named(self.inner.search(jql, max))
    }
    fn issue(&self, id_or_key: &str) -> Result<Issue, AppError> {
        self.named(self.inner.issue(id_or_key))
    }
    fn comments(&self, id: &str, max: u32) -> Result<Vec<Comment>, AppError> {
        self.named(self.inner.comments(id, max))
    }
    fn transitions(&self, id: &str) -> Result<Vec<Transition>, AppError> {
        self.named(self.inner.transitions(id))
    }
    fn transition(&self, id: &str, transition_id: &str) -> Result<(), AppError> {
        self.named(self.inner.transition(id, transition_id))
    }
    fn add_comment(&self, id: &str, body: &str) -> Result<(), AppError> {
        self.named(self.inner.add_comment(id, body))
    }
    fn add_worklog(&self, id: &str, seconds: u64, started: i64) -> Result<(), AppError> {
        self.named(self.inner.add_worklog(id, seconds, started))
    }
    fn changelog(&self, id: &str, since: i64) -> Result<Vec<ChangelogEntry>, AppError> {
        self.named(self.inner.changelog(id, since))
    }
}
