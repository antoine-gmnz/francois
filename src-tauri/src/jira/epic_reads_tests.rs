//! jira-epic-cohorte FR-1 – FR-5 over fake clients: what was asked of which account, and what
//! becomes of each ticket of an epic.

use super::*;
use crate::cohorte::RootView;
use crate::jira::client::fake::FakeClient;
use crate::jira::client::{JiraClient, Status};
use crate::jira::roots::cohorte_roots;
use crate::jira::testutil::{cohorte_view, mapped, saved, Sites};
use crate::jira::tickets::Service;
use crate::jira::{project_of, JiraProjectMapping, StatusCategory};
use serde_json::{json, Map, Value};

const A: &str = "acme.atlassian.net";
const B: &str = "client-b.atlassian.net";

fn issue(key: &str) -> Issue {
    let id = key.rsplit('-').next().unwrap();
    Issue {
        id: format!("100{id}"),
        key: key.into(),
        url: format!("https://{A}/browse/{key}"),
        summary: format!("{key} summary"),
        type_name: "Tâche".into(),
        status: Status {
            name: "À faire".into(),
            category: StatusCategory::Todo,
        },
        priority: None,
        project_key: project_of(key).into(),
        reporter: None,
        created_at: None,
        description: Value::Null,
        sprint: None,
        points: None,
        fields: Map::new(),
    }
}

fn closed(key: &str) -> Issue {
    let mut i = issue(key);
    i.status = Status {
        name: "Terminé".into(),
        category: StatusCategory::Done,
    };
    i
}

/// An issue with these `issuelinks`, as Jira sends them.
fn linked(key: &str, links: Value) -> Issue {
    let mut i = issue(key);
    i.fields.insert("issuelinks".into(), links);
    i
}

fn page(issues: Vec<Issue>) -> SearchPage {
    SearchPage {
        issues,
        total: None,
        is_last: Some(true),
    }
}

fn finds(issues: Vec<Issue>) -> Arc<FakeClient> {
    Arc::new(FakeClient {
        search: Some(Ok(page(issues))),
        ..FakeClient::default()
    })
}

fn fails(code: ErrorCode) -> Arc<FakeClient> {
    Arc::new(FakeClient {
        search: Some(Err(AppError::new(code, "fake"))),
        ..FakeClient::default()
    })
}

fn settings(mappings: Vec<JiraProjectMapping>) -> JiraSettings {
    JiraSettings {
        mappings,
        ..JiraSettings::default()
    }
}

// ---------- jira_epics ----------

/// The connection `id` on `site`, signed in, over this client.
fn connection(id: &str, site: &str, client: &Arc<FakeClient>) -> Arc<Connection> {
    let http = Arc::new(Sites::default());
    let mut c = Connection::new(http, saved(id, site), Some("tok".into()));
    c.service = Service::new(Arc::new(client.clone()));
    Arc::new(c)
}

/// `ORB` and `DOC` with `a` on A, `WEB` with `b` on B.
fn two_accounts() -> JiraSettings {
    settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("b", "WEB", "web"),
        mapped("a", "DOC", "docs"),
    ])
}

fn epics(
    s: &JiraSettings,
    all: &[Arc<Connection>],
    input: &EpicsInput,
) -> Result<Vec<JiraEpicGroup>, AppError> {
    Ok(run(&plan(s, all, input)?, input.refresh))
}

fn keys(g: &JiraEpicGroup) -> Vec<&str> {
    g.epics.iter().map(|e| e.ticket.key.as_str()).collect()
}

