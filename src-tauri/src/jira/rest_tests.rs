//! `RestClient` against the JI-0 fixtures through a fake HTTP layer — never a live site.

use super::*;
use crate::jira::StatusCategory;
use std::collections::VecDeque;
use std::sync::Mutex;

fn fixture(path: &str) -> Vec<u8> {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/jira/rest")
        .join(path);
    std::fs::read(p).unwrap()
}

fn fixture_json(path: &str) -> Value {
    serde_json::from_slice(&fixture(path)).unwrap()
}

/// What the fake saw: everything but the header, which tests check separately.
#[derive(Clone, Debug, PartialEq)]
struct Seen {
    method: &'static str,
    url: String,
    body: Option<Value>,
}

#[derive(Default)]
struct FakeHttp {
    replies: Mutex<VecDeque<Result<HttpResponse, TransportFailure>>>,
    seen: Mutex<Vec<Seen>>,
    auth: Mutex<Vec<String>>,
}

impl Http for FakeHttp {
    fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
        self.seen.lock().unwrap().push(Seen {
            method: req.method,
            url: req.url.clone(),
            body: req.body.clone(),
        });
        self.auth.lock().unwrap().push(req.authorization.clone());
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("an unexpected request")
    }
}

fn ok(status: u16, body: Vec<u8>) -> Result<HttpResponse, TransportFailure> {
    Ok(HttpResponse {
        status,
        body,
        ..Default::default()
    })
}

fn creds() -> Credentials {
    Credentials {
        site: "thebidouilleagency.atlassian.net".into(),
        email: "reporter@example.com".into(),
        token: "ATATT-secret-token".into(),
    }
}

fn client(replies: Vec<Result<HttpResponse, TransportFailure>>) -> (RestClient, Arc<FakeHttp>) {
    let fake = Arc::new(FakeHttp {
        replies: Mutex::new(replies.into()),
        ..Default::default()
    });
    let slot = Arc::new(CredentialSlot::default());
    slot.set(Some(creds()));
    (RestClient::new(Box::new(fake.clone()), slot), fake)
}

fn seen(f: &FakeHttp) -> Vec<Seen> {
    f.seen.lock().unwrap().clone()
}

const BASE: &str = "https://thebidouilleagency.atlassian.net/rest/api/3";

#[test]
fn every_request_carries_basic_email_colon_token() {
    let (c, f) = client(vec![ok(200, fixture("myself.json"))]);
    c.whoami().unwrap();
    // base64("reporter@example.com:ATATT-secret-token")
    assert_eq!(
        f.auth.lock().unwrap()[0],
        "Basic cmVwb3J0ZXJAZXhhbXBsZS5jb206QVRBVFQtc2VjcmV0LXRva2Vu"
    );
}

#[test]
fn whoami_reads_myself() {
    let (c, f) = client(vec![ok(200, fixture("myself.json"))]);
    let w = c.whoami().unwrap();
    assert_eq!(w.site.as_deref(), Some("thebidouilleagency.atlassian.net"));
    let u = w.user.unwrap();
    assert_eq!(u.display_name, "Reporter One");
    assert_eq!(u.account_id, "557058:00000000-0000-0000-0000-000000000001");
    assert_eq!(
        seen(&f),
        vec![Seen {
            method: "GET",
            url: format!("{BASE}/myself"),
            body: None
        }]
    );
}

#[test]
fn no_saved_token_is_not_connected_and_sends_nothing() {
    let fake = Arc::new(FakeHttp::default());
    let c = RestClient::new(Box::new(fake.clone()), Arc::new(CredentialSlot::default()));
    assert_eq!(c.whoami().unwrap_err().code, ErrorCode::JiraNotConnected);
    assert_eq!(
        c.search("x", 1).unwrap_err().code,
        ErrorCode::JiraNotConnected
    );
    assert!(seen(&fake).is_empty());
}

#[test]
fn probe_with_uses_the_candidate_credentials_only() {
    let fake = Arc::new(FakeHttp {
        replies: Mutex::new(vec![ok(401, Vec::new())].into()),
        ..Default::default()
    });
    let e = RestClient::probe_with(&fake, creds()).unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraNotConnected);
    assert!(!e.message.contains("secret"));
    assert_eq!(seen(&fake)[0].url, format!("{BASE}/myself"));
}

