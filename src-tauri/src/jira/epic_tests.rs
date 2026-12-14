//! The whole of `jira-multi-account` at once, on throwaway directories and a fake HTTP layer: an
//! install of the version before is updated with nothing to redo, and an account that is gone does
//! not stop a ticket of the other one. Each step has its own tests next to its code.

use super::connections::Connections;
use super::list::{self, ListInput};
use super::mirror::{load_memory, save_memory, MEMORY_FILE};
use super::route::Routes;
use super::testutil::{creds, input, mapped, Sites, Tmp};
use super::work::{WorkStore, WORK_FILE};
use super::work_migration::SessionTicket;
use super::writes::{hand_back, start_transition, HandBackLines, Target};
use super::{
    import, load_settings, settings_file, tickets, CriteriaSource, JiraConnectionOptions,
    JiraSettings, TicketRef, WriteOutcome, SETTINGS_FILE,
};
use crate::ipc::ErrorCode;
use crate::jira::bridge::{load_cohorte_settings, StageGroup};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

const A: &str = "acme.atlassian.net";
const B: &str = "client-b.atlassian.net";
const ME: &str = "me@example.com";

// ---------- an existing user updates ----------

fn put(path: &Path, v: &Value) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, v.to_string()).unwrap();
}

/// The session record's ticket, as the version before saved it.
fn old_ticket() -> Value {
    json!({
        "id": "10042", "key": "ORB-412", "url": format!("https://{A}/browse/ORB-412"),
        "summary": "OAuth state lost", "type": "Bug"
    })
}

/// Every Jira file of the version before: one account, two projects, a query, ticked criteria, a
/// stage table and what was mirrored.
fn an_old_profile() -> Tmp {
    let tmp = Tmp::new();
    let dir = tmp.path();
    put(
        &dir.join("jira/connection.json"),
        &json!({ "site": A, "email": ME, "tokenSavedAt": 42 }),
    );
    std::fs::write(dir.join(format!("jira/{A}.token")), "tok-a").unwrap();
    put(
        &dir.join(SETTINGS_FILE),
        &json!({
            "enabled": true,
            "mappings": [
                { "jiraProjectKey": "ORB", "projectId": "p1", "baseBranch": "develop" },
                { "jiraProjectKey": "DOC", "projectId": "p2" }
            ],
            "jql": "assignee = currentUser() AND labels = mine",
            "branchTemplate": "{key}", "sessionNameTemplate": "{key} {slug}",
            "criteriaSource": { "kind": "section", "heading": "Critères" },
            "writes": {
                "startTransition": true, "startStatus": "En cours",
                "handBackTransition": true, "handBackStatus": "En revue",
                "handBackComment": false, "worklog": true
            },
            "cohorte": {
                "enabled": true, "tableSaved": true,
                "stages": [{ "group": "done", "status": "Terminé" }]
            }
        }),
    );
    put(
        &dir.join(WORK_FILE),
        &json!({ "10042": {
            "ticketId": "10042", "key": "ORB-412", "sessionIds": ["s1"],
            "criteria": [{ "text": "one", "checked": true }, { "text": "two", "checked": false }],
            "activeMs": 7, "pr": null, "lastWrites": []
        } }),
    );
    put(
        &dir.join(MEMORY_FILE),
        &json!({ "tickets": { "ORB-412": {
            "lastGroup": "working", "lastMirroredStatus": "En cours"
        } } }),
    );
    tmp
}

/// Startup, in `main.rs`'s order, stopped after `steps` of its four.
fn start_up(dir: &Path, http: &Arc<Sites>, steps: usize) -> Connections {
    let all = Connections::new(http.clone());
    if steps >= 1 {
        all.all(dir).unwrap(); // FR-10, then the registry
    }
    if steps >= 2 {
        settings_file::migrate(dir, &all.accounts(dir).unwrap()).unwrap();
    }
    let ticket: TicketRef = serde_json::from_value(old_ticket()).unwrap();
    let ticket = ticket.fill_site();
    let sessions = [SessionTicket {
        session_id: "s1".into(),
        ticket: ticket.identity(),
        key: ticket.key.clone(),
    }];
    let old_site = import::old_site(dir);
    if steps >= 3 {
        let store = WorkStore::default();
        store.migrate(dir, &sessions, old_site.as_deref()).unwrap();
    }
    if steps >= 4 {
        save_memory(dir, &load_memory(dir, old_site.as_deref())).unwrap();
    }
    all
}