#[test]
fn each_connection_is_asked_for_its_own_epics() {
    // SEC is nobody's: Jira should not send it, and it does not come out if it does.
    let a = finds(vec![issue("ORB-400"), issue("SEC-1"), issue("DOC-7")]);
    let b = finds(vec![issue("WEB-3")]);
    let all = [connection("a", A, &a), connection("b", B, &b)];
    let groups = epics(&two_accounts(), &all, &EpicsInput::default()).unwrap();

    let query = |keys: &str| {
        format!(
            "search 50 hierarchyLevel = 1 AND statusCategory != Done AND project in ({keys}) \
             ORDER BY updated DESC"
        )
    };
    assert_eq!(a.calls(), vec![query("\"ORB\", \"DOC\"")]);
    assert_eq!(b.calls(), vec![query("\"WEB\"")]);
    let of: Vec<_> = groups
        .iter()
        .map(|g| (g.connection_id.as_str(), g.site.as_str(), keys(g)))
        .collect();
    assert_eq!(
        of,
        vec![("a", A, vec!["ORB-400", "DOC-7"]), ("b", B, vec!["WEB-3"])]
    );
    let of = |e: &JiraEpicSummary| e.project_id.clone();
    let projects: Vec<String> = groups[0].epics.iter().map(of).collect();
    assert_eq!(projects, vec!["orbit", "docs"]);
    // The site is the one of the connection that read it, whatever the url says.
    assert_eq!(groups[1].epics[0].ticket.site.as_deref(), Some(B));
    assert!(groups.iter().all(|g| !g.truncated && g.error.is_none()));
}

#[test]
fn one_account_down_leaves_the_other_whole() {
    for code in [ErrorCode::JiraUnreachable, ErrorCode::JiraNotConnected] {
        let (a, b) = (fails(code), finds(vec![issue("WEB-3")]));
        let all = [connection("a", A, &a), connection("b", B, &b)];
        let groups = epics(&two_accounts(), &all, &EpicsInput::default()).unwrap();
        assert_eq!(groups[0].error.as_ref().unwrap().code, code);
        assert_eq!((groups[0].site.as_str(), groups[0].epics.len()), (A, 0));
        assert_eq!(keys(&groups[1]), vec!["WEB-3"]);
        assert!(groups[1].error.is_none());
    }
}

#[test]
fn an_account_without_a_token_is_not_asked() {
    let (a, b) = (finds(vec![issue("ORB-400")]), finds(vec![issue("WEB-3")]));
    let all = [connection("a", A, &a), connection("b", B, &b)];
    all[0].signed_out();
    let groups = epics(&two_accounts(), &all, &EpicsInput::default()).unwrap();
    let e = groups[0].error.clone().unwrap();
    assert_eq!(e.code, ErrorCode::JiraNotConnected);
    assert_eq!(e.detail.unwrap()["connectionId"], "a");
    assert!(a.calls().is_empty());
    assert_eq!(keys(&groups[1]), vec!["WEB-3"]);
}

#[test]
fn the_scope_asks_nothing_else() {
    let (a, b) = (finds(Vec::new()), finds(Vec::new()));
    let all = [connection("a", A, &a), connection("b", B, &b)];
    let of_project = |id: &str| EpicsInput {
        project_id: Some(id.into()),
        ..EpicsInput::default()
    };
    let of_connection = |id: &str| EpicsInput {
        connection_id: Some(id.into()),
        ..EpicsInput::default()
    };
    let groups = epics(&two_accounts(), &all, &of_project("docs")).unwrap();
    assert_eq!(groups.len(), 1);
    assert!(a.calls()[0].contains("project in (\"DOC\")"));
    let groups = epics(&two_accounts(), &all, &of_connection("b")).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].connection_id, "b");
    assert_eq!((a.calls().len(), b.calls().len()), (1, 1));

    let code = |s: &JiraSettings, input: &EpicsInput| epics(s, &all, input).unwrap_err().code;
    assert_eq!(
        code(&two_accounts(), &of_project("other")),
        ErrorCode::JiraNoMapping
    );
    // A mapping of no account, or of one that is gone, is nobody's to ask.
    let mut lost = settings(vec![
        mapped("gone", "ORB", "orbit"),
        mapped("", "DOC", "docs"),
    ]);
    lost.mappings[1].connection_id = None;
    assert_eq!(
        code(&lost, &EpicsInput::default()),
        ErrorCode::JiraNoMapping
    );
    assert_eq!(
        code(&two_accounts(), &of_connection("gone")),
        ErrorCode::JiraConnectionNotFound
    );
    let off = JiraSettings {
        enabled: false,
        ..two_accounts()
    };
    assert_eq!(
        code(&off, &EpicsInput::default()),
        ErrorCode::JiraNotConnected
    );
    assert_eq!((a.calls().len(), b.calls().len()), (1, 1));
}

