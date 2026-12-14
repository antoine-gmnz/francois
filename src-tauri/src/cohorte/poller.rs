//! cohorte-native-v4 FR-7 / FR-8 / FR-9: poll the CLI, emit only changes.
//!
//! The diffing (`apply_*`) is pure — documents in, events out — so it is tested
//! without a `cohorte` binary. The thread around it only decides *when* to ask.

use super::documents::{self, is_terminal_phase};
use super::drive_log;
use super::spec_path;
use super::ticket_run::{self, Runs, TicketRun};
use super::{
    cli, detect, emit, watch, CohorteState, Event, FeatureState, Health, Inner, PollError,
    RootDocs, Ticket, WaitingCode,
};
use crate::ipc::{AppError, ErrorCode};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub const LIST_EVERY: Duration = Duration::from_secs(15);
pub const STATUS_EVERY: Duration = Duration::from_secs(3);
pub const HEALTH_EVERY: Duration = Duration::from_secs(10 * 60);
pub const BACKOFF_CAP: Duration = Duration::from_secs(60);
const HIDDEN_FACTOR: u32 = 4;
/// How often a poller re-checks which projects are open (FR-7). It reads the
/// registry and `Engine.sessions`, so it does not run on every 500 ms tick —
/// `resolve` and `cohorte_refresh` already reconcile eagerly when detections
/// change, and a kick reconciles at once.
const RECONCILE_EVERY: Duration = Duration::from_secs(5);

pub struct PollerHandle {
    stop: Arc<AtomicBool>,
    kick: Arc<(Mutex<bool>, Condvar)>,
}

impl PollerHandle {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.wake();
    }

    /// Make every document due now (refresh, or right after an action).
    pub fn wake(&self) {
        let (m, cv) = &*self.kick;
        *m.lock().unwrap_or_else(|p| p.into_inner()) = true;
        cv.notify_all();
    }
}

// ---------- pure diffing ----------

/// A feature that still needs the 3 s `--status` cadence: not finished, or
/// waiting on someone (FR-7).
pub fn needs_status(s: &FeatureState) -> bool {
    !is_terminal_phase(&s.feature.phase)
        || matches!(
            s.waiting.code,
            WaitingCode::Lead
                | WaitingCode::Checkpoint
                | WaitingCode::Question
                | WaitingCode::Elsewhere
                | WaitingCode::Lost
        )
}

/// Fold a `ticket list` document into `docs`; the first one is a `snapshot`.
pub fn apply_list(
    docs: &mut RootDocs,
    root: &str,
    list: documents::TicketList,
    account_id: Option<&str>,
    now: u64,
) -> Vec<Event> {
    let mut features: HashMap<String, FeatureState> = HashMap::new();
    for (id, raw) in &list.features {
        let Ok(mut from_list) = documents::feature_state_from_feature(
            raw,
            account_id.map(str::to_owned),
            now,
            list.controls,
        ) else {
            continue;
        };
        from_list.feature.spec = list.specs.get(id).cloned();
        // A richer status document (drive tail, parked questions) already kept
        // for the same feature content is not downgraded by the poorer list one.
        match docs.features.get(id) {
            Some(old) if old.feature == from_list.feature => from_list = old.clone(),
            // A list feature says nothing about a pending control: keep the one
            // the last status document gave while the drive is still running,
            // rather than flipping it to "unknown" until the next status poll.
            Some(old)
                if old.feature.phase == "autopilot" && from_list.feature.phase == "autopilot" =>
            {
                from_list.control = old.control.clone();
            }
            _ => {}
        }
        features.insert(id.clone(), from_list);
    }

    // The project may be given another provider at any time: the window learns it like the first.
    let moved = docs.snapshotted && docs.provider != list.provider;
    docs.provider = list.provider;
    if !docs.snapshotted || moved {
        docs.snapshotted = true;
        docs.tickets = list.tickets;
        docs.features = features;
        return vec![Event::Snapshot {
            root: root.to_string(),
            tickets: docs.tickets.clone(),
            features: docs.features.clone(),
            provider: docs.provider.clone(),
        }];
    }

    let mut events = Vec::new();
    for t in &list.tickets {
        if docs.tickets.iter().find(|o| o.id == t.id) != Some(t) {
            events.push(Event::TicketChanged {
                root: root.to_string(),
                ticket: t.clone(),
            });
        }
    }
    for old in &docs.tickets {
        if !list.tickets.iter().any(|t| t.id == old.id) {
            events.push(Event::TicketRemoved {
                root: root.to_string(),
                ticket_id: old.id.clone(),
            });
        }
    }
    for (id, new) in &features {
        let old = docs.features.get(id);
        if old.is_none_or(|o| !o.same_content(new)) {
            events.push(Event::FeatureChanged {
                root: root.to_string(),
                state: new.clone(),
                previous_waiting: old.map(|o| o.waiting.code),
            });
        }
    }
    docs.tickets = list.tickets;
    docs.features = features;
    events
}

