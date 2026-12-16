//! Vendor-CLI accounts whose login is a plain spawn (multi-provider-grok
//! FR-19..FR-22, generalized by MP-6 / FRAN-8): a per-account home the
//! vendor's own CLI fills in, and a poll for the row's sign-in marker.
//!
//! Every fact about a CLI here is read off its `vendor_cli::VendorCli` row —
//! the binary, the login argv and stdin, the home variable, the marker, the
//! extra environment — so a new CLI adds a row, never a command. Codex keeps
//! codex.rs: its login reports through `account.login.*` events the modal
//! waits on, which this fire-and-forget path does not emit.

use super::registry::build_list;
use super::{emit, AccountEvent, AccountInner, AccountKind, AccountRecord, AccountState};
use crate::account::Account;
use crate::ipc::{AppError, ErrorCode};
use crate::vendor_cli::VendorCli;

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

/// How long to wait for the browser round-trip before giving up on the poll.
/// Same value as the Codex poll — the browser round-trip takes about as long
/// whichever vendor's OAuth page it opens.
const LOGIN_TIMEOUT_SECS: u64 = 300;
const POLL: Duration = Duration::from_millis(500);
/// A login driven over stdin never exits by itself: once it has answered, how
/// long it gets to exit after its stdin closes before it is stopped.
const SETTLE: Duration = Duration::from_secs(3);

/// FR-20: append a freshly-minted vendor-CLI row of `kind`. The caller has
/// already validated the label and the kind, minted `id` and created
/// `config_dir` on disk — this only touches the in-memory registry.
///
/// FR-19: **no mirror of `~/.claude`**, and no seeding of any kind. The dir
/// starts empty and the CLI's own login is what fills it.
pub fn apply_add_cli(
    inner: &mut AccountInner,
    kind: AccountKind,
    id: String,
    config_dir: String,
    label: String,
) -> Account {
    inner.records.push(AccountRecord {
        id: id.clone(),
        label,
        email: None,
        organization: None,
        config_dir,
        created_at: crate::ids::now_ms(),
        kind,
        endpoint: None,
        pi: None,
    });
    build_list(inner)
        .into_iter()
        .find(|a| a.id == id)
        .expect("just inserted")
}

/// A running login: the process, the marker as it was before (a re-login
/// on a signed-in home must wait for a NEW credential, not the old one), and,
/// for a login driven over stdin, that stdin and the CLI's answer to it.
pub struct CliLogin {
    child: Child,
    marker_before: Option<SystemTime>,
    /// Kept open until the login is over: an agent ends on stdin EOF.
    stdin: Option<ChildStdin>,
    /// `ANSWER_*`: how the CLI answered the last request it was sent.
    answer: Option<Arc<AtomicU8>>,
}

const ANSWER_PENDING: u8 = 0;
const ANSWER_OK: u8 = 1;
const ANSWER_ERROR: u8 = 2;

fn marker_mtime(cli: &VendorCli, home: &str) -> Option<SystemTime> {
    std::fs::metadata(Path::new(home).join(cli.signed_in_marker))
        .and_then(|m| m.modified())
        .ok()
}

/// The JSON-RPC id of the last line written to a stdin-driven login — the
/// request whose answer ends it.
fn last_request_id(cli: &VendorCli) -> Option<serde_json::Value> {
    let last = cli.login_input.last()?;
    serde_json::from_str::<serde_json::Value>(last)
        .ok()?
        .get("id")
        .cloned()
}

/// Read a stdin-driven login's stdout to its end, recording the answer to
/// request `id` (anything else — notifications, earlier responses — is
/// drained and dropped, so the CLI never blocks on a full pipe).
fn watch_answer(
    stdout: impl std::io::Read + Send + 'static,
    id: serde_json::Value,
) -> Arc<AtomicU8> {
    let answer = Arc::new(AtomicU8::new(ANSWER_PENDING));
    let seen = answer.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            if msg.get("method").is_none() && msg.get("id") == Some(&id) {
                let state = if msg.get("error").is_some() {
                    ANSWER_ERROR
                } else {
                    ANSWER_OK
                };
                seen.store(state, Ordering::SeqCst);
            }
        }
    });
    answer
}

