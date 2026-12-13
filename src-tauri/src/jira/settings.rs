//! jira-tickets §4.2 (JI-3, FRAN-30): Settings › Jira on the core side — validation of a save
//! (FR-8 mapping rules, FR-9 JQL, FR-10 placeholders, FR-12 criteria source), the one write of
//! `jira.json` (FR-7, atomic), the sweep of mappings whose project is gone (FR-8), and the status
//! names offered by the two write pickers (FR-11).
//!
//! This is the only file in the module allowed to write, and it writes nothing but
//! `jira.json` — never ticket text (FR-39).

use super::client::SearchPage;
use super::tickets::{not_enabled, Service};
use super::{
    is_project_key, jql, CriteriaSource, JiraProjectRef, JiraSettings, JiraStatus,
    JiraStatusesData, SETTINGS_FILE,
};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::Path;

/// FR-10: the placeholders each template accepts. `{summary}` is the session name's only.
const BRANCH_PLACEHOLDERS: &[&str] = &["key", "type", "slug"];
const NAME_PLACEHOLDERS: &[&str] = &["key", "type", "slug", "summary"];
const TEMPLATE_MAX: usize = 200;
const JQL_MAX: usize = 4096;
const STATUS_MAX: usize = 255;
/// How many recent issues `jira_projectStatuses` reads to collect the status names.
pub const STATUS_SAMPLE: u32 = 100;

fn invalid(field: &str, message: impl Into<String>) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": field }))
}

/// FR-10: every `{…}` in `template` must name one of `allowed`; braces must pair.
fn check_template(field: &str, template: &str, allowed: &[&str]) -> Result<(), AppError> {
    if template.trim().is_empty() {
        return Err(invalid(field, "The template cannot be empty."));
    }
    if template.len() > TEMPLATE_MAX {
        return Err(invalid(field, "The template is too long."));
    }
    let mut rest = template;
    while let Some(open) = rest.find(['{', '}']) {
        if rest.as_bytes()[open] == b'}' {
            return Err(invalid(field, "Unmatched } in the template."));
        }
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else {
            return Err(invalid(field, "Unmatched { in the template."));
        };
        let name = &after[..close];
        if !allowed.contains(&name) {
            return Err(invalid(field, format!("Unknown placeholder {{{name}}}.")));
        }
        rest = &after[close + 1..];
    }
    Ok(())
}

fn clean_status(s: &Option<String>) -> Result<Option<String>, AppError> {
    match s.as_deref().map(str::trim) {
        None | Some("") => Ok(None),
        Some(t) if t.len() > STATUS_MAX => Err(invalid("writes", "A status name is too long.")),
        Some(t) => Ok(Some(t.to_string())),
    }
}

