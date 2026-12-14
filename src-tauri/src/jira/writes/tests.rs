//! `writes.rs` against the fake `JiraClient`, and over two real connections (`Sites`).

use super::*;
use crate::jira::client::fake::FakeClient;
use crate::jira::client::{Issue, JiraClient, Status, Transition};
use crate::jira::connections::Connections;
use crate::jira::rest::basic_auth;
use crate::jira::testutil::{creds, input, mapped, saved, Sites, Tmp};
use crate::jira::work::WorkStore;
use crate::jira::{load_settings, settings_file, TicketIdentity};
use crate::jira::{JiraConnectionOptions, JiraSettings, StatusCategory};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::Arc;

fn status(name: &str) -> Status {
    Status {
        name: name.into(),
        category: StatusCategory::InProgress,
    }
}

fn issue(current: &str) -> Issue {
    Issue {
        id: "10042".into(),
        key: "ORB-412".into(),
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
    }
}

fn fake(current: &str, offered: Option<&[&str]>) -> Arc<FakeClient> {
    Arc::new(faked(current, offered))
}

fn faked(current: &str, offered: Option<&[&str]>) -> FakeClient {
    FakeClient {
        issues: HashMap::from([("10042".to_string(), issue(current))]),
        transitions: offered.map(|names| {
            HashMap::from([(
                "10042".to_string(),
                names
                    .iter()
                    .map(|n| Transition {
                        id: format!("to-{n}"),
                        name: (*n).into(),
                        to: status(n),
                    })
                    .collect(),
            )])
        }),
        ..FakeClient::default()
    }
}

const SITE: &str = "acme.atlassian.net";

/// `ORB` (the fake issue's project) mapped with the account `a`.
fn of_a(options: JiraConnectionOptions) -> JiraSettings {
    JiraSettings {
        mappings: vec![mapped("a", "ORB", "p1")],
        connections: vec![JiraConnectionOptions {
            connection_id: "a".into(),
            ..options
        }],
        ..JiraSettings::default()
    }
}

/// Start status picked.
fn settings(status: Option<&str>) -> JiraSettings {
    of_a(JiraConnectionOptions {
        start_status: status.map(String::from),
        ..JiraConnectionOptions::default()
    })
}

/// The one account `a`, over the fake.
fn at(f: &Arc<FakeClient>, s: &JiraSettings) -> Routes {
    Routes::with_clients(s.clone(), vec![(saved("a", SITE), Arc::new(f.clone()))])
}

/// Mapped ORB, hand-back status picked, every hand-back switch on (worklog is off by default).
fn hb_settings(status: Option<&str>) -> JiraSettings {
    let mut s = of_a(JiraConnectionOptions {
        hand_back_status: status.map(String::from),
        ..JiraConnectionOptions::default()
    });
    s.writes.worklog = true;
    s
}

const T: Target = Target {
    site: Some(SITE),
    issue_id: "10042",
    issue_key: "ORB-412",
};

fn all_lines() -> HandBackLines {
    HandBackLines {
        transition: true,
        comment: Some("Fixed.\nPull request: https://x/pr/1".into()),
        worklog_seconds: Some(3900),
    }
}

fn writes(f: &FakeClient) -> Vec<String> {
    f.calls()
        .into_iter()
        .filter(|c| {
            c.starts_with("transition ")
                || c.starts_with("add_comment")
                || c.starts_with("add_worklog")
        })
        .collect()
}

// ---- start transition (JI-4) ----

#[test]
fn disabled_unticked_or_no_status_is_skipped_without_calling_jira() {
    let f = fake("To Do", Some(&["In Progress"]));
    let off = JiraSettings {
        enabled: false,
        ..settings(Some("In Progress"))
    };
    let mut switch_off = settings(Some("In Progress"));
    switch_off.writes.start_transition = false;
    for (s, ticked, reason) in [
        (&off, true, WriteReason::Disabled),
        (&switch_off, true, WriteReason::Disabled),
        (&settings(Some("In Progress")), false, WriteReason::Disabled),
        (&settings(None), true, WriteReason::NoStatus),
        (&settings(Some("  ")), true, WriteReason::NoStatus),
    ] {
        let r = start_transition(&at(&f, s), &T, ticked, 7);
        assert_eq!(r.outcome, WriteOutcome::Skipped);
        assert_eq!(r.reason, Some(reason));
        assert_eq!(r.at, 7);
    }
    assert!(f.calls().is_empty(), "{:?}", f.calls());
}

