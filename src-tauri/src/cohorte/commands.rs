//! cohorte-native-v4: the `francois:cohorte:<verb>` Tauri command surface
//! (contract/cohorte-native-v4.ts). Commands never reject for a domain failure —
//! every one resolves an `IpcResult` (§Conventions).

use super::actions::{self, Action, Decision};
use super::documents;
use super::ticket_run::{self, TicketRun};
use super::{cli, confirm, detect, emit, poller, run_log, run_poll};
use super::{
    CohorteState, ControlReply, DetectState, Detection, Event, FeatureState, Health, Metrics,
    Ticket,
};
use crate::ipc::{ok, AppError, ErrorCode, IpcResult};
use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

/// `--detach` can wait up to 20 s inside Cohorte for the feature's lease
/// (`detach()` in bin/flow.js), which is longer than the 10 s every other flow
/// spawn gets, so those verbs get room to answer.
const DETACH_TIMEOUT: Duration = Duration::from_secs(30);
/// cohorte-drive-control: `autopilot --cancel` waits up to 15 s inside Cohorte
/// for the stage in flight to stop before it answers; leave it room.
const CONTROL_TIMEOUT: Duration = Duration::from_secs(30);

/// Cohorte bounds one session with the team's tracker at 5 minutes; stopping it first would leave a
/// ticket with no key.
const TRACKER_TIMEOUT: Duration = Duration::from_secs(330);

// ---------- helpers ----------

/// The root must be one this app has detected as a usable Cohorte project.
fn require_detected(state: &CohorteState, root: &str) -> Result<(), AppError> {
    let inner = state.lock();
    let known = inner
        .detections
        .values()
        .any(|d| d.state == DetectState::Detected && d.root.as_deref() == Some(root));
    if known {
        Ok(())
    } else {
        Err(AppError::new(
            ErrorCode::CohorteNotDetected,
            "This is not a detected Cohorte project.",
        ))
    }
}

/// (Re)resolve one `startDir` and bring watchers + pollers in line (FR-4/7).
fn resolve(app: &AppHandle, state: &CohorteState, start_dir: &str) -> Detection {
    let d = detect::detect(start_dir, |root| cached_probe(state, root));
    {
        let mut inner = state.lock();
        for w in inner.watchers.values_mut() {
            w.remove(start_dir);
        }
        inner.detections.insert(start_dir.to_string(), d.clone());
        if d.state == DetectState::Detected {
            if let Some(root) = &d.root {
                inner
                    .watchers
                    .entry(root.clone())
                    .or_default()
                    .insert(start_dir.to_string());
            }
        }
        inner.watchers.retain(|_, w| !w.is_empty());
    }
    if d.state == DetectState::Detected {
        if let Some(root) = &d.root {
            poller::ensure_running(app, root);
        }
    }
    // A startDir that is no longer open (its project closed) must not bring
    // its poller back to life (FR-7).
    poller::reconcile_open(app);
    d
}

/// FR-5: the CLI probe for `root`'s target, spawned at most once per process.
/// The lock is never held across the spawn (up to 5 s). A probe that could not
/// read a version is not kept — a cold WSL distro can miss the 5 s budget, and
/// that must not pin `cli-incompatible` until the next refresh.
fn cached_probe(state: &CohorteState, root: &str) -> detect::CliProbe {
    let key = detect::probe_key(root);
    if let Some(p) = state.lock().cli_probes.get(&key).cloned() {
        return p;
    }
    let p = detect::probe_cli_for(root);
    let unknown = matches!(&p, detect::CliProbe::Found { version, .. } if version == "unknown");
    if !unknown {
        state.lock().cli_probes.insert(key, p.clone());
    }
    p
}

fn account(
    app: &AppHandle,
    root: &str,
    session_id: &Option<String>,
) -> (Option<String>, Option<String>) {
    poller::account_for(app, root, session_id.as_deref())
}

// ---------- detect / refresh / tickets ----------

