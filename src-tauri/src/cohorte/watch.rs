//! cohorte-watch-stream (draft spec `specs/cohorte-watch-stream.md`): the
//! optional `cohorte watch --json` event stream.
//!
//! The stream is a **trigger, never a source of state**: a line only tells the
//! poller "something changed — ask now". The documents still come from
//! `ticket list` / `autopilot --status`, so nothing here depends on the shape
//! of a change line beyond its `schema` (and, when present, its ticket id).
//! While the stream is live the poller keeps a slow safety cadence; without
//! it (a CLI that has no `watch`, a stream that dropped) the poller runs
//! exactly as before (FR-7).
//!
//! Support is detected by behaviour, not by version number: a CLI that exits
//! before printing one valid line does not have the verb (an old cohorte prints
//! its usage and exits 2) and is not asked again until `cohorte_refresh`.

use super::cli::{self, Plan};
use super::ticket_run::{self, TicketRun};
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// FR-W3: the safety cadences while the stream is live.
pub const LIVE_STATUS_EVERY: Duration = Duration::from_secs(30);
pub const LIVE_LIST_EVERY: Duration = Duration::from_secs(60);
/// FR-W5: a stream that dropped after being live is restarted with backoff.
pub const RETRY_MIN: Duration = Duration::from_secs(5);
pub const RETRY_CAP: Duration = Duration::from_secs(60);
/// FR-W2: a longer line is discarded, never buffered whole.
/// The first line is the whole state: every ticket and feature of the project.
pub const MAX_LINE: usize = 4 * 1024 * 1024;
/// FR-W2: the schema major version this reader understands.
pub const SCHEMA_MAJOR: u64 = 1;

/// What a change line names.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Change {
    pub ticket: Option<String>,
    /// cohorte-run: the project's runs (first line), or the one that changed.
    pub runs: Vec<TicketRun>,
}

/// One line of the stream, as far as the poller cares.
#[derive(Debug, Clone, PartialEq)]
pub enum Line {
    /// A change: poll now.
    Change(Change),
    /// A `schema` of another major version: stop reading, fall back.
    Incompatible,
    /// Not a stream line (blank, not JSON, no `cohorte…` schema).
    Ignored,
}

/// The major version a schema string declares: the digits after its last
/// `/`, `@` or `v` (`cohorte.watch/1`, `cohorte-watch@1.2`, `cohorte.watch.v1`).
fn schema_major(schema: &str) -> Option<u64> {
    let tail = schema.rsplit(['/', '@', 'v']).next()?;
    tail.split('.').next()?.parse().ok()
}

fn ticket_of(v: &serde_json::Value) -> Option<String> {
    let s = |v: Option<&serde_json::Value>| v.and_then(|x| x.as_str()).map(str::to_owned);
    s(v.get("ticket").filter(|t| t.is_string()))
        .or_else(|| s(v.get("ticketId")))
        .or_else(|| v.get("ticket").and_then(|t| s(t.get("id"))))
        .or_else(|| v.get("feature").and_then(|f| s(f.get("ticketId"))))
        .filter(|t| super::actions::check_ticket(t).is_ok())
}

/// FR-W2: classify one NDJSON line.
pub fn parse_line(line: &str) -> Line {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
        return Line::Ignored;
    };
    let Some(schema) = v.get("schema").and_then(|s| s.as_str()) else {
        return Line::Ignored;
    };
    if !schema.to_ascii_lowercase().starts_with("cohorte") {
        return Line::Ignored;
    }
    match schema_major(schema) {
        Some(m) if m != SCHEMA_MAJOR => Line::Incompatible,
        _ => Line::Change(Change {
            ticket: ticket_of(&v),
            runs: ticket_run::runs_in_line(&v),
        }),
    }
}