#[test]
fn the_saved_status_is_matched_by_name_and_written_to_the_issue_id() {
    let f = fake("To Do", Some(&["Done", "in progress"]));
    let r = start_transition(&at(&f, &settings(Some("In Progress"))), &T, true, 1);
    assert_eq!(r.outcome, WriteOutcome::Done);
    assert_eq!(r.kind, JiraWriteKind::StartTransition);
    assert_eq!(
        f.calls().last().map(String::as_str),
        Some("transition 10042 to-in progress")
    );
}

#[test]
fn a_status_the_workflow_lacks_is_skipped_never_substituted() {
    let f = fake("To Do", Some(&["Done", "In Review"]));
    let r = start_transition(&at(&f, &settings(Some("In Progress"))), &T, true, 1);
    assert_eq!(r.reason, Some(WriteReason::NotInWorkflow));
    assert!(writes(&f).is_empty());
}

#[test]
fn already_in_the_target_status_is_skipped() {
    let f = fake("IN PROGRESS", Some(&["Done"]));
    let r = start_transition(&at(&f, &settings(Some("In Progress"))), &T, true, 1);
    assert_eq!(r.reason, Some(WriteReason::Already));
    assert!(writes(&f).is_empty());
}

#[test]
fn an_unreadable_transitions_list_fails_the_write_and_never_guesses() {
    let f = fake("To Do", None);
    let r = start_transition(&at(&f, &settings(Some("En cours"))), &T, true, 1);
    assert_eq!(r.outcome, WriteOutcome::Failed);
    assert!(writes(&f).is_empty());
}

#[test]
fn a_refused_transition_names_its_write_kind() {
    let f = Arc::new(FakeClient {
        transition_error: Some(AppError::with_detail(
            ErrorCode::JiraWriteFailed,
            "Jira refused the write. Field required.",
            json!({ "kind": "write", "message": "Field required.", "connectionId": "c1" }),
        )),
        ..faked("To Do", Some(&["En cours"]))
    });
    let r = start_transition(&at(&f, &settings(Some("En cours"))), &T, true, 1);
    let e = r.error.unwrap();
    assert_eq!(e.code, ErrorCode::JiraWriteFailed);
    assert_eq!(
        e.detail.unwrap(),
        json!({ "kind": "startTransition", "message": "Field required.", "connectionId": "c1" })
    );
}

/// The goal of FRAN-29 L8: through the real `RestClient`, the start transition POSTs the
/// transition id the workflow offers for the saved status name (research fixtures).
#[test]
fn over_rest_the_start_transition_posts_the_offered_transition_id() {
    use crate::jira::credentials::{CredentialSlot, Credentials};
    use crate::jira::rest::{Http, HttpRequest, HttpResponse, RestClient, TransportFailure};
    use std::sync::{Arc, Mutex};
    let fixture = |p: &str| {
        std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/jira/rest")
                .join(p),
        )
        .unwrap()
    };
    struct Replay(
        Mutex<Vec<HttpResponse>>,
        Arc<Mutex<Vec<(String, Option<serde_json::Value>)>>>,
    );
    impl Http for Replay {
        fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
            self.1
                .lock()
                .unwrap()
                .push((format!("{} {}", req.method, req.url), req.body.clone()));
            Ok(self.0.lock().unwrap().remove(0))
        }
    }
    let resp = |status, body: Vec<u8>| HttpResponse {
        status,
        body,
        ..Default::default()
    };
    let seen = Arc::new(Mutex::new(Vec::new()));
    let http = Replay(
        Mutex::new(vec![
            resp(200, fixture("issue_FRAN-27.json")),
            resp(200, fixture("transitions_FRAN-27.json")),
            resp(204, Vec::new()),
        ]),
        seen.clone(),
    );
    let slot = Arc::new(CredentialSlot::default());
    slot.set(Some(Credentials {
        site: "thebidouilleagency.atlassian.net".into(),
        email: "me@example.com".into(),
        token: "t".into(),
    }));
    let client: Arc<dyn JiraClient> = Arc::new(RestClient::new(Box::new(http), slot));
    // The fixture issue lives in FRAN: the write is gated on the live issue's project.
    let mut s = settings(Some("en cours"));
    s.mappings[0].jira_project_key = "FRAN".into();
    let target = Target {
        site: Some("thebidouilleagency.atlassian.net"),
        issue_id: "10087",
        issue_key: "FRAN-27",
    };
    let site = "thebidouilleagency.atlassian.net";
    let routes = Routes::with_clients(s, vec![(saved("a", site), client)]);
    let r = start_transition(&routes, &target, true, 1);
    assert_eq!(r.outcome, WriteOutcome::Done, "{r:?}");
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    assert_eq!(
        seen[2],
        (
            "POST https://thebidouilleagency.atlassian.net/rest/api/3/issue/10087/transitions"
                .to_string(),
            Some(json!({ "transition": { "id": "21" } }))
        )
    );
}

