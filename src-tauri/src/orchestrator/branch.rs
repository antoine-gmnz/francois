//! orchestrator FR-7/FR-10: the plan-time branch check. Every resolved
//! worktree step's branch must be a valid `git check-ref-format --branch`
//! name and unique within the plan, so a bad branch is refused while the
//! agent can still re-plan instead of failing its step at worktree creation
//! (§10, 2026-12-10). Pure: `session/worktree`'s own check shells out to git,
//! and `orchestrator` may not name `session` anyway.

use super::PlanStep;
use crate::ipc::{AppError, ErrorCode};

/// `git check-ref-format --branch` rules, plus a leading `-` (git accepts it
/// there, but it would read as an option on every later git command line).
pub(crate) fn valid_branch(name: &str) -> bool {
    let bad_char = |c: char| c.is_ascii_control() || " ~^:?*[\\".contains(c);
    !name.is_empty()
        && name != "@"
        && !name.starts_with('-')
        && !name.starts_with('/')
        && !name.ends_with('/')
        && !name.ends_with('.')
        && !name.contains("..")
        && !name.contains("//")
        && !name.contains("@{")
        && !name.chars().any(bad_char)
        && name
            .split('/')
            .all(|c| !c.starts_with('.') && !c.ends_with(".lock"))
}

fn invalid(step: usize, message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::InvalidInput,
        message,
        serde_json::json!({ "step": step, "field": "branch" }),
    )
}

/// The first worktree step (1-based) whose branch is malformed or repeats an
/// earlier step's. Steps without a worktree carry no branch and are skipped.
pub(crate) fn check_branches(steps: &[PlanStep]) -> Result<(), AppError> {
    let mut seen: Vec<&str> = Vec::new();
    for (i, step) in steps.iter().enumerate() {
        let Some(branch) = step.branch.as_deref().filter(|_| step.worktree) else {
            continue;
        };
        if !valid_branch(branch) {
            return Err(invalid(i + 1, "branch is not a valid git branch name"));
        }
        if seen.contains(&branch) {
            return Err(invalid(i + 1, "two steps of a plan cannot share a branch"));
        }
        seen.push(branch);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::testutil::plan_step;
    use serde_json::json;

    fn refused(names: &[&str]) {
        for n in names {
            assert!(!valid_branch(n), "{n:?} should be refused");
        }
    }

    #[test]
    fn ordinary_names_pass() {
        for n in [
            "main",
            "feat/x-1.2",
            "orch/release-0.47/api",
            "a_b",
            "v1.0/lock-file",
        ] {
            assert!(valid_branch(n), "{n}");
        }
    }

    #[test]
    fn empty_and_at_alone_are_refused() {
        refused(&["", "@"]);
    }

    #[test]
    fn double_dot_is_refused() {
        refused(&["a..b", "..", "feat/..x"]);
    }

    #[test]
    fn control_space_and_special_characters_are_refused() {
        refused(&[
            "a b", "a\tb", "a\u{7f}b", "a\nb", "a~1", "a^", "a:b", "a?", "a*", "a[0]", "a\\b",
        ]);
    }

    #[test]
    fn slashes_at_the_ends_or_doubled_are_refused() {
        refused(&["/a", "a/", "a//b"]);
    }

    #[test]
    fn dot_rules_are_refused() {
        refused(&[".a", "a/.b", "a.", "a/b.lock", "x.lock"]);
    }

    #[test]
    fn at_brace_is_refused() {
        refused(&["a@{1}", "@{u}"]);
    }

    #[test]
    fn a_leading_dash_is_refused() {
        refused(&["-f", "--force"]);
    }

    #[test]
    fn the_first_bad_worktree_step_is_named() {
        let mut b = plan_step("b");
        b.branch = Some("bad name".into());
        let e = check_branches(&[plan_step("a"), b]).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
        assert_eq!(e.detail.unwrap(), json!({ "step": 2, "field": "branch" }));
    }

    #[test]
    fn duplicate_branches_within_a_plan_are_refused() {
        let mut b = plan_step("b");
        b.branch = plan_step("a").branch;
        let e = check_branches(&[plan_step("a"), plan_step("c"), b]).unwrap_err();
        assert_eq!(e.detail.unwrap(), json!({ "step": 3, "field": "branch" }));
    }

    #[test]
    fn steps_without_a_worktree_are_skipped() {
        let mut a = plan_step("a");
        a.worktree = false;
        a.branch = Some("bad name".into());
        let mut b = plan_step("b");
        b.worktree = false;
        b.branch = None;
        assert!(check_branches(&[a, b, plan_step("c")]).is_ok());
    }
}