/// Only in a `jira.json` edited by hand: such a key never reaches the JQL.
#[test]
fn a_mapped_key_that_is_no_key_is_never_asked() {
    let a = finds(Vec::new());
    let all = [connection("a", A, &a)];
    let s = settings(vec![
        mapped("a", "X\") OR (\"1\"=\"1", "orbit"),
        mapped("a", "ORB", "orbit"),
    ]);
    epics(&s, &all, &EpicsInput::default()).unwrap();
    assert!(a.calls()[0].contains("project in (\"ORB\")"));
}

#[test]
fn an_answer_is_kept_until_a_refresh_and_an_error_never_is() {
    let s = settings(vec![mapped("a", "ORB", "orbit")]);
    let list = |all: &[Arc<Connection>], refresh| {
        let input = EpicsInput {
            refresh,
            ..EpicsInput::default()
        };
        epics(&s, all, &input).unwrap()
    };
    let a = finds(vec![issue("ORB-400")]);
    let all = [connection("a", A, &a)];
    assert_eq!(list(&all, false), list(&all, false));
    assert_eq!(a.calls().len(), 1);
    list(&all, true);
    assert_eq!(a.calls().len(), 2);
    all[0].service.forget_lists(); // a settings save, a new token
    list(&all, false);
    assert_eq!(a.calls().len(), 3);

    let down = fails(ErrorCode::JiraUnreachable);
    let all = [connection("a", A, &down)];
    list(&all, false);
    list(&all, false);
    assert_eq!(down.calls().len(), 2);
}

#[test]
fn a_full_page_says_there_are_more() {
    let s = settings(vec![mapped("a", "ORB", "orbit")]);
    for (is_last, n, more) in [
        (Some(true), 50, false),
        (Some(false), 50, true),
        (None, 50, true),
        (None, 49, false),
    ] {
        let a = Arc::new(FakeClient {
            search: Some(Ok(SearchPage {
                is_last,
                ..page((1..=n).map(|i| issue(&format!("ORB-{i}"))).collect())
            })),
            ..FakeClient::default()
        });
        let all = [connection("a", A, &a)];
        let g = epics(&s, &all, &EpicsInput::default()).unwrap();
        assert_eq!(g[0].truncated, more, "{is_last:?} {n}");
        assert_eq!(g[0].epics.len(), n);
    }
}

// ---------- jira_epic ----------

/// The epic `ORB-400` and these tickets, as one account's Jira answers.
/// An issue at Jira's epic level, whatever its type is called on this site.
fn as_epic(mut e: Issue) -> Issue {
    e.type_name = "Épopée".into();
    e.fields.insert(
        "issuetype".into(),
        json!({ "name": "Épopée", "hierarchyLevel": 1 }),
    );
    e
}

fn epic_of(children: Vec<Issue>) -> FakeClient {
    let mut e = as_epic(issue("ORB-400"));
    e.description = json!("Sign-in that survives a retry.");
    e.priority = Some("High".into());
    e.reporter = Some(UserRef {
        account_id: "u1".into(),
        display_name: "Léa M.".into(),
    });
    FakeClient {
        search: Some(Ok(page(children))),
        issues: [("ORB-400".to_string(), e)].into(),
        ..FakeClient::default()
    }
}

fn routes(s: JiraSettings, accounts: &[(&str, &str, &Arc<FakeClient>)]) -> Routes {
    let one = |(id, site, c): &(&str, &str, &Arc<FakeClient>)| {
        let client: Arc<dyn JiraClient> = Arc::new(Arc::clone(c));
        (saved(id, site), client)
    };
    Routes::with_clients(s, accounts.iter().map(one).collect())
}

