//! cohorte-native-v4 FR-2: every `cohorte` child the integration spawns.
//!
//! Argv only, never a shell. The binary is resolved through `process_util`
//! (login-shell PATH), `cwd` is the root, stdin is closed, and the run is
//! bounded in time and in bytes. The *plan* (argv + env edits) is built by pure
//! functions so the spawn contract is testable without a `cohorte` on PATH.

use crate::ipc::{AppError, ErrorCode};
use crate::{process_util, wsl};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub const FLOW_TIMEOUT: Duration = Duration::from_secs(10);
pub const REPORT_TIMEOUT: Duration = Duration::from_secs(30);
pub const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
/// stdout cap (FR-2). Reaching it reads as "over" — a document that exactly fills
/// the cap is indistinguishable from a truncated one, so it is refused too.
pub const OUTPUT_CAP: usize = 4 * 1024 * 1024;
pub const STDERR_KEEP: usize = 2048;
pub const BIN: &str = "cohorte";
/// What the distro's `bash` exits with when `exec "$@"` finds no `cohorte`.
const SHELL_NOT_FOUND: i32 = 127;

/// The env var Cohorte uses to mark "an agent of a cohorte run": its presence
/// makes every moving verb refuse (exit 5). It must never reach a spawn of ours
/// even if Francois itself was launched from inside a run (FR-2).
pub const RUN_ID_VAR: &str = "COHORTE_RUN_ID";
pub const CONFIG_DIR_VAR: &str = "CLAUDE_CONFIG_DIR";

/// One planned spawn: what to run and with which environment edits.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub argv: Vec<String>,
    pub cwd: Option<PathBuf>,
    /// FR-9: `Some(dir)` sets `CLAUDE_CONFIG_DIR`; `None` REMOVES it (an
    /// inherited value must not leak a different account's state).
    pub config_dir: Option<String>,
    pub timeout: Duration,
    /// §7: `Some(prefix)` runs `wsl.exe <prefix> <argv…>` inside the root's
    /// distro (see `Target`); `None` runs the Windows/native `cohorte`.
    pub wsl: Option<Vec<String>>,
}

/// §7 "WSL project": where a spawn for `root` runs. A WSL UNC root (the
/// `shell/` rule: `wsl::is_wsl_unc_path`) runs inside the distro its path
/// names, with the root translated to its Linux form everywhere it is passed;
/// any other root runs natively with `cwd = root`, byte-identical to before.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    /// The root as `cohorte` must see it (`--project`, the positional root).
    pub root_arg: String,
    /// Native only — `wsl.exe` positions itself with `--cd`.
    pub cwd: Option<PathBuf>,
    /// `wsl.exe` argv up to and including `cohorte`: `-d <distro> --cd <linux>
    /// --exec bash -lc <WSL_EXEC> _ cohorte`. `--exec`, never `--`: the latter
    /// hands the line to the distro's shell, which would re-parse user text.
    pub wsl: Option<Vec<String>>,
}

pub fn target(root: &str) -> Target {
    match wsl::wsl_unc_to_linux(root) {
        Some((distro, linux)) => Target {
            wsl: Some(
                [
                    "-d",
                    &distro,
                    "--cd",
                    &linux,
                    "--exec",
                    "bash",
                    "-lc",
                    wsl::WSL_EXEC,
                    "_",
                    BIN,
                ]
                .iter()
                .map(|s| s.to_string())
                .collect(),
            ),
            root_arg: linux,
            cwd: None,
        },
        None => Target {
            root_arg: root.to_string(),
            cwd: Some(PathBuf::from(root)),
            wsl: None,
        },
    }
}

/// `wsl.exe` on PATH (it lives in System32), or the bare name.
pub fn wsl_program() -> PathBuf {
    process_util::resolve_program("wsl").unwrap_or_else(|| PathBuf::from("wsl.exe"))
}

