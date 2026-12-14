//! jira-cohorte-bridge FR-20 (JI-11): the CP4 watch, against the fake client.

use super::*;
use crate::ipc::{AppError, ErrorCode};
use crate::jira::bridge::{JiraCohorteSettings, JiraCohorteTable, StageGroup};
use crate::jira::client::fake::FakeClient;
use crate::jira::client::{ChangelogEntry, Comment, Issue, Status};
use crate::jira::{StatusCategory, UserRef};
use serde_json::{json, Value};
use std::collections::HashMap;

const KEY: &str = "ORB-412";
const ID: &str = "10042";
const SITE: &str = "acme.atlassian.net";
const SINCE: i64 = 1_000_000;

fn user(id: &str, name: &str) -> UserRef {
    UserRef {
        account_id: id.into(),
        display_name: name.into(),
    }
}

fn lea() -> UserRef {
    user("acc-lea", "Léa M.")
}

fn me() -> UserRef {
    user("acc-me", "Antoine G.")
}

fn issue(status: &str, category: StatusCategory) -> Issue {
    Issue {
        id: ID.into(),
        key: KEY.into(),
        url: String::new(),
        summary: "OAuth state lost".into(),
        type_name: "Bug".into(),
        status: Status {
            name: status.into(),
            category,
        },
        priority: None,
        project_key: "ORB".into(),
        reporter: Some(lea()),
        created_at: None,
        description: Value::Null,
        sprint: None,
        points: None,
        fields: serde_json::Map::new(),
    }
}

fn moved(at: i64, from: &str, to: &str, by: Option<UserRef>) -> ChangelogEntry {
    ChangelogEntry {
        at,
        field: "status".into(),
        from: Some(from.into()),
        to: Some(to.into()),
        author: by,
    }
}

