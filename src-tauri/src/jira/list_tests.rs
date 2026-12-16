//! jira-multi-account FR-29 – FR-34, through the connections' own clients over a fake HTTP layer:
//! what each site received, signed by whom, says which account a query went through.

use super::*;
use crate::jira::connection::should_reprobe;
use crate::jira::credentials::SavedConnection;
use crate::jira::list_cache::ListCache;
use crate::jira::rest::basic_auth;
use crate::jira::testutil::{creds, mapped, saved, Sites};
use crate::jira::DEFAULT_JQL;
use std::sync::{Condvar, Mutex};

const A: &str = "acme.atlassian.net";
const B: &str = "client-b.atlassian.net";

struct Setup {
    sites: Arc<Sites>,
    all: Vec<Arc<Connection>>,
    settings: JiraSettings,
}

/// Connections `a` on A and `b` on B, both accepted, with these mappings.
fn setup(mappings: Vec<JiraProjectMapping>) -> Setup {
    let sites = Arc::new(Sites::default());
    let connect = |id: &str, site: &str| {
        let c = SavedConnection {
            token_saved_at: Some(1),
            ..saved(id, site)
        };
        let token = format!("tok-{id}");
        sites.accept(&creds(site, &c.email, &token));
        Arc::new(Connection::new(sites.clone(), c, Some(token)))
    };
    Setup {
        all: vec![connect("a", A), connect("b", B)],
        settings: JiraSettings {
            mappings,
            ..JiraSettings::default()
        },
        sites,
    }
}

/// `ORB` (with its own query) and `DOC` with A, `WEB` with B.
fn two_accounts() -> Setup {
    let mut orb = mapped("a", "ORB", "orbit");
    orb.jql = Some("status = Open ORDER BY priority DESC".into());
    let s = setup(vec![
        orb,
        mapped("b", "WEB", "web"),
        mapped("a", "DOC", "docs"),
    ]);
    s.sites.issues(A, "ORB", &["ORB-9", "ORB-2", "ORB-5"]);
    s.sites.issues(A, "DOC", &["DOC-1"]);
    s.sites.issues(B, "WEB", &["WEB-7", "WEB-8"]);
    s
}

impl Setup {
    fn try_list(&self, input: &ListInput) -> Result<Vec<JiraTicketGroup>, AppError> {
        Ok(run(&plan(&self.settings, &self.all, input)?, input))
    }
    fn list(&self, input: &ListInput) -> Vec<JiraTicketGroup> {
        self.try_list(input).unwrap()
    }
    /// The searches since the last call: host, JQL — sorted, as their order says nothing.
    fn sent(&self) -> Vec<(String, String)> {
        let mut sent = std::mem::take(&mut *self.sites.searches.lock().unwrap());
        sent.sort();
        sent
    }
    fn during(&self, f: impl Fn(&str, &str) + Send + Sync + 'static) {
        *self.sites.during.lock().unwrap() = Some(Arc::new(f));
    }
}

fn everything() -> ListInput {
    ListInput::default()
}

fn project(id: &str) -> ListInput {
    ListInput {
        project_id: Some(id.into()),
        ..everything()
    }
}

fn one(connection: &str, key: &str) -> ListInput {
    ListInput {
        connection_id: Some(connection.into()),
        jira_project_key: Some(key.into()),
        ..everything()
    }
}

fn dry(query: &str, scope: ListInput) -> ListInput {
    ListInput {
        jql: Some(query.into()),
        ..scope
    }
}

fn keys(g: &JiraTicketGroup) -> Vec<&str> {
    g.tickets.iter().map(|t| t.key.as_str()).collect()
}

/// `connection/KEY` of each group, in order.
fn of(groups: &[JiraTicketGroup]) -> Vec<String> {
    groups
        .iter()
        .map(|g| format!("{}/{}", g.connection_id, g.jira_project_key))
        .collect()
}

fn code(g: &JiraTicketGroup) -> Option<ErrorCode> {
    g.error.as_ref().map(|e| e.code)
}

fn search(host: &str, jql: &str) -> (String, String) {
    (host.to_string(), jql.to_string())
}

