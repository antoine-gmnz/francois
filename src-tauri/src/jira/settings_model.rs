//! The shared model of Settings › Jira (contract/jira-tickets.ts, jira-tickets FR-7–FR-12 and
//! jira-multi-account FR-20–FR-25), and which connection a ticket belongs to ([`resolve`]).
//!
//! [`JiraSettings`] is everything the user saved, for every connection. The paths that read or
//! write one ticket never see it whole: they take a [`ConnectionSettings`], what it says for
//! **one** connection — its mappings, its criteria source, its two statuses — so nothing mapped
//! with another account can be reached through them.

use super::credentials::SavedConnection;
use super::is_project_key;
use serde::{Deserialize, Serialize};

pub const DEFAULT_JQL: &str =
    "assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done";
pub const DEFAULT_HEADING: &str = "Acceptance criteria";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraProjectMapping {
    /// jira-multi-account FR-20: absent = *unattached*, from before the connections had an id.
    /// Such a mapping is kept and shown, never queried and never resolved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
    pub jira_project_key: String,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    /// Its own query (its FR-21); absent = [`JiraSettings::jql`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jql: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CriteriaSource {
    Section {
        heading: String,
    },
    Field {
        #[serde(rename = "fieldId")]
        field_id: String,
    },
}

impl Default for CriteriaSource {
    fn default() -> Self {
        CriteriaSource::Section {
            heading: DEFAULT_HEADING.to_string(),
        }
    }
}

/// What is set per connection (jira-multi-account FR-22). One without a row has the defaults.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraConnectionOptions {
    pub connection_id: String,
    #[serde(default)]
    pub criteria_source: CriteriaSource,
    /// `None` ⇒ that write is disabled: a status is picked, never guessed.
    #[serde(default)]
    pub start_status: Option<String>,
    #[serde(default)]
    pub hand_back_status: Option<String>,
}

/// The four write switches, for every connection.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraWriteSettings {
    pub start_transition: bool,
    pub hand_back_transition: bool,
    pub hand_back_comment: bool,
    pub worklog: bool,
}

