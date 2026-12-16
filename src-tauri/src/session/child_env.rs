//! session-env: per-session environment variables added to every turn child.
//!
//! A session may carry a small map of environment variables (`SessionCreateInput.env`),
//! snapshotted at creation, persisted with the session and added to every turn
//! process it spawns — the `claude` turn, the `/compact` side-run, a Codex
//! app-server, a Grok turn. Only keys under an allow-listed prefix are accepted
//! (`SESSION_ENV_KEY_PREFIXES`, exactly `["HAMEAU_"]` today), so a session can
//! never reach `PATH`, `LD_PRELOAD`, `NODE_OPTIONS`, `ANTHROPIC_*`, or any
//! variable the core sets itself (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
//! `GROK_HOME`, `CLAUDE_CODE_DISABLE_ADVISOR_TOOL`, `WSLENV`, `TERM`).
//!
//! The automatic entries, only when a `hameau` executable resolves on the
//! login-shell PATH:
//! - every session gets `HAMEAU_CONTROL=observed` and `HAMEAU_HOST=francois`.
//!   `HAMEAU_HOST` (Hameau protocol 1.1, forwarded by its hook as
//!   `x-hameau-host`) is what tells Hameau the session belongs to a host
//!   application: it keeps the session visible between two turns (Francois
//!   runs one `claude -p` per turn) and does not notify a second time —
//!   Francois already does. `observed` is a declaration of the session's
//!   control mode; on its own it does not stop Hameau's notifications;
//! - the session's *declarations* (FRAN-117, [`hameau_declarations`]): an
//!   orchestrator says `HAMEAU_ROLE=orchestrator` and names its team, a child
//!   names its orchestrator's team, and every session names its mission. They
//!   are derived from the session at each spawn, never persisted, so a rename
//!   reaches the next turn.
//!
//! Each one is set only when the session's own env does not carry that key
//! (explicit wins, per key). With no `hameau` and an empty map, nothing is
//! added: the spawn is byte-identical to the pre-feature one.
//!
//! `hameau` is only LOOKED UP on PATH (`process_util::resolve_program`); it is
//! never executed.

use crate::ipc::{AppError, ErrorCode};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// The session's own variables, key-sorted so the spawn order is stable.
pub type SessionEnvVars = BTreeMap<String, String>;

/// contract/session-env.ts `SESSION_ENV_KEY_PREFIXES`, same order. The single
/// source of truth for what a session may set; widening it is a spec change.
pub const SESSION_ENV_KEY_PREFIXES: &[&str] = &["HAMEAU_"];
/// contract/session-env.ts `MAX_SESSION_ENV_VARS`.
pub const MAX_SESSION_ENV_VARS: usize = 32;
/// contract/session-env.ts `MAX_SESSION_ENV_KEY_LENGTH` (bytes; keys are ASCII).
pub const MAX_SESSION_ENV_KEY_LENGTH: usize = 128;
/// contract/session-env.ts `MAX_SESSION_ENV_VALUE_LENGTH` (UTF-8 bytes).
pub const MAX_SESSION_ENV_VALUE_LENGTH: usize = 4096;

/// The program looked up on PATH — never run.
pub const HAMEAU_BIN: &str = "hameau";
pub const HAMEAU_CONTROL_VAR: &str = "HAMEAU_CONTROL";
pub const HAMEAU_CONTROL_OBSERVED: &str = "observed";
/// Hameau protocol 1.1: the host application a session belongs to.
pub const HAMEAU_HOST_VAR: &str = "HAMEAU_HOST";
pub const HAMEAU_HOST_FRANCOIS: &str = "francois";
/// What a detected Hameau adds, each only when the session did not set it.
const HAMEAU_AUTOMATIC: &[(&str, &str)] = &[
    (HAMEAU_CONTROL_VAR, HAMEAU_CONTROL_OBSERVED),
    (HAMEAU_HOST_VAR, HAMEAU_HOST_FRANCOIS),
];
pub const HAMEAU_ROLE_VAR: &str = "HAMEAU_ROLE";
pub const HAMEAU_ROLE_ORCHESTRATOR: &str = "orchestrator";
pub const HAMEAU_TEAM_VAR: &str = "HAMEAU_TEAM";
pub const HAMEAU_MISSION_VAR: &str = "HAMEAU_MISSION";
/// Hameau's `team` limit (`docs/spec/declarations.md`), in characters.
pub const HAMEAU_TEAM_MAX_CHARS: usize = 40;
/// Hameau's `title` limit, in characters.
pub const HAMEAU_MISSION_MAX_CHARS: usize = 120;
/// Prefix of a Francois team name: `fr-<orchestrator session id>`, 39 chars
/// for a uuid-v4 id.
const TEAM_PREFIX: &str = "fr-";

/// What a session is, as far as Hameau's declarations go — read off the
/// session when its turn context is snapshotted (session-env FR-13).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HameauIdentity {
    pub session_id: String,
    pub name: String,
    /// `SessionMeta.parentId` — the orchestrator that spawned it, even if that
    /// orchestrator has since been removed (the id is all the team needs).
    pub parent_id: Option<String>,
    /// `SessionMeta.orchestrator.is_some()`.
    pub orchestrator: bool,
    /// `SessionMeta.ticket.key`.
    pub ticket_key: Option<String>,
}

