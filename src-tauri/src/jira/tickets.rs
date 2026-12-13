//! FR-16 / FR-17: the ticket list and one ticket's detail, over any `JiraClient`.
//!
//! * Unmapped projects never come out of `list`: the JQL is wrapped (`jql.rs`) **and** every row
//!   whose project is not mapped is dropped here. Zero mappings is `JIRA_NO_MAPPING` with no call.
//! * FR-5: at most one Jira call per verb kind at a time ([`Gate`]); a request overtaken by a
//!   newer one of the same kind while it waited is dropped, never run.
//! * Nothing is written to disk. The list is held in memory for [`LIST_TTL`] (the ticket's
//!   "short memory cache"), keyed by the exact query and mapping, and only for the settings
//!   query — a Settings dry run (`jql` given) always asks Jira.

use super::brief::{self, BriefParts};
use super::client::{Issue, JiraClient};
use super::identity::covers;
use super::{
    criteria, is_issue_key, jql, project_of, status, ConnectionSettings, DetailTransitions,
    JiraComment, JiraListData, JiraStatus, JiraTicketDetail, JiraTicketSummary, COMMENTS_MAX,
    LIST_MAX,
};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const LIST_TTL: Duration = Duration::from_secs(30);

// ---------- bounds (FR-5) ----------

#[derive(Default)]
pub struct Gate {
    lock: Mutex<()>,
    latest: AtomicU64,
}

pub fn superseded() -> AppError {
    AppError::with_detail(
        ErrorCode::Internal,
        "Superseded by a newer request.",
        json!({ "superseded": true }),
    )
}

impl Gate {
    pub fn run<T>(&self, f: impl FnOnce() -> Result<T, AppError>) -> Result<T, AppError> {
        let me = self.latest.fetch_add(1, Ordering::SeqCst) + 1;
        let _held = self.lock.lock().unwrap_or_else(|p| p.into_inner());
        if self.latest.load(Ordering::SeqCst) != me {
            return Err(superseded());
        }
        f()
    }
}

// ---------- list ----------

/// FR-11b: Jira turned off. `detail.disabled` tells it apart from a real sign-out, so it never
/// triggers a re-probe (which would call Jira).
pub fn not_enabled() -> AppError {
    AppError::with_detail(
        ErrorCode::JiraNotConnected,
        "Jira is turned off in Settings › Jira.",
        json!({ "disabled": true }),
    )
}

fn no_mapping() -> AppError {
    AppError::new(
        ErrorCode::JiraNoMapping,
        "Map a Jira project to a Francois project in Settings › Jira first.",
    )
}

/// `project_id`: the Francois project the ticket's Jira project is mapped to.
fn summary_of(
    issue: &Issue,
    site: &str,
    connection_id: &str,
    project_id: &str,
) -> JiraTicketSummary {
    JiraTicketSummary {
        id: issue.id.clone(),
        site: site.to_string(),
        key: issue.key.clone(),
        url: issue.url.clone(),
        summary: issue.summary.clone(),
        kind: issue.type_name.clone(),
        status: JiraStatus {
            name: issue.status.name.clone(),
            category: issue.status.category,
        },
        priority: issue.priority.clone(),
        sprint: issue.sprint.clone(),
        points: issue.points,
        project_id: project_id.to_string(),
        connection_id: connection_id.to_string(),
    }
}

/// The wrapped query `list` sends for these settings (and optional dry-run JQL).
pub fn query(
    settings: &ConnectionSettings,
    jql_override: Option<&str>,
) -> Result<String, AppError> {
    if !settings.enabled {
        return Err(not_enabled());
    }
    let keys = settings.mapped_keys();
    if keys.is_empty() {
        return Err(no_mapping());
    }
    jql::wrap(jql_override.unwrap_or(&settings.jql), &keys)
}