fn is_custom_field(id: &str) -> bool {
    id.strip_prefix("customfield_")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Validates and normalises a `jira_saveSettings` payload against the registered project ids.
/// Normalising: keys/templates/JQL trimmed, an empty `baseBranch` or status name becomes absent.
pub fn validate(input: &JiraSettings, project_ids: &[String]) -> Result<JiraSettings, AppError> {
    let mut out = input.clone();

    // FR-8: valid keys, one Francois project per Jira project, every project registered.
    let mut seen: Vec<&str> = Vec::new();
    for m in out.mappings.iter_mut() {
        m.jira_project_key = m.jira_project_key.trim().to_string();
        m.base_branch = m
            .base_branch
            .as_deref()
            .map(str::trim)
            .filter(|b| !b.is_empty())
            .map(str::to_string);
    }
    for m in &out.mappings {
        if !is_project_key(&m.jira_project_key) {
            return Err(invalid(
                "mappings",
                format!("\"{}\" is not a Jira project key.", m.jira_project_key),
            ));
        }
        if seen.contains(&m.jira_project_key.as_str()) {
            return Err(invalid(
                "mappings",
                format!(
                    "{} is already mapped — a Jira project maps to one Francois project.",
                    m.jira_project_key
                ),
            ));
        }
        seen.push(&m.jira_project_key);
        if !project_ids.iter().any(|p| p == &m.project_id) {
            return Err(AppError::with_detail(
                ErrorCode::ProjectNotFound,
                "no such project",
                json!({ "field": "mappings", "projectId": m.project_id }),
            ));
        }
        if let Some(b) = &m.base_branch {
            if b.len() > 255 || b.starts_with('-') || b.chars().any(|c| c.is_whitespace()) {
                return Err(invalid(
                    "mappings",
                    format!("\"{b}\" is not a branch name."),
                ));
            }
        }
    }

    // FR-9: the JQL must survive the wrapper (balanced, terminated); Jira judges the rest.
    out.jql = out.jql.trim().to_string();
    if out.jql.len() > JQL_MAX {
        return Err(invalid("jql", "The query is too long."));
    }
    jql::wrap(&out.jql, &["X".to_string()])?;

    // FR-10.
    out.branch_template = out.branch_template.trim().to_string();
    out.session_name_template = out.session_name_template.trim().to_string();
    check_template("branchTemplate", &out.branch_template, BRANCH_PLACEHOLDERS)?;
    check_template(
        "sessionNameTemplate",
        &out.session_name_template,
        NAME_PLACEHOLDERS,
    )?;

    // FR-12.
    out.criteria_source = match &out.criteria_source {
        CriteriaSource::Section { heading } => {
            let h = heading.trim();
            if h.is_empty() || h.len() > 200 {
                return Err(invalid(
                    "criteriaSource",
                    "The section heading cannot be empty.",
                ));
            }
            CriteriaSource::Section {
                heading: h.to_string(),
            }
        }
        CriteriaSource::Field { field_id } => {
            let f = field_id.trim();
            if !is_custom_field(f) {
                return Err(invalid(
                    "criteriaSource",
                    "A field id looks like customfield_10042.",
                ));
            }
            CriteriaSource::Field {
                field_id: f.to_string(),
            }
        }
    };

    // FR-11: the saved names are the only ones writes use; blank = "pick a status".
    out.writes.start_status = clean_status(&out.writes.start_status)?;
    out.writes.hand_back_status = clean_status(&out.writes.hand_back_status)?;
    Ok(out)
}

/// FR-8: a mapping whose project no longer resolves is dropped (on load, so its row disappears).
pub fn drop_orphans(mut settings: JiraSettings, project_ids: &[String]) -> JiraSettings {
    settings
        .mappings
        .retain(|m| project_ids.iter().any(|p| p == &m.project_id));
    settings
}

/// `jira.json` has two writers — this save and `bridge_settings::save_cohorte_settings` — each
/// a read-modify-write of one file; they take this lock so neither loses the other's keys.
static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// FR-7: writes `jira.json` atomically. No credential is ever part of `JiraSettings`. The
/// `cohorte` key (jira-cohorte-bridge, JI-12), which this struct does not model, is kept as is.
pub fn save_settings(dir: &Path, settings: &JiraSettings) -> Result<(), AppError> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let encode = || AppError::new(ErrorCode::Internal, "Could not encode the Jira settings.");
    let path = dir.join(SETTINGS_FILE);
    let serde_json::Value::Object(mut doc) =
        serde_json::to_value(settings).map_err(|_| encode())?
    else {
        return Err(encode());
    };
    if let Some(serde_json::Value::Object(mut old)) = std::fs::read(&path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
    {
        if let Some(cohorte) = old.remove("cohorte") {
            doc.insert("cohorte".into(), cohorte);
        }
    }
    let bytes = serde_json::to_vec_pretty(&serde_json::Value::Object(doc)).map_err(|_| encode())?;
    std::fs::create_dir_all(dir)
        .and_then(|()| crate::fs_util::write_atomic(&path, &bytes))
        .map_err(|_| AppError::new(ErrorCode::Internal, "Could not save the Jira settings."))
}

/// The second `jira.json` write (jira-cohorte-bridge JI-12): replaces one top-level `key` with
/// what `f` returns from its current value, keeping every other key, under [`FILE_LOCK`]. A
/// missing file starts empty; a file that is not a JSON object is refused, never overwritten.
pub(super) fn update_key(
    dir: &Path,
    key: &str,
    f: impl FnOnce(Option<serde_json::Value>) -> Result<serde_json::Value, AppError>,
) -> Result<(), AppError> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = dir.join(SETTINGS_FILE);
    let mut doc = match std::fs::read(&path) {
        Ok(raw) => match serde_json::from_slice(&raw) {
            Ok(serde_json::Value::Object(m)) => m,
            _ => {
                return Err(AppError::new(
                    ErrorCode::Internal,
                    "The Jira settings file is not valid.",
                ))
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Map::new(),
        Err(_) => {
            return Err(AppError::new(
                ErrorCode::Internal,
                "Could not read the Jira settings.",
            ))
        }
    };
    let value = f(doc.remove(key))?;
    doc.insert(key.to_string(), value);
    let bytes = serde_json::to_vec_pretty(&serde_json::Value::Object(doc))
        .map_err(|_| AppError::new(ErrorCode::Internal, "Could not encode the Jira settings."))?;
    std::fs::create_dir_all(dir)
        .and_then(|()| crate::fs_util::write_atomic(&path, &bytes))
        .map_err(|_| AppError::new(ErrorCode::Internal, "Could not save the Jira settings."))
}

/// The query behind `jira_projectStatuses`: the mapped projects' most recently updated issues.
pub fn statuses_query(keys: &[String]) -> String {
    let quoted: Vec<String> = keys.iter().map(|k| format!("\"{k}\"")).collect();
    format!("project in ({}) ORDER BY updated DESC", quoted.join(", "))
}

/// FR-11 (build note JI-3/1): the `JiraClient` trait has no workflow read, so the
/// pickers offer the statuses **seen** on each mapped project's recent issues — real names from
/// that project, never an English default. Sorted by category (to do → in progress → done),
/// then name; every mapped key is present, possibly empty.
pub fn statuses_by_project(page: &SearchPage, keys: &[String]) -> JiraStatusesData {
    let mut by: BTreeMap<String, Vec<JiraStatus>> =
        keys.iter().map(|k| (k.clone(), Vec::new())).collect();
    for issue in &page.issues {
        let Some(list) = by.get_mut(&issue.project_key) else {
            continue;
        };
        if !list.iter().any(|s| s.name == issue.status.name) {
            list.push(JiraStatus {
                name: issue.status.name.clone(),
                category: issue.status.category,
            });
        }
    }
    for list in by.values_mut() {
        list.sort_by(|a, b| {
            (a.category as u8, a.name.to_lowercase())
                .cmp(&(b.category as u8, b.name.to_lowercase()))
        });
    }
    JiraStatusesData {
        by_project: by.into_iter().collect(),
    }
}

impl Service {
    /// `jira_projects` (FR-8 *Map a Jira project*): off ⇒ no spawn (FR-11b); gated (FR-5).
    pub fn projects(&self, settings: &JiraSettings) -> Result<Vec<JiraProjectRef>, AppError> {
        if !settings.enabled {
            return Err(not_enabled());
        }
        self.projects_gate.run(|| self.client.projects())
    }

    /// `jira_projectStatuses` (FR-11): off ⇒ no spawn; no mapping ⇒ `JIRA_NO_MAPPING`, no spawn.
    pub fn statuses(&self, settings: &JiraSettings) -> Result<JiraStatusesData, AppError> {
        if !settings.enabled {
            return Err(not_enabled());
        }
        let keys = settings.mapped_keys();
        if keys.is_empty() {
            return Err(AppError::new(
                ErrorCode::JiraNoMapping,
                "Map a Jira project first.",
            ));
        }
        self.statuses_gate.run(|| {
            let page = self.client.search(&statuses_query(&keys), STATUS_SAMPLE)?;
            Ok(statuses_by_project(&page, &keys))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::client::{Issue, Status};
    use super::super::{JiraProjectMapping, StatusCategory, DEFAULT_JQL};
    use super::*;
    use serde_json::{Map, Value};

    /// The defaults, as a mutable starting point for one test.
    fn base() -> JiraSettings {
        JiraSettings::default()
    }

    fn ids() -> Vec<String> {
        vec!["p-orbit".into(), "p-docs".into()]
    }

    fn mapping(key: &str, project: &str) -> JiraProjectMapping {
        JiraProjectMapping {
            jira_project_key: key.into(),
            project_id: project.into(),
            base_branch: None,
        }
    }

    fn field(e: &AppError) -> Option<&str> {
        e.detail.as_ref()?.get("field")?.as_str()
    }

    #[test]
    fn turned_off_or_unmapped_reads_never_reach_jira() {
        use super::super::client::fake::FakeClient;
        use std::sync::Arc;
        let fake = Arc::new(FakeClient::default());
        let svc = Service::new(Box::new(fake.clone()), "acme.atlassian.net");
        let mut s = base();
        s.enabled = false;
        s.mappings = vec![mapping("ORB", "p-orbit")];
        assert_eq!(
            svc.projects(&s).unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
        assert_eq!(
            svc.statuses(&s).unwrap_err().code,
            ErrorCode::JiraNotConnected
        );
        s.enabled = true;
        s.mappings.clear();
        assert_eq!(svc.statuses(&s).unwrap_err().code, ErrorCode::JiraNoMapping);
        assert!(fake.calls().is_empty(), "{:?}", fake.calls());
        s.mappings = vec![mapping("ORB", "p-orbit")];
        assert!(svc.projects(&s).unwrap().is_empty());
        assert!(svc.statuses(&s).unwrap().by_project["ORB"].is_empty());
        assert_eq!(
            fake.calls(),
            vec![
                "projects".to_string(),
                "search 100 project in (\"ORB\") ORDER BY updated DESC".to_string()
            ]
        );
    }

    #[test]
    fn defaults_validate_unchanged() {
        let d = JiraSettings::default();
        assert_eq!(validate(&d, &ids()).unwrap(), d);
    }

    #[test]
    fn a_jira_project_maps_to_one_francois_project_but_not_the_reverse() {
        let mut s = base();
        s.mappings = vec![mapping("ORB", "p-orbit"), mapping("DOC", "p-orbit")];
        assert!(
            validate(&s, &ids()).is_ok(),
            "one Francois project may receive several"
        );
        s.mappings.push(mapping("ORB", "p-docs"));
        let e = validate(&s, &ids()).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
        assert_eq!(field(&e), Some("mappings"));
    }

    #[test]
    fn mapping_keys_projects_and_branches_are_checked() {
        let mut s = base();
        s.mappings = vec![mapping("orb", "p-orbit")];
        assert_eq!(field(&validate(&s, &ids()).unwrap_err()), Some("mappings"));
        s.mappings = vec![mapping("A_1", "p-gone")];
        assert_eq!(
            validate(&s, &ids()).unwrap_err().code,
            ErrorCode::ProjectNotFound
        );
        s.mappings = vec![JiraProjectMapping {
            base_branch: Some("has space".into()),
            ..mapping("A_1", "p-orbit")
        }];
        assert_eq!(field(&validate(&s, &ids()).unwrap_err()), Some("mappings"));
    }

    #[test]
    fn saving_normalises_blank_branch_status_and_whitespace() {
        let mut s = base();
        s.mappings = vec![JiraProjectMapping {
            base_branch: Some("  ".into()),
            ..mapping(" A1 ", "p-docs")
        }];
        s.jql = format!("  {DEFAULT_JQL} ");
        s.writes.start_status = Some(" En cours ".into());
        s.writes.hand_back_status = Some("".into());
        let out = validate(&s, &ids()).unwrap();
        assert_eq!(out.mappings[0].jira_project_key, "A1");
        assert_eq!(out.mappings[0].base_branch, None);
        assert_eq!(out.jql, DEFAULT_JQL);
        assert_eq!(out.writes.start_status.as_deref(), Some("En cours"));
        assert_eq!(out.writes.hand_back_status, None);
    }

    #[test]
    fn unknown_placeholders_are_refused_on_save() {
        let mut s = base();
        s.branch_template = "{type}/{key}-{summary}".into();
        assert_eq!(
            field(&validate(&s, &ids()).unwrap_err()),
            Some("branchTemplate")
        );
        s.branch_template = "{type}/{key".into();
        assert_eq!(
            field(&validate(&s, &ids()).unwrap_err()),
            Some("branchTemplate")
        );
        s.branch_template = "work/{key}".into();
        s.session_name_template = "{key} {summary}".into();
        assert!(validate(&s, &ids()).is_ok());
        s.session_name_template = "{assignee}".into();
        assert_eq!(
            field(&validate(&s, &ids()).unwrap_err()),
            Some("sessionNameTemplate")
        );
        s.session_name_template = "  ".into();
        assert!(validate(&s, &ids()).is_err());
    }

    #[test]
    fn an_unbalanced_jql_is_refused_before_jira_is_asked() {
        let mut s = base();
        s.jql = "(project = ORB".into();
        assert_eq!(
            validate(&s, &ids()).unwrap_err().code,
            ErrorCode::JiraJqlInvalid
        );
        s.jql = String::new();
        assert!(
            validate(&s, &ids()).is_ok(),
            "an empty JQL lists the mapped projects"
        );
    }

    #[test]
    fn criteria_source_is_a_heading_or_a_custom_field() {
        let mut s = base();
        s.criteria_source = CriteriaSource::Section {
            heading: " Critères d'acceptation ".into(),
        };
        assert_eq!(
            validate(&s, &ids()).unwrap().criteria_source,
            CriteriaSource::Section {
                heading: "Critères d'acceptation".into()
            }
        );
        s.criteria_source = CriteriaSource::Field {
            field_id: "customfield_10042".into(),
        };
        assert!(validate(&s, &ids()).is_ok());
        s.criteria_source = CriteriaSource::Field {
            field_id: "summary".into(),
        };
        assert_eq!(
            field(&validate(&s, &ids()).unwrap_err()),
            Some("criteriaSource")
        );
    }

    #[test]
    fn orphan_mappings_are_dropped() {
        let mut s = base();
        s.mappings = vec![mapping("ORB", "p-orbit"), mapping("OLD", "p-deleted")];
        let out = drop_orphans(s, &ids());
        assert_eq!(out.mappings, vec![mapping("ORB", "p-orbit")]);
    }

    #[test]
    fn persisted_settings_round_trip_and_a_missing_file_is_the_defaults() {
        let dir = std::env::temp_dir().join(format!("jira-save-{}", uuid::Uuid::new_v4()));
        let dir = Scratch(dir);
        assert_eq!(
            super::super::load_settings(dir.path()).unwrap(),
            JiraSettings::default()
        );
        let mut s = base();
        s.enabled = false;
        s.mappings = vec![JiraProjectMapping {
            base_branch: Some("develop".into()),
            ..mapping("A_1", "p-orbit")
        }];
        s.jql = "project = A_1".into();
        s.branch_template = "{key}".into();
        s.criteria_source = CriteriaSource::Field {
            field_id: "customfield_1".into(),
        };
        s.writes.start_status = Some("En cours".into());
        s.writes.worklog = true;
        save_settings(dir.path(), &s).unwrap();
        assert_eq!(super::super::load_settings(dir.path()).unwrap(), s);
        // Overwrite in place, and no temp file is left behind.
        save_settings(dir.path(), &JiraSettings::default()).unwrap();
        assert_eq!(
            super::super::load_settings(dir.path()).unwrap(),
            JiraSettings::default()
        );
        let names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, vec![SETTINGS_FILE.to_string()]);
    }

    struct Scratch(std::path::PathBuf);
    impl Scratch {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn issue(project: &str, status: &str, category: StatusCategory) -> Issue {
        Issue {
            id: "1".into(),
            key: format!("{project}-1"),
            url: String::new(),
            summary: String::new(),
            type_name: "Task".into(),
            status: Status {
                name: status.into(),
                category,
            },
            priority: None,
            project_key: project.into(),
            reporter: None,
            created_at: None,
            description: Value::Null,
            sprint: None,
            points: None,
            fields: Map::new(),
        }
    }

    #[test]
    fn statuses_are_the_ones_seen_per_project_deduplicated_and_ordered() {
        let keys = vec!["FRAN".to_string(), "ORB".to_string(), "EMPTY".to_string()];
        let page = SearchPage {
            issues: vec![
                issue("FRAN", "Terminé", StatusCategory::Done),
                issue("FRAN", "En cours", StatusCategory::InProgress),
                issue("FRAN", "À faire", StatusCategory::Todo),
                issue("FRAN", "En cours", StatusCategory::InProgress),
                issue("ORB", "In Review", StatusCategory::InProgress),
                issue("NOPE", "Lost", StatusCategory::Todo),
            ],
            total: None,
            is_last: None,
        };
        let data = statuses_by_project(&page, &keys);
        let names = |k: &str| -> Vec<String> {
            data.by_project[k].iter().map(|s| s.name.clone()).collect()
        };
        assert_eq!(names("FRAN"), vec!["À faire", "En cours", "Terminé"]);
        assert_eq!(names("ORB"), vec!["In Review"]);
        assert!(data.by_project["EMPTY"].is_empty());
        assert!(!data.by_project.contains_key("NOPE"));
        assert_eq!(
            statuses_query(&["A_1".into()]),
            "project in (\"A_1\") ORDER BY updated DESC"
        );
    }
}