#[test]
fn jira_unreachable_comes_back_as_a_failed_result_not_an_error() {
    let f = Arc::new(FakeClient {
        issue_error: Some(AppError::new(ErrorCode::JiraUnreachable, "offline")),
        ..FakeClient::default()
    });
    let r = start_transition(&at(&f, &settings(Some("In Progress"))), &T, true, 1);
    assert_eq!(r.outcome, WriteOutcome::Failed);
    assert_eq!(r.error.unwrap().code, ErrorCode::JiraUnreachable);
}

#[test]
fn the_result_serialises_in_the_contract_shape() {
    let v = serde_json::to_value(skipped(
        JiraWriteKind::StartTransition,
        WriteReason::NoStatus,
        3,
    ))
    .unwrap();
    assert_eq!(
        v,
        json!({"kind": "startTransition", "outcome": "skipped", "reason": "noStatus", "at": 3})
    );
}

// ---- hand back (JI-8) ----

#[test]
fn a_switch_off_in_settings_refuses_the_write_in_the_core() {
    let f = fake("In Progress", Some(&["In Review"]));
    let mut s = hb_settings(Some("In Review"));
    s.writes.hand_back_transition = false;
    s.writes.hand_back_comment = false;
    s.writes.worklog = false;
    let out = hand_back(&|| Ok(at(&f, &s)), &T, &all_lines(), 5);
    assert_eq!(out.len(), 3);
    for r in &out {
        assert_eq!(r.outcome, WriteOutcome::Skipped);
        assert_eq!(r.reason, Some(WriteReason::Disabled));
    }
    assert!(f.calls().is_empty(), "{:?}", f.calls());
}

#[test]
fn jira_turned_off_refuses_every_hand_back_write() {
    let f = fake("In Progress", Some(&["In Review"]));
    let s = JiraSettings {
        enabled: false,
        ..hb_settings(Some("In Review"))
    };
    let out = hand_back(&|| Ok(at(&f, &s)), &T, &all_lines(), 5);
    assert!(out.iter().all(|r| r.reason == Some(WriteReason::Disabled)));
    assert!(f.calls().is_empty());
}

#[test]
fn a_mapping_removed_after_start_skips_every_write_as_not_mapped() {
    let f = fake("In Progress", Some(&["In Review"]));
    let mut s = hb_settings(Some("In Review"));
    s.mappings.clear();
    let out = hand_back(&|| Ok(at(&f, &s)), &T, &all_lines(), 5);
    assert!(out.iter().all(|r| r.reason == Some(WriteReason::NotMapped)));
    assert!(f.calls().is_empty());
}

/// §7 *moved*: the session's key stays ORB-412, but the issue it targets by id now lives in
/// SEC, which is unmapped — the live project decides, not the stored key.
fn moved_to_sec(current: &str, offered: Option<&[&str]>) -> Arc<FakeClient> {
    let mut f = faked(current, offered);
    let moved = f.issues.get_mut("10042").unwrap();
    moved.key = "SEC-9".into();
    moved.project_key = "SEC".into();
    Arc::new(f)
}

#[test]
fn a_ticket_moved_to_an_unmapped_project_gets_no_hand_back_write() {
    let f = moved_to_sec("In Progress", Some(&["In Review"]));
    let out = hand_back(
        &|| Ok(at(&f, &hb_settings(Some("In Review")))),
        &T,
        &all_lines(),
        5,
    );
    assert_eq!(out.len(), 3);
    for r in &out {
        assert_eq!(r.outcome, WriteOutcome::Skipped, "{r:?}");
        assert_eq!(r.reason, Some(WriteReason::NotMapped), "{r:?}");
    }
    assert!(writes(&f).is_empty(), "{:?}", f.calls());
}

#[test]
fn a_start_on_an_issue_of_an_unmapped_project_is_not_mapped() {
    // jira_start trusts the webview's id/key pair: the id is checked against Jira here.
    let f = moved_to_sec("To Do", Some(&["In Progress"]));
    let r = start_transition(&at(&f, &settings(Some("In Progress"))), &T, true, 1);
    assert_eq!(r.outcome, WriteOutcome::Skipped);
    assert_eq!(r.reason, Some(WriteReason::NotMapped));
    assert!(writes(&f).is_empty(), "{:?}", f.calls());
}