/// `site` is the one `client` reads: every ticket is stamped with it (jira-multi-account FR-14).
pub fn list(
    client: &dyn JiraClient,
    site: &str,
    settings: &ConnectionSettings,
    jql_override: Option<&str>,
    count_only: bool,
) -> Result<JiraListData, AppError> {
    let wrapped = query(settings, jql_override)?;
    let page = client.search(&wrapped, LIST_MAX)?;
    let fetched = page.issues.len();
    let tickets: Vec<JiraTicketSummary> = page
        .issues
        .iter()
        .filter_map(|i| {
            let m = settings.project_for(&i.project_key)?;
            Some(summary_of(i, site, &settings.connection_id, &m.project_id))
        })
        .take(LIST_MAX as usize)
        .collect();
    let dropped = fetched - tickets.len();
    let total = match page.total {
        Some(t) => (t as usize).saturating_sub(dropped).max(tickets.len()) as u32,
        None => tickets.len() as u32,
    };
    // Without a total or an `isLast`, a full page is the only hint that more rows exist.
    let truncated = page.is_last == Some(false)
        || (total as usize) > tickets.len()
        || (page.total.is_none() && page.is_last.is_none() && fetched >= LIST_MAX as usize);
    Ok(JiraListData {
        tickets: if count_only { Vec::new() } else { tickets },
        total,
        truncated,
    })
}

#[derive(Default)]
pub struct ListCache {
    entry: Mutex<Option<(String, Instant, JiraListData)>>,
    /// Counts clears: an answer asked for before one is not kept after it.
    cleared: AtomicU64,
}

impl ListCache {
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<(String, Instant, JiraListData)>> {
        self.entry.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn key(settings: &ConnectionSettings) -> Result<String, AppError> {
        let q = query(settings, None)?;
        let m = serde_json::to_string(&settings.mappings).unwrap_or_default();
        Ok(format!("{q}\n{m}"))
    }

    fn get(&self, key: &str, now: Instant) -> Option<JiraListData> {
        match &*self.slot() {
            Some((k, at, data)) if k == key && now.duration_since(*at) < LIST_TTL => {
                Some(data.clone())
            }
            _ => None,
        }
    }

    fn generation(&self) -> u64 {
        self.cleared.load(Ordering::SeqCst)
    }

    fn put(&self, key: String, now: Instant, data: &JiraListData, generation: u64) {
        let mut slot = self.slot();
        if self.generation() == generation {
            *slot = Some((key, now, data.clone()));
        }
    }

    /// Refresh pressed (`refresh: true`), settings saved (JI-3), or the connection's token
    /// changed or went (jira-multi-account FR-7): the next list asks Jira.
    pub fn clear(&self) {
        let mut slot = self.slot();
        self.cleared.fetch_add(1, Ordering::SeqCst);
        *slot = None;
    }
}

// ---------- detail ----------

/// `site` is the one `client` reads, `asked` the ticket's: a ticket of another site is *not
/// mapped*, with no request (jira-multi-account FR-15).
pub fn get(
    client: &dyn JiraClient,
    site: &str,
    settings: &ConnectionSettings,
    asked: &str,
    key: &str,
) -> Result<JiraTicketDetail, AppError> {
    if !is_issue_key(key) {
        return Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            "Not a Jira issue key.",
            json!({ "field": "key" }),
        ));
    }
    if !settings.enabled {
        return Err(not_enabled());
    }
    let mapping = settings
        .project_for(project_of(key))
        .filter(|_| covers(site, Some(asked)));
    let requested = mapping.ok_or_else(|| {
        AppError::with_detail(
            ErrorCode::JiraProjectNotMapped,
            "This Jira project is not mapped in Settings › Jira.",
            json!({ "projectKey": project_of(key), "site": asked }),
        )
    })?;
    let issue = client.issue(key)?;
    let moved_to = (issue.key != key).then(|| issue.key.clone());
    // A moved ticket keeps the requested mapping when its new project is unmapped; its writes
    // are refused on that ground (§7 *moved*) by `writes.rs`, which gates on the live issue's
    // project, and the Hand back dialog disables them from `movedTo`.
    let project_id = settings
        .project_for(&issue.project_key)
        .unwrap_or(requested)
        .project_id
        .clone();
    let comments: Vec<JiraComment> = client
        .comments(&issue.id, COMMENTS_MAX)?
        .into_iter()
        .map(|c| JiraComment {
            id: c.id,
            author: c.author,
            created_at: c.created_at,
            body: super::adf::to_text(&c.body),
        })
        .collect();
    // A transitions list that cannot be read previews "unavailable", never a guess.
    let offered = client.transitions(&issue.id).ok();
    let current = issue.status.name.as_str();
    let transitions = DetailTransitions {
        start: status::preview(
            current,
            settings.start_status.as_deref(),
            offered.as_deref(),
        ),
        hand_back: status::preview(
            current,
            settings.hand_back_status.as_deref(),
            offered.as_deref(),
        ),
    };
    let source = settings.criteria_source.clone();
    let criteria = criteria::extract_criteria(&issue, &source);
    let brief_description = criteria::description_without_criteria(&issue, &source);
    let brief = brief::compose(&BriefParts {
        key: &issue.key,
        url: &issue.url,
        summary: &issue.summary,
        description: &brief_description,
        criteria: &criteria,
        comments: &comments,
    });
    Ok(JiraTicketDetail {
        summary: summary_of(&issue, site, &settings.connection_id, &project_id),
        reporter: issue.reporter.clone(),
        created_at: issue
            .created_at
            .ok_or_else(|| super::json::invalid("fields.created"))?,
        description: super::adf::to_text(&issue.description),
        criteria,
        criteria_source: source,
        comments,
        brief,
        transitions,
        moved_to,
    })
}

