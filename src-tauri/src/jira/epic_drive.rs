//! jira-epic-cohorte FR-15 – FR-23 (EP-4, FRAN-108): the driver. It files every ticket step of an
//! accepted plan in cohorte, then starts each one when the queue lets it — `git fetch origin`,
//! `cohorte take <id> --detach`, the host session — with no window open.
//!
//! **A pass holds no memory of what it did.** Each trigger reads the persisted fleet and fresh
//! documents again, and sends the next command that is missing. A stop between two commands is
//! therefore resumed where it is: the ticket is looked up by its key before any `create` or `take`
//! (FR-18), and a host by its ticket before one is created. What it remembers — retries and their
//! backoff, the hosts it already tried — is memory only (§6), and losing it costs at most one try.
//!
//! Every command goes through [`EpicIo`], so the tests drive a fake. `jira` names `cohorte` and
//! `orchestrator`, never `session`: the engine is reached through `FleetHost`, which `session`
//! implements and the crate root installs (`epic_drive_app.rs`).
//!
//! Watching PRs is `epic_watch.rs`, and *Stop all*'s pauses `epic_stop.rs` (FRAN-113): both go
//! through the same [`EpicIo`].

use super::bridge::{self, TicketCreateDraft};
use super::epic_stop::DriveFacts;
use super::link;
use crate::cohorte::{PullRequest, PullRequestState, RootView};
use crate::ipc::{AppError, ErrorCode};
use crate::orchestrator::persist::PersistedFleet;
use crate::orchestrator::ticket::{HostRequest, StepCohorte, TicketHold, TicketStep};
use crate::orchestrator::{projection, queue, FleetStep, FleetStepState};
use crate::ticket_ref::TicketRef;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// What the driver does to the world. Each method is one command, or one read of the engine.
pub(crate) trait EpicIo: Send + Sync {
    /// Every orchestrator that has a fleet.
    fn orchestrators(&self) -> Vec<String>;
    /// `FleetHost::with_fleet`: `f` under the engine's lock, saved and shown when it says so.
    fn with_fleet(
        &self,
        orchestrator_id: &str,
        f: &mut dyn FnMut(&mut PersistedFleet) -> bool,
    ) -> bool;
    /// A fresh `cohorte ticket list` of the root, folded into the app's documents.
    fn documents(&self, root: &str) -> Result<RootView, AppError>;
    /// The root's documents as the app holds them now: no command.
    fn view(&self, root: &str) -> Option<RootView>;
    /// `cohorte ticket create … --status validate`: the id of the document it returned, if any.
    fn create(&self, root: &str, draft: &TicketCreateDraft) -> Result<Option<String>, AppError>;
    /// `git fetch origin` in the root, 60 s at most.
    fn fetch(&self, root: &str) -> Result<(), AppError>;
    /// Commits of `origin/HEAD` that `branch` lacks, read in `dir`; `None` without `origin/HEAD`.
    fn behind(&self, dir: &str, branch: &str) -> Option<u32>;
    /// `cohorte take <id> --detach`.
    fn take(&self, root: &str, cohorte_id: &str) -> Result<(), AppError>;
    /// The Claude account cohorte is driven with: the project's default (FR-22).
    fn account(&self, root: &str) -> Option<String>;
    /// Why a step not filed yet must not be adopted or filed now, `None` when it may: the ticket's
    /// account and cohorte root as they resolve today (§7). The account's error when it cannot
    /// answer (`JIRA_PROJECT_NOT_MAPPED`, `JIRA_NOT_CONNECTED`), the root not detected, the project
    /// remapped to another repository than `root`, or `JIRA_COHORTE_AMBIGUOUS` when two sites share
    /// the key in the root (MA FR-49).
    fn route_error(&self, ticket: &TicketRef, root: &str) -> Option<AppError>;
    /// bridge FR-8's draft, the ticket read from Jira with **its** account (MA FR-24).
    fn draft(
        &self,
        ticket: &TicketRef,
        root: &str,
        name: &str,
    ) -> Result<TicketCreateDraft, AppError>;
    /// A live session that already works this ticket.
    fn live_host(&self, ticket: &TicketRef) -> Option<String>;
    /// Creates the host session; its id.
    fn host(&self, request: &HostRequest) -> Result<String, AppError>;
    /// FR-46: the state GitHub gives each of `prs`, all of one root, in **one** `gh` call.
    fn pr_states(
        &self,
        root: &str,
        prs: &[PullRequest],
    ) -> Result<HashMap<u64, PullRequestState>, AppError>;
    /// `cohorte autopilot <id> --detach`: a failed step's Retry (FR-43a), a merged PR (FR-47).
    fn autopilot(&self, root: &str, cohorte_id: &str) -> Result<(), AppError>;
    /// FR-50: what cohorte's kept documents say of the feature's drive. No command.
    fn drive(&self, root: &str, cohorte_id: &str) -> Option<DriveFacts>;
    /// FR-50: `cohorte autopilot <id> --pause`.
    fn pause(&self, root: &str, cohorte_id: &str) -> Result<(), AppError>;
    fn now(&self) -> u64;
}

