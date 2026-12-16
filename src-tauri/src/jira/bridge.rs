//! jira-cohorte-bridge JI-9 (FRAN-36): the bridge's model and its JI-9 behaviour.
//!
//!  * **Settings** (FR-21–FR-23): the model and its save are `bridge_settings` (JI-12),
//!    re-exported here.
//!  * **One key in one root** (FR-3, FR-10), [`link_in`] / [`drive_in`]: the cohorte ticket that
//!    carries it, and whether it drives it. Which root a ticket is of, and FR-1's gate, are
//!    `roots`' (jira-multi-account FR-49). Nothing spawns, nothing calls Jira.
//!  * **The draft** (FR-8), [`draft`]: a Jira ticket → cohorte's relayed `ticket create`.
//!
//! The link itself is `link.rs` (pure). Nothing here writes a file or logs ticket text.

use super::client::Issue;
use super::link::{self, Candidate, Found};
use super::{project_of, ConnectionSettings, CriteriaSource};
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};

// The settings model, its validation, its save and the per-concern accessors live in
// `bridge_settings` (JI-12); re-exported here so `bridge::StageGroup` etc. stay the stable paths.
pub use super::bridge_settings::{
    load_cohorte_settings, JiraCohorteSettings, JiraCohorteTable, StageGroup, StageMapping,
};

// ---------- FR-1 + FR-10: is this ticket driven by cohorte ----------

/// A Jira key's cohorte link, as the core derives it on demand (FR-6: never stored).
#[derive(Clone, Debug, PartialEq)]
pub struct KeyLink {
    pub root: String,
    pub found: Found,
    /// The linked ticket's feature phase, when the poller has seen its feature.
    pub phase: Option<String>,
}

impl KeyLink {
    /// FR-10: cohorte drives it — writes are `skipped: cohorte`.
    pub fn is_active(&self) -> bool {
        link::is_active(&self.found.status, self.phase.as_deref())
    }
}

/// The candidates of a root's kept tickets. `jira_ref` is the ticket's own `key` (FR-5): cohorte
/// 1.0 keeps there the issue it pulled, or made.
pub fn candidates(tickets: &[crate::cohorte::Ticket]) -> Vec<Candidate<'_>> {
    tickets
        .iter()
        .map(|t| Candidate {
            id: &t.id,
            title: &t.title,
            status: &t.status,
            updated: &t.updated,
            jira_ref: t.key.as_deref(),
        })
        .collect()
}

/// FR-3 over one root's view.
pub fn link_in(key: &str, view: &crate::cohorte::RootView) -> Option<KeyLink> {
    let found = link::find_cohorte_ticket(key, &candidates(&view.tickets))?;
    Some(KeyLink {
        phase: view.phases.get(&found.id).cloned(),
        root: view.root.clone(),
        found,
    })
}

/// FR-10 over one root's view: the key's **active** link, `None` when cohorte does not drive it,
/// and `JIRA_COHORTE_READING` while the root's tickets have not been read yet — "unknown" must
/// never pass as "not driven", or Francois becomes a second Jira writer beside the mirror.
pub fn drive_in(key: &str, view: &crate::cohorte::RootView) -> Result<Option<KeyLink>, AppError> {
    if !view.snapshotted {
        return Err(reading());
    }
    Ok(link_in(key, view).filter(KeyLink::is_active))
}

/// FR-10: the root's cohorte tickets are not read yet.
pub fn reading() -> AppError {
    AppError::new(
        ErrorCode::JiraCohorteReading,
        "Reading cohorte's tickets for this project — try again in a moment.",
    )
}

// ---------- FR-8: the draft ----------

/// What FR-8 reads of a Jira ticket.
#[derive(Clone, Debug, PartialEq)]
pub struct DraftSource {
    pub key: String,
    pub url: String,
    pub type_name: String,
    /// The description with the criteria section removed (jira-tickets FR-13/FR-14).
    pub description: String,
    pub criteria: Vec<String>,
    pub reporter: Option<String>,
    pub priority: Option<String>,
}

impl DraftSource {
    pub fn from_issue(issue: &Issue, source: &CriteriaSource) -> DraftSource {
        DraftSource {
            key: issue.key.clone(),
            url: issue.url.clone(),
            type_name: issue.type_name.clone(),
            description: super::criteria::description_without_criteria(issue, source),
            criteria: super::criteria::extract_criteria(issue, source),
            reporter: issue.reporter.as_ref().map(|r| r.display_name.clone()),
            priority: issue.priority.clone(),
        }
    }
}

