//! jira-cohorte-bridge JI-10 (FRAN-37): the stage → status mirror — Francois as the **one Jira
//! writer** of a ticket cohorte drives (FR-11–FR-18).
//!
//!  * **Input** (FR-11): the documents cohorte-native-v4 already diffs. [`start`] listens
//!    in-process on `francois://cohorte/event` (`snapshot`, `ticket.changed`, `ticket.removed`,
//!    `feature.changed` — whether the poller or `cohorte watch` drives them) and reads the kept
//!    documents through [`crate::cohorte::view_for_dir`]. It never spawns cohorte.
//!  * **Trigger** (FR-13): only a change of **stage group** of a linked ticket, and a write only
//!    when the group's saved status differs from the one last mirrored — autopilot rounds, CP2
//!    questions and two groups sharing one status never touch Jira.
//!  * **Write rule** (FR-14, FR-17): read the current status; equal ⇒ `already`; already at a
//!    status the table maps to a *later* group ⇒ `backward` (never moved back, whoever moved it);
//!    no transition reaching it ⇒ `notInWorkflow` (never guessed); else transition. Then the
//!    group's comment, if switched on and its source exists (FR-15), unless the same text is
//!    already on the issue (two windows, two machines). The writes themselves are `writes.rs`'s.
//!  * **Memory** (FR-16): `{ lastGroup, lastMirroredStatus }` per Jira key in
//!    `<appDataDir>/jira-bridge.json`, disposable. First sight records without writing; a stored
//!    group that differs from the current one is one change, to the current group only (the
//!    start-up catch-up), and the `backward` rule keeps it forward-only.
//!  * **Jira unreachable**: a failed write leaves the memory where it was — the change stays
//!    queued in memory and is replayed every [`RETRY_MS`] until Jira answers. The listener only
//!    queues a root; the work runs on the mirror's own thread, so cohorte is never blocked.
//!
//! Nothing here logs ticket text; the only file written is `jira-bridge.json`.

use super::bridge::{JiraCohorteSettings, StageGroup};
use super::client::JiraClient;
use super::link::{self, Candidate};
use super::{writes, ConnectionSettings, JiraWriteResult, WriteOutcome};
use crate::ipc::AppError;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Mutex;

/// FR-16's file, beside `jira.json` and `jira-work.json`.
pub const MEMORY_FILE: &str = "jira-bridge.json";
/// How often a change Jira refused (unreachable, signed out…) is replayed.
pub const RETRY_MS: u64 = 60_000;
/// FR-15: the CP1 plan comment carries at most this much of `plan.summary`.
pub const PLAN_MAX_BYTES: usize = 4 * 1024;

// ---------- FR-16: the memory ----------

/// One linked ticket's memory (FR-16).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Memo {
    pub last_group: StageGroup,
    /// The status the mirror last put (or found) the ticket in; `None` until it mirrored one.
    #[serde(default)]
    pub last_mirrored_status: Option<String>,
    /// Jira's issue id, once read — so a failure before the issue answers still lands on its
    /// `TicketWork` and in a `mirror` event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<String>,
    /// The group's comment is switched on but its source had not appeared when the group was
    /// entered: posted once it does, while the group holds (still checked for duplicates).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub comment_owed: bool,
}

impl Memo {
    /// FR-16 first sight: the group, nothing mirrored yet.
    pub fn seen(group: StageGroup) -> Memo {
        Memo {
            last_group: group,
            last_mirrored_status: None,
            issue_id: None,
            comment_owed: false,
        }
    }
}

pub type Memory = BTreeMap<String, Memo>;

#[derive(Serialize, Deserialize, Default)]
struct MemoryDoc {
    #[serde(default)]
    tickets: Memory,
}

