//! jira-cohorte-bridge FR-2–FR-5 (JI-9, FRAN-36): the Jira ↔ cohorte link — pure functions,
//! no I/O, no state. **The key prefix is the whole link** (spec §10.1): cohorte 4.2 derives a
//! ticket's id from its title (`slug(title, 48)`, immutable, `-2`, `-3`… on collision) and has no
//! reference field, so Francois files the cohorte ticket titled `"<KEY> <name>"` and the id starts
//! with the lowercased key. A **title check** resolves the one ambiguity the normalisation
//! creates (`A_1-2 …` and `A-1 2 …` both slug to `a-1-2-…`).
//!
//! Stable seam for the stack above (JI-10 mirror, JI-11 checkpoints/CP4, JI-12 settings): every
//! "which Jira ticket is this cohorte ticket" / "which cohorte ticket is this Jira ticket" answer
//! goes through [`jira_key_of`] / [`find_cohorte_ticket`]; callers hand in plain
//! [`Candidate`]s, never cohorte's own types, so this module has no dependency on `cohorte`.
//!
//! FR-5 hook (JI-13, FRAN-40): a cohorte version that exposes a `ref` field puts it in
//! [`Candidate::jira_ref`]. When it holds a Jira key it wins over the prefix rule, both ways
//! (`Via::Ref`). cohorte 4.2.0 has no such field, so today every caller passes `None` — the
//! documents parser fills it only once a schema advertises it.

use super::bridge::StageGroup;
use super::{is_issue_key, project_of};
use crate::ipc::{AppError, ErrorCode};

/// FR-3: cohorte cuts the slug at 48 chars; refusing keys whose `norm` is longer than 40 keeps
/// at least 7 chars of slug after the prefix, so the cut never reaches into the key.
pub const KEY_PREFIX_MAX: usize = 40;
/// cohorte's `slug(title, 48)`.
pub const COHORTE_ID_MAX: usize = 48;
/// FR-8: the title is one line, at most this many chars.
pub const TITLE_MAX_CHARS: usize = 120;

/// FR-2: the key lowercased with `_` → `-` (`ORB-412` → `orb-412`, `A_1-7` → `a-1-7`).
pub fn norm_key(key: &str) -> String {
    key.trim().to_ascii_lowercase().replace('_', "-")
}

/// What a filed ticket's id starts with: `norm(key)`. An id equal to it, or followed by `-`,
/// carries the key ([`id_matches`]).
pub fn expected_id_prefix(key: &str) -> String {
    norm_key(key)
}

/// FR-3: refuse to file a key whose prefix could be cut by cohorte's 48-char slug.
pub fn check_fileable(key: &str) -> Result<(), AppError> {
    if !is_issue_key(key.trim()) {
        return Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            "That is not a Jira issue key.",
            serde_json::json!({ "field": "key" }),
        ));
    }
    if norm_key(key).len() > KEY_PREFIX_MAX {
        return Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            format!("{key} is too long to carry into a cohorte id (at most {KEY_PREFIX_MAX} characters)."),
            serde_json::json!({ "field": "key" }),
        ));
    }
    Ok(())
}

/// FR-8: `"<KEY> <short name>"` on one line, at most 120 chars (the key is never cut). An empty
/// name gives the bare key.
pub fn cohorte_title(key: &str, name: &str) -> String {
    let key = key.trim();
    let flat: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if flat.is_empty() {
        return key.to_string();
    }
    let room = TITLE_MAX_CHARS.saturating_sub(key.chars().count() + 1);
    let cut: String = flat.chars().take(room).collect();
    format!("{key} {}", cut.trim_end())
}

/// cohorte 4.2.0's `slug(s, max)` (`ui/dist-server/shared/blocks.js`): NFKD with the combining
/// marks dropped, lowercase, every run of non-`[a-z0-9]` → `-`, dashes trimmed, cut at `max`,
/// trailing dashes trimmed, `ticket` when nothing is left. The NFKD step is approximated by
/// folding the Latin-1/Latin Extended-A letters a title realistically carries (`é` → `e`); any
/// other non-ASCII char becomes a separator, as cohorte's regex makes it once unaccented.
pub fn cohorte_slug(s: &str, max: usize) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in s.chars().map(fold) {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(c);
        } else {
            dash = true;
        }
    }
    let cut: String = out.chars().take(max).collect();
    let cut = cut.trim_end_matches('-');
    if cut.is_empty() {
        "ticket".to_string()
    } else {
        cut.to_string()
    }
}