/// FR-21: run `cli`'s own login against one account's home.
///
/// Returns as soon as the process is spawned — the browser round-trip happens
/// out of band, and the poller below publishes the refreshed list once the
/// marker lands (which is what flips the row's `signedIn`, FR-22).
pub fn spawn_cli_login(cli: &'static VendorCli, config_dir: &str) -> Result<CliLogin, AppError> {
    // Same reasoning as `spawn_codex_login` for the login-shell PATH, and the
    // facade's null stdout/stderr are the same trap that function documents
    // for a plain login: nothing reads its output, and a piped stream with no
    // reader can turn an early status line into a broken pipe that kills the
    // login before the browser round-trip finishes. A stdin-driven login's
    // stdout IS read, to its end (`watch_answer`).
    let driven = last_request_id(cli);
    let mut cmd = crate::process_util::spawn(cli.program())
        .args(cli.login_argv.iter().copied())
        .envs(cli.env.iter().copied())
        .env(cli.home_env, config_dir);
    if driven.is_some() {
        cmd = cmd.stdin(Stdio::piped()).stdout(Stdio::piped());
    }
    if let Some(home) = dirs::home_dir() {
        cmd = cmd.current_dir(home);
    }
    let marker_before = marker_mtime(cli, config_dir);
    let mut child = cmd.start().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::new(ErrorCode::SpawnFailed, cli.install_hint.to_string())
        } else {
            AppError::new(
                ErrorCode::SpawnFailed,
                format!("could not start {} login: {e}", cli.binary),
            )
        }
    })?;
    let answer = match (driven, child.stdout.take()) {
        (Some(id), Some(stdout)) => Some(watch_answer(stdout, id)),
        _ => None,
    };
    let mut stdin = child.stdin.take();
    if let Some(pipe) = stdin.as_mut() {
        for line in cli.login_input {
            if let Err(e) = writeln!(pipe, "{line}").and_then(|_| pipe.flush()) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::new(
                    ErrorCode::SpawnFailed,
                    format!("could not start {} login: {e}", cli.binary),
                ));
            }
        }
    }
    Ok(CliLogin {
        child,
        marker_before,
        stdin,
        answer,
    })
}

/// Watch for a NEW sign-in marker (and, for a stdin-driven login, the CLI's
/// answer) and republish the account list when the login lands — identical
/// shape and reasoning to `start_codex_login_poller`. `reservation` is the
/// one-interactive-login-at-a-time flag, released before any unbounded wait.
pub fn start_cli_login_poller(
    app: &AppHandle,
    cli: &'static VendorCli,
    config_dir: String,
    login: CliLogin,
    reservation: super::CodexLoginReservation,
) {
    let app = app.clone();
    std::thread::spawn(move || {
        let CliLogin {
            mut child,
            marker_before,
            stdin,
            answer,
        } = login;
        let deadline = crate::ids::now_ms() + LOGIN_TIMEOUT_SECS * 1_000;
        loop {
            std::thread::sleep(POLL);
            let answered = answer.as_ref().map(|a| a.load(Ordering::SeqCst));
            let marker = marker_mtime(cli, &config_dir);
            let fresh = marker.is_some() && marker != marker_before;
            // A driven login is in once it answered; a plain one, once its
            // marker is new. A driven login that answered an error is over.
            let signed_in = match answered {
                Some(state) => state == ANSWER_OK && marker.is_some(),
                None => fresh,
            };
            let exited =
                matches!(child.try_wait(), Ok(Some(_)) | Err(_)) || answered == Some(ANSWER_ERROR);
            let expired = crate::ids::now_ms() >= deadline;
            let step = poll_step(signed_in, exited, expired);
            if step == PollStep::Continue {
                continue;
            }
            if step == PollStep::Publish {
                publish(&app);
            }
            drop(reservation);
            match stdin {
                // A driven login only ends when told to: close its stdin, let
                // it exit, stop it if it does not.
                Some(stdin) => stop(&mut child, stdin),
                // A plain login is reaped as it always was.
                None => {
                    let _ = child.wait();
                }
            }
            return;
        }
    });
}