fn comment(at: i64, by: &UserRef, text: &str) -> Comment {
    Comment {
        id: at.to_string(),
        author: by.display_name.clone(),
        author_id: Some(by.account_id.clone()),
        created_at: at,
        body: json!({"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]}),
    }
}

fn watched() -> Watched {
    Watched {
        site: SITE.into(),
        connection_id: "a".into(),
        key: KEY.into(),
        cohorte_id: "orb-412-oauth-state-retry".into(),
        root: "/w/orbit".into(),
        since: SINCE,
    }
}

fn fake(current: &str, category: StatusCategory, log: Vec<ChangelogEntry>) -> FakeClient {
    let mut issues = HashMap::new();
    issues.insert(KEY.to_string(), issue(current, category));
    let mut changelog = HashMap::new();
    changelog.insert(ID.to_string(), log);
    FakeClient {
        issues,
        changelog,
        ..FakeClient::default()
    }
}

/// The saved table maps acceptance to *Acceptance* (the mirror's own move lands there).
fn bridge() -> JiraCohorteSettings {
    let mut t = JiraCohorteTable::unsaved("a");
    for s in &mut t.stages {
        s.status = match s.group {
            StageGroup::Backlog => Some("To Do".into()),
            StageGroup::Working => Some("In Progress".into()),
            StageGroup::Review => Some("In Review".into()),
            StageGroup::Acceptance => Some("Acceptance".into()),
            StageGroup::Done => Some("Done".into()),
            _ => None,
        };
    }
    JiraCohorteSettings {
        tables: vec![t],
        ..JiraCohorteSettings::default()
    }
}

/// The fake between two passes: nothing else holds it then.
fn edit(c: &mut Arc<FakeClient>) -> &mut FakeClient {
    Arc::get_mut(c).expect("no pass is running")
}

/// One pass over one account's tickets, as the app makes it.
fn pass(
    w: &mut Watch,
    c: &Arc<FakeClient>,
    list: &[Watched],
    bridge: &JiraCohorteSettings,
    now: i64,
    hidden: bool,
) -> Vec<Cp4State> {
    let acceptance = bridge.table("a");
    let line = Line {
        connection_id: "a".into(),
        token_saved_at: None,
        client: Arc::new(c.clone()),
        acceptance: acceptance
            .status_for(StageGroup::Acceptance)
            .map(str::to_string),
        watched: list.to_vec(),
    };
    super::pass(w, &[line], watch_on(true, bridge), now, hidden)
}

fn read(c: &FakeClient) -> Cp4State {
    poll(
        c,
        &watched(),
        bridge().table("a").status_for(StageGroup::Acceptance),
    )
    .unwrap()
}

// ---------- derive: who moved it, to what ----------

#[test]
fn the_reporter_moving_it_to_done_is_an_ok_proposal_with_her_latest_comment() {
    let mut c = fake(
        "Done",
        StatusCategory::Done,
        vec![
            moved(SINCE + 10, "In Review", "Acceptance", Some(me())),
            moved(SINCE + 50, "Acceptance", "Done", Some(lea())),
        ],
    );
    c.comments.insert(
        ID.into(),
        vec![
            comment(SINCE - 5, &lea(), "before acceptance — not hers to attach"),
            comment(SINCE + 40, &lea(), "first"),
            comment(SINCE + 45, &me(), "mine"),
            comment(SINCE + 49, &lea(), "Works for me, thanks!"),
        ],
    );
    let s = read(&c);
    let p = s.proposal.expect("a proposal");
    assert_eq!(p.verdict, Verdict::Ok);
    assert_eq!(
        (p.ticket_id.as_str(), p.key.as_str(), p.moved_to.as_str()),
        (ID, KEY, "Done")
    );
    assert_eq!(p.cohorte_id, "orb-412-oauth-state-retry");
    assert_eq!(p.root, "/w/orbit");
    assert_eq!(p.by, lea());
    assert_eq!(p.at, SINCE + 50);
    let comment = p.comment.unwrap();
    assert_eq!(comment.body, "Works for me, thanks!");
    assert_eq!(comment.at, SINCE + 49);
    assert!(s.other_move.is_none());
    // the watch reads, never writes
    assert!(c
        .calls()
        .iter()
        .all(|call| ["issue ", "changelog ", "comments "]
            .iter()
            .any(|p| call.starts_with(p))));
}

#[test]
fn the_reporter_reopening_it_is_a_not_quite_proposal() {
    for (status, category) in [
        ("To Do", StatusCategory::Todo),
        ("In Progress", StatusCategory::InProgress),
    ] {
        let c = fake(
            status,
            category,
            vec![moved(SINCE + 50, "Acceptance", status, Some(lea()))],
        );
        let p = read(&c).proposal.expect(status);
        assert_eq!(p.verdict, Verdict::NotQuite, "{status}");
        assert_eq!(p.moved_to, status);
        assert!(p.comment.is_none());
    }
}

#[test]
fn a_move_by_anyone_else_is_no_proposal_only_a_note() {
    let c = fake(
        "Done",
        StatusCategory::Done,
        vec![moved(SINCE + 50, "Acceptance", "Done", Some(me()))],
    );
    let s = read(&c);
    assert!(s.proposal.is_none());
    let other = s.other_move.expect("the tab notes it");
    assert_eq!(other.moved_to, "Done");
    assert_eq!(other.by, me());
    assert_eq!(other.at, SINCE + 50);
}

/// The mirror's own transition into the acceptance status lands in the changelog after
/// acceptance began, authored by the user — never a `not-quite`, even when the user is the
/// reporter, and never a "not the requester" note.
#[test]
fn the_mirrors_own_move_into_acceptance_is_neither_a_proposal_nor_a_note() {
    for author in [me(), lea()] {
        let c = fake(
            "Acceptance",
            StatusCategory::InProgress,
            vec![moved(SINCE + 10, "In Review", "Acceptance", Some(author))],
        );
        let s = read(&c);
        assert!(s.proposal.is_none() && s.other_move.is_none());
    }
}

#[test]
fn nothing_moved_since_acceptance_began_is_nothing() {
    // before `since` (the fake filters like the REST client), a non-status field, no author
    for log in [
        vec![moved(SINCE - 1, "Acceptance", "Done", Some(lea()))],
        vec![ChangelogEntry {
            field: "assignee".into(),
            ..moved(SINCE + 5, "a", "b", Some(lea()))
        }],
        vec![moved(SINCE + 5, "Acceptance", "Done", None)],
    ] {
        let c = fake("Done", StatusCategory::Done, log);
        let s = read(&c);
        assert!(s.proposal.is_none() && s.other_move.is_none());
    }
}

/// The latest move is the one that counts, and only while Jira still sits where it put it.
#[test]
fn only_the_latest_status_move_counts_and_only_while_it_holds() {
    let c = fake(
        "Done",
        StatusCategory::Done,
        vec![
            moved(SINCE + 10, "Acceptance", "To Do", Some(lea())),
            moved(SINCE + 20, "To Do", "Done", Some(lea())),
        ],
    );
    assert_eq!(read(&c).proposal.unwrap().verdict, Verdict::Ok);
    // the changelog and the issue disagree (read mid-move): no guess
    let c = fake(
        "In Review",
        StatusCategory::InProgress,
        vec![moved(SINCE + 20, "Acceptance", "Done", Some(lea()))],
    );
    assert!(read(&c).proposal.is_none());
}

#[test]
fn a_ticket_without_a_reporter_never_yields_a_proposal() {
    let mut c = fake(
        "Done",
        StatusCategory::Done,
        vec![moved(SINCE + 50, "Acceptance", "Done", Some(lea()))],
    );
    c.issues.get_mut(KEY).unwrap().reporter = None;
    let s = read(&c);
    assert!(s.proposal.is_none());
    assert!(s.other_move.is_some());
}

// ---------- the watch: once per change, only in acceptance ----------

fn done_by_lea() -> Arc<FakeClient> {
    Arc::new(done())
}

fn done() -> FakeClient {
    fake(
        "Done",
        StatusCategory::Done,
        vec![moved(SINCE + 50, "Acceptance", "Done", Some(lea()))],
    )
}

fn run(w: &mut Watch, c: &Arc<FakeClient>, list: &[Watched], now: i64) -> Vec<Cp4State> {
    pass(w, c, list, &bridge(), now, false)
}

#[test]
fn a_proposal_is_emitted_once_per_change_never_per_poll() {
    let c = done_by_lea();
    let mut w = Watch::default();
    let first = run(&mut w, &c, &[watched()], 0);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].proposal.as_ref().unwrap().verdict, Verdict::Ok);
    // not due yet: no call at all
    let calls = c.calls().len();
    assert!(run(&mut w, &c, &[watched()], POLL_MS - 1).is_empty());
    assert_eq!(c.calls().len(), calls);
    // due, same reading: polled, nothing emitted
    for i in 1..5 {
        assert!(run(&mut w, &c, &[watched()], POLL_MS * i).is_empty());
    }
    assert!(c.calls().len() > calls);
    assert_eq!(w.states().len(), 1);
}