impl Default for JiraWriteSettings {
    fn default() -> Self {
        JiraWriteSettings {
            start_transition: true,
            hand_back_transition: true,
            hand_back_comment: true,
            worklog: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraSettings {
    pub enabled: bool,
    pub mappings: Vec<JiraProjectMapping>,
    /// The default query.
    pub jql: String,
    pub branch_template: String,
    pub session_name_template: String,
    pub writes: JiraWriteSettings,
    pub connections: Vec<JiraConnectionOptions>,
}

impl Default for JiraSettings {
    fn default() -> Self {
        JiraSettings {
            enabled: true,
            mappings: Vec::new(),
            jql: DEFAULT_JQL.to_string(),
            branch_template: "{type}/{key}-{slug}".to_string(),
            session_name_template: "{slug}".to_string(),
            writes: JiraWriteSettings::default(),
            connections: Vec::new(),
        }
    }
}

impl JiraSettings {
    /// jira-multi-account FR-21: the query a mapping lists with.
    pub fn query_of<'a>(&'a self, mapping: &'a JiraProjectMapping) -> &'a str {
        mapping.jql.as_deref().unwrap_or(&self.jql)
    }

    /// What these settings say for one connection.
    pub fn for_connection(&self, id: &str) -> ConnectionSettings {
        let options = self
            .connections
            .iter()
            .find(|o| o.connection_id == id)
            .cloned()
            .unwrap_or_default();
        ConnectionSettings {
            connection_id: id.to_string(),
            enabled: self.enabled,
            mappings: self
                .mappings
                .iter()
                .filter(|m| m.connection_id.as_deref() == Some(id))
                .cloned()
                .collect(),
            jql: self.jql.clone(),
            writes: self.writes.clone(),
            criteria_source: options.criteria_source,
            start_status: options.start_status,
            hand_back_status: options.hand_back_status,
        }
    }

    /// FR-22: without the rows that name a connection the registry does not have.
    pub fn known_to(mut self, connections: &[SavedConnection]) -> Self {
        let known = |id: &str| connections.iter().any(|c| c.id == id);
        self.mappings
            .retain(|m| m.connection_id.as_deref().is_none_or(known));
        self.connections.retain(|o| known(&o.connection_id));
        self
    }
}

/// [`JiraSettings`] as they apply to one connection.
#[derive(Clone, Debug, PartialEq)]
pub struct ConnectionSettings {
    pub connection_id: String,
    pub enabled: bool,
    /// Only the ones of this connection.
    pub mappings: Vec<JiraProjectMapping>,
    pub jql: String,
    pub writes: JiraWriteSettings,
    pub criteria_source: CriteriaSource,
    pub start_status: Option<String>,
    pub hand_back_status: Option<String>,
}

impl Default for ConnectionSettings {
    fn default() -> Self {
        JiraSettings::default().for_connection("")
    }
}

impl ConnectionSettings {
    /// The Francois project a Jira project key is mapped to. A key that fails the FR-8 pattern
    /// never matches, so a hand-edited `jira.json` cannot smuggle one into the JQL.
    pub fn project_for(&self, jira_key: &str) -> Option<&JiraProjectMapping> {
        if !is_project_key(jira_key) {
            return None;
        }
        self.mappings
            .iter()
            .find(|m| m.jira_project_key == jira_key)
    }

    /// The mapped keys that pass FR-8, de-duplicated, in mapping order.
    pub fn mapped_keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = Vec::new();
        for m in &self.mappings {
            if is_project_key(&m.jira_project_key) && !keys.contains(&m.jira_project_key) {
                keys.push(m.jira_project_key.clone());
            }
        }
        keys
    }

    /// FR-16: the same settings with only the mappings of one Francois project, so the query, the
    /// row filter and the list cache key all follow the project scope.
    pub fn scoped_to(mut self, project_id: &str) -> ConnectionSettings {
        self.mappings.retain(|m| m.project_id == project_id);
        self
    }
}

/// jira-multi-account FR-24: the mapping a ticket of `site` in `project_key` belongs to, and its
/// connection. Nothing is found when the mapping or its connection is gone, when the mapping is
/// unattached, or when the site is unknown — and **nothing else is tried**: not another account of
/// the same site, not the first connection. A save keeps the answer unique (FR-20).
///
/// The frontend's twin is `src/lib/jira-resolve.ts`, tested on the same vectors.
pub fn resolve<'a>(
    settings: &'a JiraSettings,
    connections: &'a [SavedConnection],
    site: Option<&str>,
    project_key: &str,
) -> Option<(&'a JiraProjectMapping, &'a SavedConnection)> {
    let site = site.filter(|s| !s.is_empty())?;
    if !is_project_key(project_key) {
        return None;
    }
    settings
        .mappings
        .iter()
        .filter(|m| m.jira_project_key == project_key)
        .find_map(|m| {
            let id = m.connection_id.as_deref()?;
            let c = connections.iter().find(|c| c.id == id && c.site == site)?;
            Some((m, c))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::{mapped, saved};
    use serde_json::json;

    #[test]
    fn settings_default_and_round_trip_in_the_contract_shape() {
        let s = JiraSettings::default();
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(
            v,
            json!({
                "enabled": true,
                "mappings": [],
                "jql": DEFAULT_JQL,
                "branchTemplate": "{type}/{key}-{slug}",
                "sessionNameTemplate": "{slug}",
                "writes": {
                    "startTransition": true, "handBackTransition": true,
                    "handBackComment": true, "worklog": false
                },
                "connections": []
            })
        );
        assert_eq!(serde_json::from_value::<JiraSettings>(v).unwrap(), s);

        let full = json!({
            "enabled": false,
            "mappings": [
                { "connectionId": "a", "jiraProjectKey": "ORB", "projectId": "p1",
                  "baseBranch": "main", "jql": "project = ORB" },
                { "jiraProjectKey": "OLD", "projectId": "p2" }
            ],
            "jql": "x = 1",
            "branchTemplate": "{key}",
            "sessionNameTemplate": "{key}",
            "writes": {
                "startTransition": false, "handBackTransition": false,
                "handBackComment": false, "worklog": true
            },
            "connections": [{
                "connectionId": "a",
                "criteriaSource": { "kind": "field", "fieldId": "customfield_10042" },
                "startStatus": "En cours", "handBackStatus": null
            }]
        });
        let s: JiraSettings = serde_json::from_value(full.clone()).unwrap();
        assert_eq!(serde_json::to_value(&s).unwrap(), full);
    }

    #[test]
    fn partial_settings_fill_in_defaults_and_ignore_unknown_fields() {
        let s: JiraSettings = serde_json::from_value(json!({
            "mappings": [{ "jiraProjectKey": "ORB", "projectId": "p1" }],
            "connections": [{ "connectionId": "a" }],
            "somethingNew": 1
        }))
        .unwrap();
        assert_eq!(s.jql, DEFAULT_JQL);
        assert_eq!(s.mappings[0].base_branch, None);
        assert_eq!(s.connections[0].criteria_source, CriteriaSource::default());
        assert!(s.enabled);
    }

    #[test]
    fn an_invalid_mapping_key_is_never_mapped() {
        let s = ConnectionSettings {
            mappings: vec![
                mapped("a", "ORB", "p1"),
                mapped("a", "x) OR (1=1", "p2"),
                mapped("a", "ORB", "p3"),
            ],
            ..ConnectionSettings::default()
        };
        assert_eq!(s.mapped_keys(), vec!["ORB".to_string()]);
        assert!(s.project_for("x) OR (1=1").is_none());
        assert_eq!(s.project_for("ORB").unwrap().project_id, "p1");
    }

    #[test]
    fn a_mapping_uses_its_query_else_the_default() {
        let mut s = JiraSettings {
            mappings: vec![mapped("a", "ORB", "p1"), mapped("a", "DOC", "p1")],
            ..JiraSettings::default()
        };
        s.mappings[1].jql = Some("status = Open".into());
        assert_eq!(s.query_of(&s.mappings[0]), DEFAULT_JQL);
        assert_eq!(s.query_of(&s.mappings[1]), "status = Open");
    }

    #[test]
    fn one_connection_sees_its_own_mappings_and_options_only() {
        let options = |id: &str, status: &str| JiraConnectionOptions {
            connection_id: id.into(),
            start_status: Some(status.into()),
            hand_back_status: None,
            criteria_source: CriteriaSource::Field {
                field_id: format!("customfield_{id}"),
            },
        };
        let unattached = JiraProjectMapping {
            connection_id: None,
            ..mapped("", "OLD", "p1")
        };
        let mut s = JiraSettings {
            enabled: false,
            mappings: vec![
                mapped("a", "ORB", "p1"),
                mapped("b", "WEB", "p2"),
                unattached,
            ],
            connections: vec![options("a", "En cours"), options("b", "Doing")],
            ..JiraSettings::default()
        };
        s.writes.worklog = true;
        let b = s.for_connection("b");
        assert_eq!(b.mapped_keys(), vec!["WEB"]);
        assert_eq!(b.start_status.as_deref(), Some("Doing"));
        assert_eq!(b.criteria_source, options("b", "").criteria_source);
        assert!(!b.enabled && b.writes.worklog);
        // No row, no mapping: the defaults. And nobody owns the unattached one.
        for id in ["c", ""] {
            let none = s.for_connection(id);
            assert!(none.mappings.is_empty());
            assert_eq!(none.criteria_source, CriteriaSource::default());
            assert_eq!(none.start_status, None);
        }

        let s = s.known_to(&[saved("a", "acme.atlassian.net")]);
        let keys: Vec<_> = s.mappings.iter().map(|m| &m.jira_project_key).collect();
        assert_eq!(keys, vec!["ORB", "OLD"]);
        assert_eq!(s.connections, vec![options("a", "En cours")]);
    }

    /// The same vectors as `src/lib/jira-resolve.test.ts`.
    #[test]
    fn resolve_never_falls_back() {
        const ACME: &str = "acme.atlassian.net";
        const CLIENT: &str = "client-b.atlassian.net";
        let connections = [saved("a", ACME), saved("a2", ACME), saved("b", CLIENT)];
        let s = JiraSettings {
            mappings: vec![
                mapped("a", "WEB", "p1"),
                mapped("b", "WEB", "p2"),
                mapped("a2", "DOC", "p3"),
                mapped("gone", "ORB", "p4"),
                JiraProjectMapping {
                    connection_id: None,
                    ..mapped("", "OLD", "p5")
                },
            ],
            ..JiraSettings::default()
        };
        for (site, key, want) in [
            (Some(ACME), "WEB", Some(("a", "p1"))),
            (Some(CLIENT), "WEB", Some(("b", "p2"))),
            // Mapped with the other account of the site: that one, and only that one.
            (Some(ACME), "DOC", Some(("a2", "p3"))),
            (Some(CLIENT), "DOC", None),
            // Its connection was removed.
            (Some(ACME), "ORB", None),
            // Unattached.
            (Some(ACME), "OLD", None),
            // No site, or one no account is on.
            (None, "WEB", None),
            (Some(""), "WEB", None),
            (Some("other.atlassian.net"), "WEB", None),
            // Not mapped at all, or not a key.
            (Some(ACME), "NEW", None),
            (Some(ACME), "web", None),
        ] {
            let got = resolve(&s, &connections, site, key);
            assert_eq!(
                got.map(|(m, c)| (c.id.as_str(), m.project_id.as_str())),
                want,
                "{site:?} {key}"
            );
        }
    }
}