/// End a stdin-driven login: close its stdin, give it `SETTLE` to exit, then
/// stop it.
fn stop(child: &mut Child, stdin: ChildStdin) {
    drop(stdin);
    let deadline = std::time::Instant::now() + SETTLE;
    while std::time::Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PollStep {
    Continue,
    /// The marker landed — republish so the row flips.
    Publish,
    /// Give up: the process is gone without a credential, or time ran out.
    Stop,
}

/// One tick of the login poll — same "credential wins over liveness" ordering
/// `codex.rs::poll_step` documents, and for the same reason: `grok login`
/// exits the moment it has written `auth.json`, so the successful case is
/// routinely "credential present AND process gone" in the same tick.
fn poll_step(signed_in: bool, exited: bool, expired: bool) -> PollStep {
    if signed_in {
        return PollStep::Publish;
    }
    if exited || expired {
        return PollStep::Stop;
    }
    PollStep::Continue
}

fn publish(app: &AppHandle) {
    let Some(state) = app.try_state::<AccountState>() else {
        return;
    };
    let Ok(inner) = state.0.lock() else {
        return;
    };
    let accounts = build_list(&inner);
    drop(inner);
    emit(app, AccountEvent::List { accounts });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::testutil::inner_fixture;

    #[test]
    fn a_grok_row_is_added_with_its_kind_and_no_endpoint() {
        let mut inner = inner_fixture(&[], "default");
        let account = apply_add_cli(
            &mut inner,
            AccountKind::GrokCli,
            "acct-1".into(),
            "/tmp/grok-home".into(),
            "Personal xAI".into(),
        );
        assert_eq!(account.id, "acct-1");
        assert_eq!(account.label, "Personal xAI");
        assert_eq!(account.kind, AccountKind::GrokCli);
        assert!(account.endpoint.is_none());
        assert_eq!(inner.records.len(), 1);
        assert_eq!(inner.records[0].kind, AccountKind::GrokCli);
    }

    /// FR-22: a brand-new Grok account is NOT signed in, and says so straight
    /// away rather than waiting for a turn to fail.
    #[test]
    fn a_fresh_grok_row_reports_signed_in_false() {
        let dir = std::env::temp_dir().join("francois-grok-acct-fresh");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut inner = inner_fixture(&[], "default");
        let account = apply_add_cli(
            &mut inner,
            AccountKind::GrokCli,
            "acct-1".into(),
            dir.to_string_lossy().into_owned(),
            "Personal".into(),
        );
        assert_eq!(account.signed_in, Some(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// FR-19/FR-22: derived from the file, so it flips the moment `grok login`
    /// finishes — and would flip back if the user ran `grok logout`.
    #[test]
    fn signed_in_follows_the_auth_file_rather_than_anything_persisted() {
        let dir = std::env::temp_dir().join("francois-grok-acct-auth");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut inner = inner_fixture(&[], "default");
        apply_add_cli(
            &mut inner,
            AccountKind::GrokCli,
            "acct-1".into(),
            dir.to_string_lossy().into_owned(),
            "Personal".into(),
        );
        assert_eq!(find(&inner, "acct-1").signed_in, Some(false));

        std::fs::write(dir.join("auth.json"), r#"{"tokens":{}}"#).unwrap();
        assert_eq!(find(&inner, "acct-1").signed_in, Some(true));

        std::fs::remove_file(dir.join("auth.json")).unwrap();
        assert_eq!(find(&inner, "acct-1").signed_in, Some(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A Codex row and a Grok row must not bleed `signedIn` into each other —
    /// each is derived from its OWN `configDir`.
    #[test]
    fn codex_and_grok_rows_derive_signed_in_independently() {
        let codex_dir = std::env::temp_dir().join("francois-grok-vs-codex-codex");
        let grok_dir = std::env::temp_dir().join("francois-grok-vs-codex-grok");
        let _ = std::fs::remove_dir_all(&codex_dir);
        let _ = std::fs::remove_dir_all(&grok_dir);
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::create_dir_all(&grok_dir).unwrap();

        let mut inner = inner_fixture(&[], "default");
        apply_add_cli(
            &mut inner,
            AccountKind::CodexCli,
            "codex-1".into(),
            codex_dir.to_string_lossy().into_owned(),
            "Work".into(),
        );
        apply_add_cli(
            &mut inner,
            AccountKind::GrokCli,
            "grok-1".into(),
            grok_dir.to_string_lossy().into_owned(),
            "Personal".into(),
        );
        std::fs::write(grok_dir.join("auth.json"), "{}").unwrap();

        assert_eq!(find(&inner, "codex-1").signed_in, Some(false));
        assert_eq!(find(&inner, "grok-1").signed_in, Some(true));

        let _ = std::fs::remove_dir_all(&codex_dir);
        let _ = std::fs::remove_dir_all(&grok_dir);
    }

    fn find(inner: &AccountInner, id: &str) -> Account {
        find_in(&build_list(inner), id)
    }

    // ---------- FR-21: the login poll ----------

    #[test]
    fn a_login_that_succeeds_and_exits_in_the_same_tick_still_publishes() {
        assert_eq!(poll_step(true, true, false), PollStep::Publish);
        assert_eq!(poll_step(true, true, true), PollStep::Publish);
    }

    #[test]
    fn a_credential_always_wins_over_the_deadline() {
        assert_eq!(poll_step(true, false, true), PollStep::Publish);
    }

    #[test]
    fn a_dead_process_with_no_credential_stops_rather_than_polling_on() {
        assert_eq!(poll_step(false, true, false), PollStep::Stop);
    }

    #[test]
    fn the_deadline_stops_a_login_the_user_never_finished() {
        assert_eq!(poll_step(false, false, true), PollStep::Stop);
    }

    #[test]
    fn a_live_process_with_no_credential_yet_keeps_waiting() {
        assert_eq!(poll_step(false, false, false), PollStep::Continue);
    }

    fn find_in(list: &[Account], id: &str) -> Account {
        list.iter()
            .find(|a| a.id == id)
            .expect("row exists")
            .clone()
    }

    fn settled(answer: &AtomicU8) -> u8 {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while answer.load(Ordering::SeqCst) == ANSWER_PENDING
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(5));
        }
        answer.load(Ordering::SeqCst)
    }

    /// MP-6: a stdin-driven login is over when the CLI answers the LAST
    /// request — not an earlier response, not a notification.
    #[test]
    fn the_answer_to_the_last_request_is_what_settles_a_driven_login() {
        let out = "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\
                   {\"jsonrpc\":\"2.0\",\"method\":\"note\",\"params\":{}}\n\
                   not json\n\
                   {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":null}\n";
        let answer = watch_answer(std::io::Cursor::new(out), serde_json::json!(2));
        assert_eq!(settled(&answer), ANSWER_OK);

        let out = "{\"jsonrpc\":\"2.0\",\"id\":2,\"error\":{\"code\":-32000,\"message\":\"no\"}}\n";
        let answer = watch_answer(std::io::Cursor::new(out), serde_json::json!(2));
        assert_eq!(settled(&answer), ANSWER_ERROR);

        let out = "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n";
        let answer = watch_answer(std::io::Cursor::new(out), serde_json::json!(2));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(answer.load(Ordering::SeqCst), ANSWER_PENDING);
    }

    #[test]
    fn a_plain_login_has_no_request_to_wait_for() {
        assert_eq!(last_request_id(&crate::vendor_cli::GROK), None);
        assert_eq!(last_request_id(&crate::vendor_cli::CODEX), None);
    }

    /// A re-login on a signed-in home waits for a NEW credential: the marker's
    /// mtime before the spawn is what "new" is measured against.
    #[test]
    fn the_marker_s_mtime_tells_a_new_credential_from_the_old_one() {
        let dir = std::env::temp_dir().join(format!("francois-relogin-{}", crate::ids::uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let home = dir.to_string_lossy().into_owned();
        let cli = &crate::vendor_cli::GROK;
        assert_eq!(marker_mtime(cli, &home), None);
        std::fs::write(dir.join(cli.signed_in_marker), "{}").unwrap();
        let before = marker_mtime(cli, &home);
        assert!(before.is_some());
        assert_eq!(marker_mtime(cli, &home), before);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
