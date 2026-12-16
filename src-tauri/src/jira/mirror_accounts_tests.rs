//! jira-multi-account FR-49, FR-51: the mirror over two accounts. A child of `mirror_tests`.

use super::*;
use crate::jira::roots::{cohorte_roots, drive_of, Drive};
use crate::jira::testutil::{cohorte_view, mapped as map_to, saved};
use crate::jira::JiraSettings;

const A: &str = SITE;
const B: &str = "client-b.atlassian.net";

/// `WEB` mapped with A for `p1` and with B for `p2`, each its own statuses.
fn two_accounts(a: &Arc<FakeClient>, b: &Arc<FakeClient>) -> (Routes, JiraCohorteSettings) {
    let s = JiraSettings {
        mappings: vec![map_to("a", "WEB", "p1"), map_to("b", "WEB", "p2")],
        ..JiraSettings::default()
    };
    let clients: Vec<(_, Arc<dyn JiraClient>)> = vec![
        (saved("a", A), Arc::new(a.clone())),
        (saved("b", B), Arc::new(b.clone())),
    ];
    let table_of = |id: &str, review: &str| {
        let mut t = JiraCohorteTable {
            connection_id: id.into(),
            ..table()
        };
        for r in &mut t.stages {
            if r.group == StageGroup::Review {
                r.status = Some(review.into());
            }
        }
        t
    };
    let bridge = JiraCohorteSettings {
        tables: vec![table_of("a", "In Review"), table_of("b", "Blocked")],
        ..JiraCohorteSettings::default()
    };
    (Routes::with_clients(s, clients), bridge)
}

/// `WEB-<n>` in progress, for each.
fn web(numbers: &[u32]) -> FakeClient {
    let mut f = faked("In Progress", &[]);
    let (issue, offered) = (
        f.issues[KEY].clone(),
        f.transitions.take().unwrap()[ID].clone(),
    );
    f.issues.clear();
    let mut all = HashMap::new();
    for n in numbers {
        let (id, key) = (n.to_string(), format!("WEB-{n}"));
        all.insert(id.clone(), offered.clone());
        let project_key = "WEB".into();
        f.issues.insert(
            key.clone(),
            Issue {
                id,
                key,
                project_key,
                ..issue.clone()
            },
        );
    }
    f.transitions = Some(all);
    f
}

/// The roots of `p1` and `p2`: their own, or — `shared` — one for both.
fn roots_of(routes: &Routes, shared: bool, tickets: &[(&str, &str, &str)]) -> Vec<CohorteRoot> {
    cohorte_roots(
        routes.settings(),
        routes.connections(),
        |id| {
            Some(if shared {
                "/w".into()
            } else {
                format!("/{id}")
            })
        },
        |dir| Some(cohorte_view(dir, tickets)),
    )
}

/// The memory of what the two accounts last mirrored: everything in progress.
fn working(numbers: &[u32]) -> Memory {
    let memo = || Memo {
        last_mirrored_status: Some("In Progress".into()),
        ..Memo::seen(StageGroup::Working)
    };
    let at = |site: &str, n: &u32| link::site_key(site, &format!("WEB-{n}"));
    let of = |site: &'static str| numbers.iter().map(move |n| (at(site, n), memo()));
    of(A).chain(of(B)).collect()
}

#[test]
fn two_roots_two_sites_one_key() {
    let (a, b) = (Arc::new(web(&[12])), Arc::new(web(&[12])));
    let (routes, bridge) = two_accounts(&a, &b);
    let roots = roots_of(&routes, false, &[("web-12-login", "WEB-12 login", "pr")]);
    let mut m = working(&[12]);
    let mut sites = Vec::new();
    for root in &roots {
        let pass = run(
            &lines(&routes, root, &bridge),
            &mut m,
            &mut Resting::new(),
            1,
        );
        assert_eq!(pass.outcomes.len(), 1);
        sites.push(pass.outcomes[0].site.clone());
    }
    assert_eq!(sites, vec![A, B]);
    // Each with its own client, and the status of its own table.
    assert_eq!(writes_called(&a), vec!["transition 12 to-In Review"]);
    assert_eq!(writes_called(&b), vec!["transition 12 to-Blocked"]);
    let of = |site| {
        m[&link::site_key(site, "WEB-12")]
            .last_mirrored_status
            .clone()
    };
    assert_eq!(of(A).as_deref(), Some("In Review"));
    assert_eq!(of(B).as_deref(), Some("Blocked"));
}

/// cohorte-run FR-5: where cohorte sends its tickets to Jira itself, it is their one writer.
#[test]
fn a_project_cohorte_mirrors_itself_is_not_mirrored_twice() {
    let (a, b) = (Arc::new(web(&[12])), Arc::new(web(&[12])));
    let (routes, bridge) = two_accounts(&a, &b);
    let mut roots = roots_of(&routes, false, &[("web-12-login", "WEB-12 login", "pr")]);
    for root in &mut roots {
        assert_eq!(lines(&routes, root, &bridge).len(), 1);
        root.view.provider = Some("jira".into());
        assert!(lines(&routes, root, &bridge).is_empty());
    }
}