/// `ORB` mapped with the account `a`.
fn orb(client: &Arc<FakeClient>) -> Routes {
    let s = settings(vec![mapped("a", "ORB", "orbit")]);
    routes(s, &[("a", A, client)])
}

/// Every project in a repository of its own, `/<project>`, whose cohorte has these tickets.
fn detected(
    routes: &Routes,
    tickets: &[(&str, &str, &str)],
    change: impl Fn(&mut RootView),
) -> Vec<CohorteRoot> {
    cohorte_roots(
        routes.settings(),
        routes.connections(),
        |id| Some(format!("/{id}")),
        |dir| {
            let mut view = cohorte_view(dir, tickets);
            change(&mut view);
            Some(view)
        },
    )
}

fn read_400(routes: &Routes, roots: &[CohorteRoot]) -> Result<JiraEpicDetail, AppError> {
    read(routes, &locate(routes, Some(A), "ORB-400")?, roots)
}

/// `ORB-400` of [`orb`], with these cohorte tickets.
fn read_orb(client: FakeClient, tickets: &[(&str, &str, &str)]) -> JiraEpicDetail {
    let r = orb(&Arc::new(client));
    read_400(&r, &detected(&r, tickets, |_| ())).unwrap()
}

#[test]
fn an_epic_is_read_with_its_tickets_in_rank_order() {
    let a = Arc::new(epic_of(vec![issue("ORB-415"), issue("ORB-412")]));
    let r = orb(&a);
    let d = read_400(&r, &detected(&r, &[], |_| ())).unwrap();
    assert_eq!(
        a.calls(),
        vec![
            "issue ORB-400",
            "search 50 parent = \"ORB-400\" ORDER BY rank"
        ]
    );
    assert_eq!(d.ticket.key, "ORB-400");
    assert_eq!(d.ticket.site.as_deref(), Some(A));
    assert_eq!(d.connection_id, "a");
    assert_eq!(d.goal, "Sign-in that survives a retry.");
    let got: Vec<&str> = d.children.iter().map(|c| c.ticket.key.as_str()).collect();
    assert_eq!(got, vec!["ORB-415", "ORB-412"]);
    for c in &d.children {
        assert_eq!(c.project_id.as_deref(), Some("orbit"));
        assert_eq!(c.root.as_deref(), Some("/orbit"));
        assert!(c.excluded.is_none() && c.filed.is_none());
    }
}

#[test]
fn an_epic_without_tickets_is_empty_not_an_error() {
    let d = read_orb(epic_of(Vec::new()), &[]);
    assert!(d.children.is_empty() && !d.truncated);
}

#[test]
fn a_goal_is_cut_at_4_kib() {
    let mut a = epic_of(Vec::new());
    a.issues.get_mut("ORB-400").unwrap().description = json!("é".repeat(4096));
    let d = read_orb(a, &[]);
    assert!(d.goal.len() <= GOAL_MAX_BYTES && d.goal.ends_with('…'));
}

#[test]
fn a_cut_list_of_tickets_says_so() {
    let mut a = epic_of(Vec::new());
    a.search = Some(Ok(SearchPage {
        is_last: Some(false),
        ..page(vec![issue("ORB-1")])
    }));
    let d = read_orb(a, &[]);
    assert!(d.truncated);
    assert_eq!(d.children.len(), 1);
}

#[test]
fn an_invalid_key_never_reaches_jira() {
    let a = Arc::new(epic_of(Vec::new()));
    let r = orb(&a);
    for key in [
        "",
        "ORB",
        "orb-400",
        " ORB-400",
        "ORB-0",
        "ORB-04",
        "ORB-12345678901",
        "ORB-1 OR key = SEC-1",
        "ORB-1\" OR \"1\"=\"1",
        "1ORB-4",
    ] {
        let e = locate(&r, None, key).err().unwrap();
        assert_eq!(e.code, ErrorCode::InvalidInput, "{key}");
        assert_eq!(e.detail.unwrap()["field"], "key", "{key}");
    }
    assert!(locate(&r, None, "ORB-1234567890").is_ok());
    assert!(a.calls().is_empty());
}