#[test]
fn no_hand_back_status_picked_is_no_status() {
    let f = fake("In Progress", Some(&["In Review"]));
    let r = hand_back_transition(&at(&f, &hb_settings(None)), &T, 1);
    assert_eq!(r.reason, Some(WriteReason::NoStatus));
    assert_eq!(r.kind, JiraWriteKind::HandBackTransition);
    assert!(f.calls().is_empty());
}

#[test]
fn a_hand_back_status_absent_from_the_workflow_is_skipped() {
    let f = fake("In Progress", Some(&["Done", "Blocked"]));
    let r = hand_back_transition(&at(&f, &hb_settings(Some("In Review"))), &T, 1);
    assert_eq!(r.outcome, WriteOutcome::Skipped);
    assert_eq!(r.reason, Some(WriteReason::NotInWorkflow));
    assert!(writes(&f).is_empty());
}

#[test]
fn a_transition_already_done_is_idempotent_on_retry() {
    // First run: In Progress → In Review.
    let f = fake("In Progress", Some(&["In Review"]));
    let r = hand_back_transition(&at(&f, &hb_settings(Some("In Review"))), &T, 1);
    assert_eq!(r.outcome, WriteOutcome::Done);
    assert_eq!(writes(&f), vec!["transition 10042 to-In Review"]);
    // Retry once Jira reads In Review: skipped/already, nothing written again.
    let again = fake("in review", Some(&["Done"]));
    let r = hand_back_transition(&at(&again, &hb_settings(Some("In Review"))), &T, 2);
    assert_eq!(r.outcome, WriteOutcome::Skipped);
    assert_eq!(r.reason, Some(WriteReason::Already));
    assert!(writes(&again).is_empty());
}

#[test]
fn lines_run_in_order_transition_comment_worklog() {
    let f = fake("In Progress", Some(&["In Review"]));
    let out = hand_back(
        &|| Ok(at(&f, &hb_settings(Some("In Review")))),
        &T,
        &all_lines(),
        9,
    );
    let kinds: Vec<_> = out.iter().map(|r| r.kind).collect();
    assert_eq!(
        kinds,
        vec![
            JiraWriteKind::HandBackTransition,
            JiraWriteKind::HandBackComment,
            JiraWriteKind::Worklog
        ]
    );
    assert!(out
        .iter()
        .all(|r| r.outcome == WriteOutcome::Done && r.at == 9));
    assert_eq!(
        writes(&f),
        vec![
            "transition 10042 to-In Review",
            "add_comment 10042",
            "add_worklog 10042 3900"
        ]
    );
}

#[test]
fn a_line_not_present_is_not_sent_and_has_no_result() {
    let f = fake("In Progress", Some(&["In Review"]));
    let lines = HandBackLines {
        transition: false,
        comment: Some("Only this.".into()),
        worklog_seconds: None,
    };
    let out = hand_back(
        &|| Ok(at(&f, &hb_settings(Some("In Review")))),
        &T,
        &lines,
        1,
    );
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].kind, JiraWriteKind::HandBackComment);
    assert_eq!(writes(&f), vec!["add_comment 10042"]);
    assert!(hand_back(
        &|| Ok(at(&f, &hb_settings(None))),
        &T,
        &HandBackLines::default(),
        1
    )
    .is_empty());
}

#[test]
fn a_failed_line_does_not_stop_the_next() {
    let f = Arc::new(FakeClient {
        transition_error: Some(AppError::new(ErrorCode::JiraUnreachable, "offline")),
        comment_error: Some(AppError::new(ErrorCode::Internal, "boom")),
        ..faked("In Progress", Some(&["In Review"]))
    });
    let out = hand_back(
        &|| Ok(at(&f, &hb_settings(Some("In Review")))),
        &T,
        &all_lines(),
        1,
    );
    assert_eq!(out[0].outcome, WriteOutcome::Failed);
    assert_eq!(
        out[0].error.as_ref().unwrap().code,
        ErrorCode::JiraUnreachable
    );
    assert_eq!(out[1].outcome, WriteOutcome::Failed);
    let e = out[1].error.as_ref().unwrap();
    assert_eq!(e.code, ErrorCode::JiraWriteFailed);
    assert_eq!(e.detail.as_ref().unwrap()["kind"], "handBackComment");
    assert_eq!(out[2].outcome, WriteOutcome::Done);
}

