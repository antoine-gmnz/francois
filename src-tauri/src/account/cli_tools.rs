//! The vendor CLIs a provider's login route is driven by — is one installed on
//! this machine, and install it if not.
//!
//! **Why this is not part of an account.** A CLI is installed once per MACHINE;
//! every account on that provider shares it. Hanging "installed?" off an
//! `Account` would make five Anthropic rows carry five copies of one fact that
//! is neither per-account nor persistable — the user can `npm rm -g` between two
//! renders. So this is a probe with no state: `cli_tools` re-reads PATH on every
//! call and the answer is never cached across one.
//!
//! **Why npm, and only npm.** Francois already installs itself that way
//! (`update::UPDATE_COMMAND`), which means `update::npm_root_global` has already
//! solved finding npm — including `npm.cmd` on Windows, where `CreateProcessW`
//! will not run the shim directly. The vendors also document a `curl … | bash`
//! installer each; running one on the user's behalf would mean this app piping
//! a remote script into a shell, in three different forms across three
//! platforms, to reach the same three packages.
//!
//! MP-6 (FRAN-8): the vendor rows are `vendor_cli::ALL`, read whole — a CLI
//! added there is installable here with no edit. Installing one is the first
//! half of its route; `account_add_cli` + `account_cli_login` the rest
//! (`account_add_codex` + `account_codex_login` for Codex).

use super::{emit, AccountEvent};
use crate::ipc::AppError;
use crate::ipc::ErrorCode;
use crate::vendor_cli;
use serde::Serialize;
use serde_json::json;
use std::collections::HashSet;
use std::io::Read;
use std::sync::{Mutex, OnceLock};
use tauri::AppHandle;

/// How long a `--version` probe may take before it is killed and the tool is
/// reported installed-but-unversioned. Generous for a cold Node start, far
/// short of anything a user would read as a hang: three of these run per
/// `cli_tools` call, and the modal blocks on the response.
const VERSION_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(4000);
/// Mirrors `pi/probe.rs`'s `OUTPUT_CAP` — a `--version` banner is never
/// legitimately this large, and it bounds a runaway CLI's output in memory.
const VERSION_OUTPUT_CAP: usize = 64 * 1024;

/// How much of npm's output rides along in a failure's `detail`. Enough to carry
/// the real reason (EACCES, a 404 on the package, a registry timeout), bounded
/// so a pathological log cannot be pushed through the event channel wholesale.
const FAILURE_TAIL_BYTES: usize = 2000;

/// One row of the static catalog. Not configurable and not persisted — a new
/// entry is a code change, which is the point: an arbitrary package name
/// arriving over IPC and reaching `npm i -g` would be a command-injection
/// surface with a user-facing button on it.
#[derive(Clone, Copy)]
struct CliToolSpec {
    id: &'static str,
    bin: &'static str,
    npm_package: &'static str,
    docs_url: &'static str,
    /// MP-4 (FRAN-6): the descriptor fields the Accounts modal displays — see
    /// the mirrored `CliToolStatus` fields in contract/multi-account.ts.
    name: &'static str,
    install_hint: &'static str,
    needs_first_login: bool,
    login_action_label: &'static str,
}

const CLAUDE: CliToolSpec = CliToolSpec {
    id: "claude",
    bin: "claude",
    npm_package: "@anthropic-ai/claude-code",
    docs_url: "https://docs.claude.com/en/docs/claude-code/overview",
    name: "Claude Code",
    install_hint: "could not start claude — install it with `npm i -g @anthropic-ai/claude-code`, then sign in from the Accounts modal",
    // A Claude account is minted by its own login, so it never exists
    // signed-out; its cards only ever renew a credential.
    needs_first_login: false,
    login_action_label: "Re-login",
};

/// A vendor CLI's row, read whole off `vendor_cli` (MP-6): its id is its
/// binary, and an account on it is created signed-out, so its first action
/// is *Sign in*.
const fn vendor_row(cli: &'static vendor_cli::VendorCli) -> CliToolSpec {
    CliToolSpec {
        id: cli.binary,
        bin: cli.binary,
        npm_package: cli.npm_package,
        docs_url: cli.docs_url,
        name: cli.name,
        install_hint: cli.install_hint,
        needs_first_login: true,
        login_action_label: "Sign in",
    }
}

