//! cli-companion caller identity (FRAN-12, FR-10..FR-14). A leaf: the CLI
//! server (`cli/`) and the session engine (`session/`) both read it.
//!
//! Every turn child the core spawns carries `FRANCOIS_SOCKET`,
//! `FRANCOIS_SESSION_ID` and `FRANCOIS_SESSION_TOKEN`, so a `francois` CLI run
//! from inside a session can prove which session it speaks for. The token is
//! 32 bytes from the OS CSPRNG, hex-encoded, minted per session per app
//! process on the first turn spawn and held **in memory only** — this module
//! is the only owner. Nothing here is `Serialize`, and `CallerToken`'s `Debug`
//! is redacted, so a token cannot reach a persisted file, an event, a log line
//! or a diagnostic by accident. An app restart starts from an empty registry:
//! a child still holding the old token is refused (`CLI_CALLER_INVALID`) and
//! its next turn receives a fresh one.
//!
//! Only turn spawns call `turn_env`; the SHELL PTY, the remote-control PTY
//! and the probes never do (FR-10).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// contract/cli-companion.ts `CLI_ENV`.
pub const ENV_SOCKET: &str = "FRANCOIS_SOCKET";
pub const ENV_SESSION_ID: &str = "FRANCOIS_SESSION_ID";
pub const ENV_TOKEN: &str = "FRANCOIS_SESSION_TOKEN";
/// FR-12: the reserved prefix no session variable may use.
pub const RESERVED_PREFIX: &str = "FRANCOIS_";

const TOKEN_BYTES: usize = 32;

/// A session token. `Debug` never prints the secret.
#[derive(Clone, PartialEq, Eq)]
pub struct CallerToken(String);

impl CallerToken {
    /// 32 CSPRNG bytes, lowercase hex (64 chars). `None` only when the OS
    /// refuses randomness — the caller then injects no identity at all rather
    /// than a weak one.
    fn mint() -> Option<Self> {
        let mut bytes = [0u8; TOKEN_BYTES];
        getrandom::fill(&mut bytes).ok()?;
        Some(Self(bytes.iter().map(|b| format!("{b:02x}")).collect()))
    }
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for CallerToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CallerToken(<redacted>)")
    }
}

/// Constant-time equality over the bytes: every byte is visited whatever the
/// first mismatch, so the comparison leaks no prefix length. The length check
/// leaks only that the lengths differ, and every live token has the same one.
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The live tokens of this app process, by session id.
#[derive(Default)]
pub struct TokenRegistry {
    tokens: Mutex<HashMap<String, CallerToken>>,
}

impl TokenRegistry {
    /// The session's token, minted on first use (FR-11).
    pub fn token_for(&self, session_id: &str) -> Option<CallerToken> {
        let mut map = self.tokens.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(t) = map.get(session_id) {
            return Some(t.clone());
        }
        let token = CallerToken::mint()?;
        map.insert(session_id.to_string(), token.clone());
        Some(token)
    }

    /// FR-11: removing a session revokes its token immediately.
    pub fn revoke(&self, session_id: &str) {
        self.tokens
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(session_id);
    }

    /// FR-13: does `token` match the live token of `session_id`? An unknown
    /// or revoked session never matches.
    pub fn verify(&self, session_id: &str, token: &str) -> bool {
        let map = self.tokens.lock().unwrap_or_else(|p| p.into_inner());
        map.get(session_id)
            .is_some_and(|t| ct_eq(t.0.as_bytes(), token.as_bytes()))
    }
}

/// The process-wide registry: one app process, one set of tokens.
pub fn registry() -> &'static TokenRegistry {
    static REGISTRY: OnceLock<TokenRegistry> = OnceLock::new();
    REGISTRY.get_or_init(TokenRegistry::default)
}

static ADDRESS: OnceLock<String> = OnceLock::new();

