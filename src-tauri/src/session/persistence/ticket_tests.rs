//! jira-tickets FR-19 (JI-4): `SessionMeta.ticket` through the real load/save path.
use super::*;
use crate::jira::TicketRef;
use serde_json::json;

fn base(id: &str) -> Value {
    json!({"id": id, "name": "n", "cwd": "/repo"})
}

fn load(records: Vec<Value>) -> Engine {
    let engine = Engine::default();
    load_session_records(&engine, records, &HashSet::new(), &HashSet::new());
    engine
}

fn ticket() -> TicketRef {
    TicketRef {
        id: "10042".into(),
        key: "ORB-412".into(),
        url: "https://acme.atlassian.net/browse/ORB-412".into(),
        summary: "OAuth state lost when the callback is retried".into(),
        kind: "Bug".into(),
        site: Some("acme.atlassian.net".into()),
    }
}

#[test]
fn a_record_persisted_before_the_ticket_field_loads_and_writes_no_ticket_key() {
    let engine = load(vec![base("plain")]);
    engine
        .with_session("plain", |s| assert!(s.ticket.is_none()))
        .unwrap();
    let saved = persisted_session_records(&engine);
    assert!(!saved[0].as_object().unwrap().contains_key("ticket"));
}

#[test]
fn a_ticket_round_trips_through_save_and_load_unchanged() {
    let mut rec = base("t1");
    rec["ticket"] = serde_json::to_value(ticket()).unwrap();
    let first = load(vec![rec]);
    first
        .with_session("t1", |s| assert_eq!(s.ticket, Some(ticket())))
        .unwrap();
    let saved = persisted_session_records(&first);
    assert_eq!(
        saved[0]["ticket"],
        json!({
            "id": "10042",
            "key": "ORB-412",
            "url": "https://acme.atlassian.net/browse/ORB-412",
            "summary": "OAuth state lost when the callback is retried",
            "type": "Bug",
            "site": "acme.atlassian.net"
        })
    );
    let again = persisted_session_records(&load(saved.clone()));
    assert_eq!(saved, again);
}

/// jira-multi-account FR-17: the record as the version before wrote it.
fn old_record(url: &str) -> Value {
    let mut rec = base("old");
    rec["ticket"] = json!({
        "id": "10042", "key": "ORB-412", "url": url,
        "summary": "OAuth state lost when the callback is retried", "type": "Bug"
    });
    rec
}

#[test]
fn an_old_ticket_takes_its_urls_host() {
    let engine = load(vec![old_record(
        "https://acme.atlassian.net/browse/ORB-412",
    )]);
    engine
        .with_session("old", |s| assert_eq!(s.ticket, Some(ticket())))
        .unwrap();
    let saved = persisted_session_records(&engine);
    assert_eq!(saved[0]["ticket"]["site"], "acme.atlassian.net");
}

#[test]
fn an_unreadable_url_keeps_the_ticket() {
    for url in ["", "orbit/ORB-412", "http://acme.atlassian.net/x"] {
        let engine = load(vec![old_record(url)]);
        let t = engine.with_session("old", |s| s.ticket.clone()).unwrap();
        let t = t.unwrap();
        assert_eq!((t.key.as_str(), t.site), ("ORB-412", None), "{url}");
        let saved = persisted_session_records(&engine);
        assert_eq!(saved[0]["ticket"], old_record(url)["ticket"]);
    }
}

#[test]
fn a_malformed_ticket_loads_as_no_ticket_rather_than_costing_the_record() {
    let mut rec = base("bad");
    rec["ticket"] = json!({"key": "ORB-412"}); // no id/url/summary/type
    let engine = load(vec![rec]);
    engine
        .with_session("bad", |s| assert!(s.ticket.is_none()))
        .unwrap();
}

/// FR-18 / FR-25c: the brief is the first user block of the transcript, and it is still the
/// first after a restart (the transcript file read back), at the full 64 KiB bound.
#[test]
fn the_brief_is_the_first_transcript_block_and_survives_a_reload() {
    let brief = format!(
        "Jira ORB-412 · https://acme.atlassian.net/browse/ORB-412\n\n{}",
        "é\"\\\n".repeat(13_000) // 5 bytes each: ~64 KiB with the key line
    );
    assert!(brief.len() <= crate::jira::start::BRIEF_MAX_BYTES);
    let mut s = crate::session::testutil::test_session();
    s.ticket = Some(ticket());
    s.buf_user("b-brief", brief.clone());
    s.buf_assistant("b2", "On it.".into());
    let path = std::env::temp_dir().join(format!(
        "francois-brief-test-{}.jsonl",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    for b in &s.block_buffer {
        transcript_file::append_at(&path, b);
    }
    let reloaded = parse_transcript(&read_tail(&path, TRANSCRIPT_TAIL_BYTES));
    let _ = std::fs::remove_file(&path);
    let first = &reloaded[0];
    assert!(matches!(first.kind, BlockKind::User));
    assert_eq!(first.block_id, "b-brief");
    assert_eq!(first.text, brief);
    assert_eq!(reloaded.len(), 2);
}
