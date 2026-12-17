//! MP-2 (FRAN-4): a provider's identity in ONE place. Everything that used to
//! be answered by its own `match` on `AgentRuntime` or `AccountKind` — which
//! account kind maps to which runtime and protocol, which env var points the
//! CLI at an account home, what proves a home is signed in, which binary to
//! spawn and what to say when it is missing, how to log in, which capability
//! keys the runtime can ever offer, whether it is retired — is a field of the
//! runtime's `ProviderDescriptor` here. A vendor CLI's binary, install hint
//! and login live one step away, in the `crate::vendor_cli` leaf its row
//! references, because `account/` spawns those logins and may not depend on
//! `session`.
//!
//! `descriptor()` is the one exhaustive `match`; `scripts/quality/
//! native-boundary.mjs` (rule `runtime-dispatch`) keeps it that way. Adding a
//! provider is adding a variant and a row: the compiler points at this file,
//! and the tests below point at `capability-matrix.json`.
//!
//! MP-6 (FRAN-8): the variant is declared HERE too (`AgentRuntime`, and the
//! wire axis `ProviderProtocol`), and the row names the runtime's
//! `SessionAdapter` — `adapter_for` reads it. A plain ACP agent's adapter is
//! the generic `acp_session::AcpAdapter` over its profile, so such a provider is this
//! file plus its `vendor_cli` row (`docs/adding-a-provider.md`).

use crate::account::AccountKind;
use crate::vendor_cli;
use serde::{Deserialize, Serialize};

/// Mirrors contract/common.ts `AgentRuntime` (multi-provider-seam FR-11a;
/// renames `SessionProvider` — same two members, honest name). Answers "who
/// owns the agent loop", NOT "which vendor's API": `ClaudeCode` is the Claude
/// Code CLI harness driving its own loop, `Francois` is our own loop in this
/// Rust core (added by `multi-provider-openai`). Which wire dialect the
/// endpoint speaks is the orthogonal `ProviderProtocol` below — see the
/// contract doc comment for the full reasoning (a future
/// Anthropic-API-through-our-own-loop cell is what a single collapsed enum
/// could not express).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum AgentRuntime {
    #[default]
    #[serde(rename = "claude-code")]
    ClaudeCode,
    #[serde(rename = "francois")]
    Francois,
    /// multi-provider-codex FR-1: OpenAI's `codex` CLI driving its own loop.
    /// Pairs with `ProviderProtocol::Openai` exactly as `Francois` does — the
    /// two differ ONLY in who owns the loop, which is the cell a single
    /// collapsed enum could not name and the whole reason FR-11a split the axes.
    #[serde(rename = "codex")]
    Codex,
    /// multi-provider-grok FR-1: xAI's `grok` CLI driving its own loop —
    /// structurally the same cell as `Codex` (a vendor CLI, `ProviderProtocol::
    /// Openai` because the wire dialect underneath is an OpenAI-compatible one).
    #[serde(rename = "grok")]
    Grok,
    /// MP-6 (FRAN-8): Google's `gemini` CLI driving its own loop over ACP
    /// (`gemini --acp`), paired with `ProviderProtocol::Google`.
    #[serde(rename = "gemini")]
    Gemini,
    /// A session-scoped Pi child. Pi owns its RPC transport, so it has no
    /// provider API protocol value.
    #[serde(rename = "pi")]
    Pi,
}

/// Mirrors contract/common.ts `ProviderProtocol` (multi-provider-seam
/// FR-11a). Which wire dialect a session's endpoint speaks — orthogonal to
/// `AgentRuntime`: the Claude Code CLI honours `ANTHROPIC_BASE_URL`, so
/// `(ClaudeCode, Anthropic)` against a third-party endpoint is a real cell a
/// single collapsed enum could not name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ProviderProtocol {
    #[default]
    Anthropic,
    Openai,
    /// MP-6: Google's Gemini API — neither of the other two dialects.
    Google,
    /// Explicit JSON null for Pi. This must remain distinct from a missing
    /// legacy field, which is migrated to `Anthropic` by persistence.
    Pi,
}