/// A missing, unreadable or malformed file is an empty memory — it is disposable (FR-16).
pub fn load_memory(dir: &Path) -> Memory {
    std::fs::read(dir.join(MEMORY_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice::<MemoryDoc>(&b).ok())
        .map(|d| d.tickets)
        .unwrap_or_default()
}

pub fn save_memory(dir: &Path, memory: &Memory) -> Result<(), AppError> {
    let internal = |e: String| AppError::new(crate::ipc::ErrorCode::Internal, e);
    let doc = MemoryDoc {
        tickets: memory.clone(),
    };
    let bytes = serde_json::to_vec_pretty(&doc).map_err(|e| internal(e.to_string()))?;
    std::fs::create_dir_all(dir)
        .and_then(|()| crate::fs_util::write_atomic(&dir.join(MEMORY_FILE), &bytes))
        .map_err(|e| internal(e.to_string()))
}

/// The memory as the app keeps it: loaded from disk on first use, written after each change.
#[derive(Default)]
pub struct MemoryStore {
    cache: Mutex<Option<Memory>>,
}

impl MemoryStore {
    /// Runs `f` on the memory; saves it when `f` says it changed.
    pub fn with<T>(&self, dir: &Path, f: impl FnOnce(&mut Memory) -> (T, bool)) -> T {
        let mut guard = self.cache.lock().unwrap_or_else(|p| p.into_inner());
        let memory = guard.get_or_insert_with(|| load_memory(dir));
        let (out, changed) = f(memory);
        if changed {
            // A lost write only means the next change is treated as the first (FR-16).
            let _ = save_memory(dir, memory);
        }
        out
    }
}

// ---------- FR-4 + FR-12: the linked tickets of one root ----------

/// One linked ticket as the mirror sees it: its Jira key, its stage group and what each group
/// may post (FR-15), read from cohorte's kept documents.
#[derive(Clone, Debug, PartialEq)]
pub struct Linked {
    pub key: String,
    pub cohorte_id: String,
    /// The cohorte stage the comment prefix names: the ticket's status, or `abandoned`.
    pub stage: String,
    pub group: StageGroup,
    /// `CohorteTicket.pr` / `CohorteFeature.pr`.
    pub pr: Option<String>,
    /// `ticket.acceptance.summary` (cohorte 4.2's acceptance note).
    pub acceptance: Option<String>,
    /// `feature.plan.summary` (CP1).
    pub plan: Option<String>,
    /// The person's words recorded with an `abandon` decision, when they gave any.
    pub reason: Option<String>,
}

/// FR-15, pinned against cohorte 4.2.0 (`flow.checkpoint`): an abandon is recorded as a decision
/// `{ chosen: "abandon", rationale: "<in cohorte ui|typed at a terminal>[: <their words>]" }`.
/// The reason is the words after the first `": "` — none typed ⇒ no reason, nothing posted.
pub fn abandon_reason(feature: &crate::cohorte::Feature) -> Option<String> {
    feature
        .decisions
        .iter()
        .rev()
        .find(|d| d.chosen == "abandon")
        .and_then(|d| d.rationale.as_deref())
        .and_then(|r| r.split_once(": ").map(|(_, words)| words.trim()))
        .filter(|w| !w.is_empty())
        .map(str::to_string)
}

/// FR-4 over one root: every Jira key a kept cohorte ticket carries — tested only against
/// `mapped` (the Jira project keys mapped to this root) — resolved back through FR-3 so the
/// mirrored ticket is the one the rest of the app links (most recent, not rejected).
pub fn linked_tickets(view: &crate::cohorte::RootView, mapped: &[String]) -> Vec<Linked> {
    if mapped.is_empty() {
        return Vec::new();
    }
    let candidates: Vec<Candidate> = super::bridge::candidates(&view.tickets);
    let keys: BTreeSet<String> = candidates
        .iter()
        .filter_map(|c| link::jira_key_of(c, mapped).map(|(k, _)| k))
        .collect();
    keys.into_iter()
        .filter_map(|key| {
            let found = link::find_cohorte_ticket(&key, &candidates)?;
            let ticket = view.tickets.iter().find(|t| t.id == found.id)?;
            let feature = view.features.get(&found.id);
            let phase = feature.map(|f| f.phase.as_str());
            let group = link::stage_group(&ticket.status, phase);
            let stage = if phase == Some("abandoned") {
                "abandoned".to_string()
            } else {
                ticket.status.clone()
            };
            Some(Linked {
                cohorte_id: found.id.clone(),
                stage,
                group,
                pr: ticket
                    .pr
                    .clone()
                    .or_else(|| feature.and_then(|f| f.pr.clone()))
                    .filter(|p| !p.trim().is_empty()),
                acceptance: ticket.acceptance.clone(),
                plan: feature
                    .and_then(|f| f.plan.as_ref())
                    .map(|p| p.summary.trim().to_string())
                    .filter(|s| !s.is_empty()),
                reason: feature.and_then(abandon_reason),
                key,
            })
        })
        .collect()
}

// ---------- FR-13–FR-17: one pass ----------

/// Forward order of the groups. `done` and `rejected` are both terminal (same rank).
fn rank(group: StageGroup) -> u8 {
    match group {
        StageGroup::Intake => 0,
        StageGroup::Backlog => 1,
        StageGroup::Working => 2,
        StageGroup::Review => 3,
        StageGroup::Acceptance => 4,
        StageGroup::Done | StageGroup::Rejected => 5,
    }
}

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// Jira's `current` status already maps (in the saved table) to a group later than `group`.
/// A status the table does not name (*Blocked*) is not ahead of anything (FR-17: next change
/// applies as usual). A status on several groups counts at its **earliest** one: a team that maps
/// rejected → *To Do* must not have every forward move from *To Do* read as backward (review N2).
pub fn is_ahead(bridge: &JiraCohorteSettings, current: &str, group: StageGroup) -> bool {
    StageGroup::ALL
        .iter()
        .filter(|g| bridge.status_for(**g).is_some_and(|s| same(s, current)))
        .map(|g| rank(*g))
        .min()
        .is_some_and(|r| r > rank(group))
}

fn cut_bytes(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max - '…'.len_utf8();
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", s[..end].trim_end())
}

/// FR-15: the group's comment, when the group posts and its source exists — prefixed
/// `cohorte · <stage>`. Never a made-up text: no source ⇒ `None`.
pub fn comment_for(bridge: &JiraCohorteSettings, l: &Linked) -> Option<String> {
    if !bridge.posts(l.group) {
        return None;
    }
    let text = match l.group {
        StageGroup::Working => l.plan.as_deref().map(|p| cut_bytes(p, PLAN_MAX_BYTES)),
        StageGroup::Review => {
            l.pr.as_deref()
                .map(|p| format!("Pull request: {}", p.trim()))
        }
        StageGroup::Acceptance => l.acceptance.clone(),
        StageGroup::Rejected => l.reason.clone(),
        _ => None,
    }?;
    Some(format!("cohorte · {}\n\n{}", l.stage, text))
}

/// What one pass did for one linked ticket that needed Jira.
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub key: String,
    /// Jira's issue id (every write targets it). `None` when the issue could not be read.
    pub ticket_id: Option<String>,
    pub group: StageGroup,
    pub writes: Vec<JiraWriteResult>,
    /// A write failed: the change stays queued (memory not advanced) and is replayed.
    pub pending: bool,
}