#[test]
fn search_posts_search_jql_like_the_fixture_and_reads_the_page() {
    let (c, f) = client(vec![ok(200, fixture("search_jql.json"))]);
    let page = c.search("project = FRAN", 50).unwrap();
    assert_eq!(page.issues.len(), 5);
    assert_eq!(page.total, None);
    let s = &seen(&f)[0];
    assert_eq!(
        (s.method, s.url.as_str()),
        ("POST", &*format!("{BASE}/search/jql"))
    );
    let body = s.body.as_ref().unwrap();
    // Same keys as research `requests/search_jql.json`.
    let want = fixture_json("requests/search_jql.json");
    let keys = |v: &Value| {
        let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    };
    assert_eq!(keys(body), keys(&want));
    assert_eq!(body["jql"], "project = FRAN");
    assert_eq!(body["maxResults"], 50);
    assert!(body["fields"].as_array().unwrap().contains(&j!("status")));
}

#[test]
fn an_empty_search_is_an_empty_last_page() {
    let (c, _) = client(vec![ok(200, fixture("search_jql_empty.json"))]);
    let page = c.search("x", 50).unwrap();
    assert!(page.issues.is_empty());
}

#[test]
fn a_refused_jql_is_jql_invalid_with_jiras_message() {
    let body = br#"{"errorMessages":["Field 'nope' does not exist."],"errors":{}}"#.to_vec();
    let (c, _) = client(vec![ok(400, body)]);
    let e = c.search("nope = 1", 50).unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraJqlInvalid);
    assert_eq!(e.detail.unwrap()["message"], "Field 'nope' does not exist.");
}

#[test]
fn issue_reads_every_field_and_maps_404_to_not_found() {
    let (c, f) = client(vec![
        ok(200, fixture("issue_FRAN-27.json")),
        ok(404, fixture("error_issue_not_found.json")),
    ]);
    let i = c.issue("FRAN-27").unwrap();
    assert_eq!((i.id.as_str(), i.key.as_str()), ("10087", "FRAN-27"));
    assert_eq!(i.status.name, "À faire");
    assert_eq!(seen(&f)[0].url, format!("{BASE}/issue/FRAN-27?fields=*all"));
    assert_eq!(
        c.issue("FRAN-999").unwrap_err().code,
        ErrorCode::JiraTicketNotFound
    );
}

#[test]
fn an_id_that_is_not_a_key_never_reaches_a_url() {
    let (c, f) = client(vec![]);
    for bad in ["../myself", "FRAN-1?x", "a b", ""] {
        assert_eq!(
            c.issue(bad).unwrap_err().code,
            ErrorCode::JiraTicketNotFound
        );
    }
    assert!(seen(&f).is_empty());
}

#[test]
fn comments_ask_newest_first_and_return_oldest_first() {
    let (c, f) = client(vec![ok(200, fixture("comments_one.json"))]);
    let got = c.comments("10087", 10).unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(
        seen(&f)[0].url,
        format!("{BASE}/issue/10087/comment?orderBy=-created&maxResults=10")
    );
    let (c, _) = client(vec![ok(200, fixture("comments_FRAN-27.json"))]);
    assert!(c.comments("10087", 10).unwrap().is_empty());
}

#[test]
fn transitions_list_what_the_workflow_offers() {
    let (c, f) = client(vec![ok(200, fixture("transitions_FRAN-27.json"))]);
    let t = c.transitions("10087").unwrap();
    let en_cours = t.iter().find(|t| t.to.name == "En cours").unwrap();
    assert_eq!(en_cours.id, "21");
    assert_eq!(en_cours.to.category, StatusCategory::InProgress);
    assert_eq!(seen(&f)[0].url, format!("{BASE}/issue/10087/transitions"));
}

#[test]
fn transition_posts_the_id_like_the_fixture_and_takes_204() {
    let (c, f) = client(vec![ok(204, Vec::new())]);
    c.transition("10087", "21").unwrap();
    let s = &seen(&f)[0];
    assert_eq!(
        (s.method, s.url.as_str()),
        ("POST", &*format!("{BASE}/issue/10087/transitions"))
    );
    assert_eq!(
        s.body.as_ref().unwrap(),
        &fixture_json("requests/transition.json")
    );
}

#[test]
fn a_refused_transition_is_write_failed_with_jiras_message() {
    let body =
        br#"{"errorMessages":["Transition id '99' is not valid for this issue."],"errors":{}}"#
            .to_vec();
    let (c, _) = client(vec![ok(400, body)]);
    let e = c.transition("10087", "99").unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraWriteFailed);
    assert!(e.message.contains("not valid"));
    // A non-numeric transition id is refused before any request.
    let (c, f) = client(vec![]);
    assert_eq!(
        c.transition("10087", "21&x").unwrap_err().code,
        ErrorCode::JiraWriteFailed
    );
    assert!(seen(&f).is_empty());
}