impl Serialize for ProviderProtocol {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self {
            Self::Anthropic => serializer.serialize_str("anthropic"),
            Self::Openai => serializer.serialize_str("openai"),
            Self::Google => serializer.serialize_str("google"),
            Self::Pi => serializer.serialize_none(),
        }
    }
}

impl<'de> Deserialize<'de> for ProviderProtocol {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = Option::<String>::deserialize(deserializer)?;
        match value.as_deref() {
            Some("anthropic") => Ok(Self::Anthropic),
            Some("openai") => Ok(Self::Openai),
            Some("google") => Ok(Self::Google),
            None => Ok(Self::Pi),
            Some(other) => Err(serde::de::Error::unknown_variant(
                other,
                &["anthropic", "openai", "google"],
            )),
        }
    }
}

/// How Francois talks to the runtime's agent loop (MP-5).
#[derive(Debug)]
pub(crate) enum Transport {
    /// `claude -p --output-format stream-json` plus its stdio control channel.
    ClaudeStreamJson,
    /// Codex's own app-server JSON-RPC (`codex app-server`).
    CodexAppServer,
    /// Francois' own loop over `/chat/completions`.
    FrancoisLoop,
    /// The generic Agent Client Protocol client, driven by this profile.
    Acp(&'static super::acp::AcpProfile),
    /// Retired: nothing runs.
    Retired,
}

pub(crate) struct ProviderDescriptor {
    pub runtime: AgentRuntime,
    pub transport: Transport,
    /// The runtime's outer face — what `adapter_for` dispatches to.
    pub adapter: &'static dyn super::SessionAdapter,
    /// The one account kind whose sessions this runtime drives (the pair is a
    /// bijection — `from_account_kind` reads it backwards).
    pub account_kind: AccountKind,
    pub protocol: ProviderProtocol,
    /// The variable that points the runtime's CLI at an account's own config
    /// dir. `None` when the credential is not a config dir at all.
    pub home_env: Option<&'static str>,
    /// The on-disk marker a turn's preflight reads to decide whether an
    /// account home is signed in. Runtimes without one always pass.
    pub signed_in: fn(&str) -> bool,
    /// The capability keys available with no live snapshot (the matrix's
    /// `none` row).
    pub capability_baseline: &'static [&'static str],
    /// Keys supported only while the negotiated live transport exists.
    pub live_only_keys: &'static [&'static str],
    /// A native-continuity runtime keeps its saved account id and runtime when
    /// the account's registry row is gone, so execution can report
    /// ACCOUNT_NOT_FOUND instead of silently re-routing the saved thread.
    pub native_continuity: bool,
    /// A permission decision of `Cancel` ends the turn: the runtime's own
    /// approval protocol carries a cancel (MP-3).
    pub cancel_via_permission: bool,
    /// Execution is gone; saved records stay readable as raw data.
    pub retired: bool,
}

impl std::fmt::Debug for ProviderDescriptor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProviderDescriptor")
            .field("runtime", &self.runtime)
            .field("transport", &self.transport)
            .field("account_kind", &self.account_kind)
            .finish_non_exhaustive()
    }
}

fn no_marker(_home: &str) -> bool {
    true
}

static CLAUDE_CODE: ProviderDescriptor = ProviderDescriptor {
    runtime: AgentRuntime::ClaudeCode,
    transport: Transport::ClaudeStreamJson,
    adapter: &super::CLAUDE_CODE_ADAPTER,
    account_kind: AccountKind::ClaudeCodeOauth,
    protocol: ProviderProtocol::Anthropic,
    home_env: Some("CLAUDE_CONFIG_DIR"),
    signed_in: crate::account::identity_file_exists,
    capability_baseline: &[
        "mcp",
        "subagents",
        "skills",
        "skillsInstall",
        "workflows",
        "interactiveCommands",
        "permissions",
        "remoteControl",
        "usageBar",
        "compaction",
        "modelSwitching",
        "images",
    ],
    live_only_keys: &[],
    native_continuity: true,
    cancel_via_permission: false,
    retired: false,
};