/// Record this build's CLI address (FR-1). Called by `cli::start` whether or
/// not this instance ends up serving it: the address is a property of the
/// build, and a child of a serverless second instance reaching the first one
/// is refused loudly (`CLI_CALLER_INVALID`) rather than silently anonymous.
pub fn set_address(address: String) {
    let _ = ADDRESS.set(address);
}

fn address() -> Option<&'static str> {
    ADDRESS.get().map(String::as_str)
}

/// FR-10: forget any identity this app process itself inherited, so no child
/// that does not get one explicitly (the SHELL PTY, the remote-control PTY,
/// the probes) can pass for a session. Call before any thread is spawned.
pub fn scrub_inherited() {
    for key in [ENV_SOCKET, ENV_SESSION_ID, ENV_TOKEN] {
        std::env::remove_var(key);
    }
}

/// FR-10: the three variables for one session. Pure. `address` is `None`
/// only when the build has no computable address; the id and token still
/// ride, and the CLI falls back to its own production address.
pub fn caller_vars(
    address: Option<&str>,
    session_id: &str,
    token: &CallerToken,
) -> Vec<(String, String)> {
    let mut out = Vec::with_capacity(3);
    if let Some(a) = address {
        out.push((ENV_SOCKET.to_string(), a.to_string()));
    }
    out.push((ENV_SESSION_ID.to_string(), session_id.to_string()));
    out.push((ENV_TOKEN.to_string(), token.expose().to_string()));
    out
}

/// `base` with the caller variables added. The core's values always win
/// (FR-12): any `FRANCOIS_*` entry already in `base` is dropped first. Under
/// WSL each key is forwarded through the one `WSLENV` entry as `KEY/u` —
/// never `/p`: the socket address is not a path to translate. Pure.
pub fn with_caller_vars(
    mut base: Vec<(String, String)>,
    vars: Vec<(String, String)>,
    runtime: &str,
) -> Vec<(String, String)> {
    if vars.is_empty() {
        return base;
    }
    base.retain(|(k, _)| !k.starts_with(RESERVED_PREFIX));
    let entries: Vec<String> = vars.iter().map(|(k, _)| format!("{k}/u")).collect();
    base.extend(vars);
    if runtime == "wsl" {
        let refs: Vec<&str> = entries.iter().map(String::as_str).collect();
        match base.iter_mut().find(|(k, _)| k == "WSLENV") {
            Some((_, v)) => *v = crate::wsl::merge_wsl_env(Some(v), &refs),
            None => base.push((
                "WSLENV".to_string(),
                crate::wsl::merge_wsl_env(std::env::var("WSLENV").ok().as_deref(), &refs),
            )),
        }
    }
    base
}

/// This session's three variables, minting its token on first use — for a
/// spawn path that layers its own environment (`/compact`).
pub fn session_vars(session_id: &str) -> Vec<(String, String)> {
    registry()
        .token_for(session_id)
        .map(|t| caller_vars(address(), session_id, &t))
        .unwrap_or_default()
}

/// The glue every turn spawn calls: `base` plus this session's identity,
/// minting its token on first use.
pub fn turn_env(
    base: Vec<(String, String)>,
    session_id: &str,
    runtime: &str,
) -> Vec<(String, String)> {
    turn_env_with(registry(), address(), base, session_id, runtime)
}

pub(crate) fn turn_env_with(
    registry: &TokenRegistry,
    address: Option<&str>,
    base: Vec<(String, String)>,
    session_id: &str,
    runtime: &str,
) -> Vec<(String, String)> {
    match registry.token_for(session_id) {
        Some(token) => with_caller_vars(base, caller_vars(address, session_id, &token), runtime),
        None => base,
    }
}