/// FR-17: from 1 min to 10 min, doubling.
pub(crate) fn backoff_ms(failures: u32) -> u64 {
    let shift = failures.saturating_sub(1).min(4);
    (60_000u64 << shift).min(600_000)
}

/// When a held step may be tried again.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Retry {
    failures: u32,
    /// `u64::MAX`: only *Start now* tries again.
    due: u64,
}

/// The driver's memory: retries and the hosts already tried, nothing a restart needs.
#[derive(Default)]
pub(crate) struct Driver {
    retries: Mutex<HashMap<String, Retry>>,
    hosts_tried: Mutex<HashSet<String>>,
    /// *Start now* on a step whose filing is never retried by itself (a mismatched id).
    forced: Mutex<HashSet<String>>,
}

fn slot(orchestrator_id: &str, key: &str) -> String {
    format!("{orchestrator_id}\u{0}{key}")
}

fn snapshot(io: &dyn EpicIo, orchestrator_id: &str) -> Option<PersistedFleet> {
    let mut out = None;
    io.with_fleet(orchestrator_id, &mut |f| {
        out = Some(f.clone());
        false
    });
    out
}

fn ticket_of(step: &FleetStep) -> Option<&TicketStep> {
    step.step.ticket.as_ref()
}

/// A ticket step of the plan that cohorte does not have yet (FR-17).
fn unfiled(step: &FleetStep) -> bool {
    step.state == FleetStepState::Queued && ticket_of(step).is_some_and(|t| t.cohorte_id.is_none())
}

/// FR-17 step 2: the key's ticket in the root, unless cohorte only holds it as `rejected`.
fn adoptable(key: &str, view: &RootView) -> Option<String> {
    bridge::link_in(key, view)
        .filter(|l| l.found.status != "rejected")
        .map(|l| l.found.id)
}

fn set_hold(step: &mut FleetStep, hold: Option<TicketHold>, error: Option<AppError>) {
    let c = step.cohorte.get_or_insert_with(StepCohorte::default);
    c.hold = hold;
    c.hold_error = error;
}

fn find<'a>(fleet: &'a mut PersistedFleet, key: &str) -> Option<&'a mut FleetStep> {
    fleet.steps.iter_mut().find(|s| s.key == key)
}

fn id_mismatch(key: &str, id: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraCohorteIdMismatch,
        format!("cohorte filed it as {id}, which does not carry {key}."),
        serde_json::json!({ "cohorteId": id, "expectedPrefix": link::expected_id_prefix(key) }),
    )
}

/// FR-19: exit 5 also says what to type.
fn take_error(e: AppError, cohorte_id: &str) -> AppError {
    if e.code != ErrorCode::CohortePersonOnly {
        return e;
    }
    let command = format!("cohorte take {cohorte_id}");
    AppError::with_detail(
        ErrorCode::CohortePersonOnly,
        format!("The project's gate wants a person: type `{command}` in the project."),
        serde_json::json!({ "command": command }),
    )
}

/// A filing that did not happen, and whether it is tried again on its own.
struct NotFiled {
    error: AppError,
    retry: bool,
}