#[test]
fn a_deleted_ticket_fails_every_line_and_posts_nothing() {
    let f = Arc::new(FakeClient {
        issue_error: Some(AppError::new(ErrorCode::JiraTicketNotFound, "gone")),
        ..faked("In Progress", Some(&["In Review"]))
    });
    let out = hand_back(
        &|| Ok(at(&f, &hb_settings(Some("In Review")))),
        &T,
        &all_lines(),
        1,
    );
    assert_eq!(out[0].outcome, WriteOutcome::Failed);
    assert_eq!(
        out[0].error.as_ref().unwrap().code,
        ErrorCode::JiraTicketNotFound
    );
    // §7 *deleted*: every write is disabled — each line still reports, none is posted.
    assert_eq!(out.len(), 3);
    assert!(out.iter().all(|r| r.outcome == WriteOutcome::Failed));
    assert!(writes(&f).is_empty(), "{:?}", f.calls());
}

#[test]
fn a_key_with_digits_or_underscore_is_gated_on_its_own_project() {
    let mut s = hb_settings(None);
    s.mappings[0].jira_project_key = "A_1".into();
    let mut f = faked("In Progress", None);
    f.issues.get_mut("10042").unwrap().project_key = "A_1".into();
    let f = Arc::new(f);
    let mapped = Target {
        site: Some(SITE),
        issue_id: "10042",
        issue_key: "A_1-7",
    };
    assert_eq!(
        comment(&at(&f, &s), &mapped, "x", 1).outcome,
        WriteOutcome::Done
    );
    let unmapped = Target {
        site: Some(SITE),
        issue_id: "10042",
        issue_key: "A_2-7",
    };
    assert_eq!(
        comment(&at(&f, &s), &unmapped, "x", 1).reason,
        Some(WriteReason::NotMapped)
    );
}

#[test]
fn the_comment_posted_is_byte_for_byte_the_one_shown() {
    let f = fake("In Progress", None);
    let shown = "  Fixed in the PR linked above.\n• Retried callbacks keep state.\n\nPull request: https://github.com/a/b/pull/7\n";
    let r = comment(&at(&f, &hb_settings(None)), &T, shown, 1);
    assert_eq!(r.outcome, WriteOutcome::Done);
    assert_eq!(*f.comment_bodies.lock().unwrap(), vec![shown.to_string()]);
}

#[test]
fn the_worklog_ends_now() {
    let f = fake("In Progress", None);
    let r = worklog(&at(&f, &hb_settings(None)), &T, 120, 1_000_000);
    assert_eq!(r.outcome, WriteOutcome::Done);
    assert_eq!(writes(&f), vec!["add_worklog 10042 120"]);
}

