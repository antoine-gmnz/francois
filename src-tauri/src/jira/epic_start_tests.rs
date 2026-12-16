//! jira-epic-cohorte FR-24, FR-25, FR-32: the chosen tickets, the snapshot and its refresh.

use super::*;
use crate::jira::epic::EpicExclusion;
use crate::jira::{JiraStatus, StatusCategory};

const SITE: &str = "acme.atlassian.net";

fn r(key: &str, id: &str) -> TicketRef {
    TicketRef {
        id: id.into(),
        key: key.into(),
        url: format!("https://{SITE}/browse/{key}"),
        summary: format!("{key}  summary\nsecond line"),
        kind: "Story".into(),
        site: Some(SITE.into()),
    }
}

fn status() -> JiraStatus {
    JiraStatus {
        name: "To Do".into(),
        category: StatusCategory::Todo,
    }
}

fn child(key: &str, id: &str, excluded: Option<EpicExclusion>) -> EpicChild {
    EpicChild {
        ticket: r(key, id),
        status: status(),
        project_id: Some("p1".into()),
        root: Some("/w/orbit".into()),
        blocked_by: vec!["ORB-1".into()],
        excluded,
        filed: None,
    }
}

fn detail(children: Vec<EpicChild>) -> JiraEpicDetail {
    JiraEpicDetail {
        ticket: r("ORB-400", "400"),
        connection_id: "a".into(),
        status: status(),
        priority: None,
        reporter: None,
        goal: "a goal that is never kept".into(),
        children,
        truncated: false,
        conducted_by: None,
    }
}

