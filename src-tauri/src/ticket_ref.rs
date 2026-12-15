//! `TicketRef` (contract/ticket-ref.ts, re-exported by common.ts): the Jira ticket a session or a
//! fleet step works. A leaf: `jira` owns what a ref means (its identity, its site — `jira::identity`)
//! and `orchestrator` persists refs in a fleet, while `jira` already names `orchestrator`
//! (conventions gate: no new module cycle).

use serde::{Deserialize, Serialize};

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