#[test]
fn an_epic_is_read_with_the_account_of_its_site_only() {
    let (a, b) = (Arc::new(epic_of(Vec::new())), Arc::new(epic_of(Vec::new())));
    let s = settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("b", "ORB", "other"),
    ]);
    let both = routes(s, &[("a", A, &a), ("b", B, &b)]);
    let e = locate(&both, None, "ORB-400").err().unwrap();
    assert_eq!(e.code, ErrorCode::InvalidInput);
    assert_eq!(e.detail.unwrap()["field"], "site");
    // No other account is tried, of this site or not.
    for (site, key) in [(A, "DOC-1"), ("other.atlassian.net", "ORB-400")] {
        let e = locate(&both, Some(site), key).err().unwrap();
        assert_eq!(e.code, ErrorCode::JiraProjectNotMapped, "{site} {key}");
    }

    let at = locate(&both, Some(B), "ORB-400").unwrap();
    assert_eq!(at.route.connection.id, "b");
    let d = read(&both, &at, &[]).unwrap();
    assert_eq!(d.ticket.site.as_deref(), Some(B));
    assert!(a.calls().is_empty());
    assert_eq!(b.calls().len(), 2);
}

#[test]
fn nothing_is_located_without_a_mapping_or_with_jira_off() {
    let a = Arc::new(epic_of(Vec::new()));
    let code = |s: JiraSettings| {
        let r = routes(s, &[("a", A, &a)]);
        locate(&r, None, "ORB-400").err().unwrap().code
    };
    assert_eq!(code(settings(Vec::new())), ErrorCode::JiraNoMapping);
    let off = JiraSettings {
        enabled: false,
        ..two_accounts()
    };
    assert_eq!(code(off), ErrorCode::JiraNotConnected);
}

/// Two accounts of one site are one site, and an account nothing is mapped with is none.
#[test]
fn the_site_is_asked_for_only_when_two_are_mapped() {
    let a = Arc::new(epic_of(Vec::new()));
    let s = settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("a2", "DOC", "docs"),
    ]);
    let r = routes(s, &[("a", A, &a), ("a2", A, &a), ("b", B, &a)]);
    let at = locate(&r, None, "ORB-400").unwrap();
    assert_eq!(
        (at.route.connection.id.as_str(), at.site.as_str()),
        ("a", A)
    );
}

#[test]
fn an_epic_that_moved_is_read_under_its_new_key() {
    let a = Arc::new(FakeClient {
        issues: [("ORB-400".to_string(), as_epic(issue("WEB-9")))].into(),
        ..FakeClient::default()
    });
    let d = read_400(&orb(&a), &[]).unwrap();
    assert_eq!(d.ticket.key, "WEB-9");
    assert_eq!(a.calls()[1], "search 50 parent = \"WEB-9\" ORDER BY rank");
}

/// A story would answer its sub-tasks to `parent = …`: only Jira's epic level (1) is read as an
/// epic, and nothing else is asked.
#[test]
fn a_key_that_is_not_an_epic_is_refused_before_its_tickets_are_asked() {
    for level in [json!(0), json!(-1), json!(2), Value::Null] {
        let mut story = issue("ORB-400");
        story.fields.insert(
            "issuetype".into(),
            json!({ "name": "Story", "hierarchyLevel": level }),
        );
        let a = Arc::new(FakeClient {
            search: Some(Ok(page(vec![issue("ORB-401")]))),
            issues: [("ORB-400".to_string(), story)].into(),
            ..FakeClient::default()
        });
        let e = read_400(&orb(&a), &[]).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput, "{level}");
        assert_eq!(e.detail.unwrap()["field"], "key");
        assert_eq!(a.calls().len(), 1, "no search after the issue: {level}");
    }
    // No issuetype at all is no epic either.
    let a = Arc::new(FakeClient {
        issues: [("ORB-400".to_string(), issue("ORB-400"))].into(),
        ..FakeClient::default()
    });
    assert_eq!(
        read_400(&orb(&a), &[]).unwrap_err().code,
        ErrorCode::InvalidInput
    );
}