#[test]
fn a_new_reporter_comment_on_the_same_move_updates_the_proposal() {
    let mut c = done_by_lea();
    let mut w = Watch::default();
    assert_eq!(run(&mut w, &c, &[watched()], 0).len(), 1);
    edit(&mut c)
        .comments
        .insert(ID.into(), vec![comment(SINCE + 60, &lea(), "Merci !")]);
    let out = run(&mut w, &c, &[watched()], POLL_MS);
    assert_eq!(out.len(), 1);
    let p = out[0].proposal.as_ref().unwrap();
    assert_eq!(p.at, SINCE + 50, "the same move");
    assert_eq!(p.comment.as_ref().unwrap().body, "Merci !");
}

#[test]
fn nothing_to_say_on_the_first_reading_emits_nothing() {
    let c = Arc::new(fake("Acceptance", StatusCategory::InProgress, vec![]));
    let mut w = Watch::default();
    assert!(run(&mut w, &c, &[watched()], 0).is_empty());
    assert!(w.states().is_empty());
}

#[test]
fn leaving_acceptance_stops_the_watch_and_withdraws_the_proposal() {
    let c = done_by_lea();
    let mut w = Watch::default();
    assert_eq!(run(&mut w, &c, &[watched()], 0).len(), 1);
    let calls = c.calls().len();
    // cohorte moved on (the user recorded CP4): no longer watched
    let out = run(&mut w, &c, &[], POLL_MS * 3);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].ticket_id, ID);
    assert!(out[0].proposal.is_none() && out[0].other_move.is_none());
    for i in 4..10 {
        assert!(run(&mut w, &c, &[], POLL_MS * i).is_empty());
    }
    assert_eq!(c.calls().len(), calls, "no Jira call outside acceptance");
    assert!(w.states().is_empty());
}

#[test]
fn no_jira_call_for_a_ticket_outside_acceptance_or_with_the_switch_off() {
    let c = done_by_lea();
    let mut w = Watch::default();
    for i in 0..5 {
        assert!(run(&mut w, &c, &[], POLL_MS * i).is_empty());
    }
    let mut off = bridge();
    off.cp4_from_jira = false;
    for i in 0..5 {
        assert!(pass(&mut w, &c, &[watched()], &off, POLL_MS * i, false).is_empty());
    }
    let mut bridge_off = bridge();
    bridge_off.enabled = false;
    assert!(pass(&mut w, &c, &[watched()], &bridge_off, 0, false).is_empty());
    assert!(c.calls().is_empty());
}