/// The catalog: `claude`, then every vendor CLI in `vendor_cli::ALL` order.
fn tools() -> Vec<CliToolSpec> {
    std::iter::once(CLAUDE)
        .chain(vendor_cli::ALL.iter().map(|cli| vendor_row(cli)))
        .collect()
}

fn spec(id: &str) -> Option<CliToolSpec> {
    tools().into_iter().find(|t| t.id == id)
}

/// Mirrors `CliToolStatus` in contract/multi-account.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CliToolStatus {
    pub(crate) id: String,
    pub(crate) bin: String,
    pub(crate) installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) program: Option<String>,
    #[serde(rename = "npmPackage")]
    pub(crate) npm_package: String,
    #[serde(rename = "docsUrl")]
    pub(crate) docs_url: String,
    pub(crate) name: String,
    #[serde(rename = "installHint")]
    pub(crate) install_hint: String,
    #[serde(rename = "needsFirstLogin")]
    pub(crate) needs_first_login: bool,
    #[serde(rename = "loginActionLabel")]
    pub(crate) login_action_label: String,
}

/// Which tools have an `npm i -g` running right now. Guards the button against
/// a double-click and two installs against writing the same global prefix at
/// once; per-tool rather than global, so installing `grok` never blocks
/// installing `codex`.
fn in_flight() -> &'static Mutex<HashSet<String>> {
    static IN_FLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    IN_FLIGHT.get_or_init(|| Mutex::new(HashSet::new()))
}

#[cfg_attr(not(test), allow(dead_code))] // only the unit tests read the set back
fn install_in_flight(id: &str) -> bool {
    in_flight()
        .lock()
        .map(|set| set.contains(id))
        .unwrap_or(false)
}

fn claim_install(id: &str) -> bool {
    in_flight()
        .lock()
        .map(|mut set| set.insert(id.to_string()))
        .unwrap_or(false)
}

fn release_install(id: &str) {
    if let Ok(mut set) = in_flight().lock() {
        set.remove(id);
    }
}

/// Probe every catalog row. Sequential rather than threaded: the version
/// probes are the only slow part and they are bounded, so a few at 4s worst
/// case beats the join machinery — and the common case is sub-100ms answers.
pub fn probe_all() -> Vec<CliToolStatus> {
    tools().iter().map(probe).collect()
}

fn probe(spec: &CliToolSpec) -> CliToolStatus {
    let program = crate::process_util::resolve_program(spec.bin);
    let version = program.as_deref().and_then(probe_version);
    CliToolStatus {
        id: spec.id.to_string(),
        bin: spec.bin.to_string(),
        installed: program.is_some(),
        version,
        program: program.map(|p| p.to_string_lossy().into_owned()),
        npm_package: spec.npm_package.to_string(),
        docs_url: spec.docs_url.to_string(),
        name: spec.name.to_string(),
        install_hint: spec.install_hint.to_string(),
        needs_first_login: spec.needs_first_login,
        login_action_label: spec.login_action_label.to_string(),
    }
}

/// `<program> --version`, first line, bounded by `VERSION_TIMEOUT`.
///
/// A timeout returns `None` and the tool still reports `installed: true` — the
/// executable is on PATH, and a CLI that is slow to print a banner (or that
/// decides to check for its own update first) has not stopped being installed.
///
/// Routed through `process_util::CommandBuilder::run_bounded` (shared with
/// `pi/probe.rs`'s identically-shaped probe) rather than reading stdout only
/// after `try_wait` reports exit: a CLI that writes past the OS pipe buffer
/// before it exits would otherwise deadlock — it blocks on `write`, never
/// exits, and `VERSION_TIMEOUT` elapses for nothing.
fn probe_version(program: &std::path::Path) -> Option<String> {
    // The facade's null stdin is load-bearing here: `grok` with no arguments is
    // a TUI, and a CLI that mis-parses the flag would otherwise sit waiting on a
    // terminal that will never answer.
    let run = crate::process_util::spawn(program)
        .arg("--version")
        .run_bounded(VERSION_TIMEOUT, VERSION_OUTPUT_CAP);
    if run.timed_out || run.spawn_failed {
        return None;
    }
    let out = String::from_utf8_lossy(&run.stdout).into_owned();
    first_version_line(&out)
}

