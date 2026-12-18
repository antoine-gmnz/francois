//! MP-2 (FRAN-4): what a vendor agent CLI needs from us to be spawned and
//! signed in — its binary, its install hint, its login command and the
//! variable that points it at an account home.
//!
//! A leaf, not a field defined inside `session::adapter::descriptor`, because
//! two domains read it: the session engine (through each runtime's
//! `ProviderDescriptor`, which references these rows) and `account/`, whose
//! login spawns must not depend on `session` (that would add an
//! `account<->session` cycle; see `scripts/quality/cycle-baseline.json`).
//!
//! MP-6 (FRAN-8): the account side of a provider's identity lives here whole —
//! the `AccountKind` enum itself, which row a kind signs in with, and every
//! field the Accounts modal's install card, the add/sign-in commands and the
//! `signedIn` derivation read off a row. Adding a vendor CLI on the account
//! side is a variant, an arm in `AccountKind::vendor_cli` and a row in `ALL`,
//! in this one file (`docs/adding-a-provider.md`).

use serde::{Deserialize, Serialize};
use std::path::Path;

/// Mirrors `AccountKind` (contract/multi-account.ts). 'claude-code-oauth' is the
/// interactive Claude Code login `account/` drives through its PTY;
/// 'openai-compatible' is added by multi-provider-openai. Every `<cli>-cli`
/// kind is an interactive vendor-CLI login with its own home, read off the
/// row `vendor_cli()` names.
/// multi-provider-seam FR-12: a persisted record without a `kind` key loads as
/// `ClaudeCodeOauth`.
///
/// Lives in this leaf (MP-6) so that a provider's account kind and its CLI
/// row are one edit; `account::AccountKind` re-exports it, so every path that
/// named it there still does.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum AccountKind {
    #[default]
    #[serde(rename = "claude-code-oauth")]
    ClaudeCodeOauth,
    #[serde(rename = "openai-compatible")]
    OpenAiCompatible,
    /// multi-provider-codex FR-2: an interactive `codex login` with its own
    /// `CODEX_HOME`. Structurally the same trade as `ClaudeCodeOauth` — a
    /// per-account config dir the vendor's own CLI fills in — differing only in
    /// which CLI and which env var (FR-18).
    #[serde(rename = "codex-cli")]
    CodexCli,
    /// multi-provider-grok FR-2: an interactive `grok login` with its own
    /// `GROK_HOME` — the same trade again, a third time (FR-19).
    #[serde(rename = "grok-cli")]
    GrokCli,
    /// MP-6 (FRAN-8): Google's `gemini` CLI with its own `GEMINI_CLI_HOME`.
    #[serde(rename = "gemini-cli")]
    GeminiCli,
    /// pi-provider-auth FR-1: a REFERENCE to an existing, user-owned
    /// `PI_CODING_AGENT_DIR` — NOT an interactive-CLI trade. Francois never
    /// runs a login of its own for this kind; see `PiAccountConfig`.
    #[serde(rename = "pi")]
    Pi,
}

impl AccountKind {
    /// The vendor CLI an account of this kind signs in with and runs on, or
    /// `None` for a kind that is not a vendor-CLI login (Claude signs in
    /// through its own PTY, an endpoint holds a key, Pi references a dir the
    /// user owns). Exhaustive, so a new kind answers here explicitly.
    pub(crate) fn vendor_cli(self) -> Option<&'static VendorCli> {
        match self {
            AccountKind::CodexCli => Some(&CODEX),
            AccountKind::GrokCli => Some(&GROK),
            AccountKind::GeminiCli => Some(&GEMINI),
            AccountKind::ClaudeCodeOauth | AccountKind::OpenAiCompatible | AccountKind::Pi => None,
        }
    }
}

#[derive(Debug)]
pub(crate) struct VendorCli {
    /// The executable's base name, before any platform-specific extension.
    /// Also the CLI's id in the Accounts modal's catalog (`CliToolId`).
    pub binary: &'static str,
    /// The CLI's own name, in copy about the CLI ("Grok is not installed").
    pub name: &'static str,
    /// The npm package `cli_install` runs `npm i -g` on.
    pub npm_package: &'static str,
    pub docs_url: &'static str,
    /// What a user sees when the CLI is not installed. Names the package,
    /// because "could not start codex" alone sends people to the wrong search.
    pub install_hint: &'static str,
    /// The arguments of the CLI's own interactive login.
    pub login_argv: &'static [&'static str],
    /// Lines written to the login's stdin, which then stays open until the
    /// login is over. Empty: the login reads nothing (stdin is null).
    pub login_input: &'static [&'static str],
    /// The variable that points the CLI at an account's own config dir.
    pub home_env: &'static str,
    /// The file, relative to the account home, whose presence means the
    /// account is signed in — derived on every read, never persisted.
    pub signed_in_marker: &'static str,
    /// Variables every spawn of this CLI carries — its login and its turns.
    pub env: &'static [(&'static str, &'static str)],
}

impl VendorCli {
    /// The program string to actually spawn — see `process_util::cli_program`
    /// for why this is not just `binary` on Windows.
    pub fn program(&self) -> String {
        crate::process_util::cli_program(self.binary)
    }

    /// Is the account whose home is `home` signed in to this CLI?
    pub fn signed_in(&self, home: &str) -> bool {
        Path::new(home).join(self.signed_in_marker).is_file()
    }
}

