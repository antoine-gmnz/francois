//! jira-cohorte-bridge JI-9 (FRAN-36): the bridge's model and its JI-9 behaviour.
//!
//!  * **Settings** (FR-22/FR-23, `contract/jira-cohorte-bridge.ts` `JiraCohorteSettings`): the
//!    `cohorte` key of `jira.json`, read tolerantly with defaults. JI-9 only reads it
//!    (`jira_cohorte_settings`); JI-12 (FRAN-39) adds the validated save — and must keep
//!    `jira_save_settings` from dropping the key it does not model.
//!  * **FR-1's gate** + **the "driven by cohorte" query** (FR-10), [`driven_by_cohorte`]: the one
//!    question JI-10 (mirror), JI-11 (checkpoints, CP4) and the write gates ask. It reads the
//!    cohorte caches only ([`crate::cohorte::view_for_dir`]) — never spawns, never calls Jira.
//!  * **The draft** (FR-8), [`draft`]: a Jira ticket → cohorte's relayed `ticket create`.
//!
//! The link itself is `link.rs` (pure). Nothing here writes a file or logs ticket text.

use super::client::Issue;
use super::link::{self, Candidate, Found};
use super::{project_of, CriteriaSource, JiraSettings, SETTINGS_FILE};
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use std::path::Path;

// ---------- contract mirror (contract/jira-cohorte-bridge.ts) ----------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StageGroup {
    Intake,
    Backlog,
    Working,
    Review,
    Acceptance,
    Done,
    Rejected,
}

impl StageGroup {
    pub const ALL: [StageGroup; 7] = [
        StageGroup::Intake,
        StageGroup::Backlog,
        StageGroup::Working,
        StageGroup::Review,
        StageGroup::Acceptance,
        StageGroup::Done,
        StageGroup::Rejected,
    ];

