//! jira-cohorte-bridge JI-10 (FRAN-37): the mirror against the fake `JiraClient`.

use super::*;
use crate::ipc::ErrorCode;
use crate::jira::client::fake::FakeClient;
use crate::jira::client::{Comment, Issue, Status, Transition};
use crate::jira::testutil::Tmp;
use crate::jira::{JiraProjectMapping, JiraWriteKind, StatusCategory, WriteReason};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

const KEY: &str = "ORB-412";
const ID: &str = "10042";
const WORKFLOW: [&str; 7] = [
    "To Do",
    "In Progress",
    "In Review",
    "Acceptance",
    "Done",
    "Won't Do",
    "Blocked",
];

fn status(name: &str) -> Status {
    Status {
        name: name.into(),
        category: StatusCategory::InProgress,
    }
}

/// ORB-412 at `current`, every status of [`WORKFLOW`] but `missing` reachable.
fn jira(current: &str, missing: &[&str]) -> Arc<FakeClient> {
    Arc::new(faked(current, missing))
}

fn faked(current: &str, missing: &[&str]) -> FakeClient {
    let issue = Issue {
        id: ID.into(),
        key: KEY.into(),
        url: String::new(),
        summary: String::new(),
        type_name: "Bug".into(),
        status: status(current),
        priority: None,
        project_key: "ORB".into(),
        reporter: None,
        created_at: None,
        description: Value::Null,
        sprint: None,
        points: None,
        fields: Map::new(),
    };
    let offered = WORKFLOW
        .iter()
        .filter(|n| !missing.contains(n) && **n != current)
        .map(|n| Transition {
            id: format!("to-{n}"),
            name: (*n).into(),
            to: status(n),
        })
        .collect();
    FakeClient {
        issues: HashMap::from([(KEY.to_string(), issue)]),
        transitions: Some(HashMap::from([(ID.to_string(), offered)])),
        ..FakeClient::default()
    }
}

fn settings() -> ConnectionSettings {
    ConnectionSettings {
        mappings: vec![JiraProjectMapping {
            jira_project_key: "ORB".into(),
            project_id: "p1".into(),
            ..JiraProjectMapping::default()
        }],
        ..ConnectionSettings::default()
    }
}

const SITE: &str = "acme.atlassian.net";
/// ORB-412's place in the memory.
const AT: &str = "acme.atlassian.net/ORB-412";

/// FRAN-26's table, saved: every group mirrored, the CP1 plan off, the other posts on.
fn table() -> JiraCohorteTable {
    let mut b = JiraCohorteTable::unsaved("a");
    for m in &mut b.stages {
        m.status = match m.group {
            StageGroup::Intake => None,
            StageGroup::Backlog => Some("To Do".into()),
            StageGroup::Working => Some("In Progress".into()),
            StageGroup::Review => Some("In Review".into()),
            StageGroup::Acceptance => Some("Acceptance".into()),
            StageGroup::Done => Some("Done".into()),
            StageGroup::Rejected => Some("Won't Do".into()),
        };
    }
    b.table_saved = true;
    b
}

fn linked(status: &str) -> Linked {
    Linked {
        site: SITE.into(),
        connection_id: "a".into(),
        key: KEY.into(),
        cohorte_id: "orb-412-oauth-state-retry".into(),
        stage: status.into(),
        group: link::stage_group(status, None),
        pr: None,
        acceptance: None,
        plan: None,
        reason: None,
    }
}

fn memo(group: StageGroup, status: Option<&str>) -> Memory {
    Memory::from([(
        AT.to_string(),
        Memo {
            last_mirrored_status: status.map(str::to_string),
            ..Memo::seen(group)
        },
    )])
}

/// The fake between two passes: nothing else holds it then.
fn edit(c: &mut Arc<FakeClient>) -> &mut FakeClient {
    Arc::get_mut(c).expect("no pass is running")
}

/// One account's part of a pass, over the fake.
fn line(
    client: &Arc<FakeClient>,
    s: ConnectionSettings,
    t: &JiraCohorteTable,
    l: &[Linked],
) -> Line {
    Line {
        connection_id: "a".into(),
        client: Arc::new(client.clone()),
        settings: s,
        table: t.clone(),
        links: l.to_vec(),
    }
}

fn run_one(line: Line, m: &mut Memory) -> Pass {
    run(&[line], m, &mut Resting::new(), 1)
}

fn pass(
    client: &Arc<FakeClient>,
    b: &JiraCohorteTable,
    l: &Linked,
    m: &mut Memory,
) -> Vec<Outcome> {
    run_one(line(client, settings(), b, std::slice::from_ref(l)), m).outcomes
}