/// Fold one `autopilot --status` document in. `None` when nothing changed.
pub fn apply_status(docs: &mut RootDocs, root: &str, doc: documents::StatusDoc) -> Vec<Event> {
    let mut events = Vec::new();
    if let Some(t) = doc.ticket {
        events.extend(upsert_ticket(docs, root, t));
    }
    events.extend(apply_feature(docs, root, doc.state));
    events
}

/// Fold a feature state (from a status poll or an action's document) in.
pub fn apply_feature(docs: &mut RootDocs, root: &str, state: FeatureState) -> Vec<Event> {
    let id = state.feature.id.clone();
    let old = docs.features.get(&id);
    if old.is_some_and(|o| o.same_content(&state)) {
        if let Some(o) = docs.features.get_mut(&id) {
            o.polled_at = state.polled_at;
        }
        return Vec::new();
    }
    let ev = Event::FeatureChanged {
        root: root.to_string(),
        previous_waiting: old.map(|o| o.waiting.code),
        state: state.clone(),
    };
    docs.features.insert(id, state);
    vec![ev]
}

pub fn upsert_ticket(docs: &mut RootDocs, root: &str, t: Ticket) -> Vec<Event> {
    match docs.tickets.iter_mut().find(|o| o.id == t.id) {
        Some(o) if *o == t => Vec::new(),
        Some(o) => {
            *o = t.clone();
            vec![Event::TicketChanged {
                root: root.to_string(),
                ticket: t,
            }]
        }
        None => {
            docs.tickets.push(t.clone());
            vec![Event::TicketChanged {
                root: root.to_string(),
                ticket: t,
            }]
        }
    }
}

/// A doctor document that differs from the kept one (ignoring its stamp).
pub fn apply_health(docs: &mut RootDocs, root: &str, health: Health) -> Option<Event> {
    let same = docs
        .health
        .as_ref()
        .is_some_and(|h| h.checks == health.checks && h.summary == health.summary);
    docs.health = Some(health.clone());
    (!same).then(|| Event::HealthChanged {
        root: root.to_string(),
        health,
    })
}

/// FR-7 backoff: the base interval doubled per consecutive failure, capped at
/// 60 s (and never below the base).
pub fn backoff(base: Duration, failures: u32) -> Duration {
    base.saturating_mul(1u32 << failures.min(10))
        .min(BACKOFF_CAP.max(base))
}

/// Per-feature `--status` pacing (FR-7): each id keeps its own next-due time
/// and failure count, so one failing ticket backs off alone.
#[derive(Default)]
pub struct StatusSchedule {
    next: HashMap<String, Instant>,
    failures: HashMap<String, u32>,
}

impl StatusSchedule {
    fn is_due(&self, id: &str, now: Instant, kicked: bool) -> bool {
        kicked || self.next.get(id).is_none_or(|t| now >= *t)
    }
}

/// One cycle of `--status` polls over the active features `ids`. A failure is
/// recorded against its own id and the cycle moves on to the next feature.
/// Returns the cycle's first failure with that id's backed-off retry delay.
/// The docs lock is the caller's business: `apply` takes it, `fetch` must not.
pub fn poll_statuses(
    ids: &[String],
    sched: &mut StatusSchedule,
    base: Duration,
    kicked: bool,
    stopped: impl Fn() -> bool,
    mut fetch: impl FnMut(&str) -> Result<documents::StatusDoc, AppError>,
    mut apply: impl FnMut(documents::StatusDoc),
) -> Option<(AppError, Duration)> {
    sched.next.retain(|k, _| ids.contains(k));
    sched.failures.retain(|k, _| ids.contains(k));
    let mut first = None;
    for id in ids {
        if stopped() {
            break;
        }
        if !sched.is_due(id, Instant::now(), kicked) {
            continue;
        }
        match fetch(id) {
            Ok(doc) => {
                apply(doc);
                sched.failures.remove(id);
                sched.next.insert(id.clone(), Instant::now() + base);
            }
            Err(e) => {
                let n = sched.failures.entry(id.clone()).or_default();
                *n = n.saturating_add(1);
                let retry = backoff(base, *n);
                sched.next.insert(id.clone(), Instant::now() + retry);
                first.get_or_insert((e, retry));
            }
        }
    }
    first
}

// ---------- accounts (FR-9) ----------

