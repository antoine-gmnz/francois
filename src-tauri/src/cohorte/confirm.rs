//! cohorte-native-v4 FR-14…FR-16: the confirmation PTY.
//!
//! Cohorte takes a person-only decision (CP0, shipping at CP3, merge, accept,
//! abandon, take-over) only when a human types `yes` at a terminal. Francois
//! runs that same command in a core-owned PTY and lets the user type the answer
//! in the waiting card. The invariant this file exists to keep:
//!
//! > **No byte reaches the PTY except through [`Pty::send_input`], and that
//! > function is reached only from `cohorte_confirm_input`**, which the frontend
//! > calls only from the card's input field on a user submit (FR-16).
//!
//! There is deliberately no auto-answer here: not for the prompt, not for a
//! terminal capability query, not for a "press any key". If a platform's PTY
//! needs one, the command fails visibly instead — see the module's TODO in the
//! handoff.

use super::Event;
use crate::ipc::{AppError, ErrorCode};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, PtySize};
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const MAX_INPUT_CHARS: usize = 256;
/// FR-14: killed after this long with no input accepted.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

pub struct Pty {
    pub id: String,
    root: String,
    writer: Mutex<Box<dyn Write + Send>>,
    /// Kept alive for the child's lifetime: dropping the master closes the
    /// pseudo-console and kills the child (on Windows with 0xC0000142).
    _master: Mutex<Box<dyn portable_pty::MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    alive: AtomicBool,
    /// Set by the first accepted input. After it the idle watchdog stands down:
    /// a confirmed `merge` / `accept not-quite` legitimately runs for longer
    /// than five minutes, and killing it then would break "nothing was changed".
    answered: AtomicBool,
    /// Every string ever written to the PTY (without the trailing `\r`). The
    /// FR-16 test reads it.
    input_log: Mutex<Vec<String>>,
}

impl Pty {
    /// The only write path (FR-15). Printable characters only: no control
    /// bytes, and so no `\r`/`\n` inside — the single `\r` is appended here.
    pub fn send_input(&self, text: &str) -> Result<(), AppError> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err(gone());
        }
        if text.chars().count() > MAX_INPUT_CHARS {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "The confirmation is limited to 256 characters.",
            ));
        }
        if text.chars().any(char::is_control) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "The confirmation may only contain printable characters.",
            ));
        }
        {
            let mut w = self.writer.lock().unwrap_or_else(|p| p.into_inner());
            w.write_all(text.as_bytes())
                .and_then(|_| w.write_all(b"\r"))
                .and_then(|_| w.flush())
                .map_err(|_| gone())?;
        }
        self.answered.store(true, Ordering::SeqCst);
        self.input_log
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(text.to_string());
        Ok(())
    }

    pub fn kill(&self) {
        let _ = self.killer.lock().unwrap_or_else(|p| p.into_inner()).kill();
    }

    #[cfg(test)]
    pub fn inputs(&self) -> Vec<String> {
        self.input_log.lock().unwrap().clone()
    }
}

fn gone() -> AppError {
    AppError::new(
        ErrorCode::CohorteConfirmGone,
        "The confirmation is no longer running.",
    )
}

#[derive(Default)]
pub struct ConfirmSlots {
    /// confirmId → PTY
    by_id: Mutex<HashMap<String, Arc<Pty>>>,
}

impl ConfirmSlots {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Pty>>> {
        self.by_id.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn get(&self, id: &str) -> Option<Arc<Pty>> {
        self.lock().get(id).cloned()
    }

    /// Cancel is idempotent: an unknown id is `Ok` (contract readiness note).
    pub fn cancel(&self, id: &str) {
        if let Some(p) = self.get(id) {
            p.kill();
        }
    }