fn mapped(project: &str) -> RootMapping {
    RootMapping {
        project: project.into(),
        site: SITE.into(),
        connection_id: "a".into(),
    }
}

fn writes_called(client: &FakeClient) -> Vec<String> {
    client
        .calls()
        .into_iter()
        .filter(|c| c.starts_with("transition ") || c.starts_with("add_comment"))
        .collect()
}

// ---------- FR-16: first sight ----------

#[test]
fn first_sight_records_the_group_without_any_jira_call() {
    let j = jira("To Do", &[]);
    let mut m = Memory::new();
    let out = run_one(
        line(&j, settings(), &table(), &[linked("building")]),
        &mut m,
    );
    assert!(out.outcomes.is_empty() && out.changed && !out.pending);
    assert!(j.calls().is_empty(), "{:?}", j.calls());
    assert_eq!(m[AT], Memo::seen(StageGroup::Working));
}

// ---------- FR-13: many stages, one status = one write ----------

#[test]
fn several_stages_of_one_group_write_once_and_autopilot_rounds_write_nothing() {
    let j = jira("To Do", &[]);
    let b = table();
    let mut m = memo(StageGroup::Backlog, Some("To Do"));
    let out = pass(&j, &b, &linked("framing"), &mut m);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].writes[0].kind, JiraWriteKind::MirrorTransition);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Done);
    assert_eq!(out[0].ticket_id.as_deref(), Some(ID));
    assert_eq!(writes_called(&j), vec!["transition 10042 to-In Progress"]);
    assert_eq!(m[AT].last_mirrored_status.as_deref(), Some("In Progress"));
    // framing → building → checkpoint → building (four autopilot rounds): same group, no call
    let before = j.calls().len();
    for s in ["building", "checkpoint", "building", "building"] {
        assert!(pass(&j, &b, &linked(s), &mut m).is_empty());
    }
    assert_eq!(j.calls().len(), before);
}

#[test]
fn two_groups_mapped_to_one_status_do_not_write_again() {
    let mut b = table();
    for r in &mut b.stages {
        if r.group == StageGroup::Acceptance {
            r.status = Some("In Review".into());
            r.post = Some(false);
        }
    }
    let j = jira("In Review", &[]);
    let mut m = memo(StageGroup::Review, Some("In Review"));
    assert!(pass(&j, &b, &linked("acceptance"), &mut m).is_empty());
    assert!(j.calls().is_empty());
    assert_eq!(m[AT].last_group, StageGroup::Acceptance);
}

// ---------- FR-14: skips, never guessed ----------

#[test]
fn a_status_absent_from_the_workflow_is_skipped_and_the_group_moves_on() {
    let j = jira("In Progress", &["In Review"]);
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let out = pass(&j, &table(), &linked("pr"), &mut m);
    assert_eq!(out[0].writes[0].reason, Some(WriteReason::NotInWorkflow));
    assert!(writes_called(&j).is_empty());
    assert!(!out[0].pending);
    assert_eq!(m[AT].last_group, StageGroup::Review);
    // nothing reached: the mirrored status stays what it was
    assert_eq!(m[AT].last_mirrored_status.as_deref(), Some("In Progress"));
}

#[test]
fn a_ticket_already_in_the_status_is_not_moved() {
    let j = jira("in progress", &[]);
    let mut m = memo(StageGroup::Backlog, None);
    let out = pass(&j, &table(), &linked("framing"), &mut m);
    assert_eq!(out[0].writes[0].reason, Some(WriteReason::Already));
    assert!(writes_called(&j).is_empty());
    assert_eq!(m[AT].last_mirrored_status.as_deref(), Some("In Progress"));
}

#[test]
fn a_group_not_mirrored_moves_on_without_any_call() {
    let mut b = table();
    for r in &mut b.stages {
        if r.group == StageGroup::Review {
            r.status = None;
        }
    }
    let j = jira("In Progress", &[]);
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let mut l = linked("pr");
    l.pr = Some("https://github.com/o/r/pull/9".into());
    assert!(pass(&j, &b, &l, &mut m).is_empty());
    assert!(j.calls().is_empty());
    assert_eq!(m[AT].last_group, StageGroup::Review);
}

// ---------- FR-17: don't fight ----------

#[test]
fn a_manual_move_is_left_alone_until_the_next_group_change() {
    // Mirrored to In Progress; someone moved it to Blocked by hand.
    let j = jira("Blocked", &[]);
    let b = table();
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    for s in ["building", "checkpoint", "building"] {
        assert!(pass(&j, &b, &linked(s), &mut m).is_empty());
    }
    assert!(
        j.calls().is_empty(),
        "no read, no write while the group holds"
    );
    // CP3 ships: the next group change applies as usual (Blocked is in no group).
    let out = pass(&j, &b, &linked("pr"), &mut m);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Done);
    assert_eq!(writes_called(&j), vec!["transition 10042 to-In Review"]);
}