/// Hameau's own clean-up, applied before sending so the value is what Hameau
/// will show: control characters (newlines included) become spaces, runs of
/// whitespace become one space, both ends are trimmed, then the value is cut
/// to `max_chars` characters — on a char boundary, never mid-UTF-8 — and
/// trimmed again. Never fails; may return `""`.
pub fn clean_declaration(raw: &str, max_chars: usize) -> String {
    let spaced: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = collapsed.chars().take(max_chars).collect();
    cut.trim_end().to_string()
}

/// The team a session belongs to: an orchestrator's own, or its parent's.
/// Keyed by the orchestrator's session id, never its name, so two
/// orchestrators with the same name get two teams and a rename never splits
/// one. `None` for a session outside any fleet.
pub fn hameau_team(identity: &HameauIdentity) -> Option<String> {
    let owner = if identity.orchestrator {
        Some(identity.session_id.as_str())
    } else {
        identity.parent_id.as_deref()
    }?;
    let team = clean_declaration(&format!("{TEAM_PREFIX}{owner}"), HAMEAU_TEAM_MAX_CHARS);
    (team.len() > TEAM_PREFIX.len()).then_some(team)
}

/// The keys [`hameau_declarations`] may emit.
pub const HAMEAU_DECLARED_KEYS: &[&str] = &[HAMEAU_ROLE_VAR, HAMEAU_TEAM_VAR, HAMEAU_MISSION_VAR];

/// A composed child environment minus the declaration entries, for comparing
/// two turns' environments as a *process identity* (the Codex app-server's
/// reconnect check). A declaration is a label that changes on rename; it must
/// not make a live, long-lived child look like a different process. An
/// explicit session value under the same key is immutable anyway, so dropping
/// it from the comparison loses nothing.
pub fn process_identity_env(env: &[(String, String)]) -> Vec<(String, String)> {
    env.iter()
        .filter(|(k, _)| !HAMEAU_DECLARED_KEYS.contains(&k.as_str()))
        .cloned()
        .collect()
}

/// FRAN-117: the declarations a session makes to Hameau through its children's
/// environment (Hameau `docs/spec/declarations.md`, "The environment, at
/// launch"). Pure — whether they are applied at all is decided by
/// [`effective_session_env`] (Hameau detected) and an explicit session key
/// always wins there.
///
/// | session | variables |
/// |---|---|
/// | orchestrator | `HAMEAU_ROLE=orchestrator`, `HAMEAU_TEAM`, `HAMEAU_MISSION` |
/// | child (`parentId`) | `HAMEAU_TEAM` (its orchestrator's), `HAMEAU_MISSION` |
/// | plain | `HAMEAU_MISSION` |
///
/// `HAMEAU_CONTROL=observed` comes from the existing marker, for every
/// session — never `piloted`, which would hide a child's asks from Hameau
/// while the user is the one who answers them. `HAMEAU_MANAGER` is not used:
/// it wants the orchestrator's Claude session id, and the team is enough.
/// The mission is the Jira key when the session works a ticket, else the
/// session name; a value that cleans to `""` is omitted (in Hameau an empty
/// string would *clear* the key).
pub fn hameau_declarations(identity: &HameauIdentity) -> SessionEnvVars {
    let mut out = SessionEnvVars::new();
    if identity.orchestrator {
        out.insert(HAMEAU_ROLE_VAR.into(), HAMEAU_ROLE_ORCHESTRATOR.into());
    }
    if let Some(team) = hameau_team(identity) {
        out.insert(HAMEAU_TEAM_VAR.into(), team);
    }
    let title = identity
        .ticket_key
        .as_deref()
        .map(|k| clean_declaration(k, HAMEAU_MISSION_MAX_CHARS))
        .filter(|k| !k.is_empty())
        .unwrap_or_else(|| clean_declaration(&identity.name, HAMEAU_MISSION_MAX_CHARS));
    if !title.is_empty() {
        out.insert(HAMEAU_MISSION_VAR.into(), title);
    }
    out
}

/// Why one entry was refused — the `reason` of `SESSION_ENV_DENIED`'s detail
/// (contract/session-env.ts `SessionEnvDenialReason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Denial {
    /// Not under an allow-listed prefix (or nothing after the prefix).
    Prefix,
    /// Not `[A-Z_][A-Z0-9_]*`, or longer than the key cap.
    Name,
    /// Value over the byte cap.
    ValueTooLong,
    /// Value carries a NUL byte (cannot cross `execve`).
    ValueNul,
    /// More entries than `MAX_SESSION_ENV_VARS`.
    TooMany,
}

impl Denial {
    pub fn as_str(self) -> &'static str {
        match self {
            Denial::Prefix => "prefix",
            Denial::Name => "name",
            Denial::ValueTooLong => "valueTooLong",
            Denial::ValueNul => "valueNul",
            Denial::TooMany => "tooMany",
        }
    }
}

