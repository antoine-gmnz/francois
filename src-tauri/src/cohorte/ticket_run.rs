//! cohorte-run: `cohorte run <epic|id…>` — the orchestrator's plan (`cohorte.run/1`) read, kept and
//! started. Cohorte owns the order, the parallelism and the resume; this module never starts a ticket
//! of a run itself.
//!
//! **Where a run comes from**: `cohorte watch` names the project's runs on its first line (`runs[]`)
//! and at each change (`run`). That summary has no title, reason or PR, so the poller reads
//! `cohorte run <key> --status --json` for every run that is not done ([`Runs`] says when).
//!
//! **Starting one**: from 1.2.0, `cohorte run --detach` ([`launch_detached`]) leaves an orchestrator
//! that stays until every ticket has ended. Before, [`launch`] leaves the plain verb in a process group
//! of its own with its output in a file, so that it survives the window, and only waits to learn
//! whether it started or refused (a dependency loop, a run already driven); it ends at each rest.

use super::cli;
use super::documents::{objects, s, s_or};
use super::schema::{error_message, schema_v1};
use crate::ipc::{AppError, ErrorCode};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A run key is an epic id, `a+b` (ticket ids) or `tickets-<hash>`; Cohorte cuts it near 100.
const KEY_MAX: usize = 200;
/// A run that is not done is read again at least this often.
const SAFETY_EVERY: Duration = Duration::from_secs(30);
/// … and at most this often, however many changes the stream reports.
const AT_MOST_EVERY: Duration = Duration::from_secs(2);
/// How long [`launch`] waits for a refusal.
const LAUNCH_WAIT: Duration = Duration::from_secs(6);
/// `run --detach` answers within 20 s of its own start.
const DETACH_WAIT: Duration = Duration::from_secs(40);
/// Once it has said something, a run that is refused exits within this.
const SETTLE: Duration = Duration::from_millis(500);
/// Runs kept per project: the newest ones.
const RUNS_KEEP: usize = 20;