/// What each connection holds: its client, one gate per verb kind, and its list cache.
pub struct Service {
    pub client: Box<dyn JiraClient>,
    /// The site `client` reads; empty without a connection.
    site: String,
    list_gate: Gate,
    get_gate: Gate,
    /// Settings › Jira's two reads (JI-3, `settings.rs`), one gate per verb kind (FR-5).
    pub(super) projects_gate: Gate,
    pub(super) statuses_gate: Gate,
    pub cache: ListCache,
}

impl Service {
    pub fn new(client: Box<dyn JiraClient>, site: &str) -> Self {
        Service {
            client,
            site: site.to_string(),
            list_gate: Gate::default(),
            get_gate: Gate::default(),
            projects_gate: Gate::default(),
            statuses_gate: Gate::default(),
            cache: ListCache::default(),
        }
    }

    pub fn list(
        &self,
        settings: &ConnectionSettings,
        jql_override: Option<&str>,
        count_only: bool,
    ) -> Result<JiraListData, AppError> {
        let key = match jql_override {
            None => Some(ListCache::key(settings)?),
            Some(_) => None,
        };
        if let Some(k) = &key {
            if let Some(hit) = self.cache.get(k, Instant::now()) {
                return Ok(if count_only {
                    JiraListData {
                        tickets: Vec::new(),
                        ..hit
                    }
                } else {
                    hit
                });
            }
        }
        self.list_gate.run(|| {
            let generation = self.cache.generation();
            let full = list(
                self.client.as_ref(),
                &self.site,
                settings,
                jql_override,
                false,
            )?;
            if let Some(k) = key {
                self.cache.put(k, Instant::now(), &full, generation);
            }
            Ok(if count_only {
                JiraListData {
                    tickets: Vec::new(),
                    ..full
                }
            } else {
                full
            })
        })
    }