#[test]
fn validation_names_the_bad_line() {
    let field = |l: HandBackLines| {
        validate(&l).unwrap_err().detail.unwrap()["field"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert!(validate(&all_lines()).is_ok());
    assert!(validate(&HandBackLines::default()).is_ok());
    let empty = HandBackLines {
        comment: Some(" \n".into()),
        ..HandBackLines::default()
    };
    assert_eq!(field(empty), "comment.body");
    let long = HandBackLines {
        comment: Some("x".repeat(COMMENT_MAX_BYTES + 1)),
        ..HandBackLines::default()
    };
    assert_eq!(field(long), "comment.body");
    let at_cap = HandBackLines {
        comment: Some("x".repeat(COMMENT_MAX_BYTES)),
        ..HandBackLines::default()
    };
    assert!(validate(&at_cap).is_ok());
    let short = HandBackLines {
        worklog_seconds: Some(59),
        ..HandBackLines::default()
    };
    assert_eq!(field(short), "worklog.seconds");
}

/// FR-30: no core path besides this file calls a `JiraClient` write method. Scans every
/// production slice of `src/` for `.transition(`, `.add_comment(`, `.add_worklog(` callers;
/// the trait (`client.rs`) and its one implementation (`rest.rs`) only define them.
#[test]
fn no_other_core_path_calls_a_write_method() {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let p = entry.unwrap().path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(p);
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    walk(&root, &mut files);
    assert!(files.len() > 50, "{}", files.len());
    let mut offenders = Vec::new();
    for path in files {
        let rel = path
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        // `*_tests.rs` are `#[cfg(test)] #[path]` modules: test code only.
        // `writes/` holds the module's children (the mirror's writes). `named_client.rs` is a
        // `JiraClient` over another one.
        if rel == "jira/writes.rs"
            || rel == "jira/named_client.rs"
            || rel.starts_with("jira/writes/")
            || rel.ends_with("_tests.rs")
        {
            continue;
        }
        let src = std::fs::read_to_string(&path)
            .unwrap()
            .replace("\r\n", "\n");
        let prod = ["#[cfg(test)]\nmod ", "#[cfg(test)]\npub mod "]
            .iter()
            .filter_map(|m| src.find(m))
            .min()
            .map_or(src.as_str(), |i| &src[..i]);
        for call in [".transition(", ".add_comment(", ".add_worklog("] {
            if prod.contains(call) {
                offenders.push(format!("{rel} calls {call}"));
            }
        }
    }
    assert!(offenders.is_empty(), "{offenders:?}");
}

/// jira-cohorte-bridge FR-10: a cohorte-driven ticket's writes are refused as
/// `skipped / cohorte`, one result per requested line, and the wire says `cohorte`.
#[test]
fn a_cohorte_driven_ticket_skips_every_write_with_reason_cohorte() {
    let lines = HandBackLines {
        transition: true,
        comment: Some("done".into()),
        worklog_seconds: None,
    };
    for (why, wire) in [
        (WriteReason::Cohorte, "cohorte"),
        (WriteReason::Ambiguous, "ambiguous"),
    ] {
        let out = hand_back_skipped(&lines, why, 9);
        assert_eq!(out.len(), 2);
        assert!(out
            .iter()
            .all(|r| r.outcome == WriteOutcome::Skipped && r.reason == Some(why)));
        assert_eq!(out[1].kind, JiraWriteKind::HandBackComment);
        assert_eq!(
            serde_json::to_value(start_skipped(why, 3)).unwrap(),
            json!({"kind": "startTransition", "outcome": "skipped", "reason": wire, "at": 3})
        );
    }
}

// ---- which account writes (jira-multi-account FR-46, FR-47) ----

const A: &str = SITE;
const B: &str = "client-b.atlassian.net";

/// Neither a ticket without a site nor one of a site nobody is on reaches any Jira.
#[test]
fn a_ref_without_site_makes_no_request() {
    let f = fake("To Do", Some(&["In Progress", "In Review"]));
    let mut s = hb_settings(Some("In Review"));
    s.connections[0].start_status = Some("In Progress".into());
    for site in [None, Some(""), Some(B)] {
        let target = Target { site, ..T };
        let mut out = hand_back(&|| Ok(at(&f, &s)), &target, &all_lines(), 1);
        out.push(start_transition(&at(&f, &s), &target, true, 1));
        assert_eq!(out.len(), 4);
        for r in out {
            assert_eq!(r.outcome, WriteOutcome::Skipped, "{r:?}");
            assert_eq!(r.reason, Some(WriteReason::NotMapped), "{r:?}");
        }
    }
    assert!(f.calls().is_empty(), "{:?}", f.calls());
}

/// Two accounts connected for real, over an HTTP layer that answers by host and token. `WEB` is
/// mapped with A for one Francois project and with B for another, and both sites have a `WEB-12`
/// whose id is `12`: nothing but the site tells the two tickets apart.
struct Two {
    dir: Tmp,
    sites: Arc<Sites>,
    all: Connections,
    a: String,
    b: String,
}

fn two() -> Two {
    let sites = Arc::new(Sites::default());
    let all = Connections::new(sites.clone());
    let dir = Tmp::new();
    let connect = |site: &str, token: &str| {
        sites.accept(&creds(site, "me@example.com", token));
        all.connect(dir.path(), input(site, "me@example.com", token))
            .unwrap()
            .id
    };
    let (a, b) = (connect(A, "tok-a"), connect(B, "tok-b"));
    sites.workflow(A, &["À faire", "En cours", "En revue"]);
    sites.workflow(B, &["Todo", "Doing", "Checking"]);
    sites.ticket(A, "12", "WEB-12", "À faire");
    sites.ticket(B, "12", "WEB-12", "Todo");
    let options = |id: &str, start: &str, back: &str| JiraConnectionOptions {
        connection_id: id.into(),
        start_status: Some(start.into()),
        hand_back_status: Some(back.into()),
        ..JiraConnectionOptions::default()
    };
    let mut settings = JiraSettings {
        mappings: vec![mapped(&a, "WEB", "p1"), mapped(&b, "WEB", "p2")],
        connections: vec![
            options(&a, "En cours", "En revue"),
            options(&b, "Doing", "Checking"),
        ],
        ..JiraSettings::default()
    };
    settings.writes.worklog = true;
    let t = Two {
        dir,
        sites,
        all,
        a,
        b,
    };
    t.save(&settings);
    t.sites.forget();
    t
}

impl Two {
    fn save(&self, settings: &JiraSettings) {
        let who = self.all.accounts(self.dir.path()).unwrap();
        settings_file::save_settings(self.dir.path(), settings, &who).unwrap();
    }
    /// What the app reads before each write.
    fn routes(&self) -> Result<Routes, AppError> {
        let dir = self.dir.path();
        let who = self.all.accounts(dir)?;
        let settings = load_settings(dir)?.known_to(&who.all);
        Ok(Routes::new(settings, &self.all.all(dir)?))
    }
    /// The writes a host received: path and body.
    fn written(&self, host: &str) -> Vec<String> {
        let all = self.sites.writes.lock().unwrap();
        all.iter()
            .filter(|w| w.host == host)
            .map(|w| w.path.clone())
            .collect()
    }
    fn remove(&self, id: &str) {
        self.all
            .remove(self.dir.path(), self.dir.path(), id)
            .unwrap();
    }
}

fn web_12(site: &'static str) -> Target<'static> {
    Target {
        site: Some(site),
        issue_id: "12",
        issue_key: "WEB-12",
    }
}

/// The four writes of one ticket, its start included.
fn all_four(t: &Two, site: &'static str) -> Vec<JiraWriteResult> {
    let mut out = vec![start_transition(
        &t.routes().unwrap(),
        &web_12(site),
        true,
        1,
    )];
    out.extend(hand_back(&|| t.routes(), &web_12(site), &all_lines(), 2));
    out
}

#[test]
fn each_write_uses_its_tickets_connection() {
    for (mine, other, token) in [(B, A, "tok-b"), (A, B, "tok-a")] {
        let t = two();
        let out = all_four(&t, mine);
        assert_eq!(out.len(), 4);
        assert!(
            out.iter().all(|r| r.outcome == WriteOutcome::Done),
            "{out:?}"
        );
        assert_eq!(
            t.written(mine),
            vec![
                "issue/12/transitions",
                "issue/12/transitions",
                "issue/12/comment",
                "issue/12/worklog"
            ]
        );
        // Not one request, read or write, for the other ticket of the same key and id.
        let signed = basic_auth(&creds(mine, "me@example.com", token));
        let seen = t.sites.seen.lock().unwrap().clone();
        assert!(!seen.is_empty());
        assert!(seen
            .iter()
            .all(|r| *r == (mine.to_string(), signed.clone())));
        assert!(t.written(other).is_empty());
    }
}

#[test]
fn the_hand_back_status_is_the_connections() {
    let t = two();
    all_four(&t, B);
    assert_eq!(t.sites.status_of(B, "12"), "Checking");
    assert_eq!(t.sites.status_of(A, "12"), "À faire");
    // And the start's: one step back, with only the start.
    let t = two();
    start_transition(&t.routes().unwrap(), &web_12(A), true, 1);
    assert_eq!(t.sites.status_of(A, "12"), "En cours");
    assert_eq!(t.sites.status_of(B, "12"), "Todo");
}

/// The account goes while a session works its ticket: not one request — not through the other
/// account of the same site either.
#[test]
fn a_connection_removed_mid_session_writes_nothing() {
    let t = two();
    t.sites.accept(&creds(B, "second@example.com", "tok-b2"));
    t.all
        .connect(t.dir.path(), input(B, "second@example.com", "tok-b2"))
        .unwrap();
    // What the session holds: its record, with a criterion ticked.
    let (work, dir) = (WorkStore::default(), t.dir.path());
    let ticket = TicketIdentity::new(Some(B), "12");
    work.ensure(dir, &ticket, "WEB-12", &["s1".into()]).unwrap();
    work.align(dir, &ticket, &["It works".into()]);
    let before = work.set_criterion(dir, &ticket, 0, true).unwrap();
    t.remove(&t.b);
    t.sites.forget();
    for r in all_four(&t, B) {
        assert_eq!(r.outcome, WriteOutcome::Skipped, "{r:?}");
        assert_eq!(r.reason, Some(WriteReason::NotMapped), "{r:?}");
    }
    assert_eq!(t.sites.requests(), 0);
    assert_eq!(WorkStore::default().get(dir, &ticket), Some(before));
    // A's ticket is as before.
    assert!(all_four(&t, A)
        .iter()
        .all(|r| r.outcome == WriteOutcome::Done));
}

#[test]
fn a_connection_removed_between_two_lines_stops_the_next() {
    let t = two();
    let asked = std::cell::Cell::new(0);
    let routes = || {
        asked.set(asked.get() + 1);
        if asked.get() == 2 {
            t.remove(&t.b);
        }
        t.routes()
    };
    let out = hand_back(&routes, &web_12(B), &all_lines(), 1);
    assert_eq!(out[0].outcome, WriteOutcome::Done);
    assert_eq!(out[1].reason, Some(WriteReason::NotMapped));
    assert_eq!(out[2].reason, Some(WriteReason::NotMapped));
    assert_eq!(t.written(B), vec!["issue/12/transitions"]);
}

/// Disconnected is not removed: the write fails, names the account, and can be retried.
#[test]
fn a_disconnected_account_fails_its_writes_by_name() {
    let t = two();
    t.all.disconnect(t.dir.path(), &t.b).unwrap();
    for r in all_four(&t, B) {
        assert_eq!(r.outcome, WriteOutcome::Failed, "{r:?}");
        let e = r.error.unwrap();
        assert_eq!(e.code, ErrorCode::JiraNotConnected);
        assert!(e.message.starts_with("client-b: "), "{}", e.message);
        assert_eq!(e.detail.unwrap()["connectionId"], t.b.as_str());
    }
    assert_eq!(t.sites.requests(), 0);
}

/// FR-47: the ticket moved to a project mapped with the other account of the site — that one
/// writes, with its own status.
#[test]
fn a_moved_ticket_resolves_once() {
    let t = two();
    let second = creds(A, "second@example.com", "tok-a2");
    t.sites.accept(&second);
    let a2 = t
        .all
        .connect(t.dir.path(), input(A, "second@example.com", "tok-a2"))
        .unwrap()
        .id;
    let mut s = load_settings(t.dir.path()).unwrap();
    s.mappings.push(mapped(&a2, "NEW", "p3"));
    s.connections.push(JiraConnectionOptions {
        connection_id: a2,
        hand_back_status: Some("En cours".into()),
        ..JiraConnectionOptions::default()
    });
    t.save(&s);
    t.sites.ticket(A, "12", "NEW-3", "À faire");
    t.sites.forget();
    let out = hand_back(&|| t.routes(), &web_12(A), &all_lines(), 1);
    assert!(
        out.iter().all(|r| r.outcome == WriteOutcome::Done),
        "{out:?}"
    );
    assert_eq!(t.sites.status_of(A, "12"), "En cours");
    let writers: Vec<String> = t
        .sites
        .writes
        .lock()
        .unwrap()
        .iter()
        .map(|w| w.authorization.clone())
        .collect();
    assert_eq!(writers, vec![basic_auth(&second); 3]);

    // To a project nobody mapped on that site — `B` having it does not matter.
    let mut s = load_settings(t.dir.path()).unwrap();
    s.mappings.push(mapped(&t.b, "SEC", "p4"));
    t.save(&s);
    t.sites.ticket(A, "12", "SEC-1", "À faire");
    t.sites.forget();
    let out = hand_back(&|| t.routes(), &web_12(A), &all_lines(), 1);
    assert!(out.iter().all(|r| r.reason == Some(WriteReason::NotMapped)));
    assert!(t.sites.writes.lock().unwrap().is_empty());
    let hosts = t.sites.seen.lock().unwrap().clone();
    assert!(hosts.iter().all(|(h, _)| h == A));
}

/// `jira_get` goes the same way, and reads the criteria where that account says they are.
#[test]
fn a_ticket_is_read_with_its_own_account_and_criteria_source() {
    use crate::jira::tickets::get;
    use crate::jira::CriteriaSource;
    let t = two();
    let mut s = load_settings(t.dir.path()).unwrap();
    s.connections[1].criteria_source = CriteriaSource::Field {
        field_id: "customfield_1".into(),
    };
    t.save(&s);
    let d = get(&t.routes().unwrap(), B, "WEB-12").unwrap();
    assert_eq!(
        (d.summary.site.as_str(), &d.summary.connection_id),
        (B, &t.b)
    );
    assert_eq!(d.summary.project_id, "p2");
    assert_eq!(d.criteria, vec!["from the field of client-b.atlassian.net"]);
    assert_eq!(d.transitions.start.to, "Doing");
    assert_eq!(d.transitions.hand_back.to, "Checking");
    let d = get(&t.routes().unwrap(), A, "WEB-12").unwrap();
    assert_eq!(
        (d.summary.connection_id, d.criteria.len()),
        (t.a.clone(), 0)
    );

    t.remove(&t.b);
    t.sites.forget();
    let e = get(&t.routes().unwrap(), B, "WEB-12").unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraProjectNotMapped);
    assert_eq!(e.detail.unwrap(), json!({ "projectKey": "WEB", "site": B }));
    assert_eq!(t.sites.requests(), 0);
}
