//! jira-tickets (FRAN-29 / JI-2): the Jira domain. It reads a ticket list through one JQL query
//! and reads one ticket's detail, always through the `JiraClient` trait.
//!
//! Module map (this file owns the shared data model, per the core convention):
//!  * `client`     — the `JiraClient` trait (FR-2) and its transport-neutral types.
//!  * `rest`       — `RestClient`, Jira Cloud REST v3 over `ureq` behind an `Http` seam, the only
//!    implementation (FR-3, decision 1). Nothing else knows the transport.
//!  * `credentials` — the registry of saved connections and their tokens (jira-multi-account
//!    FR-1, FR-2): one user-only token file each, never across IPC.
//!  * `import`     — an older version's single connection, brought into the registry (its FR-10).
//!  * `json`       — Jira's issue / comment / transition JSON → the client types.
//!  * `adf`        — Atlassian Document Format (or plain text) → blocks → text.
//!  * `criteria`   — `extract_criteria` (FR-13) and the criteria-section strip the brief uses.
//!  * `brief`      — the session's first message (FR-14).
//!  * `slug`       — `{slug}` (FR-15).
//!  * `jql`        — the `(<jql>) AND project in (…)` wrapper (FR-16).
//!  * `status`     — the transition preview, never guessed (FR-33).
//!  * `settings`   — Settings › Jira (JI-3, FR-7–FR-12): save validation, the one `jira.json`
//!    write, the orphan sweep, the status names offered to the write pickers.
//!  * `connection` — one connection at run time: its client, probe, gates and cache (its FR-5).
//!  * `named_client` — a connection's client: `RestClient`, its errors naming the account (its FR-9).
//!  * `connections` — all of them, and connect / disconnect / remove / rename (its FR-3–FR-8).
//!  * `tickets`    — list + detail over any client, the per-verb gates and the list cache (FR-5, FR-16, FR-17).
//!  * `start`      — `jira_start` (JI-4, FR-18): input validation and the create → brief → write
//!    order, over injected steps. The session side (`session::commands::ticket`) supplies them,
//!    so this module never reaches into `session` (no `jira <-> session` module cycle).
//!  * `writes`     — the only caller of a `JiraClient` write method (FR-30); JI-4 adds the start
//!    transition (FR-31, FR-33).
//!  * `identity`   — which ticket is which: site + issue id (jira-multi-account FR-12–FR-15).
//!  * `work`       — the ticket work record, `jira-work.json` (JI-7, FR-20/FR-26/FR-27): criteria
//!    checks aligned by text, set only by the user; session proposals in memory.
//!  * `work_migration` — the records saved before a ticket's site was part of its identity (its FR-18).
//!  * `report`     — FR-27's core-authored report prompt and the pure ```francois-criteria parser.
//!  * `link`       — jira-cohorte-bridge FR-2–FR-5 (JI-9): the key-prefix join, pure.
//!  * `bridge_settings` — jira-cohorte-bridge JI-12: Settings › With cohorte — the model, its
//!    validated save into `jira.json` › `cohorte`, and one accessor per concern for JI-10/JI-11.
//!  * `cp4`        — jira-cohorte-bridge JI-11: the CP4 watch — a requester's move in Jira read
//!    as a proposal during `acceptance` only (FR-20), memory only, reads only.
//!  * `bridge`     — jira-cohorte-bridge JI-9: FR-1's gate, the
//!    "is this ticket driven by cohorte" query (FR-10) and the `ticket create` draft (FR-8).
//!  * `commands`   — the Tauri command surface; `connection_commands` has the connections' own.
//!
//! Confidentiality (FR-5, FR-39): no ticket text reaches a log line, and nothing in this module
//! writes the list or a detail to disk. The only files it touches are `jira.json` (written by
//! `settings` alone), `jira-work.json` (written by `work` alone: ids, keys, session ids,
//! check state and criteria strings, FR-39) and, in the app config dir, `jira/connections.json` +
//! `jira/<id>.token` (written by `credentials` alone, the token user-only).