/// `(account id, CLAUDE_CONFIG_DIR)` for a spawn on behalf of `session_id`, or
/// — for polling and Settings — the project's default account.
///
/// FR-9 asks for "the most recently focused session in that project" for the
/// poller; the core has no focus signal, so the project default stands in.
pub fn account_for(
    app: &AppHandle,
    root: &str,
    session_id: Option<&str>,
) -> (Option<String>, Option<String>) {
    let from_session = session_id.and_then(|sid| {
        app.try_state::<crate::session::Engine>()
            .and_then(|e| e.account_of(sid))
    });
    let id = from_session
        .or_else(|| crate::project::default_account_of_root(app, root))
        .unwrap_or_else(|| crate::account::default_account_id(app));
    let dir = crate::account::claude_config_dir_of(app, &id);
    (Some(id), dir)
}

// ---------- the spawns the poller and the commands share ----------

fn run_locked(state: &CohorteState, root: &str, plan: &cli::Plan) -> Result<cli::Output, AppError> {
    let lock = state.spawn_lock(root);
    let _g = lock.lock().unwrap_or_else(|p| p.into_inner());
    cli::run(plan)
}

pub fn fetch_list(
    app: &AppHandle,
    root: &str,
    config_dir: Option<String>,
) -> Result<documents::TicketList, AppError> {
    let state = app.state::<CohorteState>();
    let plan = cli::Plan::flow(root, vec!["ticket".into(), "list".into()], config_dir);
    let out = run_locked(&state, root, &plan)?;
    if out.exit != 0 {
        return Err(cli::failed(out.exit, &out.stderr));
    }
    let mut list = documents::parse_ticket_list(&out.stdout)?;
    list.specs = spec_path::list_specs(root, &list.features);
    Ok(list)
}

pub fn fetch_status(
    app: &AppHandle,
    root: &str,
    ticket: &str,
    account_id: Option<String>,
    config_dir: Option<String>,
) -> Result<documents::StatusDoc, AppError> {
    let state = app.state::<CohorteState>();
    let plan = cli::Plan::flow(
        root,
        vec!["autopilot".into(), ticket.into(), "--status".into()],
        config_dir.clone(),
    );
    let out = run_locked(&state, root, &plan)?;
    if out.exit != 0 {
        return Err(cli::failed(out.exit, &out.stderr));
    }
    let mut doc = documents::parse_status(&out.stdout, account_id, crate::ids::now_ms())?;
    spec_path::fill_state(root, &mut doc.state);
    drive_log::fill_drive(root, config_dir.as_deref(), &mut doc.state);
    Ok(doc)
}

pub fn fetch_health(
    app: &AppHandle,
    root: &str,
    config_dir: Option<String>,
) -> Result<Health, AppError> {
    let state = app.state::<CohorteState>();
    let plan = cli::Plan::report(root, "doctor", &[], config_dir);
    let out = run_locked(&state, root, &plan)?;
    // doctor exits 1 when any check is bad; the document still wins (FR-10).
    match documents::parse_health(&out.stdout, crate::ids::now_ms()) {
        Ok(h) => Ok(h),
        Err(_) if out.exit != 0 => Err(cli::failed(out.exit, &out.stderr)),
        Err(e) => Err(e),
    }
}

pub fn fetch_metrics(
    app: &AppHandle,
    root: &str,
    config_dir: Option<String>,
) -> Result<super::Metrics, AppError> {
    let state = app.state::<CohorteState>();
    let plan = cli::Plan::report(root, "metrics", &["--days=30"], config_dir);
    let out = run_locked(&state, root, &plan)?;
    match documents::parse_metrics(&out.stdout, 30) {
        Ok(m) => Ok(m),
        Err(_) if out.exit != 0 => Err(cli::failed(out.exit, &out.stderr)),
        Err(e) => Err(e),
    }
}

/// Poll one feature now and fold it in (after an action). Emits the changes.
pub fn poll_ticket_now(
    app: &AppHandle,
    root: &str,
    ticket: &str,
    account_id: Option<String>,
    config_dir: Option<String>,
) -> Option<FeatureState> {
    let doc = fetch_status(app, root, ticket, account_id, config_dir).ok()?;
    let state = app.state::<CohorteState>();
    let fs = doc.state.clone();
    let events = {
        let mut inner = state.lock();
        apply_status(inner.docs.entry(root.to_string()).or_default(), root, doc)
    };
    for e in events {
        emit(app, e);
    }
    Some(fs)
}

// ---------- cohorte-run: the runs ----------

/// Folds `run` in and says so when it changed something.
pub fn fold_run(app: &AppHandle, root: &str, run: TicketRun) {
    let state = app.state::<CohorteState>();
    let event = {
        let mut inner = state.lock();
        let docs = inner.docs.entry(root.to_string()).or_default();
        let titles: HashMap<String, String> = docs
            .tickets
            .iter()
            .map(|t| (t.id.clone(), t.title.clone()))
            .collect();
        ticket_run::fold(&mut docs.runs, run, &titles).then(|| Event::RunsChanged {
            root: root.to_string(),
            runs: docs.runs.clone(),
        })
    };
    if let Some(e) = event {
        emit(app, e);
    }
}