/// FR-W1: `cohorte watch --json --project <root>` where `root`'s spawns run
/// (natively, or inside its WSL distro — same `Target` as every other verb).
pub fn plan(root: &str, config_dir: Option<String>) -> Plan {
    let t = cli::target(root);
    Plan {
        argv: vec![
            "watch".into(),
            "--json".into(),
            "--project".into(),
            t.root_arg,
        ],
        cwd: t.cwd,
        config_dir,
        // Not bounded in time: the stream lives as long as the poller.
        timeout: Duration::ZERO,
        wsl: t.wsl,
    }
}

/// How a stream ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// Exited (or declared another schema) before one valid change line: this
    /// CLI has no usable `watch`. Not retried until a refresh (FR-W4).
    Unsupported,
    /// Ended after being live: retried with backoff (FR-W5).
    Dropped,
}

pub fn classify_end(saw_change: bool, incompatible: bool) -> End {
    if incompatible || !saw_change {
        End::Unsupported
    } else {
        End::Dropped
    }
}

/// FR-W3: the (status, list) cadences for this cycle.
pub fn cadence(live: bool, status: Duration, list: Duration) -> (Duration, Duration) {
    if live {
        (status.max(LIVE_STATUS_EVERY), list.max(LIVE_LIST_EVERY))
    } else {
        (status, list)
    }
}

/// What the reader thread and the poller share for one stream.
#[derive(Default)]
pub struct Shared {
    live: AtomicBool,
    stopped: AtomicBool,
    ended: Mutex<Option<End>>,
    child: Mutex<Option<Child>>,
}

impl Shared {
    pub fn live(&self) -> bool {
        self.live.load(Ordering::SeqCst)
    }

    pub fn ended(&self) -> Option<End> {
        *self.ended.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Kill the child (poller stopped, account changed, app exit).
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(c) = self
            .child
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_mut()
        {
            let _ = c.kill();
        }
    }
}

/// Read lines (each bounded to `MAX_LINE`) until EOF, an incompatible schema
/// or `stop`. Calls `on_change` per change line. Returns `(saw_change,
/// incompatible)`.
pub fn read_stream(
    reader: impl Read,
    shared: &Shared,
    mut on_change: impl FnMut(Change),
) -> (bool, bool) {
    let mut r = BufReader::new(reader);
    let mut saw = false;
    let mut buf = Vec::new();
    loop {
        if shared.stopped.load(Ordering::SeqCst) {
            return (saw, false);
        }
        buf.clear();
        let mut too_long = false;
        // Read one line without ever holding more than MAX_LINE of it.
        loop {
            let chunk = match r.fill_buf() {
                Ok(c) => c,
                Err(_) => return (saw, false),
            };
            if chunk.is_empty() {
                if buf.is_empty() && !too_long {
                    return (saw, false);
                }
                break;
            }
            let (take, done) = match chunk.iter().position(|b| *b == b'\n') {
                Some(i) => (i + 1, true),
                None => (chunk.len(), false),
            };
            if !too_long {
                if buf.len() + take > MAX_LINE {
                    too_long = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(&chunk[..take]);
                }
            }
            r.consume(take);
            if done {
                break;
            }
        }
        if too_long {
            continue;
        }
        match parse_line(&String::from_utf8_lossy(&buf)) {
            Line::Change(change) => {
                saw = true;
                shared.live.store(true, Ordering::SeqCst);
                on_change(change);
            }
            Line::Incompatible => return (saw, true),
            Line::Ignored => {}
        }
    }
}

