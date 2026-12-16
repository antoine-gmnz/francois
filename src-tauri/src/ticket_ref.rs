//! `TicketRef` (contract/ticket-ref.ts, re-exported by common.ts): the Jira ticket a session or a
//! fleet step works. A leaf: `jira` owns what a ref means (its identity, its site — `jira::identity`)
//! and `orchestrator` persists refs in a fleet, while `jira` already names `orchestrator`
//! (conventions gate: no new module cycle).

use serde::{Deserialize, Serialize};

/// jira-epic-cohorte FR-2 / cli-companion FR-22: `^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,9}$`.
pub fn is_jira_key(key: &str) -> bool {
    let Some((project, number)) = key.rsplit_once('-') else {
        return false;
    };
    let p = project.as_bytes();
    let n = number.as_bytes();
    !p.is_empty()
        && p.len() <= 50
        && p[0].is_ascii_uppercase()
        && p[1..]
            .iter()
            .all(|&c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
        && !n.is_empty()
        && n.len() <= 10
        && (b'1'..=b'9').contains(&n[0])
        && n.iter().all(u8::is_ascii_digit)
}

/// `SessionMeta.ticket` (jira-tickets FR-19), `TicketStep.ref` (jira-epic-cohorte §5).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TicketRef {
    pub id: String,
    pub key: String,
    pub url: String,
    pub summary: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// jira-multi-account FR-14: absent only on a ref from before this field whose `url` cannot be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::is_jira_key;

    #[test]
    fn a_jira_key_follows_fr_2() {
        let long_ok = format!("A{}-1", "B".repeat(49));
        let long_bad = format!("A{}-1", "B".repeat(50));
        for ok in ["ORB-412", "A_1-7", "A-1234567890", long_ok.as_str()] {
            assert!(is_jira_key(ok), "{ok}");
        }
        for bad in [
            "",
            "ORB",
            "ORB-",
            "-1",
            "orb-1",
            "1RB-1",
            "ORB-0",
            "ORB-01",
            "ORB-1a",
            "OR B-1",
            "ORB-12345678901",
            "ORB-1;rm",
            "ORB-1-2",
            long_bad.as_str(),
        ] {
            assert!(!is_jira_key(bad), "{bad}");
        }
    }
}