#[test]
fn each_mapping_goes_out_with_its_query_and_client() {
    let s = two_accounts();
    let groups = s.list(&everything());
    assert_eq!(of(&groups), vec!["a/ORB", "b/WEB", "a/DOC"]);
    let default = |key: &str| {
        format!("({DEFAULT_JQL}) AND project = \"{key}\" ORDER BY updated DESC").to_string()
    };
    assert_eq!(
        s.sent(),
        vec![
            search(A, &default("DOC")),
            search(
                A,
                "(status = Open) AND project = \"ORB\" ORDER BY priority DESC"
            ),
            search(B, &default("WEB")),
        ]
    );
    // Each signed with its own token: the fake refuses any other.
    let signed = |site, id: &str| {
        let email = format!("{id}@example.com");
        (site, basic_auth(&creds(site, &email, &format!("tok-{id}"))))
    };
    for (host, auth) in s.sites.seen.lock().unwrap().iter() {
        let want = if host == A {
            signed(A, "a")
        } else {
            signed(B, "b")
        };
        assert!((host.as_str(), auth.clone()) == want, "{host}");
    }
    for g in &groups {
        assert_eq!(g.error, None);
        assert!(!g.truncated);
        assert_eq!(g.total as usize, g.tickets.len());
        for t in &g.tickets {
            assert_eq!((&t.site, &t.connection_id), (&g.site, &g.connection_id));
            assert_eq!(Some(&t.project_id), g.project_id.as_ref());
        }
    }
    assert_eq!(groups[1].site, B);
    assert_eq!(groups[1].project_id.as_deref(), Some("web"));
}

#[test]
fn order_by_is_kept_per_group() {
    let s = two_accounts();
    // Jira's order is the group's, and a row of another project — mapped or not — never shows.
    s.sites
        .issues(A, "ORB", &["ORB-9", "SECRET-1", "ORB-2", "DOC-1", "ORB-5"]);
    let groups = s.list(&everything());
    assert_eq!(keys(&groups[0]), vec!["ORB-9", "ORB-2", "ORB-5"]);
    assert_eq!(groups[0].total, 3);
    assert_eq!(keys(&groups[1]), vec!["WEB-7", "WEB-8"]);
    assert_eq!(keys(&groups[2]), vec!["DOC-1"]);
}

#[test]
fn a_project_scope_calls_nothing_else() {
    let s = two_accounts();
    let groups = s.list(&project("web"));
    assert_eq!(of(&groups), vec!["b/WEB"]);
    assert_eq!(
        s.sites.requests(),
        1,
        "not one request for the other account"
    );
    s.sent();
    // One connection, then one mapping.
    let a = ListInput {
        connection_id: Some("a".into()),
        ..everything()
    };
    assert_eq!(of(&s.list(&a)), vec!["a/ORB", "a/DOC"]);
    assert_eq!(of(&s.list(&one("a", "DOC"))), vec!["a/DOC"]);
    assert!(s.sent().iter().all(|(host, _)| host == A));
}

#[test]
fn only_the_scope_refuses_the_whole_call() {
    let mut s = two_accounts();
    let refused = |s: &Setup, input: &ListInput| s.try_list(input).unwrap_err();
    assert_eq!(
        refused(&s, &project("other")).code,
        ErrorCode::JiraNoMapping
    );
    assert_eq!(
        refused(&s, &one("b", "ORB")).code,
        ErrorCode::JiraNoMapping,
        "mapped with the other account: not this one's to read"
    );
    let e = refused(&s, &one("gone", "ORB"));
    assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
    let e = refused(
        &s,
        &ListInput {
            jira_project_key: Some("ORB".into()),
            ..everything()
        },
    );
    assert_eq!(e.code, ErrorCode::InvalidInput);
    assert_eq!(e.detail.unwrap()["field"], "connectionId");
    let e = refused(&s, &dry("x = 1", one("a", "not a key")));
    assert_eq!(e.detail.unwrap()["field"], "jiraProjectKey");

    // Turned off: not a sign-out, and nothing is asked.
    s.settings.enabled = false;
    let e = refused(&s, &everything());
    assert_eq!(e.code, ErrorCode::JiraNotConnected);
    assert!(!should_reprobe(&e));
    assert_eq!(s.sites.requests(), 0);
}

