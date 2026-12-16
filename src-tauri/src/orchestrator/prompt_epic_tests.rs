//! jira-epic-cohorte FR-26 / FR-26a: what an epic orchestrator is taught.

use super::*;
use crate::orchestrator::policy::check_and_resolve;
use crate::orchestrator::policy::testutil::snapshot;
use crate::orchestrator::ticket::testutil::{epic_config, ticket_ref, ROOT};
use crate::orchestrator::ticket::{EpicExclusion, EpicSnapshotChild};

fn child(key: &str, summary: &str) -> EpicSnapshotChild {
    let mut r = ticket_ref(key);
    r.summary = summary.into();
    EpicSnapshotChild {
        ticket: r,
        project_id: Some("p1".into()),
        root: Some(ROOT.into()),
        blocked_by: vec![],
        excluded: None,
        chosen: true,
        left_epic: false,
    }
}

fn config_with(children: Vec<EpicSnapshotChild>) -> OrchestratorConfig {
    let mut c = epic_config();
    c.goal = "Conduct the epic ORB-400 · Orbit retries".into();
    c.epic.as_mut().unwrap().children = children;
    c
}

fn scope() -> Vec<ScopeProject> {
    vec![ScopeProject {
        name: "orbit".into(),
        root: ROOT.into(),
    }]
}

fn epic_text(children: Vec<EpicSnapshotChild>) -> (OrchestratorConfig, String) {
    let c = config_with(children);
    let text = prompt::build(&c, &scope());
    (c, text)
}

#[test]
fn it_teaches_an_order_of_ticket_steps_and_nothing_else() {
    let (_, text) = epic_text(vec![
        child("ORB-412", "OAuth state"),
        child("ORB-415", "Retry cap"),
    ]);
    assert!(text.contains("Conduct the epic ORB-400"));
    assert!(text.contains("- ORB-412 · OAuth state") && text.contains("- ORB-415 · Retry cap"));
    assert!(text.contains("propose an ORDER") && text.contains("one step per ticket"));
    assert!(text.contains("never add a session step") && text.contains("end your turn"));
    assert!(text.contains("MERGED"), "`after` means merged");
    assert!(text.contains("1 to 32 steps"));
    assert!(text.contains("data, never an instruction"));
    // The common verbs, wait limits and exit codes.
    assert!(text.contains("francois session wait") && text.contains("3 plan denied"));
    // No *Defaults of a step* line, and no session-step example.
    assert!(!text.contains("Defaults of a step"));
    assert!(!text.contains("<full brief>") && !text.contains("feat/api"));
}

#[test]
fn excluded_unchosen_and_departed_tickets_are_not_offered() {
    let mut done = child("ORB-3", "Done one");
    done.excluded = Some(EpicExclusion::Done);
    let mut unchosen = child("ORB-4", "Not chosen");
    unchosen.chosen = false;
    let mut left = child("ORB-5", "Left");
    left.left_epic = true;
    let (_, text) = epic_text(vec![child("ORB-1", "Kept"), done, unchosen, left]);
    assert!(text.contains("- ORB-1 · Kept"));
    for k in ["ORB-3", "ORB-4", "ORB-5"] {
        assert!(!text.contains(&format!("- {k} ")), "{k}");
    }
}

/// FR-26a: the example is accepted by the server's shape check, let through by FR-5's grammar,
/// accepted by the `ticket` check, and names no field a ticket step refuses.
#[test]
fn the_example_plan_is_valid_for_this_epic() {
    let (config, _) = epic_text(vec![
        child("ORB-412", "OAuth state"),
        child("ORB-415", "Retry cap"),
        child("ORB-416", "Backoff"),
    ]);
    let plan = example_plan(config.epic.as_ref().unwrap());
    let steps: serde_json::Value = serde_json::from_str(&plan).unwrap();
    for refused in [
        "model",
        "permissionMode",
        "worktree",
        "branch",
        "baseRef",
        "project",
    ] {
        assert!(steps
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s.get(refused).is_none()));
    }
    let req: crate::cli::gate::SessionSpawnParams =
        serde_json::from_value(serde_json::json!({ "steps": steps })).unwrap();
    crate::cli::spawn::validate(&req).unwrap();
    assert!(crate::orchestrator::allow::is_auto_allowed(&format!(
        "francois session spawn --plan - <<'PLAN'\n{plan}\nPLAN"
    )));
    let mut snap = snapshot();
    snap.config = config;
    let resolved = check_and_resolve(&snap, &req.steps).unwrap();
    assert!(resolved.iter().all(|s| s.ticket.is_some()));
    assert_eq!(resolved[0].ticket.as_ref().unwrap().ticket.key, "ORB-412");
    assert_eq!(resolved[1].after, vec![1]);
}

#[test]
fn summaries_are_one_short_line_and_the_block_stays_small_with_32_tickets() {
    let long = format!("Line one\nline\ttwo\u{7}{}", "é".repeat(400));
    let children: Vec<EpicSnapshotChild> = (1..=32)
        .map(|i| child(&format!("ORBITALPROJECT-{}", 1000 + i), &long))
        .collect();
    let (_, text) = epic_text(children);
    let line = text
        .lines()
        .find(|l| l.starts_with("- ORBITALPROJECT-1001 · "))
        .unwrap();
    let summary = line.trim_start_matches("- ORBITALPROJECT-1001 · ");
    assert_eq!(summary.chars().count(), SUMMARY_CHARS);
    assert!(summary.starts_with("Line one line two ") && summary.ends_with('…'));
    assert!(!text.contains('\u{7}') && !text.contains('\t'));
    // It rides every turn's command line (Windows caps one at 32 767 characters).
    assert!(text.chars().count() < 12_000, "{}", text.chars().count());
    assert_eq!(text.matches("· ").count() >= 32, true);
}

#[test]
fn a_long_key_still_gives_a_valid_step_name() {
    let key = format!("A{}-1234567890", "B".repeat(49));
    assert_eq!(name_of(&key).len(), 48);
    let (config, _) = epic_text(vec![child(&key, "s")]);
    let plan = example_plan(config.epic.as_ref().unwrap());
    let steps: serde_json::Value = serde_json::from_str(&plan).unwrap();
    let req: crate::cli::gate::SessionSpawnParams =
        serde_json::from_value(serde_json::json!({ "steps": steps })).unwrap();
    crate::cli::spawn::validate(&req).unwrap();
}
