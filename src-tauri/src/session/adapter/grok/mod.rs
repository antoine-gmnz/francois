//! `GrokAdapter` — xAI's `grok` CLI, on the generic ACP transport (MP-5,
//! FRAN-7; multi-provider-grok as amended).
//!
//! What is Grok's and only Grok's lives here, as data: the profile the
//! descriptor's `Transport::Acp` points at (argv, auth method, plan mode, the
//! `_x.ai` extension table), the permission-mode → sandbox mapping, the model
//! catalog (`models.rs`) and the preflight's sign-in check. The login itself
//! is the `vendor_cli::GROK` row `account/` spawns. The turn — handshake,
//! streaming, approvals, questions, stop, resume — is `acp/`'s.
//!
//! The headless `grok -p --output-format streaming-json` transport is gone:
//! it could not carry an approval (`--always-approve` was forced on every
//! turn) nor a question. `specs/research/acp-transport.md` holds the evidence
//! for every behaviour this relies on, captured against grok 1.0.106.

mod models;

use super::acp::{self, AcpProfile, LaunchSettings};
use super::*;
use crate::ipc::{AppError, ErrorCode};

/// The program to spawn for `grok` — MP-2: the binary, its install hint and
/// its login are the `vendor_cli::GROK` row.
#[cfg(test)]
fn grok_program() -> String {
    crate::vendor_cli::GROK.program()
}

/// Grok's sandbox profiles (`docs/user-guide/18-sandbox.md`). The sandbox
/// confines the agent process itself and everything it runs — which, with no
/// client `fs`/`terminal` advertised, is every tool call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Sandbox {
    Off,
    Workspace,
    ReadOnly,
}

impl Sandbox {
    fn as_str(self) -> &'static str {
        match self {
            Sandbox::Off => "off",
            Sandbox::Workspace => "workspace",
            Sandbox::ReadOnly => "read-only",
        }
    }
}

/// Francois' `permissionMode` → Grok's sandbox. **Fail closed**: an unknown
/// mode is `read-only`.
///
/// MP-5 moved `default` from `read-only` to `workspace`. On the headless
/// transport nothing could be approved, so the sandbox WAS the gate; on ACP an
/// edit asks first (`session/request_permission` → the approval card), and a
/// `read-only` sandbox would make every approved edit fail. `plan` keeps
/// `read-only` (and also asks the agent for its plan mode).
fn sandbox_for(permission_mode: &str) -> Sandbox {
    match permission_mode {
        "default" | "acceptEdits" | "auto" => Sandbox::Workspace,
        "bypassPermissions" => Sandbox::Off,
        "plan" => Sandbox::ReadOnly,
        _ => Sandbox::ReadOnly,
    }
}

/// `grok --sandbox <p> --no-auto-update agent --no-leader -m <model>
/// [--reasoning-effort <e>] [--always-approve] stdio`.
///
/// - `--no-leader`: one child per session and per account home, never the
///   machine's shared leader (`~/.grok/leader.sock`), which would mix homes.
/// - `--always-approve` only under `bypassPermissions`: every other mode
///   routes the agent's asks to the cards.
/// - The account home is `GROK_HOME`, set by the turn's environment.
fn grok_args(settings: &LaunchSettings) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "--sandbox".into(),
        sandbox_for(&settings.permission_mode).as_str().into(),
        "--no-auto-update".into(),
        "agent".into(),
        "--no-leader".into(),
        "-m".into(),
        settings.model.clone(),
    ];
    if let Some(effort) = settings.effort.as_deref().filter(|e| !e.is_empty()) {
        args.push("--reasoning-effort".into());
        args.push(effort.into());
    }
    if settings.permission_mode == "bypassPermissions" {
        args.push("--always-approve".into());
    }
    args.push("stdio".into());
    args
}

/// Grok's ACP profile — what `descriptor(Grok).transport` points at.
pub(super) static GROK_ACP: AcpProfile = AcpProfile {
    runtime: AgentRuntime::Grok,
    agent: "Grok",
    cli: &crate::vendor_cli::GROK,
    args: grok_args,
    // Accepted before and after `grok login` (which adds `cached_token`).
    auth_method: Some("grok.com"),
    plan_mode: Some("plan"),
    extensions: &acp::xai::EXTENSIONS,
};

const SANDBOX_UNAVAILABLE_NOTICE: &str =
    "Grok's sandbox (Landlock/Seatbelt) has no Windows implementation — this session runs with no OS-level sandboxing, relying on the model's own cooperation.";

pub struct GrokAdapter;

impl SessionAdapter for GrokAdapter {
    fn agent_runtime(&self) -> AgentRuntime {
        AgentRuntime::Grok
    }

    /// FR-23: signed in iff the account's `GROK_HOME` holds an `auth.json` —
    /// derived, never persisted.
    fn preflight(&self, app: &tauri::AppHandle, ctx: &TurnContext) -> Result<(), AppError> {
        let config_dir = crate::account::config_dir_of(app, &ctx.account_id);
        if let Some(dir) = config_dir.as_deref() {
            if !crate::account::grok_auth_file_exists(dir) {
                crate::account::mark_auth_failed(app, &ctx.account_id);
                return Err(AppError {
                    code: ErrorCode::AccountNotAuthenticated,
                    message: "this session's account is not signed in to Grok — use Sign in in the Accounts modal"
                        .into(),
                    detail: None,
                    runtime_failure: None,
                });
            }
        }
        Ok(())
    }