#[test]
fn add_comment_posts_adf_like_the_fixture() {
    let (c, f) = client(vec![ok(201, fixture("comment_create_response.json"))]);
    c.add_comment("10087", "Spike FRAN-27 : commentaire de test, à supprimer.")
        .unwrap();
    let s = &seen(&f)[0];
    assert_eq!(
        (s.method, s.url.as_str()),
        ("POST", &*format!("{BASE}/issue/10087/comment"))
    );
    assert_eq!(
        s.body.as_ref().unwrap(),
        &fixture_json("requests/comment_create.json")
    );
}

#[test]
fn text_to_adf_keeps_paragraphs_and_line_breaks() {
    let doc = text_to_adf("Done:\r\n- a\n- b\n\n\nPR #12");
    let content = doc["content"].as_array().unwrap();
    assert_eq!(content.len(), 2);
    let first = content[0]["content"].as_array().unwrap();
    assert_eq!(first[0], j!({"type":"text","text":"Done:"}));
    assert_eq!(first[1], j!({"type":"hardBreak"}));
    assert_eq!(first.len(), 5);
    assert_eq!(content[1]["content"][0]["text"], "PR #12");
}

#[test]
fn add_worklog_posts_like_the_fixture() {
    let (c, f) = client(vec![ok(201, b"{}".to_vec())]);
    // 2026-12-10T11:00:00Z == the fixture's 12:00+0100
    let started = chrono::DateTime::parse_from_rfc3339("2026-12-10T11:00:00Z")
        .unwrap()
        .timestamp_millis();
    c.add_worklog("10087", 1800, started).unwrap();
    let s = &seen(&f)[0];
    assert_eq!(
        (s.method, s.url.as_str()),
        ("POST", &*format!("{BASE}/issue/10087/worklog"))
    );
    let body = s.body.as_ref().unwrap();
    let want = fixture_json("requests/worklog_create.json");
    assert_eq!(body["timeSpentSeconds"], want["timeSpentSeconds"]);
    assert_eq!(body["comment"], want["comment"]);
    assert_eq!(body["started"], "2026-12-10T11:00:00.000+0000");
    // Same instant as the fixture's local-offset form.
    assert_eq!(
        json::parse_time(body["started"].as_str().unwrap()),
        json::parse_time(want["started"].as_str().unwrap())
    );
}

#[test]
fn projects_page_until_is_last() {
    let page1 = j!({ "isLast": false, "values": (0..100).map(|i| j!({"key": format!("P{i}"), "name": "x"})).collect::<Vec<_>>() });
    let page2 = j!({ "isLast": true, "values": [{"key": "FRAN", "name": "Francois"}] });
    let (c, f) = client(vec![
        ok(200, serde_json::to_vec(&page1).unwrap()),
        ok(200, serde_json::to_vec(&page2).unwrap()),
    ]);
    let all = c.projects().unwrap();
    assert_eq!(all.len(), 101);
    assert_eq!(all[100].key, "FRAN");
    let urls: Vec<String> = seen(&f).into_iter().map(|s| s.url).collect();
    assert_eq!(
        urls,
        vec![
            format!("{BASE}/project/search?orderBy=key&maxResults=100&startAt=0"),
            format!("{BASE}/project/search?orderBy=key&maxResults=100&startAt=100"),
        ]
    );
}

/// Hand-written: no changelog was captured by JI-0 (see the fixtures README).
#[test]
fn changelog_keeps_items_since_the_cutoff() {
    let body = j!({
        "isLast": true,
        "values": [
            { "created": "2026-12-10T10:00:00.000+0000", "items": [{ "field": "status", "fromString": "À faire", "toString": "En cours" }] },
            { "created": "2026-12-10T12:00:00.000+0000",
              "author": { "accountId": "acc-lea", "displayName": "Léa M." },
              "items": [{ "field": "status", "fromString": "En cours", "toString": "Terminé" }] }
        ]
    });
    let (c, _) = client(vec![ok(200, serde_json::to_vec(&body).unwrap())]);
    let since = json::parse_time("2026-12-10T11:00:00.000+0000").unwrap();
    let got = c.changelog("10087", since).unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].to.as_deref(), Some("Terminé"));
    // The history's author is who moved it.
    let author = got[0].author.as_ref().unwrap();
    assert_eq!(
        (author.account_id.as_str(), author.display_name.as_str()),
        ("acc-lea", "Léa M.")
    );
}

