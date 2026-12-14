//! jira-cohorte-bridge JI-11 (FRAN-38): the CP4 watch — a requester's move in Jira becomes a
//! **proposal**, never a decision (FR-20, FR-20b).
//!
//!  * **What is watched**: linked tickets (FR-3/FR-4) whose cohorte stage is `acceptance`, and
//!    only those, while Jira, the bridge and *Turn Done / Reopened in Jira into a CP4 proposal*
//!    (FR-23, [`JiraCohorteSettings::cp4_from_jira`]) are on. Read from the documents
//!    cohorte-native-v4 keeps — no spawn.
//!  * **Since when**: `ticket.acceptance.at` (cohorte 4.2.0 stamps it with the acceptance note
//!    in `flow.onAcceptanceEnd`), else the ticket's `updated`. Both come from cohorte's
//!    documents, so a proposal is re-derived the same after a restart.
//!  * **Reading**: `issue` + `changelog(since)` + the newest comments. The latest status move
//!    since acceptance began, while Jira still sits where it put it: by the **reporter** into a
//!    `done` category ⇒ `ok`; back to `todo`/`inProgress` ⇒ `not-quite`; by anyone else ⇒ no
//!    proposal, an [`Cp4OtherMove`] note. A move into the acceptance status itself (the
//!    mirror's own transition) is neither. The reporter's latest comment since then rides along.
//!  * **Cadence**: every [`POLL_MS`] (×[`HIDDEN_FACTOR`] while the window is hidden); Jira
//!    unreachable ⇒ doubling up to [`BACKOFF_MAX_MS`]; the ticket gone ⇒ stopped for it.
//!  * **Per account** (jira-multi-account FR-51): each ticket is read with its own connection. The
//!    doubling is the connection's: one that does not answer costs one request, and the other
//!    accounts' tickets are read on time.
//!  * **Once per change**: a state is emitted only when it differs from the last one emitted;
//!    leaving `acceptance` (or the switch going off) withdraws a held one (`proposal: null`).
//!
//! Memory only: nothing here writes a file, and nothing here calls a Jira write — a Jira status
//! never runs anything by itself; recording CP4 is the user's typed `yes` (FR-20c).

use super::bridge::{JiraCohorteSettings, StageGroup};
use super::client::{ChangelogEntry, Comment, Issue, JiraClient};
use super::link::{site_key, RootMapping};
use super::list_gate::account_down;
use super::roots::CohorteRoot;
use super::route::Routes;
use super::{StatusCategory, UserRef};
use crate::ipc::{AppError, ErrorCode};
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::Arc;

/// FR-20: one reading a minute per watched ticket while the window shows.
pub const POLL_MS: i64 = 60_000;
/// FR-20: ×4 while the window is hidden.
pub const HIDDEN_FACTOR: i64 = 4;
/// §7: an unreachable Jira backs off ×2 up to 10 min.
pub const BACKOFF_MAX_MS: i64 = 600_000;
/// How many of the newest comments are read for the reporter's.
const COMMENTS_READ: u32 = 20;

// ---------- contract mirror (contract/jira-cohorte-bridge.ts) ----------

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Verdict {
    Ok,
    NotQuite,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Cp4Comment {
    pub body: String,
    pub at: i64,
}

/// contract `Cp4Proposal`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cp4Proposal {
    pub site: String,
    pub ticket_id: String,
    pub key: String,
    pub cohorte_id: String,
    pub root: String,
    pub verdict: Verdict,
    pub moved_to: String,
    pub by: UserRef,
    pub at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<Cp4Comment>,
}

/// contract `Cp4OtherMove`: moved by someone who is not the requester — the tab notes it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cp4OtherMove {
    pub moved_to: String,
    pub by: UserRef,
    pub at: i64,
}

/// contract `Cp4State`: one reading of one watched ticket (`jira_cp4_proposals` row).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cp4State {
    pub site: String,
    pub ticket_id: String,
    pub key: String,
    pub proposal: Option<Cp4Proposal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other_move: Option<Cp4OtherMove>,
}

impl Cp4State {
    fn says_something(&self) -> bool {
        self.proposal.is_some() || self.other_move.is_some()
    }