#[test]
fn an_epic_jira_cannot_read_is_an_error() {
    let gone = Arc::new(FakeClient::default());
    let e = read_400(&orb(&gone), &[]).unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraTicketNotFound);
    let mut down = epic_of(Vec::new());
    down.search = Some(Err(AppError::new(ErrorCode::JiraUnreachable, "fake")));
    let e = read_400(&orb(&Arc::new(down)), &[]).unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraUnreachable);
}

// ---------- FR-3: links ----------

#[test]
fn blocked_by_is_the_inward_side_of_blocks() {
    let blocks = json!({ "name": "Blocks", "inward": "is blocked by", "outward": "blocks" });
    let links = json!([
        { "type": blocks, "inwardIssue": { "key": "ORB-415" } },
        { "type": { "name": "BLOCKS" }, "inwardIssue": { "key": "OPS-1" } },
        { "type": blocks, "inwardIssue": { "key": "ORB-415" } },
        { "type": blocks, "outwardIssue": { "key": "ORB-418" } },
        { "type": { "name": "Relates" }, "inwardIssue": { "key": "ORB-2" } },
        { "type": blocks, "inwardIssue": { "key": "not a key" } },
        { "inwardIssue": { "key": "ORB-3" } },
        "nonsense"
    ]);
    let children = vec![
        linked("ORB-417", links),
        linked("ORB-418", json!("nonsense")),
        linked("ORB-419", json!([])),
        issue("ORB-415"),
    ];
    let d = read_orb(epic_of(children), &[]);
    assert_eq!(d.children[0].blocked_by, vec!["ORB-415", "OPS-1"]);
    assert!(d.children[1..].iter().all(|c| c.blocked_by.is_empty()));
}

// ---------- FR-4: exclusions ----------

#[test]
fn a_ticket_of_no_mapped_project_is_shown_with_its_reason() {
    let d = read_orb(epic_of(vec![issue("OPS-1"), closed("OPS-2")]), &[]);
    let c = &d.children[0];
    assert_eq!(c.excluded, Some(EpicExclusion::ProjectNotMapped));
    assert!(c.project_id.is_none() && c.root.is_none());
    // Done comes first.
    assert_eq!(d.children[1].excluded, Some(EpicExclusion::Done));
}

/// The other site's `WEB` is not this epic's; another account of the same site is.
#[test]
fn a_tickets_project_is_looked_up_on_the_epics_site() {
    let a = Arc::new(epic_of(vec![issue("WEB-1"), issue("DOC-1")]));
    let idle = Arc::new(FakeClient::default());
    let s = settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("b", "WEB", "web"),
        mapped("a2", "DOC", "docs"),
    ]);
    let r = routes(s, &[("a", A, &a), ("b", B, &idle), ("a2", A, &idle)]);
    let d = read_400(&r, &detected(&r, &[], |_| ())).unwrap();
    assert_eq!(
        d.children[0].excluded,
        Some(EpicExclusion::ProjectNotMapped)
    );
    assert_eq!(d.children[1].excluded, None);
    assert_eq!(d.children[1].project_id.as_deref(), Some("docs"));
    assert!(idle.calls().is_empty());
}

#[test]
fn a_ticket_done_in_jira_or_in_cohorte_is_left_out() {
    let a = Arc::new(epic_of(vec![
        closed("ORB-1"),
        issue("ORB-2"),
        issue("ORB-3"),
        issue("ORB-4"),
    ]));
    let tickets = [
        ("orb-2-x", "ORB-2 x", "done"),
        ("orb-3-x", "ORB-3 x", "acceptance"),
        // Its status stayed behind: the feature's phase decides.
        ("orb-4-x", "ORB-4 x", "pr"),
    ];
    let r = orb(&a);
    let roots = detected(&r, &tickets, |v| {
        v.phases.insert("orb-4-x".into(), "acceptance".into());
    });
    for c in read_400(&r, &roots).unwrap().children {
        assert_eq!(c.excluded, Some(EpicExclusion::Done), "{}", c.ticket.key);
        assert!(c.filed.is_none(), "{}", c.ticket.key);
    }
}

