//! jira-tickets §4.2 (JI-3, FRAN-30): Settings › Jira on the core side — validation of a save
//! (jira-multi-account FR-20 mapping rules, its FR-21 queries, FR-10 placeholders, FR-12 criteria
//! source), the sweep of mappings whose project is gone (FR-8), and the status names offered by
//! the two write pickers (FR-11). `settings_file` is what writes `jira.json`.
//!
//! A refusal names the row it is about, and nothing is saved. None of it asks Jira: the settings
//! of a disconnected account can be edited (jira-multi-account decision 12).

use super::client::SearchPage;
use super::connections::not_found;
use super::settings_file::Accounts;
use super::tickets::{not_enabled, Service};
use super::{
    is_project_key, jql, ConnectionSettings, CriteriaSource, JiraConnectionOptions,
    JiraProjectMapping, JiraProjectRef, JiraSettings, JiraStatus, JiraStatusesData,
};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::collections::BTreeMap;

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

/// `e`, with what it is about added to its detail.
fn about(mut e: AppError, what: &[(&str, &str)]) -> AppError {
    let detail = e.detail.get_or_insert_with(|| json!({}));
    for (key, value) in what {
        detail[*key] = json!(value);
    }
    e
}

fn clean_status(field: &str, s: &Option<String>) -> Result<Option<String>, AppError> {
    match s.as_deref().map(str::trim) {
        None | Some("") => Ok(None),
        Some(t) if t.len() > STATUS_MAX => Err(invalid(field, "A status name is too long.")),
        Some(t) => Ok(Some(t.to_string())),
    }
}