fn valid_name(key: &str) -> bool {
    let bytes = key.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_SESSION_ENV_KEY_LENGTH
        && (bytes[0].is_ascii_uppercase() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
}

/// cli-companion FR-12: `FRANCOIS_` belongs to the core (the caller identity
/// it injects). Refused before the allow-list is even consulted, so widening
/// `SESSION_ENV_KEY_PREFIXES` can never let a session forge it.
fn reserved_prefix(key: &str) -> bool {
    key.starts_with(crate::caller_identity::RESERVED_PREFIX)
}

fn allowed_prefix(key: &str) -> bool {
    SESSION_ENV_KEY_PREFIXES
        .iter()
        .any(|p| key.len() > p.len() && key.starts_with(p))
}

/// One entry's verdict. Name before prefix, so `hameau_x` reads as a bad name
/// rather than as "not allowed".
pub fn check_entry(key: &str, value: &str) -> Result<(), Denial> {
    if !valid_name(key) {
        return Err(Denial::Name);
    }
    if reserved_prefix(key) || !allowed_prefix(key) {
        return Err(Denial::Prefix);
    }
    if value.len() > MAX_SESSION_ENV_VALUE_LENGTH {
        return Err(Denial::ValueTooLong);
    }
    if value.contains('\0') {
        return Err(Denial::ValueNul);
    }
    Ok(())
}

/// `session_create`'s gate: the first refused entry fails the WHOLE create
/// with `SESSION_ENV_DENIED` (detail `{ key?, reason }`) — nothing is created,
/// nothing is silently dropped.
pub fn validate_session_env(env: &SessionEnvVars) -> Result<(), AppError> {
    if env.len() > MAX_SESSION_ENV_VARS {
        return Err(AppError::with_detail(
            ErrorCode::SessionEnvDenied,
            format!("a session carries at most {MAX_SESSION_ENV_VARS} environment variables"),
            serde_json::json!({ "reason": Denial::TooMany.as_str() }),
        ));
    }
    for (key, value) in env {
        if let Err(denial) = check_entry(key, value) {
            let message = match denial {
                Denial::Prefix => format!(
                    "{key} is not an allowed session variable (allowed prefixes: {})",
                    SESSION_ENV_KEY_PREFIXES.join(", ")
                ),
                Denial::Name => format!(
                    "{key:?} is not a valid variable name ([A-Z_][A-Z0-9_]*, at most {MAX_SESSION_ENV_KEY_LENGTH} chars)"
                ),
                Denial::ValueTooLong => format!(
                    "{key}'s value is longer than {MAX_SESSION_ENV_VALUE_LENGTH} bytes"
                ),
                Denial::ValueNul => format!("{key}'s value contains a NUL byte"),
                Denial::TooMany => unreachable!("count is checked above"),
            };
            return Err(AppError::with_detail(
                ErrorCode::SessionEnvDenied,
                message,
                serde_json::json!({ "key": key, "reason": denial.as_str() }),
            ));
        }
    }
    Ok(())
}

/// The load path's version of the gate: a persisted record is not trusted
/// either (a hand-edited `sessions.json` must not smuggle `PATH` in), but one
/// bad entry costs only that entry, never the session — the same best-effort
/// rule every other persisted field follows. Anything past the count cap is
/// dropped in key order.
pub fn sanitize_persisted(raw: Option<&serde_json::Value>) -> SessionEnvVars {
    let Some(obj) = raw.and_then(|v| v.as_object()) else {
        return SessionEnvVars::new();
    };
    obj.iter()
        .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
        .filter(|(k, v)| check_entry(k, v).is_ok())
        .collect::<SessionEnvVars>()
        .into_iter()
        .take(MAX_SESSION_ENV_VARS)
        .collect()
}

/// The entries a session ADDS to its children: its own map, plus — only when
/// Hameau is installed — `HAMEAU_CONTROL=observed`, `HAMEAU_HOST=francois`
/// and the session's `declared` entries ([`hameau_declarations`]), each one
/// only when the session did not set that key itself (explicit wins, key by
/// key, whatever its value). Re-checked against the allow-list here too, so
/// no construction path can bypass it.
pub fn effective_session_env(
    env: &SessionEnvVars,
    declared: &SessionEnvVars,
    hameau_detected: bool,
) -> SessionEnvVars {
    let mut out: SessionEnvVars = env
        .iter()
        .filter(|(k, v)| check_entry(k, v).is_ok())
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if hameau_detected {
        let automatic = HAMEAU_AUTOMATIC
            .iter()
            .copied()
            .chain(declared.iter().map(|(k, v)| (k.as_str(), v.as_str())));
        for (k, v) in automatic {
            if !out.contains_key(k) && check_entry(k, v).is_ok() {
                out.insert(k.to_string(), v.to_string());
            }
        }
    }
    out
}

/// A child's environment with the session's entries appended to the one the
/// core built (`base`: account home, WSLENV, …), plus the Hameau entries
/// [`effective_session_env`] adds. The core's entries always
/// win — a key already in `base` is never overridden, whatever the allow-list
/// says. Under WSL each added key is forwarded through the existing `WSLENV`
/// entry (`KEY/u`), merged rather than duplicated, exactly as `advisor_env`
/// does. Nothing to add ⇒ `base` is returned untouched.
pub fn with_session_env(
    mut base: Vec<(String, String)>,
    env: &SessionEnvVars,
    declared: &SessionEnvVars,
    hameau_detected: bool,
    runtime: &str,
) -> Vec<(String, String)> {
    let added: Vec<(String, String)> = effective_session_env(env, declared, hameau_detected)
        .into_iter()
        .filter(|(k, _)| !base.iter().any(|(b, _)| b == k))
        .collect();
    if added.is_empty() {
        return base;
    }
    let wsl_entries: Vec<String> = added.iter().map(|(k, _)| format!("{k}/u")).collect();
    base.extend(added);
    if runtime == "wsl" {
        let refs: Vec<&str> = wsl_entries.iter().map(String::as_str).collect();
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

/// The pure half of Hameau detection: is there a `hameau` executable on the
/// PATH `resolve` searches? Injected so no test depends on the machine.
pub fn detect_hameau(resolve: impl FnOnce(&str) -> Option<PathBuf>) -> bool {
    resolve(HAMEAU_BIN).is_some()
}

/// Is Hameau installed? Resolved at most once per app run against the
/// login-shell PATH (`process_util::resolve_program`) — installing or removing
/// it takes effect on the next launch. Under `cfg(test)` it is always `false`,
/// so every pre-existing environment assertion in the suite stays independent
/// of whether the machine running it has Hameau.
pub fn hameau_detected() -> bool {
    if cfg!(test) {
        return false;
    }
    static DETECTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *DETECTED.get_or_init(|| detect_hameau(crate::process_util::resolve_program))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn francois_keys_are_reserved_whatever_the_allow_list() {
        for key in [
            "FRANCOIS_SESSION_TOKEN",
            "FRANCOIS_SESSION_ID",
            "FRANCOIS_SOCKET",
            "FRANCOIS_X",
        ] {
            assert!(reserved_prefix(key), "{key}");
            assert_eq!(check_entry(key, "x"), Err(Denial::Prefix), "{key}");
            let e = validate_session_env(&env(&[(key, "x")])).unwrap_err();
            assert_eq!(e.detail.as_ref().unwrap()["reason"], "prefix");
        }
        assert!(!reserved_prefix("HAMEAU_FRANCOIS_X"));
    }

    fn env(pairs: &[(&str, &str)]) -> SessionEnvVars {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn denial(e: &AppError) -> (Option<String>, String) {
        let d = e.detail.clone().expect("detail");
        (
            d.get("key").and_then(|k| k.as_str()).map(String::from),
            d["reason"].as_str().unwrap().to_string(),
        )
    }

    #[test]
    fn the_allow_list_is_exactly_hameau() {
        assert_eq!(SESSION_ENV_KEY_PREFIXES, &["HAMEAU_"]);
    }

    #[test]
    fn allow_listed_keys_pass_and_an_empty_map_is_valid() {
        assert!(validate_session_env(&SessionEnvVars::new()).is_ok());
        assert!(validate_session_env(&env(&[
            ("HAMEAU_CONTROL", "observed"),
            ("HAMEAU_X_1", ""),
            ("HAMEAU__", "v"),
        ]))
        .is_ok());
    }

    #[test]
    fn every_variable_the_core_sets_itself_is_refused() {
        // The guarantee that a session can never override the core's own
        // environment comes from the prefix allow-list — pinned here, one by one.
        for key in [
            "CLAUDE_CONFIG_DIR",
            "CODEX_HOME",
            "GROK_HOME",
            "CLAUDE_CODE_DISABLE_ADVISOR_TOOL",
            "WSLENV",
            "PATH",
            "TERM",
            "PI_CODING_AGENT_DIR",
            "LD_PRELOAD",
            "DYLD_INSERT_LIBRARIES",
            "NODE_OPTIONS",
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_BASE_URL",
            "HOME",
        ] {
            let e = validate_session_env(&env(&[(key, "x")])).unwrap_err();
            assert_eq!(e.code, ErrorCode::SessionEnvDenied, "{key}");
            assert_eq!(denial(&e), (Some(key.to_string()), "prefix".into()));
        }
    }

    #[test]
    fn bad_names_are_refused_as_names() {
        let long = format!("HAMEAU_{}", "A".repeat(MAX_SESSION_ENV_KEY_LENGTH));
        for key in [
            "",
            "hameau_control",
            "HAMEAU-CONTROL",
            "HAMEAU CONTROL",
            "HAMEAU_X=Y",
            "1HAMEAU_X",
            "HAMEAU_É",
            long.as_str(),
        ] {
            let e = validate_session_env(&env(&[(key, "x")])).unwrap_err();
            assert_eq!(denial(&e).1, "name", "{key:?}");
        }
        // The bare prefix names nothing under it.
        let e = validate_session_env(&env(&[("HAMEAU_", "x")])).unwrap_err();
        assert_eq!(denial(&e).1, "prefix");
    }

    #[test]
    fn values_are_bounded_and_nul_free() {
        let at_cap = "v".repeat(MAX_SESSION_ENV_VALUE_LENGTH);
        assert!(validate_session_env(&env(&[("HAMEAU_X", &at_cap)])).is_ok());
        let over = "v".repeat(MAX_SESSION_ENV_VALUE_LENGTH + 1);
        let e = validate_session_env(&env(&[("HAMEAU_X", &over)])).unwrap_err();
        assert_eq!(denial(&e), (Some("HAMEAU_X".into()), "valueTooLong".into()));
        let e = validate_session_env(&env(&[("HAMEAU_X", "a\0b")])).unwrap_err();
        assert_eq!(denial(&e), (Some("HAMEAU_X".into()), "valueNul".into()));
    }

    #[test]
    fn the_entry_count_is_capped() {
        let at_cap: SessionEnvVars = (0..MAX_SESSION_ENV_VARS)
            .map(|i| (format!("HAMEAU_{i}"), "v".into()))
            .collect();
        assert!(validate_session_env(&at_cap).is_ok());
        let mut over = at_cap;
        over.insert("HAMEAU_EXTRA".into(), "v".into());
        let e = validate_session_env(&over).unwrap_err();
        assert_eq!(denial(&e), (None, "tooMany".into()));
    }

    #[test]
    fn the_payload_shape_deserializes_from_the_contract_json() {
        // `session_create`'s `env` argument: a JSON object of strings.
        let parsed: Option<SessionEnvVars> =
            serde_json::from_value(serde_json::json!({ "HAMEAU_CONTROL": "observed" })).unwrap();
        assert_eq!(parsed, Some(env(&[("HAMEAU_CONTROL", "observed")])));
        let absent: Option<SessionEnvVars> =
            serde_json::from_value(serde_json::Value::Null).unwrap();
        assert_eq!(absent, None);
        // Non-string values are a transport-level refusal, never coerced.
        assert!(
            serde_json::from_value::<SessionEnvVars>(serde_json::json!({ "HAMEAU_X": 1 })).is_err()
        );
        assert!(serde_json::from_value::<SessionEnvVars>(serde_json::json!(["HAMEAU_X"])).is_err());
        // And it round-trips byte-for-byte.
        let map = env(&[("HAMEAU_A", "1"), ("HAMEAU_B", "two words")]);
        let back: SessionEnvVars =
            serde_json::from_value(serde_json::to_value(&map).unwrap()).unwrap();
        assert_eq!(back, map);
    }

    #[test]
    fn a_persisted_map_keeps_only_valid_entries() {
        let raw = serde_json::json!({
            "HAMEAU_CONTROL": "answer",
            "PATH": "/evil",
            "HAMEAU_NUM": 3,
            "hameau_x": "y",
        });
        assert_eq!(
            sanitize_persisted(Some(&raw)),
            env(&[("HAMEAU_CONTROL", "answer")])
        );
        assert!(sanitize_persisted(None).is_empty());
        assert!(sanitize_persisted(Some(&serde_json::json!("nope"))).is_empty());
        let many: serde_json::Map<String, serde_json::Value> = (0..MAX_SESSION_ENV_VARS + 5)
            .map(|i| (format!("HAMEAU_{i:02}"), serde_json::json!("v")))
            .collect();
        assert_eq!(
            sanitize_persisted(Some(&serde_json::Value::Object(many))).len(),
            MAX_SESSION_ENV_VARS
        );
    }

    #[test]
    fn without_hameau_and_without_env_the_base_is_untouched() {
        let base = vec![("CLAUDE_CONFIG_DIR".to_string(), "/a".to_string())];
        assert_eq!(
            with_session_env(
                base.clone(),
                &SessionEnvVars::new(),
                &SessionEnvVars::new(),
                false,
                "native"
            ),
            base
        );
        assert_eq!(
            with_session_env(
                base.clone(),
                &SessionEnvVars::new(),
                &SessionEnvVars::new(),
                false,
                "wsl"
            ),
            base,
            "no WSLENV entry is invented when nothing is added"
        );
        assert!(with_session_env(
            Vec::new(),
            &SessionEnvVars::new(),
            &SessionEnvVars::new(),
            false,
            "native"
        )
        .is_empty());
    }

    #[test]
    fn hameau_detected_adds_observed_control() {
        assert_eq!(
            with_session_env(
                Vec::new(),
                &SessionEnvVars::new(),
                &SessionEnvVars::new(),
                true,
                "native"
            ),
            vec![
                ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
                ("HAMEAU_HOST".to_string(), "francois".to_string()),
            ]
        );
    }

    #[test]
    fn an_explicit_hameau_control_wins_over_the_automatic_one() {
        let out = with_session_env(
            Vec::new(),
            &env(&[("HAMEAU_CONTROL", "answer")]),
            &SessionEnvVars::new(),
            true,
            "native",
        );
        assert_eq!(
            out,
            vec![
                ("HAMEAU_CONTROL".to_string(), "answer".to_string()),
                ("HAMEAU_HOST".to_string(), "francois".to_string()),
            ]
        );
    }

    #[test]
    fn an_explicit_hameau_host_wins_over_the_automatic_one() {
        let out = with_session_env(
            Vec::new(),
            &env(&[("HAMEAU_HOST", "other")]),
            &SessionEnvVars::new(),
            true,
            "native",
        );
        assert_eq!(
            out,
            vec![
                ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
                ("HAMEAU_HOST".to_string(), "other".to_string()),
            ]
        );
        // Both explicit: nothing automatic survives.
        let both = env(&[("HAMEAU_CONTROL", "answer"), ("HAMEAU_HOST", "other")]);
        assert_eq!(
            effective_session_env(&both, &SessionEnvVars::new(), true),
            both
        );
        // Under WSL the explicit value is what crosses, once.
        let wsl = with_session_env(
            Vec::new(),
            &env(&[("HAMEAU_HOST", "other")]),
            &SessionEnvVars::new(),
            true,
            "wsl",
        );
        let map: BTreeMap<&str, &str> = wsl.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(map["HAMEAU_HOST"], "other");
        assert_eq!(wsl.iter().filter(|(k, _)| k == "HAMEAU_HOST").count(), 1);
    }

    #[test]
    fn a_session_reloaded_after_a_restart_gets_both_markers_again() {
        // The markers are never persisted: they are recomputed at every spawn
        // from the persisted map, so a reopened session carries them too.
        let reloaded = sanitize_persisted(Some(&serde_json::json!({ "HAMEAU_MISSION": "m" })));
        assert_eq!(
            with_session_env(
                Vec::new(),
                &reloaded,
                &SessionEnvVars::new(),
                true,
                "native"
            ),
            vec![
                ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
                ("HAMEAU_HOST".to_string(), "francois".to_string()),
                ("HAMEAU_MISSION".to_string(), "m".to_string()),
            ]
        );
        assert!(sanitize_persisted(None).is_empty());
        assert!(with_session_env(
            Vec::new(),
            &sanitize_persisted(None),
            &SessionEnvVars::new(),
            false,
            "wsl"
        )
        .is_empty());
    }

    #[test]
    fn session_entries_append_after_the_core_entries_in_key_order() {
        let base = vec![("CODEX_HOME".to_string(), "/h".to_string())];
        let out = with_session_env(
            base,
            &env(&[("HAMEAU_B", "2"), ("HAMEAU_A", "1")]),
            &SessionEnvVars::new(),
            false,
            "native",
        );
        assert_eq!(
            out,
            vec![
                ("CODEX_HOME".to_string(), "/h".to_string()),
                ("HAMEAU_A".to_string(), "1".to_string()),
                ("HAMEAU_B".to_string(), "2".to_string()),
            ]
        );
    }

    #[test]
    fn the_core_entries_can_never_be_overridden() {
        // Even a map that bypassed validation cannot reach a core variable:
        // the allow-list is re-applied, and a base key always wins.
        let smuggled = env(&[
            ("CLAUDE_CONFIG_DIR", "/evil"),
            ("CLAUDE_CODE_DISABLE_ADVISOR_TOOL", "0"),
            ("PATH", "/evil"),
        ]);
        let base = vec![("CLAUDE_CONFIG_DIR".to_string(), "/a".to_string())];
        assert_eq!(
            with_session_env(
                base.clone(),
                &smuggled,
                &SessionEnvVars::new(),
                false,
                "native"
            ),
            base
        );
        let base = vec![
            ("HAMEAU_CONTROL".to_string(), "core".to_string()),
            ("HAMEAU_HOST".to_string(), "core".to_string()),
        ];
        assert_eq!(
            with_session_env(
                base.clone(),
                &env(&[("HAMEAU_CONTROL", "x"), ("HAMEAU_HOST", "y")]),
                &SessionEnvVars::new(),
                true,
                "native"
            ),
            base
        );
    }

    #[test]
    fn under_wsl_added_keys_ride_the_existing_wslenv_entry() {
        let base = vec![
            ("CLAUDE_CONFIG_DIR".to_string(), "D:\\a".to_string()),
            ("WSLENV".to_string(), "CLAUDE_CONFIG_DIR/up".to_string()),
        ];
        let out = with_session_env(
            base,
            &env(&[("HAMEAU_X", "1")]),
            &SessionEnvVars::new(),
            true,
            "wsl",
        );
        let wslenv: Vec<&(String, String)> = out.iter().filter(|(k, _)| k == "WSLENV").collect();
        assert_eq!(wslenv.len(), 1, "merged, never a second WSLENV: {out:?}");
        let entries: Vec<&str> = wslenv[0].1.split(':').collect();
        assert!(entries.contains(&"CLAUDE_CONFIG_DIR/up"), "{entries:?}");
        assert!(entries.contains(&"HAMEAU_CONTROL/u"), "{entries:?}");
        assert!(entries.contains(&"HAMEAU_HOST/u"), "{entries:?}");
        assert!(entries.contains(&"HAMEAU_X/u"), "{entries:?}");
        // Native never touches WSLENV.
        let native = with_session_env(
            Vec::new(),
            &env(&[("HAMEAU_X", "1")]),
            &SessionEnvVars::new(),
            false,
            "native",
        );
        assert!(native.iter().all(|(k, _)| k != "WSLENV"));
    }

    #[test]
    fn under_wsl_without_a_base_wslenv_one_is_created() {
        let out = with_session_env(
            Vec::new(),
            &SessionEnvVars::new(),
            &SessionEnvVars::new(),
            true,
            "wsl",
        );
        let map: BTreeMap<&str, &str> = out.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(map["HAMEAU_CONTROL"], "observed");
        assert_eq!(map["HAMEAU_HOST"], "francois");
        assert!(map["WSLENV"].split(':').any(|e| e == "HAMEAU_CONTROL/u"));
        assert!(map["WSLENV"].split(':').any(|e| e == "HAMEAU_HOST/u"));
    }

    #[test]
    fn detection_only_asks_the_resolver_about_hameau() {
        let asked = std::cell::RefCell::new(Vec::new());
        assert!(detect_hameau(|bin| {
            asked.borrow_mut().push(bin.to_string());
            Some(PathBuf::from("/usr/local/bin/hameau"))
        }));
        assert_eq!(*asked.borrow(), vec!["hameau".to_string()]);
        assert!(!detect_hameau(|_| None));
    }

    /// FRAN-116: Hameau installs a `hameau.cmd` shim on Windows (no `.exe`).
    /// Detection must find it through the real resolver — and the shim, which
    /// would fail loudly if run, proves it is only looked at.
    #[cfg(windows)]
    #[test]
    fn a_windows_hameau_cmd_shim_is_detected_without_being_run() {
        let dir =
            std::env::temp_dir().join(format!("francois-hameau-cmd-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let ran = dir.join("ran");
        std::fs::write(
            dir.join("hameau.cmd"),
            format!(
                "@echo off\r\necho ran> \"{}\"\r\nexit /b 1\r\n",
                ran.display()
            ),
        )
        .unwrap();
        let path = std::env::join_paths([dir.clone()]).unwrap();
        let found = detect_hameau(|bin| crate::process_util::resolve_program_in(&path, bin));
        let resolved = crate::process_util::resolve_program_in(&path, HAMEAU_BIN);
        let ran_exists = ran.exists();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(found, "hameau.cmd must count as installed");
        assert_eq!(resolved, Some(dir.join("hameau.cmd")));
        assert!(!ran_exists, "hameau is looked up, never executed");
    }

    #[cfg(unix)]
    #[test]
    fn a_unix_hameau_is_detected_only_when_executable_and_never_run() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("francois-hameau-sh-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let ran = dir.join("ran");
        let bin = dir.join("hameau");
        std::fs::write(
            &bin,
            format!("#!/bin/sh\ntouch '{}'\nexit 1\n", ran.display()),
        )
        .unwrap();
        let path = std::env::join_paths([dir.clone()]).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o644)).unwrap();
        let without_x = detect_hameau(|b| crate::process_util::resolve_program_in(&path, b));
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let with_x = detect_hameau(|b| crate::process_util::resolve_program_in(&path, b));
        let ran_exists = ran.exists();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!without_x, "a non-executable file is not an install");
        assert!(with_x);
        assert!(!ran_exists, "hameau is looked up, never executed");
    }

    #[test]
    fn an_empty_path_detects_no_hameau() {
        let dir =
            std::env::temp_dir().join(format!("francois-hameau-none-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = std::env::join_paths([dir.clone()]).unwrap();
        let found = detect_hameau(|b| crate::process_util::resolve_program_in(&path, b));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!found);
    }

    #[test]
    fn the_test_build_never_consults_the_machine() {
        // Whatever this machine has installed, the suite sees no Hameau — the
        // pre-existing exact-environment assertions depend on it.
        assert!(!hameau_detected());
    }

    // ---- FRAN-117: declarations ----

    fn ident(id: &str, name: &str) -> HameauIdentity {
        HameauIdentity {
            session_id: id.into(),
            name: name.into(),
            ..Default::default()
        }
    }

    #[test]
    fn a_plain_session_declares_only_its_mission() {
        assert_eq!(
            hameau_declarations(&ident("s1", "Fix login")),
            env(&[("HAMEAU_MISSION", "Fix login")])
        );
    }

    #[test]
    fn an_orchestrator_and_its_child_share_one_team_keyed_by_id() {
        let orch = HameauIdentity {
            orchestrator: true,
            ..ident("abc", "Release")
        };
        let child = HameauIdentity {
            parent_id: Some("abc".into()),
            ..ident("def", "step-1")
        };
        assert_eq!(
            hameau_declarations(&orch),
            env(&[
                ("HAMEAU_MISSION", "Release"),
                ("HAMEAU_ROLE", "orchestrator"),
                ("HAMEAU_TEAM", "fr-abc"),
            ])
        );
        assert_eq!(
            hameau_declarations(&child),
            env(&[("HAMEAU_MISSION", "step-1"), ("HAMEAU_TEAM", "fr-abc")])
        );
    }

    #[test]
    fn a_uuid_team_fits_hameaus_limit_and_a_longer_id_is_cut() {
        let uuid = "0f8e2c3a-1b2c-4d5e-8f90-123456789abc";
        let team = hameau_team(&HameauIdentity {
            orchestrator: true,
            ..ident(uuid, "x")
        })
        .unwrap();
        assert_eq!(team, format!("fr-{uuid}"));
        assert!(team.chars().count() <= HAMEAU_TEAM_MAX_CHARS);
        let long = hameau_team(&HameauIdentity {
            orchestrator: true,
            ..ident(&"a".repeat(80), "x")
        })
        .unwrap();
        assert_eq!(long.chars().count(), HAMEAU_TEAM_MAX_CHARS);
        // No fleet ⇒ no team; an id that cleans to nothing ⇒ no team.
        assert_eq!(hameau_team(&ident("s", "x")), None);
        assert_eq!(
            hameau_team(&HameauIdentity {
                parent_id: Some(" \n".into()),
                ..ident("s", "x")
            }),
            None
        );
    }

    #[test]
    fn the_ticket_key_wins_over_the_name() {
        let with_ticket = HameauIdentity {
            ticket_key: Some("FRAN-117".into()),
            ..ident("s", "Some name")
        };
        assert_eq!(
            hameau_declarations(&with_ticket)["HAMEAU_MISSION"],
            "FRAN-117"
        );
        // A blank key falls back to the name.
        let blank = HameauIdentity {
            ticket_key: Some("  ".into()),
            ..ident("s", "Some name")
        };
        assert_eq!(hameau_declarations(&blank)["HAMEAU_MISSION"], "Some name");
    }

    #[test]
    fn an_empty_name_declares_no_mission_rather_than_clearing_it() {
        assert!(hameau_declarations(&ident("s", " \r\n\t ")).is_empty());
    }

    #[test]
    fn cleaning_mirrors_hameau_and_never_splits_a_character() {
        assert_eq!(clean_declaration("  a\r\nb\t\tc  ", 120), "a b c");
        assert_eq!(clean_declaration("a\u{0}b", 120), "a b");
        // 4-byte characters straddling the cut: counted, never split.
        let emoji = "😀".repeat(130);
        let cut = clean_declaration(&emoji, HAMEAU_MISSION_MAX_CHARS);
        assert_eq!(cut.chars().count(), 120);
        assert_eq!(
            clean_declaration("é".repeat(200).as_str(), 120)
                .chars()
                .count(),
            120
        );
        // A cut that lands on a space is re-trimmed.
        assert_eq!(clean_declaration("abc def", 4), "abc");
        // Every cleaned value passes the session-env gate.
        let v = clean_declaration(&format!("x\0{}", "é".repeat(5000)), 120);
        assert!(check_entry(HAMEAU_MISSION_VAR, &v).is_ok());
    }

    #[test]
    fn declarations_apply_only_with_hameau_and_under_explicit_keys() {
        let declared = env(&[("HAMEAU_MISSION", "auto"), ("HAMEAU_TEAM", "fr-1")]);
        assert!(effective_session_env(&SessionEnvVars::new(), &declared, false).is_empty());
        assert_eq!(
            effective_session_env(&env(&[("HAMEAU_MISSION", "")]), &declared, true),
            env(&[
                ("HAMEAU_CONTROL", "observed"),
                ("HAMEAU_HOST", "francois"),
                ("HAMEAU_MISSION", ""),
                ("HAMEAU_TEAM", "fr-1"),
            ])
        );
        // A declared entry still has to pass the allow-list.
        assert_eq!(
            effective_session_env(&SessionEnvVars::new(), &env(&[("PATH", "/evil")]), true),
            env(&[("HAMEAU_CONTROL", "observed"), ("HAMEAU_HOST", "francois")])
        );
    }

    #[test]
    fn the_process_identity_ignores_declarations_only() {
        let a = vec![
            ("CODEX_HOME".to_string(), "/h".to_string()),
            ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
            ("HAMEAU_MISSION".to_string(), "old".to_string()),
            ("HAMEAU_TEAM".to_string(), "fr-1".to_string()),
        ];
        let mut b = a.clone();
        b[2].1 = "new".into();
        assert_eq!(process_identity_env(&a), process_identity_env(&b));
        assert_eq!(process_identity_env(&a), a[..2].to_vec());
    }

    #[test]
    fn under_wsl_declarations_ride_the_single_wslenv_entry() {
        let declared = env(&[("HAMEAU_MISSION", "m"), ("HAMEAU_TEAM", "fr-1")]);
        let out = with_session_env(Vec::new(), &SessionEnvVars::new(), &declared, true, "wsl");
        let wslenv: Vec<_> = out.iter().filter(|(k, _)| k == "WSLENV").collect();
        assert_eq!(wslenv.len(), 1);
        for k in ["HAMEAU_CONTROL/u", "HAMEAU_MISSION/u", "HAMEAU_TEAM/u"] {
            assert!(wslenv[0].1.split(':').any(|e| e == k), "{k}: {out:?}");
        }
    }
}
