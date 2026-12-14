//! jira-multi-account FR-49: the cohorte roots the Jira projects are mapped into, and what each
//! one says about a ticket — which site a key of it is of, whether cohorte drives it, or that two
//! sites share the key and nobody can tell.
//!
//! Two Francois projects may share one root (a project on a subfolder of the other), so the save
//! rule of Settings cannot see every clash: the core checks it here, each time.

use super::bridge::{candidates, drive_in, reading, JiraCohorteSettings, KeyLink};
use super::credentials::SavedConnection;
use super::link::{self, RootMapping};
use super::{is_project_key, project_of, JiraSettings};
use crate::cohorte::{same_root, RootView};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;

/// One detected cohorte root, and the Jira projects mapped into it.
pub struct CohorteRoot {
    pub view: RootView,
    mappings: Vec<RootMapping>,
    /// The folder of a mapped project is inside the root but was not detected yet: it may make a
    /// key ambiguous, never link one.
    undetected: Vec<RootMapping>,
}

/// jira-cohorte-bridge FR-10 for one ticket.
#[derive(Debug, PartialEq)]
pub enum Drive {
    /// Francois's own writes are on.
    Undriven,
    Cohorte(KeyLink),
    /// Its key is of two sites in its root, and cohorte carries tickets of that project: nobody
    /// can say which ones, so nothing is written.
    Ambiguous,
}

fn inside(root: &str, dir: &str) -> bool {
    let plain = |p: &str| {
        let p = p.replace('\\', "/");
        let p = p.trim_end_matches('/');
        if cfg!(windows) {
            p.to_lowercase()
        } else {
            p.to_string()
        }
    };
    let (root, dir) = (plain(root), plain(dir));
    dir == root || dir.strip_prefix(&root).is_some_and(|r| r.starts_with('/'))
}

/// Every detected root some mapping leads to. `settings` and `connections` are the ones
/// [`super::resolve`] takes: an unattached mapping, or one whose connection is gone, is of no site
/// and is never tested (jira-cohorte-bridge FR-1, FR-4).
pub fn cohorte_roots(
    settings: &JiraSettings,
    connections: &[SavedConnection],
    dir_of_project: impl Fn(&str) -> Option<String>,
    view_of: impl Fn(&str) -> Option<RootView>,
) -> Vec<CohorteRoot> {
    let mut roots: Vec<CohorteRoot> = Vec::new();
    let mut elsewhere: Vec<(String, RootMapping)> = Vec::new();
    for m in &settings.mappings {
        let connection = connections
            .iter()
            .find(|c| Some(&c.id) == m.connection_id.as_ref());
        let (Some(c), true) = (connection, is_project_key(&m.jira_project_key)) else {
            continue;
        };
        let Some(dir) = dir_of_project(&m.project_id) else {
            continue;
        };
        let mapping = RootMapping {
            project: m.jira_project_key.clone(),
            site: c.site.clone(),
            connection_id: c.id.clone(),
        };
        let Some(view) = view_of(&dir) else {
            elsewhere.push((dir, mapping));
            continue;
        };
        match roots
            .iter_mut()
            .find(|r| same_root(&r.view.root, &view.root))
        {
            Some(r) => r.mappings.push(mapping),
            None => roots.push(CohorteRoot {
                view,
                mappings: vec![mapping],
                undetected: Vec::new(),
            }),
        }
    }
    for (dir, mapping) in elsewhere {
        for r in roots.iter_mut().filter(|r| inside(&r.view.root, &dir)) {
            r.undetected.push(mapping.clone());
        }
    }
    roots
}

impl CohorteRoot {
    /// The two sites or more a Jira project is mapped from here, or `None`.
    pub fn ambiguous(&self, project: &str) -> Option<Vec<String>> {
        let all = [self.mappings.as_slice(), self.undetected.as_slice()].concat();
        let sites = link::sites_of(&all, project);
        (sites.len() > 1).then(|| sites.into_iter().map(str::to_string).collect())
    }

    /// The mappings this root's cohorte tickets may be linked through.
    pub fn linkable(&self) -> Vec<RootMapping> {
        let mut out = link::linkable(&self.mappings);
        out.retain(|m| self.ambiguous(&m.project).is_none());
        out
    }

    /// Whether a ticket of `project` on `site` is linked by its key here: mapped to a project whose
    /// cohorte is detected, and of no other site in this root.
    pub fn links(&self, site: &str, project: &str) -> bool {
        self.linkable()
            .iter()
            .any(|m| m.project == project && m.site == site)
    }