    pub fn get(
        &self,
        settings: &ConnectionSettings,
        site: &str,
        key: &str,
    ) -> Result<JiraTicketDetail, AppError> {
        self.get_gate
            .run(|| get(self.client.as_ref(), &self.site, settings, site, key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::fake::FakeClient;
    use crate::jira::client::{Comment, SearchPage, Status, Transition};
    use crate::jira::{
        CriteriaSource, JiraProjectMapping, PreviewReason, StatusCategory, TicketIdentity,
    };
    use serde_json::{json, Map, Value};
    use std::collections::HashMap;
    use std::sync::Arc;

    const SITE: &str = "acme.atlassian.net";

    fn mapping(key: &str, project: &str) -> JiraProjectMapping {
        JiraProjectMapping {
            jira_project_key: key.into(),
            project_id: project.into(),
            ..JiraProjectMapping::default()
        }
    }

    fn settings(maps: &[(&str, &str)]) -> ConnectionSettings {
        ConnectionSettings {
            mappings: maps.iter().map(|(k, p)| mapping(k, p)).collect(),
            ..ConnectionSettings::default()
        }
    }

    fn issue(id: &str, key: &str, description: Value) -> Issue {
        Issue {
            id: id.into(),
            key: key.into(),
            url: format!("https://acme.atlassian.net/browse/{key}"),
            summary: "OAuth state lost when the callback is retried".into(),
            type_name: "Bug".into(),
            status: Status {
                name: "To Do".into(),
                category: StatusCategory::Todo,
            },
            priority: Some("High".into()),
            project_key: project_of(key).into(),
            reporter: None,
            created_at: Some(1),
            description,
            sprint: None,
            points: None,
            fields: Map::new(),
        }
    }

    fn page(issues: Vec<Issue>, total: Option<u32>, is_last: Option<bool>) -> SearchPage {
        SearchPage {
            issues,
            total,
            is_last,
        }
    }

    /// jira-multi-account FR-7: a list asked for before the token went is not served after it.
    #[test]
    fn an_answer_asked_for_before_a_clear_is_not_cached() {
        let data = JiraListData {
            tickets: vec![],
            total: 1,
            truncated: false,
        };
        let (cache, now) = (ListCache::default(), Instant::now());
        let before = cache.generation();
        cache.clear();
        cache.put("k".into(), now, &data, before);
        assert_eq!(cache.get("k", now), None);
        cache.put("k".into(), now, &data, cache.generation());
        assert_eq!(cache.get("k", now), Some(data));
    }

    #[test]
    fn list_wraps_the_jql_and_drops_unmapped_rows() {
        let fake = FakeClient {
            search: Some(Ok(page(
                vec![
                    issue("1", "ORB-412", Value::Null),
                    issue("2", "SECRET-9", Value::Null),
                    issue("3", "A_1-7", Value::Null),
                ],
                Some(3),
                Some(true),
            ))),
            ..FakeClient::default()
        };
        let s = settings(&[("ORB", "orbit"), ("A_1", "a1")]);
        let got = list(&fake, SITE, &s, None, false).unwrap();
        let keys: Vec<&str> = got.tickets.iter().map(|t| t.key.as_str()).collect();
        assert_eq!(keys, vec!["ORB-412", "A_1-7"]);
        assert_eq!(got.tickets[0].project_id, "orbit");
        assert!(got.tickets.iter().all(|t| t.site == SITE));
        assert_eq!(got.total, 2);
        assert!(!got.truncated);
        let calls = fake.calls();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].starts_with("search 50 ("), "{}", calls[0]);
        assert!(calls[0].contains("AND project in (\"ORB\", \"A_1\") ORDER BY updated DESC"));
    }

    #[test]
    fn no_mapping_means_no_call() {
        let fake = FakeClient::default();
        let e = list(&fake, SITE, &settings(&[]), None, false).unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraNoMapping);
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn a_project_scope_lists_only_its_own_jira_projects() {
        let fake = Arc::new(FakeClient {
            search: Some(Ok(page(
                vec![
                    issue("1", "ORB-412", Value::Null),
                    issue("2", "DOC-9", Value::Null),
                    issue("3", "INF-7", Value::Null),
                ],
                None,
                Some(true),
            ))),
            ..FakeClient::default()
        });
        let svc = Service::new(Box::new(fake.clone()), SITE);
        let all = settings(&[("ORB", "orbit"), ("DOC", "docs"), ("INF", "orbit")]);
        let keys = |s: &ConnectionSettings| -> Vec<String> {
            let data = svc.list(s, None, false).unwrap();
            data.tickets.into_iter().map(|t| t.key).collect()
        };
        assert_eq!(
            keys(&all.clone().scoped_to("orbit")),
            vec!["ORB-412", "INF-7"]
        );
        // Within the cache's TTL: another project never gets the previous one's rows.
        assert_eq!(keys(&all.clone().scoped_to("docs")), vec!["DOC-9"]);
        let calls = fake.calls();
        assert_eq!(calls.len(), 2);
        assert!(calls[0].contains("project in (\"ORB\", \"INF\")"));
        assert!(calls[1].contains("project in (\"DOC\")"));
        // A project with no mapping is refused without a call.
        let e = svc.list(&all.scoped_to("other"), None, false).unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraNoMapping);
        assert_eq!(fake.calls().len(), 2);
    }