#[test]
fn an_ambiguous_key_links_and_writes_nothing() {
    let (a, b) = (Arc::new(web(&[12])), Arc::new(web(&[12])));
    let (routes, bridge) = two_accounts(&a, &b);
    let tickets = [("web-12-login", "WEB-12 login", "pr")];
    let roots = roots_of(&routes, true, &tickets);
    assert_eq!(roots.len(), 1);
    assert!(lines(&routes, &roots[0], &bridge).is_empty());
    // Nor does Francois: its own writes for it are off too, on either site.
    for site in [A, B] {
        let said = drive_of(routes.settings(), &bridge, &roots, site, "WEB-12").unwrap();
        assert_eq!(said, Drive::Ambiguous);
    }
    assert!(a.calls().is_empty() && b.calls().is_empty());
}

#[test]
fn an_unreachable_site_does_not_stop_the_other() {
    let mut down = web(&[12, 13]);
    down.issue_error = Some(AppError::new(ErrorCode::JiraUnreachable, "offline"));
    let (a, b) = (Arc::new(down), Arc::new(web(&[12, 13])));
    let (routes, bridge) = two_accounts(&a, &b);
    let tickets = [
        ("web-12-login", "WEB-12 login", "pr"),
        ("web-13-logout", "WEB-13 logout", "pr"),
        ("web-14-new", "WEB-14 new", "pr"),
    ];
    let roots = roots_of(&routes, false, &tickets);
    let all: Vec<Line> = roots
        .iter()
        .flat_map(|r| lines(&routes, r, &bridge))
        .collect();
    let (mut m, mut resting) = (working(&[12, 13]), Resting::new());
    let pass = run(&all, &mut m, &mut resting, 0);
    // A costs one request: its second ticket waits without another.
    assert_eq!(a.calls(), vec!["issue WEB-12"]);
    assert!(pass.pending);
    assert_eq!(
        writes_called(&b),
        vec!["transition 12 to-Blocked", "transition 13 to-Blocked"]
    );
    // What needs no Jira is done all the same: both were first seen.
    for site in [A, B] {
        assert_eq!(
            m[&link::site_key(site, "WEB-14")],
            Memo::seen(StageGroup::Review)
        );
    }
    // It is left alone until its minute is over, its changes still queued…
    let soon = run(&all, &mut m, &mut resting, RETRY_MS as i64 / 2);
    assert!(soon.pending && soon.outcomes.is_empty());
    assert_eq!(a.calls().len(), 1);
    // …then tried again, once.
    let later = run(&all, &mut m, &mut resting, RETRY_MS as i64);
    assert!(later.pending);
    assert_eq!(a.calls().len(), 2);

    // Back: both its changes go through, and the other's are not written again.
    let back = Arc::new(web(&[12, 13]));
    let (routes, bridge) = two_accounts(&back, &b);
    let all: Vec<Line> = roots
        .iter()
        .flat_map(|r| lines(&routes, r, &bridge))
        .collect();
    let done = run(&all, &mut m, &mut resting, 2 * RETRY_MS as i64);
    assert!(!done.pending && resting.is_empty());
    assert_eq!(writes_called(&back).len(), 2);
    assert_eq!(writes_called(&b).len(), 2);
}

/// Jira answers `500` for one ticket only: that is its own trouble, and the account is there.
#[test]
fn a_ticket_jira_fails_on_does_not_hold_the_others_of_its_account() {
    let mut a = web(&[12, 13]);
    let broken = json!({ "status": 500 });
    a.issue_errors.insert(
        "WEB-12".into(),
        AppError::with_detail(ErrorCode::JiraUnreachable, "HTTP 500", broken),
    );
    let (a, b) = (Arc::new(a), Arc::new(web(&[])));
    let (routes, bridge) = two_accounts(&a, &b);
    let tickets = [
        ("web-12-login", "WEB-12 login", "pr"),
        ("web-13-logout", "WEB-13 logout", "pr"),
    ];
    let roots = roots_of(&routes, false, &tickets);
    let all = lines(&routes, &roots[0], &bridge);
    let (mut m, mut resting) = (working(&[12, 13]), Resting::new());
    let pass = run(&all, &mut m, &mut resting, 0);
    assert_eq!(writes_called(&a), vec!["transition 13 to-In Review"]);
    assert!(pass.pending, "the broken one is still queued");
    assert!(resting.is_empty());
    let memo = |n: u32| &m[&link::site_key(A, &format!("WEB-{n}"))];
    assert_eq!(memo(12).last_group, StageGroup::Working);
    assert_eq!(memo(13).last_group, StageGroup::Review);
}

/// An account without a saved table mirrors nothing — and not with the other one's names.
#[test]
fn an_account_without_a_table_mirrors_nothing() {
    let (a, b) = (Arc::new(web(&[12])), Arc::new(web(&[12])));
    let (routes, mut bridge) = two_accounts(&a, &b);
    bridge.tables.pop();
    let roots = roots_of(&routes, false, &[("web-12-login", "WEB-12 login", "pr")]);
    let mut m = working(&[12]);
    let pass = run(
        &lines(&routes, &roots[1], &bridge),
        &mut m,
        &mut Resting::new(),
        1,
    );
    assert!(pass.outcomes.is_empty() && !pass.pending);
    assert!(b.calls().is_empty());
    assert_eq!(
        m[&link::site_key(B, "WEB-12")].last_group,
        StageGroup::Review
    );
}