/// francois:cohorte:detect
#[tauri::command(async)]
pub fn cohorte_detect(
    app: AppHandle,
    state: State<'_, CohorteState>,
    start_dir: String,
) -> IpcResult<Detection> {
    if start_dir.trim().is_empty() || !Path::new(&start_dir).is_dir() {
        return AppError::new(
            ErrorCode::InvalidInput,
            "startDir must be an existing directory.",
        )
        .into();
    }
    let cached = state.lock().detections.get(&start_dir).cloned();
    let d = match cached {
        Some(d) => d,
        None => resolve(&app, &state, &start_dir),
    };
    emit(
        &app,
        Event::Detection {
            start_dir,
            detection: d.clone(),
        },
    );
    ok(d)
}

/// francois:cohorte:refresh — re-probe the CLI, re-detect, poll now.
#[tauri::command(async)]
pub fn cohorte_refresh(
    app: AppHandle,
    state: State<'_, CohorteState>,
    root: Option<String>,
) -> IpcResult<()> {
    // Closed projects are forgotten first, so the re-resolve below cannot
    // revive their pollers (FR-7).
    poller::reconcile_open(&app);
    let dirs: Vec<(String, Option<String>)> = state
        .lock()
        .detections
        .iter()
        .map(|(k, d)| (k.clone(), d.root.clone()))
        .collect();
    {
        let mut inner = state.lock();
        inner.cli_probes.clear();
        inner.watch_unsupported.clear();
    }
    for (dir, r) in dirs {
        if root.as_ref().is_none_or(|want| r.as_ref() == Some(want)) {
            let d = resolve(&app, &state, &dir);
            emit(
                &app,
                Event::Detection {
                    start_dir: dir,
                    detection: d,
                },
            );
        }
    }
    poller::wake(&app, root.as_deref());
    ok(())
}

#[derive(Serialize)]
pub struct TicketsData {
    pub tickets: Vec<Ticket>,
    pub features: HashMap<String, FeatureState>,
    pub runs: Vec<TicketRun>,
    pub provider: Option<String>,
}

/// francois:cohorte:tickets — the last kept documents; never spawns.
#[tauri::command(async)]
pub fn cohorte_tickets(state: State<'_, CohorteState>, root: String) -> IpcResult<TicketsData> {
    if let Err(e) = require_detected(&state, &root) {
        return e.into();
    }
    let inner = state.lock();
    let data = inner
        .docs
        .get(&root)
        .map(|d| TicketsData {
            tickets: d.tickets.clone(),
            features: d.features.clone(),
            runs: d.runs.clone(),
            provider: d.provider.clone(),
        })
        .unwrap_or(TicketsData {
            tickets: Vec::new(),
            features: HashMap::new(),
            runs: Vec::new(),
            provider: None,
        });
    ok(data)
}

// ---------- health / metrics ----------

/// francois:cohorte:health — spawns `doctor`.
#[tauri::command(async)]
pub fn cohorte_health(
    app: AppHandle,
    state: State<'_, CohorteState>,
    root: String,
    session_id: Option<String>,
) -> IpcResult<Health> {
    if let Err(e) = require_detected(&state, &root) {
        return e.into();
    }
    let (_, dir) = account(&app, &root, &session_id);
    let result = poller::fetch_health(&app, &root, dir);
    if let Ok(h) = &result {
        let ev = poller::apply_health(
            state.lock().docs.entry(root.clone()).or_default(),
            &root,
            h.clone(),
        );
        if let Some(ev) = ev {
            emit(&app, ev);
        }
    }
    result.into()
}

/// francois:cohorte:metrics — spawns `metrics --days=30`.
#[tauri::command(async)]
pub fn cohorte_metrics(
    app: AppHandle,
    state: State<'_, CohorteState>,
    root: String,
    session_id: Option<String>,
) -> IpcResult<Metrics> {
    if let Err(e) = require_detected(&state, &root) {
        return e.into();
    }
    let (_, dir) = account(&app, &root, &session_id);
    poller::fetch_metrics(&app, &root, dir).into()
}

// ---------- run (agent output) ----------