    fn withdrawn(&self) -> Cp4State {
        Cp4State {
            site: self.site.clone(),
            ticket_id: self.ticket_id.clone(),
            key: self.key.clone(),
            proposal: None,
            other_move: None,
        }
    }
}

// ---------- what is watched ----------

/// A linked ticket in `acceptance`.
#[derive(Clone, Debug, PartialEq)]
pub struct Watched {
    /// Its site and the connection that reads it, from its root's mapping (jira-multi-account
    /// FR-49).
    pub site: String,
    pub connection_id: String,
    pub key: String,
    pub cohorte_id: String,
    pub root: String,
    /// When acceptance began (epoch ms): the changelog is read from here.
    pub since: i64,
}

/// The linked tickets of one root (FR-4, tested only against `mapped`) whose stage is
/// `acceptance`, each with the moment acceptance began.
pub fn watched_in(view: &crate::cohorte::RootView, mapped: &[RootMapping]) -> Vec<Watched> {
    super::mirror::linked_tickets(view, mapped)
        .into_iter()
        .filter(|l| l.group == StageGroup::Acceptance)
        .filter_map(|l| {
            let ticket = view.tickets.iter().find(|t| t.id == l.cohorte_id)?;
            let since = ticket
                .acceptance_at
                .as_deref()
                .and_then(super::json::parse_time)
                .or_else(|| super::json::parse_time(&ticket.updated))?;
            Some(Watched {
                site: l.site,
                connection_id: l.connection_id,
                key: l.key,
                cohorte_id: l.cohorte_id,
                root: view.root.clone(),
                since,
            })
        })
        .collect()
}

/// What each account has to watch, over every root.
pub fn lines(routes: &Routes, roots: &[CohorteRoot], bridge: &JiraCohorteSettings) -> Vec<Line> {
    let mut all: Vec<Watched> = Vec::new();
    for w in roots
        .iter()
        .flat_map(|r| watched_in(&r.view, &r.linkable()))
    {
        if !all.iter().any(|o| o.site == w.site && o.key == w.key) {
            all.push(w);
        }
    }
    routes
        .each()
        .filter_map(|r| {
            let id = r.connection.id;
            let mine = all.iter().filter(|w| w.connection_id == id);
            let watched: Vec<Watched> = mine.cloned().collect();
            let acceptance = bridge.table(&id);
            let acceptance = acceptance.status_for(StageGroup::Acceptance);
            (!watched.is_empty()).then(|| Line {
                acceptance: acceptance.map(str::to_string),
                connection_id: id,
                token_saved_at: r.connection.token_saved_at,
                client: r.client,
                watched,
            })
        })
        .collect()
}

// ---------- one reading ----------

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// FR-20 over one reading. `acceptance_status` is the saved status the acceptance group mirrors
/// to: a move into it is the mirror's own (or a step back to acceptance), never a signal.
pub fn derive(
    w: &Watched,
    issue: &Issue,
    changelog: &[ChangelogEntry],
    comments: &[Comment],
    acceptance_status: Option<&str>,
) -> Cp4State {
    let mut state = Cp4State {
        site: w.site.clone(),
        ticket_id: issue.id.clone(),
        key: w.key.clone(),
        proposal: None,
        other_move: None,
    };
    let Some(last) = changelog
        .iter()
        .filter(|e| e.field == "status" && e.at >= w.since)
        .max_by_key(|e| e.at)
    else {
        return state;
    };
    let (Some(to), Some(by)) = (last.to.as_deref(), last.author.as_ref()) else {
        return state;
    };
    // Only while Jira still sits where that move put it (the category is the issue's).
    if !same(to, &issue.status.name) || acceptance_status.is_some_and(|a| same(a, to)) {
        return state;
    }
    let reporter = issue.reporter.as_ref().filter(|r| !r.account_id.is_empty());
    if reporter.is_some_and(|r| r.account_id == by.account_id) {
        let verdict = match issue.status.category {
            StatusCategory::Done => Verdict::Ok,
            StatusCategory::Todo | StatusCategory::InProgress => Verdict::NotQuite,
        };
        let comment = comments
            .iter()
            .filter(|c| c.created_at >= w.since && c.author_id.as_deref() == Some(&by.account_id))
            .max_by_key(|c| c.created_at)
            .map(|c| Cp4Comment {
                body: super::adf::to_text(&c.body).trim().to_string(),
                at: c.created_at,
            })
            .filter(|c| !c.body.is_empty());
        state.proposal = Some(Cp4Proposal {
            site: w.site.clone(),
            ticket_id: issue.id.clone(),
            key: w.key.clone(),
            cohorte_id: w.cohorte_id.clone(),
            root: w.root.clone(),
            verdict,
            moved_to: issue.status.name.clone(),
            by: by.clone(),
            at: last.at,
            comment,
        });
    } else {
        state.other_move = Some(Cp4OtherMove {
            moved_to: issue.status.name.clone(),
            by: by.clone(),
            at: last.at,
        });
    }
    state
}