/// jira-tickets §7 *moved* (L8's gate on the live issue's project): a ticket moved since to
/// another project — unmapped, or not the project its cohorte key names — gets no mirror write.
#[test]
fn a_ticket_moved_to_another_project_is_never_written() {
    for moved_to in ["DOC", "FRAN"] {
        let mut j = jira("In Progress", &[]);
        edit(&mut j).issues.get_mut(KEY).unwrap().project_key = moved_to.into();
        let mut s = settings();
        s.mappings.push(JiraProjectMapping {
            jira_project_key: "FRAN".into(),
            project_id: "p2".into(),
            ..JiraProjectMapping::default()
        });
        let mut l = linked("pr");
        l.pr = Some("https://x/pr/1".into());
        let mut m = memo(StageGroup::Working, Some("In Progress"));
        let out = run_one(line(&j, s, &table(), &[l]), &mut m).outcomes;
        assert!(writes_called(&j).is_empty(), "{moved_to}");
        assert_eq!(out[0].writes[0].reason, Some(WriteReason::NotMapped));
        assert!(!out[0].pending);
        assert_eq!(m[AT].last_group, StageGroup::Review, "the group moves on");
    }
}

#[test]
fn a_ticket_moved_ahead_by_hand_is_never_moved_back() {
    // Someone moved it to Done in Jira while cohorte is still at review.
    let j = jira("Done", &[]);
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let out = pass(&j, &table(), &linked("pr"), &mut m);
    assert_eq!(out[0].writes[0].reason, Some(WriteReason::Backward));
    assert!(writes_called(&j).is_empty());
    assert_eq!(m[AT].last_group, StageGroup::Review);
}

// ---------- FR-16: start-up reconciliation, forward only ----------

#[test]
fn startup_catches_up_once_to_the_current_group_only() {
    // Francois was closed from backlog to pr: one write, straight to In Review.
    let j = jira("To Do", &[]);
    let mut m = memo(StageGroup::Backlog, Some("To Do"));
    let out = pass(&j, &table(), &linked("pr"), &mut m);
    assert_eq!(out.len(), 1);
    assert_eq!(writes_called(&j), vec!["transition 10042 to-In Review"]);
}

#[test]
fn startup_reconciliation_never_moves_a_ticket_backward() {
    // The memory says acceptance; cohorte is back at building (CP4 not-quite) and Jira sits at
    // Acceptance: the catch-up does not pull Jira back to In Progress.
    let j = jira("Acceptance", &[]);
    let mut m = memo(StageGroup::Acceptance, Some("Acceptance"));
    let out = pass(&j, &table(), &linked("building"), &mut m);
    assert_eq!(out[0].writes[0].reason, Some(WriteReason::Backward));
    assert!(writes_called(&j).is_empty());
    assert_eq!(m[AT].last_group, StageGroup::Working);
}

#[test]
fn the_memory_round_trips_and_a_bad_file_is_an_empty_memory() {
    let dir = Tmp::new();
    let dir = dir.path();
    assert!(load_memory(dir, None).is_empty());
    let m = memo(StageGroup::Review, Some("In Review"));
    save_memory(dir, &m).unwrap();
    assert_eq!(load_memory(dir, None), m);
    assert_eq!(load_memory(dir, Some("other.atlassian.net")), m);
    let raw: Value =
        serde_json::from_slice(&std::fs::read(dir.join(MEMORY_FILE)).unwrap()).unwrap();
    assert_eq!(
        raw,
        json!({"tickets": {"acme.atlassian.net/ORB-412": {"lastGroup": "review", "lastMirroredStatus": "In Review"}}})
    );
    save_memory(dir, &Memory::new()).unwrap();
    assert!(load_memory(dir, None).is_empty());
}