#[test]
fn rows_nobody_can_read_are_never_in_scope() {
    let unattached = JiraProjectMapping {
        connection_id: None,
        ..mapped("", "OLD", "orbit")
    };
    let s = setup(vec![
        unattached,
        mapped("gone", "GON", "orbit"),
        // Only a file edited by hand has these two.
        mapped("a", "x) OR (1=1", "orbit"),
        mapped("a", "ORB", "orbit"),
        mapped("a", "ORB", "docs"),
    ]);
    assert_eq!(of(&s.list(&everything())), vec!["a/ORB"]);
    assert_eq!(s.sites.requests(), 1);
    let e = s.try_list(&project("docs")).unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraNoMapping);
}

#[test]
fn an_error_stays_in_its_group() {
    // 400 and 503 are one query's; the other project of the same account is read.
    for (status, want) in [
        (400, ErrorCode::JiraJqlInvalid),
        (503, ErrorCode::JiraUnreachable),
    ] {
        let s = two_accounts();
        s.sites.refuse(A, "ORB", status);
        let groups = s.list(&everything());
        assert_eq!(code(&groups[0]), Some(want));
        assert!(groups[0].tickets.is_empty() && groups[0].total == 0);
        assert_eq!(keys(&groups[1]), vec!["WEB-7", "WEB-8"]);
        assert_eq!(keys(&groups[2]), vec!["DOC-1"]);
    }
    // 401, 429 and no answer are the account's. The other account is whole.
    for (status, want) in [
        (Some(401), ErrorCode::JiraNotConnected),
        (Some(429), ErrorCode::JiraUnreachable),
        (None, ErrorCode::JiraUnreachable),
    ] {
        let s = two_accounts();
        match status {
            Some(status) => {
                s.sites.refuse(A, "ORB", status);
                s.sites.refuse(A, "DOC", status);
            }
            None => s.sites.take_down(A),
        }
        let groups = s.list(&everything());
        for g in [&groups[0], &groups[2]] {
            assert_eq!(code(g), Some(want), "{status:?}");
            let e = g.error.as_ref().unwrap();
            assert!(e.message.starts_with("a: "), "{}", e.message);
            assert_eq!(e.detail.as_ref().unwrap()["connectionId"], "a");
            assert_eq!(should_reprobe(e), status == Some(401));
        }
        assert_eq!(groups[1].error, None);
        assert_eq!(keys(&groups[1]), vec!["WEB-7", "WEB-8"]);
    }
}

#[test]
fn a_dead_account_costs_one_timeout() {
    let mut all: Vec<_> = (0..8)
        .map(|i| mapped("a", &format!("P{i}"), "orbit"))
        .collect();
    all.push(mapped("b", "WEB", "web"));
    let s = setup(all);
    s.sites.issues(B, "WEB", &["WEB-7"]);
    s.sites.take_down(A);
    let groups = s.list(&everything());
    assert!(groups[..8]
        .iter()
        .all(|g| code(g) == Some(ErrorCode::JiraUnreachable)));
    assert_eq!(keys(&groups[8]), vec!["WEB-7"]);
    let to_a = |s: &Setup| {
        let seen = s.sites.seen.lock().unwrap();
        seen.iter().filter(|(host, _)| host == A).count()
    };
    // The two that were sent together, at most.
    assert!((1..=AT_ONCE).contains(&to_a(&s)), "{}", to_a(&s));
    // Asked again, it is tried again.
    let before = to_a(&s);
    s.list(&everything());
    assert!(to_a(&s) > before);
}

#[test]
fn an_account_without_a_usable_token_makes_no_request() {
    let s = two_accounts();
    s.all[0].signed_out();
    let groups = s.list(&everything());
    assert_eq!(code(&groups[0]), Some(ErrorCode::JiraNotConnected));
    assert_eq!(code(&groups[2]), Some(ErrorCode::JiraNotConnected));
    let e = groups[0].error.as_ref().unwrap();
    assert_eq!(e.detail.as_ref().unwrap()["connectionId"], "a");
    assert_eq!(groups[1].error, None);
    assert!(s.sent().iter().all(|(host, _)| host == B));

    // A token Jira refused when it was last asked: the same, with that reason.
    let s = two_accounts();
    s.sites.revoke(&creds(A, "a@example.com", "tok-a"));
    s.all[0].probe();
    let groups = s.list(&everything());
    let e = groups[0].error.as_ref().unwrap();
    assert_eq!(e.detail.as_ref().unwrap()["status"], 401);
    assert!(s.sent().iter().all(|(host, _)| host == B));
}