#[test]
fn statuses_map_to_the_contract_codes() {
    let site = "acme.atlassian.net";
    let r = |status: u16| HttpResponse {
        status,
        ..Default::default()
    };
    let code = |op, status| classify(op, site, &r(status)).code;
    assert_eq!(code(Op::Search, 401), ErrorCode::JiraNotConnected);
    assert_eq!(code(Op::Write, 401), ErrorCode::JiraNotConnected);
    assert_eq!(code(Op::Whoami, 403), ErrorCode::JiraNotConnected);
    assert_eq!(code(Op::IssueRead, 403), ErrorCode::JiraTicketNotFound);
    assert_eq!(code(Op::IssueRead, 404), ErrorCode::JiraTicketNotFound);
    assert_eq!(code(Op::Write, 404), ErrorCode::JiraTicketNotFound);
    assert_eq!(code(Op::Write, 400), ErrorCode::JiraWriteFailed);
    assert_eq!(code(Op::Write, 403), ErrorCode::JiraWriteFailed);
    assert_eq!(code(Op::Search, 400), ErrorCode::JiraJqlInvalid);
    assert_eq!(code(Op::Search, 503), ErrorCode::JiraUnreachable);
    assert_eq!(code(Op::Projects, 418), ErrorCode::JiraUnreachable);
    let limited = classify(
        Op::Search,
        site,
        &HttpResponse {
            status: 429,
            retry_after: Some(30),
            ..Default::default()
        },
    );
    assert_eq!(limited.code, ErrorCode::JiraUnreachable);
    assert!(limited.message.contains("30 s"));
}

#[test]
fn offline_is_unreachable_and_names_the_site_only() {
    let (c, _) = client(vec![Err(TransportFailure("the connection failed"))]);
    let e = c.whoami().unwrap_err();
    assert_eq!(e.code, ErrorCode::JiraUnreachable);
    assert_eq!(
        e.message,
        "Couldn't reach thebidouilleagency.atlassian.net: the connection failed."
    );
    // Only the fixed phrase crosses IPC — no URL, no header, no ureq text.
    assert_eq!(
        e.detail,
        Some(serde_json::json!({ "transport": "the connection failed" }))
    );
}

#[test]
fn each_transport_kind_has_a_plain_phrase() {
    use crate::jira::rest::transport_kind;
    assert_eq!(
        transport_kind(ureq::ErrorKind::Dns),
        "the name did not resolve (DNS)"
    );
    assert!(transport_kind(ureq::ErrorKind::Io).contains("TLS"));
    assert_eq!(
        transport_kind(ureq::ErrorKind::TooManyRedirects),
        "it redirected"
    );
}

#[test]
fn an_oversized_body_is_output_invalid() {
    let (c, _) = client(vec![Ok(HttpResponse {
        status: 200,
        body: b"{}".to_vec(),
        capped: true,
        retry_after: None,
    })]);
    assert_eq!(c.whoami().unwrap_err().code, ErrorCode::JiraOutputInvalid);
}

#[test]
fn no_error_ever_carries_the_token_or_the_header() {
    let echo = br#"{"errorMessages":["bad"],"errors":{}}"#.to_vec();
    for status in [400u16, 401, 403, 404, 429, 500] {
        for op in [
            Op::Whoami,
            Op::Projects,
            Op::Search,
            Op::IssueRead,
            Op::Write,
        ] {
            let e = classify(
                op,
                "acme.atlassian.net",
                &HttpResponse {
                    status,
                    body: echo.clone(),
                    ..Default::default()
                },
            );
            let text = serde_json::to_string(&e).unwrap();
            assert!(
                !text.contains("secret") && !text.contains("Basic"),
                "{text}"
            );
        }
    }
}

#[test]
fn jira_messages_are_sanitised_and_capped() {
    let long = "x".repeat(2000);
    let body = format!(
        r#"{{"errorMessages":["a\u001b[31m b\n c", "{long}"],"errors":{{"summary":"required"}}}}"#
    );
    let m = jira_message(body.as_bytes());
    assert!(m.starts_with("a[31m b c;"));
    assert!(m.len() <= MESSAGE_MAX);
    assert_eq!(jira_message(b"<html>gateway</html>"), "");
}
