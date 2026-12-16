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

use std::io::Write;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// How long to wait for the browser round-trip before giving up on the poll.
/// Same value as the Codex poll — the browser round-trip takes about as long
/// whichever vendor's OAuth page it opens.
const LOGIN_TIMEOUT_SECS: u64 = 300;
const POLL: Duration = Duration::from_millis(500);
/// Once the marker lands, how long a login that keeps running (one driven
/// over stdin, which does not exit by itself) gets to finish writing before
/// it is stopped.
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

/// A running login: the process, and its stdin when the row writes to it
/// (kept open for the whole login — closing it would end an agent that reads
/// requests from it).
pub struct CliLogin {
    child: Child,
    stdin: Option<ChildStdin>,
}

/// FR-21: run `cli`'s own login against one account's home.
///
/// Returns as soon as the process is spawned — the browser round-trip happens
/// out of band, and the poller below publishes the refreshed list once the
/// marker lands (which is what flips the row's `signedIn`, FR-22).
pub fn spawn_cli_login(cli: &'static VendorCli, config_dir: &str) -> Result<CliLogin, AppError> {
    // Same reasoning as `spawn_codex_login` for the login-shell PATH, and the
    // facade's null stdout/stderr are the same trap that function documents:
    // nothing here reads the CLI's output, and a piped stream with no reader
    // can turn an early status line into a broken pipe that kills the login
    // before the browser round-trip finishes.
    let mut cmd = crate::process_util::spawn(cli.program())
        .args(cli.login_argv.iter().copied())
        .envs(cli.env.iter().copied())
        .env(cli.home_env, config_dir);
    if !cli.login_input.is_empty() {
        cmd = cmd.stdin(Stdio::piped());
    }
    if let Some(home) = dirs::home_dir() {
        cmd = cmd.current_dir(home);
    }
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
    Ok(CliLogin { child, stdin })
}

/// Watch for the row's sign-in marker and republish the account list when it
/// appears — identical shape and reasoning to `start_codex_login_poller`.
pub fn start_cli_login_poller(
    app: &AppHandle,
    cli: &'static VendorCli,
    config_dir: String,
    login: CliLogin,
) {
    let app = app.clone();
    std::thread::spawn(move || {
        let CliLogin { mut child, stdin } = login;
        let deadline = crate::ids::now_ms() + LOGIN_TIMEOUT_SECS * 1_000;
        loop {
            std::thread::sleep(POLL);
            let signed_in = cli.signed_in(&config_dir);
            let exited = matches!(child.try_wait(), Ok(Some(_)) | Err(_));
            let expired = crate::ids::now_ms() >= deadline;
            match poll_step(signed_in, exited, expired) {
                PollStep::Continue => continue,
                PollStep::Publish => {
                    publish(&app);
                    finish(&mut child, stdin, SETTLE);
                    return;
                }
                PollStep::Stop => {
                    finish(&mut child, stdin, Duration::ZERO);
                    return;
                }
            }
        }
    });
}

/// End a login: close its stdin, give it `grace` to exit on its own, then
/// stop it. A CLI whose login exits by itself (`grok login`) is reaped the
/// same way it always was.
fn finish(child: &mut Child, stdin: Option<ChildStdin>, grace: Duration) {
    drop(stdin);
    let deadline = std::time::Instant::now() + grace;
    while std::time::Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if matches!(child.try_wait(), Ok(None)) {
        let _ = child.kill();
    }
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

/// FR-21: a re-login must not race a still-running one. Shares the SAME
/// in-flight flag as the Codex path (`AccountState.1`) — two browser tabs for
/// two different vendor logins is exactly as confusing a UI as two for the
/// same one, and one reservation flag covers every interactive login this
/// module drives.
pub fn cli_login_in_flight(state: &AccountState) -> bool {
    state.1.load(Ordering::SeqCst)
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
}