fn fold(c: char) -> char {
    match c {
        'À'..='Å' | 'à'..='å' | 'Ā' | 'ā' | 'Ă' | 'ă' | 'Ą' | 'ą' => 'a',
        'Ç' | 'ç' | 'Ć' | 'ć' | 'Č' | 'č' => 'c',
        'È'..='Ë' | 'è'..='ë' | 'Ē' | 'ē' | 'Ė' | 'ė' | 'Ę' | 'ę' | 'Ě' | 'ě' => 'e',
        'Ì'..='Ï' | 'ì'..='ï' | 'Ī' | 'ī' | 'Į' | 'į' => 'i',
        'Ñ' | 'ñ' | 'Ń' | 'ń' | 'Ň' | 'ň' => 'n',
        'Ò'..='Ö' | 'ò'..='ö' | 'Ō' | 'ō' | 'Ő' | 'ő' => 'o',
        'Ù'..='Ü' | 'ù'..='ü' | 'Ū' | 'ū' | 'Ů' | 'ů' | 'Ű' | 'ű' => 'u',
        'Ý' | 'ý' | 'ÿ' | 'Ÿ' => 'y',
        'Š' | 'š' | 'Ś' | 'ś' => 's',
        'Ž' | 'ž' | 'Ź' | 'ź' | 'Ż' | 'ż' => 'z',
        'Ř' | 'ř' => 'r',
        'Ď' | 'ď' => 'd',
        'Ť' | 'ť' => 't',
        _ => c,
    }
}

/// FR-8: the id cohorte will give a ticket titled `title` when nothing else has it — the preview.
/// The actual id may carry `-2`… (collision); [`id_matches`] accepts that.
pub fn expected_id(title: &str) -> String {
    cohorte_slug(title, COHORTE_ID_MAX)
}

/// The id side of FR-3: `id` equals `norm(key)` or starts with `norm(key) + '-'`.
/// `orb-41` never matches `orb-412-…`.
pub fn id_matches(key: &str, id: &str) -> bool {
    let p = norm_key(key);
    !p.is_empty() && (id == p || id.strip_prefix(&p).is_some_and(|r| r.starts_with('-')))
}

/// The title side of FR-3: `title` starts with `key` (case-insensitively, the exact key with its
/// `_`) followed by a space or the end.
pub fn title_matches(key: &str, title: &str) -> bool {
    let key = key.trim().as_bytes();
    let t = title.trim_start().as_bytes();
    !key.is_empty()
        && t.len() >= key.len()
        && t[..key.len()].eq_ignore_ascii_case(key)
        && t.get(key.len()).is_none_or(|b| *b == b' ')
}

/// A cohorte ticket as the link sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate<'a> {
    pub id: &'a str,
    pub title: &'a str,
    /// `CohorteTicket.status`.
    pub status: &'a str,
    /// `CohorteTicket.updated` (ISO 8601 — compares as text).
    pub updated: &'a str,
    /// FR-5 hook: a `ref` field, when a cohorte version exposes one (never in 4.2.0).
    pub jira_ref: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Via {
    Prefix,
    Ref,
}

/// A `ref` that holds a Jira key decides alone (FR-5); anything else falls back to the prefix.
fn ref_key<'a>(c: &Candidate<'a>) -> Option<&'a str> {
    c.jira_ref.map(str::trim).filter(|r| is_issue_key(r))
}

/// FR-3 for one candidate: does it carry `key`, and how.
pub fn links_to(key: &str, c: &Candidate) -> Option<Via> {
    if let Some(r) = ref_key(c) {
        return r.eq_ignore_ascii_case(key.trim()).then_some(Via::Ref);
    }
    (id_matches(key, c.id) && title_matches(key, c.title)).then_some(Via::Prefix)
}