mod adf;
pub mod bridge;
pub mod bridge_settings;
mod brief;
mod client;
mod commands;
mod connection;
mod connection_commands;
mod connections;
pub mod cp4;
mod credentials;
mod criteria;
mod identity;
mod import;
mod jql;
mod json;
pub mod link;
pub mod mirror;
mod named_client;
pub mod report;
mod rest;
mod settings;
mod slug;
pub mod start;
mod status;
#[cfg(test)]
mod testutil;
mod tickets;
pub mod work;
pub mod work_migration;
pub mod writes;

pub use commands::*;
pub use connection_commands::*;
pub use identity::{ticket_uid, TicketIdentity, TicketRef};

use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

/// `francois:jira:event` on Tauri (conventions: `francois://<domain>/event`).
pub const EVENT_CHANNEL: &str = "francois://jira/event";
/// FR-7: the one settings file, in the app data dir.
pub const SETTINGS_FILE: &str = "jira.json";
/// FR-16: one query, at most 50 rows.
pub const LIST_MAX: u32 = 50;
/// FR-14 / FR-17: the brief and the detail carry the last 10 comments.
pub const COMMENTS_MAX: u32 = 10;
pub const DEFAULT_JQL: &str =
    "assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done";
pub const DEFAULT_HEADING: &str = "Acceptance criteria";

