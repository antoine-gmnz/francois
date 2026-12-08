//! orchestrator-session FR-5/FR-11: a read-only view of registry entries for
//! domains that resolve a project by id or name and apply its defaults on the
//! core side (the orchestrator's step spawns). The registry's own types keep
//! their private fields; this is the one flattened copy that leaves the domain.

use super::*;
use tauri::{AppHandle, Manager};

/// One project, flattened: identity + root + the defaults a core-side spawn
/// falls back to. Every default is `None` when the project inherits.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProjectSnapshot {
    pub id: String,
    pub name: String,
    pub root: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub runtime: Option<String>,
    pub allow_git: Option<bool>,
    pub account_id: Option<String>,
    pub response_mode: Option<String>,
}

pub fn snapshot_of(p: &Project) -> ProjectSnapshot {
    let d = &p.defaults;
    ProjectSnapshot {
        id: p.id.clone(),
        name: p.name.clone(),
        root: p.root.clone(),
        model_id: d.model_id.clone(),
        effort: d.effort.clone(),
        permission_mode: d.permission_mode.clone(),
        runtime: d.runtime.clone(),
        allow_git: d.allow_git,
        account_id: d.account_id.clone(),
        response_mode: d.response_mode.clone(),
    }
}

/// Every registered project, in registry order. Empty when the registry is
/// not managed (unit tests).
pub fn project_snapshots(app: &AppHandle) -> Vec<ProjectSnapshot> {
    app.try_state::<ProjectRegistry>()
        .map(|s| {
            s.doc
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .projects
                .iter()
                .map(snapshot_of)
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::testutil::project_fixture;

    #[test]
    fn a_snapshot_carries_identity_root_and_every_default() {
        let mut p = project_fixture("p1", "web", "/tmp/web", 0);
        p.defaults.model_id = Some("opus".into());
        p.defaults.permission_mode = Some("acceptEdits".into());
        p.defaults.allow_git = Some(true);
        let s = snapshot_of(&p);
        assert_eq!(s.id, "p1");
        assert_eq!(s.name, "web");
        assert_eq!(s.root, p.root);
        assert_eq!(s.model_id.as_deref(), Some("opus"));
        assert_eq!(s.permission_mode.as_deref(), Some("acceptEdits"));
        assert_eq!(s.allow_git, Some(true));
        assert_eq!(s.effort, None);
    }
}