impl From<AppError> for NotFiled {
    fn from(error: AppError) -> Self {
        NotFiled { error, retry: true }
    }
}

impl Driver {
    /// One pass over one fleet: file, start, host (FR-16's triggers all come here).
    pub(crate) fn pass(&self, io: &dyn EpicIo, orchestrator_id: &str) {
        self.file(io, orchestrator_id);
        self.project(io, orchestrator_id);
        self.start(io, orchestrator_id);
        self.hosts(io, orchestrator_id);
    }

    pub(crate) fn pass_all(&self, io: &dyn EpicIo) {
        for id in io.orchestrators() {
            self.pass(io, &id);
        }
    }

    /// *Start now* (FR-17, FR-19): what is held by a failure is tried at once.
    pub(crate) fn retry_now(&self, orchestrator_id: &str, key: &str) {
        let at = slot(orchestrator_id, key);
        self.lock_retries().remove(&at);
        self.forced
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(at);
    }

    /// The earliest retry still to come, for the worker's timer. A date already past woke it once:
    /// whatever was not consumed then waits for a trigger, never for a timer firing at once.
    pub(crate) fn next_due(&self, now: u64) -> Option<u64> {
        let r = self.lock_retries();
        r.values()
            .map(|r| r.due)
            .filter(|d| *d != u64::MAX && *d > now)
            .min()
    }

    /// The fleet's roots as the app holds them now (no command): `epic_fleet` projects them on
    /// the same event, on its own thread, and a pass must not depend on which of the two is first.
    fn project(&self, io: &dyn EpicIo, orchestrator_id: &str) {
        let Some(fleet) = snapshot(io, orchestrator_id) else {
            return;
        };
        let mut roots: Vec<String> = fleet
            .steps
            .iter()
            .filter_map(|s| ticket_of(s).map(|t| t.root.clone()))
            .collect();
        roots.sort();
        roots.dedup();
        for root in roots {
            if let Some(view) = io.view(&root) {
                let now = io.now();
                io.with_fleet(orchestrator_id, &mut |f| projection::project(f, &view, now));
            }
        }
    }