/// jira-multi-account FR-50: the memory of an older version keeps what it knows, under its site.
#[test]
fn memory_migration_writes_nothing() {
    let dir = Tmp::new();
    let review = Memo {
        last_mirrored_status: Some("In Review".into()),
        issue_id: Some(ID.into()),
        ..Memo::seen(StageGroup::Review)
    };
    let mut older = Memory::from([
        (KEY.to_string(), review.clone()),
        // This build had written it before the older one ran again: the later word wins.
        (AT.to_string(), Memo::seen(StageGroup::Working)),
        (
            "client-b.atlassian.net/ORB-412".into(),
            Memo::seen(StageGroup::Backlog),
        ),
    ]);
    save_memory(dir.path(), &older).unwrap();

    // Nobody to say whose it is: kept, and the ticket is first seen — which never writes.
    assert_eq!(load_memory(dir.path(), None), older);

    let mut m = load_memory(dir.path(), Some(SITE));
    older.remove(KEY);
    older.insert(AT.into(), review);
    assert_eq!(m, older);
    // The stage has not changed: nothing is read or written in Jira, not even after a restart.
    let j = jira("In Review", &[]);
    for _ in 0..2 {
        assert!(pass(&j, &table(), &linked("pr"), &mut m).is_empty());
    }
    // And "many stages, one status" still knows what was mirrored.
    let mut same_status = table();
    for r in &mut same_status.stages {
        if r.group == StageGroup::Acceptance {
            r.status = Some("in review".into());
        }
    }
    assert!(pass(&j, &same_status, &linked("acceptance"), &mut m).is_empty());
    assert!(j.calls().is_empty(), "{:?}", j.calls());
}

// ---------- links ----------

fn ticket(id: &str, title: &str, status: &str) -> crate::cohorte::Ticket {
    crate::cohorte::parse_ticket(&json!({"id": id, "title": title, "status": status,
        "updated": "2026-12-10T10:00:00.000Z", "pr": "https://github.com/o/r/pull/9",
        "acceptance": {"summary": "Logins survive a restart."}}))
    .unwrap()
}

fn view(tickets: Vec<crate::cohorte::Ticket>, features: Vec<Value>) -> crate::cohorte::RootView {
    let features: HashMap<String, crate::cohorte::Feature> = features
        .iter()
        .map(|f| {
            let f = crate::cohorte::parse_feature(f).unwrap();
            (f.ticket_id.clone(), f)
        })
        .collect();
    crate::cohorte::RootView {
        root: "/orbit".into(),
        version: Some("4.2.0".into()),
        phases: features
            .iter()
            .map(|(k, f)| (k.clone(), f.phase.clone()))
            .collect(),
        tickets,
        features,
        snapshotted: true,
    }
}

#[test]
fn an_unlinked_cohorte_ticket_triggers_no_jira_call() {
    let v = view(
        vec![
            ticket("orb-412-oauth", "OAuth without the key", "pr"),
            ticket("abc-7-x", "ABC-7 x", "pr"),
        ],
        vec![],
    );
    // a title without the key, and a project that is not mapped: neither is linked
    assert!(linked_tickets(&v, &[mapped("ORB")]).is_empty());
    assert!(linked_tickets(&v, &[]).is_empty());
    let j = jira("To Do", &[]);
    let mut m = Memory::new();
    let out = run_one(line(&j, settings(), &table(), &[]), &mut m);
    assert!(out.outcomes.is_empty() && !out.changed && j.calls().is_empty());
}

#[test]
fn linked_tickets_carry_their_group_and_the_post_sources() {
    let v = view(
        vec![
            ticket(
                "orb-412-oauth-state-retry",
                "ORB-412 OAuth state retry",
                "backlog",
            ),
            ticket("orb-9-old", "ORB-9 old", "pr"),
        ],
        vec![
            json!({"id": "orb-412-oauth-state-retry", "ticketId": "orb-412-oauth-state-retry",
                "phase": "abandoned", "plan": {"summary": "Retry the state."},
                "decisions": [{"stage": "cp1", "question": "Abandon the feature", "chosen": "abandon",
                    "by": "human", "rationale": "typed at a terminal: duplicate of ORB-9"}]}),
        ],
    );
    let got = linked_tickets(&v, &[mapped("ORB")]);
    assert_eq!(got.len(), 2);
    let a = got.iter().find(|l| l.key == "ORB-412").unwrap();
    assert_eq!(a.group, StageGroup::Rejected);
    assert_eq!(a.stage, "abandoned");
    assert_eq!(a.plan.as_deref(), Some("Retry the state."));
    assert_eq!(a.reason.as_deref(), Some("duplicate of ORB-9"));
    assert_eq!(a.acceptance.as_deref(), Some("Logins survive a restart."));
    let b = got.iter().find(|l| l.key == "ORB-9").unwrap();
    assert_eq!(
        (b.group, b.pr.as_deref()),
        (StageGroup::Review, Some("https://github.com/o/r/pull/9"))
    );
}