// ---------- contract mirror (contract/cohorte-native-v4.ts) ----------

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RunEpic {
    pub id: String,
    pub title: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunRow {
    pub id: String,
    pub title: String,
    pub state: String,
    pub phase: Option<String>,
    pub depends_on: Vec<String>,
    pub waiting_on: Vec<String>,
    pub pr: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunWait {
    pub kind: String,
    pub ticket: String,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer_at: Option<String>,
}

/// contract `CohorteTicketRun`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TicketRun {
    pub key: String,
    pub epic: Option<RunEpic>,
    pub state: String,
    pub running: bool,
    /// `None`: the CLI does not say (1.0.x).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    pub parallel: u64,
    pub order: Vec<String>,
    pub started_at: Option<String>,
    pub updated_at: Option<String>,
    pub tickets: Vec<RunRow>,
    pub waiting: Vec<RunWait>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracker_error: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Applied {
    pub ticket: String,
    pub state: String,
}

impl TicketRun {
    pub fn is_done(&self) -> bool {
        self.state == "done"
    }

    /// An orchestrator is alive and will start this ticket in its turn. Not one it already started:
    /// if that one failed, the run leaves it there.
    pub fn will_start(&self, ticket: &str) -> bool {
        let row = self.tickets.iter().find(|t| t.id == ticket);
        self.running
            && self.order.iter().any(|id| id == ticket)
            && row.is_none_or(|t| matches!(t.state.as_str(), "waiting" | "ready"))
    }

    /// A live orchestrator stamps its file twice a second: that alone is not a change.
    fn same_content(&self, other: &TicketRun) -> bool {
        let stamp = |r: &TicketRun| TicketRun {
            updated_at: None,
            ..r.clone()
        };
        stamp(self) == stamp(other)
    }
}

pub fn check_key(key: &str) -> Result<&str, AppError> {
    let ok = !key.is_empty()
        && key.len() <= KEY_MAX
        && !key.starts_with('-')
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'));
    if ok {
        Ok(key)
    } else {
        Err(AppError::new(
            ErrorCode::InvalidInput,
            "That is not a run of this project.",
        ))
    }
}

// ---------- documents ----------

fn ids(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|x| x.as_str().map(str::to_owned))
        .collect()
}

/// One run, from `cohorte run --status` or from a line of the stream (which says less: the tickets'
/// `id`, `state` and `phase` only). `None` without a usable key.
pub fn parse_run(v: &Value) -> Option<TicketRun> {
    let key = s(v, "key").filter(|k| check_key(k).is_ok())?;
    let order = ids(v, "order");
    let mut tickets: Vec<RunRow> = objects(v, "tickets")
        .filter_map(|t| {
            let id = s(t, "id")?;
            Some(RunRow {
                title: s_or(t, "title", &id),
                // the stream says null until the first survey
                state: s_or(t, "state", "waiting"),
                phase: s(t, "phase"),
                depends_on: ids(t, "dependsOn"),
                waiting_on: ids(t, "waitingOn"),
                pr: s(t, "pr"),
                error: s(t, "error"),
                id,
            })
        })
        .collect();
    let at = |id: &str| order.iter().position(|o| o == id).unwrap_or(usize::MAX);
    tickets.sort_by_key(|t| at(&t.id));
    Some(TicketRun {
        epic: v
            .get("epic")
            .and_then(|e| s(e, "id").map(|id| (id, e)))
            .map(|(id, e)| RunEpic {
                title: s_or(e, "title", &id),
                id,
            }),
        state: s_or(v, "state", "stopped"),
        running: v.get("running").and_then(Value::as_bool).unwrap_or(false),
        paused: v.get("paused").and_then(Value::as_bool),
        parallel: v.get("parallel").and_then(Value::as_u64).unwrap_or(2),
        started_at: s(v, "startedAt"),
        updated_at: s(v, "updatedAt"),
        waiting: objects(v, "waiting")
            .map(|w| RunWait {
                kind: s_or(w, "kind", ""),
                ticket: s_or(w, "ticket", ""),
                reason: s_or(w, "reason", ""),
                answer_at: s(w, "answerAt").filter(|a| a == "terminal"),
            })
            .collect(),
        tracker_error: v.get("tracker").and_then(|t| s(t, "error")),
        key,
        order,
        tickets,
    })
}

/// The runs a line of `cohorte watch` names: `hello.runs[]`, or the `run` of a change.
pub fn runs_in_line(v: &Value) -> Vec<TicketRun> {
    match v.get("type").and_then(Value::as_str) {
        Some("hello") => objects(v, "runs").filter_map(parse_run).collect(),
        Some("run") => v.get("run").and_then(parse_run).into_iter().collect(),
        _ => Vec::new(),
    }
}

/// What `cohorte run … --status|--pause|--cancel|--resume --json` printed.
#[derive(Debug)]
pub struct RunDoc {
    pub run: TicketRun,
    pub applied: Vec<Applied>,
}

pub fn parse_doc(stdout: &str) -> Result<RunDoc, AppError> {
    let invalid = || {
        AppError::new(
            ErrorCode::CohorteOutputInvalid,
            "`cohorte run` returned no run.",
        )
    };
    let doc: Value = serde_json::from_str(stdout.trim()).map_err(|_| invalid())?;
    if schema_v1(&doc) != Some("cohorte.run") {
        return Err(invalid());
    }
    Ok(RunDoc {
        run: doc.get("run").and_then(parse_run).ok_or_else(invalid)?,
        applied: objects(&doc, "applied")
            .map(|a| Applied {
                ticket: s_or(a, "ticket", ""),
                state: s_or(a, "state", ""),
            })
            .collect(),
    })
}

/// Cohorte's own message when a verb failed, else what stderr says.
pub(super) fn refusal(exit: i32, stdout: &str, stderr: &str) -> AppError {
    let message = serde_json::from_str::<Value>(stdout.trim())
        .ok()
        .and_then(|d| error_message(&d));
    cli::failed_with(exit, stderr, message.as_deref())
}

// ---------- the kept runs of a root ----------

/// Puts `run` among `runs` (newest first); true when that changed something. `titles`: the tickets',
/// for a run known from the stream only, which carries none.
pub fn fold(
    runs: &mut Vec<TicketRun>,
    mut run: TicketRun,
    titles: &HashMap<String, String>,
) -> bool {
    for t in run.tickets.iter_mut().filter(|t| t.title == t.id) {
        if let Some(title) = titles.get(&t.id) {
            t.title = title.clone();
        }
    }
    let changed = match runs.iter_mut().find(|r| r.key == run.key) {
        Some(old) => {
            let changed = !old.same_content(&run);
            *old = run;
            changed
        }
        None => {
            runs.push(run);
            true
        }
    };
    runs.sort_by(|a, b| {
        let at = |r: &TicketRun| r.started_at.clone();
        at(b).cmp(&at(a)).then_with(|| a.key.cmp(&b.key))
    });
    runs.truncate(RUNS_KEEP);
    changed
}

/// When each run is read next. Pure: the poller does the spawning.
#[derive(Default)]
pub struct Runs {
    /// key → last read; `None` = now.
    known: HashMap<String, Option<Instant>>,
    dirty: bool,
}

impl Runs {
    /// The stream named `run`. True when its summary is all there is to say about it: a run already
    /// done when the project was opened costs no spawn.
    pub fn seen(&mut self, run: &TicketRun) -> bool {
        if run.is_done() && !self.known.contains_key(&run.key) {
            return true;
        }
        self.known.insert(run.key.clone(), None);
        false
    }

    /// A run just started, or one the user acted on.
    pub fn touch(&mut self, key: &str) {
        self.known.insert(key.to_string(), None);
    }

    /// Something of the project changed: where a ticket stands may have moved, even with no
    /// orchestrator alive to say so.
    pub fn stir(&mut self) {
        self.dirty = true;
    }

    /// The runs to read now.
    pub fn due(&mut self, now: Instant) -> Vec<String> {
        let wait = if self.dirty {
            AT_MOST_EVERY
        } else {
            SAFETY_EVERY
        };
        let mut due: Vec<String> = self
            .known
            .iter()
            .filter(|(_, last)| last.is_none_or(|t| now.saturating_duration_since(t) >= wait))
            .map(|(k, _)| k.clone())
            .collect();
        if due.len() == self.known.len() {
            self.dirty = false;
        }
        due.sort();
        due
    }

    /// What reading `key` gave. A run that is done, or gone, is not read again.
    pub fn read(&mut self, key: &str, again: bool, now: Instant) {
        if again {
            self.known.insert(key.to_string(), Some(now));
        } else {
            self.known.remove(key);
        }
    }
}

// ---------- starting one ----------

/// The first cohorte whose `run` takes `--detach`.
const DETACH_SINCE: (u64, u64, u64) = (1, 2, 0);

pub fn detaches(version: Option<&str>) -> bool {
    version
        .and_then(super::parse_version)
        .is_some_and(|v| v >= DETACH_SINCE)
}

/// Starts `plan` (a `cohorte run`) with `--detach`: Cohorte answers with the run once it has it, and
/// its orchestrator lives on without us. A run that ended at once (exit 1 or 2) still comes with its
/// document; `None` when it started but printed nothing usable.
pub fn launch_detached(program: &Path, plan: &cli::Plan) -> Result<Option<RunDoc>, AppError> {
    let mut plan = plan.clone();
    plan.argv.push("--detach".into());
    plan.timeout = DETACH_WAIT;
    let out = cli::run_program(program, &plan)?;
    match (parse_doc(&out.stdout), out.exit) {
        (Ok(doc), _) => Ok(Some(doc)),
        (Err(_), 0 | 2) => Ok(None),
        (Err(_), code) => Err(refusal(code, &out.stdout, &out.stderr)),
    }
}

/// The run's output, until it ends. A pipe would break it when the window closes.
struct Files {
    stdout: PathBuf,
    stderr: PathBuf,
}

impl Files {
    fn new() -> Files {
        let base =
            std::env::temp_dir().join(format!("francois-cohorte-run-{}", crate::ids::uuid()));
        Files {
            stdout: base.with_extension("json"),
            stderr: base.with_extension("log"),
        }
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap_or_default()
    }
}

impl Drop for Files {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.stdout);
        let _ = std::fs::remove_file(&self.stderr);
    }
}