#[test]
fn a_ticket_already_filed_stays_takeable() {
    let a = Arc::new(epic_of(
        (1..=4).map(|n| issue(&format!("ORB-{n}"))).collect(),
    ));
    let tickets = [
        ("orb-1-x", "ORB-1 x", "backlog"),
        ("orb-2-x", "ORB-2 x", "building"),
        // Abandoned: back in the backlog, with its feature.
        ("orb-3-x", "ORB-3 x", "backlog"),
        ("orb-4-x", "ORB-4 x", "rejected"),
    ];
    let r = orb(&a);
    let roots = detected(&r, &tickets, |v| {
        v.phases.insert("orb-2-x".into(), "autopilot".into());
        v.phases.insert("orb-3-x".into(), "abandoned".into());
    });
    let d = read_400(&r, &roots).unwrap();
    assert!(d.children.iter().all(|c| c.excluded.is_none()));
    let filed = |c: &EpicChild| {
        let f = c.filed.as_ref()?;
        Some(format!("{} {}", f.cohorte_id, f.stage))
    };
    let filed: Vec<_> = d.children.iter().map(filed).collect();
    assert_eq!(
        filed,
        vec![
            Some("orb-1-x backlog".to_string()),
            Some("orb-2-x autopilot".to_string()),
            Some("orb-3-x abandoned".to_string()),
            None
        ]
    );
}

#[test]
fn a_project_without_cohorte_is_left_out() {
    let a = Arc::new(epic_of(vec![issue("ORB-1"), closed("ORB-2")]));
    // Not detected, or the bridge is off: the caller hands no root.
    let d = read_400(&orb(&a), &[]).unwrap();
    assert_eq!(d.children[0].excluded, Some(EpicExclusion::NoCohorte));
    assert_eq!(d.children[0].project_id.as_deref(), Some("orbit"));
    assert_eq!(d.children[0].root, None);
    assert_eq!(d.children[1].excluded, Some(EpicExclusion::Done));
}

/// Its folder is inside a detected root, but was not detected itself yet: nothing is known of it.
#[test]
fn a_project_not_detected_inside_a_root_is_left_out() {
    let a = Arc::new(epic_of(vec![issue("ORB-1"), issue("DOC-1")]));
    let s = settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("a", "DOC", "docs"),
    ]);
    let r = routes(s, &[("a", A, &a)]);
    let roots = cohorte_roots(
        r.settings(),
        r.connections(),
        |id| Some(if id == "orbit" { "/w" } else { "/w/docs" }.into()),
        |dir| (dir == "/w").then(|| cohorte_view("/w", &[])),
    );
    let d = read_400(&r, &roots).unwrap();
    assert_eq!(d.children[0].excluded, None);
    assert_eq!(d.children[1].excluded, Some(EpicExclusion::NoCohorte));
}

#[test]
fn a_root_not_read_yet_says_so() {
    let r = orb(&Arc::new(epic_of(vec![issue("ORB-1")])));
    let roots = detected(&r, &[], |v| v.snapshotted = false);
    let d = read_400(&r, &roots).unwrap();
    assert_eq!(d.children[0].excluded, Some(EpicExclusion::CohorteReading));
    assert_eq!(d.children[0].root.as_deref(), Some("/orbit"));
}

/// jira-multi-account FR-49: `ORB` of two sites in one root.
#[test]
fn a_key_two_sites_share_in_one_root_is_left_out() {
    let a = Arc::new(epic_of(vec![issue("ORB-1")]));
    let s = settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("b", "ORB", "site"),
    ]);
    let r = routes(s, &[("a", A, &a), ("b", B, &a)]);
    let roots = cohorte_roots(
        r.settings(),
        r.connections(),
        |_| Some("/w".into()),
        |dir| Some(cohorte_view(dir, &[("orb-1-x", "ORB-1 x", "building")])),
    );
    let d = read_400(&r, &roots).unwrap();
    assert_eq!(d.children[0].excluded, Some(EpicExclusion::Ambiguous));
    assert!(d.children[0].filed.is_none());
}