/// The `WSLENV` a WSL spawn needs: an account's `CLAUDE_CONFIG_DIR` only
/// crosses `wsl.exe` when listed (`/up` translates the Windows path), merged
/// into the inherited list with `extra` (the PTY's `TERM/u`).
pub fn wsl_env(existing: Option<&str>, config_dir: bool, extra: &[&str]) -> String {
    let mut entries: Vec<&str> = extra.to_vec();
    if config_dir {
        entries.push("CLAUDE_CONFIG_DIR/up");
    }
    wsl::merge_wsl_env(existing, &entries)
}

impl Plan {
    /// A flow verb: `<args…> --json --no-interactive --project <root>`.
    pub fn flow(root: &str, args: Vec<String>, config_dir: Option<String>) -> Plan {
        let t = target(root);
        let mut argv = args;
        argv.extend(
            ["--json", "--no-interactive", "--project", &t.root_arg]
                .iter()
                .map(|s| s.to_string()),
        );
        Plan {
            argv,
            cwd: t.cwd,
            config_dir,
            timeout: FLOW_TIMEOUT,
            wsl: t.wsl,
        }
    }

    /// `doctor` / `metrics`: the root is POSITIONAL, the days flag is `--days=N`,
    /// and neither verb knows `--no-interactive` or `--project` (verified
    /// against the real CLI: "unknown flag").
    pub fn report(root: &str, verb: &str, extra: &[&str], config_dir: Option<String>) -> Plan {
        let t = target(root);
        let mut argv = vec![verb.to_string(), t.root_arg, "--json".to_string()];
        argv.extend(extra.iter().map(|s| s.to_string()));
        Plan {
            argv,
            cwd: t.cwd,
            config_dir,
            timeout: REPORT_TIMEOUT,
            wsl: t.wsl,
        }
    }

    /// `cohorte version` (FR-5) where `root`'s spawns run: a WSL root probes
    /// the distro's `cohorte` through `wsl.exe` (§7), any other root the native
    /// one, from no particular cwd.
    pub fn version_for(root: &str) -> Plan {
        Plan {
            argv: vec!["version".to_string()],
            cwd: None,
            config_dir: None,
            timeout: VERSION_TIMEOUT,
            wsl: target(root).wsl,
        }
    }

    /// The argv the spawned program receives: the WSL prefix, if any, then
    /// the verb's own.
    pub fn spawn_args(&self) -> Vec<String> {
        self.wsl
            .iter()
            .flatten()
            .chain(&self.argv)
            .cloned()
            .collect()
    }
}

/// The two edits `apply_env` makes, so the policy is testable without building a
/// bare `Command` (the quality gate allows none outside `process_util`).
pub trait EnvEdit {
    fn set(&mut self, key: &str, val: &str);
    fn remove(&mut self, key: &str);
}

impl EnvEdit for Command {
    fn set(&mut self, key: &str, val: &str) {
        self.env(key, val);
    }
    fn remove(&mut self, key: &str) {
        self.env_remove(key);
    }
}

/// The env edits of FR-2/FR-9, applied to the built `Command` by `run_program`.
/// Under WSL (§7) the account dir also needs its `WSLENV` entry to cross.
pub fn apply_env(cmd: &mut impl EnvEdit, config_dir: Option<&str>, wsl: bool) {
    cmd.remove(RUN_ID_VAR);
    match config_dir {
        Some(dir) => cmd.set(CONFIG_DIR_VAR, dir),
        None => cmd.remove(CONFIG_DIR_VAR),
    }
    if wsl && config_dir.is_some() {
        let existing = std::env::var("WSLENV").ok();
        cmd.set("WSLENV", &wsl_env(existing.as_deref(), true, &[]));
    }
}

pub struct Output {
    pub exit: i32,
    pub stdout: String,
    /// Sanitised and bounded (≤ 2 KiB) — safe to put in an error detail.
    pub stderr: String,
}

/// `cohorte` on the login-shell PATH, or `COHORTE_CLI_MISSING`.
pub fn program() -> Result<PathBuf, AppError> {
    process_util::resolve_program(BIN).ok_or_else(missing)
}

fn missing() -> AppError {
    AppError::new(
        ErrorCode::CohorteCliMissing,
        "The `cohorte` CLI is not installed (npm i -g @plica/cohorte && cohorte install).",
    )
}