    /// App quit: nothing may keep running (§7).
    pub fn kill_all(&self) {
        for p in self.lock().values() {
            p.kill();
        }
    }
}

pub struct StartSpec {
    /// The project's identity (the busy-slot key) — never translated.
    pub root: String,
    /// Native: the root. `None` under WSL, where `wsl.exe --cd` positions it.
    pub cwd: Option<std::path::PathBuf>,
    pub program: std::path::PathBuf,
    pub argv: Vec<String>,
    pub config_dir: Option<String>,
    pub path_env: Option<String>,
    /// §7: the `WSLENV` a WSL spawn needs (`TERM/u`, the account dir).
    pub wslenv: Option<String>,
}

/// FR-14: spawn `spec` in a fresh 80×24 PTY, one per root. Nothing is written
/// to it here.
pub fn start(
    slots: &Arc<ConfirmSlots>,
    spec: StartSpec,
    sink: Sink,
    idle_timeout: Duration,
) -> Result<Arc<Pty>, AppError> {
    // Check the root's slot, spawn, and insert under ONE lock: two clicks can
    // never both spawn, and the slot exists before any output or exit thread
    // does. (The frontend may still see `confirm.*` events before this call's
    // result reaches it; it buffers them by id.)
    let id = crate::ids::uuid();
    let mut map = slots.lock();
    if let Some(open) = map.values().find(|p| p.root == spec.root) {
        return Err(AppError::with_detail(
            ErrorCode::CohorteConfirmBusy,
            "A confirmation is already open for this project.",
            json!({ "confirmId": open.id }),
        ));
    }
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::new(ErrorCode::PtyError, format!("could not open a pty: {e}")))?;

