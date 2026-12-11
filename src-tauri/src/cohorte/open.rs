//! cohorte-lisible CL-8 (FRAN-83): `francois:cohorte:open` — open a feature's
//! spec or its drive's full log in the first detected IDE.
//!
//! Why a command of its own rather than `editor_open` / `editor_open_target`:
//! the drive log lives in the account's config dir (`<cfg>/cohorte-ui/drives/…`)
//! and the spec in a worktree that is a *sibling* of the project root — both
//! outside every `EditorRoot`, and `editor_open_target` needs a session for its
//! cwd and maps WSL paths only when that session runs in WSL. Here the webview
//! names a ticket and a target; the **path is the core's own** (the last kept
//! state), so nothing the webview sends can widen what gets opened.

use super::spec_path::host_path;
use super::{CohorteState, FeatureState};
use crate::ipc::{AppError, ErrorCode, IpcResult};
use serde::Deserialize;
use std::path::PathBuf;
use tauri::State;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OpenTarget {
    Log,
    Spec,
}

fn nothing(what: &str) -> AppError {
    AppError::new(
        ErrorCode::InvalidInput,
        format!("This feature has no {what} to open."),
    )
}

/// The drive log as an openable file: an existing `*.log` under a
/// `cohorte-ui/drives/` directory (where Cohorte writes it), mapped onto this
/// host for a WSL project.
fn log_path(root: &str, log: &str) -> Option<PathBuf> {
    let p = host_path(root, log)?.canonicalize().ok()?;
    let names: Vec<_> = p.components().map(|c| c.as_os_str().to_owned()).collect();
    let under_drives = names
        .windows(2)
        .any(|w| w[0] == "cohorte-ui" && w[1] == "drives");
    let is_log = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("log"));
    (under_drives && is_log && p.is_file()).then_some(p)
}

/// What `target` opens for `state`, as a host path; the spec was already
/// confined to the root / its worktree by `spec_path::fill_spec`.
pub(super) fn path_for(
    root: &str,
    state: &FeatureState,
    target: OpenTarget,
) -> Result<String, AppError> {
    match target {
        OpenTarget::Spec => state.feature.spec.clone().ok_or_else(|| nothing("spec")),
        OpenTarget::Log => state
            .drive
            .as_ref()
            .and_then(|d| log_path(root, &d.log))
            .map(|p| super::spec_path::wire(&p))
            .ok_or_else(|| nothing("drive log")),
    }
}

/// francois:cohorte:open — `invoke('cohorte_open', {root, ticket, target})`.
#[tauri::command(async)]
pub fn cohorte_open(
    state: State<'_, CohorteState>,
    root: String,
    ticket: String,
    target: OpenTarget,
) -> IpcResult<Option<()>> {
    let kept = state
        .lock()
        .docs
        .get(&root)
        .and_then(|d| d.features.get(&ticket).cloned());
    let Some(kept) = kept else {
        return AppError::new(
            ErrorCode::CohorteNotDetected,
            "No Cohorte feature is known for this ticket.",
        )
        .into();
    };
    match path_for(&root, &kept, target) {
        Ok(p) => crate::editor::targets::open_file_in_ide(&native(&p)),
        Err(e) => e.into(),
    }
}

/// The wire form back to the platform's own separators (IDE argv).
fn native(p: &str) -> String {
    if cfg!(windows) {
        p.replace('/', "\\")
    } else {
        p.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::documents::parse_status;
    use crate::editor::testutil::TempDir;

    fn state_with(log: &str, spec: Option<String>) -> FeatureState {
        let mut st = parse_status(
            include_str!("fixtures/v4.3.0/status-no-control.json"),
            None,
            0,
        )
        .unwrap()
        .state;
        st.drive.as_mut().unwrap().log = log.to_string();
        st.feature.spec = spec;
        st
    }

    #[test]
    fn the_target_is_lowercase_on_the_wire() {
        let t: OpenTarget = serde_json::from_str("\"log\"").unwrap();
        assert_eq!(t, OpenTarget::Log);
        assert!(serde_json::from_str::<OpenTarget>("\"../x\"").is_err());
    }

    #[test]
    fn the_log_opens_only_when_it_is_a_drive_log_that_exists() {
        let tmp = TempDir::new();
        let root = tmp.path().to_string_lossy().into_owned();
        let drives = tmp
            .path()
            .join("cfg")
            .join("cohorte-ui")
            .join("drives")
            .join("ab12");
        std::fs::create_dir_all(&drives).unwrap();
        let log = drives.join("add-login.log");
        std::fs::write(&log, "line").unwrap();
        let other = tmp.path().join("secret.log");
        std::fs::write(&other, "x").unwrap();

        let ok = path_for(
            &root,
            &state_with(&log.to_string_lossy(), None),
            OpenTarget::Log,
        );
        assert_eq!(
            ok.unwrap(),
            super::super::spec_path::wire(&log.canonicalize().unwrap())
        );
        for bad in [
            other.to_string_lossy().into_owned(),
            drives.join("missing.log").to_string_lossy().into_owned(),
            "add-login.log".to_string(),
            String::new(),
        ] {
            let e = path_for(&root, &state_with(&bad, None), OpenTarget::Log).unwrap_err();
            assert_eq!(e.code, ErrorCode::InvalidInput, "{bad}");
        }
    }

    #[test]
    fn the_spec_opens_only_when_the_core_resolved_one() {
        let st = state_with("", Some("D:/repo-feat/specs/t.md".into()));
        assert_eq!(
            path_for("D:/repo", &st, OpenTarget::Spec).unwrap(),
            "D:/repo-feat/specs/t.md"
        );
        let none = state_with("", None);
        assert!(path_for("D:/repo", &none, OpenTarget::Spec).is_err());
    }

    #[test]
    fn a_state_without_a_drive_has_no_log() {
        let mut st = state_with("", None);
        st.drive = None;
        assert!(path_for("/r", &st, OpenTarget::Log).is_err());
    }

    #[test]
    fn native_separators() {
        let p = native("D:/a/b.md");
        assert_eq!(
            p,
            if cfg!(windows) {
                r"D:\a\b.md"
            } else {
                "D:/a/b.md"
            }
        );
    }
}