/// FR-W1: spawn the stream for `plan` with `program` and read it on its own
/// thread. `on_change` runs on that thread. `None` when the spawn failed
/// (reported as `Unsupported` by the caller).
pub fn start(
    program: &std::path::Path,
    plan: &Plan,
    on_change: impl FnMut(Change) + Send + 'static,
) -> Option<Arc<Shared>> {
    let mut b = crate::process_util::spawn(program)
        .args(plan.spawn_args())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(cwd) = &plan.cwd {
        b = b.current_dir(cwd);
    }
    let config_dir = plan.config_dir.clone();
    let in_wsl = plan.wsl.is_some();
    b = b.configure(move |c| cli::apply_env(c, config_dir.as_deref(), in_wsl));
    let mut child = match b.start() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("francois: cohorte watch could not start: {e}");
            return None;
        }
    };
    let stdout = child.stdout.take()?;
    let shared = Arc::new(Shared::default());
    *shared.child.lock().unwrap_or_else(|p| p.into_inner()) = Some(child);
    let s = shared.clone();
    std::thread::spawn(move || {
        let (saw, incompatible) = read_stream(stdout, &s, on_change);
        s.live.store(false, Ordering::SeqCst);
        if let Some(mut c) = s.child.lock().unwrap_or_else(|p| p.into_inner()).take() {
            if incompatible {
                let _ = c.kill();
            }
            let _ = c.wait();
        }
        *s.ended.lock().unwrap_or_else(|p| p.into_inner()) = Some(classify_end(saw, incompatible));
    });
    Some(shared)
}

/// Stops the stream when the poller's loop ends, whichever way it returns.
#[derive(Default)]
pub struct Guard(pub Option<Arc<Shared>>);

impl Drop for Guard {
    fn drop(&mut self) {
        if let Some(s) = self.0.take() {
            s.stop();
        }
    }
}

/// What the poller should do with the stream this cycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Nothing to do (running, or waiting for a retry, or unsupported).
    Keep,
    /// Spawn it now.
    Start,
}

/// The poller-side state of one root's stream (FR-W4, FR-W5). Pure: the
/// caller does the spawning and reports how a stream ended.
#[derive(Debug, Default)]
pub struct Supervisor {
    pub unsupported: bool,
    running: bool,
    failures: u32,
    retry_at: Option<Instant>,
}

impl Supervisor {
    /// `unsupported`: this CLI is already known to have no `watch` (FR-W4).
    pub fn new(unsupported: bool) -> Supervisor {
        Supervisor {
            unsupported,
            ..Supervisor::default()
        }
    }

    pub fn step(&self, now: Instant) -> Step {
        if self.unsupported || self.running {
            return Step::Keep;
        }
        match self.retry_at {
            Some(t) if now < t => Step::Keep,
            _ => Step::Start,
        }
    }

    pub fn started(&mut self, ok: bool) {
        if ok {
            self.running = true;
        } else {
            self.unsupported = true;
        }
    }

    pub fn ended(&mut self, end: End, now: Instant) {
        self.running = false;
        match end {
            End::Unsupported => self.unsupported = true,
            End::Dropped => {
                self.failures = self.failures.saturating_add(1);
                let wait = RETRY_MIN
                    .saturating_mul(1u32 << (self.failures - 1).min(4))
                    .min(RETRY_CAP);
                self.retry_at = Some(now + wait);
            }
        }
    }

    /// We stopped it ourselves (account changed): no penalty, start again.
    pub fn stopped(&mut self) {
        self.running = false;
    }