// ---------- contract mirror (contract/jira-tickets.ts) ----------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UserRef {
    pub account_id: String,
    pub display_name: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ConnectionState {
    /// Not probed yet (jira-multi-account FR-6).
    Checking,
    SignedOut,
    Connected,
    Error,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Transport {
    Rest,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraConnection {
    pub id: String,
    pub label: String,
    pub state: ConnectionState,
    pub transport: Transport,
    pub site: String,
    pub email: String,
    /// FR-3b: present ⇔ a token is saved. The token itself is never in this struct.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_saved_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<UserRef>,
    /// 0 while `checking`; grows with every reading.
    pub checked_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

/// contract `JiraConnectInput` — the only payload carrying the token (FR-3b). Deliberately not
/// `Debug`/`Serialize`/`Clone`: it is read once, into `credentials::Credentials`, and dropped.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraConnectInput {
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    pub site: String,
    pub email: String,
    pub token: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraProjectMapping {
    pub jira_project_key: String,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CriteriaSource {
    Section {
        heading: String,
    },
    Field {
        #[serde(rename = "fieldId")]
        field_id: String,
    },
}

impl Default for CriteriaSource {
    fn default() -> Self {
        CriteriaSource::Section {
            heading: DEFAULT_HEADING.to_string(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraWriteSettings {
    pub start_transition: bool,
    pub start_status: Option<String>,
    pub hand_back_transition: bool,
    pub hand_back_status: Option<String>,
    pub hand_back_comment: bool,
    pub worklog: bool,
}

impl Default for JiraWriteSettings {
    fn default() -> Self {
        JiraWriteSettings {
            start_transition: true,
            start_status: None,
            hand_back_transition: true,
            hand_back_status: None,
            hand_back_comment: true,
            worklog: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraSettings {
    pub enabled: bool,
    pub mappings: Vec<JiraProjectMapping>,
    pub jql: String,
    pub branch_template: String,
    pub session_name_template: String,
    pub criteria_source: CriteriaSource,
    pub writes: JiraWriteSettings,
}

impl Default for JiraSettings {
    fn default() -> Self {
        JiraSettings {
            enabled: true,
            mappings: Vec::new(),
            jql: DEFAULT_JQL.to_string(),
            branch_template: "{type}/{key}-{slug}".to_string(),
            session_name_template: "{slug}".to_string(),
            criteria_source: CriteriaSource::default(),
            writes: JiraWriteSettings::default(),
        }
    }
}

impl JiraSettings {
    /// The Francois project a Jira project key is mapped to. A key that fails the FR-8 pattern
    /// never matches, so a hand-edited `jira.json` cannot smuggle one into the JQL.
    pub fn project_for(&self, jira_key: &str) -> Option<&JiraProjectMapping> {
        if !is_project_key(jira_key) {
            return None;
        }
        self.mappings
            .iter()
            .find(|m| m.jira_project_key == jira_key)
    }

    /// The mapped keys that pass FR-8, de-duplicated, in mapping order.
    pub fn mapped_keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = Vec::new();
        for m in &self.mappings {
            if is_project_key(&m.jira_project_key) && !keys.contains(&m.jira_project_key) {
                keys.push(m.jira_project_key.clone());
            }
        }
        keys
    }

    /// FR-16: the same settings with only the mappings of one Francois project, so the query, the
    /// row filter and the list cache key all follow the project scope.
    pub fn scoped_to(mut self, project_id: &str) -> JiraSettings {
        self.mappings.retain(|m| m.project_id == project_id);
        self
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct JiraProjectRef {
    pub key: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StatusCategory {
    Todo,
    InProgress,
    Done,
}

impl StatusCategory {
    /// Jira's `statusCategory.key` (`new|indeterminate|done`). Keyed on the category key, never
    /// on a display name, which is localised (research §3). Jira's `undefined` reads as to-do.
    pub fn from_jira_key(key: &str) -> StatusCategory {
        match key {
            "indeterminate" => StatusCategory::InProgress,
            "done" => StatusCategory::Done,
            _ => StatusCategory::Todo,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct JiraStatus {
    pub name: String,
    pub category: StatusCategory,
}

/// Status names per mapped Jira project key (FR-11), contract `JiraStatusesData`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraStatusesData {
    pub by_project: BTreeMap<String, Vec<JiraStatus>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraTicketSummary {
    pub id: String,
    /// The site of the connection that read it (jira-multi-account FR-14).
    pub site: String,
    pub key: String,
    pub url: String,
    pub summary: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: JiraStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points: Option<f64>,
    pub project_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraComment {
    pub id: String,
    pub author: String,
    pub created_at: i64,
    pub body: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PreviewReason {
    NotInWorkflow,
    Already,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TransitionPreview {
    pub from: String,
    pub to: String,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<PreviewReason>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetailTransitions {
    pub start: TransitionPreview,
    pub hand_back: TransitionPreview,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraTicketDetail {
    #[serde(flatten)]
    pub summary: JiraTicketSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reporter: Option<UserRef>,
    pub created_at: i64,
    pub description: String,
    pub criteria: Vec<String>,
    pub criteria_source: CriteriaSource,
    pub comments: Vec<JiraComment>,
    pub brief: String,
    pub transitions: DetailTransitions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved_to: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JiraWriteKind {
    StartTransition,
    HandBackTransition,
    HandBackComment,
    Worklog,
    /// jira-cohorte-bridge FR-14/FR-18 (JI-10): the mirror's stage → status transition.
    MirrorTransition,
    /// jira-cohorte-bridge FR-15: the comment a stage group also posts.
    MirrorComment,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WriteOutcome {
    Done,
    Skipped,
    Failed,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WriteReason {
    NotInWorkflow,
    Already,
    Disabled,
    NotMapped,
    NoStatus,
    /// jira-cohorte-bridge FR-10: cohorte drives the ticket, so this write is off.
    Cohorte,
    /// jira-cohorte-bridge (JI-10): Jira's current status already maps to a later stage group —
    /// the mirror never moves a ticket backward.
    Backward,
}

/// contract `JiraWriteResult`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct JiraWriteResult {
    pub kind: JiraWriteKind,
    pub outcome: WriteOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<WriteReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
    pub at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct JiraListData {
    pub tickets: Vec<JiraTicketSummary>,
    pub total: u32,
    pub truncated: bool,
}

/// contract `report.failed.reason`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReportFailedReason {
    #[allow(dead_code)]
    // decided before the turn is sent: `jira_request_report` returns SESSION_BUSY
    Busy,
    NoBlock,
    Malformed,
}

/// contract `JiraEvent`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "type")]
pub enum JiraEvent {
    #[serde(rename = "connection")]
    Connection { connection: JiraConnection },
    /// jira-multi-account FR-8: this connection is gone.
    #[serde(rename = "connection.removed", rename_all = "camelCase")]
    ConnectionRemoved { connection_id: String },
    /// FR-20: a work record changed (a check, Jira's criteria, a proposal, its sessions).
    #[serde(rename = "work.update")]
    WorkUpdate { work: work::TicketWork },
    /// FR-27: a session's report was read. `handBackDraft` is JI-8's (FR-37).
    #[serde(rename = "report", rename_all = "camelCase")]
    Report {
        session_id: String,
        #[serde(flatten)]
        ticket: TicketIdentity,
        proposals: Vec<work::ProposalInput>,
        #[serde(skip_serializing_if = "Option::is_none")]
        hand_back_draft: Option<String>,
    },
    #[serde(rename = "report.failed", rename_all = "camelCase")]
    ReportFailed {
        session_id: String,
        #[serde(flatten)]
        ticket: TicketIdentity,
        reason: ReportFailedReason,
    },
    /// jira-cohorte-bridge FR-14 (JI-10): the mirror acted on a stage-group change — each
    /// write `done` / `skipped` / `failed`.
    #[serde(rename = "mirror", rename_all = "camelCase")]
    Mirror {
        #[serde(flatten)]
        ticket: TicketIdentity,
        group: bridge::StageGroup,
        writes: Vec<JiraWriteResult>,
    },
    /// jira-cohorte-bridge FR-20 (JI-11): the CP4 watch read a change — once per change.
    /// `proposal: null` withdraws one.
    #[serde(rename = "cp4.proposal", rename_all = "camelCase")]
    Cp4Proposal {
        proposal: Option<cp4::Cp4Proposal>,
        #[serde(flatten)]
        ticket: TicketIdentity,
        /// Additive: the Jira key, so a withdrawal names it too.
        key: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        other_move: Option<cp4::Cp4OtherMove>,
    },
}

// ---------- validation ----------

/// FR-8: `^[A-Z][A-Z0-9_]{0,49}$`.
pub fn is_project_key(key: &str) -> bool {
    let b = key.as_bytes();
    !b.is_empty()
        && b.len() <= 50
        && b[0].is_ascii_uppercase()
        && b[1..]
            .iter()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == b'_')
}

/// An issue key: a valid project key, `-`, a positive number (`ORB-412`, `A_1-7`).
pub fn is_issue_key(key: &str) -> bool {
    match key.rsplit_once('-') {
        Some((project, num)) => {
            is_project_key(project)
                && !num.is_empty()
                && num.len() <= 18
                && num.bytes().all(|c| c.is_ascii_digit())
                && !num.starts_with('0')
        }
        None => false,
    }
}

/// The project prefix of an issue key (`ORB-412` → `ORB`).
pub fn project_of(key: &str) -> &str {
    key.rsplit_once('-').map(|(p, _)| p).unwrap_or(key)
}

// ---------- persistence (FR-7) ----------

/// Reads `jira.json` from `dir`. A missing file is the defaults; unknown fields are ignored; a
/// file that is not a settings document is `INTERNAL` (never silently replaced by defaults,
/// which would drop the user's mappings on the next save). Writing is `settings::save_settings`.
pub fn load_settings(dir: &Path) -> Result<JiraSettings, AppError> {
    let path = dir.join(SETTINGS_FILE);
    let raw = match std::fs::read(&path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(JiraSettings::default()),
        Err(_) => {
            return Err(AppError::new(
                ErrorCode::Internal,
                "Could not read the Jira settings.",
            ))
        }
    };
    serde_json::from_slice(&raw)
        .map_err(|_| AppError::new(ErrorCode::Internal, "The Jira settings file is not valid."))
}

/// Per-project lookup of the mapped Francois project, keyed by Jira project key.
pub(crate) fn mapping_index(settings: &JiraSettings) -> BTreeMap<String, String> {
    settings
        .mappings
        .iter()
        .filter(|m| is_project_key(&m.jira_project_key))
        .map(|m| (m.jira_project_key.clone(), m.project_id.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// FR-5 / FR-39: no ticket text reaches a log line, and neither the list nor a detail is
    /// written to disk — the module (outside its tests) has no log call and no file write.
    #[test]
    fn the_module_neither_logs_nor_writes_files() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/jira");
        let mut checked = 0;
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let src = std::fs::read_to_string(&path)
                .unwrap()
                .replace("\r\n", "\n");
            // Production code ends where the test module starts (a test-only `impl` above it is
            // scanned too, which is stricter, never looser).
            let prod = ["#[cfg(test)]\nmod ", "#[cfg(test)]\npub mod "]
                .iter()
                .filter_map(|m| src.find(m))
                .min()
                .map_or(src.as_str(), |i| &src[..i]);
            // `settings.rs` writes `jira.json` and nothing else (FR-7), `work.rs` writes
            // `jira-work.json` and nothing else (FR-20, FR-39), `credentials.rs` writes
            // `jira/connections.json` (its token files go through `write_user_only_file`,
            // FR-3b), `mirror.rs` writes `jira-bridge.json` (jira-cohorte-bridge FR-16); all four
            // still never log.
            let is_settings = matches!(
                path.file_name().and_then(|n| n.to_str()),
                Some("settings.rs" | "work.rs" | "credentials.rs" | "mirror.rs")
            );
            for banned in [
                "println!",
                "eprintln!",
                "print!(",
                "dbg!",
                "log::",
                "tracing::",
                "append_log",
                "fs::write",
                "File::create",
                "OpenOptions",
                "write_atomic",
            ] {
                if is_settings && banned == "write_atomic" {
                    continue;
                }
                assert!(!prod.contains(banned), "{} uses {banned}", path.display());
            }
            checked += 1;
        }
        assert!(checked >= 12, "{checked}");
    }

    #[test]
    fn project_keys_follow_fr8() {
        for ok in ["ORB", "A1", "A_1", "FRAN", "X"] {
            assert!(is_project_key(ok), "{ok}");
        }
        for bad in ["", "orb", "1A", "_A", "A-1", "ORB ", &"A".repeat(51)] {
            assert!(!is_project_key(bad), "{bad}");
        }
    }

    #[test]
    fn issue_keys_carry_a_valid_project_and_a_number() {
        for ok in ["ORB-412", "A_1-7", "A1-1", "FRAN-29"] {
            assert!(is_issue_key(ok), "{ok}");
        }
        for bad in [
            "ORB",
            "ORB-",
            "ORB-0",
            "ORB-01",
            "orb-1",
            "ORB-1a",
            "-1",
            "ORB-1 OR x",
        ] {
            assert!(!is_issue_key(bad), "{bad}");
        }
        assert_eq!(project_of("A_1-7"), "A_1");
    }

    #[test]
    fn settings_default_and_round_trip_in_the_contract_shape() {
        let s = JiraSettings::default();
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(
            v,
            json!({
                "enabled": true,
                "mappings": [],
                "jql": DEFAULT_JQL,
                "branchTemplate": "{type}/{key}-{slug}",
                "sessionNameTemplate": "{slug}",
                "criteriaSource": { "kind": "section", "heading": "Acceptance criteria" },
                "writes": {
                    "startTransition": true, "startStatus": null,
                    "handBackTransition": true, "handBackStatus": null,
                    "handBackComment": true, "worklog": false
                }
            })
        );
        let back: JiraSettings = serde_json::from_value(v).unwrap();
        assert_eq!(back, s);
    }

    #[test]
    fn a_field_criteria_source_uses_field_id() {
        let src = CriteriaSource::Field {
            field_id: "customfield_10042".into(),
        };
        let v = serde_json::to_value(&src).unwrap();
        assert_eq!(
            v,
            json!({ "kind": "field", "fieldId": "customfield_10042" })
        );
        assert_eq!(serde_json::from_value::<CriteriaSource>(v).unwrap(), src);
    }

    #[test]
    fn partial_settings_fill_in_defaults_and_ignore_unknown_fields() {
        let s: JiraSettings = serde_json::from_value(json!({
            "mappings": [{ "jiraProjectKey": "ORB", "projectId": "p1" }],
            "somethingNew": 1
        }))
        .unwrap();
        assert_eq!(s.jql, DEFAULT_JQL);
        assert_eq!(s.mappings[0].base_branch, None);
        assert!(s.enabled);
    }

    #[test]
    fn load_settings_reads_defaults_when_missing_and_refuses_garbage() {
        let dir = std::env::temp_dir().join(format!("jira-settings-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load_settings(&dir).unwrap(), JiraSettings::default());
        std::fs::write(dir.join(SETTINGS_FILE), b"not json").unwrap();
        assert_eq!(load_settings(&dir).unwrap_err().code, ErrorCode::Internal);
        std::fs::write(
            dir.join(SETTINGS_FILE),
            br#"{"mappings":[{"jiraProjectKey":"ORB","projectId":"p1","baseBranch":"main"}]}"#,
        )
        .unwrap();
        let s = load_settings(&dir).unwrap();
        assert_eq!(
            s.project_for("ORB").unwrap().base_branch.as_deref(),
            Some("main")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_invalid_mapping_key_is_never_mapped() {
        let s = JiraSettings {
            mappings: vec![
                JiraProjectMapping {
                    jira_project_key: "ORB".into(),
                    project_id: "p1".into(),
                    base_branch: None,
                },
                JiraProjectMapping {
                    jira_project_key: "x) OR (1=1".into(),
                    project_id: "p2".into(),
                    base_branch: None,
                },
                JiraProjectMapping {
                    jira_project_key: "ORB".into(),
                    project_id: "p3".into(),
                    base_branch: None,
                },
            ],
            ..JiraSettings::default()
        };
        assert_eq!(s.mapped_keys(), vec!["ORB".to_string()]);
        assert!(s.project_for("x) OR (1=1").is_none());
    }

    #[test]
    fn status_categories_key_on_jira_category_keys() {
        assert_eq!(StatusCategory::from_jira_key("new"), StatusCategory::Todo);
        assert_eq!(
            StatusCategory::from_jira_key("indeterminate"),
            StatusCategory::InProgress
        );
        assert_eq!(StatusCategory::from_jira_key("done"), StatusCategory::Done);
        assert_eq!(
            StatusCategory::from_jira_key("undefined"),
            StatusCategory::Todo
        );
        assert_eq!(
            serde_json::to_value(StatusCategory::InProgress).unwrap(),
            json!("inProgress")
        );
    }

    fn connection() -> JiraConnection {
        JiraConnection {
            id: "c1".into(),
            label: "acme".into(),
            state: ConnectionState::Checking,
            transport: Transport::Rest,
            site: "acme.atlassian.net".into(),
            email: "me@example.com".into(),
            token_saved_at: None,
            user: None,
            checked_at: 0,
            error: None,
        }
    }

    #[test]
    fn connection_serializes_in_the_contract_shape() {
        assert_eq!(
            serde_json::to_value(connection()).unwrap(),
            json!({
                "id": "c1", "label": "acme", "state": "checking", "transport": "rest",
                "site": "acme.atlassian.net", "email": "me@example.com", "checkedAt": 0
            })
        );
        let connected = JiraConnection {
            state: ConnectionState::Connected,
            token_saved_at: Some(4),
            user: Some(UserRef {
                account_id: "a".into(),
                display_name: "Antoine G.".into(),
            }),
            checked_at: 5,
            ..connection()
        };
        let v = serde_json::to_value(&connected).unwrap();
        assert_eq!(v["user"]["displayName"], "Antoine G.");
        assert_eq!(
            serde_json::from_value::<JiraConnection>(v).unwrap(),
            connected
        );
    }

    #[test]
    fn connect_input_takes_the_optional_id_and_label() {
        let bare = json!({ "site": "acme", "email": "e", "token": "t" });
        let i: JiraConnectInput = serde_json::from_value(bare).unwrap();
        assert!(i.connection_id.is_none() && i.label.is_none());
        let full = json!({
            "connectionId": "c1", "label": "l", "site": "s", "email": "e", "token": "t"
        });
        let i: JiraConnectInput = serde_json::from_value(full).unwrap();
        assert_eq!(i.connection_id.as_deref(), Some("c1"));
        assert_eq!(i.label.as_deref(), Some("l"));
    }

    #[test]
    fn ticket_detail_flattens_its_summary_and_round_trips() {
        let d = JiraTicketDetail {
            summary: JiraTicketSummary {
                id: "10087".into(),
                site: "x.atlassian.net".into(),
                key: "FRAN-27".into(),
                url: "https://x.atlassian.net/browse/FRAN-27".into(),
                summary: "Spike".into(),
                kind: "Task".into(),
                status: JiraStatus {
                    name: "À faire".into(),
                    category: StatusCategory::Todo,
                },
                priority: Some("Medium".into()),
                sprint: None,
                points: None,
                project_id: "p1".into(),
            },
            reporter: None,
            created_at: 1,
            description: "d".into(),
            criteria: vec!["a".into()],
            criteria_source: CriteriaSource::default(),
            comments: vec![JiraComment {
                id: "1".into(),
                author: "A".into(),
                created_at: 2,
                body: "b".into(),
            }],
            brief: "brief".into(),
            transitions: DetailTransitions {
                start: TransitionPreview {
                    from: "À faire".into(),
                    to: "En cours".into(),
                    available: true,
                    reason: None,
                },
                hand_back: TransitionPreview {
                    from: "À faire".into(),
                    to: "In Review".into(),
                    available: false,
                    reason: Some(PreviewReason::NotInWorkflow),
                },
            },
            moved_to: None,
        };
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["type"], "Task");
        assert_eq!(v["projectId"], "p1");
        assert_eq!(v["site"], "x.atlassian.net");
        assert_eq!(v["status"]["category"], "todo");
        assert_eq!(v["transitions"]["handBack"]["reason"], "notInWorkflow");
        assert!(v.get("movedTo").is_none());
        assert!(v.get("summary").unwrap().is_string());
        assert_eq!(serde_json::from_value::<JiraTicketDetail>(v).unwrap(), d);
    }

    #[test]
    fn list_data_matches_the_contract() {
        let l = JiraListData {
            tickets: vec![],
            total: 0,
            truncated: false,
        };
        let v = serde_json::to_value(&l).unwrap();
        assert_eq!(v, json!({"tickets":[],"total":0,"truncated":false}));
    }

    #[test]
    fn work_and_report_events_match_the_contract() {
        let ticket = TicketIdentity::new(Some("acme.atlassian.net"), "10042");
        let w = work::TicketWork::new(&ticket, "ORB-412");
        let v = serde_json::to_value(JiraEvent::WorkUpdate { work: w }).unwrap();
        assert_eq!(v["type"], "work.update");
        assert_eq!(v["work"]["ticketId"], "10042");
        assert_eq!(v["work"]["site"], "acme.atlassian.net");
        let v = serde_json::to_value(JiraEvent::Report {
            session_id: "s".into(),
            ticket: ticket.clone(),
            proposals: vec![work::ProposalInput {
                index: 0,
                met: true,
                evidence: "e".into(),
            }],
            hand_back_draft: None,
        })
        .unwrap();
        assert_eq!(
            v,
            json!({"type":"report","sessionId":"s","site":"acme.atlassian.net","ticketId":"10042","proposals":[{"index":0,"met":true,"evidence":"e"}]})
        );
        let v = serde_json::to_value(JiraEvent::ReportFailed {
            session_id: "s".into(),
            ticket,
            reason: ReportFailedReason::NoBlock,
        })
        .unwrap();
        assert_eq!(
            v,
            json!({"type":"report.failed","sessionId":"s","site":"acme.atlassian.net","ticketId":"10042","reason":"noBlock"})
        );
    }

    #[test]
    fn connection_events_are_tagged() {
        let v = serde_json::to_value(JiraEvent::Connection {
            connection: connection(),
        })
        .unwrap();
        assert_eq!(v["type"], "connection");
        assert_eq!(v["connection"]["id"], "c1");
        let v = serde_json::to_value(JiraEvent::ConnectionRemoved {
            connection_id: "c1".into(),
        })
        .unwrap();
        assert_eq!(
            v,
            json!({ "type": "connection.removed", "connectionId": "c1" })
        );
    }
}
