//! jira-epic-cohorte FR-15, FR-16: the driver in the app. [`AppIo`] is `EpicIo` over the real
//! world — cohorte's relayed verbs, git, Jira, and the engine through `FleetHostSlot` — and one
//! worker thread runs every pass, so the commands run one at a time (for each root, and so for
//! all of them).
//!
//! Triggers (FR-16): cohorte's events (in-process, as the mirror listens), plan acceptance,
//! *Resume*, *Start now*, a limit change — all of which `session` reaches through [`kick`] and
//! [`start_reserved`] — app start, and a retry falling due.
//!
//! FRAN-113: *Stop all*'s pauses ride the same worker ([`stop_all`]), after any command in flight;
//! the PR watch has a thread of its own (`epic-watch`), because a `gh` call must not hold a start.

use super::bridge::TicketCreateDraft;
use super::epic_drive::{Driver, EpicIo};
use super::epic_drive_git;
use super::epic_stop::DriveFacts;
use super::epic_watch::Watch;
use crate::cohorte::{CohorteState, PullRequest, PullRequestState, RootView};
use crate::ipc::{AppError, ErrorCode};
use crate::orchestrator::persist::{FleetHostSlot, PersistedFleet};
use crate::orchestrator::ticket::HostRequest;
use crate::ticket_ref::TicketRef;
use std::collections::HashMap;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

struct AppIo(AppHandle);

fn no_engine() -> AppError {
    AppError::new(ErrorCode::Internal, "the session engine is not ready")
}

impl AppIo {
    fn fleets(&self) -> Option<tauri::State<'_, FleetHostSlot>> {
        self.0.try_state::<FleetHostSlot>()
    }
}

impl EpicIo for AppIo {
    fn orchestrators(&self) -> Vec<String> {
        self.fleets()
            .map(|f| f.0.orchestrators())
            .unwrap_or_default()
    }
    fn with_fleet(&self, id: &str, f: &mut dyn FnMut(&mut PersistedFleet) -> bool) -> bool {
        self.fleets().is_some_and(|s| s.0.with_fleet(id, f))
    }
    fn documents(&self, root: &str) -> Result<RootView, AppError> {
        crate::cohorte::refresh_list(&self.0, root)
    }
    fn view(&self, root: &str) -> Option<RootView> {
        let state = self.0.try_state::<CohorteState>()?;
        crate::cohorte::view_for_dir(&state, root)
    }
    fn create(&self, root: &str, draft: &TicketCreateDraft) -> Result<Option<String>, AppError> {
        let action = serde_json::to_value(draft)
            .and_then(serde_json::from_value)
            .map_err(|e| AppError::new(ErrorCode::Internal, e.to_string()))?;
        let state = self.0.state::<CohorteState>();
        let done = crate::cohorte::act(&self.0, &state, root.to_string(), None, action)?;
        Ok(done.ticket.map(|t| t.id))
    }
    fn fetch(&self, root: &str) -> Result<(), AppError> {
        epic_drive_git::fetch(root, epic_drive_git::FETCH_TIMEOUT)
    }
    fn behind(&self, dir: &str, branch: &str) -> Option<u32> {
        epic_drive_git::behind(dir, branch)
    }
    fn take(&self, root: &str, cohorte_id: &str) -> Result<(), AppError> {
        let action = crate::cohorte::Action::Take {
            ticket: cohorte_id.to_string(),
        };
        let state = self.0.state::<CohorteState>();
        crate::cohorte::act(&self.0, &state, root.to_string(), None, action).map(|_| ())
    }
    fn autopilot(&self, root: &str, cohorte_id: &str) -> Result<(), AppError> {
        let action = crate::cohorte::Action::Autopilot {
            ticket: cohorte_id.to_string(),
        };
        let state = self.0.state::<CohorteState>();
        crate::cohorte::act(&self.0, &state, root.to_string(), None, action).map(|_| ())
    }
    fn account(&self, root: &str) -> Option<String> {
        crate::cohorte::account_for(&self.0, root, None).0
    }
    fn route_error(&self, ticket: &TicketRef, root: &str) -> Option<AppError> {
        super::commands::epic_route_error(&self.0, ticket, root)
    }
    fn draft(
        &self,
        ticket: &TicketRef,
        root: &str,
        name: &str,
    ) -> Result<TicketCreateDraft, AppError> {
        let site = ticket.site.as_deref().unwrap_or_default();
        super::commands::cohorte_draft(&self.0, site, &ticket.key, root, Some(name))
            .map(|d| d.action)
    }
    fn live_host(&self, ticket: &TicketRef) -> Option<String> {
        self.fleets()?.0.live_host(ticket)
    }
    fn host(&self, request: &HostRequest) -> Result<String, AppError> {
        self.fleets().ok_or_else(no_engine)?.0.host(request)
    }
    fn pr_states(
        &self,
        root: &str,
        prs: &[PullRequest],
    ) -> Result<HashMap<u64, PullRequestState>, AppError> {
        super::epic_watch_gh::read(root, prs)
    }
    fn drive(&self, root: &str, cohorte_id: &str) -> Option<DriveFacts> {
        let state = self.0.try_state::<CohorteState>()?;
        let f = crate::cohorte::feature_state(&state, root, cohorte_id)?;
        Some(DriveFacts {
            phase: f.feature.phase,
            waiting: f.waiting.code,
            controls: f.controls,
        })
    }
    fn pause(&self, root: &str, cohorte_id: &str) -> Result<(), AppError> {
        let action = crate::cohorte::Action::Control {
            ticket: cohorte_id.to_string(),
            op: "pause".into(),
        };
        let state = self.0.state::<CohorteState>();
        crate::cohorte::act(&self.0, &state, root.to_string(), None, action).map(|_| ())
    }
    fn now(&self) -> u64 {
        crate::ids::now_ms()
    }
}

