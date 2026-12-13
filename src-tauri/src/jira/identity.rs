//! jira-multi-account FR-12 – FR-15: which ticket is which. Jira's issue ids and keys are unique
//! within one site only, so a ticket is **its site + its issue id** — never the connection: two
//! accounts of one site see one ticket, and it survives *Remove* then *reconnect*.
//!
//! Two forms, nowhere else redefined: [`TicketIdentity`] on the wire, [`ticket_uid`] as a map key
//! (the frontend's twin is `src/lib/ticket-uid.ts`, tested on the same vectors).

use super::credentials::normalize_site;
use super::ConnectionSettings;
use serde::{Deserialize, Serialize};

/// FR-13: `<site>/<id>`, or the bare `<id>` when the site is unknown. A site holds no `/` and an
/// id is digits, so the two never collide.
pub fn ticket_uid(site: Option<&str>, id: &str) -> String {
    match site.filter(|s| !s.is_empty()) {
        Some(site) => format!("{site}/{id}"),
        None => id.to_string(),
    }
}

/// contract `TicketIdentity`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TicketIdentity {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    pub ticket_id: String,
}

impl TicketIdentity {
    pub fn new(site: Option<&str>, ticket_id: &str) -> Self {
        TicketIdentity {
            site: site.map(str::to_string),
            ticket_id: ticket_id.to_string(),
        }
    }

    pub fn uid(&self) -> String {
        ticket_uid(self.site.as_deref(), &self.ticket_id)
    }
}

/// `TicketRef` (contract/ticket-ref.ts, re-exported by common.ts) — `SessionMeta.ticket` (FR-19).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TicketRef {
    pub id: String,
    pub key: String,
    pub url: String,
    pub summary: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// FR-14: absent only on a ref from before this field whose `url` cannot be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
}

impl TicketRef {
    pub fn identity(&self) -> TicketIdentity {
        TicketIdentity::new(self.site.as_deref(), &self.id)
    }

    /// FR-17: a ref saved before `site` existed takes the host of its `url`, when that is a host
    /// Francois could be connected to. Otherwise it stays without one — never dropped for it.
    pub fn fill_site(mut self) -> Self {
        if self.site.is_none() {
            self.site = host_of(&self.url);
        }
        self
    }
}