#[test]
fn a_query_that_cannot_be_wrapped_is_its_groups_error() {
    let mut s = two_accounts();
    s.settings.mappings[0].jql = Some("a) OR (b".into());
    let groups = s.list(&everything());
    assert_eq!(code(&groups[0]), Some(ErrorCode::JiraJqlInvalid));
    let detail = groups[0].error.clone().unwrap().detail.unwrap();
    assert_eq!(detail["connectionId"], "a");
    assert!(detail["message"].is_string());
    assert_eq!(keys(&groups[2]), vec!["DOC-1"]);
    assert_eq!(s.sent().len(), 2);
}

#[test]
fn two_at_a_time_per_connection() {
    let mut all: Vec<_> = (0..6)
        .map(|i| mapped("a", &format!("P{i}"), "orbit"))
        .collect();
    all.push(mapped("b", "WEB", "web"));
    let s = setup(all);
    // (running on A, the most seen at once, B answered)
    let seen = Arc::new((Mutex::new((0, 0, false)), Condvar::new()));
    let shared = seen.clone();
    s.during(move |host, _| {
        let (state, changed) = &*shared;
        let mut now = state.lock().unwrap();
        if host == B {
            now.2 = true;
            changed.notify_all();
            return;
        }
        now.0 += 1;
        now.1 = now.1.max(now.0);
        // A is slow: nothing of it ends before B answered. Were B waiting for A, this would be a
        // timeout.
        let wait = Duration::from_secs(10);
        let (mut now, late) = changed.wait_timeout_while(now, wait, |n| !n.2).unwrap();
        assert!(!late.timed_out());
        now.0 -= 1;
    });
    let groups = s.list(&everything());
    assert!(groups.iter().all(|g| g.error.is_none()));
    assert!(seen.0.lock().unwrap().1 <= AT_ONCE);
    assert_eq!(s.sent().len(), 7);
}

#[test]
fn a_newer_request_replaces_one_still_waiting() {
    let s = setup(["P0", "P1", "P2"].map(|k| mapped("a", k, "orbit")).to_vec());
    let asks = plan(&s.settings, &s.all, &everything()).unwrap();
    let gate = &s.all[0].service.lists;
    let turns: Vec<u64> = asks.iter().map(|a| gate.queue(&a.key)).collect();
    // The same mapping asked for again before the first was sent.
    assert_eq!(s.list(&one("a", "P2"))[0].error, None);
    let old = asks[2].send(turns[2], false).unwrap_err();
    assert_eq!(old.detail.unwrap()["superseded"], true);
    assert!(asks[0].send(turns[0], false).is_ok());
    assert_eq!(s.sent().len(), 2);
}

#[test]
fn cache_is_per_mapping() {
    let mut s = two_accounts();
    let full = s.list(&everything());
    assert_eq!(s.sent().len(), 3);
    // Within the 30 seconds: nothing is asked, whatever the scope; counts too.
    assert_eq!(s.list(&everything()), full);
    assert_eq!(s.list(&project("web"))[0], full[1]);
    let count = ListInput {
        count_only: true,
        ..everything()
    };
    let counted = s.list(&count);
    assert!(counted.iter().all(|g| g.tickets.is_empty()));
    assert_eq!(counted[0].total, 3);
    assert!(s.sent().is_empty());

    // Refresh drops the mappings in scope only.
    let refresh = |scope: ListInput| ListInput {
        refresh: true,
        ..scope
    };
    s.sites.issues(A, "DOC", &["DOC-2"]);
    assert_eq!(keys(&s.list(&refresh(one("a", "DOC")))[0]), vec!["DOC-2"]);
    assert_eq!(s.sent().len(), 1);
    assert_eq!(keys(&s.list(&everything())[2]), vec!["DOC-2"]);
    assert!(s.sent().is_empty());

    // Another query, or another Francois project, is another answer.
    s.settings.mappings[2].jql = Some("x = 1".into());
    s.settings.mappings[1].project_id = "elsewhere".into();
    let groups = s.list(&everything());
    assert_eq!(groups[1].tickets[0].project_id, "elsewhere");
    assert_eq!(s.sent().len(), 2);

    // An error is not kept; what was kept is dropped with the account's token, and only there.
    s.sites.refuse(A, "ORB", 503);
    s.list(&refresh(one("a", "ORB")));
    s.sites.issues(A, "ORB", &["ORB-1"]);
    assert_eq!(keys(&s.list(&everything())[0]), vec!["ORB-1"]);
    s.sent();
    s.all[1].service.cache.clear();
    s.list(&everything());
    assert_eq!(s.sent().len(), 1);
}