    /// A line arrived: the stream works, reset the backoff.
    pub fn healthy(&mut self) {
        self.failures = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_line_names_its_ticket_when_it_has_one() {
        assert_eq!(
            parse_line(
                r#"{"schema":"cohorte.watch/1","type":"feature.changed","ticketId":"export-csv"}"#
            ),
            Line::Change(Change {
                ticket: Some("export-csv".into()),
                runs: vec![],
            })
        );
        assert_eq!(
            parse_line(
                r#"{"schema":"cohorte.watch/1","feature":{"ticketId":"t-1","phase":"cp2"}}"#
            ),
            Line::Change(Change {
                ticket: Some("t-1".into()),
                runs: vec![],
            })
        );
        assert_eq!(
            parse_line(r#"{"schema":"cohorte.watch/1","type":"hello"}"#),
            Line::Change(Change::default())
        );
    }

    #[test]
    fn a_ticket_id_that_could_be_a_flag_is_dropped() {
        assert_eq!(
            parse_line(r#"{"schema":"cohorte.watch/1","ticket":"--project"}"#),
            Line::Change(Change::default())
        );
    }

    #[test]
    fn other_majors_are_incompatible_and_unknown_lines_are_ignored() {
        assert_eq!(
            parse_line(r#"{"schema":"cohorte.watch/2"}"#),
            Line::Incompatible
        );
        assert_eq!(
            parse_line(r#"{"schema":"cohorte-watch@2.1"}"#),
            Line::Incompatible
        );
        assert_eq!(
            parse_line(r#"{"schema":"cohorte.watch/1.4","x":1}"#),
            Line::Change(Change::default())
        );
        for l in [
            "",
            "cohorte v4.2.0",
            "{}",
            r#"{"schema":"other/1"}"#,
            "[1,2]",
        ] {
            assert_eq!(parse_line(l), Line::Ignored, "{l}");
        }
    }

    #[test]
    fn the_plan_is_argv_only_and_names_the_project() {
        let p = plan("/r", Some("/acct".into()));
        assert_eq!(p.argv, ["watch", "--json", "--project", "/r"]);
        assert_eq!(p.config_dir.as_deref(), Some("/acct"));
    }

    #[test]
    fn an_exit_before_any_change_is_unsupported_and_after_one_is_a_drop() {
        assert_eq!(classify_end(false, false), End::Unsupported);
        assert_eq!(classify_end(true, true), End::Unsupported);
        assert_eq!(classify_end(true, false), End::Dropped);
    }

    #[test]
    fn a_live_stream_slows_the_safety_polls_and_never_speeds_them_up() {
        let (s, l) = (Duration::from_secs(3), Duration::from_secs(15));
        assert_eq!(cadence(false, s, l), (s, l));
        assert_eq!(cadence(true, s, l), (LIVE_STATUS_EVERY, LIVE_LIST_EVERY));
        let hidden = (Duration::from_secs(120), Duration::from_secs(240));
        assert_eq!(cadence(true, hidden.0, hidden.1), hidden);
    }

    #[test]
    fn the_reader_counts_changes_skips_noise_and_overlong_lines() {
        let big = format!(
            "{{\"schema\":\"cohorte.watch/1\",\"pad\":\"{}\"}}\n",
            "x".repeat(MAX_LINE)
        );
        let input = format!(
            "noise\n{big}{}\n\n{}\n",
            r#"{"schema":"cohorte.watch/1","ticketId":"a"}"#, r#"{"schema":"cohorte.watch/1"}"#
        );
        let shared = Shared::default();
        let mut got = Vec::new();
        let (saw, incompatible) = read_stream(input.as_bytes(), &shared, |c| got.push(c.ticket));
        assert!(saw && !incompatible);
        assert_eq!(got, [Some("a".to_string()), None]);
        assert!(shared.live());
    }

    #[test]
    fn the_reader_stops_at_an_incompatible_schema() {
        let input = "{\"schema\":\"cohorte.watch/1\"}\n{\"schema\":\"cohorte.watch/2\"}\n{\"schema\":\"cohorte.watch/1\"}\n";
        let mut n = 0;
        let (saw, incompatible) = read_stream(input.as_bytes(), &Shared::default(), |_| n += 1);
        assert!(saw && incompatible);
        assert_eq!(n, 1);
    }

    #[test]
    fn the_supervisor_starts_once_gives_up_on_unsupported_and_backs_off_on_drops() {
        let t0 = Instant::now();
        let mut s = Supervisor::default();
        assert_eq!(s.step(t0), Step::Start);
        s.started(true);
        assert_eq!(s.step(t0), Step::Keep, "running");
        s.ended(End::Dropped, t0);
        assert_eq!(s.step(t0), Step::Keep, "backing off");
        assert_eq!(s.step(t0 + RETRY_MIN), Step::Start);
        s.started(true);
        s.ended(End::Dropped, t0);
        assert_eq!(
            s.step(t0 + RETRY_MIN),
            Step::Keep,
            "second drop waits longer"
        );
        assert_eq!(s.step(t0 + RETRY_MIN * 2), Step::Start);
        for _ in 0..10 {
            s.started(true);
            s.ended(End::Dropped, t0);
        }
        assert_eq!(s.step(t0 + RETRY_CAP), Step::Start, "capped at 60 s");
        s.healthy();
        s.started(true);
        s.ended(End::Unsupported, t0);
        assert_eq!(s.step(t0 + RETRY_CAP * 10), Step::Keep, "never again");
        let mut f = Supervisor::default();
        f.started(false);
        assert!(f.unsupported, "a failed spawn is unsupported");
    }

    #[cfg(unix)]
    fn tmp_root() -> String {
        std::env::temp_dir().to_string_lossy().into_owned()
    }

    #[cfg(unix)]
    fn fake(dir: &std::path::Path, body: &str) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join(format!("cohorte-{}", crate::ids::uuid()));
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[cfg(unix)]
    fn wait_end(s: &Shared) -> End {
        let t = Instant::now();
        loop {
            if let Some(e) = s.ended() {
                return e;
            }
            assert!(t.elapsed() < Duration::from_secs(10), "stream never ended");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// An old cohorte has no `watch`: it prints its usage and exits 2.
    #[cfg(unix)]
    #[test]
    fn a_cli_without_watch_is_unsupported() {
        let dir = std::env::temp_dir();
        let bin = fake(&dir, "echo 'cohorte v4.2.0'; echo 'Usage:'; exit 2");
        let s = start(&bin, &plan(&tmp_root(), None), |_| {}).expect("spawned");
        assert_eq!(wait_end(&s), End::Unsupported);
        assert!(!s.live());
        let _ = std::fs::remove_file(bin);
    }

    #[cfg(unix)]
    #[test]
    fn a_stream_that_spoke_then_exited_is_a_drop_and_each_line_kicks() {
        let dir = std::env::temp_dir();
        let bin = fake(
            &dir,
            r#"echo '{"schema":"cohorte.watch/1","type":"hello"}'; echo '{"schema":"cohorte.watch/1","ticketId":"t1"}'; exit 0"#,
        );
        let got = Arc::new(Mutex::new(Vec::new()));
        let g = got.clone();
        let s = start(&bin, &plan(&tmp_root(), None), move |c| {
            g.lock().unwrap().push(c.ticket)
        })
        .unwrap();
        assert_eq!(wait_end(&s), End::Dropped);
        assert_eq!(*got.lock().unwrap(), [None, Some("t1".to_string())]);
        let _ = std::fs::remove_file(bin);
    }

    #[cfg(unix)]
    #[test]
    fn stop_kills_a_silent_stream() {
        let dir = std::env::temp_dir();
        let bin = fake(&dir, "exec sleep 30");
        let s = start(&bin, &plan(&tmp_root(), None), |_| {}).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        s.stop();
        assert_eq!(wait_end(&s), End::Unsupported, "never spoke");
        let _ = std::fs::remove_file(bin);
    }

    #[cfg(unix)]
    #[test]
    fn the_child_gets_the_scrubbed_env_and_the_account_dir() {
        let dir = std::env::temp_dir();
        let bin = fake(
            &dir,
            r#"printf '{"schema":"cohorte.watch/1","ticketId":"%s"}\n' "${COHORTE_RUN_ID:-none}-$(basename "$CLAUDE_CONFIG_DIR")""#,
        );
        let got = Arc::new(Mutex::new(Vec::new()));
        let g = got.clone();
        let s = start(&bin, &plan(&tmp_root(), Some("/x/acct".into())), move |c| {
            g.lock().unwrap().push(c.ticket)
        })
        .unwrap();
        wait_end(&s);
        assert_eq!(*got.lock().unwrap(), [Some("none-acct".to_string())]);
        let _ = std::fs::remove_file(bin);
    }
}