/// FR-4: the Jira key a cohorte ticket is linked to, tested **only** against the mapped Jira
/// project keys: the id matches `^<norm(P)>-(\d+)(-|$)` and the title starts with `<P>-<n>`.
/// When two mapped projects match the id the title decides; when it matches neither, unlinked.
pub fn jira_key_of(c: &Candidate, mapped: &[String]) -> Option<(String, Via)> {
    if let Some(r) = ref_key(c) {
        return mapped
            .iter()
            .any(|p| p.eq_ignore_ascii_case(project_of(r)))
            .then(|| (r.to_ascii_uppercase(), Via::Ref));
    }
    mapped.iter().find_map(|p| {
        let rest = c.id.strip_prefix(&norm_key(p))?.strip_prefix('-')?;
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        let after = &rest[digits.len()..];
        if digits.is_empty()
            || digits.starts_with('0')
            || !(after.is_empty() || after.starts_with('-'))
        {
            return None;
        }
        let key = format!("{p}-{digits}");
        title_matches(&key, c.title).then_some((key, Via::Prefix))
    })
}

// ---------- jira-multi-account FR-49: whose Jira a root's keys are ----------

/// A Jira project mapped to a Francois project of one cohorte root. The prefix in a cohorte id
/// does not say its site: the mapping does.
#[derive(Clone, Debug, PartialEq)]
pub struct RootMapping {
    /// The Jira project key.
    pub project: String,
    pub site: String,
    pub connection_id: String,
}

/// The sites `project` comes from in this root. Two or more: a key of it is **ambiguous** —
/// nobody can say which ticket a cohorte id names, and it is not guessed.
pub fn sites_of<'a>(mappings: &'a [RootMapping], project: &str) -> Vec<&'a str> {
    let mut sites: Vec<&str> = mappings
        .iter()
        .filter(|m| m.project == project)
        .map(|m| m.site.as_str())
        .collect();
    sites.sort_unstable();
    sites.dedup();
    sites
}

/// The mappings a cohorte ticket of the root may be linked through: the ones of no ambiguous key,
/// one per project.
pub fn linkable(mappings: &[RootMapping]) -> Vec<RootMapping> {
    let mut out: Vec<RootMapping> = Vec::new();
    for m in mappings {
        let known = out.iter().any(|o| o.project == m.project);
        if !known && sites_of(mappings, &m.project).len() == 1 {
            out.push(m.clone());
        }
    }
    out
}

/// `<site>/<KEY>`: how the mirror's memory and the CP4 watch name a linked ticket.
pub fn site_key(site: &str, key: &str) -> String {
    format!("{site}/{key}")
}

/// FR-3's answer for one Jira key: the cohorte ticket that carries it, and the others that do too.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub id: String,
    pub status: String,
    pub via: Via,
    /// *also filed as …* — every other matching id, most recently updated first.
    pub others: Vec<String>,
}

/// FR-3: among `tickets`, the one linked to `key` — the most recently `updated` that is not
/// `rejected` (a rejected one only when nothing else matches); the rest go to `others`.
pub fn find_cohorte_ticket(key: &str, tickets: &[Candidate]) -> Option<Found> {
    let mut hits: Vec<(&Candidate, Via)> = tickets
        .iter()
        .filter_map(|c| links_to(key, c).map(|v| (c, v)))
        .collect();
    // Not rejected first, then the most recently updated, then the id (stable).
    hits.sort_by(|(a, _), (b, _)| {
        (a.status == "rejected")
            .cmp(&(b.status == "rejected"))
            .then_with(|| b.updated.cmp(a.updated))
            .then_with(|| a.id.cmp(b.id))
    });
    let mut it = hits.into_iter();
    let (first, via) = it.next()?;
    let mut rest: Vec<&Candidate> = it.map(|(c, _)| c).collect();
    rest.sort_by(|a, b| b.updated.cmp(a.updated).then_with(|| a.id.cmp(b.id)));
    Some(Found {
        id: first.id.to_string(),
        status: first.status.to_string(),
        via,
        others: rest.iter().map(|c| c.id.to_string()).collect(),
    })
}