/// The mirror is on: Jira's switch and the bridge switch (FR-22). Off ⇒ zero calls, zero writes,
/// the memory untouched.
pub fn mirror_on(settings: &ConnectionSettings, bridge: &JiraCohorteSettings) -> bool {
    settings.enabled && bridge.bridge_enabled()
}

fn failed(r: &JiraWriteResult) -> bool {
    r.outcome == WriteOutcome::Failed
}

/// Worth replaying: Jira could not be reached or refused the sign-in. Anything else (the ticket
/// deleted, a write refused) is recorded as `failed` and the mirror moves on (§7).
pub fn retryable(r: &JiraWriteResult) -> bool {
    r.outcome == WriteOutcome::Failed
        && r.error.as_ref().is_some_and(|e| {
            matches!(
                e.code,
                crate::ipc::ErrorCode::JiraUnreachable | crate::ipc::ErrorCode::JiraNotConnected
            )
        })
}

/// One pass over a root's linked tickets (FR-13–FR-17). Returns an [`Outcome`] for each ticket
/// that needed Jira; the memory is updated in place and the bool says whether it changed.
pub fn reconcile(
    client: &dyn JiraClient,
    settings: &ConnectionSettings,
    bridge: &JiraCohorteSettings,
    links: &[Linked],
    memory: &mut Memory,
    now: i64,
) -> (Vec<Outcome>, bool) {
    let mut outcomes = Vec::new();
    let mut changed = false;
    if !mirror_on(settings, bridge) {
        return (outcomes, changed);
    }
    for l in links {
        let Some(memo) = memory.get(&l.key).cloned() else {
            // FR-16 first sight: record, never write.
            memory.insert(l.key.clone(), Memo::seen(l.group));
            changed = true;
            continue;
        };
        let target = bridge.status_for(l.group).map(str::to_string);
        let comment = target.as_ref().and_then(|_| comment_for(bridge, l));
        let group_changed = memo.last_group != l.group;
        let owed_now = memo.comment_owed && comment.is_some();
        if !(group_changed || owed_now) {
            continue; // FR-13: rounds, questions, anything inside one group
        }
        // "Many stages, one status": the mapped status did not change ⇒ no transition (and so a
        // manual move made since is left alone, FR-17).
        let status_changes = group_changed
            && match (&target, &memo.last_mirrored_status) {
                (Some(t), Some(last)) => !same(t, last),
                (Some(_), None) => true,
                (None, _) => false,
            };
        // The group posts but its source is not there yet (the CP1 plan is written after
        // `take`, a PR link may land a poll after `pr`): owed, posted once it appears.
        let owed_next = target.is_some() && bridge.posts(l.group) && comment.is_none();
        let mut next = Memo {
            last_group: l.group,
            last_mirrored_status: memo.last_mirrored_status.clone(),
            issue_id: memo.issue_id.clone(),
            comment_owed: owed_next,
        };
        if !status_changes && comment.is_none() {
            // not mirrored, or nothing to say yet: the group moves on without a Jira call
            memory.insert(l.key.clone(), next);
            changed = true;
            continue;
        }
        let mut writes_out = Vec::new();
        let issue = client.issue(&l.key);
        match &issue {
            Err(e) => writes_out.push(JiraWriteResult {
                kind: if status_changes {
                    super::JiraWriteKind::MirrorTransition
                } else {
                    super::JiraWriteKind::MirrorComment
                },
                outcome: WriteOutcome::Failed,
                reason: None,
                error: Some(e.clone()),
                at: now,
            }),
            // jira-tickets §7 *moved*: gate on the LIVE issue's project, never the key cohorte
            // carries — a ticket moved to another project (mapped or not) is not mirrored.
            Ok(issue)
                if !same(&issue.project_key, super::project_of(&l.key))
                    || settings.project_for(&issue.project_key).is_none() =>
            {
                writes_out.push(JiraWriteResult {
                    kind: if status_changes {
                        super::JiraWriteKind::MirrorTransition
                    } else {
                        super::JiraWriteKind::MirrorComment
                    },
                    outcome: WriteOutcome::Skipped,
                    reason: Some(super::WriteReason::NotMapped),
                    error: None,
                    at: now,
                });
            }
            Ok(issue) => {
                next.issue_id = Some(issue.id.clone());
                if let (true, Some(t)) = (status_changes, &target) {
                    let ahead = is_ahead(bridge, &issue.status.name, l.group);
                    let current = &issue.status.name;
                    let r = writes::mirror_transition(client, &issue.id, current, t, ahead, now);
                    // Jira is at the target now (moved, or found there): that is what was mirrored.
                    if r.outcome == WriteOutcome::Done
                        || r.reason == Some(super::WriteReason::Already)
                    {
                        next.last_mirrored_status = Some(t.clone());
                    }
                    writes_out.push(r);
                }
                if let Some(body) = &comment {
                    if !writes_out.iter().any(failed) {
                        writes_out.push(writes::mirror_comment(client, &issue.id, body, now));
                    }
                }
            }
        }
        let pending = writes_out.iter().any(retryable);
        // The transition went through and only the comment is queued: the move is remembered and
        // the comment is owed, so the replay posts it alone — a retry never re-transitions over a
        // manual move made in between (review N1, FR-17).
        let moved = writes_out
            .iter()
            .any(|r| r.kind == super::JiraWriteKind::MirrorTransition && !failed(r));
        if pending && moved {
            next.comment_owed = comment.is_some();
            memory.insert(l.key.clone(), next.clone());
            changed = true;
        } else if pending {
            // queued: the memory keeps the change to replay, learning only the issue id
            if let Some(slot) = memory.get_mut(&l.key) {
                if slot.issue_id != next.issue_id {
                    slot.issue_id = next.issue_id.clone();
                    changed = true;
                }
            }
        } else {
            memory.insert(l.key.clone(), next.clone());
            changed = true;
        }
        outcomes.push(Outcome {
            key: l.key.clone(),
            ticket_id: next.issue_id,
            group: l.group,
            writes: writes_out,
            pending,
        });
    }
    (outcomes, changed)
}