pub fn run(plan: &Plan) -> Result<Output, AppError> {
    // §7: a WSL root's `cohorte` lives in the distro — the Windows one is
    // neither needed nor used, and `wsl.exe` is never a batch shim.
    if plan.wsl.is_some() {
        return run_program(&wsl_program(), plan);
    }
    let (program, plan) = adapt_for_shim(program()?, plan, process_util::resolve_program("node"));
    run_program(&program, &plan)
}

fn is_batch(program: &Path) -> bool {
    program
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
}

/// An npm-installed `cohorte` on Windows is a `.cmd` shim, and Rust refuses a
/// CR/LF inside an argument to a batch target (a `cmd.exe` injection guard) —
/// which would make every multi-line `--note` / `--need` (FR-12 keeps `\n`)
/// fail. Such a call runs the package's own entry point under `node` instead,
/// which is exactly what the shim does. With no resolvable entry point the
/// newlines are flattened to spaces rather than failing the user's action.
pub fn adapt_for_shim(program: PathBuf, plan: &Plan, node: Option<PathBuf>) -> (PathBuf, Plan) {
    let multiline = plan.argv.iter().any(|a| a.contains(['\r', '\n']));
    if !(cfg!(windows) && multiline && is_batch(&program)) || plan.wsl.is_some() {
        return (program, plan.clone());
    }
    let entry = program
        .parent()
        .map(|d| {
            d.join("node_modules")
                .join("@plica")
                .join("cohorte")
                .join("bin")
                .join("cli.js")
        })
        .filter(|p| p.is_file());
    let mut plan = plan.clone();
    match (node, entry) {
        (Some(node), Some(entry)) => {
            plan.argv.insert(0, entry.to_string_lossy().into_owned());
            (node, plan)
        }
        _ => {
            for a in &mut plan.argv {
                *a = a.replace(['\r', '\n'], " ");
            }
            (program, plan)
        }
    }
}

/// `run` against an explicit program — the seam the tests use.
pub fn run_program(program: &Path, plan: &Plan) -> Result<Output, AppError> {
    let mut b = process_util::spawn(program).args(plan.spawn_args());
    if let Some(cwd) = &plan.cwd {
        b = b.current_dir(cwd);
    }
    let config_dir = plan.config_dir.clone();
    let in_wsl = plan.wsl.is_some();
    b = b.configure(move |c| apply_env(c, config_dir.as_deref(), in_wsl));
    let run = b.run_bounded(plan.timeout, OUTPUT_CAP);
    if run.spawn_failed {
        // The binary was resolved from PATH a moment ago, so a failed spawn of an
        // existing file is not "not installed".
        return Err(if program.is_file() {
            AppError::new(
                ErrorCode::CohorteCliFailed,
                "`cohorte` could not be started.",
            )
        } else {
            missing()
        });
    }
    if run.timed_out {
        return Err(AppError::with_detail(
            ErrorCode::CohorteCliTimeout,
            format!(
                "`cohorte {}` did not answer within {} s and was stopped.",
                plan.argv.first().map(String::as_str).unwrap_or(""),
                plan.timeout.as_secs()
            ),
            json!({ "timeoutMs": plan.timeout.as_millis() as u64 }),
        ));
    }
    if run.stdout.len() >= OUTPUT_CAP {
        return Err(AppError::new(
            ErrorCode::CohorteOutputInvalid,
            "`cohorte` printed more than 4 MiB; the output was discarded.",
        ));
    }
    let Some(code) = run.status.and_then(|s| s.code()) else {
        return Err(AppError::new(
            ErrorCode::CohorteCliFailed,
            "`cohorte` was terminated by a signal.",
        ));
    };
    if missing_in_distro(code, in_wsl) {
        return Err(missing());
    }
    Ok(Output {
        exit: code,
        stdout: String::from_utf8_lossy(&run.stdout).into_owned(),
        // wsl.exe reports its OWN failures in UTF-16LE.
        stderr: if in_wsl {
            sanitize_stderr(wsl::decode_wsl_output(&run.stderr).as_bytes())
        } else {
            sanitize_stderr(&run.stderr)
        },
    })
}