#[test]
fn turning_the_switch_off_withdraws_a_held_proposal() {
    let c = done_by_lea();
    let mut w = Watch::default();
    assert_eq!(run(&mut w, &c, &[watched()], 0).len(), 1);
    let mut off = bridge();
    off.cp4_from_jira = false;
    let out = pass(&mut w, &c, &[watched()], &off, 1, false);
    assert_eq!(out.len(), 1);
    assert!(out[0].proposal.is_none());
}

#[test]
fn a_hidden_window_polls_four_times_slower() {
    let c = done_by_lea();
    let mut w = Watch::default();
    pass(&mut w, &c, &[watched()], &bridge(), 0, true);
    let calls = c.calls().len();
    pass(&mut w, &c, &[watched()], &bridge(), POLL_MS * 3, true);
    assert_eq!(c.calls().len(), calls);
    pass(&mut w, &c, &[watched()], &bridge(), POLL_MS * 4, true);
    assert!(c.calls().len() > calls);
}

#[test]
fn an_unreachable_jira_backs_off_doubling_to_ten_minutes_and_keeps_the_proposal() {
    let mut c = done_by_lea();
    let mut w = Watch::default();
    assert_eq!(run(&mut w, &c, &[watched()], 0).len(), 1);
    edit(&mut c).issue_error = Some(AppError::new(ErrorCode::JiraUnreachable, "down"));
    let mut now = POLL_MS;
    let mut gaps = Vec::new();
    for _ in 0..6 {
        assert!(run(&mut w, &c, &[watched()], now).is_empty());
        let next = w.next_due(SITE, KEY).unwrap();
        gaps.push(next - now);
        now = next;
    }
    assert_eq!(
        gaps,
        vec![120_000, 240_000, 480_000, 600_000, 600_000, 600_000]
    );
    assert_eq!(w.states().len(), 1, "a failure is not a withdrawal");
    edit(&mut c).issue_error = None;
    assert!(run(&mut w, &c, &[watched()], now).is_empty());
    assert_eq!(w.next_due(SITE, KEY), Some(now + POLL_MS));
}

#[test]
fn a_deleted_ticket_stops_the_watch_for_it() {
    let mut c = done_by_lea();
    let mut w = Watch::default();
    assert_eq!(run(&mut w, &c, &[watched()], 0).len(), 1);
    edit(&mut c).issues.clear(); // JIRA_TICKET_NOT_FOUND
    let out = run(&mut w, &c, &[watched()], POLL_MS);
    assert_eq!(out.len(), 1);
    assert!(out[0].proposal.is_none());
    let calls = c.calls().len();
    for i in 2..20 {
        assert!(run(&mut w, &c, &[watched()], POLL_MS * i).is_empty());
    }
    assert_eq!(c.calls().len(), calls);
}

// ---------- the event and the contract shape ----------

#[test]
fn the_event_and_the_state_match_the_contract() {
    let c = {
        let mut c = done();
        c.comments
            .insert(ID.into(), vec![comment(SINCE + 49, &lea(), "Works")]);
        c
    };
    let s = read(&c);
    let v = serde_json::to_value(crate::jira::JiraEvent::Cp4Proposal {
        proposal: s.proposal.clone(),
        ticket: crate::jira::TicketIdentity::new(Some(SITE), ID),
        key: KEY.into(),
        other_move: None,
    })
    .unwrap();
    assert_eq!(
        v,
        json!({"type":"cp4.proposal","site":SITE,"ticketId":ID,"key":KEY,"proposal":{
            "site":SITE,"ticketId":ID,"key":KEY,"cohorteId":"orb-412-oauth-state-retry","root":"/w/orbit",
            "verdict":"ok","movedTo":"Done","by":{"accountId":"acc-lea","displayName":"Léa M."},
            "at":SINCE + 50,"comment":{"body":"Works","at":SINCE + 49}}})
    );
    let withdrawn = serde_json::to_value(crate::jira::JiraEvent::Cp4Proposal {
        proposal: None,
        ticket: crate::jira::TicketIdentity::new(Some(SITE), ID),
        key: KEY.into(),
        other_move: Some(Cp4OtherMove {
            moved_to: "Done".into(),
            by: me(),
            at: 5,
        }),
    })
    .unwrap();
    assert_eq!(withdrawn["proposal"], Value::Null);
    assert_eq!(withdrawn["otherMove"]["movedTo"], "Done");
    let state = serde_json::to_value(&s).unwrap();
    assert_eq!(state["ticketId"], ID);
    assert_eq!(state["site"], SITE);
    assert_eq!(state["key"], KEY);
    assert!(state.get("otherMove").is_none());
    assert_eq!(
        serde_json::to_value(Verdict::NotQuite).unwrap(),
        json!("not-quite")
    );
}