#[cfg(unix)]
fn own_group(cmd: &mut std::process::Command) {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
}
#[cfg(not(unix))]
fn own_group(_cmd: &mut std::process::Command) {}

/// Starts `plan` (a `cohorte run`) with `program` and leaves it running. `ended` is called when it
/// exits, from another thread. Exits 0 and 2 are a run that had nothing more to start.
pub fn launch(
    program: &Path,
    plan: &cli::Plan,
    ended: impl FnOnce() + Send + 'static,
) -> Result<(), AppError> {
    let not_started = |_| {
        AppError::new(
            ErrorCode::CohorteCliFailed,
            "`cohorte run` could not be started.",
        )
    };
    let files = Files::new();
    let out = std::fs::File::create(&files.stdout).map_err(not_started)?;
    let err = std::fs::File::create(&files.stderr).map_err(not_started)?;
    let mut b = crate::process_util::spawn(program)
        .args(plan.spawn_args())
        .stdout(out.into())
        .stderr(err.into());
    if let Some(cwd) = &plan.cwd {
        b = b.current_dir(cwd);
    }
    let config_dir = plan.config_dir.clone();
    let in_wsl = plan.wsl.is_some();
    let mut child = b
        .configure(move |c| {
            cli::apply_env(c, config_dir.as_deref(), in_wsl);
            own_group(c);
        })
        .start()
        .map_err(not_started)?;

    let start = Instant::now();
    let mut spoke: Option<Instant> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code().unwrap_or(1);
                ended();
                return match code {
                    0 | 2 => Ok(()),
                    _ => Err(refusal(
                        code,
                        &Files::read(&files.stdout),
                        &cli::sanitize_stderr(Files::read(&files.stderr).as_bytes()),
                    )),
                };
            }
            Ok(None) => {}
            Err(e) => return Err(not_started(e)),
        }
        if spoke.is_none() && std::fs::metadata(&files.stderr).is_ok_and(|m| m.len() > 0) {
            spoke = Some(Instant::now());
        }
        if spoke.is_some_and(|t| t.elapsed() >= SETTLE) || start.elapsed() >= LAUNCH_WAIT {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::spawn(move || {
        let _ = child.wait();
        drop(files);
        ended();
    });
    Ok(())
}

#[cfg(test)]
#[path = "ticket_run_tests.rs"]
mod tests;