/// The pure half: pick the line a user would recognise as a version out of
/// whatever the CLI printed. Leading blank lines and banner padding are common
/// enough to be worth skipping rather than reporting as an empty version.
pub fn first_version_line(output: &str) -> Option<String> {
    output
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| l.chars().take(80).collect())
}

/// Start `npm i -g <package>` for one tool, streaming its merged output onto
/// `francois://account/event` and re-probing when it exits.
///
/// Returns once the child is SPAWNED. A global install routinely takes tens of
/// seconds, and blocking the command would freeze the modal for all of it — the
/// same trade `account_codex_login` makes with the browser round-trip.
pub fn start_install(app: &AppHandle, id: &str) -> Result<(), AppError> {
    let Some(spec) = spec(id) else {
        return Err(error(
            ErrorCode::InvalidInput,
            format!("unknown CLI tool '{id}'"),
        ));
    };
    if !claim_install(spec.id) {
        return Err(error(
            ErrorCode::InvalidInput,
            format!("an install of {} is already running", spec.bin),
        ));
    }

    match spawn_npm_install(spec.npm_package) {
        Ok(child) => {
            watch_install(app.clone(), spec.id, child);
            Ok(())
        }
        Err(e) => {
            release_install(spec.id);
            Err(e)
        }
    }
}

/// `npm i -g <package>`, output merged into one pipe.
///
/// npm is invoked through `npm_program()` rather than by bare name for
/// the reason `process_util::cli_program` documents: npm ships as `npm.cmd` on Windows and
/// bare `npm` fails with `NotFound` there even though it works in every shell.
fn spawn_npm_install(package: &str) -> Result<std::process::Child, AppError> {
    let Some(npm) = npm_program() else {
        return Err(error(
            ErrorCode::CliInstallUnavailable,
            "npm could not be found on PATH, so Francois cannot install this CLI. \
             Install Node.js (which ships npm), or install the CLI yourself.",
        ));
    };

    // `--no-fund --no-audit`: neither produces anything the user can act on
    // here, and both add seconds and noise to the stream this UI renders.
    // Piped output on BOTH streams because npm splits progress and warnings
    // across them and the user needs one readable transcript; the facade's null
    // stdin turns any prompt into an immediate EOF rather than a hang.
    let mut cmd = crate::process_util::spawn(npm)
        .args(["install", "--global", "--no-fund", "--no-audit", package])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if let Some(home) = dirs::home_dir() {
        cmd = cmd.current_dir(home);
    }
    cmd.start()
        .map_err(|e| error(ErrorCode::SpawnFailed, format!("could not start npm: {e}")))
}

/// npm's executable, Windows shim included. Deliberately not `update`'s
/// `npm_root_global` — that answers "where does npm install globally", which
/// needs a full `npm root -g` round trip this path has no use for.
fn npm_program() -> Option<std::ffi::OsString> {
    crate::process_util::resolve_program("npm").map(Into::into)
}

/// Pump both pipes onto the event channel, then re-probe and publish the
/// outcome. One thread per stream plus the waiter, because a single-threaded
/// read of stdout would block while stderr fills its buffer and deadlock the
/// child — the classic pipe deadlock, and npm writes to both.
fn watch_install(app: AppHandle, id: &'static str, mut child: std::process::Child) {
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let tail = std::sync::Arc::new(Mutex::new(String::new()));

    let mut pumps = Vec::new();
    for stream in [
        stdout.map(|s| Box::new(s) as Box<dyn Read + Send>),
        stderr.map(|s| Box::new(s) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let app = app.clone();
        let tail = tail.clone();
        pumps.push(std::thread::spawn(move || pump(&app, id, stream, &tail)));
    }

    std::thread::spawn(move || {
        let status = child.wait();
        // Join AFTER the wait, so no output written just before exit is lost
        // between the last read and the done event the UI treats as terminal.
        for pump in pumps {
            let _ = pump.join();
        }
        release_install(id);

        let tools = probe_all();
        let installed = tools.iter().any(|t| t.id == id && t.installed);
        let error = match status {
            // FR-note: npm's exit code is not the last word. An install that
            // reports failure while the binary IS now on PATH (a postinstall
            // warning surfacing as non-zero) must not tell the user it failed,
            // and the re-probe is what settles it.
            Ok(s) if s.success() || installed => None,
            Ok(s) => Some(install_failure(s.code(), &tail)),
            Err(e) => Some(error(
                ErrorCode::CliInstallFailed,
                format!("npm did not finish: {e}"),
            )),
        };
        emit(
            &app,
            AccountEvent::CliInstallDone {
                tool: id.to_string(),
                tools,
                error,
            },
        );
    });
}

fn pump(app: &AppHandle, id: &'static str, mut stream: Box<dyn Read + Send>, tail: &Mutex<String>) {
    let mut buf = [0u8; 4096];
    loop {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                if let Ok(mut tail) = tail.lock() {
                    tail.push_str(&chunk);
                    // Bounded from the FRONT: a failure's cause is at the end.
                    // Trimmed on a char boundary so the tail stays valid UTF-8.
                    if tail.len() > FAILURE_TAIL_BYTES {
                        let cut = tail.len() - FAILURE_TAIL_BYTES;
                        let cut = (cut..tail.len())
                            .find(|i| tail.is_char_boundary(*i))
                            .unwrap_or(tail.len());
                        *tail = tail[cut..].to_string();
                    }
                }
                emit(
                    app,
                    AccountEvent::CliInstallOutput {
                        tool: id.to_string(),
                        data: chunk,
                    },
                );
            }
        }
    }
}