    fn holds(&self, site: &str, project: &str) -> bool {
        let of = |m: &RootMapping| m.site == site && m.project == project;
        self.mappings.iter().any(of) || self.undetected.iter().any(of)
    }

    fn drive(&self, site: &str, key: &str) -> Result<Drive, AppError> {
        let project = project_of(key);
        if self.ambiguous(project).is_none() {
            if !self.links(site, project) {
                return Ok(Drive::Undriven); // no cohorte detected where it is mapped
            }
            let link = drive_in(key, &self.view)?;
            return Ok(link.map_or(Drive::Undriven, Drive::Cohorte));
        }
        if !self.view.snapshotted {
            return Err(reading());
        }
        let mapped = [project.to_string()];
        let carried = candidates(&self.view.tickets)
            .iter()
            .any(|c| link::jira_key_of(c, &mapped).is_some());
        Ok(if carried {
            Drive::Ambiguous
        } else {
            Drive::Undriven
        })
    }
}

/// The root a ticket of `site` is mapped into.
pub fn root_of<'a>(roots: &'a [CohorteRoot], site: &str, key: &str) -> Option<&'a CohorteRoot> {
    roots.iter().find(|r| r.holds(site, project_of(key)))
}

/// **The "driven by cohorte" query** (jira-cohorte-bridge FR-10) for the ticket `key` of `site`.
/// With Jira or the bridge off, or no cohorte where it is mapped, `jira-tickets` behaves
/// unchanged. `JIRA_COHORTE_READING` while the root is not read yet: unknown is not *undriven*.
pub fn drive_of(
    settings: &JiraSettings,
    bridge: &JiraCohorteSettings,
    roots: &[CohorteRoot],
    site: &str,
    key: &str,
) -> Result<Drive, AppError> {
    if !settings.enabled || !bridge.bridge_enabled() {
        return Ok(Drive::Undriven);
    }
    root_of(roots, site, key).map_or(Ok(Drive::Undriven), |r| r.drive(site, key))
}

