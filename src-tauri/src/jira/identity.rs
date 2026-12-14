//! jira-multi-account FR-12 – FR-15: which ticket is which. Jira's issue ids and keys are unique
//! within one site only, so a ticket is **its site + its issue id** — never the connection: two
//! accounts of one site see one ticket, and it survives *Remove* then *reconnect*.
//!
//! Two forms, nowhere else redefined: [`TicketIdentity`] on the wire, [`ticket_uid`] as a map key
//! (the frontend's twin is `src/lib/ticket-uid.ts`, tested on the same vectors).

use super::credentials::normalize_site;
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

#[cfg(test)]
mod tests {
    use super::*;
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
}