// ---------- the app: listener, worker, events ----------

/// The cohorte event types whose documents can move a stage (FR-11).
fn moves_a_stage(kind: &str) -> bool {
    matches!(
        kind,
        "snapshot" | "ticket.changed" | "ticket.removed" | "feature.changed"
    )
}

/// The root a cohorte event payload names, when it is one the mirror reads.
pub fn root_of_event(payload: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(payload).ok()?;
    if !moves_a_stage(v.get("type")?.as_str()?) {
        return None;
    }
    v.get("root")?.as_str().map(str::to_string)
}

/// FR-11: subscribe to cohorte's documents in-process and run the mirror on its own thread.
/// Called once from `.setup()`.
pub fn start(app: &tauri::AppHandle) {
    use tauri::Listener;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    app.listen_any(crate::cohorte::EVENT_CHANNEL, move |event| {
        if let Some(root) = root_of_event(event.payload()) {
            let _ = tx.send(root);
        }
    });
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("jira-mirror".into())
        .spawn(move || worker(&app, &rx));
}

fn worker(app: &tauri::AppHandle, rx: &std::sync::mpsc::Receiver<String>) {
    use std::sync::mpsc::RecvTimeoutError;
    use std::time::{Duration, Instant};
    let every = Duration::from_millis(RETRY_MS);
    let mut pending: BTreeSet<String> = BTreeSet::new();
    let mut next_retry = Instant::now() + every;
    loop {
        let wait = next_retry.saturating_duration_since(Instant::now());
        let mut roots: BTreeSet<String> = match rx.recv_timeout(wait) {
            // a burst of events for one poll is one pass
            Ok(first) => std::iter::once(first).chain(rx.try_iter()).collect(),
            Err(RecvTimeoutError::Timeout) => BTreeSet::new(),
            Err(RecvTimeoutError::Disconnected) => return,
        };
        // A busy root's events must not starve a queued one: replay on the deadline regardless.
        if Instant::now() >= next_retry {
            roots.extend(pending.iter().cloned());
            next_retry = Instant::now() + every;
        }
        for root in roots {
            if super::commands::mirror_root(app, &root) {
                pending.insert(root);
            } else {
                pending.remove(&root);
            }
        }
    }
}

#[cfg(test)]
#[path = "mirror_tests.rs"]
mod tests;