/// Every file under `dir`, by path.
fn files(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    for e in [dir.to_path_buf(), dir.join("jira")] {
        for f in std::fs::read_dir(e).unwrap().flatten() {
            if f.path().is_file() {
                let name = f.path().display().to_string();
                out.insert(name, std::fs::read(f.path()).unwrap());
            }
        }
    }
    out
}

fn nothing_was_lost(dir: &Path, all: &Connections) {
    let list = all.all(dir).unwrap();
    assert_eq!(list.len(), 1);
    let c = list[0].saved();
    assert_eq!((c.site.as_str(), c.email.as_str()), (A, ME));
    assert_eq!(c.token_saved_at, Some(42));
    let token = std::fs::read_to_string(dir.join(format!("jira/{}.token", c.id)));
    assert_eq!(token.unwrap(), "tok-a");
    assert!(!dir.join(format!("jira/{A}.token")).exists());

    let s = load_settings(dir).unwrap();
    let rows: Vec<_> = s
        .mappings
        .iter()
        .map(|m| (m.jira_project_key.as_str(), m.connection_id.as_deref()))
        .collect();
    let id = Some(c.id.as_str());
    assert_eq!(rows, vec![("ORB", id), ("DOC", id)]);
    assert_eq!(s.mappings[0].base_branch.as_deref(), Some("develop"));
    for m in &s.mappings {
        assert_eq!(s.query_of(m), "assignee = currentUser() AND labels = mine");
    }
    let own = s.for_connection(&c.id);
    assert_eq!(own.start_status.as_deref(), Some("En cours"));
    assert_eq!(own.hand_back_status.as_deref(), Some("En revue"));
    let heading = "Critères".to_string();
    assert_eq!(own.criteria_source, CriteriaSource::Section { heading });
    assert!(own.writes.worklog && !own.writes.hand_back_comment);
    let table = load_cohorte_settings(dir).table(&c.id);
    assert!(table.table_saved);
    assert_eq!(table.status_for(StageGroup::Done), Some("Terminé"));

    // The ticket as its session has it now finds its ticked criteria.
    let ticket: TicketRef = serde_json::from_value(old_ticket()).unwrap();
    let work = WorkStore::default()
        .get(dir, &ticket.fill_site().identity())
        .unwrap();
    assert_eq!(work.session_ids, vec!["s1"]);
    assert_eq!(work.active_ms, 7);
    let ticks: Vec<bool> = work.criteria.iter().map(|c| c.checked).collect();
    assert_eq!(ticks, vec![true, false]);

    let memory = load_memory(dir, import::old_site(dir).as_deref());
    let memo = &memory[&format!("{A}/ORB-412")];
    assert_eq!(memo.last_mirrored_status.as_deref(), Some("En cours"));
    assert_eq!(memory.len(), 1);
}

/// The epic's fourth criterion: updated with nothing to redo, wherever an earlier start stopped,
/// and started again with nothing written.
#[test]
fn an_older_profile_updates_with_nothing_to_redo() {
    let http = Arc::new(Sites::default());
    for stopped_after in 0..=4 {
        let tmp = an_old_profile();
        let dir = tmp.path();
        start_up(dir, &http, stopped_after);
        let all = start_up(dir, &http, 4);
        nothing_was_lost(dir, &all);
        let after = files(dir);
        nothing_was_lost(dir, &start_up(dir, &http, 4));
        assert_eq!(files(dir), after, "stopped after {stopped_after}");
    }
    assert_eq!(http.requests(), 0, "the update asks Jira nothing");
}

/// One file gone, whichever it is: the rest is still updated.
#[test]
fn a_missing_file_costs_only_what_it_held() {
    let http = Arc::new(Sites::default());
    let token = format!("jira/{A}.token");
    for gone in [token.as_str(), SETTINGS_FILE, WORK_FILE, MEMORY_FILE] {
        let tmp = an_old_profile();
        let dir = tmp.path();
        std::fs::remove_file(dir.join(gone)).unwrap();
        let all = start_up(dir, &http, 4);
        let c = all.all(dir).unwrap()[0].saved();
        assert_eq!(c.site, A);
        assert_eq!(c.token_saved_at.is_some(), gone != token, "{gone}");
        let s = load_settings(dir).unwrap();
        let mine = s.for_connection(&c.id).mappings.len();
        assert_eq!(mine, if gone == SETTINGS_FILE { 0 } else { 2 }, "{gone}");
        let ticket: TicketRef = serde_json::from_value(old_ticket()).unwrap();
        let work = WorkStore::default().get(dir, &ticket.fill_site().identity());
        assert_eq!(work.is_some(), gone != WORK_FILE, "{gone}");
        let memory = load_memory(dir, import::old_site(dir).as_deref());
        assert_eq!(memory.len(), usize::from(gone != MEMORY_FILE), "{gone}");
    }
}

