//! FR-17: one ticket's detail, over any `JiraClient`; and what each connection holds to read with
//! ([`Service`]). The list is in `list`.
//!
//! FR-5: at most one Jira call per verb kind at a time ([`Gate`]); a request overtaken by a newer
//! one of the same kind while it waited is dropped, never run. The list has its own rule
//! (`list_gate`).

use super::brief::{self, BriefParts};
use super::client::{Issue, JiraClient, SearchPage};
use super::list::Listed;
use super::list_cache::ListCache;
use super::list_gate::ListGate;
use super::route::{not_mapped, Routes};
use super::{
    criteria, is_issue_key, project_of, status, DetailTransitions, JiraComment, JiraStatus,
    JiraTicketDetail, JiraTicketSummary, COMMENTS_MAX,
};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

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

/// jira-epic-cohorte FR-24, FR-32: who reads an epic. Only the picker's detail read is
/// latest-wins ([`Gate`]): opening another epic makes the one before it stale. A start or a
/// refresh is a decision the user already took, and is never dropped for a read it did not cause
/// ("Superseded by a newer request."), so it goes around the gate and leaves it untouched.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum EpicRead {
    Picker,
    Decision,
}

pub fn epic_read<T>(
    gate: &Gate,
    kind: EpicRead,
    f: impl FnOnce() -> Result<T, AppError>,
) -> Result<T, AppError> {
    match kind {
        EpicRead::Picker => gate.run(f),
        EpicRead::Decision => f(),
    }
}

/// FR-11b: Jira turned off. `detail.disabled` tells it apart from a real sign-out, so it never
/// triggers a re-probe (which would call Jira).
pub fn not_enabled() -> AppError {
    AppError::with_detail(
        ErrorCode::JiraNotConnected,
        "Jira is turned off in Settings › Jira.",
        json!({ "disabled": true }),
    )
}

/// `project_id`: the Francois project the ticket's Jira project is mapped to.
pub fn summary_of(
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

// ---------- detail ----------

/// The ticket `key` of `site`, read with the account it is mapped with (jira-multi-account FR-46):
/// its client, its criteria source, its statuses. On no account it is *not mapped*, with no
/// request.
pub fn get(routes: &Routes, site: &str, key: &str) -> Result<JiraTicketDetail, AppError> {
    if !is_issue_key(key) {
        return Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            "Not a Jira issue key.",
            json!({ "field": "key" }),
        ));
    }
    if !routes.settings().enabled {
        return Err(not_enabled());
    }
    let none = || not_mapped(Some(site), project_of(key));
    let route = routes.of_ticket(Some(site), key).ok_or_else(none)?;
    let client = route.client.as_ref();
    let issue = client.issue(key)?;
    let moved_to = (issue.key != key).then(|| issue.key.clone());
    // A moved ticket is mapped where it lives now — with another account of the site, maybe, whose
    // statuses its writes will use (FR-47). It keeps the requested mapping when its new project is
    // unmapped; its writes are refused on that ground (§7 *moved*) by `writes.rs`, which gates on
    // the live issue's project, and the Hand back dialog disables them from `movedTo`.
    let moved = routes.find(Some(site), &issue.project_key);
    let project_of_issue = issue.project_key.as_str();
    let settings = moved.as_ref().map_or(&route.settings, |r| &r.settings);
    let mapping = settings
        .project_for(project_of_issue)
        .or_else(|| route.settings.project_for(project_of(key)))
        .ok_or_else(none)?;
    let project_id = mapping.project_id.clone();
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
    let source = route.settings.criteria_source.clone();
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
        summary: summary_of(&issue, site, &route.connection.id, &project_id),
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

/// What each connection holds: its client, one gate per verb kind, and its lists' gate and cache.
pub struct Service {
    pub client: Arc<dyn JiraClient>,
    get_gate: Gate,
    /// Settings › Jira's two reads (JI-3, `settings.rs`), one gate per verb kind (FR-5).
    pub(super) projects_gate: Gate,
    pub(super) statuses_gate: Gate,
    pub lists: ListGate,
    pub cache: ListCache<Listed>,
    /// jira-epic-cohorte FR-1: its two reads, one gate each, and the epics it answered last.
    pub(super) epics_gate: Gate,
    pub(super) epic_gate: Gate,
    pub(super) epics: ListCache<SearchPage>,
}

impl Service {
    pub fn new(client: Arc<dyn JiraClient>) -> Self {
        Service {
            client,
            get_gate: Gate::default(),
            projects_gate: Gate::default(),
            statuses_gate: Gate::default(),
            lists: ListGate::default(),
            cache: ListCache::default(),
            epics_gate: Gate::default(),
            epic_gate: Gate::default(),
            epics: ListCache::default(),
        }
    }

    /// Settings saved, or the connection's token changed or went (jira-multi-account FR-33): the
    /// next list asks Jira.
    pub fn forget_lists(&self) {
        self.cache.clear();
        self.epics.clear();
    }