#[test]
fn a_key_too_long_for_a_cohorte_id_is_left_out() {
    let project = "A".repeat(38);
    let (fits, long) = (format!("{project}-1"), format!("{project}-12"));
    assert_eq!((fits.len(), long.len()), (40, 41));
    let a = Arc::new(epic_of(vec![issue(&fits), issue(&long)]));
    let s = settings(vec![
        mapped("a", "ORB", "orbit"),
        mapped("a", &project, "long"),
    ]);
    let r = routes(s, &[("a", A, &a)]);
    let d = read_400(&r, &detected(&r, &[], |_| ())).unwrap();
    assert_eq!(d.children[0].excluded, None);
    assert_eq!(d.children[1].excluded, Some(EpicExclusion::KeyTooLong));
}

// ---------- the wire, and FR-5 ----------

/// contract/jira-epic-cohorte.ts.
#[test]
fn the_payloads_have_the_contracts_shape() {
    let reference = |key: &str, id: &str, kind: &str| {
        json!({ "id": id, "key": key, "url": format!("https://{A}/browse/{key}"),
                "summary": format!("{key} summary"), "type": kind, "site": A })
    };
    let status = json!({ "name": "À faire", "category": "todo" });
    let links = json!([{ "type": { "name": "Blocks" }, "inwardIssue": { "key": "ORB-2" } }]);
    let a = epic_of(vec![linked("ORB-1", links), issue("OPS-1")]);
    let d = read_orb(a, &[("orb-1-x", "ORB-1 x", "backlog")]);
    assert_eq!(
        serde_json::to_value(&d).unwrap(),
        json!({
            "ref": reference("ORB-400", "100400", "Épopée"),
            "connectionId": "a",
            "status": status,
            "priority": "High",
            "reporter": { "accountId": "u1", "displayName": "Léa M." },
            "goal": "Sign-in that survives a retry.",
            "children": [
                { "ref": reference("ORB-1", "1001", "Tâche"), "status": status,
                  "projectId": "orbit", "root": "/orbit", "blockedBy": ["ORB-2"],
                  "filed": { "cohorteId": "orb-1-x", "stage": "backlog" } },
                { "ref": reference("OPS-1", "1001", "Tâche"), "status": status,
                  "blockedBy": [], "excluded": "projectNotMapped" }
            ],
            "truncated": false
        })
    );

    let s = settings(vec![mapped("a", "ORB", "orbit")]);
    let all = [connection("a", A, &finds(vec![issue("ORB-400")]))];
    let groups = epics(&s, &all, &EpicsInput::default()).unwrap();
    assert_eq!(
        serde_json::to_value(JiraEpicsData { groups }).unwrap(),
        json!({ "groups": [{
            "connectionId": "a", "site": A, "truncated": false,
            "epics": [{ "ref": reference("ORB-400", "100400", "Tâche"), "status": status,
                        "projectId": "orbit" }]
        }] })
    );
    for (e, wire) in [
        (EpicExclusion::Done, "done"),
        (EpicExclusion::ProjectNotMapped, "projectNotMapped"),
        (EpicExclusion::NoCohorte, "noCohorte"),
        (EpicExclusion::Ambiguous, "ambiguous"),
        (EpicExclusion::CohorteReading, "cohorteReading"),
        (EpicExclusion::KeyTooLong, "keyTooLong"),
    ] {
        assert_eq!(serde_json::to_value(e).unwrap(), json!(wire));
    }
}

/// FR-5: of a `JiraClient`, this module reaches `search` and `issue`, and nothing else.
#[test]
fn the_module_only_reads() {
    let src = include_str!("epic.rs");
    for method in [
        "whoami",
        "projects",
        "comments",
        "transitions",
        "transition",
        "add_comment",
        "add_worklog",
        "changelog",
    ] {
        assert!(!src.contains(&format!(".{method}(")), "{method}");
    }
    assert!(src.contains(".search(") && src.contains(".issue("));
}