// ---------- two accounts, one of them gone ----------

/// The epic's first three criteria on one install: both accounts list with their own query, then
/// A goes — unreachable, refused or disconnected — and a ticket of B is listed, opened, started
/// and handed back all the same, with B alone.
#[test]
fn a_ticket_of_one_account_is_worked_while_the_other_is_gone() {
    for how in ["unreachable", "refused", "disconnected"] {
        let http = Arc::new(Sites::default());
        let all = Connections::new(http.clone());
        let tmp = Tmp::new();
        let dir = tmp.path();
        let connect = |site: &str, token: &str| {
            http.accept(&creds(site, ME, token));
            all.connect(dir, input(site, ME, token)).unwrap().id
        };
        let (a, b) = (connect(A, "tok-a"), connect(B, "tok-b"));
        http.issues(A, "WEB", &["WEB-12"]);
        http.issues(B, "WEB", &["WEB-12"]);
        http.workflow(B, &["Todo", "Doing", "Checking"]);
        http.ticket(A, "12", "WEB-12", "À faire");
        http.ticket(B, "12", "WEB-12", "Todo");
        let mut settings = JiraSettings {
            mappings: vec![mapped(&a, "WEB", "p1"), mapped(&b, "WEB", "p2")],
            connections: vec![JiraConnectionOptions {
                connection_id: b.clone(),
                start_status: Some("Doing".into()),
                hand_back_status: Some("Checking".into()),
                ..JiraConnectionOptions::default()
            }],
            ..JiraSettings::default()
        };
        settings.mappings[0].jql = Some("labels = a".into());
        settings.mappings[1].jql = Some("labels = b".into());
        let groups = |refresh| {
            let input = ListInput {
                refresh,
                ..ListInput::default()
            };
            let asks = list::plan(&settings, &all.all(dir).unwrap(), &input).unwrap();
            list::run(&asks, &input)
        };

        let both = groups(false);
        assert!(both.iter().all(|g| g.error.is_none()));
        assert_eq!(both[0].tickets[0].summary, format!("WEB-12 on {A}"));
        assert_eq!(both[1].tickets[0].summary, format!("WEB-12 on {B}"));
        let searches = http.searches.lock().unwrap().clone();
        assert!(searches.iter().all(|(h, q)| q.contains(if h == A {
            "labels = a"
        } else {
            "labels = b"
        })));
        assert_eq!(searches.len(), 2);

        match how {
            "unreachable" => http.take_down(A),
            "refused" => http.revoke(&creds(A, ME, "tok-a")),
            _ => {
                all.disconnect(dir, &a).unwrap();
            }
        }
        let after = groups(true);
        let code = after[0].error.as_ref().unwrap().code.clone();
        let expected = match how {
            "unreachable" => ErrorCode::JiraUnreachable,
            _ => ErrorCode::JiraNotConnected,
        };
        assert_eq!(code, expected, "{how}");
        assert_eq!(after[1].tickets.len(), 1, "{how}");

        http.forget();
        let routes = || Ok(Routes::new(settings.clone(), &all.all(dir).unwrap()));
        let read = tickets::get(&routes().unwrap(), B, "WEB-12").unwrap();
        assert_eq!(read.summary.connection_id, b);
        let target = Target {
            site: Some(B),
            issue_id: "12",
            issue_key: "WEB-12",
        };
        let started = start_transition(&routes().unwrap(), &target, true, 1);
        assert_eq!(started.outcome, WriteOutcome::Done, "{how}");
        assert_eq!(http.status_of(B, "12"), "Doing");
        let lines = HandBackLines {
            transition: true,
            comment: Some("Fixed.".into()),
            worklog_seconds: None,
        };
        let back = hand_back(&routes, &target, &lines, 2);
        assert!(back.iter().all(|w| w.outcome == WriteOutcome::Done));
        assert_eq!(http.status_of(B, "12"), "Checking");
        assert_eq!(http.status_of(A, "12"), "À faire");
        let seen = http.seen.lock().unwrap();
        assert!(seen.iter().all(|(host, _)| host == B), "{how}");
    }
}