/// contract `Extract<CohorteAction, { verb: 'ticket-create' }>`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "verb", rename = "ticket-create")]
pub struct TicketCreateDraft {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub need: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub criteria: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requester: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    /// cohorte-run FR-5: [`tracker_key`]'s.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

/// contract `CohorteDraftData`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CohorteDraftData {
    pub action: TicketCreateDraft,
    pub expected_id: String,
    /// Fields sent inside `need` because the CLI lacks the flag: none today, cohorte takes
    /// `--requester` and `--priority` (fixture `v1.0.1/ticket-create-jira.json`).
    pub folded: Vec<&'static str>,
}

/// cohorte's `--need` is one argv element of at most 8 KiB (cohorte-native-v4 FR-12).
pub const NEED_MAX_BYTES: usize = crate::cohorte::NOTE_MAX_BYTES;
/// cohorte-native-v4's relay sends at most this many criteria.
pub const CRITERIA_MAX: usize = crate::cohorte::CRITERIA_MAX;

/// FR-8 priority map: Highest/High → high, Medium → medium, Low/Lowest → low, else omitted.
pub fn map_priority(jira: Option<&str>) -> Option<&'static str> {
    match jira?.trim().to_ascii_lowercase().as_str() {
        "highest" | "high" => Some("high"),
        "medium" => Some("medium"),
        "low" | "lowest" => Some("low"),
        _ => None,
    }
}

/// FR-8: cohorte's own table (its docs/reference/tickets.md): Bug → bug, Task → tech, else feature.
/// A tech ticket needs no criterion to be filed; a feature or a bug does.
pub fn map_type(jira: &str) -> &'static str {
    match jira.trim().to_lowercase().as_str() {
        "bug" => "bug",
        "task" | "tâche" => "tech",
        _ => "feature",
    }
}

fn cut_bytes(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let ell = "…";
    let mut end = max - ell.len();
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{ell}", s[..end].trim_end())
}

/// FR-8: the `ticket create` a Jira ticket becomes. `name` is the modal's short name.
/// `value` and `out of scope` stay empty (the lead asks at CP1).
pub fn draft(src: &DraftSource, name: &str) -> Result<CohorteDraftData, AppError> {
    link::check_fileable(&src.key)?;
    let title = link::cohorte_title(&src.key, name);
    let head = if src.url.is_empty() {
        format!("Jira {}", src.key)
    } else {
        format!("Jira {} · {}", src.key, src.url)
    };
    let body = src.description.trim();
    let need = if body.is_empty() {
        head
    } else {
        format!("{head}\n\n{body}")
    };
    Ok(CohorteDraftData {
        expected_id: link::expected_id(&title),
        action: TicketCreateDraft {
            title,
            need: Some(cut_bytes(&need, NEED_MAX_BYTES)),
            kind: map_type(&src.type_name).into(),
            criteria: src
                .criteria
                .iter()
                .map(|c| c.trim())
                .filter(|c| !c.is_empty())
                .take(CRITERIA_MAX)
                .map(str::to_string)
                .collect(),
            requester: src
                .reporter
                .as_deref()
                .map(str::trim)
                .filter(|r| !r.is_empty())
                .map(str::to_string),
            priority: map_priority(src.priority.as_deref()).map(str::to_string),
            key: None,
        },
        folded: Vec::new(),
    })
}

/// FR-7: a ticket already linked to an active cohorte ticket cannot be filed twice.
pub fn already_filed(link: &KeyLink) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraCohorteAlreadyFiled,
        format!("Already filed in cohorte as {}.", link.found.id),
        serde_json::json!({ "cohorteId": link.found.id }),
    )
}

/// The first cohorte that takes the key of an existing issue (`ticket create --key`).
const KEY_SINCE: (u64, u64, u64) = (1, 1, 0);