/// Reads one watched ticket: `issue`, `changelog(since)`, the newest comments. Reads only.
pub fn poll(
    client: &dyn JiraClient,
    w: &Watched,
    acceptance_status: Option<&str>,
) -> Result<Cp4State, AppError> {
    let issue = client.issue(&w.key)?;
    let changelog = client.changelog(&issue.id, w.since)?;
    let comments = client.comments(&issue.id, COMMENTS_READ)?;
    Ok(derive(w, &issue, &changelog, &comments, acceptance_status))
}

// ---------- the watch: cadence, memory, once per change ----------

#[derive(Clone, Debug)]
struct Entry {
    connection_id: String,
    due: i64,
    /// In a row, on this ticket alone.
    failures: u32,
    /// The Jira ticket is gone (or unreadable for good): no more reads for it.
    stopped: bool,
    last: Option<Cp4State>,
}

/// A connection that did not answer.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Backoff {
    failures: u32,
    until: i64,
    /// The token it failed with.
    token_saved_at: Option<i64>,
}

/// Memory-only state of the watch, keyed by `<site>/<KEY>`.
#[derive(Default, Debug)]
pub struct Watch {
    entries: BTreeMap<String, Entry>,
    /// By connection id.
    down: BTreeMap<String, Backoff>,
}

/// One connection's part of a pass: the tickets it reads, and the status its table mirrors
/// acceptance to.
pub struct Line {
    pub connection_id: String,
    /// When its token was saved: another one ends a wait the last one earned.
    pub token_saved_at: Option<i64>,
    pub client: Arc<dyn JiraClient>,
    pub acceptance: Option<String>,
    pub watched: Vec<Watched>,
}

fn retryable(e: &AppError) -> bool {
    matches!(
        e.code,
        ErrorCode::JiraUnreachable | ErrorCode::JiraNotConnected
    )
}

impl Watch {
    /// When the ticket `key` of `site` is next read (tests, diagnostics).
    pub fn next_due(&self, site: &str, key: &str) -> Option<i64> {
        let e = self.entries.get(&site_key(site, key))?;
        let until = self
            .down
            .get(&e.connection_id)
            .map_or(i64::MIN, |b| b.until);
        (!e.stopped).then_some(e.due.max(until))
    }

    /// The readings worth showing: a held proposal or an other-move note.
    pub fn states(&self) -> Vec<Cp4State> {
        self.entries
            .values()
            .filter_map(|e| e.last.clone())
            .filter(Cp4State::says_something)
            .collect()
    }

    /// Keeps only the tickets of `lines`; a dropped one that said something is withdrawn.
    fn retain(&mut self, lines: &[Line], now: i64) -> Vec<Cp4State> {
        let wanted: BTreeMap<String, &str> = lines
            .iter()
            .flat_map(|l| &l.watched)
            .map(|w| (site_key(&w.site, &w.key), w.connection_id.as_str()))
            .collect();
        let mut out = Vec::new();
        self.entries.retain(|k, e| {
            let keep = wanted.contains_key(k);
            if !keep {
                if let Some(last) = e.last.as_ref().filter(|l| l.says_something()) {
                    out.push(last.withdrawn());
                }
            }
            keep
        });
        // §7: an account gone, or with a new token, has nothing to wait for.
        self.down.retain(|id, b| {
            lines
                .iter()
                .any(|l| l.connection_id == *id && l.token_saved_at == b.token_saved_at)
        });
        for (k, id) in wanted {
            let entry = self.entries.entry(k).or_insert(Entry {
                connection_id: String::new(),
                due: now,
                failures: 0,
                stopped: false,
                last: None,
            });
            // Mapped with another account now: what the last one could not read, this one may.
            if entry.connection_id != id {
                entry.connection_id = id.to_string();
                entry.stopped = false;
                entry.failures = 0;
                entry.due = now;
            }
        }
        out
    }