    /// [`get`], one at a time for this account. `routes` must lead the ticket here.
    pub fn get(
        &self,
        routes: &Routes,
        site: &str,
        key: &str,
    ) -> Result<JiraTicketDetail, AppError> {
        self.get_gate.run(|| get(routes, site, key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::fake::FakeClient;
    use crate::jira::client::{Comment, Status, Transition};
    use crate::jira::testutil::{mapped, saved};
    use crate::jira::{
        CriteriaSource, JiraConnectionOptions, JiraSettings, PreviewReason, StatusCategory,
        TicketIdentity,
    };
    use serde_json::{json, Map, Value};
    use std::collections::HashMap;
    use std::sync::Arc;

    const SITE: &str = "acme.atlassian.net";

    /// These projects, mapped with the account `a`.
    fn settings(maps: &[(&str, &str)]) -> JiraSettings {
        JiraSettings {
            mappings: maps.iter().map(|(k, p)| mapped("a", k, p)).collect(),
            connections: vec![JiraConnectionOptions {
                connection_id: "a".into(),
                ..JiraConnectionOptions::default()
            }],
            ..JiraSettings::default()
        }
    }

    /// The account `a`, on `site`, over the fake.
    fn on(fake: &Arc<FakeClient>, site: &str, s: &JiraSettings) -> Routes {
        Routes::with_clients(s.clone(), vec![(saved("a", site), Arc::new(fake.clone()))])
    }

    fn get(
        fake: &Arc<FakeClient>,
        site: &str,
        s: &JiraSettings,
        asked: &str,
        key: &str,
    ) -> Result<JiraTicketDetail, AppError> {
        super::get(&on(fake, site, s), asked, key)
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

    #[test]
    fn disabled_means_no_call() {
        let fake = Arc::new(FakeClient::default());
        let mut s = settings(&[("ORB", "orbit")]);
        s.enabled = false;
        assert_eq!(
            get(&fake, SITE, &s, SITE, "ORB-1").unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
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
        let fake = Arc::new(detail_fake(json!(DESC)));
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
        let fake = Arc::new(fake);
        let mut s = settings(&[("ORB", "orbit")]);
        s.connections[0].start_status = Some("In Progress".into());
        s.connections[0].hand_back_status = Some("In Review".into());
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
        let fake = Arc::new(detail_fake(Value::Null));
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
        let s = settings(&[("ORB", "orbit")]);
        let d = get(&Arc::new(fake), SITE, &s, SITE, "ORB-412").unwrap();
        assert_eq!(d.summary.site, SITE);
    }

    /// jira-multi-account FR-13: the account that reads a ticket is no part of its identity.
    #[test]
    fn two_accounts_of_one_site_see_one_ticket() {
        use crate::jira::testutil::Tmp;
        use crate::jira::work::WorkStore;
        let (dir, store) = (Tmp::new(), WorkStore::default());
        let s = settings(&[("ORB", "orbit")]);
        let mut seen = Vec::new();
        for email in ["me@example.com", "other@example.com"] {
            let mut account = saved("a", SITE);
            account.email = email.into();
            let fake = Arc::new(detail_fake(json!(DESC)));
            let routes = Routes::with_clients(s.clone(), vec![(account, fake)]);
            let d = super::get(&routes, SITE, "ORB-412").unwrap();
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
        let fake = Arc::new(detail_fake(Value::Null));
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
            let fake = Arc::new(FakeClient {
                issue_error: Some(AppError::new(code, "x")),
                ..FakeClient::default()
            });
            let e = get(&fake, SITE, &settings(&[("ORB", "o")]), SITE, "ORB-412").unwrap_err();
            assert_eq!(e.code, code);
            assert_eq!(fake.calls(), vec!["issue ORB-412"], "nothing else is tried");
        }
    }

    #[test]
    fn a_deleted_ticket_is_not_found() {
        let fake = Arc::new(FakeClient::default());
        let e = get(&fake, SITE, &settings(&[("ORB", "o")]), SITE, "ORB-999").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraTicketNotFound);
    }

    #[test]
    fn a_moved_ticket_reports_its_new_key() {
        let mut fake = detail_fake(Value::Null);
        let moved = issue("10042", "NEW-9", Value::Null);
        fake.issues.insert("ORB-412".into(), moved);
        let fake = Arc::new(fake);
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
        let fake = Arc::new(fake);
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
        let fake = Arc::new(fake);
        let mut s = settings(&[("ORB", "o")]);
        s.connections[0].criteria_source = CriteriaSource::Field {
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

    #[test]
    fn only_the_pickers_epic_read_goes_through_the_latest_wins_gate() {
        let gate = Arc::new(Gate::default());
        let (tx_started, rx_started) = std::sync::mpsc::channel();
        let (tx_release, rx_release) = std::sync::mpsc::channel::<()>();
        let g = gate.clone();
        let picker = std::thread::spawn(move || {
            epic_read(&g, EpicRead::Picker, || {
                tx_started.send(()).unwrap();
                rx_release.recv().unwrap();
                Ok::<_, AppError>(1)
            })
        });
        rx_started.recv().unwrap();
        // A start or a refresh while the picker reads: it answers at once, not "superseded" and
        // not queued behind it.
        let (tx_done, rx_done) = std::sync::mpsc::channel();
        let g = gate.clone();
        std::thread::spawn(move || {
            let _ = tx_done.send(epic_read(&g, EpicRead::Decision, || Ok::<_, AppError>(2)));
        });
        let decided = rx_done.recv_timeout(std::time::Duration::from_secs(5));
        let latest = gate.latest.load(Ordering::SeqCst);
        tx_release.send(()).unwrap();
        assert_eq!(picker.join().unwrap().unwrap(), 1);
        assert_eq!(decided.expect("not queued behind the picker").unwrap(), 2);
        assert_eq!(latest, 1, "it did not overtake the picker's read");
    }
}