/// The site an `https` address is on. A host without a dot is refused: `normalize_site` would read
/// it as the short name of an Atlassian site, which an address never holds.
fn host_of(url: &str) -> Option<String> {
    let rest = url.trim().strip_prefix("https://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    normalize_site(host).ok().filter(|_| host.contains('.'))
}

/// FR-15: whether the connection on `connection_site` is the one for a ticket of `ticket_site`.
/// Never for a ticket whose site is unknown, nor without a connection (an empty site).
pub fn covers(connection_site: &str, ticket_site: Option<&str>) -> bool {
    !connection_site.is_empty() && ticket_site == Some(connection_site)
}

impl ConnectionSettings {
    /// FR-15 / FR-25, for the paths that use the first connection whatever the ticket: its settings
    /// as they apply to a ticket of `ticket_site`. On another site nothing is mapped, so every
    /// path that reads or writes ends on *not mapped* before any request.
    pub fn for_ticket(mut self, connection_site: &str, ticket_site: Option<&str>) -> Self {
        if !covers(connection_site, ticket_site) {
            self.mappings.clear();
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::fake::FakeClient;
    use crate::jira::writes::{hand_back, start_transition, HandBackLines, Target};
    use crate::jira::{JiraProjectMapping, WriteOutcome, WriteReason};
    use serde_json::json;

    fn old_ref(url: &str) -> TicketRef {
        serde_json::from_value(
            json!({"id":"10086","key":"A_1-7","url":url,"summary":"s","type":"Bug"}),
        )
        .unwrap()
    }

    /// The same vectors as `src/lib/ticket-uid.test.ts`.
    #[test]
    fn ticket_uids_are_the_site_and_the_id() {
        for (site, id, uid) in [
            (
                Some("acme.atlassian.net"),
                "10086",
                "acme.atlassian.net/10086",
            ),
            (
                Some("client-b.atlassian.net"),
                "10086",
                "client-b.atlassian.net/10086",
            ),
            (Some("jira.example.com"), "7", "jira.example.com/7"),
            (Some(""), "10086", "10086"),
            (None, "10086", "10086"),
        ] {
            assert_eq!(ticket_uid(site, id), uid);
            assert_eq!(TicketIdentity::new(site, id).uid(), uid);
        }
    }

    #[test]
    fn an_old_ref_takes_the_host_of_its_url() {
        for (url, site) in [
            (
                "https://acme.atlassian.net/browse/A_1-7",
                Some("acme.atlassian.net"),
            ),
            ("https://ACME.atlassian.net?x=1", Some("acme.atlassian.net")),
            ("https://jira.example.com", Some("jira.example.com")),
            ("http://acme.atlassian.net/browse/A_1-7", None),
            ("https://acme.atlassian.net:8443/browse/A_1-7", None),
            ("https://me@acme.atlassian.net/browse/A_1-7", None),
            ("https://localhost/browse/A_1-7", None),
            ("https:///browse/A_1-7", None),
            ("acme.atlassian.net/browse/A_1-7", None),
            ("", None),
        ] {
            let r = old_ref(url).fill_site();
            assert_eq!(r.site.as_deref(), site, "{url}");
            assert_eq!(r.key, "A_1-7", "{url}");
        }
        // A site already there is the connection's, whatever the url says.
        let mut r = old_ref("https://elsewhere.example.com/browse/A_1-7");
        r.site = Some("acme.atlassian.net".into());
        assert_eq!(r.clone().fill_site(), r);
    }

    #[test]
    fn a_ref_round_trips_with_and_without_its_site() {
        let old = old_ref("u");
        assert_eq!(
            serde_json::to_value(&old).unwrap(),
            json!({"id":"10086","key":"A_1-7","url":"u","summary":"s","type":"Bug"})
        );
        let new = old_ref("https://acme.atlassian.net/browse/A_1-7").fill_site();
        let v = serde_json::to_value(&new).unwrap();
        assert_eq!(v["site"], "acme.atlassian.net");
        assert_eq!(serde_json::from_value::<TicketRef>(v).unwrap(), new);
        assert_eq!(
            serde_json::to_value(new.identity()).unwrap(),
            json!({"site":"acme.atlassian.net","ticketId":"10086"})
        );
        assert_eq!(
            serde_json::to_value(old.identity()).unwrap(),
            json!({"ticketId":"10086"})
        );
    }

    const A: &str = "acme.atlassian.net";
    const B: &str = "client-b.atlassian.net";

    /// `ORB` mapped, every write on and its status picked.
    fn settings() -> ConnectionSettings {
        let mut s = ConnectionSettings {
            mappings: vec![JiraProjectMapping {
                jira_project_key: "ORB".into(),
                project_id: "p".into(),
                ..JiraProjectMapping::default()
            }],
            ..ConnectionSettings::default()
        };
        s.start_status = Some("In Progress".into());
        s.hand_back_status = Some("In Review".into());
        s.writes.worklog = true;
        s
    }

    /// FR-14 / FR-15: neither a ticket without a site nor one of another site reaches the
    /// connection's Jira — each write is `skipped / notMapped`, with no request.
    #[test]
    fn a_ref_without_site_makes_no_request() {
        let client = FakeClient::default();
        let target = Target {
            issue_id: "10086",
            issue_key: "ORB-1",
        };
        let lines = HandBackLines {
            transition: true,
            comment: Some("Fixed.".into()),
            worklog_seconds: Some(60),
        };
        for ticket_site in [None, Some(B)] {
            let s = settings().for_ticket(A, ticket_site);
            let mut out = hand_back(&client, &s, &target, &lines, 1);
            out.push(start_transition(&client, &s, &target, true, 1));
            assert_eq!(out.len(), 4);
            for r in out {
                assert_eq!(r.outcome, WriteOutcome::Skipped, "{r:?}");
                assert_eq!(r.reason, Some(WriteReason::NotMapped), "{r:?}");
            }
        }
        assert!(client.calls().is_empty(), "{:?}", client.calls());
        // The same writes for this connection's own ticket do go out.
        let s = settings().for_ticket(A, Some(A));
        hand_back(&client, &s, &target, &lines, 1);
        assert!(!client.calls().is_empty());
    }

    #[test]
    fn nothing_is_mapped_for_a_ticket_of_another_site() {
        let (a, b) = (A, B);
        let mapped = |connection: &str, ticket: Option<&str>| {
            let s = settings().for_ticket(connection, ticket);
            s.project_for("ORB").is_some()
        };
        assert!(mapped(a, Some(a)));
        assert!(!mapped(a, Some(b)));
        assert!(!mapped(a, None));
        // No connection at all.
        assert!(!mapped("", Some("")));
        assert!(!mapped("", None));
    }
}