/// francois:cohorte:run — one agent run's record (its words, its questions, the
/// replies), read from the account's `cohorte-ui/runs/`. `None` when there is
/// none to read (not written yet, or a WSL project whose record lives inside
/// the distro and no account dir points there).
#[tauri::command(async)]
pub fn cohorte_run(
    app: AppHandle,
    state: State<'_, CohorteState>,
    root: String,
    project_id: String,
    run_id: String,
    session_id: Option<String>,
) -> IpcResult<Option<run_log::Run>> {
    if let Err(e) = require_detected(&state, &root) {
        return e.into();
    }
    let (_, dir) = account(&app, &root, &session_id);
    let Some(base) = super::drive_log::state_base(&root, dir.as_deref()) else {
        return ok(None);
    };
    run_log::read_run(&base, &project_id, &run_id).into()
}

// ---------- act ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActData {
    pub exit_code: i32,
    pub feature: Option<FeatureState>,
    pub ticket: Option<Ticket>,
    /// cohorte-drive-control: the reply of a `control` action.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<ControlReply>,
    /// cohorte-run: the run after a `run-control`, and the tickets it reached.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<TicketRun>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied: Option<Vec<ticket_run::Applied>>,
}

impl ActData {
    fn bare(exit_code: i32) -> ActData {
        ActData {
            exit_code,
            feature: None,
            ticket: None,
            control: None,
            run: None,
            applied: None,
        }
    }
}

/// The ticket an action is about, for the immediate re-poll.
fn ticket_of(action: &Action) -> Option<&str> {
    match action {
        Action::Take { ticket }
        | Action::Lead { ticket, .. }
        | Action::Checkpoint { ticket, .. }
        | Action::Autopilot { ticket }
        | Action::Control { ticket, .. } => Some(ticket),
        Action::TicketCreate { .. } | Action::Run { .. } | Action::RunControl { .. } => None,
    }
}

/// cohorte-run FR-5: where cohorte mirrors tickets to Jira, creating one runs a Claude session that
/// creates the issue. Not when the ticket is already an issue there (`key`).
fn sends_to_tracker(action: &Action, provider: Option<&str>) -> bool {
    let new = matches!(action, Action::TicketCreate { key: None, .. });
    new && provider == Some("jira")
}

/// How long the spawn for `action` (with its final `argv`) may run.
pub(super) fn timeout_for(action: &Action, argv: &[String]) -> Duration {
    if matches!(action, Action::Control { .. } | Action::RunControl { .. }) {
        CONTROL_TIMEOUT
    } else if argv.iter().any(|a| a == "--detach") {
        DETACH_TIMEOUT
    } else {
        cli::FLOW_TIMEOUT
    }
}

/// A control document's `feature` names the drive's own process as its
/// `driver` but carries no `drive`, so on its own it reads as "driven
/// elsewhere". The status re-poll that follows has the drive: try it first and
/// fold the control's feature only when that poll fails, instead of flashing
/// an elsewhere card between the two.
fn poll_before_folding(action: &Action) -> bool {
    matches!(action, Action::Control { .. })
}

/// FR-10 / FR-13 for an action's exit code. 0/2/3 mean the verb ran and the
/// flow now rests (done / checkpoint / parked question); 4 and 5 are refusals;
/// 1 with a *failed feature* document is the document winning; anything else is
/// `COHORTE_CLI_FAILED {exitCode, stderr}`.
pub(super) fn classify_exit(
    exit: i32,
    stderr: &str,
    argv: &[String],
    doc: &Result<documents::ActDoc, AppError>,
) -> Result<(), AppError> {
    let feature = doc.as_ref().ok().and_then(|d| d.feature.as_ref());
    match exit {
        0 | 2 | 3 => Ok(()),
        4 => {
            let driver = feature.and_then(|f| f.waiting.driver.clone());
            let (by, pid) = driver.map(|d| (d.by, d.pid)).unwrap_or(("terminal", 0));
            Err(AppError::with_detail(
                ErrorCode::CohorteDrivenElsewhere,
                format!("Another process is driving this feature (pid {pid})."),
                json!({ "by": by, "pid": pid }),
            ))
        }
        5 => {
            eprintln!(
                "francois: cohorte refused a relayed verb as person-only (contract bug): {argv:?}"
            );
            Err(AppError::new(
                ErrorCode::CohortePersonOnly,
                "This decision has to be confirmed by typing yes.",
            ))
        }
        1 if feature.is_some_and(|f| f.waiting.code == super::WaitingCode::Error) => Ok(()),
        code => Err(cli::failed_with(
            code,
            stderr,
            doc.as_ref().ok().and_then(|d| d.error.as_deref()),
        )),
    }
}

