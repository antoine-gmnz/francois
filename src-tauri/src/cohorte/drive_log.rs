//! The output of a drive that has ended (cohorte-native-v4 FR-34).
//!
//! When a detached drive ends, Cohorte deletes its `drives/<project>/<id>.json`,
//! so `autopilot --status` answers `drive: null` from then on. The log beside it
//! stays, and its last lines are often the only place that says WHY the drive
//! stopped. So a status without a drive gets one back from that log, as a
//! stopped drive.

use super::run_log::safe_id;
use super::spec_path::safe_name;
use super::{Drive, FeatureState, WaitingCode};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// Lines kept: what `autopilot --status` itself prints of a live drive's log.
const TAIL_LINES: usize = 15;
/// Bytes read from each end of the log, so a long one is never loaded whole.
const CHUNK: u64 = 64 * 1024;

/// The Claude config dir Cohorte keeps its state under; `None` for a WSL root
/// with no account dir (the state lives inside the distro).
pub(super) fn state_base(root: &str, config_dir: Option<&str>) -> Option<PathBuf> {
    match config_dir {
        Some(d) => Some(PathBuf::from(d)),
        None if crate::wsl::is_wsl_unc_path(root) => None,
        None => dirs::home_dir().map(|h| h.join(".claude")),
    }
}

/// `# cohorte take T-1 … — 2026-12-12T11:59:28.567Z` → the date.
fn started_at(header: &str) -> Option<String> {
    let (_, at) = header
        .strip_prefix("# cohorte ")?
        .trim_end()
        .rsplit_once(" — ")?;
    Some(at.to_string())
}

fn read_from(f: &mut File, from: u64) -> Option<String> {
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut buf = Vec::new();
    f.take(CHUNK).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// The last drive of `ticket`, read from its log; `None` when it never had one.
fn ended_drive(base: &Path, project_id: &str, ticket: &str) -> Option<Drive> {
    if !safe_id(project_id) || !safe_name(ticket) {
        return None;
    }
    let path = base
        .join("cohorte-ui")
        .join("drives")
        .join(project_id)
        .join(format!("{ticket}.log"));
    let mut f = File::open(&path).ok()?;
    let len = f.metadata().ok()?.len();
    let head = read_from(&mut f, 0)?;
    let from = len.saturating_sub(CHUNK);
    let end = if from == 0 {
        head.clone()
    } else {
        read_from(&mut f, from)?
    };
    let mut lines: Vec<&str> = end.trim_end().lines().collect();
    if from > 0 && !lines.is_empty() {
        lines.remove(0); // cut mid-line
    }
    let skip = lines.len().saturating_sub(TAIL_LINES);
    Some(Drive {
        pid: 0,
        log: path.to_string_lossy().into_owned(),
        running: false,
        tail: lines[skip..].iter().map(|l| (*l).to_string()).collect(),
        started_at: head.lines().next().and_then(started_at),
    })
}

/// Give `state` its last drive back when the status document had none. A
/// feature another process drives keeps none: our old log is not its output.
pub(super) fn fill_drive(root: &str, config_dir: Option<&str>, state: &mut FeatureState) {
    if state.drive.is_some() || state.waiting.code == WaitingCode::Elsewhere {
        return;
    }
    let (Some(base), Some(project)) = (
        state_base(root, config_dir),
        state.feature.project_id.as_deref(),
    ) else {
        return;
    };
    state.drive = ended_drive(&base, project, &state.feature.ticket_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::documents::parse_status;
    use crate::editor::testutil::TempDir;

    const LOG: &str = "# cohorte take add-login --no-interactive --project . — 2026-12-12T11:59:28.567Z\ntaking add-login — worktree, then the lead frames it\n! lead asks to run PowerShell: git log — a permission is answered only where its run runs\n\n→ question · lead asks to run PowerShell: git log\n";

    fn write_log(base: &Path, text: &str) {
        let dir = base.join("cohorte-ui").join("drives").join("p1");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("add-login.log"), text).unwrap();
    }

    fn status() -> FeatureState {
        let doc =
            include_str!("fixtures/v1.0.1/status-framing.json").replace("export-csv", "add-login");
        let mut st = parse_status(&doc, None, 0).unwrap().state;
        st.drive = None;
        st.feature.project_id = Some("p1".into());
        st
    }

    #[test]
    fn an_ended_drive_keeps_its_output() {
        let tmp = TempDir::new();
        write_log(tmp.path(), LOG);
        let mut st = status();
        fill_drive("/r", tmp.path().to_str(), &mut st);
        let d = st.drive.expect("read back from the log");
        assert!(!d.running);
        assert_eq!(d.started_at.as_deref(), Some("2026-12-12T11:59:28.567Z"));
        assert_eq!(d.tail.len(), 5);
        assert!(d.tail[2].starts_with("! lead asks to run PowerShell"));
    }

    #[test]
    fn a_long_log_gives_its_last_lines_and_still_its_date() {
        let tmp = TempDir::new();
        let body: String = (0..20_000).map(|i| format!("line {i} é\n")).collect();
        write_log(tmp.path(), &format!("{LOG}{body}"));
        let d = ended_drive(tmp.path(), "p1", "add-login").unwrap();
        assert_eq!(d.tail.len(), TAIL_LINES);
        assert_eq!(d.tail.last().unwrap(), "line 19999 é");
        assert_eq!(d.started_at.as_deref(), Some("2026-12-12T11:59:28.567Z"));
    }

    #[test]
    fn a_reported_drive_and_a_foreign_one_are_left_alone() {
        let tmp = TempDir::new();
        write_log(tmp.path(), LOG);
        let mut st = status();
        st.waiting.code = WaitingCode::Elsewhere;
        fill_drive("/r", tmp.path().to_str(), &mut st);
        assert!(st.drive.is_none());

        let live = Drive {
            pid: 7,
            log: "x.log".into(),
            running: true,
            tail: vec![],
            started_at: None,
        };
        st.waiting.code = WaitingCode::None;
        st.drive = Some(live.clone());
        fill_drive("/r", tmp.path().to_str(), &mut st);
        assert_eq!(st.drive, Some(live));
    }

    #[test]
    fn no_log_and_unsafe_ids_give_nothing() {
        let tmp = TempDir::new();
        assert!(ended_drive(tmp.path(), "p1", "add-login").is_none());
        assert!(ended_drive(tmp.path(), "..", "add-login").is_none());
        assert!(ended_drive(tmp.path(), "p1", "../add-login").is_none());
    }
}