    let mut cmd = CommandBuilder::new(&spec.program);
    for a in &spec.argv {
        cmd.arg(a);
    }
    if let Some(cwd) = &spec.cwd {
        cmd.cwd(cwd);
    }
    for (k, v) in std::env::vars() {
        if k != super::cli::RUN_ID_VAR && k != super::cli::CONFIG_DIR_VAR {
            cmd.env(k, v);
        }
    }
    cmd.env("TERM", "xterm-256color");
    if let Some(path) = &spec.path_env {
        cmd.env("PATH", path);
    }
    if let Some(dir) = &spec.config_dir {
        cmd.env(super::cli::CONFIG_DIR_VAR, dir);
    }
    if let Some(list) = &spec.wslenv {
        cmd.env("WSLENV", list);
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::new(ErrorCode::PtyError, format!("could not start cohorte: {e}")))?;
    drop(pair.slave);
    let killer = child.clone_killer();
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| AppError::new(ErrorCode::PtyError, format!("pty input: {e}")))?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| AppError::new(ErrorCode::PtyError, format!("pty output: {e}")))?;

    let pty = Arc::new(Pty {
        id: id.clone(),
        root: spec.root,
        writer: Mutex::new(writer),
        _master: Mutex::new(pair.master),
        killer: Mutex::new(killer),
        alive: AtomicBool::new(true),
        answered: AtomicBool::new(false),
        input_log: Mutex::new(Vec::new()),
    });
    map.insert(id.clone(), pty.clone());
    drop(map);

    // Output: bytes → UTF-8 chunks, never splitting a multi-byte character.
    let out_sink = sink.clone();
    let out_id = id.clone();
    let reader_thread = std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut pending: Vec<u8> = Vec::new();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            pending.extend_from_slice(&buf[..n]);
            let cut = utf8_safe_len(&pending);
            if cut > 0 {
                let chunk = String::from_utf8_lossy(&pending[..cut]).into_owned();
                pending.drain(..cut);
                out_sink(Event::ConfirmOutput {
                    confirm_id: out_id.clone(),
                    chunk,
                });
            }
        }
        if !pending.is_empty() {
            out_sink(Event::ConfirmOutput {
                confirm_id: out_id.clone(),
                chunk: String::from_utf8_lossy(&pending).into_owned(),
            });
        }
    });

    // Exit: wait, drain the reader, announce, free the slot.
    let wait_pty = pty.clone();
    let wait_slots = slots.clone();
    let wait_sink = sink.clone();
    std::thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
        wait_pty.alive.store(false, Ordering::SeqCst);
        // Dropping the master happens with the Pty; ConPTY needs the reader to
        // see EOF, which the closed child guarantees on unix and which the
        // bounded join below tolerates on Windows.
        let deadline = Instant::now() + Duration::from_secs(2);
        while !reader_thread.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        wait_slots.lock().remove(&wait_pty.id);
        wait_sink(Event::ConfirmExited {
            confirm_id: wait_pty.id.clone(),
            exit_code: code,
        });
    });

    // Idle watchdog: armed only until the first accepted input.
    let wd_pty = pty.clone();
    let wd_sink = sink;
    std::thread::spawn(move || {
        let started = Instant::now();
        while wd_pty.alive.load(Ordering::SeqCst) && !wd_pty.answered.load(Ordering::SeqCst) {
            if started.elapsed() >= idle_timeout {
                wd_sink(Event::ConfirmOutput {
                    confirm_id: wd_pty.id.clone(),
                    chunk: "\r\nTimed out — nothing was changed.\r\n".into(),
                });
                wd_pty.kill();
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });

    Ok(pty)
}

/// The length of the longest prefix of `bytes` that does not end mid-character.
fn utf8_safe_len(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        // a genuinely invalid byte: let lossy decoding replace it
        Err(_) => bytes.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process_util;

    fn collect() -> (Sink, Arc<Mutex<Vec<Event>>>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let l = log.clone();
        (Arc::new(move |e| l.lock().unwrap().push(e)), log)
    }

    fn output_of(log: &Arc<Mutex<Vec<Event>>>) -> String {
        log.lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                Event::ConfirmOutput { chunk, .. } => Some(chunk.clone()),
                _ => None,
            })
            .collect()
    }

    fn wait_for(mut cond: impl FnMut() -> bool) -> bool {
        let end = Instant::now() + Duration::from_secs(20);
        while Instant::now() < end {
            if cond() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    /// A stand-in for `cohorte`: prints READY, then echoes what its stdin gets.
    fn echo_spec(root: &str) -> Option<StartSpec> {
        let node = process_util::resolve_program("node")?;
        Some(StartSpec {
            root: root.to_string(),
            cwd: Some(root.into()),
            program: node,
            argv: vec![
                "-e".into(),
                "console.log('READY');process.stdin.setEncoding('utf8');process.stdin.on('data',d=>{console.log('GOT:'+JSON.stringify(d));if(/yes/.test(d))process.exit(0)})".into(),
            ],
            config_dir: None,
            path_env: process_util::login_shell_path_env(),
            wslenv: None,
        })
    }

    #[test]
    fn nothing_reaches_the_pty_before_the_first_input_call() {
        let root = std::env::temp_dir();
        let Some(spec) = echo_spec(root.to_str().unwrap()) else {
            return;
        };
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, log) = collect();
        let pty = start(&slots, spec, sink, IDLE_TIMEOUT).expect("starts");
        assert!(
            wait_for(|| output_of(&log).contains("READY")),
            "child printed"
        );
        std::thread::sleep(Duration::from_millis(400));
        assert!(pty.inputs().is_empty(), "no input was ever sent");
        assert!(
            !output_of(&log).contains("GOT:"),
            "the child received nothing"
        );
        pty.send_input("yes").expect("typed by the user");
        assert_eq!(pty.inputs(), ["yes"]);
        assert!(
            wait_for(|| output_of(&log).contains("GOT:")),
            "child saw the answer"
        );
        assert!(
            wait_for(|| log
                .lock()
                .unwrap()
                .iter()
                .any(|e| matches!(e, Event::ConfirmExited { exit_code: 0, .. }))),
            "exited 0 after yes"
        );
        assert!(slots.get(&pty.id).is_none(), "slot freed after exit");
    }

    #[test]
    fn input_is_validated_and_never_carries_control_bytes() {
        let root = std::env::temp_dir();
        let Some(spec) = echo_spec(root.to_str().unwrap()) else {
            return;
        };
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, _log) = collect();
        let pty = start(&slots, spec, sink, IDLE_TIMEOUT).expect("starts");
        for bad in ["a\nb", "a\rb", "a\u{1b}[31m", "tab\there", &"x".repeat(257)] {
            let Err(e) = pty.send_input(bad) else {
                panic!("{bad:?} must be refused");
            };
            assert_eq!(e.code, ErrorCode::InvalidInput, "{bad:?}");
        }
        assert!(pty.inputs().is_empty(), "rejected text is never written");
        pty.send_input(&"y".repeat(256))
            .expect("256 chars is the limit");
        slots.cancel(&pty.id);
    }

    #[test]
    fn a_second_confirmation_for_the_same_root_is_busy_and_names_the_open_one() {
        let root = std::env::temp_dir();
        let Some(a) = echo_spec(root.to_str().unwrap()) else {
            return;
        };
        let b = echo_spec(root.to_str().unwrap()).unwrap();
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, _log) = collect();
        let first = start(&slots, a, sink.clone(), IDLE_TIMEOUT).expect("starts");
        let e = start(&slots, b, sink, IDLE_TIMEOUT).err().expect("busy");
        assert_eq!(e.code, ErrorCode::CohorteConfirmBusy);
        assert_eq!(e.detail.unwrap()["confirmId"], first.id.as_str());
        slots.cancel(&first.id);
    }

    #[test]
    fn a_child_that_exits_at_once_still_reaches_its_starter() {
        let root = std::env::temp_dir();
        let Some(node) = process_util::resolve_program("node") else {
            return;
        };
        let spec = StartSpec {
            root: root.to_string_lossy().into_owned(),
            cwd: Some(root.clone()),
            program: node,
            argv: vec!["-e".into(), "console.log('BYE')".into()],
            config_dir: None,
            path_env: process_util::login_shell_path_env(),
            wslenv: None,
        };
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, log) = collect();
        let pty = start(&slots, spec, sink, IDLE_TIMEOUT).expect("starts");
        assert!(
            wait_for(|| output_of(&log).contains("BYE")),
            "output arrives"
        );
        assert!(
            wait_for(|| {
                log.lock().unwrap().iter().any(
                |e| matches!(e, Event::ConfirmExited { confirm_id, exit_code: 0 } if *confirm_id == pty.id)
            )
            }),
            "the exit is announced under the returned id"
        );
        assert!(wait_for(|| slots.get(&pty.id).is_none()), "slot freed");
    }

    #[test]
    fn of_two_concurrent_starts_for_one_root_the_loser_names_the_winner() {
        let root = std::env::temp_dir();
        let Some(a) = echo_spec(root.to_str().unwrap()) else {
            return;
        };
        let b = echo_spec(root.to_str().unwrap()).unwrap();
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, _log) = collect();
        let gate = Arc::new(std::sync::Barrier::new(2));
        let run = |spec: StartSpec| {
            let (slots, sink, gate) = (slots.clone(), sink.clone(), gate.clone());
            std::thread::spawn(move || {
                gate.wait();
                start(&slots, spec, sink, IDLE_TIMEOUT)
            })
        };
        let (ta, tb) = (run(a), run(b));
        let results = [ta.join().unwrap(), tb.join().unwrap()];
        let winners: Vec<&Arc<Pty>> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
        assert_eq!(winners.len(), 1, "exactly one spawn wins the root");
        let Some(Err(e)) = results.iter().find(|r| r.is_err()) else {
            unreachable!()
        };
        assert_eq!(e.code, ErrorCode::CohorteConfirmBusy);
        assert_eq!(
            e.detail.as_ref().expect("detail")["confirmId"],
            winners[0].id.as_str()
        );
        slots.cancel(&winners[0].id);
    }

    #[test]
    fn cancel_kills_the_child_and_input_after_exit_is_gone() {
        let root = std::env::temp_dir();
        let Some(spec) = echo_spec(root.to_str().unwrap()) else {
            return;
        };
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, log) = collect();
        let pty = start(&slots, spec, sink, IDLE_TIMEOUT).expect("starts");
        slots.cancel(&pty.id);
        slots.cancel("unknown-id"); // idempotent
        assert!(wait_for(|| log
            .lock()
            .unwrap()
            .iter()
            .any(|e| matches!(e, Event::ConfirmExited { .. }))));
        let Err(e) = pty.send_input("yes") else {
            panic!("input after exit must fail");
        };
        assert_eq!(e.code, ErrorCode::CohorteConfirmGone);
        assert!(pty.inputs().is_empty());
    }

    #[test]
    fn the_idle_watchdog_kills_an_unanswered_confirmation() {
        let root = std::env::temp_dir();
        let Some(spec) = echo_spec(root.to_str().unwrap()) else {
            return;
        };
        let slots = Arc::new(ConfirmSlots::default());
        let (sink, log) = collect();
        let _pty = start(&slots, spec, sink, Duration::from_millis(300)).expect("starts");
        assert!(wait_for(|| output_of(&log).contains("Timed out")));
        assert!(wait_for(|| log
            .lock()
            .unwrap()
            .iter()
            .any(|e| matches!(e, Event::ConfirmExited { .. }))));
    }

    #[test]
    fn utf8_is_never_split_across_chunks() {
        let s = "é".as_bytes(); // 2 bytes
        assert_eq!(utf8_safe_len(&s[..1]), 0);
        assert_eq!(utf8_safe_len(s), 2);
        assert_eq!(utf8_safe_len(b"ab"), 2);
    }

    #[test]
    fn cancelling_an_unknown_confirmation_is_a_no_op() {
        let slots = ConfirmSlots::default();
        slots.cancel("no-such-confirm");
        slots.cancel("no-such-confirm");
        assert!(slots.get("no-such-confirm").is_none());
    }
}
