//! MP-5 (FRAN-7): the generic Agent Client Protocol transport — one
//! long-lived `<agent> … stdio` child per session, JSON-RPC over NDJSON, and
//! ACP's `session/*` vocabulary normalized into `RuntimeEvent`s.
//!
//! ACP is a **transport**, not an agent loop: the agent CLI runs its own loop
//! and its own tools. What this module owns is the client half the spike
//! (`specs/research/acp-transport.md`) proved necessary:
//!
//! - the handshake: `initialize` → `authenticate` (when the profile names a
//!   method) → `session/new`, or `session/resume` / `session/load` on the
//!   session's saved anchor — the agent mints the session id;
//! - a turn: `session/prompt` (no deadline), `session/update` → transcript
//!   blocks, `session/cancel` for a stop, the prompt's `stopReason` as the end;
//! - the asks: `session/request_permission` → the existing approval card
//!   (`permissions_decide`), the profile's question extension → the existing
//!   question card (`session_answer_question`).
//!
//! The client advertises **no** `fs` and **no** `terminal` capability: the
//! agent then reads, writes and runs commands itself, inside its own sandbox,
//! exactly as Claude Code and Codex do (FRAN-7, run `p3` of
//! `fixtures/acp/grok-client-io-off.ndjson`: the edit is still gated by
//! `session/request_permission` and still streams its diff). Francois never
//! executes an agent's tool call. A request for one is answered `-32601`.
//!
//! Everything vendor-specific is data on an `AcpProfile` the runtime's
//! `ProviderDescriptor` points at (`Transport::Acp`): the argv, the auth
//! method, the plan-mode id, the model list, and an `Extensions` table for
//! what ACP does not standardize (questions, usage, tools to hide). Adding an
//! ACP agent is a descriptor row whose adapter is `AcpAdapter(&PROFILE)`
//! (`adapter/acp_session.rs`, the outer face), the
//! profile, its CLI's `vendor_cli` row and — only if it speaks extensions — a
//! table (`docs/adding-a-provider.md`).
mod protocol;
mod requests;
mod runtime;
mod translate;
mod transport;
pub(crate) mod xai;

#[cfg(test)]
mod fake_agent_tests;
#[cfg(test)]
mod lifecycle_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod testutil;

use crate::session::AgentRuntime;
use crate::session::SessionQuestion;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

pub(crate) use runtime::AcpRuntime;

/// What a turn decides about the child it needs. Two turns with equal
/// settings share one process; a change respawns it and resumes the session.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LaunchSettings {
    pub model: String,
    pub effort: Option<String>,
    pub permission_mode: String,
}

/// A turn's usage as an agent states it, already split the way Francois
/// meters it: the context the LAST model call occupied, and the turn's totals.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct TurnUsage {
    pub context_used: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

/// The vendor extensions an agent speaks beside ACP. Every hook has a
/// "speaks nothing" default in `Extensions::NONE`.
pub(crate) struct Extensions {
    /// The agent→client request that asks the user questions, if any.
    pub question_method: Option<&'static str>,
    /// That request's params → Francois' question cards.
    pub parse_questions: fn(&Value) -> Option<Vec<SessionQuestion>>,
    /// The user's answers (question text → answer, multi-select joined by
    /// `", "`) → the reply to that request.
    pub answer: fn(&BTreeMap<String, String>, &[SessionQuestion]) -> Value,
    /// The reply when the question is abandoned (stop, close, turn end).
    pub cancel_question: fn() -> Value,
    /// A tool call that should not render as its own card (the question
    /// request already renders one).
    pub hides_tool: fn(&Value) -> bool,
    /// The agent's own tool name for a call whose ACP `kind` is absent.
    pub tool_name: fn(&Value) -> Option<String>,
    /// The `session/prompt` result → the turn's usage.
    pub usage: fn(&Value) -> Option<TurnUsage>,
}

fn no_questions(_: &Value) -> Option<Vec<SessionQuestion>> {
    None
}
fn no_answer(_: &BTreeMap<String, String>, _: &[SessionQuestion]) -> Value {
    Value::Null
}
fn no_hidden_tool(_: &Value) -> bool {
    false
}
fn no_tool_name(_: &Value) -> Option<String> {
    None
}
fn no_usage(_: &Value) -> Option<TurnUsage> {
    None
}

impl Extensions {
    /// A plain ACP agent: no extensions at all.
    #[allow(dead_code)] // MP-6's first extension-free agent uses it.
    pub(crate) const NONE: Extensions = Extensions {
        question_method: None,
        parse_questions: no_questions,
        answer: no_answer,
        cancel_question: Value::default,
        hides_tool: no_hidden_tool,
        tool_name: no_tool_name,
        usage: no_usage,
    };
}

/// One model a profile offers, as static data.
#[derive(Debug)]
pub(crate) struct AcpModel {
    pub id: &'static str,
    pub label: &'static str,
    pub context_tokens: Option<u64>,
}

/// One ACP agent, as data.
pub(crate) struct AcpProfile {
    pub runtime: AgentRuntime,
    /// The agent's display name in errors ("Grok rejected the request: …").
    pub agent: &'static str,
    pub cli: &'static crate::vendor_cli::VendorCli,
    /// The argv after the program, for these settings.
    pub args: fn(&LaunchSettings) -> Vec<String>,
    /// The `authenticate` method sent before `session/new`, when the agent
    /// requires one (Grok: `grok.com`, which also accepts a cached login).
    pub auth_method: Option<&'static str>,
    /// The `session/set_mode` id that means "plan" for this agent.
    pub plan_mode: Option<&'static str>,
    pub extensions: &'static Extensions,
    /// The models `AcpAdapter` offers, the first being the default. An agent
    /// with an adapter of its own (Grok) may leave it empty.
    pub models: &'static [AcpModel],
}

/// A fresh session-owned runtime for `profile`.
pub(crate) fn session_runtime(profile: &'static AcpProfile) -> Arc<AcpRuntime> {
    Arc::new(AcpRuntime::new(profile))
}

impl std::fmt::Debug for AcpProfile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AcpProfile")
            .field("runtime", &self.runtime)
            .field("agent", &self.agent)
            .field("auth_method", &self.auth_method)
            .finish_non_exhaustive()
    }
}