/// The stream named these runs: the ones already over are kept as it says, the others are read.
fn seen_runs(app: &AppHandle, root: &str, runs: Vec<TicketRun>) {
    let state = app.state::<CohorteState>();
    for run in runs {
        let whole = state
            .lock()
            .run_reads
            .entry(root.to_string())
            .or_default()
            .seen(&run);
        if whole {
            fold_run(app, root, run);
        }
    }
}

/// `cohorte run [<key>] --status`, then kept. No key: the latest run of the project.
fn fetch_run(
    app: &AppHandle,
    root: &str,
    key: Option<&str>,
    config_dir: &Option<String>,
) -> Result<TicketRun, AppError> {
    let mut args = vec!["run".to_string()];
    args.extend(key.map(str::to_string));
    args.push("--status".into());
    let plan = cli::Plan::flow(root, args, config_dir.clone());
    let out = run_locked(&app.state::<CohorteState>(), root, &plan)?;
    if out.exit != 0 {
        return Err(cli::failed(out.exit, &out.stderr));
    }
    ticket_run::parse_doc(&out.stdout).map(|d| d.run)
}

fn poll_runs(app: &AppHandle, root: &str, config_dir: &Option<String>, kicked: bool, latest: bool) {
    let state = app.state::<CohorteState>();
    let with = |f: &mut dyn FnMut(&mut Runs)| {
        f(state.lock().run_reads.entry(root.to_string()).or_default())
    };
    if latest {
        // "no run yet" is exit 1: nothing to say about it
        if let Ok(run) = fetch_run(app, root, None, config_dir) {
            with(&mut |r| r.read(&run.key, !run.is_done(), Instant::now()));
            fold_run(app, root, run);
        }
    }
    let mut due = Vec::new();
    with(&mut |r| {
        if kicked {
            r.stir();
        }
        due = r.due(Instant::now());
    });
    for key in due {
        match fetch_run(app, root, Some(&key), config_dir) {
            Ok(run) => {
                with(&mut |r| r.read(&key, !run.is_done(), Instant::now()));
                fold_run(app, root, run);
            }
            // Cohorte does not know it any more: the last word about it stands.
            Err(e) if e.code == ErrorCode::CohorteCliFailed => {
                with(&mut |r| r.read(&key, false, Instant::now()))
            }
            Err(_) => with(&mut |r| r.read(&key, true, Instant::now())),
        }
    }
}

// ---------- the thread ----------

/// Every window hidden (minimised to the tray): pollers slow down.
fn window_hidden(app: &AppHandle) -> bool {
    let wins = app.webview_windows();
    !wins.is_empty() && !wins.values().any(|w| w.is_visible().unwrap_or(true))
}

/// Start the poller for `root` (idempotent). Called when a project at `root`
/// is detected; stopped by `reconcile_open` once no open project resolves to it.
pub fn ensure_running(app: &AppHandle, root: &str) {
    let state = app.state::<CohorteState>();
    let mut inner = state.lock();
    if inner.pollers.contains_key(root) {
        return;
    }
    let handle = PollerHandle {
        stop: Arc::new(AtomicBool::new(false)),
        kick: Arc::new((Mutex::new(true), Condvar::new())),
    };
    let (stop, kick) = (handle.stop.clone(), handle.kick.clone());
    inner.pollers.insert(root.to_string(), handle);
    drop(inner);
    let app = app.clone();
    let root = root.to_string();
    std::thread::spawn(move || run(app, root, stop, kick));
}

/// FR-7 "stopped when none is [open]": forget every startDir `is_open`
/// rejects — its detection and its watcher entry — then stop each poller left
/// without a watcher and drop its documents.
pub(crate) fn prune_closed(inner: &mut Inner, is_open: impl Fn(&str) -> bool) {
    inner.detections.retain(|dir, _| is_open(dir));
    for w in inner.watchers.values_mut() {
        w.retain(|dir| is_open(dir));
    }
    inner.watchers.retain(|_, w| !w.is_empty());
    stop_unwatched(inner);
}

