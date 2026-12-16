//! cohorte-run FR-9: keeps a root's runs up to date. `ticket_run` says when each is read and what
//! changed; this file does the spawns and the events, on the poller's thread.

use super::poller::run_locked;
use super::ticket_run::{self, Runs, TicketRun};
use super::{cli, emit, CohorteState, Event};
use crate::ipc::{AppError, ErrorCode};
use std::collections::HashMap;
use std::time::Instant;
use tauri::{AppHandle, Manager};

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
pub(super) fn seen_runs(app: &AppHandle, root: &str, runs: Vec<TicketRun>) {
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

pub(super) fn poll_runs(
    app: &AppHandle,
    root: &str,
    config_dir: &Option<String>,
    kicked: bool,
    latest: bool,
) {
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
