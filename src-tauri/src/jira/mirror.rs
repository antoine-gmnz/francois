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
//!  * **Memory** (FR-16): `{ lastGroup, lastMirroredStatus }` per `<site>/<KEY>` in
//!    `<appDataDir>/jira-bridge.json` (jira-multi-account FR-50), disposable. First sight records without writing; a stored
//!    group that differs from the current one is one change, to the current group only (the
//!    start-up catch-up), and the `backward` rule keeps it forward-only.
//!  * **Jira unreachable**: a failed write leaves the memory where it was — the change stays
//!    queued in memory and is replayed every [`RETRY_MS`] until Jira answers. The listener only
//!    queues a root; the work runs on the mirror's own thread, so cohorte is never blocked.
//!  * **One account down** (jira-multi-account FR-51): each linked ticket is written with its own
//!    connection and that one's table. The first sign that it is down (no answer, `401`,
//!    `429`) rests that connection for [`RETRY_MS`]:
//!    the rest of its tickets stay queued without a request, and the other accounts' go through.
//!
//! Nothing here logs ticket text; the only file written is `jira-bridge.json`.

use super::bridge::{JiraCohorteSettings, JiraCohorteTable, StageGroup};
use super::client::JiraClient;
use super::link::{self, Candidate, RootMapping};
use super::list_gate::account_down;
use super::roots::CohorteRoot;
use super::route::Routes;
use super::{writes, ConnectionSettings, JiraWriteResult, WriteOutcome};
use crate::ipc::AppError;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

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
    #[serde(deserialize_with = "kept_group")]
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