/// The directories open in Francois: every registered project root, and the
/// cwd of every session linked to a registered project (the frontend detects
/// both). `None` while the registry or the engine is not managed yet — an
/// absent registry is not an empty one, so nothing is pruned then.
fn open_dirs(app: &AppHandle) -> Option<Vec<String>> {
    app.try_state::<crate::project::ProjectRegistry>()?;
    let engine = app.try_state::<crate::session::Engine>()?;
    let projects = crate::project::project_roots(app);
    let ids: HashSet<&str> = projects.iter().map(|(id, _)| id.as_str()).collect();
    let cwds: Vec<String> = engine
        .project_cwds()
        .into_iter()
        .filter(|(pid, _)| pid.as_deref().is_some_and(|p| ids.contains(p)))
        .map(|(_, cwd)| cwd)
        .collect();
    Some(
        projects
            .into_iter()
            .map(|(_, root)| root)
            .chain(cwds)
            .collect(),
    )
}

/// Reconcile the watchers against what is open now (FR-7). Registry and
/// engine locks are taken and released before the cohorte lock.
pub fn reconcile_open(app: &AppHandle) {
    let open = open_dirs(app);
    let state = app.state::<CohorteState>();
    let mut inner = state.lock();
    match open {
        Some(open) => prune_closed(&mut inner, |dir| {
            open.iter()
                .any(|o| o == dir || crate::project::same_root(o, dir))
        }),
        // Nothing known to prune against: still stop what has no watcher.
        None => stop_unwatched(&mut inner),
    }
}

/// Stop every poller whose root has no watcher left (FR-7).
fn stop_unwatched(inner: &mut Inner) {
    let dead: Vec<String> = inner
        .pollers
        .keys()
        .filter(|r| inner.watchers.get(*r).is_none_or(|w| w.is_empty()))
        .cloned()
        .collect();
    for r in dead {
        if let Some(h) = inner.pollers.remove(&r) {
            h.stop();
        }
        inner.docs.remove(&r);
        inner.run_reads.remove(&r);
    }
}

pub fn wake(app: &AppHandle, root: Option<&str>) {
    let state = app.state::<CohorteState>();
    let inner = state.lock();
    for (r, h) in &inner.pollers {
        if root.is_none_or(|x| x == r) {
            h.wake();
        }
    }
}

/// cohorte-watch-stream FR-W1…W5, once per cycle: collect how the stream
/// ended, restart it when due (or when the account changed), and report
/// whether it is live. Every change line kicks this poller.
#[allow(clippy::too_many_arguments)]
fn tend_stream(
    app: &AppHandle,
    root: &str,
    probe_key: &str,
    config_dir: &Option<String>,
    kick: &Arc<(Mutex<bool>, Condvar)>,
    sup: &mut watch::Supervisor,
    stream: &mut watch::Guard,
    stream_cfg: &mut Option<Option<String>>,
    now: Instant,
) -> bool {
    if let Some(s) = stream.0.clone() {
        if stream_cfg.as_ref() != Some(config_dir) {
            s.stop();
            stream.0 = None;
            sup.stopped();
        } else if let Some(end) = s.ended() {
            stream.0 = None;
            sup.ended(end, now);
            if end == watch::End::Unsupported {
                app.state::<CohorteState>()
                    .lock()
                    .watch_unsupported
                    .insert(probe_key.to_string());
            }
        } else if s.live() {
            sup.healthy();
        }
    }
    if stream.0.is_none() && sup.step(now) == watch::Step::Start {
        let kick = kick.clone();
        let (seen_app, seen_root) = (app.clone(), root.to_string());
        let started = cli::program().ok().and_then(|program| {
            watch::start(
                &program,
                &watch::plan(root, config_dir.clone()),
                move |change| {
                    seen_runs(&seen_app, &seen_root, change.runs);
                    let (m, cv) = &*kick;
                    *m.lock().unwrap_or_else(|p| p.into_inner()) = true;
                    cv.notify_all();
                },
            )
        });
        sup.started(started.is_some());
        stream.0 = started;
        *stream_cfg = Some(config_dir.clone());
    }
    stream.0.as_ref().is_some_and(|s| s.live())
}