    /// Records one reading; returns the state to emit when it changed. A connection that did not
    /// answer is left alone for `every` × 2, 4, 8… — and so is a ticket Jira fails on, alone.
    fn record(
        &mut self,
        key: &str,
        result: Result<Cp4State, AppError>,
        token_saved_at: Option<i64>,
        now: i64,
        every: i64,
    ) -> Option<Cp4State> {
        let e = self.entries.get_mut(key)?;
        match result {
            Ok(state) => {
                self.down.remove(&e.connection_id);
                e.failures = 0;
                e.due = now + every;
                let changed = e.last.as_ref() != Some(&state);
                let worth =
                    state.says_something() || e.last.as_ref().is_some_and(Cp4State::says_something);
                e.last = Some(state.clone());
                (changed && worth).then_some(state)
            }
            Err(err) if retryable(&err) => {
                let until = |failures: u32| {
                    let factor = 1i64 << failures.min(10);
                    now + (every * factor).min(BACKOFF_MAX_MS.max(every))
                };
                if account_down(&err) {
                    let before = self.down.get(&e.connection_id).map_or(0, |b| b.failures);
                    let failures = before.saturating_add(1);
                    let backoff = Backoff {
                        failures,
                        until: until(failures),
                        token_saved_at,
                    };
                    self.down.insert(e.connection_id.clone(), backoff);
                } else {
                    e.failures = e.failures.saturating_add(1);
                    e.due = until(e.failures);
                }
                None
            }
            Err(_) => {
                // §7: the ticket was deleted (or is no longer readable) — the watch stops for it.
                e.stopped = true;
                e.last
                    .take()
                    .filter(Cp4State::says_something)
                    .map(|l| l.withdrawn())
            }
        }
    }
}

/// The watch is on: Jira's switch, the bridge switch (FR-22) and FR-23's CP4 switch.
pub fn watch_on(jira_enabled: bool, bridge: &JiraCohorteSettings) -> bool {
    jira_enabled && bridge.bridge_enabled() && bridge.cp4_from_jira()
}

/// One pass: reconcile the watched set, read every due ticket with its own connection, return what
/// changed (each to be emitted as one `cp4.proposal` event). With the watch off (`on`), nothing is
/// read and every held reading is withdrawn.
pub fn pass(watch: &mut Watch, lines: &[Line], on: bool, now: i64, hidden: bool) -> Vec<Cp4State> {
    let lines = if on { lines } else { &[] };
    let mut out = watch.retain(lines, now);
    let every = POLL_MS * if hidden { HIDDEN_FACTOR } else { 1 };
    for line in lines {
        for w in &line.watched {
            // Asked for each ticket: the first that fails leaves the rest for later.
            let down = watch.down.get(&line.connection_id);
            if down.is_some_and(|b| b.until > now) {
                break;
            }
            let key = site_key(&w.site, &w.key);
            let due = watch
                .entries
                .get(&key)
                .is_some_and(|e| !e.stopped && e.due <= now);
            if !due {
                continue;
            }
            let result = poll(line.client.as_ref(), w, line.acceptance.as_deref());
            if let Some(state) = watch.record(&key, result, line.token_saved_at, now, every) {
                out.push(state);
            }
        }
    }
    out
}

// ---------- the app: the watch's thread ----------

/// How often the thread looks at cohorte's kept documents (no Jira call unless a ticket is due).
const TICK_MS: u64 = 5_000;

/// FR-20: the watch on its own thread. Called once from `.setup()`. Each tick reads cohorte's
/// kept documents (no spawn) and calls Jira only for tickets in `acceptance` that are due.
pub fn start(app: &tauri::AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("jira-cp4".into())
        .spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
            super::commands::cp4_tick(&app, crate::cohorte::window_hidden(&app));
        });
}

#[cfg(test)]
#[path = "cp4_tests.rs"]
mod tests;