/// Our own loop over `/chat/completions`.
static FRANCOIS: ProviderDescriptor = ProviderDescriptor {
    runtime: AgentRuntime::Francois,
    transport: Transport::FrancoisLoop,
    adapter: &super::OPENAI_ADAPTER,
    account_kind: AccountKind::OpenAiCompatible,
    protocol: ProviderProtocol::Openai,
    // The credential is a sidecar key file, not a config dir.
    home_env: None,
    signed_in: no_marker,
    capability_baseline: &["skills", "permissions", "modelSwitching", "images"],
    live_only_keys: &[],
    native_continuity: false,
    cancel_via_permission: false,
    retired: false,
};

static CODEX: ProviderDescriptor = ProviderDescriptor {
    runtime: AgentRuntime::Codex,
    transport: Transport::CodexAppServer,
    adapter: &super::CODEX_ADAPTER,
    account_kind: AccountKind::CodexCli,
    // Same protocol as Francois, a different runtime — the pair that makes
    // the axis split load-bearing.
    protocol: ProviderProtocol::Openai,
    home_env: Some(vendor_cli::CODEX.home_env),
    signed_in: crate::account::codex_auth_file_exists,
    capability_baseline: &[
        "mcp",
        "skills",
        "skillsInstall",
        "subagents",
        "compaction",
        "resumableSessions",
        "contextMetrics",
        "interactiveCommands",
        "usageBar",
        "modelSwitching",
        "images",
    ],
    live_only_keys: &["permissions", "remoteControl"],
    native_continuity: true,
    cancel_via_permission: true,
    retired: false,
};

static GROK: ProviderDescriptor = ProviderDescriptor {
    runtime: AgentRuntime::Grok,
    transport: Transport::Acp(&super::grok::GROK_ACP),
    adapter: &super::GROK_ADAPTER,
    account_kind: AccountKind::GrokCli,
    // xAI's API is an OpenAI `/chat/completions` dialect.
    protocol: ProviderProtocol::Openai,
    home_env: Some(vendor_cli::GROK.home_env),
    // The Accounts modal reads `grok_auth_file_exists`; the turn preflight has
    // never gated on it (Grok's port does not read `account_authenticated`),
    // and MP-2 changes no behaviour.
    signed_in: no_marker,
    capability_baseline: &["modelSwitching", "images"],
    // MP-5: approvals ride the live ACP connection.
    live_only_keys: &["permissions"],
    native_continuity: false,
    cancel_via_permission: false,
    retired: false,
};

/// `gemini --acp -m <model> --approval-mode <mode>` (MP-6, FRAN-8). The CLI's
/// own approval modes stand in for a sandbox; with no client `fs`/`terminal`,
/// every edit and command the agent runs asks first unless the mode says not.
/// Fails closed: an unknown mode is `plan` (read-only). `auto` asks rather
/// than approving on a classifier Gemini does not have. NOT verified against
/// an authenticated turn (no Gemini account was available).
fn gemini_args(settings: &super::acp::LaunchSettings) -> Vec<String> {
    let mode = match settings.permission_mode.as_str() {
        "default" | "auto" => "default",
        "acceptEdits" => "auto_edit",
        "bypassPermissions" => "yolo",
        _ => "plan",
    };
    vec![
        "--acp".into(),
        "-m".into(),
        settings.model.clone(),
        "--approval-mode".into(),
        mode.into(),
    ]
}

const GEMINI_WINDOW: Option<u64> = Some(1_048_576);

