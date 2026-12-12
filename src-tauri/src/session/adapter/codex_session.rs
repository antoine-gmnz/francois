//! MP-3: Codex's outer face — the `SessionAdapter` methods where a Codex
//! session behaves differently from the Claude-shaped default. The native
//! runtime under `codex/` stays framework-free; this file may read the app and
//! the engine, but anything that WRITES the session is delegated to the owning
//! command module (the projection is the only writer under `adapter/`).
use super::*;
use crate::ipc::ErrorCode;
use crate::session::application::{ResourceRequest, RuntimePort, TurnMode};
use crate::session::runtime_bridge::{resolve_execution, signed_in, EngineState};
use serde_json::Value;
use std::sync::Arc;

// Catalog and old outer dispatch retain their existing shape, but no Tauri
// parameter crosses the migrated Codex runtime's own entry points.
impl SessionAdapter for codex::CodexAdapter {
    fn agent_runtime(&self) -> AgentRuntime {
        AgentRuntime::Codex
    }
    fn preflight(&self, app: &AppHandle, ctx: &TurnContext) -> Result<(), AppError> {
        let mut resolved = ctx.clone();
        let account = crate::account::execution_account(app, &ctx.account_id)?;
        resolve_execution(&mut resolved, AgentRuntime::Codex, account, signed_in)?;
        let result = RuntimePort::preflight(self, &resolved);
        if result.is_err() {
            crate::account::mark_auth_failed(app, &ctx.account_id);
        }
        result
    }
    fn models(&self, app: &AppHandle, id: &str) -> Vec<ModelInfo> {
        codex::model_catalog(app, id, false)
            .map(|c| c.models)
            .unwrap_or_default()
    }

    /// The session-owned native connection, after the account's inherited
    /// resources are in place.
    fn port(
        &self,
        _app: &AppHandle,
        state: &EngineState,
        ctx: &TurnContext,
    ) -> Result<Arc<dyn RuntimePort>, AppError> {
        if let Some(home) = ctx.execution.identity.home.as_deref() {
            crate::account::inherit_codex_resources(home)?;
        }
        let resource = state.session_runtime(
            &ctx.session_id,
            &ctx.execution.identity,
            codex::session_runtime(),
        )?;
        Ok(resource)
    }

    fn resource(
        &self,
        app: &AppHandle,
        engine: &Engine,
        session_id: &str,
        request: ResourceRequest,
    ) -> Option<Result<Value, AppError>> {
        Some(dispatch_resource(app, engine, session_id, request))
    }

    fn native_mcp_trust(&self) -> Option<&'static str> {
        Some("Codex MCP authentication and project trust are managed by native Codex configuration")
    }

    fn remote_control(
        &self,
        engine: &Engine,
        session_id: &str,
        request: ResourceRequest,
    ) -> Option<IpcResult<crate::session::remote::RemoteStatus>> {
        Some(crate::session::remote::native_command(
            engine, session_id, request,
        ))
    }

    /// The commands that remain meaningful in a Codex session. `/context` is a
    /// Claude Code turn command and must not be advertised when Codex would
    /// receive it as an ordinary prompt instead.
    fn help_entries(&self) -> Vec<crate::session::interactive::HelpEntry> {
        let mut entries = crate::session::interactive::help_entries();
        entries.push(crate::session::interactive::HelpEntry {
            command: "compact",
            description: "compact the native Codex thread",
        });
        entries
            .into_iter()
            .filter(|entry| entry.command != "context")
            .collect()
    }

    fn own_slash_menu(&self) -> Option<Vec<crate::session::interactive::HelpEntry>> {
        Some(self.help_entries())
    }

    fn model_catalog(
        &self,
        app: &AppHandle,
        account_id: &str,
        refresh: bool,
    ) -> Result<crate::session::models::ModelCatalog, AppError> {
        codex::model_catalog(app, account_id, refresh)
    }

    fn display_models(&self, app: &AppHandle, account_id: &str) -> Option<Vec<ModelInfo>> {
        Some(
            crate::session::models::catalog_for_account(app, Some(account_id), false)
                .map(|catalog| catalog.models)
                .unwrap_or_default(),
        )
    }

    /// Codex discovery does not change session status.
    fn model_command_catalog(
        &self,
        app: &AppHandle,
        account_id: &str,
    ) -> Option<Result<Vec<ModelInfo>, AppError>> {
        Some(
            crate::session::models::catalog_for_account(app, Some(account_id), false)
                .map(|catalog| catalog.models),
        )
    }

    fn apply_settings(
        &self,
        app: &AppHandle,
        engine: &Engine,
        session_id: &str,
        patch: &crate::session::commands::SessionSettingsPatch,
    ) -> Option<Result<SessionMeta, AppError>> {
        Some(crate::session::commands::update_codex_settings(
            app, engine, session_id, patch,
        ))
    }

    fn compacts_as_turn(&self) -> bool {
        true
    }

    /// Admission runs a real native turn. Only Codex's spawn observation
    /// creates a roster row; queuing never invents a running agent.
    fn subagent_dispatch_prompt(&self, task: &str) -> Option<String> {
        Some(format!("Delegate this task to a new Codex subagent using the native spawn_agent tool, then wait for its actual result.\n\nTask: {task}"))
    }

    fn owns_subagent_lifecycle(&self) -> bool {
        true
    }

    fn usage_probe(&self) -> crate::session::usage_probe::UsageProbe {
        crate::session::usage_probe::UsageProbe::AppServerRateLimits
    }
}

/// Resource commands use the live native owner, or an isolated pre-turn probe.
fn dispatch_resource(
    app: &AppHandle,
    engine: &Engine,
    id: &str,
    request: ResourceRequest,
) -> Result<Value, AppError> {
    let bound = engine
        .with_session(id, |session| {
            session
                .session_runtime
                .as_ref()
                .map(|binding| binding.runtime.clone())
        })
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound, "no such session"))?;
    if let Some(runtime) = bound {
        let reconnect = matches!(&request, ResourceRequest::McpReconnect(_));
        let result = runtime.resource(request)?;
        if reconnect {
            if let Some(url) = result["authorizationUrl"].as_str() {
                crate::process_util::open_http_url(url).map_err(|_| {
                    AppError::new(
                        ErrorCode::McpError,
                        "Could not open the native MCP sign-in page",
                    )
                })?;
                return Ok(Value::Null);
            }
        }
        return Ok(result);
    }
    let mut ctx = crate::session::turn::build_turn_context(
        engine,
        id,
        String::new(),
        String::new(),
        TurnMode::Normal,
    )
    .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound, "no such session"))?;
    let account = crate::account::execution_account(app, &ctx.account_id)?;
    resolve_execution(&mut ctx, AgentRuntime::Codex, account, |_, home| {
        crate::account::codex_auth_file_exists(home)
    })?;
    if let Some(home) = &ctx.execution.identity.home {
        crate::account::inherit_codex_resources(home)?;
    }
    codex::probe_resources(&ctx, request)
}
