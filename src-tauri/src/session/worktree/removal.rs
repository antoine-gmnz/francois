//! Removing a session's worktree WITH the session (session-worktree FR-20,
//! orchestrator FR-25): the directory goes after the teardown, never before.
//!
//! On Windows a directory that is some live process's cwd cannot be deleted, and
//! `git worktree remove --force` is not atomic about it: it deletes the files,
//! drops its own record of the tree, THEN fails on the directory — and answers
//! "not a working tree" to every later attempt. So git runs once the session's
//! turn and shells are dead, and whatever directory it could not delete is
//! finished here.

use super::git::{norm_path, worktree_list_entries};
use super::*;
use std::time::Duration;

/// A killed shell's handle on its cwd outlives the kill by a few milliseconds.
const LEFTOVER_TRIES: u32 = 20;
const LEFTOVER_PAUSE: Duration = Duration::from_millis(250);

/// What outlives the session long enough to remove its worktree.
pub(crate) struct RemovalTarget {
    path: String,
    source_repo_root: String,
    distro: Option<String>,
}

impl RemovalTarget {
    pub(crate) fn of(session: &Session) -> Option<Self> {
        session.worktree.as_ref().map(|wt| RemovalTarget {
            path: wt.path.clone(),
            source_repo_root: wt.source_repo_root.clone(),
            distro: session.worktree_distro.clone(),
        })
    }
}

/// Remove the worktree of a session that already left the registry. Uncommitted
/// files are lost (the confirm step said so); the branch is kept. A directory
/// that is already gone is a success. A tree another session works in is kept.
pub(crate) fn remove_after_teardown(
    engine: &Engine,
    target: &RemovalTarget,
) -> Result<(), AppError> {
    if let Some(name) = other_user_of(engine, &target.path) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!(
                "kept the worktree at {}: session '{name}' also works in it",
                target.path
            ),
        ));
    }
    let host = host_from_distro(&target.distro);
    if !path_exists(&host, &target.path) {
        return Ok(());
    }
    let listed = || {
        let entries = worktree_list_entries(&host, &target.source_repo_root);
        // git always lists the main checkout: an empty list is a failed probe.
        (!entries.is_empty()).then(|| {
            entries
                .iter()
                .any(|e| norm_path(&e.path) == norm_path(&target.path))
        })
    };
    let was_listed = listed() == Some(true);
    let Err(error) = force_remove(&host, &target.source_repo_root, &target.path) else {
        return Ok(());
    };
    // Only finish what git itself started: it knew this tree and no longer does.
    if matches!(host, GitHost::Native) && was_listed && listed() == Some(false) {
        return delete_leftover(&target.path);
    }
    Err(error)
}

/// The other session, if any, whose cwd or worktree is in `path`.
fn other_user_of(engine: &Engine, path: &str) -> Option<String> {
    let tree = norm_path(path);
    let inside = |p: &str| {
        let p = norm_path(p);
        p == tree || p.starts_with(&format!("{tree}/"))
    };
    let map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
    let user = map
        .values()
        .find(|s| inside(&s.cwd) || s.worktree.as_ref().is_some_and(|w| inside(&w.path)));
    user.map(|s| s.name.clone())
}

fn delete_leftover(path: &str) -> Result<(), AppError> {
    let mut last = String::new();
    for attempt in 0..LEFTOVER_TRIES {
        if attempt > 0 {
            std::thread::sleep(LEFTOVER_PAUSE);
        }
        match std::fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => last = e.to_string(),
        }
    }
    Err(AppError::new(
        ErrorCode::GitError,
        format!("the worktree is removed but its folder {path} is still in use: {last}"),
    ))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{git, init_repo, tmp_dir};
    use super::*;
    use crate::session::testutil::{test_engine_with, test_session};

    fn worktree_of(repo: &std::path::Path, branch: &str) -> RemovalTarget {
        let opts = WorktreeCreateInput {
            branch: branch.into(),
            base_ref: "main".into(),
            adopt: false,
        };
        let (_, sw, distro) =
            resolve_worktree(&repo.to_string_lossy(), &opts).expect("worktree created");
        let mut s = test_session();
        s.worktree = Some(sw);
        s.worktree_distro = distro;
        RemovalTarget::of(&s).expect("a worktree session has a target")
    }

    /// An engine whose only session works somewhere else entirely.
    fn engine_elsewhere() -> Engine {
        let mut s = test_session();
        s.cwd = "/somewhere/else".into();
        test_engine_with(s)
    }

    #[test]
    fn a_session_without_a_worktree_has_no_target() {
        assert!(RemovalTarget::of(&test_session()).is_none());
    }

    #[test]
    fn removes_a_dirty_worktree_and_keeps_the_branch() {
        let repo = tmp_dir("teardown-dirty");
        init_repo(&repo);
        let target = worktree_of(&repo, "feat/teardown-dirty");
        let wt = std::path::Path::new(&target.path);
        std::fs::write(wt.join("dirty.txt"), "x").unwrap();

        remove_after_teardown(&engine_elsewhere(), &target).expect("removed");
        assert!(!wt.exists());
        git(
            &repo,
            &["rev-parse", "--verify", "-q", "feat/teardown-dirty"],
        );
        // Already gone: nothing left to do, and nothing to complain about.
        remove_after_teardown(&engine_elsewhere(), &target).expect("idempotent");
    }

    #[test]
    fn keeps_a_worktree_another_session_works_in() {
        let repo = tmp_dir("teardown-shared");
        init_repo(&repo);
        let target = worktree_of(&repo, "feat/teardown-shared");
        let mut other = test_session();
        other.name = "neighbour".into();
        other.cwd = format!("{}/src", target.path);

        let e = remove_after_teardown(&test_engine_with(other), &target).unwrap_err();
        assert!(e.message.contains("neighbour"), "{}", e.message);
        assert!(std::path::Path::new(&target.path).is_dir());
    }

    #[test]
    fn a_sibling_folder_with_the_same_prefix_is_not_a_user() {
        let mut other = test_session();
        other.cwd = "/trees/feat-a-2".into();
        assert!(other_user_of(&test_engine_with(other), "/trees/feat-a").is_none());
    }

    /// A folder git does not know is never deleted by hand.
    #[test]
    fn a_directory_git_never_listed_is_left_alone() {
        let repo = tmp_dir("teardown-unlisted");
        init_repo(&repo);
        let stray = tmp_dir("teardown-stray");
        let target = RemovalTarget {
            path: stray.to_string_lossy().into(),
            source_repo_root: repo.to_string_lossy().into(),
            distro: None,
        };
        assert!(remove_after_teardown(&engine_elsewhere(), &target).is_err());
        assert!(stray.is_dir());
    }

    /// The case this module exists for: a process that is still letting go of
    /// the directory when git runs.
    #[cfg(windows)]
    #[test]
    fn finishes_a_directory_a_dying_process_still_holds() {
        let repo = tmp_dir("teardown-held");
        init_repo(&repo);
        let target = worktree_of(&repo, "feat/teardown-held");
        let mut holder = crate::process_util::spawn("ping")
            .args(["-n", "3", "127.0.0.1"])
            .current_dir(&target.path)
            .start()
            .expect("holder spawned");

        let removed = remove_after_teardown(&engine_elsewhere(), &target);
        let _ = holder.wait();
        removed.expect("removed once the holder exits");
        assert!(!std::path::Path::new(&target.path).exists());
    }
}
