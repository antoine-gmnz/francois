//! jira-epic-cohorte §7: the route of a step that is not filed yet.

use super::*;
use crate::jira::testutil::{cohorte_view, mapped, saved};
use crate::jira::{roots::cohorte_roots, JiraProjectMapping};

const A: &str = "acme.atlassian.net";
const B: &str = "client-b.atlassian.net";
const ROOT: &str = "/w/orbit";

fn ticket(site: &str, key: &str) -> TicketRef {
    TicketRef {
        id: "1".into(),
        key: key.into(),
        url: format!("https://{site}/browse/{key}"),
        summary: "s".into(),
        kind: "Story".into(),
        site: Some(site.into()),
    }
}

fn connections() -> Vec<SavedConnection> {
    vec![saved("a", A), saved("b", B)]
}

fn settings(mappings: Vec<JiraProjectMapping>) -> JiraSettings {
    JiraSettings {
        mappings,
        ..JiraSettings::default()
    }
}

/// `p1` is `ORB` of A, in `/w/orbit` (or wherever `dir` says), with cohorte detected.
fn roots_of(s: &JiraSettings, dir: &str) -> Vec<CohorteRoot> {
    cohorte_roots(
        s,
        &connections(),
        |_| Some(dir.to_string()),
        |d| Some(cohorte_view(d, &[])),
    )
}

fn up(_: &str) -> Option<AppError> {
    None
}

fn check(
    s: &JiraSettings,
    roots: &[CohorteRoot],
    bridge: bool,
    unusable: &dyn Fn(&str) -> Option<AppError>,
    t: &TicketRef,
    step_root: &str,
) -> Option<AppError> {
    let conns = connections();
    let now = Now {
        settings: s,
        connections: &conns,
        roots,
        bridge_enabled: bridge,
        unusable,
    };
    route_error(&now, t, step_root)
}

#[test]
fn a_route_as_planned_is_clear() {
    let s = settings(vec![mapped("a", "ORB", "p1")]);
    let roots = roots_of(&s, ROOT);
    assert!(check(&s, &roots, true, &up, &ticket(A, "ORB-1"), ROOT).is_none());
}

#[test]
fn an_account_removed_or_a_project_unmapped_is_not_mapped() {
    let s = settings(vec![mapped("a", "ORB", "p1")]);
    let roots = roots_of(&s, ROOT);
    // The ticket's site has no account mapped to ORB any more.
    let e = check(&s, &roots, true, &up, &ticket(B, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::JiraProjectNotMapped);
    // Unmapped altogether.
    let none = settings(vec![]);
    let e = check(&none, &[], true, &up, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::JiraProjectNotMapped);
}

#[test]
fn a_disconnected_account_says_so_with_its_own_error() {
    let s = settings(vec![mapped("a", "ORB", "p1")]);
    let roots = roots_of(&s, ROOT);
    let down = |id: &str| {
        (id == "a").then(|| {
            crate::jira::connection::named(
                &saved("a", A),
                AppError::new(ErrorCode::JiraNotConnected, "Disconnected."),
            )
        })
    };
    let e = check(&s, &roots, true, &down, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::JiraNotConnected);
    assert!(
        e.message.starts_with("a: "),
        "names its account: {}",
        e.message
    );
}

#[test]
fn a_project_remapped_to_another_repository_is_held() {
    let s = settings(vec![mapped("a", "ORB", "p1")]);
    let roots = roots_of(&s, "/w/other");
    let e = check(&s, &roots, true, &up, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::InvalidInput);
    assert!(e.message.contains("another"), "{}", e.message);
    assert!(e.message.contains("plan it again"), "{}", e.message);
}

#[test]
fn a_root_without_cohorte_or_a_bridge_off_is_not_detected() {
    let s = settings(vec![mapped("a", "ORB", "p1")]);
    let undetected = cohorte_roots(&s, &connections(), |_| Some(ROOT.into()), |_| None);
    let e = check(&s, &undetected, true, &up, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::CohorteNotDetected);
    let roots = roots_of(&s, ROOT);
    let e = check(&s, &roots, false, &up, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::CohorteNotDetected);
}

#[test]
fn a_key_of_two_sites_in_the_root_is_ambiguous() {
    let s = settings(vec![mapped("a", "ORB", "p1"), mapped("b", "ORB", "p2")]);
    let roots = roots_of(&s, ROOT);
    let e = check(&s, &roots, true, &up, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::JiraCohorteAmbiguous);
}

#[test]
fn jira_turned_off_is_the_account_error() {
    let mut s = settings(vec![mapped("a", "ORB", "p1")]);
    s.enabled = false;
    let roots = roots_of(&s, ROOT);
    let e = check(&s, &roots, true, &up, &ticket(A, "ORB-1"), ROOT).unwrap();
    assert_eq!(e.code, ErrorCode::JiraNotConnected);
}
