//! `OpenAiAdapter` — the `SessionAdapter` face of the Francois runtime
//! (specs/multi-provider-openai.md FR-1/FR-2/FR-18): the pre-turn endpoint
//! check and the model catalog. The turn itself starts through
//! `runner::OpenAiPort` like every other runtime's.

use super::*;
use crate::ipc::{AppError, ErrorCode};
use crate::session::*;

use tauri::AppHandle;

pub struct OpenAiAdapter;

impl SessionAdapter for OpenAiAdapter {
    fn agent_runtime(&self) -> AgentRuntime {
        AgentRuntime::Francois
    }

    /// FR-2: unknown account, wrong kind, or no endpoint payload are ALL
    /// exactly what `endpoint_of` returns `None` for — one check covers the
    /// whole preflight, no I/O. A missing key is deliberately not checked
    /// here (loopback servers need none); it surfaces as the endpoint's own
    /// 401 at request time.
    fn preflight(&self, app: &AppHandle, ctx: &TurnContext) -> Result<(), AppError> {
        if crate::account::endpoint_of(app, &ctx.account_id).is_none() {
            return Err(not_an_endpoint_error());
        }
        Ok(())
    }

    /// FR-18: an account's `endpoint.modelIds` override replaces the fetch
    /// entirely; otherwise `GET <baseUrl>/models` (`account::probe`, FR-8/9/10
    /// of multi-provider-endpoint), a 401 marks the account auth-failed, and a
    /// failed fetch with no override returns an empty list — never the
    /// Anthropic catalog.
    fn models(&self, app: &AppHandle, account_id: &str) -> Vec<ModelInfo> {
        let Some((endpoint, config_dir)) = crate::account::endpoint_of(app, account_id) else {
            return Vec::new();
        };
        if let Some(ids) = &endpoint.model_ids {
            return resolve_models(Some(ids), Vec::new());
        }
        let key = crate::account::read_key(&config_dir);
        let fetched = match crate::account::probe(&endpoint.base_url, key.as_deref()) {
            Ok(probe) => probe.models,
            Err(AppError { code, .. }) => {
                if code == ErrorCode::AccountEndpointUnauthorized {
                    crate::account::mark_auth_failed(app, account_id);
                }
                Vec::new()
            }
        };
        resolve_models(None, fetched)
    }

    fn port(
        &self,
        app: &AppHandle,
        _state: &crate::session::runtime_bridge::EngineState,
        _ctx: &TurnContext,
    ) -> Result<std::sync::Arc<dyn crate::session::application::RuntimePort>, AppError> {
        Ok(std::sync::Arc::new(super::runner::OpenAiPort {
            app: app.clone(),
        }))
    }
}

pub(super) fn not_an_endpoint_error() -> AppError {
    AppError {
        code: ErrorCode::InvalidInput,
        message: "this session's account is not an OpenAI-compatible endpoint".into(),
        detail: None,

        runtime_failure: None,
    }
}

/// FR-18's pure half: an override replaces the fetch outright; otherwise the
/// fetched catalog (already empty on a failed probe) is filled with
/// `contextTokens` from `OPENAI_CONTEXT_FALLBACK`.
fn resolve_models(override_ids: Option<&[String]>, fetched: Vec<ModelInfo>) -> Vec<ModelInfo> {
    match override_ids {
        Some(ids) => ids.iter().map(|id| model_with_context(id)).collect(),
        None => fetched
            .into_iter()
            .map(|m| {
                let context_tokens = Some(wire::context_tokens_for(&m.id));
                ModelInfo {
                    context_tokens,
                    ..m
                }
            })
            .collect(),
    }
}

fn model_with_context(id: &str) -> ModelInfo {
    ModelInfo {
        default_effort: None,
        context_tokens: Some(wire::context_tokens_for(id)),
        ..model(id, id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---------- resolve_models (FR-18) ----------

    #[test]
    fn an_override_replaces_the_fetch_entirely_and_fills_context_tokens() {
        let out = resolve_models(
            Some(&["gpt-4o".to_string(), "mystery-model".to_string()]),
            vec![model("should-be-ignored", "should-be-ignored")],
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].id, "gpt-4o");
        assert_eq!(out[0].context_tokens, Some(128_000));
        assert_eq!(out[1].id, "mystery-model");
        assert_eq!(out[1].context_tokens, Some(wire::OPENAI_CONTEXT_DEFAULT));
    }

    #[test]
    fn no_override_uses_the_fetched_catalog_with_context_tokens_filled() {
        let out = resolve_models(None, vec![model("gpt-4.1", "gpt-4.1")]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].context_tokens, Some(1_047_576));
    }

    #[test]
    fn a_failed_fetch_with_no_override_is_an_empty_list_not_the_anthropic_catalog() {
        let out = resolve_models(None, Vec::new());
        assert!(out.is_empty());
    }

    #[test]
    fn the_adapter_reports_the_francois_runtime() {
        assert_eq!(OpenAiAdapter.agent_runtime(), AgentRuntime::Francois);
    }
}
