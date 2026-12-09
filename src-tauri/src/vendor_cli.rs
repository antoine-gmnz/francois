//! MP-2 (FRAN-4): what a vendor agent CLI needs from us to be spawned and
//! signed in — its binary, its install hint, its login command and the
//! variable that points it at an account home.
//!
//! A leaf, not a field defined inside `session::adapter::descriptor`, because
//! two domains read it: the session engine (through each runtime's
//! `ProviderDescriptor`, which references these rows) and `account/`, whose
//! login spawns must not depend on `session` (that would add an
//! `account<->session` cycle; see `scripts/quality/cycle-baseline.json`).

#[derive(Debug)]
pub(crate) struct VendorCli {
    /// The executable's base name, before any platform-specific extension.
    pub binary: &'static str,
    /// What a user sees when the CLI is not installed. Names the package,
    /// because "could not start codex" alone sends people to the wrong search.
    pub install_hint: &'static str,
    /// The arguments of the CLI's own interactive login.
    pub login_argv: &'static [&'static str],
    /// The variable that points the CLI at an account's own config dir.
    pub home_env: &'static str,
}

impl VendorCli {
    /// The program string to actually spawn — see `process_util::cli_program`
    /// for why this is not just `binary` on Windows.
    pub fn program(&self) -> String {
        crate::process_util::cli_program(self.binary)
    }
}

/// OpenAI's `codex` CLI (multi-provider-codex §7, FR-18, FR-25).
pub(crate) const CODEX: VendorCli = VendorCli {
    binary: "codex",
    install_hint: "could not start codex — install it with `npm i -g @openai/codex`, then sign in from the Accounts modal",
    login_argv: &["login"],
    home_env: "CODEX_HOME",
};

/// xAI's `grok` CLI (multi-provider-grok FR-19, FR-24).
pub(crate) const GROK: VendorCli = VendorCli {
    binary: "grok",
    install_hint: "could not start grok — install it with `npm i -g @xai-official/grok`, then sign in from the Accounts modal",
    login_argv: &["login"],
    home_env: "GROK_HOME",
};