/// `gemini models list` (0.73.0): `auto` is the CLI's own default.
static GEMINI_ACP: super::acp::AcpProfile = super::acp::AcpProfile {
    runtime: AgentRuntime::Gemini,
    agent: "Gemini",
    cli: &vendor_cli::GEMINI,
    args: gemini_args,
    // Loads the login `account_cli_login` cached; never used to start one —
    // the preflight refuses a home without `oauth_creds.json` first. The CLI
    // clears a cached credential here only when the home's selected auth type
    // differs (0.73.0 bundle), and the login selected this one. NOT verified
    // with a real turn — an expired, unrefreshable token would make the agent
    // start a browser login inside the handshake (bounded by its timeout).
    auth_method: Some("oauth-personal"),
    // Plan mode rides `--approval-mode plan`; no ACP mode id is known.
    plan_mode: None,
    extensions: &super::acp::Extensions::NONE,
    models: &[
        super::acp::AcpModel {
            id: "auto",
            label: "Auto",
            context_tokens: GEMINI_WINDOW,
        },
        super::acp::AcpModel {
            id: "gemini-2.5-pro",
            label: "gemini-2.5-pro",
            context_tokens: GEMINI_WINDOW,
        },
        super::acp::AcpModel {
            id: "gemini-3.5-flash",
            label: "gemini-3.5-flash",
            context_tokens: GEMINI_WINDOW,
        },
        super::acp::AcpModel {
            id: "gemini-3.1-flash-lite",
            label: "gemini-3.1-flash-lite",
            context_tokens: GEMINI_WINDOW,
        },
    ],
};

static GEMINI_ADAPTER: super::acp_session::AcpAdapter = super::acp_session::AcpAdapter(&GEMINI_ACP);

static GEMINI: ProviderDescriptor = ProviderDescriptor {
    runtime: AgentRuntime::Gemini,
    transport: Transport::Acp(&GEMINI_ACP),
    adapter: &GEMINI_ADAPTER,
    account_kind: AccountKind::GeminiCli,
    protocol: ProviderProtocol::Google,
    home_env: Some(vendor_cli::GEMINI.home_env),
    signed_in: |home| vendor_cli::GEMINI.signed_in(home),
    capability_baseline: &["modelSwitching", "images"],
    // Approvals ride the live ACP connection, as Grok's do.
    live_only_keys: &["permissions"],
    native_continuity: false,
    cancel_via_permission: false,
    retired: false,
};

static PI: ProviderDescriptor = ProviderDescriptor {
    runtime: AgentRuntime::Pi,
    transport: Transport::Retired,
    adapter: &super::PI_ADAPTER,
    account_kind: AccountKind::Pi,
    // Pi owns its RPC transport: an explicit null protocol.
    protocol: ProviderProtocol::Pi,
    home_env: Some("PI_CODING_AGENT_DIR"),
    signed_in: no_marker,
    capability_baseline: &[],
    live_only_keys: &[],
    native_continuity: false,
    cancel_via_permission: false,
    retired: true,
};

/// The one exhaustive `match` on `AgentRuntime` for provider identity.
pub(crate) fn descriptor(runtime: AgentRuntime) -> &'static ProviderDescriptor {
    match runtime {
        AgentRuntime::ClaudeCode => &CLAUDE_CODE,
        AgentRuntime::Francois => &FRANCOIS,
        AgentRuntime::Codex => &CODEX,
        AgentRuntime::Grok => &GROK,
        AgentRuntime::Gemini => &GEMINI,
        AgentRuntime::Pi => &PI,
    }
}

/// The descriptor whose runtime drives sessions of `kind`. Exhaustive, so a
/// new account kind fails to compile here rather than falling back silently;
/// the tests prove it agrees with every row's `account_kind`.
pub(crate) fn descriptor_for_kind(kind: AccountKind) -> &'static ProviderDescriptor {
    match kind {
        AccountKind::ClaudeCodeOauth => &CLAUDE_CODE,
        AccountKind::OpenAiCompatible => &FRANCOIS,
        AccountKind::CodexCli => &CODEX,
        AccountKind::GrokCli => &GROK,
        AccountKind::GeminiCli => &GEMINI,
        AccountKind::Pi => &PI,
    }
}

/// Every runtime, in contract order; the tests' `index_of` keeps it complete.
/// Test-only: the ACP suite walks it to run every ACP profile (fake_agent_tests).
#[cfg(test)]
pub(crate) const ALL_RUNTIMES: [AgentRuntime; 6] = [
    AgentRuntime::ClaudeCode,
    AgentRuntime::Francois,
    AgentRuntime::Codex,
    AgentRuntime::Grok,
    AgentRuntime::Gemini,
    AgentRuntime::Pi,
];

#[cfg(test)]
mod tests {
    use super::super::RUNTIME_CAPABILITIES;
    use super::*;
    use std::collections::BTreeMap;