// ---------- which tickets are watched ----------

fn ticket(id: &str, title: &str, status: &str, acceptance: Value) -> crate::cohorte::Ticket {
    crate::cohorte::parse_ticket(&json!({"id": id, "title": title, "status": status,
        "updated": "2026-12-10T12:00:00.000Z", "acceptance": acceptance}))
    .unwrap()
}

fn view(tickets: Vec<crate::cohorte::Ticket>) -> crate::cohorte::RootView {
    crate::cohorte::RootView {
        root: "/w/orbit".into(),
        version: Some("4.2.0".into()),
        tickets,
        phases: HashMap::new(),
        features: HashMap::new(),
        snapshotted: true,
    }
}

#[test]
fn only_linked_tickets_in_acceptance_are_watched_from_when_acceptance_began() {
    let v = view(vec![
        ticket(
            "orb-412-oauth-state-retry",
            "ORB-412 OAuth state retry",
            "acceptance",
            json!({"summary": "Logins survive.", "at": "2026-12-10T10:00:00.000Z"}),
        ),
        // no note stamp (the note could not be written): `updated` marks it
        ticket("orb-7-billing", "ORB-7 Billing", "acceptance", Value::Null),
        ticket("orb-8-search", "ORB-8 Search", "pr", Value::Null),
        // unlinked: the title does not carry the key
        ticket("orb-9-x", "Something else", "acceptance", Value::Null),
        // a project that is not mapped is never tested
        ticket("abc-1-y", "ABC-1 Y", "acceptance", Value::Null),
    ]);
    let orb = RootMapping {
        project: "ORB".into(),
        site: SITE.into(),
        connection_id: "a".into(),
    };
    let got = watched_in(&v, &[orb]);
    let keys: Vec<(&str, i64)> = got.iter().map(|w| (w.key.as_str(), w.since)).collect();
    let at = |s: &str| crate::jira::json::parse_time(s).unwrap();
    assert_eq!(
        keys,
        vec![
            ("ORB-412", at("2026-12-10T10:00:00.000Z")),
            ("ORB-7", at("2026-12-10T12:00:00.000Z")),
        ]
    );
    assert_eq!(got[0].cohorte_id, "orb-412-oauth-state-retry");
    assert_eq!(got[0].root, "/w/orbit");
    assert_eq!(
        (got[0].site.as_str(), got[0].connection_id.as_str()),
        (SITE, "a")
    );
    assert!(watched_in(&v, &[]).is_empty());
}

// ---------- several accounts (jira-multi-account FR-50, FR-51) ----------

const OTHER: &str = "client-b.atlassian.net";

/// Two sites, one `ORB-412` each, both in acceptance: A's was accepted, B's was reopened — and
/// each account reads its own.
#[test]
fn cp4_is_kept_per_site() {
    let reopened = vec![moved(SINCE + 50, "Acceptance", "To Do", Some(lea()))];
    let (mut a, mut b) = (
        done_by_lea(),
        Arc::new(fake("To Do", StatusCategory::Todo, reopened)),
    );
    let of = |id: &str, site: &str, c: &Arc<FakeClient>, keys: &[&str]| Line {
        connection_id: id.into(),
        token_saved_at: None,
        client: Arc::new(c.clone()),
        acceptance: Some("Acceptance".into()),
        watched: keys
            .iter()
            .map(|k| Watched {
                site: site.into(),
                connection_id: id.into(),
                key: (*k).into(),
                ..watched()
            })
            .collect(),
    };
    let both = |a: &Arc<FakeClient>, b: &Arc<FakeClient>| {
        vec![
            of("a", SITE, a, &[KEY, "ORB-413"]),
            of("b", OTHER, b, &[KEY]),
        ]
    };
    let mut w = Watch::default();
    let out = super::pass(&mut w, &both(&a, &b), true, 0, false);
    let said: Vec<(&str, Verdict)> = out
        .iter()
        .map(|s| (s.site.as_str(), s.proposal.as_ref().unwrap().verdict))
        .collect();
    assert_eq!(said, vec![(SITE, Verdict::Ok), (OTHER, Verdict::NotQuite)]);
    assert_eq!(w.states().len(), 2);

    // A stops answering: one request for its two tickets, and B is read on time.
    edit(&mut a).issues.insert(
        "ORB-413".into(),
        issue("Acceptance", StatusCategory::InProgress),
    );
    edit(&mut a).issue_error = Some(AppError::new(ErrorCode::JiraUnreachable, "down"));
    let (calls_a, calls_b) = (a.calls().len(), b.calls().len());
    for i in 1..=2 {
        assert!(super::pass(&mut w, &both(&a, &b), true, POLL_MS * i, false).is_empty());
    }
    assert_eq!(a.calls().len(), calls_a + 1);
    assert_eq!(b.calls().len(), calls_b + 6);
    assert_eq!(w.next_due(SITE, KEY), Some(POLL_MS * 3));
    assert_eq!(w.next_due(OTHER, KEY), Some(POLL_MS * 3));
    assert_eq!(w.states().len(), 2, "a failure is not a withdrawal");

    // B's account is removed: its proposal goes, A's stays.
    edit(&mut b).issues.clear();
    let only_a = vec![of("a", SITE, &a, &[KEY])];
    let out = super::pass(&mut w, &only_a, true, POLL_MS * 2, false);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].site, OTHER);
    assert!(out[0].proposal.is_none());
    assert_eq!(w.states().len(), 1);
}