/// §7: under WSL there is no PATH lookup on our side — the distro's shell
/// does it, and reports a missing `cohorte` as exit 127. Natively, 127 is
/// whatever `cohorte` itself meant by it.
fn missing_in_distro(code: i32, in_wsl: bool) -> bool {
    in_wsl && code == SHELL_NOT_FOUND
}

/// FR-2: stderr is kept for error detail only — control characters (ANSI
/// escapes included) are dropped and the text cut to `STDERR_KEEP` bytes.
pub fn sanitize_stderr(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len().min(STDERR_KEEP));
    for c in text.chars() {
        if c.is_control() && c != '\n' {
            continue;
        }
        if out.len() + c.len_utf8() > STDERR_KEEP {
            break;
        }
        out.push(c);
    }
    out.trim().to_string()
}

/// FR-13 / `COHORTE_CLI_FAILED {exitCode, stderr}`.
pub fn failed(exit: i32, stderr: &str) -> AppError {
    failed_with(exit, stderr, None)
}

/// `failed`, with the message a `cohorte.error/1` document on stdout gave
/// preferred over stderr's first line — the document is the
/// structured form of the same text, without the `error:` prefix. stderr stays
/// in the detail either way.
pub fn failed_with(exit: i32, stderr: &str, message: Option<&str>) -> AppError {
    let message = match message.map(str::trim).filter(|m| !m.is_empty()) {
        Some(m) => m.to_string(),
        None if stderr.is_empty() => format!("`cohorte` exited with code {exit}."),
        None => stderr.lines().next().unwrap_or("").to_string(),
    };
    AppError::with_detail(
        ErrorCode::CohorteCliFailed,
        message,
        json!({ "exitCode": exit, "stderr": stderr }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Recorder(Vec<(String, Option<String>)>);
    impl EnvEdit for Recorder {
        fn set(&mut self, key: &str, val: &str) {
            self.0.push((key.into(), Some(val.into())));
        }
        fn remove(&mut self, key: &str) {
            self.0.push((key.into(), None));
        }
    }

    #[test]
    fn a_multiline_argument_never_reaches_a_batch_shim_as_is() {
        let tmp = std::env::temp_dir().join(format!("francois-shim-{}", crate::ids::uuid()));
        let pkg = tmp
            .join("node_modules")
            .join("@plica")
            .join("cohorte")
            .join("bin");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::write(pkg.join("cli.js"), "").unwrap();
        let shim = tmp.join("cohorte.cmd");
        let node = PathBuf::from("node.exe");
        let plan = Plan::flow(
            "/r",
            vec!["lead".into(), "T-1".into(), "--note".into(), "a\nb".into()],
            None,
        );
        let (prog, adapted) = adapt_for_shim(shim.clone(), &plan, Some(node.clone()));
        if cfg!(windows) {
            assert_eq!(prog, node);
            assert!(adapted.argv[0].ends_with("cli.js"));
            assert!(
                adapted.argv.contains(&"a\nb".to_string()),
                "the newline is kept"
            );
            // no entry point: flattened instead of failing
            let (prog, flat) =
                adapt_for_shim(tmp.join("nope").join("cohorte.cmd"), &plan, Some(node));
            assert!(is_batch(&prog));
            assert!(flat.argv.contains(&"a b".to_string()));
        } else {
            assert_eq!(prog, shim);
            assert_eq!(adapted, plan);
        }
        // a single-line call is never rewritten
        let one = Plan::flow("/r", vec!["take".into(), "T-1".into()], None);
        assert_eq!(adapt_for_shim(shim.clone(), &one, None), (shim, one));
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn a_flow_plan_is_argv_only_and_carries_the_three_flags() {
        let p = Plan::flow("/r", vec!["take".into(), "T-1".into()], None);
        assert_eq!(
            p.argv,
            [
                "take",
                "T-1",
                "--json",
                "--no-interactive",
                "--project",
                "/r"
            ]
        );
        assert_eq!(p.cwd, Some(PathBuf::from("/r")));
        assert_eq!(p.timeout, FLOW_TIMEOUT);
    }

    #[test]
    fn a_report_plan_uses_the_positional_root_and_never_the_rejected_flags() {
        let p = Plan::report("/r", "metrics", &["--days=30"], None);
        assert_eq!(p.argv, ["metrics", "/r", "--json", "--days=30"]);
        assert!(!p
            .argv
            .iter()
            .any(|a| a == "--no-interactive" || a == "--project"));
        assert_eq!(p.timeout, REPORT_TIMEOUT);
    }

    #[test]
    fn the_built_command_drops_the_run_id_and_sets_the_account_dir() {
        let mut cmd = Recorder::default();
        apply_env(&mut cmd, Some("/acct"), false);
        let e = cmd.0;
        assert!(
            e.contains(&(RUN_ID_VAR.to_string(), None)),
            "run id removed"
        );
        assert!(e.contains(&(CONFIG_DIR_VAR.to_string(), Some("/acct".to_string()))));
    }

    #[test]
    fn a_null_config_dir_removes_the_variable_rather_than_inheriting_it() {
        let mut cmd = Recorder::default();
        apply_env(&mut cmd, None, false);
        assert!(cmd.0.contains(&(CONFIG_DIR_VAR.to_string(), None)));
        // …and under WSL there is nothing to forward either.
        let mut cmd = Recorder::default();
        apply_env(&mut cmd, None, true);
        assert!(!cmd.0.iter().any(|(k, _)| k == "WSLENV"));
    }

    const WSL_ROOT: &str = "\\\\wsl$\\Ubuntu\\home\\u\\api";

    #[test]
    fn a_wsl_root_runs_inside_its_distro_with_the_root_translated() {
        let p = Plan::flow(WSL_ROOT, vec!["take".into(), "T-1".into()], None);
        assert_eq!(p.cwd, None, "wsl.exe positions itself with --cd");
        assert_eq!(
            p.spawn_args(),
            [
                "-d",
                "Ubuntu",
                "--cd",
                "/home/u/api",
                "--exec",
                "bash",
                "-lc",
                wsl::WSL_EXEC,
                "_",
                "cohorte",
                "take",
                "T-1",
                "--json",
                "--no-interactive",
                "--project",
                "/home/u/api"
            ]
        );
        let r = Plan::report(WSL_ROOT, "metrics", &["--days=30"], None);
        assert_eq!(r.argv, ["metrics", "/home/u/api", "--json", "--days=30"]);
        assert!(r
            .spawn_args()
            .starts_with(&["-d".to_string(), "Ubuntu".to_string()]));
        // A native root is untouched.
        let n = Plan::flow("/r", vec!["take".into()], None);
        assert_eq!(n.wsl, None);
        assert_eq!(n.spawn_args(), n.argv);
    }

    #[test]
    fn user_text_stays_one_argv_element_through_wsl() {
        let p = Plan::flow(
            WSL_ROOT,
            vec!["lead".into(), "T-1".into(), "--note=$(id); `x`".into()],
            None,
        );
        let args = p.spawn_args();
        assert!(args.contains(&"--note=$(id); `x`".to_string()));
        // `--exec`, never `--` (which re-parses the line in the distro's shell).
        assert!(args.contains(&"--exec".to_string()));
        assert!(!args.contains(&"--".to_string()));
        // a multi-line note is never rewritten for a batch shim under WSL
        let p = Plan::flow(WSL_ROOT, vec!["lead".into(), "--note=a\nb".into()], None);
        let (_, same) = adapt_for_shim(PathBuf::from("cohorte.cmd"), &p, None);
        assert_eq!(same, p);
    }

    #[test]
    fn a_wsl_spawn_forwards_the_account_dir_across_the_boundary() {
        let mut cmd = Recorder::default();
        apply_env(&mut cmd, Some(r"C:\acct"), true);
        let wslenv = cmd
            .0
            .iter()
            .find(|(k, _)| k == "WSLENV")
            .and_then(|(_, v)| v.clone())
            .expect("WSLENV set");
        assert!(
            wslenv.split(':').any(|e| e == "CLAUDE_CONFIG_DIR/up"),
            "{wslenv}"
        );
        assert_eq!(
            wsl_env(Some("FOO/u"), true, &["TERM/u"]),
            "FOO/u:TERM/u:CLAUDE_CONFIG_DIR/up"
        );
        assert_eq!(wsl_env(None, false, &["TERM/u"]), "TERM/u");
    }

    #[test]
    fn stderr_is_stripped_of_escapes_and_bounded() {
        let raw = format!("\u{1b}[31mboom\u{1b}[0m\n{}", "x".repeat(5000));
        let s = sanitize_stderr(raw.as_bytes());
        assert!(s.starts_with("[31mboom[0m"), "ESC bytes dropped: {s:?}");
        assert!(s.len() <= STDERR_KEEP);
    }

    #[test]
    fn a_missing_program_is_cli_missing() {
        let err = run_program(
            Path::new("francois-no-such-cohorte-9f3a"),
            &Plan::version_for("/r"),
        )
        .err()
        .expect("must fail");
        assert_eq!(err.code, ErrorCode::CohorteCliMissing);
    }

    #[test]
    fn a_wsl_root_probes_its_version_through_wsl_exe() {
        let p = Plan::version_for(WSL_ROOT);
        let args = p.spawn_args();
        assert_eq!(&args[..2], ["-d", "Ubuntu"]);
        assert_eq!(&args[args.len() - 2..], ["cohorte", "version"]);
        assert_eq!(p.timeout, VERSION_TIMEOUT);
        // a native root keeps the native probe
        let n = Plan::version_for("/r");
        assert_eq!((n.wsl, n.argv), (None, vec!["version".to_string()]));
    }

    #[test]
    fn exit_127_is_cli_missing_on_a_wsl_target_only() {
        assert!(missing_in_distro(127, true));
        assert!(
            !missing_in_distro(127, false),
            "natively it is cohorte's own exit"
        );
        assert!(!missing_in_distro(1, true));
    }

    /// The same mapping through `run_program`, with `node` standing in for
    /// `wsl.exe` and exiting 127 as the distro's shell would.
    #[test]
    fn a_wsl_spawn_exiting_127_surfaces_as_cli_missing() {
        let Some(node) = process_util::resolve_program("node") else {
            return;
        };
        let plan = |wsl| Plan {
            argv: vec![],
            cwd: None,
            config_dir: None,
            timeout: Duration::from_secs(20),
            wsl,
        };
        let prefix = Some(vec!["-e".to_string(), "process.exit(127)".to_string()]);
        let err = run_program(&node, &plan(prefix)).err().expect("missing");
        assert_eq!(err.code, ErrorCode::CohorteCliMissing);
        let mut native = plan(None);
        native.argv = vec!["-e".into(), "process.exit(127)".into()];
        assert_eq!(run_program(&node, &native).expect("ran").exit, 127);
    }

    /// End-to-end through the real facade, with `node` standing in for
    /// `cohorte`: the child must see the account's `CLAUDE_CONFIG_DIR` (and no
    /// run id, which no test of ours sets). Skipped where node is absent.
    #[test]
    fn a_spawned_child_sees_the_scrubbed_environment() {
        let Some(node) = process_util::resolve_program("node") else {
            return;
        };
        let plan = Plan {
            argv: vec![
                "-e".into(),
                "console.log(JSON.stringify([process.env.COHORTE_RUN_ID||null,process.env.CLAUDE_CONFIG_DIR||null]))".into(),
            ],
            cwd: None,
            config_dir: Some("/acct".into()),
            timeout: Duration::from_secs(20),
            wsl: None,
        };
        let out = run_program(&node, &plan).expect("node runs");
        assert_eq!(out.exit, 0);
        assert_eq!(out.stdout.trim(), r#"[null,"/acct"]"#);
    }
}
