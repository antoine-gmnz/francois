//! jira-epic-cohorte FR-19, FR-20, FR-23: the two git commands of the driver, over a root's path.
//! Routed like every git op of the core (wsl-filesystem FR-5): git follows the filesystem.

use crate::diff::{git_program, git_routed, GitHost};
use crate::ipc::{AppError, ErrorCode};
use std::time::Duration;

/// FR-19: 60 s at most.
pub(crate) const FETCH_TIMEOUT: Duration = Duration::from_secs(60);
const OUTPUT_CAP: usize = 64 * 1024;

/// `git fetch origin` in `root`: all branches, because the default branch cohorte uses is named in
/// `PIPELINE.md`, which Francois does not read.
pub(crate) fn fetch(root: &str, timeout: Duration) -> Result<(), AppError> {
    let host = GitHost::of(root);
    let (program, argv) = git_program(&host, root, &["fetch", "origin"]);
    let mut cmd = crate::process_util::spawn(program).args(&argv);
    if host == GitHost::Native {
        cmd = cmd.current_dir(root);
    }
    let run = cmd.run_bounded(timeout, OUTPUT_CAP);
    let failed = |why: String| {
        Err(AppError::new(
            ErrorCode::Internal,
            format!("git fetch origin failed: {why}"),
        ))
    };
    if run.spawn_failed {
        return failed("git could not be started".into());
    }
    if run.timed_out {
        return failed(format!("no answer in {} s", timeout.as_secs()));
    }
    match run.status {
        Some(s) if s.success() => Ok(()),
        _ => failed(String::from_utf8_lossy(&run.stderr).trim().to_string()),
    }
}

/// FR-23: the commits of `origin/HEAD` that `branch` lacks, read in `dir`. `None` when
/// `origin/HEAD` is not set, or git cannot say.
pub(crate) fn behind(dir: &str, branch: &str) -> Option<u32> {
    if branch.starts_with('-') {
        return None;
    }
    let host = GitHost::of(dir);
    let head = git_routed(
        &host,
        dir,
        &["rev-parse", "--verify", "--quiet", "origin/HEAD"],
    )
    .ok()?;
    if head.code != 0 {
        return None;
    }
    let range = format!("{branch}..origin/HEAD");
    let out = git_routed(&host, dir, &["rev-list", "--count", &range]).ok()?;
    if out.code != 0 {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = crate::process_util::spawn("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// A scratch directory, removed with it.
    struct Tmp(std::path::PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn tmp() -> Tmp {
        let dir =
            std::env::temp_dir().join(format!("francois-epic-drive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Tmp(dir)
    }

    fn commit(dir: &Path, file: &str) -> String {
        std::fs::write(dir.join(file), file).unwrap();
        git(dir, &["add", "."]);
        git(dir, &["commit", "-qm", file]);
        git(dir, &["rev-parse", "HEAD"])
    }

    /// An `origin` with `main`, the project's clone (the cohorte root), and another clone that
    /// merges on the remote.
    struct Repos {
        _tmp: Tmp,
        root: std::path::PathBuf,
        other: std::path::PathBuf,
    }

    fn repos() -> Repos {
        let tmp = tmp();
        let origin = tmp.0.join("origin.git");
        std::fs::create_dir(&origin).unwrap();
        git(&origin, &["init", "-q", "--bare", "-b", "main"]);
        let seed = tmp.0.join("seed");
        std::fs::create_dir(&seed).unwrap();
        git(&seed, &["init", "-q", "-b", "main"]);
        commit(&seed, "a");
        git(
            &seed,
            &["remote", "add", "origin", origin.to_str().unwrap()],
        );
        git(&seed, &["push", "-q", "origin", "main"]);
        let clone = |name: &str| {
            let dir = tmp.0.join(name);
            git(
                &tmp.0,
                &[
                    "clone",
                    "-q",
                    origin.to_str().unwrap(),
                    dir.to_str().unwrap(),
                ],
            );
            dir
        };
        let (root, other) = (clone("root"), clone("other"));
        Repos {
            _tmp: tmp,
            root,
            other,
        }
    }

    fn s(p: &Path) -> &str {
        p.to_str().unwrap()
    }

    /// What `cohorte take` does without an isolation script (FR-20): a branch off `origin/main`.
    fn take(root: &Path, branch: &str) {
        git(root, &["branch", branch, "origin/main"]);
    }

    #[test]
    fn after_a_remote_merge_the_next_tickets_base_contains_it() {
        let r = repos();
        take(&r.root, "feat/first");
        // ORB-1 is merged on GitHub: main moves on the remote only.
        let merged = commit(&r.other, "orb-1");
        git(&r.other, &["push", "-q", "origin", "main"]);
        // Without the fetch, the base is stale (FR-20).
        take(&r.root, "feat/stale");
        let is_ancestor = |branch: &str| {
            crate::process_util::spawn("git")
                .args(["merge-base", "--is-ancestor", &merged, branch])
                .current_dir(&r.root)
                .status()
                .unwrap()
                .success()
        };
        assert!(!is_ancestor("feat/stale"));
        fetch(s(&r.root), FETCH_TIMEOUT).unwrap();
        take(&r.root, "feat/second");
        assert!(
            is_ancestor("feat/second"),
            "the next ticket starts from the merge"
        );
        assert_eq!(behind(s(&r.root), "feat/first"), Some(1), "FR-23");
        assert_eq!(behind(s(&r.root), "feat/second"), Some(0));
    }

    #[test]
    fn a_failed_fetch_is_an_error_with_gits_reason() {
        let r = repos();
        git(
            &r.root,
            &["remote", "set-url", "origin", "/no/such/remote.git"],
        );
        let e = fetch(s(&r.root), FETCH_TIMEOUT).unwrap_err();
        assert!(
            e.message.starts_with("git fetch origin failed"),
            "{}",
            e.message
        );
    }

    #[test]
    fn behind_is_absent_without_origin_head() {
        let r = repos();
        git(&r.root, &["remote", "set-head", "origin", "--delete"]);
        assert_eq!(behind(s(&r.root), "main"), None);
        assert_eq!(behind(s(&r.root), "--all"), None, "never a flag");
        let fresh = r.other.parent().unwrap().join("fresh");
        std::fs::create_dir(&fresh).unwrap();
        git(&fresh, &["init", "-q", "-b", "main"]);
        commit(&fresh, "x");
        git(&fresh, &["remote", "add", "origin", s(&r.other)]);
        assert_eq!(
            behind(s(&fresh), "main"),
            None,
            "a remote added, never fetched"
        );
    }
}