/// jira-epic-cohorte §5 (study §11.4): on the real CLI the ticket's `pr` is `#1` and the feature's
/// is an object. The link — and the Review comment written to Jira — is the feature's url.
#[test]
fn the_pr_link_is_the_features_url_not_the_tickets_number() {
    let doc: Value = serde_json::from_str(include_str!(
        "../cohorte/fixtures/v4.2.0/status-pr-open.json"
    ))
    .unwrap();
    let mut t = doc["ticket"].clone();
    t["id"] = json!("orb-1-login");
    t["title"] = json!("ORB-1 Login");
    assert_eq!(t["pr"], "#1");
    let mut f = doc["feature"].clone();
    f["ticketId"] = t["id"].clone();
    let v = view(vec![crate::cohorte::parse_ticket(&t).unwrap()], vec![f]);
    let l = linked_tickets(&v, &[mapped("ORB")]).remove(0);
    let url = "https://github.com/acme/cohorte-probe/pull/1";
    assert_eq!(l.pr.as_deref(), Some(url));
    assert_eq!(
        comment_for(&table(), &l).unwrap(),
        format!("cohorte · pr\n\nPull request: {url}")
    );
}

#[test]
fn an_abandon_without_words_has_no_reason() {
    let f = crate::cohorte::parse_feature(&json!({"id": "a", "phase": "abandoned",
        "decisions": [{"chosen": "abandon", "rationale": "in cohorte ui"}]}))
    .unwrap();
    assert_eq!(abandon_reason(&f), None);
}

// ---------- FR-15: comments ----------

#[test]
fn review_posts_the_pr_link_once_even_from_two_machines() {
    let mut j = jira("In Progress", &[]);
    let mut l = linked("pr");
    l.pr = Some("https://github.com/o/r/pull/9".into());
    let body = comment_for(&table(), &l).unwrap();
    assert_eq!(
        body,
        "cohorte · pr\n\nPull request: https://github.com/o/r/pull/9"
    );
    // the other machine already posted it
    edit(&mut j).comments.insert(
        ID.into(),
        vec![Comment {
            id: "1".into(),
            author: "a".into(),
            author_id: None,
            created_at: 1,
            body: crate::jira::rest::text_to_adf(&body),
        }],
    );
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let out = pass(&j, &table(), &l, &mut m);
    assert_eq!(out[0].writes.len(), 2);
    assert_eq!(out[0].writes[1].kind, JiraWriteKind::MirrorComment);
    assert_eq!(out[0].writes[1].reason, Some(WriteReason::Already));
    assert_eq!(writes_called(&j), vec!["transition 10042 to-In Review"]);
}

#[test]
fn a_comment_without_a_source_or_switched_off_is_not_posted() {
    let b = table();
    assert_eq!(
        comment_for(&b, &linked("pr")),
        None,
        "no PR link, nothing made up"
    );
    let mut l = linked("acceptance");
    l.acceptance = Some("Logins survive a restart.".into());
    assert_eq!(
        comment_for(&b, &l).as_deref(),
        Some("cohorte · acceptance\n\nLogins survive a restart.")
    );
    // CP1 plan: off by default
    let mut w = linked("framing");
    w.plan = Some("plan".into());
    assert_eq!(comment_for(&b, &w), None);
    let mut on = table();
    for r in &mut on.stages {
        if r.group == StageGroup::Working {
            r.post = Some(true);
        }
    }
    w.plan = Some("é".repeat(PLAN_MAX_BYTES));
    let body = comment_for(&on, &w).unwrap();
    assert!(body.starts_with("cohorte · framing\n\n"));
    assert!(body.len() <= PLAN_MAX_BYTES + "cohorte · framing\n\n".len());
}

// ---------- Jira unreachable: queued, replayed ----------

#[test]
fn jira_unreachable_keeps_the_change_queued_and_replays_it_once_back() {
    let mut j = jira("In Progress", &[]);
    edit(&mut j).issue_error = Some(AppError::new(ErrorCode::JiraUnreachable, "offline"));
    let b = table();
    let mut l = linked("pr");
    l.pr = Some("https://x/pr/1".into());
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let out = pass(&j, &b, &l, &mut m);
    assert!(out[0].pending);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Failed);
    assert_eq!(m[AT].last_group, StageGroup::Working, "not advanced");
    // back online: the same change, once
    edit(&mut j).issue_error = None;
    let out = pass(&j, &b, &l, &mut m);
    assert!(!out[0].pending);
    assert_eq!(
        writes_called(&j),
        vec!["transition 10042 to-In Review", "add_comment 10042"]
    );
    assert!(pass(&j, &b, &l, &mut m).is_empty());
}