    #[test]
    fn disabled_means_no_call() {
        let fake = FakeClient::default();
        let mut s = settings(&[("ORB", "orbit")]);
        s.enabled = false;
        assert_eq!(
            list(&fake, SITE, &s, None, false).unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
        assert_eq!(
            get(&fake, SITE, &s, SITE, "ORB-1").unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn more_than_fifty_is_truncated_with_jiras_total() {
        let issues: Vec<Issue> = (1..=50)
            .map(|i| issue(&i.to_string(), &format!("ORB-{i}"), Value::Null))
            .collect();
        let fake = FakeClient {
            search: Some(Ok(page(issues, Some(132), Some(false)))),
            ..FakeClient::default()
        };
        let got = list(&fake, SITE, &settings(&[("ORB", "o")]), None, false).unwrap();
        assert_eq!(
            (got.tickets.len(), got.total, got.truncated),
            (50, 132, true)
        );
        let count = list(&fake, SITE, &settings(&[("ORB", "o")]), None, true).unwrap();
        assert!(count.tickets.is_empty());
        assert_eq!(count.total, 132);
    }

    #[test]
    fn jira_unreachable_or_signed_out_is_a_typed_error() {
        for code in [ErrorCode::JiraUnreachable, ErrorCode::JiraNotConnected] {
            let fake = FakeClient {
                search: Some(Err(AppError::new(code, "x"))),
                ..FakeClient::default()
            };
            assert_eq!(
                list(&fake, SITE, &settings(&[("ORB", "o")]), None, false)
                    .unwrap_err()
                    .code,
                code
            );
        }
    }

    #[test]
    fn an_invalid_dry_run_jql_never_reaches_jira() {
        let fake = FakeClient::default();
        let e = list(
            &fake,
            SITE,
            &settings(&[("ORB", "o")]),
            Some("a) OR (b"),
            true,
        )
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraJqlInvalid);
        assert!(fake.calls().is_empty());
    }

    fn detail_fake(description: Value) -> FakeClient {
        let mut issues = HashMap::new();
        issues.insert(
            "ORB-412".to_string(),
            issue("10042", "ORB-412", description),
        );
        let mut comments = HashMap::new();
        comments.insert(
            "10042".to_string(),
            (0..12)
                .map(|i| Comment {
                    id: i.to_string(),
                    author: format!("C{i}"),
                    author_id: None,
                    created_at: 1_765_324_800_000 + i,
                    body: json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": format!("body {i}") }] }] }),
                })
                .collect(),
        );
        FakeClient {
            issues,
            comments,
            ..FakeClient::default()
        }
    }

    const DESC: &str = "Users lose the state.\n\n## Acceptance criteria\n- [ ] state survives\n- [ ] retry reuses it\n- [ ] errors typed";

    #[test]
    fn get_composes_criteria_comments_and_brief() {
        let fake = detail_fake(json!(DESC));
        let d = get(&fake, SITE, &settings(&[("ORB", "orbit")]), SITE, "ORB-412").unwrap();
        assert_eq!(
            d.criteria,
            vec!["state survives", "retry reuses it", "errors typed"]
        );
        assert_eq!(d.comments.len(), 10);
        assert_eq!(d.comments[0].body, "body 2");
        assert_eq!(d.summary.project_id, "orbit");
        assert!(d
            .brief
            .starts_with("Jira ORB-412 · https://acme.atlassian.net/browse/ORB-412\n\n"));
        assert!(d.brief.contains("Users lose the state."));
        assert!(
            !d.brief.contains("## Acceptance criteria"),
            "section removed from the description"
        );
        assert!(d.brief.contains("Acceptance criteria\n1. state survives"));
        assert!(
            d.description.contains("## Acceptance criteria"),
            "the detail keeps the full text"
        );
        assert_eq!(d.moved_to, None);
        // The fake here cannot list transitions: unavailable, no reason, no guess.
        assert!(!d.transitions.start.available);
        assert_eq!(d.transitions.start.reason, None);
        assert_eq!(
            fake.calls(),
            vec!["issue ORB-412", "comments 10042 10", "transitions 10042"]
        );
    }

    #[test]
    fn get_previews_transitions_by_name_when_the_transport_lists_them() {
        let mut fake = detail_fake(Value::Null);
        let t = |to: &str| Transition {
            id: "1".into(),
            name: to.into(),
            to: Status {
                name: to.into(),
                category: StatusCategory::InProgress,
            },
        };
        let mut map = HashMap::new();
        map.insert("10042".to_string(), vec![t("To Do"), t("In Progress")]);
        fake.transitions = Some(map);
        let mut s = settings(&[("ORB", "orbit")]);
        s.start_status = Some("In Progress".into());
        s.hand_back_status = Some("In Review".into());
        let d = get(&fake, SITE, &s, SITE, "ORB-412").unwrap();
        assert!(d.transitions.start.available);
        assert_eq!(d.transitions.start.from, "To Do");
        assert_eq!(
            d.transitions.hand_back.reason,
            Some(PreviewReason::NotInWorkflow)
        );
    }

    #[test]
    fn an_unmapped_project_is_refused_before_any_call() {
        let fake = detail_fake(Value::Null);
        let e = get(&fake, SITE, &settings(&[("DOC", "docs")]), SITE, "ORB-412").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraProjectNotMapped);
        assert_eq!(
            e.detail.unwrap(),
            json!({ "projectKey": "ORB", "site": SITE })
        );
        assert!(fake.calls().is_empty());
        let e = get(
            &fake,
            SITE,
            &settings(&[("ORB", "o")]),
            SITE,
            "ORB-412 OR 1=1",
        )
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
    }

    /// jira-multi-account FR-14: the site is the connection's, whatever address Jira gives.
    #[test]
    fn a_new_ref_takes_the_connections_site() {
        let mut fake = detail_fake(Value::Null);
        fake.issues.get_mut("ORB-412").unwrap().url = "https://elsewhere.example.com/x".into();
        let svc = Service::new(Box::new(fake), SITE);
        let d = svc
            .get(&settings(&[("ORB", "orbit")]), SITE, "ORB-412")
            .unwrap();
        assert_eq!(d.summary.site, SITE);
    }

    /// jira-multi-account FR-13: the account that reads a ticket is no part of its identity.
    #[test]
    fn two_accounts_of_one_site_see_one_ticket() {
        use crate::jira::connection::Connection;
        use crate::jira::credentials::SavedConnection;
        use crate::jira::testutil::{Sites, Tmp};
        use crate::jira::work::WorkStore;
        let account = |email: &str| {
            let saved = SavedConnection {
                id: email.into(),
                label: email.into(),
                site: SITE.into(),
                email: email.into(),
                token_saved_at: None,
            };
            Connection::new(Arc::new(Sites::default()), saved, None)
        };
        let (dir, store) = (Tmp::new(), WorkStore::default());
        let s = settings(&[("ORB", "orbit")]);
        let mut seen = Vec::new();
        for email in ["me@example.com", "other@example.com"] {
            let svc = Service::new(Box::new(detail_fake(json!(DESC))), &account(email).site());
            let d = svc.get(&s, SITE, "ORB-412").unwrap();
            let ticket = TicketIdentity::new(Some(&d.summary.site), &d.summary.id);
            let of = email.to_string();
            store
                .ensure(dir.path(), &ticket, &d.summary.key, &[of])
                .unwrap();
            store.align(dir.path(), &ticket, &d.criteria);
            seen.push(ticket);
        }
        assert_eq!(seen[0], seen[1]);
        store.set_criterion(dir.path(), &seen[0], 1, true).unwrap();
        assert!(store.get(dir.path(), &seen[1]).unwrap().criteria[1].checked);
        assert_eq!(crate::jira::work::load_work(dir.path()).len(), 1);
    }

    #[test]
    fn a_ticket_of_another_site_is_not_mapped_and_makes_no_request() {
        let fake = detail_fake(Value::Null);
        let s = settings(&[("ORB", "orbit")]);
        for (connected, asked) in [(SITE, "client-b.atlassian.net"), (SITE, ""), ("", "")] {
            let e = get(&fake, connected, &s, asked, "ORB-412").unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraProjectNotMapped);
            assert_eq!(
                e.detail.unwrap(),
                json!({ "projectKey": "ORB", "site": asked })
            );
        }
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn jira_unreachable_or_signed_out_on_detail_is_a_typed_error() {
        for code in [ErrorCode::JiraUnreachable, ErrorCode::JiraNotConnected] {
            let fake = FakeClient {
                issue_error: Some(AppError::new(code, "x")),
                ..FakeClient::default()
            };
            let e = get(&fake, SITE, &settings(&[("ORB", "o")]), SITE, "ORB-412").unwrap_err();
            assert_eq!(e.code, code);
            assert_eq!(fake.calls(), vec!["issue ORB-412"], "nothing else is tried");
        }
    }

    #[test]
    fn a_deleted_ticket_is_not_found() {
        let fake = FakeClient::default();
        let e = get(&fake, SITE, &settings(&[("ORB", "o")]), SITE, "ORB-999").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraTicketNotFound);
    }