/// The action's document once its exit is classified. `None` when the verb ran
/// (0/2/3) but printed nothing usable: the verb already happened, so this is
/// not an error — a retry would run it twice (a second `ticket create`) — and
/// the next poll brings the view up to date.
fn act_doc(
    exit: i32,
    stderr: &str,
    argv: &[String],
    doc: Result<documents::ActDoc, AppError>,
) -> Result<Option<documents::ActDoc>, AppError> {
    classify_exit(exit, stderr, argv, &doc)?;
    match doc {
        Ok(d) => Ok(Some(d)),
        Err(_) if matches!(exit, 0 | 2 | 3) => Ok(None),
        Err(e) => Err(e),
    }
}

/// francois:cohorte:act — exactly one relayed verb (FR-11), then an immediate
/// poll of that ticket.
#[tauri::command(async)]
pub fn cohorte_act(
    app: AppHandle,
    state: State<'_, CohorteState>,
    root: String,
    session_id: Option<String>,
    action: Action,
) -> IpcResult<ActData> {
    act(&app, &state, root, session_id, action).into()
}

fn act(
    app: &AppHandle,
    state: &CohorteState,
    root: String,
    session_id: Option<String>,
    action: Action,
) -> Result<ActData, AppError> {
    require_detected(state, &root)?;
    let args = actions::argv(&action)?;
    let (account_id, config_dir) = account(app, &root, &session_id);
    let mut plan = cli::Plan::flow(&root, args, config_dir.clone());
    plan.timeout = timeout_for(&action, &plan.argv);
    // §9: every relayed verb is one argv-only call, visible in the debug log.
    eprintln!("francois: cohorte act {:?}", plan.argv);
    match &action {
        Action::Run { tickets, .. } => return start_run(app, &root, tickets, &plan),
        Action::RunControl { .. } => return control_run(app, state, &root, &plan),
        Action::Take { ticket } => {
            let runs = state.lock().docs.get(&root).map(|d| d.runs.clone());
            check_not_in_a_run(&runs.unwrap_or_default(), ticket)?;
        }
        _ => {}
    }
    let provider = state
        .lock()
        .docs
        .get(&root)
        .and_then(|d| d.provider.clone());
    let out = if sends_to_tracker(&action, provider.as_deref()) {
        // Minutes, not seconds: not under the lock every poll of this root waits for.
        plan.timeout = TRACKER_TIMEOUT;
        cli::run(&plan)?
    } else {
        let lock = state.spawn_lock(&root);
        let _g = lock.lock().unwrap_or_else(|p| p.into_inner());
        cli::run(&plan)?
    };
    let now = crate::ids::now_ms();
    let doc = documents::parse_action(&out.stdout, account_id.clone(), now).map(|mut d| {
        if let Some(f) = d.feature.as_mut() {
            super::spec_path::fill_state(&root, f);
        }
        d
    });

    let Some(doc) = act_doc(out.exit, &out.stderr, &plan.argv, doc)? else {
        poller::wake(app, Some(&root));
        return Ok(ActData::bare(out.exit));
    };
    let ticket_id = ticket_of(&action)
        .map(str::to_owned)
        .or_else(|| doc.ticket.as_ref().map(|t| t.id.clone()));
    let fold = |feature: Option<FeatureState>| {
        let mut events = Vec::new();
        {
            let mut inner = state.lock();
            let docs = inner.docs.entry(root.clone()).or_default();
            if let Some(t) = doc.ticket.clone() {
                events.extend(poller::upsert_ticket(docs, &root, t));
            }
            if let Some(f) = feature {
                events.extend(poller::apply_feature(docs, &root, f));
            }
        }
        events.into_iter().for_each(|e| emit(app, e));
    };
    let late = poll_before_folding(&action);
    if !late {
        fold(doc.feature.clone());
    }

    // "then triggers an immediate poll of that ticket" — the document of the
    // action is only what the verb printed; status carries the drive and the
    // parked questions.
    let polled = match (ticket_id.as_deref(), doc.feature.is_some()) {
        (Some(id), true) => poller::poll_ticket_now(app, &root, id, account_id, config_dir),
        _ => None,
    };
    if late {
        fold(if polled.is_some() {
            None
        } else {
            doc.feature.clone()
        });
    }
    poller::wake(app, Some(&root));
    Ok(ActData {
        exit_code: out.exit,
        feature: polled.or(doc.feature),
        ticket: doc.ticket,
        control: doc.control,
        ..ActData::bare(out.exit)
    })
}