#[test]
fn a_failed_comment_is_retried_without_moving_the_ticket_twice() {
    let mut j = jira("In Progress", &[]);
    edit(&mut j).comment_error = Some(AppError::new(ErrorCode::JiraUnreachable, "offline"));
    let mut l = linked("pr");
    l.pr = Some("https://x/pr/1".into());
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let out = pass(&j, &table(), &l, &mut m);
    assert!(out[0].pending);
    // the transition went through and is remembered; only the comment is owed
    assert_eq!(m[AT].last_group, StageGroup::Review);
    assert_eq!(m[AT].last_mirrored_status.as_deref(), Some("In Review"));
    assert!(m[AT].comment_owed);
    edit(&mut j).issues.get_mut(KEY).unwrap().status = status("In Review");
    edit(&mut j).comment_error = None;
    let out = pass(&j, &table(), &l, &mut m);
    assert_eq!(out[0].writes.len(), 1);
    assert_eq!(out[0].writes[0].kind, JiraWriteKind::MirrorComment);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Done);
    assert_eq!(
        writes_called(&j)
            .iter()
            .filter(|c| c.starts_with("transition"))
            .count(),
        1
    );
    assert!(pass(&j, &table(), &l, &mut m).is_empty());
}

/// Review N1 (FR-17): the transition went through, the comment hit an unreachable Jira, and a
/// person moved the ticket by hand before the retry — the retry posts the comment and never
/// moves the ticket back.
#[test]
fn a_comment_retry_never_undoes_a_manual_move() {
    let mut j = jira("In Progress", &[]);
    edit(&mut j).comment_error = Some(AppError::new(ErrorCode::JiraUnreachable, "offline"));
    let mut l = linked("pr");
    l.pr = Some("https://x/pr/1".into());
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    assert!(pass(&j, &table(), &l, &mut m)[0].pending);
    // someone moves it to Blocked; Jira is back
    edit(&mut j).issues.get_mut(KEY).unwrap().status = status("Blocked");
    edit(&mut j).comment_error = None;
    let out = pass(&j, &table(), &l, &mut m);
    assert_eq!(out[0].writes.len(), 1);
    assert_eq!(out[0].writes[0].kind, JiraWriteKind::MirrorComment);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Done);
    assert_eq!(
        writes_called(&j)
            .iter()
            .filter(|c| c.starts_with("transition"))
            .count(),
        1,
        "the manual move to Blocked stands"
    );
}

/// Review N2 (FR-17): one status may sit on an early and a late group (a team without
/// *Won't Do* maps rejected → To Do). Shared, it is not "ahead" — a ticket at To Do still moves
/// forward into working.
#[test]
fn a_status_shared_by_an_early_and_a_late_group_does_not_block_forward_moves() {
    let mut b = table();
    for st in &mut b.stages {
        if st.group == StageGroup::Rejected {
            st.status = Some("To Do".into());
        }
    }
    assert!(!is_ahead(&b, "To Do", StageGroup::Working));
    assert!(is_ahead(&b, "Done", StageGroup::Working));
    let j = jira("To Do", &[]);
    let mut m = memo(StageGroup::Backlog, Some("To Do"));
    let out = pass(&j, &b, &linked("building"), &mut m);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Done);
    assert_eq!(writes_called(&j), vec!["transition 10042 to-In Progress"]);
}

// ---------- FR-11: the subscription ----------

#[test]
fn only_document_events_name_a_root_to_mirror() {
    for t in [
        "snapshot",
        "ticket.changed",
        "ticket.removed",
        "feature.changed",
    ] {
        assert_eq!(
            root_of_event(&json!({"type": t, "root": "/orbit"}).to_string()).as_deref(),
            Some("/orbit")
        );
    }
    for t in [
        "health.changed",
        "poll.error",
        "detection",
        "confirm.output",
    ] {
        assert_eq!(
            root_of_event(&json!({"type": t, "root": "/orbit"}).to_string()),
            None
        );
    }
    assert_eq!(root_of_event("not json"), None);
}

#[test]
fn the_mirror_event_is_tagged_mirror() {
    let v = serde_json::to_value(crate::jira::JiraEvent::Mirror {
        ticket: crate::jira::TicketIdentity::new(Some("acme.atlassian.net"), ID),
        group: StageGroup::Review,
        writes: vec![],
    })
    .unwrap();
    assert_eq!(
        v,
        json!({"type": "mirror", "site": "acme.atlassian.net", "ticketId": ID, "group": "review", "writes": []})
    );
}

// ---------- writes.rs: the mirror's two writes ----------

/// ORB-412 (id 10042) at `current`, offering `offered` (transition ids `to-<name>`).
fn writes_fake(current: &str, offered: &[&str]) -> FakeClient {
    let mut f = faked(current, &WORKFLOW);
    f.transitions = Some(HashMap::from([(
        ID.to_string(),
        offered
            .iter()
            .map(|n| Transition {
                id: format!("to-{n}"),
                name: (*n).into(),
                to: status(n),
            })
            .collect(),
    )]));
    f
}