/// cohorte-run FR-5: the `--key` to file `key` with. `None` in a project whose tickets stay local.
///
/// A project whose `tickets.provider` is `jira` sends every ticket it creates to Jira: without the
/// key, filing this one would make a second issue. cohorte takes any key as it is, and later updates
/// that issue: one of another project, or of another site, is refused here.
pub fn tracker_key(
    view: &crate::cohorte::RootView,
    tracker: Option<&crate::cohorte::JiraTracker>,
    site: &str,
    key: &str,
) -> Result<Option<String>, AppError> {
    if view.provider.as_deref() != Some("jira") {
        return Ok(None);
    }
    let refused = |message: String| {
        AppError::with_detail(
            ErrorCode::InvalidInput,
            message,
            serde_json::json!({ "field": "root", "provider": "jira" }),
        )
    };
    let version = view.version.as_deref();
    if version
        .and_then(crate::cohorte::parse_version)
        .is_none_or(|v| v < KEY_SINCE)
    {
        return Err(refused(
            "cohorte syncs this project's tickets with Jira itself, and before 1.1.0 filing this one \
             would create it a second time there. Update cohorte (npm i -g @plica/cohorte@latest)."
                .into(),
        ));
    }
    let Some(tracker) = tracker else {
        return Err(refused(
            "cohorte syncs this project's tickets with Jira, but its profile names no Jira project. \
             Run /cohorte-setup."
                .into(),
        ));
    };
    if tracker.project != project_of(key) {
        return Err(refused(format!(
            "cohorte syncs this project's tickets with the Jira project {}: {key} is not one of them.",
            tracker.project
        )));
    }
    if let Some(other) = tracker
        .site
        .as_deref()
        .filter(|s| !s.eq_ignore_ascii_case(site))
    {
        return Err(refused(format!(
            "cohorte syncs this project's tickets with {other}, and {key} is on {site}."
        )));
    }
    Ok(Some(key.to_string()))
}

// ---------- FR-9b: the host session ----------

/// contract `CohorteHostInput`.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CohorteHostInput {
    pub ticket: super::TicketRef,
    pub root: String,
    pub cohorte_id: String,
    pub session_name: String,
}

/// What `jira_cohorte_host` creates: an ordinary session in the mapped project's root, with
/// `ticket`, no worktree (cohorte owns the feature's), no first turn, no Jira write.
#[derive(Clone, Debug, PartialEq)]
pub struct HostPlan {
    pub ticket: super::TicketRef,
    pub project_id: String,
    pub session_name: String,
    pub cohorte_id: String,
}

fn field(name: &str, message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::InvalidInput,
        message,
        serde_json::json!({ "field": name }),
    )
}

