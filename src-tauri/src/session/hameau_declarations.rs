//! session-env FR-13 to FR-17 (FRAN-117): what a session declares to Hameau
//! through its children's environment — role, team and mission — following
//! Hameau's declarations protocol (`docs/spec/declarations.md`, "The
//! environment, at launch"). Pure: whether the declarations are applied at
//! all (Hameau detected, explicit keys win) is decided by
//! `child_env::effective_session_env`, which re-exports this module.

use super::child_env::SessionEnvVars;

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::child_env::check_entry;

    fn env(pairs: &[(&str, &str)]) -> SessionEnvVars {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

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
}