// ---------- JI-10: the mirror's writes ----------

#[test]
fn a_mirror_transition_skips_equal_ahead_and_missing_and_never_guesses() {
    let f = writes_fake("In Review", &["Done", "In Progress"]);
    let r = writes::mirror_transition(&f, "10042", "in review", "In Review", false, 1);
    assert_eq!(r.reason, Some(WriteReason::Already));
    let r = writes::mirror_transition(&f, "10042", "Done", "In Progress", true, 1);
    assert_eq!(
        (r.outcome, r.reason),
        (WriteOutcome::Skipped, Some(WriteReason::Backward))
    );
    assert!(f.calls().is_empty(), "{:?}", f.calls());
    let r = writes::mirror_transition(&f, "10042", "In Review", "Acceptance", false, 1);
    assert_eq!(r.reason, Some(WriteReason::NotInWorkflow));
    assert_eq!(f.calls(), vec!["transitions 10042"]);
}

#[test]
fn a_mirror_transition_posts_the_matched_transition_id() {
    let f = writes_fake("In Progress", &["In Review"]);
    let r = writes::mirror_transition(&f, "10042", "In Progress", "in review", false, 7);
    assert_eq!(r.outcome, WriteOutcome::Done);
    assert_eq!(r.kind, JiraWriteKind::MirrorTransition);
    assert_eq!(
        f.calls(),
        vec!["transitions 10042", "transition 10042 to-In Review"]
    );
    assert_eq!(
        serde_json::to_value(&r).unwrap()["kind"],
        serde_json::json!("mirrorTransition")
    );
}

#[test]
fn a_mirror_comment_already_on_the_issue_is_not_posted_twice() {
    let body = "cohorte · pr\n\nPull request: https://github.com/o/r/pull/9";
    let mut f = writes_fake("In Review", &[]);
    f.comments.insert(
        "10042".into(),
        vec![Comment {
            id: "1".into(),
            author: "me".into(),
            author_id: None,
            created_at: 1,
            // what the REST client posted for the same text, read back as ADF
            body: crate::jira::rest::text_to_adf(body),
        }],
    );
    let r = writes::mirror_comment(&f, "10042", body, 3);
    assert_eq!(
        (r.outcome, r.reason, r.kind),
        (
            WriteOutcome::Skipped,
            Some(WriteReason::Already),
            JiraWriteKind::MirrorComment
        )
    );
    assert!(!f.calls().iter().any(|c| c.starts_with("add_comment")));
    let r = writes::mirror_comment(&f, "10042", "cohorte · pr\n\nPull request: https://x/2", 3);
    assert_eq!(r.outcome, WriteOutcome::Done);
    assert_eq!(f.calls().last().unwrap(), "add_comment 10042");
}

#[test]
fn a_failed_mirror_comment_names_its_kind() {
    let f = FakeClient {
        comment_error: Some(AppError::new(ErrorCode::Internal, "boom")),
        ..writes_fake("x", &[])
    };
    let r = writes::mirror_comment(&f, "10042", "cohorte · pr", 1);
    assert_eq!(r.outcome, WriteOutcome::Failed);
    assert_eq!(
        r.error.unwrap().detail.unwrap()["kind"],
        serde_json::json!("mirrorComment")
    );
}

// ---------- cohorte's documents: the acceptance note (FR-15) ----------

/// jira-cohorte-bridge FR-15, pinned against cohorte 4.2.0's `flow.onAcceptanceEnd`: the
/// acceptance note is the ticket's `acceptance.summary` (with `changes`, `howToTest`, …).
#[test]
fn a_ticket_keeps_its_acceptance_note_summary_off_the_wire() {
    let t = crate::cohorte::parse_ticket(&serde_json::json!({"id":"orb-412-x","title":"ORB-412 x","status":"acceptance",
        "acceptance":{"summary":"  Logins survive a restart. ","changes":["a"],"howToTest":["b"],"at":"2026-12-11T10:00:00.000Z"}}))
    .unwrap();
    assert_eq!(t.acceptance.as_deref(), Some("Logins survive a restart."));
    assert!(serde_json::to_value(&t)
        .unwrap()
        .get("acceptance")
        .is_none());
    for bare in [
        serde_json::json!({"id":"a","title":"t","status":"pr"}),
        serde_json::json!({"id":"a","title":"t","status":"pr","acceptance":{"summary":""}}),
        serde_json::json!({"id":"a","title":"t","status":"pr","acceptance":"text"}),
    ] {
        assert_eq!(
            crate::cohorte::parse_ticket(&bare).unwrap().acceptance,
            None
        );
    }
}