/// Only the caller variables of an environment — what a runtime that does not
/// forward the whole execution environment (the OpenAI loop's tool processes)
/// still hands to its children.
pub fn caller_subset(env: &[(String, String)]) -> Vec<(String, String)> {
    env.iter()
        .filter(|(k, _)| k == ENV_SOCKET || k == ENV_SESSION_ID || k == ENV_TOKEN)
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get<'a>(env: &'a [(String, String)], key: &str) -> Option<&'a str> {
        env.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    #[test]
    fn a_token_is_64_lowercase_hex_chars_and_unique_per_session() {
        let r = TokenRegistry::default();
        let a = r.token_for("s1").unwrap();
        let b = r.token_for("s2").unwrap();
        assert_eq!(a.expose().len(), 64);
        assert!(a
            .expose()
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)));
        assert_ne!(a, b);
        assert_eq!(r.token_for("s1").unwrap(), a, "stable within one process");
    }

    #[test]
    fn verify_accepts_only_the_live_token_of_that_session() {
        let r = TokenRegistry::default();
        let t = r.token_for("s1").unwrap();
        let other = r.token_for("s2").unwrap();
        assert!(r.verify("s1", t.expose()));
        assert!(!r.verify("s1", other.expose()), "another session's token");
        assert!(!r.verify("s2", t.expose()));
        assert!(!r.verify("nope", t.expose()), "unknown session");
        assert!(!r.verify("s1", ""));
        assert!(!r.verify("s1", &t.expose()[..63]));
        let mut flipped = t.expose().to_string();
        flipped.replace_range(63.., if flipped.ends_with('0') { "1" } else { "0" });
        assert!(!r.verify("s1", &flipped));
    }

    #[test]
    fn revoking_a_session_refuses_its_token_and_a_later_spawn_gets_a_new_one() {
        let r = TokenRegistry::default();
        let t = r.token_for("s1").unwrap();
        r.revoke("s1");
        assert!(!r.verify("s1", t.expose()));
        let fresh = r.token_for("s1").unwrap();
        assert_ne!(fresh, t);
    }

    #[test]
    fn a_new_registry_an_app_restart_refuses_the_old_token() {
        let before = TokenRegistry::default();
        let old = before.token_for("s1").unwrap();
        let after = TokenRegistry::default();
        assert!(!after.verify("s1", old.expose()));
        let new = after.token_for("s1").unwrap();
        assert_ne!(new, old);
        assert!(after.verify("s1", new.expose()));
    }

    #[test]
    fn debug_never_prints_the_token() {
        let r = TokenRegistry::default();
        let t = r.token_for("s1").unwrap();
        let shown = format!("{t:?}");
        assert!(!shown.contains(t.expose()));
        assert!(shown.contains("redacted"));
    }

    #[test]
    fn ct_eq_compares_whole_byte_strings() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"ab"));
        assert!(ct_eq(b"", b""));
    }

    #[test]
    fn turn_env_adds_the_three_variables_natively() {
        let r = TokenRegistry::default();
        let env = turn_env_with(
            &r,
            Some(r"\\.\pipe\francois-me"),
            vec![("CLAUDE_CONFIG_DIR".into(), "/acct".into())],
            "s1",
            "native",
        );
        assert_eq!(get(&env, ENV_SOCKET), Some(r"\\.\pipe\francois-me"));
        assert_eq!(get(&env, ENV_SESSION_ID), Some("s1"));
        let token = get(&env, ENV_TOKEN).unwrap();
        assert!(r.verify("s1", token));
        assert_eq!(get(&env, "CLAUDE_CONFIG_DIR"), Some("/acct"));
        assert!(get(&env, "WSLENV").is_none(), "no WSLENV invented natively");
    }

    #[test]
    fn without_an_address_the_id_and_token_still_ride() {
        let r = TokenRegistry::default();
        let env = turn_env_with(&r, None, Vec::new(), "s1", "native");
        assert!(get(&env, ENV_SOCKET).is_none());
        assert_eq!(get(&env, ENV_SESSION_ID), Some("s1"));
        assert!(get(&env, ENV_TOKEN).is_some());
    }

    #[test]
    fn the_cores_values_win_over_any_francois_entry_in_base() {
        let r = TokenRegistry::default();
        let env = turn_env_with(
            &r,
            Some("/sock"),
            vec![
                (ENV_SESSION_ID.into(), "forged".into()),
                (ENV_TOKEN.into(), "forged".into()),
                ("FRANCOIS_OTHER".into(), "x".into()),
            ],
            "s1",
            "native",
        );
        assert_eq!(env.iter().filter(|(k, _)| k == ENV_SESSION_ID).count(), 1);
        assert_eq!(get(&env, ENV_SESSION_ID), Some("s1"));
        assert_ne!(get(&env, ENV_TOKEN), Some("forged"));
        assert!(get(&env, "FRANCOIS_OTHER").is_none());
    }

    #[test]
    fn under_wsl_the_keys_merge_into_the_one_wslenv_entry_as_u() {
        let r = TokenRegistry::default();
        let env = turn_env_with(
            &r,
            Some("/sock"),
            vec![("WSLENV".into(), "CLAUDE_CONFIG_DIR/up".into())],
            "s1",
            "wsl",
        );
        let wslenv: Vec<_> = env.iter().filter(|(k, _)| k == "WSLENV").collect();
        assert_eq!(wslenv.len(), 1, "merged, not duplicated");
        let v = &wslenv[0].1;
        assert!(v.contains("CLAUDE_CONFIG_DIR/up"));
        for k in [ENV_SOCKET, ENV_SESSION_ID, ENV_TOKEN] {
            assert!(v.contains(&format!("{k}/u")), "{v}");
            assert!(
                !v.contains(&format!("{k}/up")),
                "never path-translated: {v}"
            );
        }
    }

    /// FR-10's "absent" half: the SHELL PTY, the remote-control PTY and the
    /// probes never get an identity because nothing but a turn spawn ever asks
    /// for one, and the app scrubs what it inherited (`scrub_inherited`).
    /// Pinned by source scan: only the two turn spawn sites may call the
    /// minting entry points (`turn_env` — every runtime's turn via
    /// `start_runtime`; `session_vars` — the `/compact` side-run). A new
    /// caller must be a turn child, or must not call them.
    #[test]
    fn only_turn_spawns_mint_an_identity() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut callers: Vec<String> = Vec::new();
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) != Some("rs")
                    || path.ends_with("caller_identity.rs")
                {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                if text.contains("caller_identity::turn_env(")
                    || text.contains("caller_identity::session_vars(")
                {
                    let rel = path.strip_prefix(&root).unwrap();
                    callers.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        callers.sort();
        assert_eq!(
            callers,
            vec!["session/commands/turn.rs", "session/runtime_bridge.rs"]
        );
    }

    #[test]
    fn scrub_inherited_removes_the_three_keys_from_the_process() {
        // Only ever sets keys no other test reads.
        for key in [ENV_SOCKET, ENV_SESSION_ID, ENV_TOKEN] {
            std::env::set_var(key, "inherited");
        }
        scrub_inherited();
        for key in [ENV_SOCKET, ENV_SESSION_ID, ENV_TOKEN] {
            assert!(std::env::var_os(key).is_none(), "{key}");
        }
    }

    #[test]
    fn caller_subset_keeps_only_the_three_keys() {
        let env = vec![
            ("CLAUDE_CONFIG_DIR".to_string(), "/a".to_string()),
            (ENV_SOCKET.to_string(), "/s".to_string()),
            (ENV_SESSION_ID.to_string(), "s1".to_string()),
            (ENV_TOKEN.to_string(), "t".to_string()),
            ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
        ];
        let keys: Vec<_> = caller_subset(&env).into_iter().map(|(k, _)| k).collect();
        assert_eq!(keys, vec![ENV_SOCKET, ENV_SESSION_ID, ENV_TOKEN]);
    }
}
