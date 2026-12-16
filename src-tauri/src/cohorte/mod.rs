//! cohorte-native-v4 FR-1: the native Cohorte 4 integration — detection of a
//! Cohorte root, a poller over the `cohorte` CLI's `--json` documents, the
//! relayed verbs, and the in-card confirmation PTY for person-only decisions.
//!
//! Module map (this file owns the shared data model, per the core convention):
//!  * `cli`       — the one place a `cohorte` child is spawned (FR-2).
//!  * `detect`    — root walk + CLI probe (FR-4, FR-5).
//!  * `documents` — CLI JSON → contract types, tolerant of unknown fields (FR-3).
//!  * `poller`    — per-root polling + change diffing (FR-7, FR-8).
//!  * `schema`    — the versioned 4.3 documents (drive-control capability,
//!    pending control, control reply, error document).
//!  * `actions`   — `CohorteAction` → argv (FR-11, FR-12).
//!  * `confirm`   — the confirmation PTY and its single write path (FR-14…16).
//!  * `commands`  — the Tauri command surface (contract/cohorte-native-v4.ts).
//!
//! Francois never opens a file under the Cohorte root or `CLAUDE_CONFIG_DIR`
//! for writing (FR-6); everything is the CLI's.

mod actions;
mod cli;
mod commands;
mod confirm;
mod detect;
mod documents;
mod drive_log;
mod history;
/// Lets another domain's tests build a `Feature` from a cohorte document (jira-cohorte-bridge).
#[cfg(test)]
pub(crate) use documents::{parse_feature, parse_ticket};
#[cfg(all(test, unix))] // the live checks build fake `cohorte` shell scripts
mod live_tests;
mod open;
pub use open::*;
mod poller;
pub(crate) use commands::act;
pub(crate) use poller::{account_for, refresh_list, window_hidden};
mod run_log;
mod schema;
mod spec_path;
mod watch;

pub use actions::{
    argv as action_argv, check_ticket as check_ticket_id, Action, CRITERIA_MAX, NOTE_MAX_BYTES,
};
pub use commands::*;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, Emitter};

/// `francois:cohorte:event` on Tauri (conventions: `francois://<domain>/event`).
pub const EVENT_CHANNEL: &str = "francois://cohorte/event";
/// FR-5; mirrored literally in `CohorteDetection.supportedRange`.
pub const SUPPORTED_RANGE: &str = ">=4.2.0 <5.0.0";