fn is_custom_field(id: &str) -> bool {
    id.strip_prefix("customfield_")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// A query must survive the wrapper (terminated quotes, balanced parentheses); Jira judges the
/// rest, in the dry run the page makes first.
fn check_jql(query: &str) -> Result<(), AppError> {
    if query.len() > JQL_MAX {
        return Err(jql::invalid("The query is too long."));
    }
    jql::wrap(query, "X").map(|_| ())
}

fn trimmed(s: &Option<String>) -> Option<String> {
    let s = s.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
    Some(s.to_string())
}

/// One mapping on its own: its key, connection, project, branch and query.
fn check_mapping(
    m: &JiraProjectMapping,
    previous: &JiraSettings,
    project_ids: &[String],
    accounts: &Accounts,
) -> Result<(), AppError> {
    let key = &m.jira_project_key;
    if !is_project_key(key) {
        return Err(invalid(
            "mappings",
            format!("\"{key}\" is not a Jira project key."),
        ));
    }
    match m.connection_id.as_deref() {
        Some(id) => {
            if !accounts.all.iter().any(|c| c.id == id) {
                return Err(not_found(id));
            }
        }
        // FR-20: an unattached row is kept as it is. A new one is only possible while there is no
        // account at all: the first one gets it (FR-28).
        None => {
            let known = |p: &JiraProjectMapping| {
                p.connection_id.is_none() && p.jira_project_key == m.jira_project_key
            };
            if !accounts.all.is_empty() && !previous.mappings.iter().any(known) {
                return Err(invalid(
                    "mappings",
                    format!("Choose the Jira account {key} is read with."),
                ));
            }
        }
    }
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
    m.jql.as_deref().map_or(Ok(()), check_jql)
}

/// FR-20's two rules between mappings: one Jira project — its site and its key — maps to one
/// Francois project, whichever account sees it; and one Francois project never holds the same key
/// of two sites, where `WEB-12` would name two tickets and two branches of one repository.
fn check_pair(
    m: &JiraProjectMapping,
    earlier: &[JiraProjectMapping],
    accounts: &Accounts,
) -> Result<(), AppError> {
    let site = |m: &JiraProjectMapping| {
        let id = m.connection_id.as_deref()?;
        let c = accounts.all.iter().find(|c| c.id == id)?;
        Some(c.site.as_str())
    };
    let key = &m.jira_project_key;
    let same_key = || earlier.iter().filter(|e| e.jira_project_key == *key);
    let refuse = |why: &str, message: String| {
        let e = invalid("mappings", message);
        Err(about(e, &[("why", why)]))
    };
    if same_key().any(|e| site(e) == site(m)) {
        return refuse(
            "alreadyMapped",
            format!("{key} is already mapped — a Jira project maps to one Francois project."),
        );
    }
    let attached = |m| site(m).is_some();
    if attached(m) && same_key().any(|e| attached(e) && e.project_id == m.project_id) {
        return refuse(
            "sameKeyTwoSites",
            format!("Two Jira sites have a project {key}. Map them to two Francois projects."),
        );
    }
    Ok(())
}

fn clean_options(o: &JiraConnectionOptions) -> Result<JiraConnectionOptions, AppError> {
    // FR-12.
    let criteria_source = match &o.criteria_source {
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
    Ok(JiraConnectionOptions {
        connection_id: o.connection_id.clone(),
        criteria_source,
        // FR-11: the saved names are the only ones writes use; blank = "pick a status".
        start_status: clean_status("startStatus", &o.start_status)?,
        hand_back_status: clean_status("handBackStatus", &o.hand_back_status)?,
    })
}

/// Validates and normalises a `jira_saveSettings` payload against the registered project ids, the
/// saved connections, and the `previous` settings (an unattached mapping may only stay).
/// Normalising: keys/templates/queries trimmed, an empty branch, query or status name is absent.
pub fn validate(
    input: &JiraSettings,
    previous: &JiraSettings,
    project_ids: &[String],
    accounts: &Accounts,
) -> Result<JiraSettings, AppError> {
    let mut out = input.clone();
    for m in out.mappings.iter_mut() {
        m.jira_project_key = m.jira_project_key.trim().to_string();
        m.base_branch = trimmed(&m.base_branch);
        m.jql = trimmed(&m.jql);
    }
    for (i, m) in out.mappings.iter().enumerate() {
        check_mapping(m, previous, project_ids, accounts)
            .and_then(|()| check_pair(m, &out.mappings[..i], accounts))
            .map_err(|e| {
                let mut row = vec![("jiraProjectKey", m.jira_project_key.as_str())];
                row.extend(m.connection_id.as_deref().map(|id| ("connectionId", id)));
                about(e, &row)
            })?;
    }

    // FR-9: the default query.
    out.jql = out.jql.trim().to_string();
    check_jql(&out.jql)?;

    // FR-10.
    out.branch_template = out.branch_template.trim().to_string();
    out.session_name_template = out.session_name_template.trim().to_string();
    check_template("branchTemplate", &out.branch_template, BRANCH_PLACEHOLDERS)?;
    check_template(
        "sessionNameTemplate",
        &out.session_name_template,
        NAME_PLACEHOLDERS,
    )?;

    // jira-multi-account FR-22: at most one row per connection.
    for (i, o) in input.connections.iter().enumerate() {
        let id = o.connection_id.as_str();
        if !accounts.all.iter().any(|c| c.id == id) {
            return Err(not_found(id));
        }
        if input.connections[..i].iter().any(|e| e.connection_id == id) {
            let e = invalid("connections", "This Jira account has its options twice.");
            return Err(about(e, &[("connectionId", id)]));
        }
        out.connections[i] = clean_options(o).map_err(|e| about(e, &[("connectionId", id)]))?;
    }
    // Nothing but *Remove* deletes a row: one the caller does not name is one it never saw.
    for o in &previous.connections {
        let known = accounts.all.iter().any(|c| c.id == o.connection_id);
        let named = |x: &JiraConnectionOptions| x.connection_id == o.connection_id;
        if known && !out.connections.iter().any(named) {
            out.connections.push(o.clone());
        }
    }
    Ok(out)
}

/// FR-8: a mapping whose project no longer resolves is dropped (on load, so its row disappears).
pub fn drop_orphans(mut settings: JiraSettings, project_ids: &[String]) -> JiraSettings {
    settings
        .mappings
        .retain(|m| project_ids.iter().any(|p| p == &m.project_id));
    settings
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
    pub fn projects(&self, settings: &ConnectionSettings) -> Result<Vec<JiraProjectRef>, AppError> {
        if !settings.enabled {
            return Err(not_enabled());
        }
        self.projects_gate.run(|| self.client.projects())
    }

    /// `jira_projectStatuses` (FR-11): off ⇒ no spawn; no mapping ⇒ `JIRA_NO_MAPPING`, no spawn.
    pub fn statuses(&self, settings: &ConnectionSettings) -> Result<JiraStatusesData, AppError> {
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
    use super::super::testutil::{mapped, saved};
    use super::super::{StatusCategory, DEFAULT_JQL};
    use super::*;
    use serde_json::{Map, Value};

    const ACME: &str = "acme.atlassian.net";

    /// The defaults, as a mutable starting point for one test.
    fn base() -> JiraSettings {
        JiraSettings::default()
    }

    fn ids() -> Vec<String> {
        vec!["p-orbit".into(), "p-docs".into()]
    }

    /// Two accounts of acme (`a`, `a2`) and one of client-b (`b`).
    fn accounts() -> Accounts {
        Accounts {
            all: vec![
                saved("a", ACME),
                saved("a2", ACME),
                saved("b", "client-b.atlassian.net"),
            ],
            old: None,
        }
    }

    /// A save over the defaults.
    fn check(s: &JiraSettings) -> Result<JiraSettings, AppError> {
        validate(s, &base(), &ids(), &accounts())
    }

    fn with(mappings: Vec<JiraProjectMapping>) -> JiraSettings {
        JiraSettings { mappings, ..base() }
    }

    fn unattached(key: &str, project: &str) -> JiraProjectMapping {
        JiraProjectMapping {
            connection_id: None,
            ..mapped("", key, project)
        }
    }

    fn options(id: &str) -> JiraConnectionOptions {
        JiraConnectionOptions {
            connection_id: id.into(),
            ..JiraConnectionOptions::default()
        }
    }

    fn field(e: &AppError) -> Option<&str> {
        detail(e, "field")
    }

    fn detail<'a>(e: &'a AppError, key: &str) -> Option<&'a str> {
        e.detail.as_ref()?.get(key)?.as_str()
    }

    /// `(why, connectionId, jiraProjectKey)` of a refused mapping.
    fn refused(s: &JiraSettings) -> (Option<String>, Option<String>, Option<String>) {
        let e = check(s).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
        assert_eq!(field(&e), Some("mappings"));
        let d = |k| detail(&e, k).map(str::to_string);
        (d("why"), d("connectionId"), d("jiraProjectKey"))
    }

    fn row(why: &str, id: &str, key: &str) -> (Option<String>, Option<String>, Option<String>) {
        (Some(why.into()), Some(id.into()), Some(key.into()))
    }

    #[test]
    fn site_and_key_are_unique() {
        // One Francois project may receive several, from several accounts.
        assert!(check(&with(vec![
            mapped("a", "ORB", "p-orbit"),
            mapped("a2", "DOC", "p-orbit"),
            mapped("b", "WEB", "p-orbit"),
        ]))
        .is_ok());
        // The same Jira project twice: by one account, or by two that both see it.
        for other in ["a", "a2"] {
            let s = with(vec![
                mapped("a", "ORB", "p-orbit"),
                mapped(other, "ORB", "p-docs"),
            ]);
            assert_eq!(refused(&s), row("alreadyMapped", other, "ORB"));
        }
    }

    #[test]
    fn the_same_key_on_two_sites() {
        let to = |project: &str| {
            with(vec![
                mapped("a", "WEB", "p-orbit"),
                mapped("b", "WEB", project),
            ])
        };
        assert!(check(&to("p-docs")).is_ok());
        assert_eq!(refused(&to("p-orbit")), row("sameKeyTwoSites", "b", "WEB"));
    }

    #[test]
    fn an_unknown_connection_is_refused() {
        let e = check(&with(vec![
            mapped("a", "DOC", "p-docs"),
            mapped("gone", "ORB", "p-orbit"),
        ]))
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
        assert_eq!(detail(&e, "connectionId"), Some("gone"));
        assert_eq!(detail(&e, "jiraProjectKey"), Some("ORB"));

        let e = check(&JiraSettings {
            connections: vec![options("gone")],
            ..base()
        })
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
        assert_eq!(detail(&e, "connectionId"), Some("gone"));
    }

    #[test]
    fn an_unattached_mapping_may_only_stay() {
        let s = with(vec![unattached("ORB", "p-orbit")]);
        assert_eq!(refused(&s), (None, None, Some("ORB".into())));
        // It was there: kept, next to the same key of a known site, its branch edited.
        let mut kept = with(vec![
            unattached("ORB", "p-orbit"),
            mapped("a", "ORB", "p-orbit"),
        ]);
        kept.mappings[0].base_branch = Some("main".into());
        let who = accounts();
        assert!(validate(&kept, &s, &ids(), &who).is_ok());
        // Twice is still twice.
        let twice = with(vec![
            unattached("ORB", "p-orbit"),
            unattached("ORB", "p-docs"),
        ]);
        let e = validate(&twice, &s, &ids(), &who).unwrap_err();
        assert_eq!(detail(&e, "why"), Some("alreadyMapped"));
        // Nobody is connected yet: the first account will get it.
        assert!(validate(&s, &base(), &ids(), &Accounts::default()).is_ok());
    }

    #[test]
    fn mapping_keys_projects_and_branches_are_checked() {
        assert_eq!(
            refused(&with(vec![mapped("a", "orb", "p-orbit")])).2,
            Some("orb".into())
        );
        let e = check(&with(vec![mapped("a", "A_1", "p-gone")])).unwrap_err();
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
        assert_eq!(detail(&e, "projectId"), Some("p-gone"));
        assert_eq!(detail(&e, "jiraProjectKey"), Some("A_1"));
        let branch = JiraProjectMapping {
            base_branch: Some("has space".into()),
            ..mapped("a", "A_1", "p-orbit")
        };
        assert_eq!(refused(&with(vec![branch])).1, Some("a".into()));
    }

    #[test]
    fn saving_normalises_blanks_and_whitespace() {
        let own = |key: &str, query: &str| JiraProjectMapping {
            jql: Some(query.into()),
            base_branch: Some("  ".into()),
            ..mapped("a", key, "p-docs")
        };
        let s = JiraSettings {
            mappings: vec![own(" A1 ", "  "), own("B1", " status = Open ")],
            jql: format!("  {DEFAULT_JQL} "),
            connections: vec![JiraConnectionOptions {
                start_status: Some(" En cours ".into()),
                hand_back_status: Some("".into()),
                ..options("a")
            }],
            ..base()
        };
        let out = check(&s).unwrap();
        assert_eq!(out.mappings[0], mapped("a", "A1", "p-docs"));
        assert_eq!(out.mappings[1].jql.as_deref(), Some("status = Open"));
        assert_eq!(out.jql, DEFAULT_JQL);
        let o = &out.connections[0];
        assert_eq!(o.start_status.as_deref(), Some("En cours"));
        assert_eq!(o.hand_back_status, None);
    }

    #[test]
    fn an_invalid_query_names_its_row() {
        for bad in ["(status = Open", "summary ~ \"x", &"x".repeat(JQL_MAX + 1)] {
            let s = with(vec![
                mapped("a", "ORB", "p-orbit"),
                JiraProjectMapping {
                    jql: Some(bad.to_string()),
                    ..mapped("b", "WEB", "p-docs")
                },
            ]);
            let e = check(&s).unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraJqlInvalid);
            assert_eq!(detail(&e, "connectionId"), Some("b"));
            assert_eq!(detail(&e, "jiraProjectKey"), Some("WEB"));
            assert!(detail(&e, "message").is_some());
            // The default one names no row.
            let e = check(&JiraSettings {
                jql: bad.to_string(),
                ..base()
            })
            .unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraJqlInvalid);
            assert_eq!(detail(&e, "connectionId"), None);
        }
    }

    #[test]
    fn options_are_checked_per_connection() {
        let save = |source: CriteriaSource| {
            check(&JiraSettings {
                connections: vec![
                    options("a"),
                    JiraConnectionOptions {
                        criteria_source: source,
                        ..options("b")
                    },
                ],
                ..base()
            })
        };
        let heading = |h: &str| CriteriaSource::Section { heading: h.into() };
        let of_field = |f: &str| CriteriaSource::Field { field_id: f.into() };
        assert_eq!(
            save(heading(" Critères d'acceptation "))
                .unwrap()
                .connections[1]
                .criteria_source,
            heading("Critères d'acceptation")
        );
        assert!(save(of_field("customfield_10042")).is_ok());
        for bad in [of_field("summary"), heading(" ")] {
            let e = save(bad).unwrap_err();
            assert_eq!(field(&e), Some("criteriaSource"));
            assert_eq!(detail(&e, "connectionId"), Some("b"));
        }
        let long = JiraConnectionOptions {
            start_status: Some("x".repeat(STATUS_MAX + 1)),
            ..options("a")
        };
        for (rows, wrong) in [
            (vec![options("a"), options("a")], "connections"),
            (vec![long], "startStatus"),
        ] {
            let s = JiraSettings {
                connections: rows,
                ..base()
            };
            let e = check(&s).unwrap_err();
            assert_eq!(field(&e), Some(wrong));
            assert_eq!(detail(&e, "connectionId"), Some("a"));
        }
    }

    #[test]
    fn turned_off_or_unmapped_reads_never_reach_jira() {
        use super::super::client::fake::FakeClient;
        use std::sync::Arc;
        let fake = Arc::new(FakeClient::default());
        let svc = Service::new(Arc::new(fake.clone()));
        let mut s = ConnectionSettings {
            enabled: false,
            mappings: vec![mapped("a", "ORB", "p-orbit")],
            ..ConnectionSettings::default()
        };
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
        s.mappings = vec![mapped("a", "ORB", "p-orbit")];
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
        assert_eq!(check(&d).unwrap(), d);
    }

    #[test]
    fn unknown_placeholders_are_refused_on_save() {
        let mut s = base();
        s.branch_template = "{type}/{key}-{summary}".into();
        assert_eq!(field(&check(&s).unwrap_err()), Some("branchTemplate"));
        s.branch_template = "{type}/{key".into();
        assert_eq!(field(&check(&s).unwrap_err()), Some("branchTemplate"));
        s.branch_template = "work/{key}".into();
        s.session_name_template = "{key} {summary}".into();
        assert!(check(&s).is_ok());
        s.session_name_template = "{assignee}".into();
        assert_eq!(field(&check(&s).unwrap_err()), Some("sessionNameTemplate"));
        s.session_name_template = "  ".into();
        assert!(check(&s).is_err());
    }

    #[test]
    fn an_unbalanced_jql_is_refused_before_jira_is_asked() {
        let mut s = base();
        s.jql = "(project = ORB".into();
        assert_eq!(check(&s).unwrap_err().code, ErrorCode::JiraJqlInvalid);
        s.jql = String::new();
        assert!(check(&s).is_ok(), "an empty JQL lists the mapped projects");
    }

    #[test]
    fn orphan_mappings_are_dropped() {
        let mut s = base();
        s.mappings = vec![
            mapped("a", "ORB", "p-orbit"),
            mapped("a", "OLD", "p-deleted"),
        ];
        let out = drop_orphans(s, &ids());
        assert_eq!(out.mappings, vec![mapped("a", "ORB", "p-orbit")]);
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

    /// A page that read the settings before an account got its options does not delete them.
    #[test]
    fn options_the_caller_does_not_name_are_kept() {
        let who = accounts();
        let row = |id: &str| JiraConnectionOptions {
            connection_id: id.into(),
            start_status: Some("En cours".into()),
            ..JiraConnectionOptions::default()
        };
        let before = JiraSettings {
            connections: vec![row("a"), row("gone")],
            ..JiraSettings::default()
        };
        let stale = JiraSettings {
            connections: vec![row("b")],
            ..JiraSettings::default()
        };
        let out = validate(&stale, &before, &[], &who).unwrap();
        assert_eq!(out.connections, vec![row("b"), row("a")]);
    }
}