    #[test]
    fn a_moved_ticket_reports_its_new_key() {
        let mut fake = detail_fake(Value::Null);
        let moved = issue("10042", "NEW-9", Value::Null);
        fake.issues.insert("ORB-412".into(), moved);
        let d = get(&fake, SITE, &settings(&[("ORB", "orbit")]), SITE, "ORB-412").unwrap();
        assert_eq!(d.moved_to.as_deref(), Some("NEW-9"));
        assert_eq!(d.summary.project_id, "orbit", "the new project is unmapped");
        let d = get(
            &fake,
            SITE,
            &settings(&[("ORB", "orbit"), ("NEW", "new")]),
            SITE,
            "ORB-412",
        )
        .unwrap();
        assert_eq!(d.summary.project_id, "new");
    }

    #[test]
    fn a_key_with_digits_and_underscore_works_end_to_end() {
        let mut fake = FakeClient::default();
        fake.issues
            .insert("A_1-7".into(), issue("77", "A_1-7", Value::Null));
        let d = get(&fake, SITE, &settings(&[("A_1", "a1")]), SITE, "A_1-7").unwrap();
        assert_eq!(d.summary.key, "A_1-7");
        assert!(d.brief.starts_with("Jira A_1-7 · "));
    }

    #[test]
    fn a_field_criteria_source_is_honoured() {
        let mut fake = detail_fake(json!(DESC));
        fake.issues
            .get_mut("ORB-412")
            .unwrap()
            .fields
            .insert("customfield_10042".into(), json!(["from the field"]));
        let mut s = settings(&[("ORB", "o")]);
        s.criteria_source = CriteriaSource::Field {
            field_id: "customfield_10042".into(),
        };
        let d = get(&fake, SITE, &s, SITE, "ORB-412").unwrap();
        assert_eq!(d.criteria, vec!["from the field"]);
        assert!(
            d.brief.contains("## Acceptance criteria"),
            "a field source keeps the description whole"
        );
    }