/// FR-49's refusal, where the user asked to file or host such a ticket.
pub fn ambiguous_key(project: &str, sites: &[String]) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraCohorteAmbiguous,
        format!(
            "{project} is mapped from {} in this cohorte project, so Francois cannot tell whose ticket a cohorte id names.",
            sites.join(" and ")
        ),
        json!({ "jiraProjectKey": project, "sites": sites }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::{cohorte_view as view, mapped, saved};
    use crate::jira::JiraProjectMapping;

    const A: &str = "acme.atlassian.net";
    const B: &str = "client-b.atlassian.net";

    fn connections() -> Vec<SavedConnection> {
        vec![saved("a", A), saved("b", B)]
    }

    /// `WEB` of two sites: A's for `p1`, B's for `p2`.
    fn settings() -> JiraSettings {
        JiraSettings {
            mappings: vec![mapped("a", "WEB", "p1"), mapped("b", "WEB", "p2")],
            ..JiraSettings::default()
        }
    }

    fn on() -> JiraCohorteSettings {
        JiraCohorteSettings::default()
    }

    const WEB_12: (&str, &str, &str) = ("web-12-login", "WEB-12 login", "building");

    /// `p1` and `p2` each in a repository of its own, both with a cohorte `WEB-12`.
    fn apart() -> Vec<CohorteRoot> {
        cohorte_roots(
            &settings(),
            &connections(),
            |id| Some(format!("/{id}")),
            |dir| Some(view(dir, &[WEB_12])),
        )
    }

    /// `p2` is a subfolder of `p1`'s repository.
    fn shared(ids: &[(&str, &str, &str)], detected: bool) -> Vec<CohorteRoot> {
        cohorte_roots(
            &settings(),
            &connections(),
            |id| Some(if id == "p1" { "/w" } else { "/w/site" }.to_string()),
            |dir| (dir == "/w" || detected).then(|| view("/w", ids)),
        )
    }

    #[test]
    fn each_root_says_the_site_of_its_keys() {
        let roots = apart();
        assert_eq!(roots.len(), 2);
        for (root, site, id) in [(&roots[0], A, "a"), (&roots[1], B, "b")] {
            assert_eq!(root.ambiguous("WEB"), None);
            assert_eq!(
                root.linkable(),
                vec![RootMapping {
                    project: "WEB".into(),
                    site: site.into(),
                    connection_id: id.into()
                }]
            );
            let Ok(Drive::Cohorte(l)) = drive_of(&settings(), &on(), &roots, site, "WEB-12") else {
                panic!("{site}");
            };
            assert_eq!(l.root, root.view.root);
        }
        let none = drive_of(&settings(), &on(), &roots, "other.atlassian.net", "WEB-12");
        assert_eq!(none.unwrap(), Drive::Undriven);
    }

    #[test]
    fn a_key_of_two_sites_in_one_root_is_ambiguous() {
        // Detected or not, a mapped folder inside the root counts.
        for detected in [true, false] {
            let roots = shared(&[WEB_12], detected);
            assert_eq!(roots.len(), 1);
            assert_eq!(
                roots[0].ambiguous("WEB"),
                Some(vec![A.to_string(), B.to_string()])
            );
            assert!(roots[0].linkable().is_empty());
            for site in [A, B] {
                // Whichever number it has: cohorte carries tickets of that project.
                for key in ["WEB-12", "WEB-99"] {
                    let said = drive_of(&settings(), &on(), &roots, site, key).unwrap();
                    assert_eq!(said, Drive::Ambiguous, "{site} {key}");
                }
            }
        }
        // cohorte carries none of them: Francois's own writes are the only ones.
        let others = [
            ("orb-1-x", "ORB-1 x", "building"),
            ("web-2", "Not the key", "building"),
        ];
        let roots = shared(&others, true);
        for site in [A, B] {
            let said = drive_of(&settings(), &on(), &roots, site, "WEB-12").unwrap();
            assert_eq!(said, Drive::Undriven);
        }
        let e = ambiguous_key("WEB", &roots[0].ambiguous("WEB").unwrap());
        assert_eq!(e.code, ErrorCode::JiraCohorteAmbiguous);
        assert_eq!(
            e.detail.unwrap(),
            json!({ "jiraProjectKey": "WEB", "sites": [A, B] })
        );
    }

    /// Refused by Settings, but `jira.json` can be edited by hand.
    #[test]
    fn a_file_edited_by_hand_is_ambiguous_too() {
        let mut s = settings();
        s.mappings[1].project_id = "p1".into();
        let roots = cohorte_roots(
            &s,
            &connections(),
            |_| Some("/w".into()),
            |dir| Some(view(dir, &[WEB_12])),
        );
        assert!(roots[0].linkable().is_empty());
        let said = drive_of(&s, &on(), &roots, A, "WEB-12").unwrap();
        assert_eq!(said, Drive::Ambiguous);
    }

    #[test]
    fn a_mapping_of_no_account_is_never_tested() {
        let s = JiraSettings {
            mappings: vec![
                JiraProjectMapping {
                    connection_id: None,
                    ..mapped("", "WEB", "p1")
                },
                mapped("gone", "WEB", "p1"),
            ],
            ..JiraSettings::default()
        };
        let roots = cohorte_roots(
            &s,
            &connections(),
            |_| Some("/w".into()),
            |dir| Some(view(dir, &[])),
        );
        assert!(roots.is_empty());
    }

    /// jira-cohorte-bridge FR-1: every condition gates the bridge.
    #[test]
    fn the_bridge_needs_jira_on_the_switch_and_a_detected_root() {
        let roots = apart();
        let off = JiraCohorteSettings {
            enabled: false,
            ..on()
        };
        let jira_off = JiraSettings {
            enabled: false,
            ..settings()
        };
        for (s, b) in [(&settings(), &off), (&jira_off, &on())] {
            let said = drive_of(s, b, &roots, A, "WEB-12").unwrap();
            assert_eq!(said, Drive::Undriven);
        }
        let nowhere = cohorte_roots(&settings(), &connections(), |_| Some("/w".into()), |_| None);
        assert!(nowhere.is_empty());
    }

    /// jira-cohorte-bridge FR-10: until cohorte's tickets are read, nothing is known — ambiguous
    /// key or not.
    #[test]
    fn a_root_not_read_yet_is_unknown_never_undriven() {
        for mut roots in [apart(), shared(&[WEB_12], true)] {
            roots[0].view.snapshotted = false;
            let e = drive_of(&settings(), &on(), &roots, A, "WEB-12").unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraCohorteReading);
        }
    }

    #[test]
    fn a_folder_is_inside_its_root_by_whole_names() {
        assert!(inside("/w", "/w") && inside("/w/", "/w/site") && inside(r"D:\w", r"D:\w\site"));
        assert!(!inside("/w", "/web") && !inside("/w/site", "/w"));
    }
}