/// cohorte-run FR-8: a ticket of a run in progress is started by that run, in its turn.
fn check_not_in_a_run(runs: &[TicketRun], ticket: &str) -> Result<(), AppError> {
    let Some(run) = runs.iter().find(|r| r.will_start(ticket)) else {
        return Ok(());
    };
    let name = run.epic.as_ref().map_or(&run.key, |e| &e.title);
    Err(AppError::new(
        ErrorCode::InvalidInput,
        format!("The run \"{name}\" is in progress and starts this ticket in its turn."),
    ))
}

/// cohorte-run FR-6: `cohorte run`, left running, by Cohorte itself when it can. Not under the root's spawn lock: it lives for as
/// long as the epic moves, and only reads and starts drives.
fn start_run(
    app: &AppHandle,
    root: &str,
    tickets: &[String],
    plan: &cli::Plan,
) -> Result<ActData, AppError> {
    let program = match plan.wsl {
        Some(_) => cli::wsl_program(),
        None => cli::program()?,
    };
    let (ended_app, ended_root) = (app.clone(), root.to_string());
    let touch = move |app: &AppHandle, root: &str, key: &str| {
        let state = app.state::<CohorteState>();
        let mut inner = state.lock();
        inner.run_reads.entry(root.into()).or_default().touch(key);
    };
    let version = {
        let state = app.state::<CohorteState>();
        let inner = state.lock();
        super::detected_view(&inner, root).and_then(|v| v.version)
    };
    if ticket_run::detaches(version.as_deref()) {
        if let Some(doc) = ticket_run::launch_detached(&program, plan)? {
            touch(app, root, &doc.run.key);
            run_poll::fold_run(app, root, doc.run);
        }
        poller::wake(app, Some(root));
        return Ok(ActData::bare(0));
    }
    ticket_run::launch(&program, plan, move || {
        poller::wake(&ended_app, Some(&ended_root));
    })?;
    // An epic's id is its run's key. A list's key is Cohorte's to make: the stream names it.
    if let [only] = tickets {
        touch(app, root, only);
    }
    poller::wake(app, Some(root));
    Ok(ActData::bare(0))
}

/// cohorte-run FR-7.
fn control_run(
    app: &AppHandle,
    state: &CohorteState,
    root: &str,
    plan: &cli::Plan,
) -> Result<ActData, AppError> {
    let out = {
        let lock = state.spawn_lock(root);
        let _g = lock.lock().unwrap_or_else(|p| p.into_inner());
        cli::run(plan)?
    };
    if out.exit != 0 {
        return Err(ticket_run::refusal(out.exit, &out.stdout, &out.stderr));
    }
    let doc = ticket_run::parse_doc(&out.stdout)?;
    run_poll::fold_run(app, root, doc.run.clone());
    poller::wake(app, Some(root));
    Ok(ActData {
        run: Some(doc.run),
        applied: Some(doc.applied),
        ..ActData::bare(out.exit)
    })
}

// ---------- confirm ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmStartData {
    pub confirm_id: String,
    pub command: String,
}

/// francois:cohorte:confirmStart — run a person-only command in a core-owned
/// PTY. Nothing is written to it (FR-16).
#[tauri::command(async)]
pub fn cohorte_confirm_start(
    app: AppHandle,
    state: State<'_, CohorteState>,
    root: String,
    session_id: Option<String>,
    decision: Decision,
) -> IpcResult<ConfirmStartData> {
    confirm_start(&app, &state, root, session_id, decision).into()
}