/// jira-multi-account FR-7 / FR-33: what was asked before a Refresh, a Disconnect or a save does
/// not come back after it.
#[test]
fn an_answer_asked_for_before_a_clear_is_not_kept() {
    let (cache, now) = (ListCache::default(), Instant::now());
    let listed = Listed {
        total: 1,
        ..Listed::default()
    };
    let put = |asked| cache.put("ORB", "q".into(), asked, now, &listed);
    let get = |at| cache.get("ORB", "q", at);
    let before = cache.asked();
    cache.clear();
    put(before);
    assert_eq!(get(now), None);
    let before = cache.asked();
    cache.forget("ORB");
    put(before);
    assert_eq!(get(now), None);
    put(cache.asked());
    assert_eq!(get(now), Some(listed.clone()));
    assert_eq!(get(now + LIST_TTL), None);
    assert_eq!(cache.get("ORB", "another", now), None);
}

#[test]
fn a_dry_run_is_never_cached() {
    let s = two_accounts();
    // One mapping, whatever its own query: counts only.
    let row = dry("status = Done", one("a", "ORB"));
    for _ in 0..2 {
        let groups = s.list(&row);
        assert_eq!(of(&groups), vec!["a/ORB"]);
        assert_eq!((groups[0].total, groups[0].tickets.len()), (3, 0));
        assert_eq!(groups[0].project_id.as_deref(), Some("orbit"));
    }
    let query = "(status = Done) AND project = \"ORB\" ORDER BY updated DESC";
    assert_eq!(s.sent(), vec![search(A, query), search(A, query)]);
    // And what is kept does not answer it, nor it the next list.
    s.list(&everything());
    s.sent();
    s.list(&row);
    assert_eq!(s.sent().len(), 1);
    s.list(&everything());
    assert!(s.sent().is_empty());
}

#[test]
fn a_dry_run_covers_its_three_scopes() {
    let s = two_accounts();
    // The default query: the mappings that use it, whatever the project scope says.
    let input = dry("status = Done", project("orbit"));
    assert_eq!(of(&s.list(&input)), vec!["b/WEB", "a/DOC"]);
    // A project not mapped yet.
    s.sites.issues(B, "NEW", &["NEW-1", "NEW-2"]);
    s.sent();
    let groups = s.list(&dry("status = Done", one("b", "NEW")));
    assert_eq!(of(&groups), vec!["b/NEW"]);
    assert_eq!((groups[0].total, &groups[0].project_id), (2, &None));
    assert_eq!(s.sent()[0].0, B);
    // A query refused locally is a group's error, and Jira is not asked.
    let groups = s.list(&dry("(open", one("a", "ORB")));
    assert_eq!(code(&groups[0]), Some(ErrorCode::JiraJqlInvalid));
    assert!(s.sent().is_empty());
}

#[test]
fn more_than_fifty_is_truncated() {
    let s = two_accounts();
    let many: Vec<String> = (1..=60).map(|i| format!("ORB-{i}")).collect();
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    s.sites.issues(A, "ORB", &many);
    let groups = s.list(&one("a", "ORB"));
    assert_eq!(groups[0].tickets.len(), 50);
    // Jira said how many there are, or only that there are more.
    let ask = plan(&s.settings, &s.all, &one("a", "ORB"))
        .unwrap()
        .remove(0);
    for (total, is_last, want) in [
        (Some(132), Some(false), (132, true)),
        (None, Some(false), (0, true)),
        (None, None, (0, false)),
        (Some(0), Some(true), (0, false)),
    ] {
        let page = SearchPage {
            issues: Vec::new(),
            total,
            is_last,
        };
        let listed = ask.read(&page);
        assert_eq!((listed.total, listed.truncated), want);
    }
}