    /// Fails to compile when a runtime is added without a row in ALL_RUNTIMES.
    fn index_of(runtime: AgentRuntime) -> usize {
        match runtime {
            AgentRuntime::ClaudeCode => 0,
            AgentRuntime::Francois => 1,
            AgentRuntime::Codex => 2,
            AgentRuntime::Grok => 3,
            AgentRuntime::Gemini => 4,
            AgentRuntime::Pi => 5,
        }
    }

    /// Kept complete by `descriptor_for_kind`'s exhaustive match: every kind
    /// it names must appear here, which `every_account_kind_…` checks via the
    /// runtimes (each runtime's kind is listed, and the map is a bijection).
    const ALL_KINDS: [AccountKind; 6] = [
        AccountKind::ClaudeCodeOauth,
        AccountKind::OpenAiCompatible,
        AccountKind::CodexCli,
        AccountKind::GrokCli,
        AccountKind::GeminiCli,
        AccountKind::Pi,
    ];

    #[test]
    fn every_runtime_has_its_own_descriptor() {
        for (i, runtime) in ALL_RUNTIMES.iter().enumerate() {
            assert_eq!(index_of(*runtime), i);
            assert_eq!(descriptor(*runtime).runtime, *runtime);
        }
    }

    #[test]
    fn every_account_kind_maps_to_exactly_one_descriptor() {
        for runtime in ALL_RUNTIMES {
            assert!(ALL_KINDS.contains(&descriptor(runtime).account_kind));
        }
        for kind in ALL_KINDS {
            let rows: Vec<_> = ALL_RUNTIMES
                .iter()
                .filter(|r| descriptor(**r).account_kind == kind)
                .collect();
            assert_eq!(rows.len(), 1, "{kind:?}");
            assert_eq!(descriptor_for_kind(kind).account_kind, kind);
        }
    }

    #[test]
    fn ceilings_and_baselines_equal_the_shared_capability_matrix() {
        let matrix: serde_json::Value =
            serde_json::from_str(include_str!("capability-matrix.json")).unwrap();
        for runtime in ALL_RUNTIMES {
            let d = descriptor(runtime);
            let name = serde_json::to_value(runtime).unwrap();
            let rows: BTreeMap<String, Vec<String>> =
                serde_json::from_value(matrix["cases"][name.as_str().unwrap()].clone()).unwrap();
            for key in RUNTIME_CAPABILITIES {
                let has = |row: &str| rows[row].iter().any(|k| k == key);
                assert_eq!(
                    super::super::capabilities::capability_ceiling(runtime, key),
                    has("live-all"),
                    "{name} {key}"
                );
                assert_eq!(
                    !d.retired && d.capability_baseline.contains(&key),
                    has("none"),
                    "{name} {key}"
                );
            }
            for key in d.capability_baseline.iter().chain(d.live_only_keys) {
                assert!(
                    RUNTIME_CAPABILITIES.contains(key),
                    "{name} names unknown {key}"
                );
            }
        }
    }

    #[test]
    fn grok_runs_on_acp_and_every_acp_profile_names_its_own_runtime() {
        assert!(matches!(
            descriptor(AgentRuntime::Grok).transport,
            Transport::Acp(_)
        ));
        for runtime in ALL_RUNTIMES {
            if let Transport::Acp(profile) = descriptor(runtime).transport {
                assert_eq!(profile.runtime, runtime);
                assert_eq!(
                    Some(profile.cli.home_env),
                    descriptor(runtime).home_env,
                    "the profile spawns the CLI whose home the descriptor names"
                );
            }
        }
        assert!(matches!(
            descriptor(AgentRuntime::Pi).transport,
            Transport::Retired
        ));
    }

    #[test]
    fn vendor_cli_runtimes_point_their_home_at_the_cli_row() {
        assert_eq!(
            descriptor(AgentRuntime::Codex).home_env,
            Some(vendor_cli::CODEX.home_env)
        );
        assert_eq!(
            descriptor(AgentRuntime::Grok).home_env,
            Some(vendor_cli::GROK.home_env)
        );
    }
}