    /// FR-25: `$GROK_HOME/config.toml`'s `[models]`/`[model."<id>"]` catalog,
    /// falling back to xAI's static default list.
    fn models(&self, app: &tauri::AppHandle, account_id: &str) -> Vec<ModelInfo> {
        let config_dir = crate::account::config_dir_of(app, account_id);
        models::catalog_for_home(config_dir.as_deref().map(std::path::Path::new))
    }

    /// The session-owned ACP runtime: one `grok agent stdio` child kept across
    /// turns, bound to the session's account and environment.
    fn port(
        &self,
        _app: &tauri::AppHandle,
        state: &crate::session::runtime_bridge::EngineState,
        ctx: &TurnContext,
    ) -> Result<std::sync::Arc<dyn crate::session::application::RuntimePort>, AppError> {
        let descriptor::Transport::Acp(profile) =
            descriptor::descriptor(self.agent_runtime()).transport
        else {
            return Err(AppError::new(
                ErrorCode::RuntimeUnsupported,
                "Grok has no ACP profile",
            ));
        };
        let candidate = acp::session_runtime(profile);
        // FR-27: once per session, Windows only. Claimed here (a session
        // mutation) and published by the runtime's next turn. The claim
        // succeeds on a session's first turn, before any runtime is bound, so
        // the candidate is the runtime that gets used.
        if cfg!(windows) && state.claim_sandbox_notice(&ctx.session_id) {
            candidate.queue_notice(SANDBOX_UNAVAILABLE_NOTICE);
        }
        let runtime = state.session_runtime(&ctx.session_id, &ctx.execution.identity, candidate)?;
        Ok(runtime)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(mode: &str) -> LaunchSettings {
        LaunchSettings {
            model: "grok-4.6".into(),
            effort: None,
            permission_mode: mode.into(),
        }
    }

    #[test]
    fn grok_adapter_reports_its_runtime() {
        assert_eq!(GrokAdapter.agent_runtime(), AgentRuntime::Grok);
    }

    #[test]
    fn every_permission_mode_maps_to_its_sandbox_and_unknown_fails_closed() {
        assert_eq!(sandbox_for("default"), Sandbox::Workspace);
        assert_eq!(sandbox_for("acceptEdits"), Sandbox::Workspace);
        assert_eq!(sandbox_for("auto"), Sandbox::Workspace);
        assert_eq!(sandbox_for("bypassPermissions"), Sandbox::Off);
        assert_eq!(sandbox_for("plan"), Sandbox::ReadOnly);
        assert_eq!(sandbox_for("somethingNew"), Sandbox::ReadOnly);
    }

    #[test]
    fn the_argv_runs_one_isolated_stdio_agent_on_the_sessions_model() {
        assert_eq!(
            grok_args(&settings("default")),
            [
                "--sandbox",
                "workspace",
                "--no-auto-update",
                "agent",
                "--no-leader",
                "-m",
                "grok-4.6",
                "stdio"
            ]
        );
    }

    #[test]
    fn effort_rides_its_flag_and_only_bypass_always_approves() {
        let mut s = settings("bypassPermissions");
        s.effort = Some("high".into());
        let args = grok_args(&s);
        assert!(args.windows(2).any(|w| w == ["--reasoning-effort", "high"]));
        assert!(args.contains(&"--always-approve".to_string()));
        assert!(args.windows(2).any(|w| w == ["--sandbox", "off"]));
        assert_eq!(args.last().map(String::as_str), Some("stdio"));
        for mode in ["default", "acceptEdits", "plan", "auto"] {
            assert!(
                !grok_args(&settings(mode)).contains(&"--always-approve".to_string()),
                "{mode}"
            );
        }
    }

    #[test]
    fn the_profile_is_groks() {
        assert_eq!(GROK_ACP.runtime, AgentRuntime::Grok);
        assert_eq!(GROK_ACP.cli.binary, "grok");
        assert_eq!(GROK_ACP.auth_method, Some("grok.com"));
        assert_eq!(
            GROK_ACP.extensions.question_method,
            Some("_x.ai/ask_user_question")
        );
    }

    /// The resolver must never hand back a bare, extensionless name on
    /// Windows when a shim exists.
    #[test]
    fn the_resolved_program_is_runnable_or_honestly_absent() {
        let program = grok_program();
        assert!(program.to_lowercase().contains("grok"));
        if cfg!(windows) {
            let found_on_path = std::env::var_os("PATH")
                .map(|path| {
                    std::env::split_paths(&path).any(|dir| {
                        ["grok.exe", "grok.cmd", "grok.bat"]
                            .iter()
                            .any(|n| dir.join(n).is_file())
                    })
                })
                .unwrap_or(false);
            if found_on_path {
                let p = std::path::Path::new(&program);
                assert!(p.is_file(), "resolved to something that exists: {program}");
                assert!(
                    p.extension().is_some(),
                    "and to a form CreateProcessW can launch: {program}"
                );
            } else {
                assert_eq!(program, crate::vendor_cli::GROK.binary);
            }
        } else {
            assert_eq!(program, crate::vendor_cli::GROK.binary);
        }
    }
}