fn keys(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn field_and_key(e: AppError) -> (String, Option<String>) {
    assert_eq!(e.code, ErrorCode::InvalidInput);
    let d = e.detail.unwrap();
    (
        d["field"].as_str().unwrap().to_string(),
        d["key"].as_str().map(str::to_string),
    )
}

#[test]
fn chosen_tickets_are_children_of_the_epic_takeable_and_unique() {
    let d = detail(vec![
        child("ORB-1", "1", None),
        child("ORB-2", "2", None),
        child("ORB-3", "3", Some(EpicExclusion::Done)),
    ]);
    assert!(check_choice(&d, &keys(&["ORB-2", "ORB-1"])).is_ok());
    assert_eq!(
        field_and_key(check_choice(&d, &[]).unwrap_err()),
        ("tickets".into(), None)
    );
    for (bad, key) in [
        (keys(&["ORB-1", "OPS-9"]), "OPS-9"),
        (keys(&["ORB-3"]), "ORB-3"),
        (keys(&["ORB-1", "ORB-1"]), "ORB-1"),
    ] {
        assert_eq!(
            field_and_key(check_choice(&d, &bad).unwrap_err()),
            ("tickets".into(), Some(key.into()))
        );
    }
    let many: Vec<EpicChild> = (1..=33)
        .map(|i| child(&format!("ORB-{i}"), &i.to_string(), None))
        .collect();
    let all: Vec<String> = many.iter().map(|c| c.ticket.key.clone()).collect();
    let big = detail(many);
    assert!(check_choice(&big, &all[..32]).is_ok());
    assert!(check_choice(&big, &all).is_err());
}

#[test]
fn the_snapshot_keeps_identities_and_the_choice_only() {
    let d = detail(vec![
        child("ORB-1", "1", None),
        child("ORB-2", "2", None),
        child("ORB-3", "3", Some(EpicExclusion::NoCohorte)),
    ]);
    let s = snapshot(&d, &keys(&["ORB-2"]), 77);
    assert_eq!(s.site, SITE);
    assert_eq!(s.taken_at, 77);
    let chosen: Vec<(&str, bool)> = s
        .children
        .iter()
        .map(|c| (c.ticket.key.as_str(), c.chosen))
        .collect();
    assert_eq!(
        chosen,
        [("ORB-1", false), ("ORB-2", true), ("ORB-3", false)]
    );
    assert_eq!(s.children[2].excluded, Some(EpicExclusion::NoCohorte));
    let wire = serde_json::to_string(&s).unwrap();
    assert!(!wire.contains("never kept"), "no Jira prose but refs");
    assert!(!wire.contains("connection"), "no connection is named");
}

#[test]
fn a_refresh_adds_new_takeable_tickets_chosen_and_keeps_what_was_planned() {
    let first = detail(vec![
        child("ORB-1", "1", None),
        child("ORB-2", "2", None),
        child("ORB-5", "5", None),
    ]);
    let old = snapshot(&first, &keys(&["ORB-1"]), 1);
    // ORB-2 stays unchosen; ORB-5 (planned) and ORB-1 left; ORB-7 is new, ORB-8 new and excluded;
    // ORB-1 came back under a new key.
    let now = detail(vec![
        child("ORB-2", "2", None),
        child("WEB-1", "1", None),
        child("ORB-7", "7", None),
        child("ORB-8", "8", Some(EpicExclusion::Done)),
    ]);
    let s = refreshed(&old, &now, &keys(&[&format!("{SITE}/5")]), 9);
    let seen: Vec<(&str, bool, bool)> = s
        .children
        .iter()
        .map(|c| (c.ticket.key.as_str(), c.chosen, c.left_epic))
        .collect();
    assert_eq!(
        seen,
        [
            ("ORB-2", false, false),
            ("WEB-1", true, false),
            ("ORB-7", true, false),
            ("ORB-8", false, false),
            ("ORB-5", false, true),
        ]
    );
    assert_eq!(s.taken_at, 9);
}

#[test]
fn an_epic_is_conducted_by_site_and_id_never_by_key() {
    let a = r("ORB-400", "400");
    let mut moved = r("WEB-9", "400");
    moved.url = "https://acme.atlassian.net/browse/WEB-9".into();
    let mut other_site = r("ORB-400", "400");
    other_site.site = Some("client-b.atlassian.net".into());
    let mut other_id = r("ORB-400", "999");
    other_id.site = Some(SITE.into());
    let fleets = [("o1", &other_site), ("o2", &other_id), ("o3", &moved)];
    assert_eq!(conducted_by(fleets, &a).as_deref(), Some("o3"));
    assert_eq!(conducted_by([("o1", &other_site)], &a), None);
    let e = conducted("o3");
    assert_eq!(e.code, ErrorCode::JiraEpicConducted);
    assert_eq!(e.detail.unwrap()["orchestratorId"], "o3");
}

#[test]
fn the_goal_is_a_fixed_sentence_naming_the_epic() {
    assert_eq!(
        goal(&r("ORB-400", "400")),
        "Conduct the epic ORB-400 · ORB-400 summary second line"
    );
}

/// FR-26: the goal rides every turn's command line, so the summary is cut at 120 characters.
#[test]
fn a_long_summary_is_cut_in_the_goal() {
    let mut e = r("ORB-400", "400");
    e.summary = "word ".repeat(60);
    let g = goal(&e);
    let summary = g.strip_prefix("Conduct the epic ORB-400 · ").unwrap();
    assert_eq!(summary.chars().count(), 120);
    assert!(summary.ends_with('…'));
}

#[test]
fn a_ticket_that_moved_is_still_planned_under_its_new_key() {
    use crate::orchestrator::fleet::planned_tickets;
    use crate::orchestrator::ticket::testutil::ticket_step;
    use crate::orchestrator::FleetStepState;
    // ORB-1 is planned and filed; in Jira it moves to WEB-1 and stays in the epic.
    let first = detail(vec![child("ORB-1", "1", None)]);
    let old = snapshot(&first, &keys(&["ORB-1"]), 1);
    let steps = vec![ticket_step(1, FleetStepState::Queued, "c1")];
    let planned = planned_tickets(&steps, &old.site);
    let now = detail(vec![child("WEB-1", "1", None)]);
    let s = refreshed(&old, &now, &planned, 9);
    assert_eq!(s.children[0].ticket.key, "WEB-1");
    // The agent plans it again under its new key: refused as planned, not filed twice.
    let mut again = crate::orchestrator::policy::testutil::spawn_step("a", None);
    again.ticket = Some("WEB-1".into());
    let e =
        crate::orchestrator::plan_ticket::check(Some(&s), &planned, &[again], false).unwrap_err();
    assert_eq!(e.detail.unwrap()["why"], "planned");
}

#[test]
fn a_planned_ticket_that_left_the_epic_is_kept_by_its_uid() {
    let first = detail(vec![child("ORB-5", "5", None)]);
    let old = snapshot(&first, &[], 1);
    let planned = keys(&[&format!("{SITE}/5")]);
    let s = refreshed(&old, &detail(vec![]), &planned, 9);
    assert!(s.children[0].left_epic);
}