fn run(app: AppHandle, root: String, stop: Arc<AtomicBool>, kick: Arc<(Mutex<bool>, Condvar)>) {
    let mut next_list = Instant::now();
    let mut next_health = Instant::now() + HEALTH_EVERY;
    let mut statuses = StatusSchedule::default();
    let mut list_failures: u32 = 0;
    let mut next_reconcile = Instant::now();
    let mut next_latest_run = Instant::now();
    // cohorte-watch-stream: the optional event stream and its supervisor.
    let probe_key = detect::probe_key(&root);
    let mut watch_sup = watch::Supervisor::new(
        app.state::<CohorteState>()
            .lock()
            .watch_unsupported
            .contains(&probe_key),
    );
    let mut stream = watch::Guard::default();
    let mut stream_cfg: Option<Option<String>> = None;

    while !stop.load(Ordering::SeqCst) {
        let kicked = std::mem::take(&mut *kick.0.lock().unwrap_or_else(|p| p.into_inner()));
        let now = Instant::now();
        // A project closed since the last check stops its poller (FR-7) —
        // possibly this one, before it spawns anything more.
        if kicked || now >= next_reconcile {
            reconcile_open(&app);
            next_reconcile = now + RECONCILE_EVERY;
        }
        if stop.load(Ordering::SeqCst) {
            return;
        }
        let hidden = if window_hidden(&app) {
            HIDDEN_FACTOR
        } else {
            1
        };
        let (account_id, config_dir) = account_for(&app, &root, None);
        let live = tend_stream(
            &app,
            &root,
            &probe_key,
            &config_dir,
            &kick,
            &mut watch_sup,
            &mut stream,
            &mut stream_cfg,
            now,
        );
        let (status_every, list_every) =
            watch::cadence(live, STATUS_EVERY * hidden, LIST_EVERY * hidden);
        let mut list_error: Option<(AppError, Duration)> = None;

        if kicked || now >= next_list {
            match fetch_list(&app, &root, config_dir.clone()) {
                Ok(list) => {
                    let events = {
                        let state = app.state::<CohorteState>();
                        let mut inner = state.lock();
                        apply_list(
                            inner.docs.entry(root.clone()).or_default(),
                            &root,
                            list,
                            account_id.as_deref(),
                            crate::ids::now_ms(),
                        )
                    };
                    events.into_iter().for_each(|e| emit(&app, e));
                    list_failures = 0;
                    next_list = Instant::now() + list_every;
                }
                Err(e) => {
                    list_failures = list_failures.saturating_add(1);
                    let retry = backoff(STATUS_EVERY * hidden, list_failures);
                    next_list = Instant::now() + retry;
                    list_error = Some((e, retry));
                }
            }
        }

        let status_error = if list_error.is_none() {
            let due: Vec<String> = {
                let state = app.state::<CohorteState>();
                let inner = state.lock();
                inner
                    .docs
                    .get(&root)
                    .map(|d| {
                        d.features
                            .values()
                            .filter(|f| needs_status(f))
                            .map(|f| f.feature.id.clone())
                            .collect()
                    })
                    .unwrap_or_default()
            };
            poll_statuses(
                &due,
                &mut statuses,
                status_every,
                kicked,
                || stop.load(Ordering::SeqCst),
                |id| fetch_status(&app, &root, id, account_id.clone(), config_dir.clone()),
                |doc| {
                    let events = {
                        let state = app.state::<CohorteState>();
                        let mut inner = state.lock();
                        apply_status(inner.docs.entry(root.clone()).or_default(), &root, doc)
                    };
                    events.into_iter().for_each(|e| emit(&app, e));
                },
            )
        } else {
            None
        };
        if stop.load(Ordering::SeqCst) {
            return;
        }

        // cohorte-run: where the runs stand. With no stream to name them, the latest one is asked for.
        if list_error.is_none() {
            let latest = !live && Instant::now() >= next_latest_run;
            if latest {
                next_latest_run = Instant::now() + LIST_EVERY * hidden;
            }
            poll_runs(&app, &root, &config_dir, kicked, latest);
        }
        if stop.load(Ordering::SeqCst) {
            return;
        }

        if list_error.is_none() && Instant::now() >= next_health {
            if let Ok(h) = fetch_health(&app, &root, config_dir.clone()) {
                let ev = {
                    let state = app.state::<CohorteState>();
                    let mut inner = state.lock();
                    apply_health(inner.docs.entry(root.clone()).or_default(), &root, h)
                };
                if let Some(ev) = ev {
                    emit(&app, ev);
                }
            }
            next_health = Instant::now() + HEALTH_EVERY * hidden;
        }

        // At most one poll.error per cycle; each failing document is already
        // rescheduled at its own backed-off pace.
        if let Some((e, retry)) = list_error.or(status_error) {
            emit(
                &app,
                Event::PollError {
                    root: root.clone(),
                    error: PollError {
                        code: e.code.as_str().to_string(),
                        message: e.message,
                    },
                    retry_in_ms: retry.as_millis() as u64,
                },
            );
        }
        let wait = Duration::from_millis(500);
        // Sleep until the wait elapses or someone kicks us.
        let (m, cv) = &*kick;
        let guard = m.lock().unwrap_or_else(|p| p.into_inner());
        let _ = cv.wait_timeout_while(guard, wait, |k| !*k && !stop.load(Ordering::SeqCst));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::documents::{parse_status, parse_ticket_list};

    const LIST: &str = include_str!("fixtures/v1.0.1/ticket-list.json");
    const FRAMING: &str = include_str!("fixtures/v1.0.1/status-framing.json");
    const QUESTION: &str = include_str!("fixtures/v1.0.1/status-question.synthetic.json");

    /// The question's feature, its question answered: a plain CP2.
    fn cp2() -> documents::StatusDoc {
        let mut doc: serde_json::Value = serde_json::from_str(QUESTION).unwrap();
        doc["waiting"] = serde_json::json!([]);
        doc["rest"] = serde_json::json!({"code": 2, "waiting": "cp2", "reason": "r"});
        parse_status(&doc.to_string(), None, 2).unwrap()
    }

    /// The status document of the list's own ticket, with the drive a list never carries.
    fn framing() -> documents::StatusDoc {
        let list: serde_json::Value = serde_json::from_str(LIST).unwrap();
        let mut doc: serde_json::Value = serde_json::from_str(FRAMING).unwrap();
        doc["ticket"] = list["tickets"][0].clone();
        doc["feature"] = doc["ticket"]["feature"].clone();
        parse_status(&doc.to_string(), None, 2).unwrap()
    }

    fn list() -> documents::TicketList {
        parse_ticket_list(LIST).unwrap()
    }

    #[test]
    fn the_first_list_is_one_snapshot_and_an_identical_second_one_is_silent() {
        let mut docs = RootDocs::default();
        let ev = apply_list(&mut docs, "/r", list(), Some("a"), 1);
        assert_eq!(ev.len(), 1);
        assert!(matches!(&ev[0], Event::Snapshot { tickets, features, .. }
            if tickets.len() == 2 && features.len() == 1));
        assert!(apply_list(&mut docs, "/r", list(), Some("a"), 2).is_empty());
    }

    #[test]
    fn another_provider_is_a_new_snapshot() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        let mut next = list();
        next.provider = Some("jira".into());
        let ev = apply_list(&mut docs, "/r", next, None, 2);
        assert!(matches!(&ev[..], [Event::Snapshot { provider: Some(p), .. }] if p == "jira"));
    }

    #[test]
    fn a_changed_removed_and_new_ticket_each_produce_their_own_event() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        let mut next = list();
        next.tickets[0].title = "Renamed".into();
        let removed = next.tickets.pop().unwrap();
        let mut added = next.tickets[0].clone();
        added.id = "brand-new".into();
        next.tickets.push(added);
        let ev = apply_list(&mut docs, "/r", next, None, 2);
        let kinds: Vec<&str> = ev
            .iter()
            .map(|e| match e {
                Event::TicketChanged { .. } => "changed",
                Event::TicketRemoved { ticket_id, .. } => {
                    assert_eq!(ticket_id, &removed.id);
                    "removed"
                }
                Event::FeatureChanged { .. } => "feature",
                _ => "other",
            })
            .collect();
        assert_eq!(kinds.iter().filter(|k| **k == "changed").count(), 2);
        assert_eq!(kinds.iter().filter(|k| **k == "removed").count(), 1);
    }

    #[test]
    fn a_waiting_transition_carries_the_previous_code() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        // status says CP2: framing/none -> checkpoint
        let ev = apply_status(&mut docs, "/r", cp2());
        let Some(Event::FeatureChanged {
            state,
            previous_waiting,
            ..
        }) = ev
            .iter()
            .find(|e| matches!(e, Event::FeatureChanged { .. }))
        else {
            panic!("expected a feature.changed, got {ev:?}");
        };
        assert_eq!(state.waiting.code, WaitingCode::Checkpoint);
        assert_eq!(*previous_waiting, Some(WaitingCode::None));
        // same document again: nothing
        let again = apply_status(&mut docs, "/r", cp2());
        assert!(again.is_empty(), "{again:?}");
        // a parked question on top of the checkpoint is a new change
        let q = apply_status(&mut docs, "/r", parse_status(QUESTION, None, 4).unwrap());
        assert!(q.iter().any(|e| matches!(e,
            Event::FeatureChanged { previous_waiting: Some(WaitingCode::Checkpoint), state, .. }
            if state.waiting.code == WaitingCode::Question)));
    }

    #[test]
    fn a_poorer_list_document_does_not_downgrade_a_richer_status_one() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        apply_status(&mut docs, "/r", framing());
        assert!(docs.features["add-login"].drive.is_some());
        let ev = apply_list(&mut docs, "/r", list(), None, 3);
        assert!(ev.is_empty(), "{ev:?}");
        assert!(
            docs.features["add-login"].drive.is_some(),
            "the drive tail survived"
        );
    }

    #[test]
    fn needs_status_follows_the_spec() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        let mut s = docs.features["add-login"].clone();
        assert!(needs_status(&s));
        s.feature.phase = "done".into();
        assert!(!needs_status(&s));
        s.waiting.code = WaitingCode::Elsewhere;
        assert!(needs_status(&s), "exit-4 features keep being polled");
    }

    #[test]
    fn health_changes_ignore_the_poll_stamp() {
        let doc = include_str!("fixtures/v1.0.1/doctor.json");
        let h1 = documents::parse_health(doc, 1).unwrap();
        let h2 = documents::parse_health(doc, 2).unwrap();
        let mut docs = RootDocs::default();
        assert!(apply_health(&mut docs, "/r", h1).is_some());
        assert!(apply_health(&mut docs, "/r", h2).is_none());
    }

    #[test]
    fn a_new_account_stamp_alone_is_not_a_change() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), Some("project-default"), 1);
        let mut s = docs.features["add-login"].clone();
        s.account_id = Some("session-account".into());
        s.polled_at = 9;
        assert!(apply_feature(&mut docs, "/r", s).is_empty());
    }

    fn handle() -> (PollerHandle, Arc<AtomicBool>) {
        let h = PollerHandle {
            stop: Arc::new(AtomicBool::new(false)),
            kick: Arc::new((Mutex::new(false), Condvar::new())),
        };
        let stop = h.stop.clone();
        (h, stop)
    }

    fn detected(root: &str) -> super::super::Detection {
        super::super::Detection {
            state: super::super::DetectState::Detected,
            root: Some(root.into()),
            via_worktree: None,
            cli: None,
            supported_range: super::super::SUPPORTED_RANGE,
        }
    }

    #[test]
    fn closing_the_last_open_dir_of_a_root_stops_its_poller_and_drops_its_docs() {
        let mut inner = Inner::default();
        let (h, stop) = handle();
        inner.pollers.insert("/r".into(), h);
        inner.docs.insert("/r".into(), RootDocs::default());
        for dir in ["/r", "/r/wt-session"] {
            inner.detections.insert(dir.into(), detected("/r"));
            inner
                .watchers
                .entry("/r".into())
                .or_default()
                .insert(dir.into());
        }

        // the session's cwd closes; the project root stays open
        prune_closed(&mut inner, |d| d == "/r");
        assert!(!stop.load(Ordering::SeqCst), "one watcher left");
        assert!(inner.pollers.contains_key("/r") && inner.docs.contains_key("/r"));
        assert!(!inner.detections.contains_key("/r/wt-session"));

        // the project closes too
        prune_closed(&mut inner, |_| false);
        assert!(stop.load(Ordering::SeqCst), "the poller handle is stopped");
        assert!(inner.pollers.is_empty());
        assert!(inner.docs.is_empty(), "its documents are dropped");
        assert!(inner.detections.is_empty() && inner.watchers.is_empty());
    }

    #[test]
    fn one_failing_status_does_not_stop_the_next_feature_being_applied() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        let ids = vec!["broken".to_string(), "add-login".to_string()];
        let mut sched = StatusSchedule::default();
        let base = Duration::from_secs(3);
        let mut applied = Vec::new();
        let err = poll_statuses(
            &ids,
            &mut sched,
            base,
            false,
            || false,
            |id| match id {
                "broken" => Err(AppError::new(crate::ipc::ErrorCode::CohorteCliFailed, "x")),
                _ => Ok(cp2()),
            },
            |doc| applied.extend(apply_status(&mut docs, "/r", doc)),
        );
        let (_, retry) = err.expect("the failure is reported once");
        assert_eq!(retry, Duration::from_secs(6), "backed off ×2");
        assert!(
            applied
                .iter()
                .any(|e| matches!(e, Event::FeatureChanged { .. })),
            "the second feature's status was applied"
        );
        assert_eq!(
            docs.features["add-login"].waiting.code,
            WaitingCode::Checkpoint
        );
        // only the failing id is held back; the healthy one is on the base pace
        let now = Instant::now();
        assert!(!sched.is_due("broken", now + base, false));
        assert!(sched.is_due("add-login", now + base + Duration::from_millis(50), false));
        // an id that leaves the active set is forgotten
        poll_statuses(
            &[],
            &mut sched,
            base,
            false,
            || false,
            |_| unreachable!(),
            |_| {},
        );
        assert!(sched.next.is_empty() && sched.failures.is_empty());
    }

    #[test]
    fn backoff_doubles_per_failure_and_caps_at_a_minute() {
        let base = Duration::from_secs(3);
        assert_eq!(backoff(base, 0), Duration::from_secs(3));
        assert_eq!(backoff(base, 1), Duration::from_secs(6));
        assert_eq!(backoff(base, 3), Duration::from_secs(24));
        assert_eq!(backoff(base, 9), Duration::from_secs(60));
        assert_eq!(
            backoff(Duration::from_secs(120), 0),
            Duration::from_secs(120)
        );
    }
}