/// OpenAI's `codex` CLI (multi-provider-codex §7, FR-18, FR-25).
pub(crate) const CODEX: VendorCli = VendorCli {
    binary: "codex",
    name: "Codex",
    npm_package: "@openai/codex",
    docs_url: "https://developers.openai.com/codex/cli",
    install_hint: "could not start codex — install it with `npm i -g @openai/codex`, then sign in from the Accounts modal",
    login_argv: &["login"],
    login_input: &[],
    home_env: "CODEX_HOME",
    signed_in_marker: "auth.json",
    env: &[],
};

/// xAI's `grok` CLI (multi-provider-grok FR-19, FR-24).
pub(crate) const GROK: VendorCli = VendorCli {
    binary: "grok",
    name: "Grok",
    npm_package: "@xai-official/grok",
    docs_url: "https://docs.x.ai/build/overview",
    install_hint: "could not start grok — install it with `npm i -g @xai-official/grok`, then sign in from the Accounts modal",
    login_argv: &["login"],
    login_input: &[],
    home_env: "GROK_HOME",
    // xAI's CLI docs list `GROK_HOME/auth.json` as "Cached OAuth2/API
    // credentials", the direct analogue of Codex's file.
    signed_in_marker: "auth.json",
    env: &[],
};

/// Google's `gemini` CLI (MP-6, FRAN-8; `specs/research/acp-transport.md` §2).
///
/// - `GEMINI_CLI_HOME` replaces the CLI's notion of the home directory: its
///   data lands in `<home>/.gemini/` (spike, 0.73.0) — hence the marker path.
///   `oauth_creds.json` is where a Google login is cached unless
///   `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE=true` moves it to encrypted storage
///   (read from the 0.73.0 bundle) — pinned off below, or the marker never
///   appears.
/// - There is no `login` subcommand: the CLI signs in from its own UI or over
///   ACP. The login is therefore `gemini --acp` driven over stdin —
///   `initialize`, then `authenticate` with `oauth-personal`, which in ACP mode
///   opens the browser with no consent prompt, caches the credential, records
///   `oauth-personal` as the selected auth type and only then answers; the
///   login ends on that answer (read from the bundle; NOT run here — no
///   Gemini account was signed in).
/// - `GEMINI_CLI_NO_RELAUNCH`: the CLI otherwise re-launches itself under a
///   second node with a bigger heap; the spike's handshake ran without that.
pub(crate) const GEMINI: VendorCli = VendorCli {
    binary: "gemini",
    name: "Gemini",
    npm_package: "@google/gemini-cli",
    docs_url: "https://geminicli.com/docs",
    install_hint: "could not start gemini — install it with `npm i -g @google/gemini-cli`, then sign in from the Accounts modal",
    login_argv: &["--acp"],
    login_input: &[
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}}"#,
        r#"{"jsonrpc":"2.0","id":2,"method":"authenticate","params":{"methodId":"oauth-personal"}}"#,
    ],
    home_env: "GEMINI_CLI_HOME",
    signed_in_marker: ".gemini/oauth_creds.json",
    env: &[
        ("GEMINI_CLI_NO_RELAUNCH", "true"),
        ("GEMINI_FORCE_ENCRYPTED_FILE_STORAGE", "false"),
    ],
};

/// Every vendor CLI, in the Accounts modal's catalog order (after `claude`).
pub(crate) const ALL: &[&VendorCli] = &[&CODEX, &GROK, &GEMINI];

#[cfg(test)]
mod tests {
    use super::*;

    const KINDS: [AccountKind; 6] = [
        AccountKind::ClaudeCodeOauth,
        AccountKind::OpenAiCompatible,
        AccountKind::CodexCli,
        AccountKind::GrokCli,
        AccountKind::GeminiCli,
        AccountKind::Pi,
    ];

    #[test]
    fn every_row_is_some_kind_s_cli_and_every_cli_kind_has_a_row_in_all() {
        // Rows are `const`s, so compared by binary (unique per row), not address.
        for cli in ALL {
            assert!(
                KINDS
                    .iter()
                    .any(|k| k.vendor_cli().is_some_and(|c| c.binary == cli.binary)),
                "{} has no account kind",
                cli.binary
            );
        }
        for kind in KINDS {
            if let Some(cli) = kind.vendor_cli() {
                assert!(ALL.iter().any(|c| c.binary == cli.binary), "{kind:?}");
            }
        }
    }

    #[test]
    fn a_cli_kind_serializes_as_its_binary_with_a_cli_suffix() {
        // contract/multi-account.ts derives the vendor kinds as
        // `${VendorCliRuntime}-cli`: the persisted value IS the binary + `-cli`.
        for kind in KINDS {
            if let Some(cli) = kind.vendor_cli() {
                assert_eq!(
                    serde_json::to_value(kind).unwrap(),
                    format!("{}-cli", cli.binary)
                );
            }
        }
    }

    #[test]
    fn signed_in_reads_the_marker_under_the_home() {
        let home = std::env::temp_dir().join(format!("francois-vendor-cli-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let home_str = home.to_string_lossy().into_owned();
        assert!(!GROK.signed_in(&home_str));
        std::fs::write(home.join(GROK.signed_in_marker), "{}").unwrap();
        assert!(GROK.signed_in(&home_str));
        let _ = std::fs::remove_dir_all(&home);
    }
}