/// FR-37's account menu: the row moves to the other account of the same site. What the first one
/// could not read says nothing about the second.
#[test]
fn a_ticket_one_account_could_not_read_is_read_by_the_next_one() {
    let line = |id: &str, c: &Arc<FakeClient>| Line {
        connection_id: id.into(),
        token_saved_at: None,
        client: Arc::new(c.clone()),
        acceptance: Some("Acceptance".into()),
        watched: vec![Watched {
            connection_id: id.into(),
            ..watched()
        }],
    };
    let mut blind = done_by_lea();
    edit(&mut blind).issues.clear(); // JIRA_TICKET_NOT_FOUND: no access to it
    let sees = done_by_lea();
    let mut w = Watch::default();
    assert!(super::pass(&mut w, &[line("a", &blind)], true, 0, false).is_empty());
    assert_eq!(w.next_due(SITE, KEY), None);
    let out = super::pass(&mut w, &[line("a2", &sees)], true, 5_000, false);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].proposal.as_ref().unwrap().verdict, Verdict::Ok);
}

/// Jira answers `500` for one ticket: it alone is asked less and less, the next one on time.
#[test]
fn a_ticket_jira_fails_on_does_not_hold_the_others_of_its_account() {
    let mut a = done_by_lea();
    let other = a.issues[KEY].clone();
    edit(&mut a).issues.insert("ORB-413".into(), other);
    let broken = serde_json::json!({ "status": 500 });
    edit(&mut a).issue_errors.insert(
        KEY.into(),
        AppError::with_detail(ErrorCode::JiraUnreachable, "HTTP 500", broken),
    );
    let next = Watched {
        key: "ORB-413".into(),
        ..watched()
    };
    let list = [watched(), next];
    let mut w = Watch::default();
    let out = run(&mut w, &a, &list, 0);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].key, "ORB-413");
    assert_eq!(w.next_due(SITE, KEY), Some(2 * POLL_MS));
    assert_eq!(w.next_due(SITE, "ORB-413"), Some(POLL_MS));
    run(&mut w, &a, &list, 2 * POLL_MS);
    assert_eq!(w.next_due(SITE, KEY), Some(6 * POLL_MS));
    edit(&mut a).issue_errors.clear();
    assert_eq!(run(&mut w, &a, &list, 6 * POLL_MS).len(), 1);
}

/// §7: *Replace token* resumes everything, at once.
#[test]
fn a_new_token_ends_the_wait_of_its_account() {
    let mut a = done_by_lea();
    edit(&mut a).issue_error = Some(AppError::new(ErrorCode::JiraNotConnected, "refused"));
    let line = |c: &Arc<FakeClient>, token_saved_at| Line {
        connection_id: "a".into(),
        token_saved_at: Some(token_saved_at),
        client: Arc::new(c.clone()),
        acceptance: Some("Acceptance".into()),
        watched: vec![watched()],
    };
    let mut w = Watch::default();
    assert!(super::pass(&mut w, &[line(&a, 1)], true, 0, false).is_empty());
    edit(&mut a).issue_error = None;
    assert!(super::pass(&mut w, &[line(&a, 1)], true, 5_000, false).is_empty());
    assert_eq!(
        super::pass(&mut w, &[line(&a, 2)], true, 10_000, false).len(),
        1
    );
}