enum Job {
    /// Every fleet: app start, cohorte's documents, a retry falling due.
    All,
    One(String),
    /// A step *Start now* reserved: (orchestrator, step key).
    Start(String, String),
    /// A failed step *Retry* reserved (FR-43a).
    Retry(String, String),
    /// *Stop all*'s pauses (FR-50).
    StopAll(String),
}

/// Managed state: the worker's queue and the driver's memory.
struct DriveQueue {
    tx: Mutex<Sender<Job>>,
    driver: Arc<Driver>,
}

fn send(app: &AppHandle, job: Job) {
    if let Some(q) = app.try_state::<DriveQueue>() {
        let _ = q.tx.lock().unwrap_or_else(|p| p.into_inner()).send(job);
    }
}

/// A fleet changed in a way that may let a ticket be filed or started.
pub fn kick(app: &AppHandle, orchestrator_id: &str) {
    send(app, Job::One(orchestrator_id.to_string()));
}

/// *Start now*: what holds the step back by a failure is tried at once (FR-17, FR-19).
pub fn retry_now(app: &AppHandle, orchestrator_id: &str, step_key: &str) {
    if let Some(q) = app.try_state::<DriveQueue>() {
        q.driver.retry_now(orchestrator_id, step_key);
    }
}

/// A ticket step `queue::reserve_now` reserved: the driver runs fetch, take, host.
pub fn start_reserved(app: &AppHandle, orchestrator_id: &str, step_key: &str) {
    send(
        app,
        Job::Start(orchestrator_id.to_string(), step_key.to_string()),
    );
}

/// A failed ticket step `retry::reserve_retry` reserved: the driver sends `autopilot` once.
pub fn retry_reserved(app: &AppHandle, orchestrator_id: &str, step_key: &str) {
    send(
        app,
        Job::Retry(orchestrator_id.to_string(), step_key.to_string()),
    );
}

/// *Stop all* (FR-50), once the engine held the queue, took back the reservations and braked the
/// turns: `autopilot --pause` to every drive Francois owns, one at a time.
pub fn stop_all(app: &AppHandle, orchestrator_id: &str) {
    send(app, Job::StopAll(orchestrator_id.to_string()));
}

/// How often the watch looks at the fleets (no `gh` call unless a root is due).
const WATCH_TICK: Duration = Duration::from_secs(5);

/// Called once from `.setup()`, after the gate's `FleetHostSlot` is installed.
pub fn start(app: &AppHandle) {
    use tauri::Listener;
    let (tx, rx) = channel::<Job>();
    let driver = Arc::new(Driver::default());
    let events = tx.clone();
    app.listen_any(crate::cohorte::EVENT_CHANNEL, move |_| {
        let _ = events.send(Job::All);
    });
    let _ = tx.send(Job::All); // app start
    app.manage(DriveQueue {
        tx: Mutex::new(tx),
        driver: driver.clone(),
    });
    let io = AppIo(app.clone());
    let watch_io = AppIo(app.clone());
    let watch = Watch::default();
    let _ = std::thread::Builder::new()
        .name("epic-watch".into())
        .spawn(move || loop {
            std::thread::sleep(WATCH_TICK);
            watch.tick(&watch_io, crate::cohorte::window_hidden(&watch_io.0));
        });
    let _ = std::thread::Builder::new()
        .name("epic-drive".into())
        .spawn(move || loop {
            let wait = driver
                .next_due(io.now())
                .map_or(Duration::from_secs(3600), |due| {
                    Duration::from_millis(due.saturating_sub(io.now()))
                });
            let first = match rx.recv_timeout(wait) {
                Ok(job) => job,
                Err(RecvTimeoutError::Timeout) => Job::All,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            // A burst is one pass: cohorte's poller emits several events per poll.
            let mut all = false;
            let mut ones = Vec::new();
            for job in std::iter::once(first).chain(rx.try_iter()) {
                match job {
                    Job::All => all = true,
                    Job::One(id) => ones.push(id),
                    Job::Start(id, key) => driver.start_reserved(&io, &id, &key),
                    Job::Retry(id, key) => super::epic_retry::retry(&io, &id, &key),
                    Job::StopAll(id) => driver.stop_drives(&io, &id),
                }
            }
            if all {
                driver.pass_all(&io);
            } else {
                ones.sort();
                ones.dedup();
                for id in ones {
                    driver.pass(&io, &id);
                }
            }
        });
}