fn install_failure(code: Option<i32>, tail: &Mutex<String>) -> AppError {
    let tail = tail.lock().map(|t| t.clone()).unwrap_or_default();
    AppError {
        code: ErrorCode::CliInstallFailed,
        message: match code {
            Some(c) => format!("npm exited with code {c}"),
            None => "npm was terminated before it finished".into(),
        },
        detail: Some(json!({ "code": code, "tail": tail.trim_end() })),

        runtime_failure: None,
    }
}

fn error(code: ErrorCode, message: impl Into<String>) -> AppError {
    AppError {
        code,
        message: message.into(),
        detail: None,

        runtime_failure: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The catalog is the whole trust boundary: `start_install` will only ever
    /// pass one of THESE package names to npm, and an id off this list is
    /// refused before a process exists. MP-6: `claude`, then exactly the
    /// vendor CLIs `vendor_cli::ALL` lists, in its order.
    #[test]
    fn the_catalog_is_claude_then_every_vendor_cli() {
        let ids: Vec<&str> = tools().iter().map(|t| t.id).collect();
        let mut expected = vec!["claude"];
        expected.extend(vendor_cli::ALL.iter().map(|c| c.binary));
        assert_eq!(ids, expected);
        assert_eq!(
            spec("claude").unwrap().npm_package,
            "@anthropic-ai/claude-code"
        );
        assert_eq!(spec("codex").unwrap().npm_package, "@openai/codex");
        assert_eq!(spec("grok").unwrap().npm_package, "@xai-official/grok");
        assert!(spec("grok--; rm -rf /").is_none());
    }

    /// MP-4 (FRAN-6): the displayable half of each descriptor. The vendor rows
    /// are read whole off `vendor_cli`, so the Accounts modal and the spawn
    /// error can never disagree about the binary or the install hint.
    #[test]
    fn the_catalog_carries_the_displayable_descriptor() {
        for cli in vendor_cli::ALL {
            let row = spec(cli.binary).unwrap();
            assert_eq!(row.bin, cli.binary);
            assert_eq!(row.install_hint, cli.install_hint);
            assert_eq!(row.name, cli.name);
            // A vendor-CLI account is created signed-out (`signedIn: false`).
            assert_eq!(
                (row.needs_first_login, row.login_action_label),
                (true, "Sign in")
            );
        }
        assert_eq!(spec("codex").unwrap().name, "Codex");
        assert_eq!(spec("grok").unwrap().name, "Grok");
        // A Claude account is minted by its own login, so it never is.
        let claude = spec("claude").unwrap();
        assert_eq!(
            (claude.needs_first_login, claude.login_action_label),
            (false, "Re-login")
        );
        for tool in tools() {
            assert!(tool.install_hint.contains(tool.npm_package), "{}", tool.id);
        }
    }

    /// A probe answers for all three whether or not any is installed — the
    /// modal renders a row per tool and a missing entry would render nothing.
    #[test]
    fn a_probe_answers_for_every_tool_and_agrees_with_itself() {
        let tools = probe_all();
        assert_eq!(tools.len(), super::tools().len());
        for tool in &tools {
            // `program` is present exactly when installed — the UI keys its
            // "where is it" line off that and must never show a path for a CLI
            // it just said was missing.
            assert_eq!(tool.installed, tool.program.is_some(), "{}", tool.id);
            assert!(!tool.npm_package.is_empty());
            if !tool.installed {
                assert!(tool.version.is_none(), "{}", tool.id);
            }
        }
    }

    #[test]
    fn a_status_serializes_under_the_contract_field_names() {
        let json = serde_json::to_value(CliToolStatus {
            id: "grok".into(),
            bin: "grok".into(),
            installed: false,
            version: None,
            program: None,
            npm_package: "@xai-official/grok".into(),
            docs_url: "https://docs.x.ai/build/overview".into(),
            name: "Grok".into(),
            install_hint: "install grok".into(),
            needs_first_login: true,
            login_action_label: "Sign in".into(),
        })
        .unwrap();
        assert_eq!(json["id"], "grok");
        assert_eq!(json["name"], "Grok");
        assert_eq!(json["installHint"], "install grok");
        assert_eq!(json["needsFirstLogin"], true);
        assert_eq!(json["loginActionLabel"], "Sign in");
        assert_eq!(json["installed"], false);
        assert_eq!(json["npmPackage"], "@xai-official/grok");
        // Absent, not null: `version?`/`program?` are optional in the contract,
        // and a null would typecheck as `string | undefined` nowhere.
        assert!(json.get("version").is_none());
        assert!(json.get("program").is_none());
    }

    #[test]
    fn the_install_events_serialize_under_their_contract_tags() {
        let out = serde_json::to_value(AccountEvent::CliInstallOutput {
            tool: "codex".into(),
            data: "added 1 package\n".into(),
        })
        .unwrap();
        assert_eq!(out["type"], "cli.install.output");
        assert_eq!(out["tool"], "codex");
        assert_eq!(out["data"], "added 1 package\n");

        let done = serde_json::to_value(AccountEvent::CliInstallDone {
            tool: "claude".into(),
            tools: vec![],
            error: None,
        })
        .unwrap();
        assert_eq!(done["type"], "cli.install.done");
        // Success is the ABSENCE of `error`, which is what the frontend branches
        // on — a null here would read as a failure with no message.
        assert!(done.get("error").is_none());
    }

    #[test]
    fn a_version_line_is_the_first_non_blank_one_bounded() {
        assert_eq!(
            first_version_line("\n\n1.2.3\nextra\n").as_deref(),
            Some("1.2.3")
        );
        assert_eq!(
            first_version_line("  grok 1.0.4  ").as_deref(),
            Some("grok 1.0.4")
        );
        assert_eq!(first_version_line("   \n  \n"), None);
        assert_eq!(first_version_line(""), None);
        assert_eq!(first_version_line(&"v".repeat(500)).unwrap().len(), 80);
    }

    /// Multi-byte output must not panic the tail trimmer — npm prints box glyphs
    /// in its update notice, and a naive byte slice would split one.
    #[test]
    fn the_failure_tail_trims_on_a_char_boundary() {
        let tail = Mutex::new(String::new());
        let chunk = "╭─ npm warn ─╮\n".repeat(400);
        {
            let mut t = tail.lock().unwrap();
            t.push_str(&chunk);
            if t.len() > FAILURE_TAIL_BYTES {
                let cut = t.len() - FAILURE_TAIL_BYTES;
                let cut = (cut..t.len()).find(|i| t.is_char_boundary(*i)).unwrap();
                *t = t[cut..].to_string();
            }
        }
        let err = install_failure(Some(1), &tail);
        assert_eq!(err.code, ErrorCode::CliInstallFailed);
        assert_eq!(err.message, "npm exited with code 1");
        let detail = err.detail.unwrap();
        assert_eq!(detail["code"], 1);
        assert!(detail["tail"].as_str().unwrap().len() <= FAILURE_TAIL_BYTES);
    }

    /// Nothing is in flight until an install claims it, and a claim is released
    /// — otherwise the button would stay disabled for the rest of the run.
    #[test]
    fn an_install_claim_is_exclusive_and_released() {
        let id = "test-tool-claim";
        assert!(!install_in_flight(id));
        assert!(claim_install(id));
        assert!(install_in_flight(id));
        assert!(!claim_install(id), "a second claim is refused");
        release_install(id);
        assert!(!install_in_flight(id));
    }
}