/// FR-9b's checks, in order: the short name (1..60), the ticket key and its site, the mapping, the id (FR-3:
/// it must carry the key's prefix — and, when cohorte's kept documents already list it, its title
/// must carry the key too), the root (the mapped project's detected cohorte root).
/// `view` is that root's, read from the cohorte caches only; `None` while Jira or the bridge is
/// off, so that a host is never created whose band and Cohorte tab would not link (review N5).
pub fn validate_host(
    input: CohorteHostInput,
    settings: &ConnectionSettings,
    view: Option<&crate::cohorte::RootView>,
) -> Result<HostPlan, AppError> {
    let session_name = input.session_name.trim().to_string();
    let n = session_name.chars().count();
    if n == 0 || n > super::start::SESSION_NAME_MAX_CHARS {
        return Err(field(
            "sessionName",
            "The session name is 1 to 60 characters.",
        ));
    }
    let key = input.ticket.key.trim();
    if !super::is_issue_key(key) || input.ticket.id.trim().is_empty() {
        return Err(field("ticket", "That is not a Jira ticket."));
    }
    if input
        .ticket
        .site
        .as_deref()
        .is_none_or(|s| s.trim().is_empty())
    {
        return Err(field(
            "ticket.site",
            "The Jira site of this ticket is unknown.",
        ));
    }
    let mapping = settings
        .project_for(project_of(key))
        .ok_or_else(|| super::route::not_mapped(input.ticket.site.as_deref(), project_of(key)))?;
    let id = input.cohorte_id.trim();
    crate::cohorte::check_ticket_id(id)
        .map_err(|_| field("cohorteId", "That is not a cohorte ticket id."))?;
    let title_ok = view
        .and_then(|v| v.tickets.iter().find(|t| t.id == id))
        .is_none_or(|t| link::title_matches(key, &t.title));
    if !link::id_matches(key, id) || !title_ok {
        return Err(AppError::with_detail(
            ErrorCode::JiraCohorteIdMismatch,
            format!("cohorte filed it as {id}, which does not carry {key}."),
            serde_json::json!({ "cohorteId": id, "expectedPrefix": link::expected_id_prefix(key) }),
        ));
    }
    match view {
        Some(v) if crate::cohorte::same_root(&v.root, &input.root) => {}
        _ => return Err(field("root", "That is not this project's cohorte root.")),
    }
    Ok(HostPlan {
        ticket: input.ticket.clone(),
        project_id: mapping.project_id.clone(),
        session_name,
        cohorte_id: id.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::RootView;
    use crate::jira::JiraProjectMapping;
    use serde_json::json;

    fn src() -> DraftSource {
        DraftSource {
            key: "ORB-412".into(),
            url: "https://acme.atlassian.net/browse/ORB-412".into(),
            type_name: "Bug".into(),
            description: "When the provider is slow, the callback is retried.".into(),
            criteria: vec!["A retried callback keeps the state".into(), "  ".into()],
            reporter: Some("Léa M.".into()),
            priority: Some("Highest".into()),
        }
    }

    #[test]
    fn the_draft_maps_every_field_per_fr8() {
        let d = draft(&src(), "OAuth state retry").unwrap();
        assert_eq!(
            serde_json::to_value(&d).unwrap(),
            json!({
                "action": {
                    "verb": "ticket-create",
                    "title": "ORB-412 OAuth state retry",
                    "need": "Jira ORB-412 · https://acme.atlassian.net/browse/ORB-412\n\nWhen the provider is slow, the callback is retried.",
                    "type": "bug",
                    "criteria": ["A retried callback keeps the state"],
                    "requester": "Léa M.",
                    "priority": "high"
                },
                "expectedId": "orb-412-oauth-state-retry",
                "folded": []
            })
        );
    }

    /// The draft's action is exactly what `cohorte_act` accepts (round-trip through its parser).
    #[test]
    fn the_draft_is_a_valid_relayed_action() {
        let d = draft(&src(), "OAuth state retry").unwrap();
        let action: crate::cohorte::Action =
            serde_json::from_value(serde_json::to_value(&d.action).unwrap()).unwrap();
        let argv = crate::cohorte::action_argv(&action).unwrap();
        assert!(argv.contains(&"--requester=Léa M.".to_string()));
        assert!(argv.contains(&"validate".to_string()));
    }

    #[test]
    fn a_story_is_a_feature_and_optional_fields_drop_out() {
        let mut s = src();
        s.type_name = "Story".into();
        s.priority = Some("Blocker".into());
        s.reporter = None;
        s.url = String::new();
        s.description = "   ".into();
        let d = draft(&s, "").unwrap();
        assert_eq!(d.action.kind, "feature");
        assert_eq!(d.action.priority, None);
        assert_eq!(d.action.requester, None);
        assert_eq!(d.action.need.as_deref(), Some("Jira ORB-412"));
        assert_eq!(d.action.title, "ORB-412");
        assert_eq!(d.expected_id, "orb-412");
    }

    #[test]
    fn priorities_map_per_fr8() {
        for (j, c) in [
            (Some("Highest"), Some("high")),
            (Some("High"), Some("high")),
            (Some("Medium"), Some("medium")),
            (Some("Low"), Some("low")),
            (Some("Lowest"), Some("low")),
            (Some("P1"), None),
            (None, None),
        ] {
            assert_eq!(map_priority(j), c, "{j:?}");
        }
    }

    /// cohorte-run FR-5.
    #[test]
    fn a_ticket_cohorte_syncs_with_jira_is_filed_with_its_key_or_not_at_all() {
        let mut v = view(vec![], &[]);
        let t = |project: &str, site: Option<&str>| crate::cohorte::JiraTracker {
            project: project.into(),
            site: site.map(str::to_string),
        };
        let acme = "acme.atlassian.net";
        let ok = t("ORB", Some(acme));
        for local in [None, Some("markdown")] {
            v.provider = local.map(str::to_string);
            assert_eq!(tracker_key(&v, None, acme, "ORB-412").unwrap(), None);
        }
        v.provider = Some("jira".into());
        let e = tracker_key(&v, Some(&ok), acme, "ORB-412").unwrap_err();
        assert!(e.message.contains("1.1.0"), "{}", e.message);
        v.version = Some("1.1.0".into());
        let key = |t: Option<&crate::cohorte::JiraTracker>| tracker_key(&v, t, acme, "ORB-412");
        assert_eq!(key(Some(&ok)).unwrap().as_deref(), Some("ORB-412"));
        assert!(key(Some(&t("ORB", None))).unwrap().is_some());
        for bad in [
            None,
            Some(t("WEB", None)),
            Some(t("ORB", Some("b.atlassian.net"))),
        ] {
            let e = key(bad.as_ref()).unwrap_err();
            assert_eq!(e.code, ErrorCode::InvalidInput, "{bad:?}");
        }
    }

    /// cohorte-run FR-5: a ticket cohorte pulled from Jira has an id made of its title, and the
    /// issue's key in `key`.
    #[test]
    fn a_pulled_ticket_is_linked_by_its_own_key() {
        let mut t = ticket("send-invoices", "Send invoices", "building");
        assert!(link_in("ORB-412", &view(vec![t.clone()], &[])).is_none());
        t.key = Some("ORB-412".into());
        let l = link_in("ORB-412", &view(vec![t], &[])).unwrap();
        assert_eq!(l.found.id, "send-invoices");
        assert_eq!(l.found.via, link::Via::Ref);
        // … and a key that says otherwise wins over the prefix
        let mut t = ticket("orb-412-x", "ORB-412 x", "building");
        t.key = Some("ORB-9".into());
        assert!(link_in("ORB-412", &view(vec![t], &[])).is_none());
    }

    #[test]
    fn types_map_as_cohorte_maps_them() {
        for (j, c) in [
            ("Bug", "bug"),
            (" task ", "tech"),
            ("Tâche", "tech"),
            ("Story", "feature"),
            ("", "feature"),
        ] {
            assert_eq!(map_type(j), c, "{j:?}");
        }
    }

    #[test]
    fn need_is_cut_to_8_kib_and_criteria_to_the_relay_cap() {
        let mut s = src();
        s.description = "é".repeat(10_000);
        s.criteria = (0..30).map(|i| format!("c{i}")).collect();
        let d = draft(&s, "x").unwrap();
        let need = d.action.need.unwrap();
        assert!(need.len() <= NEED_MAX_BYTES);
        assert!(need.ends_with('…'));
        assert_eq!(d.action.criteria.len(), CRITERIA_MAX);
    }

    #[test]
    fn a_key_too_long_for_the_prefix_is_refused() {
        let mut s = src();
        s.key = format!("{}-1", "A".repeat(45));
        assert_eq!(draft(&s, "x").unwrap_err().code, ErrorCode::InvalidInput);
    }

    fn ticket(id: &str, title: &str, status: &str) -> crate::cohorte::Ticket {
        crate::cohorte::Ticket {
            id: id.into(),
            title: title.into(),
            kind: "bug".into(),
            status: status.into(),
            priority: "high".into(),
            size: "?".into(),
            requester: String::new(),
            need: String::new(),
            criteria: vec![],
            parent: None,
            depends_on: vec![],
            key: None,
            pr: None,
            updated: "2026-12-10T00:00:00Z".into(),
        }
    }

    fn view(tickets: Vec<crate::cohorte::Ticket>, phases: &[(&str, &str)]) -> RootView {
        RootView {
            root: "/orbit".into(),
            version: Some("1.0.1".into()),
            provider: None,
            jira: None,
            tickets,
            phases: phases
                .iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect(),
            snapshotted: true,
            features: Default::default(),
        }
    }

    fn settings() -> ConnectionSettings {
        ConnectionSettings {
            mappings: vec![JiraProjectMapping {
                jira_project_key: "ORB".into(),
                project_id: "p-orbit".into(),
                ..JiraProjectMapping::default()
            }],
            ..ConnectionSettings::default()
        }
    }

    /// FR-10: active while neither done nor rejected and the feature is not abandoned.
    #[test]
    fn a_link_is_active_until_done_rejected_or_abandoned() {
        let v = view(
            vec![ticket("orb-412-oauth", "ORB-412 OAuth", "building")],
            &[("orb-412-oauth", "autopilot")],
        );
        let l = link_in("ORB-412", &v).unwrap();
        assert_eq!(
            (l.root.as_str(), l.phase.as_deref()),
            ("/orbit", Some("autopilot"))
        );
        assert!(l.is_active());
        assert!(link_in("ORB-413", &v).is_none());
        let abandoned = view(
            vec![ticket("orb-412-oauth", "ORB-412 OAuth", "building")],
            &[("orb-412-oauth", "abandoned")],
        );
        assert!(!link_in("ORB-412", &abandoned).unwrap().is_active());
        let done = view(vec![ticket("orb-412-oauth", "ORB-412 OAuth", "done")], &[]);
        assert!(!link_in("ORB-412", &done).unwrap().is_active());
        assert_eq!(already_filed(&l).code, ErrorCode::JiraCohorteAlreadyFiled);
    }

    /// FR-10: until cohorte's ticket list for the root has been read (after a restart, or while
    /// `cohorte ticket list` keeps failing), whether cohorte drives the key is unknown — refused
    /// with a retryable error, never read as "not driven" (which would let a second writer in).
    #[test]
    fn a_root_whose_tickets_are_not_read_yet_is_unknown_never_undriven() {
        let mut unread = view(vec![], &[]);
        unread.snapshotted = false;
        assert_eq!(
            drive_in("ORB-412", &unread).unwrap_err().code,
            ErrorCode::JiraCohorteReading
        );
        let read = view(
            vec![ticket("orb-412-oauth", "ORB-412 OAuth", "building")],
            &[],
        );
        assert!(drive_in("ORB-412", &read).unwrap().is_some());
        assert!(drive_in("ORB-413", &read).unwrap().is_none());
        let done = view(vec![ticket("orb-412-oauth", "ORB-412 OAuth", "done")], &[]);
        assert!(drive_in("ORB-412", &done).unwrap().is_none());
    }

    fn host_input() -> CohorteHostInput {
        CohorteHostInput {
            ticket: crate::jira::TicketRef {
                id: "10042".into(),
                key: "ORB-412".into(),
                url: "https://acme.atlassian.net/browse/ORB-412".into(),
                summary: "OAuth state lost".into(),
                kind: "Bug".into(),
                site: Some("acme.atlassian.net".into()),
            },
            root: "/orbit/".into(),
            cohorte_id: "orb-412-oauth-state-retry-2".into(),
            session_name: " oauth-state-retry ".into(),
        }
    }

    #[test]
    fn the_host_plan_is_the_mapped_project_with_the_ticket() {
        let v = view(
            vec![ticket(
                "orb-412-oauth-state-retry-2",
                "ORB-412 OAuth state retry",
                "framing",
            )],
            &[],
        );
        let plan = validate_host(host_input(), &settings(), Some(&v)).unwrap();
        assert_eq!(plan.project_id, "p-orbit");
        assert_eq!(plan.session_name, "oauth-state-retry");
        assert_eq!(plan.ticket.key, "ORB-412");
        assert_eq!(plan.cohorte_id, "orb-412-oauth-state-retry-2");
    }

    /// FR-9.1: an id without the key's prefix — or listed with a title that lost the key — is
    /// `JIRA_COHORTE_ID_MISMATCH`.
    #[test]
    fn a_mismatched_id_is_refused() {
        let v = view(vec![], &[]);
        let mut i = host_input();
        i.cohorte_id = "oauth-state-retry".into();
        assert_eq!(
            validate_host(i, &settings(), Some(&v)).unwrap_err().code,
            ErrorCode::JiraCohorteIdMismatch
        );
        let mut i = host_input();
        i.cohorte_id = "orb-41-x".into();
        i.ticket.key = "ORB-412".into();
        assert_eq!(
            validate_host(i, &settings(), Some(&v)).unwrap_err().code,
            ErrorCode::JiraCohorteIdMismatch
        );
        let renamed = view(
            vec![ticket("orb-412-oauth-state-retry-2", "Renamed", "framing")],
            &[],
        );
        assert_eq!(
            validate_host(host_input(), &settings(), Some(&renamed))
                .unwrap_err()
                .code,
            ErrorCode::JiraCohorteIdMismatch
        );
    }

    #[test]
    fn host_input_errors_name_their_field() {
        let v = view(vec![], &[]);
        let field_of = |e: AppError| e.detail.unwrap()["field"].as_str().unwrap().to_string();
        let mut i = host_input();
        i.session_name = "x".repeat(61);
        assert_eq!(
            field_of(validate_host(i, &settings(), Some(&v)).unwrap_err()),
            "sessionName"
        );
        let mut i = host_input();
        i.ticket.site = None;
        assert_eq!(
            field_of(validate_host(i, &settings(), Some(&v)).unwrap_err()),
            "ticket.site"
        );
        let mut i = host_input();
        i.root = "/elsewhere".into();
        assert_eq!(
            field_of(validate_host(i, &settings(), Some(&v)).unwrap_err()),
            "root"
        );
        assert_eq!(
            field_of(validate_host(host_input(), &settings(), None).unwrap_err()),
            "root"
        );
        let mut i = host_input();
        i.cohorte_id = "--json".into();
        assert_eq!(
            field_of(validate_host(i, &settings(), Some(&v)).unwrap_err()),
            "cohorteId"
        );
        let mut i = host_input();
        i.ticket.key = "DOC-7".into();
        i.cohorte_id = "doc-7-x".into();
        assert_eq!(
            validate_host(i, &settings(), Some(&v)).unwrap_err().code,
            ErrorCode::JiraProjectNotMapped
        );
    }
}
