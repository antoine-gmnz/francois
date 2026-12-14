//! FR-2: the `JiraClient` trait. Synchronous (no `tokio`, decision 2026-08-24) and object-safe.
//! Every core path talks to it; tests use the in-memory [`fake::FakeClient`]. The types here are
//! transport-neutral: `RestClient` (FR-3, `rest.rs`) is the only place that knows how they are fetched.

use super::{JiraProjectRef, StatusCategory, UserRef, LIST_MAX};
use crate::ipc::AppError;
use serde_json::{Map, Value};

/// One issue as the core needs it. `description` and custom `fields` stay raw JSON (ADF or
/// text): criteria extraction (FR-13) and the brief (FR-14) read them.
#[derive(Clone, Debug, PartialEq)]
pub struct Issue {
    pub id: String,
    pub key: String,
    /// `https://<site>/browse/<KEY>`; empty when the payload carried no `self` link.
    pub url: String,
    pub summary: String,
    pub type_name: String,
    pub status: Status,
    pub priority: Option<String>,
    pub project_key: String,
    pub reporter: Option<UserRef>,
    pub created_at: Option<i64>,
    pub description: Value,
    pub sprint: Option<String>,
    pub points: Option<f64>,
    pub fields: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    pub name: String,
    pub category: StatusCategory,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Comment {
    pub id: String,
    pub author: String,
    /// The author's Jira account id (jira-cohorte-bridge FR-20: the reporter's comment is the
    /// one a CP4 proposal carries). `None` when the payload had none.
    pub author_id: Option<String>,
    pub created_at: i64,
    /// ADF document or plain text.
    pub body: Value,
}

/// A transition offered from the issue's current status (FR-33 matches on `to.name`).
#[derive(Clone, Debug, PartialEq)]
pub struct Transition {
    pub id: String,
    pub name: String,
    pub to: Status,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SearchPage {
    pub issues: Vec<Issue>,
    /// Jira's total when the transport reports one.
    pub total: Option<u32>,
    /// `Some(false)` when Jira says more pages exist.
    pub is_last: Option<bool>,
}

impl SearchPage {
    /// More rows exist than a page of [`LIST_MAX`] holds. Without a total or an `isLast`, a full
    /// page is the only hint.
    pub fn truncated(&self) -> bool {
        let got = self.issues.len();
        match (self.is_last, self.total) {
            (Some(false), _) => true,
            (_, Some(total)) => total as usize > got,
            (Some(true), None) => false,
            (None, None) => got >= LIST_MAX as usize,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Whoami {
    pub site: Option<String>,
    pub user: Option<UserRef>,
}

/// One changed field of one changelog history (jira-cohorte-bridge FR-20: who moved the status).
#[derive(Clone, Debug, PartialEq)]
pub struct ChangelogEntry {
    pub at: i64,
    pub field: String,
    pub from: Option<String>,
    pub to: Option<String>,
    /// The history's author; `None` for an automation without a user.
    pub author: Option<UserRef>,
}

/// FR-2, exactly these methods. Write methods are called from `writes.rs` only (FR-30, JI-8).
pub trait JiraClient: Send + Sync {
    /// The signed-in user and site. `JIRA_NOT_CONNECTED` classifies FR-4's `signed-out`.
    fn whoami(&self) -> Result<Whoami, AppError>;
    fn projects(&self) -> Result<Vec<JiraProjectRef>, AppError>;
    fn search(&self, jql: &str, max: u32) -> Result<SearchPage, AppError>;
    fn issue(&self, id_or_key: &str) -> Result<Issue, AppError>;
    /// The newest `max` comments, returned oldest first.
    fn comments(&self, id: &str, max: u32) -> Result<Vec<Comment>, AppError>;
    fn transitions(&self, id: &str) -> Result<Vec<Transition>, AppError>;
    /// Runs the workflow transition `transition_id` (one of `transitions(id)`'s ids; FR-33
    /// resolves the saved status name to it in `writes.rs`).
    fn transition(&self, id: &str, transition_id: &str) -> Result<(), AppError>;
    fn add_comment(&self, id: &str, body: &str) -> Result<(), AppError>;
    fn add_worklog(&self, id: &str, seconds: u64, started: i64) -> Result<(), AppError>;
    /// Status (and other field) changes since `since` (epoch ms), oldest first.
    fn changelog(&self, id: &str, since: i64) -> Result<Vec<ChangelogEntry>, AppError>;
}

#[cfg(test)]
pub mod fake {
    //! The in-memory client every core test runs against. It records each call so a test can
    //! assert what was (or was not) asked of Jira.

    use super::*;
    use crate::ipc::ErrorCode;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeClient {
        pub whoami: Option<Result<Whoami, AppError>>,
        pub search: Option<Result<SearchPage, AppError>>,
        pub issues: HashMap<String, Issue>,
        pub issue_error: Option<AppError>,
        /// The same, for one issue alone (by the name it is asked under).
        pub issue_errors: HashMap<String, AppError>,
        pub comments: HashMap<String, Vec<Comment>>,
        /// Changelog per issue id or key (entries filtered by `since` like the REST client).
        pub changelog: HashMap<String, Vec<ChangelogEntry>>,
        pub changelog_error: Option<AppError>,
        /// `None` = the transport cannot list transitions.
        pub transitions: Option<HashMap<String, Vec<Transition>>>,
        /// Injected write failures (JI-8): each makes that write method return the error.
        pub transition_error: Option<AppError>,
        pub comment_error: Option<AppError>,
        pub worklog_error: Option<AppError>,
        /// Every comment body exactly as `add_comment` received it.
        pub comment_bodies: Mutex<Vec<String>>,
        pub calls: Mutex<Vec<String>>,
    }

    impl FakeClient {
        pub fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
        fn record(&self, call: String) {
            self.calls.lock().unwrap().push(call);
        }
    }

    fn unsupported() -> AppError {
        AppError::new(ErrorCode::RuntimeUnsupported, "fake: unsupported")
    }

    impl JiraClient for FakeClient {
        fn whoami(&self) -> Result<Whoami, AppError> {
            self.record("whoami".into());
            self.whoami.clone().unwrap_or_else(|| Ok(Whoami::default()))
        }
        fn projects(&self) -> Result<Vec<JiraProjectRef>, AppError> {
            self.record("projects".into());
            Ok(Vec::new())
        }
        fn search(&self, jql: &str, max: u32) -> Result<SearchPage, AppError> {
            self.record(format!("search {max} {jql}"));
            self.search.clone().unwrap_or_else(|| {
                Ok(SearchPage {
                    issues: Vec::new(),
                    total: Some(0),
                    is_last: Some(true),
                })
            })
        }
        fn issue(&self, id_or_key: &str) -> Result<Issue, AppError> {
            self.record(format!("issue {id_or_key}"));
            if let Some(e) = self
                .issue_error
                .as_ref()
                .or(self.issue_errors.get(id_or_key))
            {
                return Err(e.clone());
            }
            self.issues
                .get(id_or_key)
                .cloned()
                .ok_or_else(|| AppError::new(ErrorCode::JiraTicketNotFound, "fake: no such issue"))
        }
        fn comments(&self, id: &str, max: u32) -> Result<Vec<Comment>, AppError> {
            self.record(format!("comments {id} {max}"));
            let mut all = self.comments.get(id).cloned().unwrap_or_default();
            all.sort_by_key(|c| c.created_at);
            let skip = all.len().saturating_sub(max as usize);
            Ok(all.split_off(skip))
        }
        fn transitions(&self, id: &str) -> Result<Vec<Transition>, AppError> {
            self.record(format!("transitions {id}"));
            match &self.transitions {
                Some(map) => Ok(map.get(id).cloned().unwrap_or_default()),
                None => Err(unsupported()),
            }
        }
        fn transition(&self, id: &str, transition_id: &str) -> Result<(), AppError> {
            self.record(format!("transition {id} {transition_id}"));
            self.transition_error.clone().map_or(Ok(()), Err)
        }
        fn add_comment(&self, id: &str, body: &str) -> Result<(), AppError> {
            self.record(format!("add_comment {id}"));
            self.comment_bodies.lock().unwrap().push(body.to_string());
            self.comment_error.clone().map_or(Ok(()), Err)
        }
        fn add_worklog(&self, id: &str, seconds: u64, _started: i64) -> Result<(), AppError> {
            self.record(format!("add_worklog {id} {seconds}"));
            self.worklog_error.clone().map_or(Ok(()), Err)
        }
        fn changelog(&self, id: &str, since: i64) -> Result<Vec<ChangelogEntry>, AppError> {
            self.record(format!("changelog {id}"));
            if let Some(e) = &self.changelog_error {
                return Err(e.clone());
            }
            let mut all: Vec<ChangelogEntry> = self
                .changelog
                .get(id)
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|e| e.at >= since)
                .collect();
            all.sort_by_key(|e| e.at);
            Ok(all)
        }
    }

    /// Lets a test keep a handle on the fake it gave away as an `Arc<dyn JiraClient>`.
    impl JiraClient for std::sync::Arc<FakeClient> {
        fn whoami(&self) -> Result<Whoami, AppError> {
            (**self).whoami()
        }
        fn projects(&self) -> Result<Vec<JiraProjectRef>, AppError> {
            (**self).projects()
        }
        fn search(&self, jql: &str, max: u32) -> Result<SearchPage, AppError> {
            (**self).search(jql, max)
        }
        fn issue(&self, id_or_key: &str) -> Result<Issue, AppError> {
            (**self).issue(id_or_key)
        }
        fn comments(&self, id: &str, max: u32) -> Result<Vec<Comment>, AppError> {
            (**self).comments(id, max)
        }
        fn transitions(&self, id: &str) -> Result<Vec<Transition>, AppError> {
            (**self).transitions(id)
        }
        fn transition(&self, id: &str, transition_id: &str) -> Result<(), AppError> {
            (**self).transition(id, transition_id)
        }
        fn add_comment(&self, id: &str, body: &str) -> Result<(), AppError> {
            (**self).add_comment(id, body)
        }
        fn add_worklog(&self, id: &str, seconds: u64, started: i64) -> Result<(), AppError> {
            (**self).add_worklog(id, seconds, started)
        }
        fn changelog(&self, id: &str, since: i64) -> Result<Vec<ChangelogEntry>, AppError> {
            (**self).changelog(id, since)
        }
    }

    #[test]
    fn the_trait_is_object_safe() {
        let fake = FakeClient::default();
        let client: &dyn JiraClient = &fake;
        assert!(client.whoami().is_ok());
        assert_eq!(fake.calls(), vec!["whoami".to_string()]);
    }

    #[test]
    fn fake_comments_are_the_newest_n_oldest_first() {
        let mut fake = FakeClient::default();
        fake.comments.insert(
            "1".into(),
            (0..15)
                .rev()
                .map(|i| Comment {
                    id: i.to_string(),
                    author: "a".into(),
                    author_id: None,
                    created_at: i,
                    body: Value::Null,
                })
                .collect(),
        );
        let got = fake.comments("1", 10).unwrap();
        assert_eq!(got.len(), 10);
        assert_eq!(got[0].created_at, 5);
        assert_eq!(got[9].created_at, 14);
    }
}