    /// A filing never retried by itself whose error is saved with the step: a mismatched id. After
    /// a restart too, since the next try would not find that ticket by its key.
    fn never_by_itself(&self, orchestrator_id: &str, step: &FleetStep) -> bool {
        let mismatch = step
            .cohorte
            .as_ref()
            .and_then(|c| c.hold_error.as_ref())
            .is_some_and(|e| e.code == ErrorCode::JiraCohorteIdMismatch);
        let forced = self
            .forced
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&slot(orchestrator_id, &step.key));
        mismatch && !forced
    }

    fn lock_retries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Retry>> {
        self.retries.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// No retry remembered (a restart forgot it) is due at once.
    fn due(&self, orchestrator_id: &str, key: &str, now: u64) -> bool {
        self.lock_retries()
            .get(&slot(orchestrator_id, key))
            .is_none_or(|r| r.due <= now)
    }

    fn failed(&self, orchestrator_id: &str, key: &str, now: u64, retry: bool) {
        let mut r = self.lock_retries();
        let e = r.entry(slot(orchestrator_id, key)).or_insert(Retry {
            failures: 0,
            due: 0,
        });
        e.failures = e.failures.saturating_add(1);
        e.due = if retry {
            now.saturating_add(backoff_ms(e.failures))
        } else {
            u64::MAX
        };
    }

    fn succeeded(&self, orchestrator_id: &str, key: &str) {
        self.retry_now(orchestrator_id, key);
    }

    fn hold(
        &self,
        io: &dyn EpicIo,
        orchestrator_id: &str,
        key: &str,
        hold: TicketHold,
        e: AppError,
    ) {
        io.with_fleet(orchestrator_id, &mut |f| {
            queue::release_start(f, key);
            let Some(s) = find(f, key) else { return false };
            set_hold(s, Some(hold), Some(e.clone()));
            true
        });
    }

    // ---------- FR-17: filing ----------

    fn file(&self, io: &dyn EpicIo, orchestrator_id: &str) {
        let Some(fleet) = snapshot(io, orchestrator_id) else {
            return;
        };
        for step in fleet.steps.iter().filter(|s| unfiled(s)) {
            let now = io.now();
            if !self.due(orchestrator_id, &step.key, now)
                || self.never_by_itself(orchestrator_id, step)
            {
                continue;
            }
            let Some(t) = ticket_of(step) else { continue };
            // An earlier filing took a while: look again, the step may have been dropped since.
            let mut still = false;
            io.with_fleet(orchestrator_id, &mut |f| {
                still = find(f, &step.key).is_some_and(|s| unfiled(s));
                false
            });
            if !still {
                continue;
            }
            match self.file_one(io, t, &step.step.name) {
                Ok(id) => {
                    self.succeeded(orchestrator_id, &step.key);
                    self.record(io, orchestrator_id, &step.key, &id, io.account(&t.root));
                }
                Err(NotFiled { error, retry }) => {
                    self.failed(orchestrator_id, &step.key, now, retry);
                    self.hold(io, orchestrator_id, &step.key, TicketHold::NotFiled, error);
                }
            }
        }
    }

    /// Steps 1 to 3 of FR-17, for one ticket: its cohorte id.
    fn file_one(&self, io: &dyn EpicIo, t: &TicketStep, name: &str) -> Result<String, NotFiled> {
        let key = t.ticket.key.as_str();
        // Nothing is looked up, adopted or created through a route that is gone or has moved: not
        // an account removed, a project remapped, nor two sites with one key.
        if let Some(e) = io.route_error(&t.ticket, &t.root) {
            return Err(e.into());
        }
        let view = io.documents(&t.root)?;
        if let Some(id) = adoptable(key, &view) {
            return Ok(id);
        }
        let draft = io.draft(&t.ticket, &t.root, name)?;
        match io.create(&t.root, &draft)? {
            Some(id) if link::id_matches(key, &id) => Ok(id),
            // Not tried again on its own: the next try would not find it by its key, and would
            // file a second one.
            Some(id) => Err(NotFiled {
                error: id_mismatch(key, &id),
                retry: false,
            }),
            // It ran and printed nothing usable: look again rather than create again.
            None => adoptable(key, &io.documents(&t.root)?).ok_or_else(|| {
                AppError::new(
                    ErrorCode::CohorteCliFailed,
                    "cohorte filed the ticket but did not say under which id.",
                )
                .into()
            }),
        }
    }

    fn record(
        &self,
        io: &dyn EpicIo,
        orchestrator_id: &str,
        key: &str,
        cohorte_id: &str,
        account: Option<String>,
    ) {
        let root = snapshot(io, orchestrator_id)
            .and_then(|f| f.steps.into_iter().find(|s| s.key == key))
            .and_then(|s| s.step.ticket.map(|t| t.root));
        let view = root.and_then(|r| io.view(&r));
        let now = io.now();
        io.with_fleet(orchestrator_id, &mut |f| {
            let Some(s) = find(f, key).filter(|s| s.state == FleetStepState::Queued) else {
                return false;
            };
            let Some(t) = s.step.ticket.as_mut() else {
                return false;
            };
            if t.cohorte_id.is_some() {
                return false;
            }
            t.cohorte_id = Some(cohorte_id.to_string());
            t.account_id = account.clone();
            if let Some(c) = s
                .cohorte
                .as_mut()
                .filter(|c| c.hold == Some(TicketHold::NotFiled))
            {
                c.hold = None;
                c.hold_error = None;
            }
            if let Some(v) = &view {
                projection::project(f, v, now);
            }
            true
        });
    }

    // ---------- FR-19: starting ----------

    fn start(&self, io: &dyn EpicIo, orchestrator_id: &str) {
        let now = io.now();
        // FR-17's backoff for a failed fetch: once due, the hold is lifted and the queue decides.
        // A failed take is never lifted here: *Start now* retries it.
        io.with_fleet(orchestrator_id, &mut |f| {
            let mut changed = false;
            for s in f
                .steps
                .iter_mut()
                .filter(|s| s.state == FleetStepState::Queued)
            {
                let failed_fetch = s
                    .cohorte
                    .as_ref()
                    .is_some_and(|c| c.hold == Some(TicketHold::FetchFailed));
                if failed_fetch && self.due(orchestrator_id, &s.key, now) {
                    set_hold(s, None, None);
                    changed = true;
                }
            }
            changed
        });
        let mut reserved = Vec::new();
        io.with_fleet(orchestrator_id, &mut |f| {
            reserved = queue::reserve_tickets(f);
            !reserved.is_empty()
        });
        for step in reserved {
            self.run_start(io, orchestrator_id, &step.key);
        }
    }

    /// A step reserved by *Start now* (`queue::reserve_now`): what held it is a retry.
    pub(crate) fn start_reserved(&self, io: &dyn EpicIo, orchestrator_id: &str, key: &str) {
        self.retry_now(orchestrator_id, key);
        io.with_fleet(orchestrator_id, &mut |f| {
            let Some(s) = find(f, key).filter(|s| s.starting) else {
                return false;
            };
            let retried = s.cohorte.as_ref().and_then(|c| c.hold);
            if matches!(
                retried,
                Some(TicketHold::FetchFailed | TicketHold::TakeFailed)
            ) {
                set_hold(s, None, None);
                return true;
            }
            false
        });
        self.run_start(io, orchestrator_id, key);
        self.hosts(io, orchestrator_id);
    }

    /// fetch, take, host — stopping at the first failure. The step is reserved (`starting`).
    fn run_start(&self, io: &dyn EpicIo, orchestrator_id: &str, key: &str) {
        let step = snapshot(io, orchestrator_id).and_then(|f| {
            f.steps
                .into_iter()
                .find(|s| s.key == key && s.starting && s.state == FleetStepState::Queued)
        });
        let Some((t, id)) = step
            .as_ref()
            .and_then(ticket_of)
            .and_then(|t| Some((t.clone(), t.cohorte_id.clone()?)))
        else {
            self.release(io, orchestrator_id, key);
            return;
        };
        // FR-18: look again. A ticket taken by hand, or abandoned since, is projected first; only a
        // step that is still ready goes on.
        let view = match io.documents(&t.root) {
            Ok(v) => v,
            Err(e) => {
                return self.hold(io, orchestrator_id, key, TicketHold::CohorteUnavailable, e)
            }
        };
        let now = io.now();
        let mut ready = false;
        io.with_fleet(orchestrator_id, &mut |f| {
            let changed = projection::project(f, &view, now);
            ready = f
                .steps
                .iter()
                .any(|s| s.key == key && s.starting && queue::startable(s));
            changed
        });
        if !ready {
            self.release(io, orchestrator_id, key);
            return;
        }
        // 1. `git fetch origin`, always: `take` branches off whatever `origin` says (FR-20).
        if let Err(e) = io.fetch(&t.root) {
            self.failed(orchestrator_id, key, now, true);
            return self.hold(io, orchestrator_id, key, TicketHold::FetchFailed, e);
        }
        self.succeeded(orchestrator_id, key);
        self.count_behind(io, &t.root, &view);
        // FR-50, FR-13: the fetch can take a minute. A *Stop all* meanwhile took the start back,
        // and a cost that reached its limit meanwhile stops it: `take` is the point of no return.
        let mut go = false;
        io.with_fleet(orchestrator_id, &mut |f| {
            go = queue::ticket_start_allowed(f).is_ok()
                && f.steps
                    .iter()
                    .any(|s| s.key == key && s.starting && s.state == FleetStepState::Queued);
            false
        });
        if !go {
            self.release(io, orchestrator_id, key);
            return;
        }
        // 2. `cohorte take <id> --detach`. Not tried again on its own.
        if let Err(e) = io.take(&t.root, &id) {
            return self.hold(
                io,
                orchestrator_id,
                key,
                TicketHold::TakeFailed,
                take_error(e, &id),
            );
        }
        if let Some(v) = io.view(&t.root) {
            io.with_fleet(orchestrator_id, &mut |f| {
                projection::project(f, &v, io.now())
            });
        }
        self.release(io, orchestrator_id, key);
        // 3. the host.
        self.ensure_host(io, orchestrator_id, key);
    }

    fn release(&self, io: &dyn EpicIo, orchestrator_id: &str, key: &str) {
        io.with_fleet(orchestrator_id, &mut |f| {
            let was = f.steps.iter().any(|s| s.key == key && s.starting);
            queue::release_start(f, key);
            was
        });
    }

    /// FR-23: after a fetch, every ticket step of the root with a worktree says how far behind
    /// `origin/HEAD` its branch is. Francois never rebases.
    fn count_behind(&self, io: &dyn EpicIo, root: &str, view: &RootView) {
        for orchestrator_id in io.orchestrators() {
            let Some(fleet) = snapshot(io, &orchestrator_id) else {
                continue;
            };
            let counts: Vec<(String, Option<u32>)> = fleet
                .steps
                .iter()
                .filter_map(|s| {
                    let t = ticket_of(s)?;
                    if !crate::cohorte::same_root(&t.root, root) {
                        return None;
                    }
                    let feature = view.features.get(t.cohorte_id.as_deref()?)?;
                    let branch = feature.branch.as_deref()?;
                    let dir = feature.worktree.as_deref()?;
                    Some((s.key.clone(), io.behind(dir, branch)))
                })
                .collect();
            if counts.is_empty() {
                continue;
            }
            io.with_fleet(&orchestrator_id, &mut |f| {
                let mut changed = false;
                for (key, behind) in &counts {
                    let Some(c) = find(f, key).and_then(|s| s.cohorte.as_mut()) else {
                        continue;
                    };
                    changed |= c.behind != *behind;
                    c.behind = *behind;
                }
                changed
            });
        }
    }

    // ---------- FR-21: the host ----------

    /// An active ticket step with no host gets one, once: an adopted ticket first seen active, or a
    /// start cut between `take` and the host.
    fn hosts(&self, io: &dyn EpicIo, orchestrator_id: &str) {
        let Some(fleet) = snapshot(io, orchestrator_id) else {
            return;
        };
        for s in &fleet.steps {
            if s.state == FleetStepState::Active && s.session_id.is_none() {
                self.ensure_host(io, orchestrator_id, &s.key);
            }
        }
    }

    fn ensure_host(&self, io: &dyn EpicIo, orchestrator_id: &str, key: &str) {
        let step =
            snapshot(io, orchestrator_id).and_then(|f| f.steps.into_iter().find(|s| s.key == key));
        let Some(step) = step.filter(|s| s.session_id.is_none()) else {
            return;
        };
        let Some(t) = ticket_of(&step).filter(|t| !t.host_removed) else {
            return;
        };
        let Some(cohorte_id) = t.cohorte_id.clone() else {
            return;
        };
        // Before cohorte has read the root (the app just started) no host can be checked: that
        // is no try.
        if !io.view(&t.root).is_some_and(|v| v.snapshotted) {
            return;
        }
        // Once per step and process: a host that could not be created is *Add a session*'s.
        if !self
            .hosts_tried
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(slot(orchestrator_id, key))
        {
            return;
        }
        let host = match io.live_host(&t.ticket) {
            Some(live) => live,
            None => match io.host(&HostRequest {
                orchestrator_id: orchestrator_id.to_string(),
                ticket: t.ticket.clone(),
                root: t.root.clone(),
                cohorte_id,
                session_name: host_name(&step.step.name, &t.ticket.key),
            }) {
                Ok(id) => id,
                // Never fails the step: the card works without a host, and nothing is logged
                // (a ticket's key is the user's data).
                Err(_) => return,
            },
        };
        io.with_fleet(orchestrator_id, &mut |f| {
            let Some(s) = find(f, key).filter(|s| s.session_id.is_none()) else {
                return false;
            };
            s.session_id = Some(host.clone());
            true
        });
    }
}

/// bridge FR-9b's name: 1 to 60 characters.
fn host_name(name: &str, key: &str) -> String {
    let name = name.trim();
    let name = if name.is_empty() { key } else { name };
    name.chars()
        .take(super::start::SESSION_NAME_MAX_CHARS)
        .collect()
}

#[cfg(test)]
#[path = "epic_drive_tests.rs"]
mod tests;