/// FR-10: a linked ticket is **active** (cohorte drives it, so jira-tickets' writes are off)
/// while its status is neither `done` nor `rejected` and its feature is not `abandoned`.
pub fn is_active(status: &str, feature_phase: Option<&str>) -> bool {
    !matches!(status, "done" | "rejected") && feature_phase != Some("abandoned")
}

/// FR-12: a linked ticket's stage group. A feature in phase `abandoned` reads as `rejected`;
/// an unknown future status is `intake` (never mirrored by default).
pub fn stage_group(status: &str, feature_phase: Option<&str>) -> StageGroup {
    if feature_phase == Some("abandoned") {
        return StageGroup::Rejected;
    }
    match status {
        "backlog" => StageGroup::Backlog,
        "framing" | "building" | "checkpoint" => StageGroup::Working,
        "pr" => StageGroup::Review,
        "acceptance" => StageGroup::Acceptance,
        "done" => StageGroup::Done,
        "rejected" => StageGroup::Rejected,
        _ => StageGroup::Intake,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c<'a>(id: &'a str, title: &'a str) -> Candidate<'a> {
        Candidate {
            id,
            title,
            status: "backlog",
            updated: "2026-12-10T10:00:00.000Z",
            jira_ref: None,
        }
    }

    fn mapped(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|k| k.to_string()).collect()
    }

    /// The same vectors as `src/lib/cohorte-jira-root.test.ts`.
    #[test]
    fn a_root_says_the_site_and_a_key_of_two_sites_is_ambiguous() {
        const A: &str = "acme.atlassian.net";
        const B: &str = "client-b.atlassian.net";
        let m = |project: &str, site: &str, id: &str| RootMapping {
            project: project.into(),
            site: site.into(),
            connection_id: id.into(),
        };
        let root = [
            m("WEB", A, "a"),
            m("ORB", A, "a"),
            m("WEB", B, "b"),
            // Two accounts of one site: one ticket, not two.
            m("ORB", A, "a2"),
            m("DOC", B, "b"),
        ];
        assert_eq!(sites_of(&root, "WEB"), vec![A, B]);
        assert_eq!(sites_of(&root, "ORB"), vec![A]);
        assert!(sites_of(&root, "NEW").is_empty());
        assert_eq!(linkable(&root), vec![root[1].clone(), root[4].clone()]);
        assert_eq!(linkable(&root[..2]), root[..2].to_vec());
    }

    #[test]
    fn norm_lowercases_and_turns_underscores_into_dashes() {
        assert_eq!(norm_key("ORB-412"), "orb-412");
        assert_eq!(norm_key("A_1-7"), "a-1-7");
        assert_eq!(norm_key(" X2_Y-10 "), "x2-y-10");
        assert_eq!(expected_id_prefix("ORB-412"), "orb-412");
    }

    #[test]
    fn the_title_is_key_then_name_on_one_line() {
        assert_eq!(
            cohorte_title("ORB-412", "OAuth state retry"),
            "ORB-412 OAuth state retry"
        );
        assert_eq!(
            cohorte_title("ORB-412", "  two\nlines\t here "),
            "ORB-412 two lines here"
        );
        assert_eq!(cohorte_title("ORB-412", "   "), "ORB-412");
        let long = cohorte_title("ORB-412", &"x".repeat(300));
        assert_eq!(long.chars().count(), TITLE_MAX_CHARS);
        assert!(long.starts_with("ORB-412 x"));
    }

    /// The slug is cohorte's: pinned by the 4.2.0 fixture (`ORB-412 OAuth state retry` →
    /// `orb-412-oauth-state-retry`, `A_1-7 Under score key` → `a-1-7-under-score-key`).
    #[test]
    fn the_expected_id_is_cohortes_slug_cut_at_48() {
        assert_eq!(
            expected_id("ORB-412 OAuth state retry"),
            "orb-412-oauth-state-retry"
        );
        assert_eq!(
            expected_id("A_1-7 Under score key"),
            "a-1-7-under-score-key"
        );
        assert_eq!(
            expected_id("ORB-412 Réessai de l'état — OAuth!"),
            "orb-412-reessai-de-l-etat-oauth"
        );
        assert_eq!(expected_id("!!!"), "ticket");
        let id = expected_id("ORB-412 the oauth state is lost when the callback is retried twice");
        assert_eq!(id, "orb-412-the-oauth-state-is-lost-when-the-callbac");
        assert_eq!(id.len(), 48);
        // A cut that lands on a separator does not leave a trailing dash.
        assert!(!expected_id(&format!("ORB-412 {}", "abcd ".repeat(20))).ends_with('-'));
    }

    #[test]
    fn a_key_too_long_for_the_slug_is_refused() {
        assert!(check_fileable("ORB-412").is_ok());
        let long = format!("{}-1", "A".repeat(39)); // norm = 41 chars
        assert_eq!(
            check_fileable(&long).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        let edge = format!("{}-1", "A".repeat(38)); // 40 chars
        assert!(check_fileable(&edge).is_ok());
        assert_eq!(
            check_fileable("not a key").unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn jira_to_cohorte_and_back_round_trip() {
        for (key, name) in [
            ("ORB-412", "OAuth state retry"),
            ("A_1-7", "Under score key"),
            ("X2-10", "Digits in the project"),
            ("ORB-412", ""),
        ] {
            let title = cohorte_title(key, name);
            let id = expected_id(&title);
            assert!(id.starts_with(&expected_id_prefix(key)), "{id}");
            let t = c(&id, &title);
            assert_eq!(links_to(key, &t), Some(Via::Prefix), "{key}");
            let project = project_of(key).to_string();
            assert_eq!(
                jira_key_of(&t, &[project]),
                Some((key.to_string(), Via::Prefix)),
                "{key}"
            );
        }
    }

    #[test]
    fn cohortes_collision_suffix_still_links() {
        let t = c("orb-412-oauth-state-retry-2", "ORB-412 OAuth state retry");
        assert_eq!(links_to("ORB-412", &t), Some(Via::Prefix));
        assert_eq!(
            jira_key_of(&t, &mapped(&["ORB"])),
            Some(("ORB-412".into(), Via::Prefix))
        );
        // The bare key as a title (`ORB-412` → id `orb-412`) is linked too.
        assert!(links_to("ORB-412", &c("orb-412", "ORB-412")).is_some());
    }

    #[test]
    fn a_shorter_key_never_matches_a_longer_number() {
        let t = c("orb-412-oauth", "ORB-412 OAuth");
        assert!(!id_matches("ORB-41", "orb-412-oauth"));
        assert_eq!(links_to("ORB-41", &t), None);
        assert!(!title_matches("ORB-41", "ORB-412 OAuth"));
    }

    #[test]
    fn an_id_without_the_prefix_is_unlinked() {
        let t = c("oauth-state-retry", "OAuth state retry");
        assert_eq!(links_to("ORB-412", &t), None);
        assert_eq!(jira_key_of(&t, &mapped(&["ORB"])), None);
        // The id carries the prefix but the title was renamed away from the key: unlinked.
        let renamed = c("orb-412-oauth", "OAuth retry");
        assert_eq!(links_to("ORB-412", &renamed), None);
        assert_eq!(jira_key_of(&renamed, &mapped(&["ORB"])), None);
    }

    #[test]
    fn an_unmapped_project_is_never_tested() {
        let t = c("orb-412-oauth", "ORB-412 OAuth");
        assert_eq!(jira_key_of(&t, &mapped(&[])), None);
        assert_eq!(jira_key_of(&t, &mapped(&["DOC", "INF"])), None);
    }

    /// FR-3 / §7: `A_1-2 …` and `A-1 2 …` both slug to `a-1-2-…` — the title decides.
    #[test]
    fn the_title_resolves_the_underscore_ambiguity() {
        let underscore = c("a-1-2-fix", "A_1-2 fix");
        let dash = c("a-1-2-fix", "A-1 2 fix");
        assert_eq!(links_to("A_1-2", &underscore), Some(Via::Prefix));
        assert_eq!(links_to("A_1-2", &dash), None);
        assert_eq!(links_to("A-1", &dash), Some(Via::Prefix));
        assert_eq!(links_to("A-1", &underscore), None);
        let both = mapped(&["A", "A_1"]);
        assert_eq!(
            jira_key_of(&underscore, &both),
            Some(("A_1-2".into(), Via::Prefix))
        );
        assert_eq!(jira_key_of(&dash, &both), Some(("A-1".into(), Via::Prefix)));
        // Only `A` mapped: the `A_1-2` ticket matches A's id pattern but not its title.
        assert_eq!(jira_key_of(&underscore, &mapped(&["A"])), None);
    }

    #[test]
    fn the_title_check_is_case_insensitive_and_needs_a_boundary() {
        assert!(title_matches("ORB-412", "orb-412 lower"));
        assert!(title_matches("ORB-412", "ORB-412"));
        assert!(!title_matches("ORB-412", "ORB-4123 other"));
        assert!(!title_matches("ORB-412", "ORB-412: colon"));
        assert!(!title_matches("A_1-7", "A-1-7 dash"));
    }

    #[test]
    fn several_matches_pick_the_latest_that_is_not_rejected() {
        let mut old = c("orb-412-a", "ORB-412 a");
        old.updated = "2026-12-01T00:00:00Z";
        let mut newer = c("orb-412-b", "ORB-412 b");
        newer.updated = "2026-12-05T00:00:00Z";
        let mut rejected = c("orb-412-c", "ORB-412 c");
        rejected.updated = "2026-12-09T00:00:00Z";
        rejected.status = "rejected";
        let other = c("orb-413-x", "ORB-413 x");
        let found = find_cohorte_ticket("ORB-412", &[old, newer, rejected.clone(), other]).unwrap();
        assert_eq!(found.id, "orb-412-b");
        assert_eq!(found.others, vec!["orb-412-c", "orb-412-a"]);
        // Only a rejected one: it is still the link (shown as rejected, so it is not active).
        let only = find_cohorte_ticket("ORB-412", &[rejected]).unwrap();
        assert_eq!(
            (only.id.as_str(), only.status.as_str()),
            ("orb-412-c", "rejected")
        );
        assert_eq!(
            find_cohorte_ticket("ORB-999", &[c("orb-412-a", "ORB-412 a")]),
            None
        );
    }

    /// FR-5: a `ref` holding a Jira key wins over the prefix, both ways; a `ref` that is not a
    /// key is ignored (the prefix rule applies).
    #[test]
    fn a_ref_field_wins_over_the_prefix() {
        let mut t = c("some-other-slug", "Renamed by hand");
        t.jira_ref = Some("ORB-412");
        assert_eq!(links_to("ORB-412", &t), Some(Via::Ref));
        assert_eq!(
            jira_key_of(&t, &mapped(&["ORB"])),
            Some(("ORB-412".into(), Via::Ref))
        );
        assert_eq!(jira_key_of(&t, &mapped(&["DOC"])), None);
        let mut prefixed = c("orb-412-x", "ORB-412 x");
        prefixed.jira_ref = Some("ORB-9");
        assert_eq!(links_to("ORB-412", &prefixed), None);
        assert_eq!(links_to("ORB-9", &prefixed), Some(Via::Ref));
        prefixed.jira_ref = Some("not a key");
        assert_eq!(links_to("ORB-412", &prefixed), Some(Via::Prefix));
    }

    #[test]
    fn activity_and_stage_groups_follow_fr10_and_fr12() {
        assert!(is_active("framing", Some("autopilot")));
        assert!(is_active("validate", None));
        assert!(!is_active("done", None));
        assert!(!is_active("rejected", None));
        assert!(!is_active("building", Some("abandoned")));
        assert_eq!(stage_group("validate", None), StageGroup::Intake);
        assert_eq!(stage_group("discussion", None), StageGroup::Intake);
        assert_eq!(stage_group("backlog", None), StageGroup::Backlog);
        assert_eq!(stage_group("checkpoint", None), StageGroup::Working);
        assert_eq!(stage_group("pr", None), StageGroup::Review);
        assert_eq!(stage_group("acceptance", None), StageGroup::Acceptance);
        assert_eq!(stage_group("done", None), StageGroup::Done);
        assert_eq!(
            stage_group("building", Some("abandoned")),
            StageGroup::Rejected
        );
    }
}