fn confirm_start(
    app: &AppHandle,
    state: &CohorteState,
    root: String,
    session_id: Option<String>,
    decision: Decision,
) -> Result<ConfirmStartData, AppError> {
    require_detected(state, &root)?;
    let (_, config_dir) = account(app, &root, &session_id);
    let (spec, shown) = confirm_spec(
        root,
        &decision,
        config_dir,
        std::env::var("WSLENV").ok().as_deref(),
        cli::program,
    )?;
    let handle = app.clone();
    let sink: confirm::Sink = Arc::new(move |e| emit(&handle, e));
    let pty = confirm::start(&state.confirm, spec, sink, confirm::IDLE_TIMEOUT)?;
    Ok(ConfirmStartData {
        confirm_id: pty.id.clone(),
        command: shown,
    })
}

/// The confirmation PTY's spawn for `root`, and the command shown for it.
/// §7: a WSL root runs `cohorte` inside its distro (`cli::target`) with the
/// root translated, so the Windows binary (`native`) is never asked for.
fn confirm_spec(
    root: String,
    decision: &Decision,
    config_dir: Option<String>,
    inherited_wslenv: Option<&str>,
    native: impl FnOnce() -> Result<std::path::PathBuf, AppError>,
) -> Result<(confirm::StartSpec, String), AppError> {
    let t = cli::target(&root);
    let (argv, shown) = actions::decision_argv(decision, &t.root_arg)?;
    let (program, argv, wslenv) = match t.wsl {
        Some(prefix) => (
            cli::wsl_program(),
            prefix.into_iter().chain(argv).collect(),
            Some(cli::wsl_env(
                inherited_wslenv,
                config_dir.is_some(),
                &["TERM/u"],
            )),
        ),
        None => (native()?, argv, None),
    };
    let spec = confirm::StartSpec {
        root,
        cwd: t.cwd,
        program,
        argv,
        config_dir,
        path_env: crate::process_util::login_shell_path_env(),
        wslenv,
    };
    Ok((spec, shown))
}

/// francois:cohorte:confirmInput — the ONLY write path to a confirmation PTY
/// (FR-15). The frontend calls it solely from the card's input field on a user
/// submit (FR-16).
#[tauri::command(async)]
pub fn cohorte_confirm_input(
    state: State<'_, CohorteState>,
    confirm_id: String,
    text: String,
) -> IpcResult<()> {
    match state.confirm.get(&confirm_id) {
        Some(pty) => pty.send_input(&text).into(),
        None => AppError::new(
            ErrorCode::CohorteConfirmGone,
            "The confirmation is no longer running.",
        )
        .into(),
    }
}

/// francois:cohorte:confirmCancel — idempotent (an unknown id is `Ok`).
#[tauri::command(async)]
pub fn cohorte_confirm_cancel(state: State<'_, CohorteState>, confirm_id: String) -> IpcResult<()> {
    state.confirm.cancel(&confirm_id);
    ok(())
}