    /// FR-12 *also posts*: working (the CP1 plan, off), review (the PR link), acceptance (the
    /// note), rejected (the reason). The others post nothing.
    fn default_post(self) -> Option<bool> {
        match self {
            StageGroup::Working => Some(false),
            StageGroup::Review | StageGroup::Acceptance | StageGroup::Rejected => Some(true),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StageMapping {
    pub group: StageGroup,
    /// `None` = not mirrored. FR-12's names are *names to look for* at JI-12's first save, never
    /// written blind (jira-tickets §10.10), so the default is not mirrored.
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraCohorteSettings {
    pub enabled: bool,
    pub stages: Vec<StageMapping>,
    pub todo_counts_as_validated: bool,
    pub offer_cohorte_first: bool,
    pub cp4_from_jira: bool,
}

impl Default for JiraCohorteSettings {
    fn default() -> Self {
        JiraCohorteSettings {
            enabled: true,
            stages: StageGroup::ALL
                .iter()
                .map(|g| StageMapping {
                    group: *g,
                    status: None,
                    post: g.default_post(),
                })
                .collect(),
            todo_counts_as_validated: true,
            offer_cohorte_first: true,
            cp4_from_jira: true,
        }
    }
}

/// `jira.json` › `cohorte` — missing file, missing key or a key that does not parse ⇒ defaults
/// (the bridge is then on, per FR-22's default). Never fails: an unreadable bridge setting must
/// not take `jira-tickets` down with it.
pub fn load_cohorte_settings(dir: &Path) -> JiraCohorteSettings {
    std::fs::read(dir.join(SETTINGS_FILE))
        .ok()
        .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.get("cohorte").cloned())
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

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

/// The candidates of a root's kept tickets. `jira_ref` stays `None` until a cohorte schema
/// exposes a `ref` field (FR-5 / JI-13): the documents parser is where it would be read.
pub fn candidates(tickets: &[crate::cohorte::Ticket]) -> Vec<Candidate<'_>> {
    tickets
        .iter()
        .map(|t| Candidate {
            id: &t.id,
            title: &t.title,
            status: &t.status,
            updated: &t.updated,
            jira_ref: None,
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

/// FR-1 without the connection (a disconnected Jira takes no write anyway): the bridge is on,
/// the key's project is mapped, and the mapped project's root has cohorte `detected`.
pub fn bridge_root(
    settings: &JiraSettings,
    bridge: &JiraCohorteSettings,
    key: &str,
    root_of_project: impl Fn(&str) -> Option<String>,
    view_of: impl Fn(&str) -> Option<crate::cohorte::RootView>,
) -> Option<crate::cohorte::RootView> {
    if !settings.enabled || !bridge.enabled {
        return None;
    }
    let mapping = settings.project_for(project_of(key.trim()))?;
    view_of(&root_of_project(&mapping.project_id)?)
}

/// **The "driven by cohorte" query** (FR-10) — stable seam for JI-10/JI-11: the key's active
/// cohorte link when FR-1 holds, `Ok(None)` when it does not (and `jira-tickets` behaves
/// unchanged), `JIRA_COHORTE_READING` while FR-1 holds but the root is not read yet.
pub fn driven_by_cohorte(
    app: &tauri::AppHandle,
    settings: &JiraSettings,
    key: &str,
) -> Result<Option<KeyLink>, AppError> {
    use tauri::Manager;
    let bridge = super::commands::cohorte_settings(app);
    let Some(state) = app.try_state::<crate::cohorte::CohorteState>() else {
        return Ok(None);
    };
    match bridge_root(
        settings,
        &bridge,
        key,
        |id| crate::project::name_and_root(app, id).ok().map(|(_, r)| r),
        |dir| crate::cohorte::view_for_dir(&state, dir),
    ) {
        Some(view) => drive_in(key, &view),
        None => Ok(None),
    }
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
}

/// contract `CohorteDraftData`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CohorteDraftData {
    pub action: TicketCreateDraft,
    pub expected_id: String,
    /// Fields sent inside `need` because the CLI lacks the flag: none on cohorte 4.2.0, which
    /// takes `--requester` and `--priority` (fixture `v4.2.0/ticket-create-jira.json`).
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
            kind: if src.type_name.trim().eq_ignore_ascii_case("bug") {
                "bug".into()
            } else {
                "feature".into()
            },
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

/// FR-9b's checks, in order: the short name (1..60), the ticket key, the mapping, the id (FR-3:
/// it must carry the key's prefix — and, when cohorte's kept documents already list it, its title
/// must carry the key too), the root (the mapped project's detected cohorte root).
pub fn validate_host(
    input: CohorteHostInput,
    settings: &JiraSettings,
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
    let mapping = settings.project_for(project_of(key)).ok_or_else(|| {
        AppError::with_detail(
            ErrorCode::JiraProjectNotMapped,
            "This Jira project is not mapped in Settings › Jira.",
            serde_json::json!({ "projectKey": project_of(key) }),
        )
    })?;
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

/// [`validate_host`] with the mapped project's cohorte view read from the app (the cohorte caches
/// only). The session side calls this, so `session` names `jira`, never `cohorte` (no cycle:
/// `cohorte` already names `session`).
pub fn validate_host_in_app(
    app: &tauri::AppHandle,
    input: CohorteHostInput,
    settings: &JiraSettings,
) -> Result<HostPlan, AppError> {
    use tauri::Manager;
    // FR-1: through `bridge_root`, so a host is never created while Jira or the bridge is off —
    // its band and Cohorte tab would not link (review N5).
    let view = app
        .try_state::<crate::cohorte::CohorteState>()
        .and_then(|state| {
            bridge_root(
                settings,
                &super::commands::cohorte_settings(app),
                input.ticket.key.trim(),
                |id| crate::project::name_and_root(app, id).ok().map(|(_, r)| r),
                |dir| crate::cohorte::view_for_dir(&state, dir),
            )
        });
    validate_host(input, settings, view.as_ref())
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

    #[test]
    fn settings_default_on_and_read_tolerantly() {
        let d = JiraCohorteSettings::default();
        assert!(
            d.enabled && d.todo_counts_as_validated && d.offer_cohorte_first && d.cp4_from_jira
        );
        assert_eq!(d.stages.len(), 7);
        assert!(d.stages.iter().all(|m| m.status.is_none()));
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(
            v["stages"][2],
            json!({"group": "working", "status": null, "post": false})
        );
        assert_eq!(v["stages"][0], json!({"group": "intake", "status": null}));
        assert_eq!(v["todoCountsAsValidated"], json!(true));

        let dir = std::env::temp_dir().join(format!("jira-bridge-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load_cohorte_settings(&dir), d);
        let p = dir.join(SETTINGS_FILE);
        std::fs::write(&p, r#"{"jql":"x","cohorte":{"enabled":false}}"#).unwrap();
        let off = load_cohorte_settings(&dir);
        assert!(!off.enabled && off.offer_cohorte_first);
        std::fs::write(&p, r#"{"cohorte":"garbage"}"#).unwrap();
        assert_eq!(load_cohorte_settings(&dir), d);
        let _ = std::fs::remove_dir_all(&dir);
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
            pr: None,
            updated: "2026-12-10T00:00:00Z".into(),
        }
    }

    fn view(tickets: Vec<crate::cohorte::Ticket>, phases: &[(&str, &str)]) -> RootView {
        RootView {
            root: "/orbit".into(),
            version: Some("4.2.0".into()),
            tickets,
            phases: phases
                .iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect(),
            snapshotted: true,
        }
    }

    fn settings() -> JiraSettings {
        JiraSettings {
            mappings: vec![JiraProjectMapping {
                jira_project_key: "ORB".into(),
                project_id: "p-orbit".into(),
                base_branch: None,
            }],
            ..JiraSettings::default()
        }
    }

    /// FR-1: every condition gates the bridge; when it holds, the view of the mapped project's
    /// root is what the link reads.
    #[test]
    fn the_bridge_needs_jira_on_a_mapping_the_switch_and_a_detected_root() {
        let roots = |id: &str| (id == "p-orbit").then(|| "/orbit".to_string());
        let detected = |dir: &str| (dir == "/orbit").then(|| view(vec![], &[]));
        let on = JiraCohorteSettings::default();
        assert!(bridge_root(&settings(), &on, "ORB-412", roots, detected).is_some());
        assert!(bridge_root(&settings(), &on, "DOC-7", roots, detected).is_none());
        assert!(bridge_root(&settings(), &on, "ORB-412", roots, |_| None).is_none());
        let off = JiraCohorteSettings {
            enabled: false,
            ..on.clone()
        };
        assert!(bridge_root(&settings(), &off, "ORB-412", roots, detected).is_none());
        let jira_off = JiraSettings {
            enabled: false,
            ..settings()
        };
        assert!(bridge_root(&jira_off, &on, "ORB-412", roots, detected).is_none());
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
