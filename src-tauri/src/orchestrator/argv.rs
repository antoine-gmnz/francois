//! orchestrator FR-11: the canonical argv a plan card shows. Rendered from the
//! **resolved** steps, never echoed from what the agent typed, so the card
//! cannot be made to say something the plan does not do. Pure.

use super::PlanStep;

/// A word as a POSIX shell would need it: bare when it is made of safe
/// characters only, single-quoted otherwise (`'` closed, escaped, reopened).
pub(crate) fn shell_word(s: &str) -> String {
    let safe = |c: char| c.is_ascii_alphanumeric() || "._/:@=+-,".contains(c);
    if !s.is_empty() && s.chars().all(safe) {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The value every step shares, or `None` when they differ (or there are none).
fn shared<T: PartialEq + Clone>(steps: &[PlanStep], f: impl Fn(&PlanStep) -> T) -> Option<T> {
    let first = f(steps.first()?);
    steps.iter().all(|s| f(s) == first).then_some(first)
}

/// `francois session spawn --parent <name>` + the flags whose value is
/// identical across all steps (`--worktree`, `--model`, `--permission` or
/// `--accept-edits`, `--base-ref`), then `×N` when N > 1.
pub(crate) fn render(orchestrator_name: &str, steps: &[PlanStep]) -> String {
    let mut out = format!(
        "francois session spawn --parent {}",
        shell_word(orchestrator_name)
    );
    // jira-epic-cohorte (orchestrator FR-11 amended): an epic's plan reads as its tickets, in plan
    // order. A rendering, like `×N`: the CLI has no such flag.
    let keys: Vec<&str> = steps
        .iter()
        .filter_map(|s| s.ticket.as_ref().map(|t| t.ticket.key.as_str()))
        .collect();
    if !keys.is_empty() && keys.len() == steps.len() {
        out.push_str(&format!(" --tickets {}", shell_word(&keys.join(","))));
        return out;
    }
    if shared(steps, |s| s.worktree) == Some(true) {
        out.push_str(" --worktree");
    }
    if let Some(m) = shared(steps, |s| s.model_id.clone()) {
        out.push_str(&format!(" --model {}", shell_word(&m)));
    }
    match shared(steps, |s| s.permission_mode.clone()).as_deref() {
        Some("acceptEdits") => out.push_str(" --accept-edits"),
        Some(p) => out.push_str(&format!(" --permission {}", shell_word(p))),
        None => {}
    }
    if let Some(Some(r)) = shared(steps, |s| s.base_ref.clone()) {
        out.push_str(&format!(" --base-ref {}", shell_word(&r)));
    }
    if steps.len() > 1 {
        out.push_str(&format!(" ×{}", steps.len()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::testutil::plan_step;

    #[test]
    fn an_epics_plan_reads_as_its_tickets_in_plan_order() {
        use crate::orchestrator::ticket::testutil::ticket_step;
        use crate::orchestrator::FleetStepState;
        let steps: Vec<PlanStep> = [2, 1]
            .iter()
            .map(|&i| ticket_step(i, FleetStepState::Queued, "c").step)
            .collect();
        assert_eq!(
            render("orbit-epic", &steps),
            "francois session spawn --parent orbit-epic --tickets ORB-2,ORB-1"
        );
    }

    #[test]
    fn shared_flags_then_times_n() {
        let steps = vec![plan_step("a"), plan_step("b"), plan_step("c")];
        assert_eq!(
            render("release-0.47", &steps),
            "francois session spawn --parent release-0.47 --worktree --model claude-sonnet \
             --accept-edits --base-ref main ×3"
        );
    }

    #[test]
    fn a_single_step_has_no_multiplier() {
        assert_eq!(
            render("o", &[plan_step("a")]),
            "francois session spawn --parent o --worktree --model claude-sonnet --accept-edits \
             --base-ref main"
        );
    }

    #[test]
    fn values_that_differ_stay_off_the_command_line() {
        let mut b = plan_step("b");
        b.model_id = "opus".into();
        b.permission_mode = "default".into();
        b.base_ref = Some("dev".into());
        b.worktree = false;
        let out = render("o", &[plan_step("a"), b]);
        assert_eq!(out, "francois session spawn --parent o ×2");
    }

    #[test]
    fn a_non_accept_edits_shared_mode_is_spelled_out() {
        let mut a = plan_step("a");
        a.permission_mode = "plan".into();
        a.worktree = false;
        a.base_ref = None;
        a.branch = None;
        assert_eq!(
            render("o", &[a]),
            "francois session spawn --parent o --model claude-sonnet --permission plan"
        );
    }

    #[test]
    fn unsafe_words_are_single_quoted() {
        assert_eq!(shell_word("my orch"), "'my orch'");
        assert_eq!(shell_word("it's"), r"'it'\''s'");
        assert_eq!(shell_word("$(rm -rf /)"), "'$(rm -rf /)'");
        assert_eq!(shell_word(""), "''");
        assert_eq!(shell_word("feat/x-1.2"), "feat/x-1.2");
        assert!(render("a;b", &[plan_step("a")]).contains("--parent 'a;b'"));
    }
}