/// App exit: stop the pollers and kill any open confirmation (§7).
pub fn kill_all(app: &AppHandle) {
    if let Some(state) = app.try_state::<CohorteState>() {
        state.confirm.kill_all();
        let mut inner = state.lock();
        for (_, h) in inner.pollers.drain() {
            h.stop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn merge(ticket: &str) -> Decision {
        serde_json::from_value(json!({"kind":"merge","ticket":ticket})).unwrap()
    }

    #[test]
    fn a_wsl_root_confirms_through_wsl_exe_with_translated_paths() {
        let root = "\\\\wsl$\\Ubuntu\\home\\u\\api".to_string();
        let (spec, shown) = confirm_spec(
            root.clone(),
            &merge("T-1"),
            Some(r"C:\acct".into()),
            Some("FOO/u"),
            || panic!("the Windows cohorte is never needed for a WSL root"),
        )
        .unwrap();
        assert_eq!(spec.program, cli::wsl_program());
        assert_eq!(spec.root, root, "the identity stays the UNC root");
        assert_eq!(spec.cwd, None);
        assert_eq!(&spec.argv[..4], ["-d", "Ubuntu", "--cd", "/home/u/api"]);
        assert_eq!(
            &spec.argv[spec.argv.len() - 6..],
            [
                "cohorte",
                "merge",
                "T-1",
                "--detach",
                "--project",
                "/home/u/api"
            ]
        );
        assert!(spec.argv.contains(&"--exec".to_string()));
        assert!(!spec.argv.iter().any(|a| a == "--json"));
        assert_eq!(
            spec.wslenv.as_deref(),
            Some("FOO/u:TERM/u:CLAUDE_CONFIG_DIR/up")
        );
        assert_eq!(shown, "cohorte merge T-1 --detach");
    }

    #[test]
    fn a_native_root_confirms_with_the_native_binary_in_its_own_cwd() {
        let (spec, _) = confirm_spec("/r".into(), &merge("T-1"), None, None, || {
            Ok(std::path::PathBuf::from("/bin/cohorte"))
        })
        .unwrap();
        assert_eq!(spec.program, std::path::PathBuf::from("/bin/cohorte"));
        assert_eq!(spec.cwd, Some(std::path::PathBuf::from("/r")));
        assert_eq!(spec.argv, ["merge", "T-1", "--detach", "--project", "/r"]);
        assert_eq!(spec.wslenv, None);
    }

    fn doc(text: &str) -> Result<documents::ActDoc, AppError> {
        documents::parse_action(text, None, 0)
    }

    const ELSEWHERE: &str = include_str!("fixtures/v1.0.1/autopilot-elsewhere.json");
    const CP2: &str = include_str!("fixtures/v1.0.1/autopilot-cp2.json");

    #[test]
    fn exits_0_2_3_mean_the_verb_ran() {
        for code in [0, 2, 3] {
            assert!(classify_exit(code, "", &[], &doc(CP2)).is_ok());
        }
    }

    #[test]
    fn exit_4_is_driven_elsewhere_with_the_drivers_pid() {
        let e = classify_exit(4, "", &[], &doc(ELSEWHERE)).expect_err("refused");
        assert_eq!(e.code, ErrorCode::CohorteDrivenElsewhere);
        let d = e.detail.expect("detail");
        assert_eq!(
            (d["by"].as_str(), d["pid"].as_u64()),
            (Some("terminal"), Some(3469))
        );
    }

    #[test]
    fn exit_5_is_person_only_and_other_codes_carry_stderr() {
        let e = classify_exit(5, "", &[], &doc("not json")).expect_err("refused");
        assert_eq!(e.code, ErrorCode::CohortePersonOnly);
        let e = classify_exit(1, "error: no ticket x", &[], &doc("not json")).expect_err("failed");
        assert_eq!(e.code, ErrorCode::CohorteCliFailed);
        let d = e.detail.expect("detail");
        assert_eq!(d["exitCode"], 1);
        assert_eq!(d["stderr"], "error: no ticket x");
    }

    #[test]
    fn an_accepted_exit_with_no_usable_document_still_resolves_ok() {
        for (code, out) in [(0, ""), (2, "not json"), (3, "[1,2]"), (0, "42")] {
            let r = act_doc(code, "", &[], doc(out));
            assert!(matches!(r, Ok(None)), "exit {code} with {out:?}");
        }
        assert!(matches!(act_doc(0, "", &[], doc(CP2)), Ok(Some(_))));
        // a refusal is still a refusal, document or not
        let Err(e) = act_doc(1, "boom", &[], doc("")) else {
            panic!("exit 1 without a failed-feature document is a failure");
        };
        assert_eq!(e.code, ErrorCode::CohorteCliFailed);
    }

    #[test]
    fn exit_1_with_a_failed_feature_document_is_the_document_winning() {
        let failed = r#"{"rest":{"code":1,"waiting":"failed","reason":"boom"},
            "feature":{"id":"a","phase":"failed","error":"boom"}}"#;
        assert!(classify_exit(1, "", &[], &doc(failed)).is_ok());
    }

    // ---------- cohorte-run ----------

    #[test]
    fn a_ticket_of_a_run_in_progress_is_not_taken_a_second_time() {
        let run = |doc| vec![ticket_run::parse_doc(doc).unwrap().run];
        let running = run(include_str!("fixtures/v1.0.1/run-running.json"));
        let e = check_not_in_a_run(&running, "send-invoices").unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
        assert!(e.message.contains("Billing"), "{}", e.message);
        assert!(check_not_in_a_run(&running, "other").is_ok());
        // nobody drives a run at rest: the ticket may be taken on its own
        let resting = run(include_str!("fixtures/v1.0.1/run-waiting.json"));
        assert!(check_not_in_a_run(&resting, "send-invoices").is_ok());
    }

    #[test]
    fn only_a_new_ticket_of_a_jira_project_waits_for_the_tracker() {
        let a = |v| serde_json::from_value::<Action>(v).unwrap();
        let new = a(json!({"verb":"ticket-create","title":"t"}));
        assert!(sends_to_tracker(&new, Some("jira")));
        assert!(!sends_to_tracker(&new, Some("markdown")) && !sends_to_tracker(&new, None));
        let known = a(json!({"verb":"ticket-create","title":"t","key":"ORB-1"}));
        assert!(!sends_to_tracker(&known, Some("jira")));
        assert!(!sends_to_tracker(
            &a(json!({"verb":"take","ticket":"t"})),
            Some("jira")
        ));
    }

    // ---------- cohorte-drive-control ----------

    const NOT_RUNNING: &str = include_str!("fixtures/v1.0.1/control-not-running.json");
    const PAUSE: &str = include_str!("fixtures/v1.0.1/control-pause-requested.json");

    #[test]
    fn exit_1_prefers_the_error_documents_message_over_stderr() {
        let stderr =
            "error: export-csv is not running the autopilot (it is at CP2) — nothing to pause";
        let e = classify_exit(1, stderr, &[], &doc(NOT_RUNNING)).expect_err("refused");
        assert_eq!(e.code, ErrorCode::CohorteCliFailed);
        assert_eq!(
            e.message,
            "export-csv is not running the autopilot (it is at CP2) — nothing to pause"
        );
        let d = e.detail.expect("detail");
        assert_eq!(
            (d["exitCode"].as_i64(), d["stderr"].as_str()),
            (Some(1), Some(stderr))
        );
        // no error document: stderr's first line, as before
        let e = classify_exit(1, "first\nsecond", &[], &doc("")).expect_err("failed");
        assert_eq!(e.message, "first");
    }

    #[test]
    fn act_data_carries_the_control_reply_only_when_there_is_one() {
        let d = act_doc(0, "", &[], doc(PAUSE)).unwrap().unwrap();
        let data = ActData {
            exit_code: 0,
            feature: d.feature,
            ticket: d.ticket,
            control: d.control,
            ..ActData::bare(0)
        };
        let v = serde_json::to_value(&data).unwrap();
        assert_eq!(
            v["control"],
            json!({"action": "pause", "state": "requested"})
        );
        let none = ActData::bare(0);
        assert!(serde_json::to_value(&none)
            .unwrap()
            .get("control")
            .is_none());
    }

    #[test]
    fn a_drive_control_waits_longer_than_a_flow_verb_and_polls_before_folding() {
        let ctl: Action =
            serde_json::from_value(json!({"verb":"control","ticket":"T-1","op":"cancel"})).unwrap();
        let take: Action = serde_json::from_value(json!({"verb":"take","ticket":"T-1"})).unwrap();
        // cancel waits up to 15 s inside Cohorte for the stage to stop
        assert!(timeout_for(&ctl, &["autopilot".into()]) >= Duration::from_secs(30));
        assert_eq!(
            timeout_for(&take, &["take".into(), "--detach".into()]),
            DETACH_TIMEOUT
        );
        assert_eq!(timeout_for(&take, &["take".into()]), cli::FLOW_TIMEOUT);
        assert_eq!(ticket_of(&ctl), Some("T-1"));
        assert!(poll_before_folding(&ctl));
        assert!(!poll_before_folding(&take));
    }
}