// ---------- failures: only an unreachable Jira is queued (§7) ----------

#[test]
fn a_deleted_ticket_is_recorded_failed_once_and_not_replayed() {
    let mut j = jira("In Progress", &[]);
    edit(&mut j).issue_error = Some(AppError::new(ErrorCode::JiraTicketNotFound, "gone"));
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    m.get_mut(AT).unwrap().issue_id = Some(ID.into());
    let out = pass(&j, &table(), &linked("pr"), &mut m);
    assert!(!out[0].pending);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Failed);
    assert_eq!(
        out[0].ticket_id.as_deref(),
        Some(ID),
        "the remembered id carries the failure"
    );
    assert_eq!(m[AT].last_group, StageGroup::Review, "the mirror moves on");
    let n = j.calls().len();
    assert!(pass(&j, &table(), &linked("pr"), &mut m).is_empty());
    assert_eq!(j.calls().len(), n);
}

#[test]
fn a_refused_transition_is_recorded_failed_and_not_replayed() {
    let mut j = jira("In Progress", &[]);
    edit(&mut j).transition_error = Some(AppError::new(
        ErrorCode::JiraWriteFailed,
        "a field is required",
    ));
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    let out = pass(&j, &table(), &linked("pr"), &mut m);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Failed);
    assert!(!out[0].pending);
    assert_eq!(m[AT].last_group, StageGroup::Review);
    assert_eq!(m[AT].last_mirrored_status.as_deref(), Some("In Progress"));
    assert_eq!(m[AT].issue_id.as_deref(), Some(ID));
}

#[test]
fn an_unreachable_jira_still_reports_on_a_known_issue_id() {
    let mut j = jira("In Progress", &[]);
    edit(&mut j).issue_error = Some(AppError::new(ErrorCode::JiraNotConnected, "signed out"));
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    m.get_mut(AT).unwrap().issue_id = Some(ID.into());
    let out = pass(&j, &table(), &linked("pr"), &mut m);
    assert!(out[0].pending);
    assert_eq!(out[0].ticket_id.as_deref(), Some(ID));
    assert_eq!(m[AT].last_group, StageGroup::Working);
}

// ---------- an owed comment: the source appears after the group was entered ----------

#[test]
fn the_cp1_plan_written_after_take_is_posted_once_when_it_appears() {
    let mut b = table();
    for r in &mut b.stages {
        if r.group == StageGroup::Working {
            r.post = Some(true);
        }
    }
    let j = jira("To Do", &[]);
    let mut m = memo(StageGroup::Backlog, Some("To Do"));
    // take → framing: no plan yet — the transition, and the comment owed
    let out = pass(&j, &b, &linked("framing"), &mut m);
    assert_eq!(out[0].writes.len(), 1);
    assert!(m[AT].comment_owed);
    // a round with still no plan: silent
    let n = j.calls().len();
    assert!(pass(&j, &b, &linked("framing"), &mut m).is_empty());
    assert_eq!(j.calls().len(), n);
    // the lead wrote the plan: posted, once
    let mut l = linked("checkpoint");
    l.plan = Some("Retry the OAuth state once.".into());
    let out = pass(&j, &b, &l, &mut m);
    assert_eq!(out[0].writes.len(), 1);
    assert_eq!(out[0].writes[0].kind, JiraWriteKind::MirrorComment);
    assert_eq!(out[0].writes[0].outcome, WriteOutcome::Done);
    assert!(!m[AT].comment_owed);
    assert!(pass(&j, &b, &l, &mut m).is_empty());
    assert_eq!(
        writes_called(&j),
        vec!["transition 10042 to-In Progress", "add_comment 10042"]
    );
    assert_eq!(
        j.comment_bodies.lock().unwrap()[0],
        "cohorte · checkpoint\n\nRetry the OAuth state once."
    );
}

#[test]
fn a_pr_link_one_poll_late_is_still_posted() {
    let j = jira("In Progress", &[]);
    let mut m = memo(StageGroup::Working, Some("In Progress"));
    pass(&j, &table(), &linked("pr"), &mut m);
    assert!(m[AT].comment_owed);
    let mut l = linked("pr");
    l.pr = Some("https://github.com/o/r/pull/9".into());
    pass(&j, &table(), &l, &mut m);
    assert_eq!(
        writes_called(&j),
        vec!["transition 10042 to-In Review", "add_comment 10042"]
    );
}

#[test]
fn a_memo_without_the_new_fields_still_reads() {
    let m: Memo = serde_json::from_value(json!({"lastGroup": "working"})).unwrap();
    assert_eq!(m, Memo::seen(StageGroup::Working));
}

#[path = "mirror_accounts_tests.rs"]
mod accounts;