// ---------- shared vocabulary (contract/cohorte-native-v4.ts) ----------

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DetectState {
    NotDetected,
    CliMissing,
    CliIncompatible,
    Detected,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CliInfo {
    pub version: String,
    pub path: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    pub state: DetectState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via_worktree: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cli: Option<CliInfo>,
    pub supported_range: &'static str,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    pub id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    pub priority: String,
    pub size: String,
    pub requester: String,
    pub need: String,
    pub criteria: Vec<String>,
    pub parent: Option<String>,
    pub pr: Option<String>,
    pub updated: String,
    /// The acceptance note's `summary` (`ticket.acceptance`, set by cohorte 4.2's
    /// `onAcceptanceEnd`). Core only — not on the wire: jira-cohorte-bridge FR-15 posts it.
    #[serde(skip)]
    pub acceptance: Option<String>,
    /// When the ticket entered acceptance: `ticket.acceptance.at` (cohorte 4.2's
    /// `onAcceptanceEnd` stamps it with the note). Core only — jira-cohorte-bridge FR-20 watches
    /// Jira's changelog from there.
    #[serde(skip)]
    pub acceptance_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub kind: String,
    pub reason: Option<String>,
    pub opened_at: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum PullRequestState {
    Open,
    Closed,
    Merged,
}

/// `CohortePullRequest` — what cohorte last read of the feature's PR. Also kept on an epic's fleet
/// step (jira-epic-cohorte §5), hence `Deserialize`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PullRequest {
    pub number: u64,
    pub url: String,
    pub state: PullRequestState,
    #[serde(default)]
    pub checks: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Feature {
    pub id: String,
    pub ticket_id: String,
    pub title: String,
    pub phase: String,
    pub checkpoint: Option<Checkpoint>,
    pub worktree: Option<String>,
    pub branch: Option<String>,
    /// The PR's url.
    pub pr: Option<String>,
    /// The whole object cohorte writes under `pr`; omitted when there is none, or none it can read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pull_request: Option<PullRequest>,
    pub rounds: u64,
    pub cost_usd: f64,
    pub error: Option<String>,
    pub warning: Option<String>,
    pub updated_at: String,
    /// What the screen shows of the feature's history (feature-detail amendment).
    /// Empty / `None` when the CLI did not send them.
    pub created_at: Option<String>,
    /// Cohorte's ids for reading the agents' run records (`cohorte_run`).
    pub project_id: Option<String>,
    pub lead_run_id: Option<String>,
    pub current_run_id: Option<String>,
    pub plan: Option<Plan>,
    pub stages: Vec<Stage>,
    pub decisions: Vec<Decision>,
    /// cohorte-lisible CL-8: the feature's spec as an openable path (wire form,
    /// `fs_util::norm_path`), set by `spec_path::fill_spec` only when it is an
    /// existing file inside the project root or its linked worktree. Omitted otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec: Option<String>,
    /// The spec path the document itself named (`spec` / `specPath`), unvalidated. Core only.
    #[serde(skip)]
    pub spec_declared: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PlanCriterion {
    pub id: String,
    pub text: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PlanSurface {
    pub key: String,
    pub tasks: Vec<String>,
}

/// The lead's plan (CP1), as far as Francois shows it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Plan {
    pub summary: String,
    pub criteria: Vec<PlanCriterion>,
    pub surfaces: Vec<PlanSurface>,
    pub risks: Vec<String>,
    pub assumptions: Vec<String>,
    pub questions: Vec<String>,
    pub size: Option<String>,
}

/// One agent run of the feature (`learn`, `build`, `review`, …).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stage {
    pub stage: String,
    /// the run record behind this stage (`cohorte_run`)
    pub run_id: Option<String>,
    pub model: Option<String>,
    pub status: String,
    pub cost_usd: Option<f64>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub note: Option<String>,
}

/// One decision taken on the feature (a checkpoint answer, a parked question).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Decision {
    pub stage: String,
    pub question: String,
    /// The choices offered (cohorte-lisible CL-7); omitted when there were none
    /// (a checkpoint answer).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    pub chosen: String,
    pub by: String,
    /// What the decider leaned on (`spec §5`, …); omitted when Cohorte sent none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<DecisionSource>,
    pub rationale: Option<String>,
    pub at: String,
}

/// `decisions[].source` — `{kind, ref, quote}` (`kind`: `spec`, `human`, …).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct DecisionSource {
    pub kind: String,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub quote: Option<String>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WaitingCode {
    None,
    Lead,
    Checkpoint,
    Question,
    Elsewhere,
    Person,
    Error,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Driver {
    pub by: &'static str,
    pub pid: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Waiting {
    pub code: WaitingCode,
    pub word: String,
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub questions: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver: Option<Driver>,
    /// cohorte 4.3.0+: `"terminal"` when this checkpoint takes its answer only
    /// at an interactive `cohorte autopilot <id>` (`rest.answerAt` /
    /// `feature.checkpoint.answerAt`). Absent on 4.2.0, which says it in prose.
    #[serde(rename = "answerAt", skip_serializing_if = "Option::is_none")]
    pub answer_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    /// 0 = the drive has ended and was read back from its log (`drive_log`)
    pub pid: u64,
    pub log: String,
    pub running: bool,
    pub tail: Vec<String>,
    /// when the drive started (ISO), if the CLI said
    pub started_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FeatureState {
    pub feature: Feature,
    pub waiting: Waiting,
    pub drive: Option<Drive>,
    pub account_id: Option<String>,
    pub polled_at: u64,
    /// cohorte-drive-control: the CLI that printed this state takes
    /// `autopilot --pause|--cancel|--resume` (`documents::has_controls`).
    pub controls: bool,
    /// cohorte-drive-control: the pause / cancel the status document says is
    /// pending (`control`, cohorte 4.3 after the pending-control change).
    /// `None` = the document did not say (4.2.0, an older 4.3, a list or action
    /// document) → omitted on the wire; `Some(None)` = nothing pending → `null`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<Option<PendingControl>>,
}

/// `control` of `autopilot --status`: `{action: pause|cancel, at, by: ui|cli}`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PendingControl {
    pub action: String,
    pub at: String,
    pub by: String,
}

impl FeatureState {
    /// Equality that ignores the poll stamp — a poll that found nothing new is
    /// not a change (FR-8: emit only changes). `account_id` is ignored too: a
    /// poll stamps the project default and an action the session's account, so
    /// it flips between documents describing the same feature.
    ///
    /// `controls` IS compared: one CLI prints the same `schema` on every
    /// document (list, status, action), so it never flips between polls; it
    /// changes only when the CLI itself is swapped (4.2 ↔ 4.3), and then the
    /// buttons must appear or go — one event, which is a real change. So is
    /// `control`: a pause becoming pending (or withdrawn) changes the view.
    pub fn same_content(&self, other: &FeatureState) -> bool {
        self.feature == other.feature
            && self.waiting == other.waiting
            && self.drive == other.drive
            && self.controls == other.controls
            && self.control == other.control
    }
}

/// cohorte-drive-control: what `autopilot <id> --pause|--cancel|--resume`
/// answered (`cohorte.autopilot-control/1`): `action` = pause | cancel | resume,
/// `state` = requested | applied | withdrawn.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ControlReply {
    pub action: String,
    pub state: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct HealthCheck {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct HealthSummary {
    pub ok: u64,
    pub warn: u64,
    pub bad: u64,
    pub skip: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub checks: Vec<HealthCheck>,
    pub summary: HealthSummary,
    pub polled_at: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommandCost {
    pub command: String,
    pub runs: u64,
    pub cost_usd: f64,
    pub minutes: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub days: u64,
    pub cost_usd: f64,
    pub by_command: Vec<CommandCost>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PollError {
    pub code: String,
    pub message: String,
}

/// `CohorteEvent` — tagged by `type`, dotted names exactly as the contract.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "type")]
pub enum Event {
    #[serde(rename = "detection", rename_all = "camelCase")]
    Detection {
        start_dir: String,
        detection: Detection,
    },
    #[serde(rename = "snapshot")]
    Snapshot {
        root: String,
        tickets: Vec<Ticket>,
        features: HashMap<String, FeatureState>,
    },
    #[serde(rename = "ticket.changed")]
    TicketChanged { root: String, ticket: Ticket },
    #[serde(rename = "ticket.removed", rename_all = "camelCase")]
    TicketRemoved { root: String, ticket_id: String },
    #[serde(rename = "feature.changed", rename_all = "camelCase")]
    FeatureChanged {
        root: String,
        state: FeatureState,
        previous_waiting: Option<WaitingCode>,
    },
    #[serde(rename = "health.changed")]
    HealthChanged { root: String, health: Health },
    #[serde(rename = "poll.error", rename_all = "camelCase")]
    PollError {
        root: String,
        error: PollError,
        retry_in_ms: u64,
    },
    #[serde(rename = "confirm.output", rename_all = "camelCase")]
    ConfirmOutput { confirm_id: String, chunk: String },
    #[serde(rename = "confirm.exited", rename_all = "camelCase")]
    ConfirmExited { confirm_id: String, exit_code: i64 },
}

pub fn emit(app: &AppHandle, ev: Event) {
    let _ = app.emit(EVENT_CHANNEL, ev);
}

// ---------- state (in memory only — Cohorte owns persistence, §6) ----------

/// What the poller keeps per root: the last documents, for diffing and for
/// `cohorte_tickets` (which never spawns).
#[derive(Default)]
pub(crate) struct RootDocs {
    pub tickets: Vec<Ticket>,
    pub features: HashMap<String, FeatureState>,
    pub health: Option<Health>,
    pub snapshotted: bool,
}

#[derive(Default)]
pub(crate) struct Inner {
    /// FR-4 cache: startDir → detection. Cleared by `cohorte_refresh`.
    pub detections: HashMap<String, Detection>,
    /// FR-5: the CLI probes, once per process (re-run on refresh), keyed by
    /// `detect::probe_key` — the native CLI, or one per WSL distro (§7).
    pub cli_probes: HashMap<String, detect::CliProbe>,
    pub docs: HashMap<String, RootDocs>,
    /// root → the startDirs that resolved to it. A poller runs while this set
    /// is non-empty (FR-7: "while a project with that root is open").
    pub watchers: HashMap<String, std::collections::HashSet<String>>,
    pub pollers: HashMap<String, poller::PollerHandle>,
    /// cohorte-watch-stream FR-W4: probe keys (`detect::probe_key`) whose CLI
    /// has no usable `cohorte watch`. Cleared by `cohorte_refresh`.
    pub watch_unsupported: std::collections::HashSet<String>,
    /// FR-2 "at most one spawn at a time per root".
    pub spawn_locks: HashMap<String, Arc<Mutex<()>>>,
}

#[derive(Default)]
pub struct CohorteState {
    pub(crate) inner: Mutex<Inner>,
    pub(crate) confirm: Arc<confirm::ConfirmSlots>,
}

impl CohorteState {
    /// Poison-tolerant: a panicked poll must not wedge every later command.
    pub(crate) fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(crate) fn spawn_lock(&self, root: &str) -> Arc<Mutex<()>> {
        self.lock()
            .spawn_locks
            .entry(root.to_string())
            .or_default()
            .clone()
    }
}

// ---------- read-only view for other domains (jira-cohorte-bridge) ----------

/// What another domain may read of a detected root: the cached detection and the last kept
/// documents. Built by [`view_for_dir`] — no spawn, no file read (FR-6 stays intact), so a caller
/// on a command thread never waits on the CLI. `jira::bridge` reads it; `cohorte` never names
/// `jira` (no module cycle). JI-10's mirror subscribes to the same documents.
#[derive(Clone, Debug, PartialEq)]
pub struct RootView {
    pub root: String,
    /// The detected CLI version (`4.2.0`), for UI strings (spec §10.4).
    pub version: Option<String>,
    pub tickets: Vec<Ticket>,
    /// ticket id → its feature's phase, for the features the poller has seen.
    pub phases: HashMap<String, String>,
    /// The poller has read this root's documents at least once. Until then `tickets` is empty
    /// for want of a read, not because nothing is filed (jira-cohorte-bridge FR-10).
    pub snapshotted: bool,
    /// ticket id → its feature, for the features the poller has seen (jira-cohorte-bridge
    /// FR-15 reads `pr`, `plan` and `decisions` from it).
    pub features: HashMap<String, Feature>,
}

fn trim_sep(p: &str) -> &str {
    let t = p.trim_end_matches(['/', '\\']);
    if t.is_empty() {
        p
    } else {
        t
    }
}

/// The detected root a directory resolves to, read from the detection cache only: the entry for
/// `dir` itself, else a detection whose root is `dir`. `None` unless `detected` — a missing or
/// incompatible CLI (< 4.2 / ≥ 5) is no root (jira-cohorte-bridge FR-1).
pub(crate) fn detected_view(inner: &Inner, dir: &str) -> Option<RootView> {
    let want = trim_sep(dir);
    let d = inner
        .detections
        .iter()
        .find(|(k, _)| trim_sep(k) == want)
        .map(|(_, d)| d)
        .filter(|d| d.state == DetectState::Detected)
        .or_else(|| {
            inner.detections.values().find(|d| {
                d.state == DetectState::Detected && d.root.as_deref().map(trim_sep) == Some(want)
            })
        })?;
    let root = d.root.clone()?;
    let docs = inner.docs.get(&root);
    Some(RootView {
        version: d.cli.as_ref().map(|c| c.version.clone()),
        tickets: docs.map(|d| d.tickets.clone()).unwrap_or_default(),
        phases: docs
            .map(|d| {
                d.features
                    .values()
                    .map(|f| (f.feature.ticket_id.clone(), f.feature.phase.clone()))
                    .collect()
            })
            .unwrap_or_default(),
        snapshotted: docs.is_some_and(|d| d.snapshotted),
        features: docs
            .map(|d| {
                d.features
                    .values()
                    .map(|f| (f.feature.ticket_id.clone(), f.feature.clone()))
                    .collect()
            })
            .unwrap_or_default(),
        root,
    })
}

/// Two spellings of one root (a trailing separator aside).
pub fn same_root(a: &str, b: &str) -> bool {
    trim_sep(a) == trim_sep(b)
}

/// The kept state of the feature of `ticket_id` in `root`'s documents, as the poller last read
/// it: no command (jira-epic-cohorte FR-50 reads a drive's `waiting` and `controls` from it).
pub(crate) fn feature_state(
    state: &CohorteState,
    root: &str,
    ticket_id: &str,
) -> Option<FeatureState> {
    let inner = state.lock();
    inner
        .docs
        .iter()
        .filter(|(k, _)| same_root(k, root))
        .flat_map(|(_, d)| d.features.values())
        .find(|f| f.feature.ticket_id == ticket_id || f.feature.id == ticket_id)
        .cloned()
}

/// [`detected_view`] over the app's state.
pub fn view_for_dir(state: &CohorteState, dir: &str) -> Option<RootView> {
    detected_view(&state.lock(), dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn detection(state: DetectState, root: &str) -> Detection {
        Detection {
            state,
            root: Some(root.into()),
            via_worktree: None,
            cli: Some(CliInfo {
                version: "4.2.0".into(),
                path: "/bin/cohorte".into(),
            }),
            supported_range: SUPPORTED_RANGE,
        }
    }

    #[test]
    fn a_view_comes_from_the_caches_only_and_only_when_detected() {
        let mut inner = Inner::default();
        assert_eq!(detected_view(&inner, "/p"), None);
        inner
            .detections
            .insert("/p/sub".into(), detection(DetectState::Detected, "/p"));
        inner.detections.insert(
            "/old".into(),
            detection(DetectState::CliIncompatible, "/old"),
        );
        let v = detected_view(&inner, "/p/sub/").unwrap();
        assert_eq!(
            (v.root.as_str(), v.version.as_deref()),
            ("/p", Some("4.2.0"))
        );
        assert!(v.tickets.is_empty());
        // By its root too, and never for an incompatible CLI.
        assert_eq!(detected_view(&inner, "/p").unwrap().root, "/p");
        assert_eq!(detected_view(&inner, "/old"), None);
    }

    /// jira-cohorte-bridge FR-10: a detected root whose ticket list has not been read yet says
    /// so — an empty list there means "unknown", never "no ticket is linked".
    #[test]
    fn a_view_says_whether_the_roots_tickets_have_been_read() {
        let mut inner = Inner::default();
        inner
            .detections
            .insert("/p".into(), detection(DetectState::Detected, "/p"));
        assert!(!detected_view(&inner, "/p").unwrap().snapshotted);
        inner.docs.insert("/p".into(), RootDocs::default());
        assert!(!detected_view(&inner, "/p").unwrap().snapshotted);
        inner.docs.get_mut("/p").unwrap().snapshotted = true;
        assert!(detected_view(&inner, "/p").unwrap().snapshotted);
    }

    /// The `CohorteEvent` union: dotted `type` tags and camelCase fields,
    /// exactly as contract/cohorte-native-v4.ts names them.
    #[test]
    fn every_event_variant_serializes_to_its_contract_tag_and_fields() {
        let root = "/r".to_string();
        let health = Health {
            checks: vec![],
            summary: HealthSummary {
                ok: 1,
                warn: 0,
                bad: 0,
                skip: 0,
            },
            polled_at: 7,
        };
        let detection = Detection {
            state: DetectState::CliIncompatible,
            root: Some(root.clone()),
            via_worktree: Some(true),
            cli: Some(CliInfo {
                version: "3.0.0".into(),
                path: "/bin/cohorte".into(),
            }),
            supported_range: SUPPORTED_RANGE,
        };
        let cases = [
            (
                Event::Detection {
                    start_dir: "/s".into(),
                    detection,
                },
                json!({"type": "detection", "startDir": "/s", "detection": {
                    "state": "cli-incompatible", "root": "/r", "viaWorktree": true,
                    "cli": {"version": "3.0.0", "path": "/bin/cohorte"},
                    "supportedRange": ">=4.2.0 <5.0.0"}}),
            ),
            (
                Event::Snapshot {
                    root: root.clone(),
                    tickets: vec![],
                    features: HashMap::new(),
                },
                json!({"type": "snapshot", "root": "/r", "tickets": [], "features": {}}),
            ),
            (
                Event::TicketRemoved {
                    root: root.clone(),
                    ticket_id: "T-1".into(),
                },
                json!({"type": "ticket.removed", "root": "/r", "ticketId": "T-1"}),
            ),
            (
                Event::HealthChanged {
                    root: root.clone(),
                    health,
                },
                json!({"type": "health.changed", "root": "/r", "health": {"checks": [],
                    "summary": {"ok": 1, "warn": 0, "bad": 0, "skip": 0}, "polledAt": 7}}),
            ),
            (
                Event::PollError {
                    root: root.clone(),
                    error: PollError {
                        code: "COHORTE_CLI_TIMEOUT".into(),
                        message: "m".into(),
                    },
                    retry_in_ms: 6000,
                },
                json!({"type": "poll.error", "root": "/r",
                    "error": {"code": "COHORTE_CLI_TIMEOUT", "message": "m"}, "retryInMs": 6000}),
            ),
            (
                Event::ConfirmOutput {
                    confirm_id: "c".into(),
                    chunk: "Type yes".into(),
                },
                json!({"type": "confirm.output", "confirmId": "c", "chunk": "Type yes"}),
            ),
            (
                Event::ConfirmExited {
                    confirm_id: "c".into(),
                    exit_code: 0,
                },
                json!({"type": "confirm.exited", "confirmId": "c", "exitCode": 0}),
            ),
        ];
        for (ev, want) in cases {
            assert_eq!(serde_json::to_value(&ev).unwrap(), want);
        }
    }

    #[test]
    fn a_detection_without_a_root_omits_the_optional_fields() {
        let d = Detection {
            state: DetectState::NotDetected,
            root: None,
            via_worktree: None,
            cli: None,
            supported_range: SUPPORTED_RANGE,
        };
        assert_eq!(
            serde_json::to_value(&d).unwrap(),
            json!({"state": "not-detected", "supportedRange": ">=4.2.0 <5.0.0"})
        );
    }

    #[test]
    fn previous_waiting_serializes_as_a_code_or_null() {
        assert_eq!(
            serde_json::to_value(Some(WaitingCode::Question)).unwrap(),
            json!("question")
        );
        assert_eq!(
            serde_json::to_value(None::<WaitingCode>).unwrap(),
            json!(null)
        );
    }
}
