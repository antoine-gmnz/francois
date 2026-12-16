//! MP-6 (FRAN-8): the `SessionAdapter` of a plain ACP agent — one that needs
//! nothing beyond its `AcpProfile`. Its sign-in check is the profile's CLI
//! row (`VendorCli::signed_in`), its model list is the profile's, and its
//! turn is this module's runtime. A provider whose descriptor row points at
//! `AcpAdapter(&PROFILE)` adds no adapter code at all.
//!
//! Grok keeps an adapter of its own (`adapter/grok/`) for the two things no
//! profile field says: a model catalog read from its `config.toml`, and the
//! once-per-session Windows sandbox notice — and reuses this one's check.
//!
//! The outer face, beside `acp/` rather than in it (like `codex_session.rs`
//! beside `codex/`): the transport never touches the app; this does.

use super::acp::{self, AcpProfile};
use super::{AgentRuntime, SessionAdapter};
use crate::ipc::{AppError, ErrorCode, ModelInfo};
use crate::session::application::TurnContext;
use tauri::AppHandle;

pub(crate) struct AcpAdapter(pub &'static AcpProfile);

/// The profile's static model list, in its order (the first is the default).
pub(crate) fn profile_models(profile: &AcpProfile) -> Vec<ModelInfo> {
    profile
        .models
        .iter()
        .map(|m| ModelInfo {
            id: m.id.to_string(),
            label: m.label.to_string(),
            brief: None,
            default_effort: None,
            context_tokens: m.context_tokens,
            efforts: Vec::new(),
        })
        .collect()
}

/// The refusal a turn gets when its account's home lacks the CLI's sign-in
/// marker — before any process exists, so an unauthenticated agent never
/// opens its own browser login in the middle of a turn's handshake.
pub(crate) fn not_signed_in(profile: &AcpProfile) -> AppError {
    AppError::new(
        ErrorCode::AccountNotAuthenticated,
        format!(
            "this session's account is not signed in to {} — use Sign in in the Accounts modal",
            profile.agent
        ),
    )
}

impl AcpAdapter {
    /// Refuse a turn whose account home lacks the CLI's sign-in marker.
    ///
    /// `home_optional`: whether an account with NO home of its own (the
    /// built-in row a removed account's sessions fall back to) may run on the
    /// CLI's default home. A plain ACP agent may not — its `authenticate`
    /// would then act on the user's own `~/.<cli>` (Gemini's even clears a
    /// cached credential of another auth type). Grok keeps the allowance it
    /// always had.
    pub(crate) fn check_signed_in(
        &self,
        app: &AppHandle,
        ctx: &TurnContext,
        home_optional: bool,
    ) -> Result<(), AppError> {
        let config_dir = crate::account::config_dir_of(app, &ctx.account_id);
        let signed_in = match config_dir.as_deref() {
            Some(dir) => self.0.cli.signed_in(dir),
            None => home_optional,
        };
        if !signed_in {
            crate::account::mark_auth_failed(app, &ctx.account_id);
            return Err(not_signed_in(self.0));
        }
        Ok(())
    }
}

impl SessionAdapter for AcpAdapter {
    fn agent_runtime(&self) -> AgentRuntime {
        self.0.runtime
    }

    fn preflight(&self, app: &AppHandle, ctx: &TurnContext) -> Result<(), AppError> {
        self.check_signed_in(app, ctx, false)
    }

    fn models(&self, _app: &AppHandle, _account_id: &str) -> Vec<ModelInfo> {
        profile_models(self.0)
    }

    /// The session-owned ACP runtime: one agent child kept across turns,
    /// bound to the session's account and environment.
    fn port(
        &self,
        _app: &AppHandle,
        state: &crate::session::runtime_bridge::EngineState,
        ctx: &TurnContext,
    ) -> Result<std::sync::Arc<dyn crate::session::application::RuntimePort>, AppError> {
        let runtime = state.session_runtime(
            &ctx.session_id,
            &ctx.execution.identity,
            acp::session_runtime(self.0),
        )?;
        Ok(runtime)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_args(_: &acp::LaunchSettings) -> Vec<String> {
        Vec::new()
    }

    static MODELS: [acp::AcpModel; 2] = [
        acp::AcpModel {
            id: "m-1",
            label: "Model one",
            context_tokens: Some(1000),
        },
        acp::AcpModel {
            id: "m-2",
            label: "m-2",
            context_tokens: None,
        },
    ];

    static PROFILE: AcpProfile = AcpProfile {
        runtime: AgentRuntime::Grok,
        agent: "Grok",
        cli: &crate::vendor_cli::GROK,
        args: no_args,
        auth_method: None,
        plan_mode: None,
        extensions: &acp::Extensions::NONE,
        models: &MODELS,
    };

    #[test]
    fn the_adapter_answers_with_its_profile_s_runtime_and_models() {
        let adapter = AcpAdapter(&PROFILE);
        assert_eq!(adapter.agent_runtime(), PROFILE.runtime);
        let models = profile_models(&PROFILE);
        assert_eq!(
            models
                .iter()
                .map(|m| (m.id.as_str(), m.label.as_str(), m.context_tokens))
                .collect::<Vec<_>>(),
            vec![("m-1", "Model one", Some(1000)), ("m-2", "m-2", None)]
        );
    }

    #[test]
    fn the_refusal_names_the_agent_and_the_way_out() {
        let error = not_signed_in(&PROFILE);
        assert_eq!(error.code, ErrorCode::AccountNotAuthenticated);
        assert!(error.message.contains(PROFILE.agent));
        assert!(error.message.contains("Accounts modal"));
    }
}