/// A memory written against cohorte 4 may say `acceptance`, a stage 1.0 no longer has: merged, not
/// accepted yet. It reads as `review`, the last stage before it, so that the ticket's move to
/// `done` is still one change. Refusing it would drop the whole memory.
fn kept_group<'de, D: serde::Deserializer<'de>>(d: D) -> Result<StageGroup, D::Error> {
    let word = String::deserialize(d)?;
    if word == "acceptance" {
        return Ok(StageGroup::Review);
    }
    StageGroup::deserialize(serde::de::value::StringDeserializer::new(word))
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
///
/// jira-multi-account FR-50: a bare key was written by an older version, which knows one site —
/// `old_site`, the old connection's. It takes that site, over an entry already there since the
/// older version wrote last; the memo is as it was, so what was mirrored is not mirrored again.
/// Without an old connection it is kept, and means nothing.
pub fn load_memory(dir: &Path, old_site: Option<&str>) -> Memory {
    let mut memory = std::fs::read(dir.join(MEMORY_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice::<MemoryDoc>(&b).ok())
        .map(|d| d.tickets)
        .unwrap_or_default();
    if let Some(site) = old_site {
        let keys: Vec<String> = memory.keys().cloned().collect();
        for key in keys.iter().filter(|k| !k.contains('/')) {
            if let Some(memo) = memory.remove(key) {
                memory.insert(link::site_key(site, key), memo);
            }
        }
    }
    memory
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
    /// Runs `f` on the memory; saves it when `f` says it changed. `old_site`: [`load_memory`]'s.
    pub fn with<T>(
        &self,
        dir: &Path,
        old_site: Option<&str>,
        f: impl FnOnce(&mut Memory) -> (T, bool),
    ) -> T {
        let mut guard = self.cache.lock().unwrap_or_else(|p| p.into_inner());
        let memory = guard.get_or_insert_with(|| load_memory(dir, old_site));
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
    /// Its site and its connection, from the mapping of its root (jira-multi-account FR-49).
    pub site: String,
    pub connection_id: String,
    pub key: String,
    pub cohorte_id: String,
    /// The cohorte stage the comment prefix names: the ticket's status, or `abandoned`.
    pub stage: String,
    pub group: StageGroup,
    /// `CohorteTicket.pr` / `CohorteFeature.pr`.
    pub pr: Option<String>,
    /// `feature.plan.summary` (CP1).
    pub plan: Option<String>,
    /// The person's words recorded with an `abandon` decision, when they gave any.
    pub reason: Option<String>,
}

/// FR-15, pinned against cohorte (`flow.checkpoint`): an abandon is recorded as a decision
/// `{ chosen: "abandon", rationale: "<from a host|typed at a terminal>[: <their words>]" }`.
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
/// `mapped` (the mappings this root may be linked through) — resolved back through FR-3 so the
/// mirrored ticket is the one the rest of the app links (most recent, not rejected).
pub fn linked_tickets(view: &crate::cohorte::RootView, mapped: &[RootMapping]) -> Vec<Linked> {
    if mapped.is_empty() {
        return Vec::new();
    }
    let projects: Vec<String> = mapped.iter().map(|m| m.project.clone()).collect();
    let candidates: Vec<Candidate> = super::bridge::candidates(&view.tickets);
    let keys: BTreeSet<String> = candidates
        .iter()
        .filter_map(|c| link::jira_key_of(c, &projects).map(|(k, _)| k))
        .collect();
    keys.into_iter()
        .filter_map(|key| {
            let project = super::project_of(&key);
            let of = mapped.iter().find(|m| m.project == project)?;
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
                site: of.site.clone(),
                connection_id: of.connection_id.clone(),
                cohorte_id: found.id.clone(),
                stage,
                group,
                pr: ticket
                    .pr
                    .clone()
                    .or_else(|| feature.and_then(|f| f.pr.clone()))
                    .filter(|p| !p.trim().is_empty()),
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
        StageGroup::Done | StageGroup::Rejected => 4,
    }
}

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// Jira's `current` status already maps (in the saved table) to a group later than `group`.
/// A status the table does not name (*Blocked*) is not ahead of anything (FR-17: next change
/// applies as usual). A status on several groups counts at its **earliest** one: a team that maps
/// rejected → *To Do* must not have every forward move from *To Do* read as backward (review N2).
pub fn is_ahead(table: &JiraCohorteTable, current: &str, group: StageGroup) -> bool {
    StageGroup::ALL
        .iter()
        .filter(|g| table.status_for(**g).is_some_and(|s| same(s, current)))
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
pub fn comment_for(table: &JiraCohorteTable, l: &Linked) -> Option<String> {
    if !table.posts(l.group) {
        return None;
    }
    let text = match l.group {
        StageGroup::Working => l.plan.as_deref().map(|p| cut_bytes(p, PLAN_MAX_BYTES)),
        StageGroup::Review => {
            l.pr.as_deref()
                .map(|p| format!("Pull request: {}", p.trim()))
        }
        StageGroup::Rejected => l.reason.clone(),
        _ => None,
    }?;
    Some(format!("cohorte · {}\n\n{}", l.stage, text))
}

/// What one pass did for one linked ticket that needed Jira.
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub site: String,
    pub key: String,
    /// Jira's issue id (every write targets it). `None` when the issue could not be read.
    pub ticket_id: Option<String>,
    pub group: StageGroup,
    pub writes: Vec<JiraWriteResult>,
    /// A write failed: the change stays queued (memory not advanced) and is replayed.
    pub pending: bool,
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

/// One connection's part of a pass: its client, its settings, its table and its linked tickets.
pub struct Line {
    pub connection_id: String,
    pub client: Arc<dyn JiraClient>,
    pub settings: ConnectionSettings,
    pub table: JiraCohorteTable,
    pub links: Vec<Linked>,
}

/// What each account has to mirror of one root (jira-multi-account FR-51). Nothing where cohorte
/// mirrors its tickets to Jira itself (cohorte-run FR-5): a ticket has one writer.
pub fn lines(routes: &Routes, root: &CohorteRoot, bridge: &JiraCohorteSettings) -> Vec<Line> {
    if root.view.provider.as_deref() == Some("jira") {
        return Vec::new();
    }
    let links = linked_tickets(&root.view, &root.linkable());
    routes
        .each()
        .filter_map(|r| {
            let id = r.connection.id;
            let mine = links.iter().filter(|l| l.connection_id == id);
            let links: Vec<Linked> = mine.cloned().collect();
            (!links.is_empty()).then(|| Line {
                table: bridge.table(&id),
                connection_id: id,
                client: r.client,
                settings: r.settings,
                links,
            })
        })
        .collect()
}

/// Connection id → when it last failed to answer (jira-multi-account FR-51).
pub type Resting = BTreeMap<String, i64>;

/// The worker replays on its own deadline, which comes a hair early or late.
const SLACK_MS: i64 = 1_000;

#[derive(Default)]
pub struct Pass {
    pub outcomes: Vec<Outcome>,
    /// The memory changed.
    pub changed: bool,
    /// A change is still queued: replay this root.
    pub pending: bool,
}

/// One pass over each connection's tickets — while Jira and the bridge are on (FR-22: off, the
/// caller makes none). A connection that does not answer, or refuses the token, costs one request
/// and keeps its own changes queued, nobody else's.
pub fn run(lines: &[Line], memory: &mut Memory, resting: &mut Resting, now: i64) -> Pass {
    let mut out = Pass::default();
    for line in lines {
        let failed_at = resting.get(&line.connection_id).copied();
        let rests = failed_at.is_some_and(|t| now - t < RETRY_MS as i64 - SLACK_MS);
        let mut down = rests;
        let one = reconcile(line, memory, &mut down, now);
        if !down {
            resting.remove(&line.connection_id);
        } else if !rests {
            resting.insert(line.connection_id.clone(), now);
        }
        out.outcomes.extend(one.outcomes);
        out.changed |= one.changed;
        out.pending |= one.pending;
    }
    out
}

/// One pass over a connection's linked tickets (FR-13–FR-17). Returns an [`Outcome`] for each ticket
/// that needed Jira; the memory is updated in place. While `down`, what needs Jira stays queued
/// with no request, and what does not is done all the same — a ticket is first seen, for one, or
/// its next change would be taken for the first.
fn reconcile(line: &Line, memory: &mut Memory, down: &mut bool, now: i64) -> Pass {
    let mut outcomes = Vec::new();
    let mut changed = false;
    let mut queued = false;
    let (client, settings, table) = (line.client.as_ref(), &line.settings, &line.table);
    for l in &line.links {
        let at = link::site_key(&l.site, &l.key);
        let Some(memo) = memory.get(&at).cloned() else {
            // FR-16 first sight: record, never write.
            memory.insert(at, Memo::seen(l.group));
            changed = true;
            continue;
        };
        let target = table.status_for(l.group).map(str::to_string);
        let comment = target.as_ref().and_then(|_| comment_for(table, l));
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
        let owed_next = target.is_some() && table.posts(l.group) && comment.is_none();
        let mut next = Memo {
            last_group: l.group,
            last_mirrored_status: memo.last_mirrored_status.clone(),
            issue_id: memo.issue_id.clone(),
            comment_owed: owed_next,
        };
        if !status_changes && comment.is_none() {
            // not mirrored, or nothing to say yet: the group moves on without a Jira call
            memory.insert(at.clone(), next);
            changed = true;
            continue;
        }
        if *down {
            queued = true;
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
                    let ahead = is_ahead(table, &issue.status.name, l.group);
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
        queued |= pending;
        // A `500` on this ticket alone is its own trouble: only it waits.
        *down |= writes_out
            .iter()
            .any(|r| failed(r) && r.error.as_ref().is_some_and(account_down));
        // The transition went through and only the comment is queued: the move is remembered and
        // the comment is owed, so the replay posts it alone — a retry never re-transitions over a
        // manual move made in between (review N1, FR-17).
        let moved = writes_out
            .iter()
            .any(|r| r.kind == super::JiraWriteKind::MirrorTransition && !failed(r));
        if pending && moved {
            next.comment_owed = comment.is_some();
            memory.insert(at.clone(), next.clone());
            changed = true;
        } else if pending {
            // queued: the memory keeps the change to replay, learning only the issue id
            if let Some(slot) = memory.get_mut(&at) {
                if slot.issue_id != next.issue_id {
                    slot.issue_id = next.issue_id.clone();
                    changed = true;
                }
            }
        } else {
            memory.insert(at.clone(), next.clone());
            changed = true;
        }
        outcomes.push(Outcome {
            site: l.site.clone(),
            key: l.key.clone(),
            ticket_id: next.issue_id,
            group: l.group,
            writes: writes_out,
            pending,
        });
    }
    Pass {
        outcomes,
        changed,
        pending: queued,
    }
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