    #[test]
    fn the_settings_list_is_cached_in_memory_and_a_dry_run_is_not() {
        let fake = Arc::new(FakeClient {
            search: Some(Ok(page(
                vec![issue("1", "ORB-1", Value::Null)],
                Some(1),
                Some(true),
            ))),
            ..FakeClient::default()
        });
        let svc = Service::new(Box::new(fake.clone()), SITE);
        let s = settings(&[("ORB", "o")]);
        assert_eq!(svc.list(&s, None, false).unwrap().tickets.len(), 1);
        assert_eq!(svc.list(&s, None, true).unwrap().tickets.len(), 0);
        svc.list(&s, Some("status = Open"), true).unwrap();
        svc.list(&s, Some("status = Open"), true).unwrap();
        // A changed mapping is a different query.
        svc.list(&settings(&[("ORB", "other")]), None, false)
            .unwrap();
        svc.cache.clear();
        svc.list(&s, None, false).unwrap();
        let calls = fake
            .calls()
            .iter()
            .filter(|c| c.starts_with("search"))
            .count();
        assert_eq!(
            calls, 5,
            "1 cached + 2 dry runs + 1 new mapping + 1 after clear"
        );
    }

    #[test]
    fn a_stale_request_is_dropped_not_queued() {
        let gate = Arc::new(Gate::default());
        let (tx_started, rx_started) = std::sync::mpsc::channel();
        let (tx_release, rx_release) = std::sync::mpsc::channel::<()>();
        let g = gate.clone();
        let first = std::thread::spawn(move || {
            g.run(|| {
                tx_started.send(()).unwrap();
                rx_release.recv().unwrap();
                Ok::<_, AppError>(1)
            })
        });
        rx_started.recv().unwrap();
        let g = gate.clone();
        let second = std::thread::spawn(move || g.run(|| Ok::<_, AppError>(2)));
        // Give the second time to queue behind the first, then a third overtakes it.
        while gate.latest.load(Ordering::SeqCst) < 2 {
            std::thread::yield_now();
        }
        let g = gate.clone();
        let third = std::thread::spawn(move || g.run(|| Ok::<_, AppError>(3)));
        while gate.latest.load(Ordering::SeqCst) < 3 {
            std::thread::yield_now();
        }
        tx_release.send(()).unwrap();
        assert_eq!(first.join().unwrap().unwrap(), 1);
        let second = second.join().unwrap();
        assert_eq!(second.unwrap_err().detail.unwrap()["superseded"], true);
        assert_eq!(third.join().unwrap().unwrap(), 3);
    }
}
